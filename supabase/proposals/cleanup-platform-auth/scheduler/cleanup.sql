begin;
-- Test-only, default OFF. No pg_net queues, refresh-token storage, or Storage calls.
create table e2_cleanup_identity.cleanup_scheduler(
 singleton boolean primary key default true check(singleton), enabled boolean not null default false,
 expires_at timestamptz, armed_at timestamptz not null default now(), job_id bigint, ticks integer not null default 0 check(ticks between 0 and 8)
);
insert into e2_cleanup_identity.cleanup_scheduler(singleton) values(true);
create table e2_cleanup_identity.cleanup_runs(
 id uuid primary key, phase text not null check(phase in ('prepared','complete','skipped','remaining','failed')),
 jwt_secret_id uuid, dispatch_id uuid, session_id uuid, token_exp timestamptz,
 started_at timestamptz not null default now(),finished_at timestamptz,
 worker_status integer,worker_accepted boolean,worker_processed boolean,worker_complete boolean,removed integer,logout_status integer,error_code text
);
alter table e2_cleanup_identity.cleanup_scheduler enable row level security;
alter table e2_cleanup_identity.cleanup_runs enable row level security;
revoke all on e2_cleanup_identity.cleanup_scheduler,e2_cleanup_identity.cleanup_runs from public,anon,authenticated,service_role,supabase_auth_admin;
create function e2_cleanup_identity.cleanup_http(payload jsonb,token text,dispatch text) returns extensions.http_response
language plpgsql security invoker set search_path='' as $$
declare answer extensions.http_response;
begin
 perform extensions.http_reset_curlopt();perform extensions.http_set_curlopt('CURLOPT_TIMEOUT_MS','60000');perform extensions.http_set_curlopt('CURLOPT_CONNECTTIMEOUT_MS','5000');
 select * into answer from extensions.http(row('POST','https://__E2_CLEANUP_PROJECT_REF__.supabase.co/functions/v1/e2-assisted-intake-cleanup',array[row('apikey','__E2_CLEANUP_PUBLISHABLE_KEY__')::extensions.http_header,row('Authorization','Bearer '||token)::extensions.http_header,row('X-E2-Cleanup-Dispatch',dispatch)::extensions.http_header],'application/json',payload::text)::extensions.http_request);
 perform extensions.http_reset_curlopt();return answer;
end $$;
create function e2_cleanup_identity.stop_cleanup() returns void language plpgsql security definer set search_path='' as $$
declare j bigint;
begin
 select job_id into j from e2_cleanup_identity.cleanup_scheduler where singleton;
 update e2_cleanup_identity.cleanup_scheduler set enabled=false where singleton;
 update e2_cleanup_identity.cleanup_control set enabled=false where singleton;
 update public.assisted_cleanup_config set enabled=false,endpoint=null where singleton;
 if j is not null and exists(select 1 from cron.job where jobid=j and jobname='e2-test-cleanup-bounded') then perform cron.unschedule(j);end if;
end $$;
create function e2_cleanup_identity.cleanup_tick() returns void language plpgsql security definer set search_path='' as $$
declare cfg e2_cleanup_identity.cleanup_scheduler; r e2_cleanup_identity.cleanup_runs; s e2_cleanup_identity.state;
 a extensions.http_response; body jsonb; c jsonb; access_token text; password_value text; encoded text; sid uuid; run_id uuid; vid uuid; lease_ok boolean;dispatch_value text;dispatch_id uuid;secret_payload jsonb;
begin
 if not pg_try_advisory_xact_lock(61206001) then return;end if;
 select * into cfg from e2_cleanup_identity.cleanup_scheduler where singleton;
 if not cfg.enabled then return;end if;
 select * into r from e2_cleanup_identity.cleanup_runs where phase='prepared' and started_at>=cfg.armed_at order by started_at limit 1;
 if cfg.expires_at is null or cfg.expires_at<=clock_timestamp() or cfg.ticks>=6 then
  if r.id is not null then
   if r.jwt_secret_id is not null then
    select decrypted_secret::jsonb into secret_payload from vault.decrypted_secrets where id=r.jwt_secret_id;access_token:=secret_payload->>'jwt';dispatch_value:=secret_payload->>'dispatch';
    begin a:=e2_cleanup_identity.test_http('/auth/v1/logout?scope=local','{}'::jsonb,access_token);update e2_cleanup_identity.cleanup_runs set logout_status=a.status where id=r.id;exception when others then null;end;
   end if;
   update e2_cleanup_identity.state set allowed_session=null,enabled_until=null where allowed_session=r.session_id;
   update e2_cleanup_identity.operation_lease set token=null,expires_at=null where token=r.id;
   update e2_cleanup_identity.cleanup_runs set phase='failed',error_code='deadline',finished_at=clock_timestamp() where id=r.id;
   if r.jwt_secret_id is not null then perform vault.update_secret(r.jwt_secret_id,'retired');end if;
  end if;
  perform e2_cleanup_identity.stop_cleanup();return;
 end if;
 update e2_cleanup_identity.cleanup_scheduler set ticks=ticks+1 where singleton;
 if r.id is not null then
  -- Registry/lease changes from preparation were committed on the previous tick.
  -- Do not hold a registry lock while the worker performs its own verification.
  select * into s from e2_cleanup_identity.state where singleton;
  select coalesce(token=r.id and expires_at>clock_timestamp(),false) into lease_ok from e2_cleanup_identity.operation_lease where singleton;
  if not lease_ok or s.phase<>'ready' or s.allowed_session is distinct from r.session_id or r.token_exp<clock_timestamp()+interval '30 seconds' then raise exception 'Prepared identity no longer usable';end if;
  select decrypted_secret::jsonb into secret_payload from vault.decrypted_secrets where id=r.jwt_secret_id;access_token:=secret_payload->>'jwt';dispatch_value:=secret_payload->>'dispatch';
  a:=e2_cleanup_identity.cleanup_http(jsonb_build_object('dispatch_id',r.dispatch_id),access_token,dispatch_value);
  body:=a.content::jsonb;
  update e2_cleanup_identity.cleanup_runs set worker_status=a.status,worker_processed=(body->>'processed')::boolean,worker_complete=(body->>'complete')::boolean,worker_accepted=(a.status=200 and (body='{"processed":false}'::jsonb or (body->'processed'='true'::jsonb and (body->>'removed')::integer between 0 and 5 and ((body->'complete'='true'::jsonb and body->>'outcome'='complete') or (body->'complete'='false'::jsonb and body->>'outcome'='remaining'))))),removed=(body->>'removed')::integer where id=r.id;
  a:=e2_cleanup_identity.test_http('/auth/v1/logout?scope=local','{}'::jsonb,access_token);
  update e2_cleanup_identity.state set allowed_session=null,enabled_until=null where allowed_session=r.session_id;
  update e2_cleanup_identity.operation_lease set token=null,expires_at=null where token=r.id;
  perform vault.update_secret(r.jwt_secret_id,'retired');
  update e2_cleanup_identity.cleanup_runs set logout_status=a.status,phase=case when worker_accepted is not true or a.status<>204 then 'failed' when worker_processed=false then 'skipped' when worker_complete then 'complete' else 'remaining' end,finished_at=clock_timestamp() where id=r.id;
  perform e2_cleanup_identity.stop_cleanup();return;
 end if;
 if exists(select 1 from e2_cleanup_identity.cleanup_runs where started_at>=cfg.armed_at) then perform e2_cleanup_identity.stop_cleanup();return;end if;
 run_id:=gen_random_uuid();
 -- Credential operations and this bounded run share one persisted lock.
 update e2_cleanup_identity.operation_lease set token=run_id,expires_at=clock_timestamp()+interval '4 minutes'
 where singleton and (expires_at is null or expires_at<=clock_timestamp());
 if not found then return;end if;
 select * into s from e2_cleanup_identity.state where singleton;
 if not exists(select 1 from e2_cleanup_identity.cleanup_control where enabled and expires_at>now()) then raise exception 'Test cleanup not armed';end if;
 if s.phase is distinct from 'ready' or s.allowed_session is not null or exists(select 1 from public.staff_memberships where user_id=s.user_id) then raise exception 'Identity not ready';end if;
 select decrypted_secret into password_value from vault.decrypted_secrets where id=s.secret_id;
 a:=e2_cleanup_identity.test_http('/auth/v1/token?grant_type=password',jsonb_build_object('email','e2-cleanup-service@example.test','password',password_value));
 password_value:=null;
 if a.status<>200 then raise exception 'Auth acquisition failed';end if;
 body:=a.content::jsonb;access_token:=body->>'access_token';
 if body#>>'{user,id}' is distinct from s.user_id::text or body#>>'{user,role}' is distinct from 'e2_cleanup_worker_test' then raise exception 'Wrong Auth identity';end if;
 encoded:=translate(split_part(access_token,'.',2),'-_','+/');encoded:=encoded||repeat('=',(4-length(encoded)%4)%4);
 c:=convert_from(decode(encoded,'base64'),'UTF8')::jsonb;sid:=(c->>'session_id')::uuid;
 if c->>'role' is distinct from 'e2_cleanup_worker_test' or c->>'sub' is distinct from s.user_id::text or c->>'iss' is distinct from 'https://__E2_CLEANUP_PROJECT_REF__.supabase.co/auth/v1' or (c->>'exp')::bigint-(c->>'iat')::bigint>300 or to_timestamp((c->>'exp')::bigint)<clock_timestamp()+interval '120 seconds' or not exists(select 1 from auth.sessions where id=sid and user_id=s.user_id) then raise exception 'Invalid short Auth session';end if;
 -- The Edge platform and Auth API independently verify this JWT on next tick.
 dispatch_id:=gen_random_uuid();dispatch_value:='e2clean_'||replace(gen_random_uuid()::text||gen_random_uuid()::text,'-','');
 insert into public.assisted_cleanup_dispatches(id,token_hash,expires_at) values(dispatch_id,sha256(convert_to(dispatch_value,'UTF8')),to_timestamp((c->>'exp')::bigint));
 vid:=vault.create_secret(jsonb_build_object('jwt',access_token,'dispatch',dispatch_value)::text,'e2_test_cleanup_jwt_'||run_id::text,'Ephemeral five-minute token; retired after bounded run');
 update e2_cleanup_identity.state set allowed_session=sid,enabled_until=to_timestamp((c->>'exp')::bigint) where singleton;
 insert into e2_cleanup_identity.cleanup_runs(id,phase,jwt_secret_id,dispatch_id,session_id,token_exp) values(run_id,'prepared',vid,dispatch_id,sid,to_timestamp((c->>'exp')::bigint));
exception when others then
 -- External responses may be uncertain. Never log them or report success.
 if access_token is not null then begin perform e2_cleanup_identity.test_http('/auth/v1/logout?scope=local','{}'::jsonb,access_token);exception when others then null;end;end if;
 update e2_cleanup_identity.state set allowed_session=null,enabled_until=null where allowed_session=coalesce(r.session_id,sid);
 update e2_cleanup_identity.operation_lease set token=null,expires_at=null where token=coalesce(r.id,run_id);
 if r.id is not null then
  update e2_cleanup_identity.cleanup_runs set phase='failed',error_code='operation_incomplete',finished_at=clock_timestamp() where id=r.id;
  if r.jwt_secret_id is not null then perform vault.update_secret(r.jwt_secret_id,'retired');end if;
 else insert into e2_cleanup_identity.cleanup_runs(id,phase,error_code,finished_at)values(coalesce(run_id,gen_random_uuid()),'failed','operation_incomplete',clock_timestamp());end if;
 perform e2_cleanup_identity.stop_cleanup();
end $$;
revoke all on all functions in schema e2_cleanup_identity from public,anon,authenticated,service_role,supabase_auth_admin;
commit;
