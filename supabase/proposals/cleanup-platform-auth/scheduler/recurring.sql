-- Optional recurring controller. Installation is inert: no cron/user/scope seed.
-- Reuses the bounded two-transaction worker; never weakens its Auth or eligibility.
begin;
create table e2_cleanup_identity.recurrence(
 singleton boolean primary key default true check(singleton), enabled boolean not null default false,
 authorization_until timestamptz, interval_seconds integer not null default 3600 check(interval_seconds between 3600 and 86400),
 max_cycles integer not null default 1 check(max_cycles between 1 and 744), cycles_started integer not null default 0,
 next_due timestamptz, active_cycle uuid, expected_principal uuid, expected_revision bigint,
 expected_project_ref text, scope_hash bytea, job_id bigint, last_result text, job_cancelled boolean, reconciliation_required boolean not null default false,
 updated_at timestamptz not null default now()
);
insert into e2_cleanup_identity.recurrence(singleton) values(true);
create table e2_cleanup_identity.recurring_cycles(
 id uuid primary key, started_at timestamptz not null, deadline timestamptz not null,
 run_id uuid unique references e2_cleanup_identity.cleanup_runs(id), lease_id uuid, session_id uuid, jwt_secret_id uuid,
 phase text not null check(phase in ('starting','prepared','complete','skipped','remaining','failed','stopped')),
 finished_at timestamptz, error_code text, logout_confirmed boolean, token_retired boolean
);
alter table e2_cleanup_identity.recurrence enable row level security;
alter table e2_cleanup_identity.recurring_cycles enable row level security;
revoke all on e2_cleanup_identity.recurrence,e2_cleanup_identity.recurring_cycles from public,anon,authenticated,service_role,supabase_auth_admin;
create function e2_cleanup_identity.recurring_scope_hash() returns bytea language sql stable security invoker set search_path='' as $$
 select sha256(convert_to(coalesce(string_agg(submission_id::text,',' order by submission_id),''),'UTF8')) from e2_cleanup_identity.cleanup_scope
$$;
-- Private SQL operator only. No browser/API wrapper or automatic permission renewal.
create function e2_cleanup_identity.arm_recurring(until_time timestamptz,cadence_seconds integer,cycle_limit integer,owned_job bigint default null)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare s e2_cleanup_identity.state; ref text;
begin
 perform pg_advisory_xact_lock(61206001);
 if until_time is null or until_time<=clock_timestamp()+interval '6 minutes' or until_time>clock_timestamp()+interval '31 days'
  or cadence_seconds is null or cadence_seconds not between 3600 and 86400 or cycle_limit is null or cycle_limit not between 1 and 744 then raise exception 'Explicit bounded cadence required';end if;
 if exists(select 1 from e2_cleanup_identity.recurrence where enabled or active_cycle is not null or reconciliation_required)
  or exists(select 1 from e2_cleanup_identity.cleanup_scheduler where enabled)
  or exists(select 1 from e2_cleanup_identity.scheduler where enabled)
  or exists(select 1 from e2_cleanup_identity.cleanup_runs where phase='prepared')
  or exists(select 1 from e2_cleanup_identity.operation_lease where token is not null)
  or exists(select 1 from public.assisted_cleanup_config where enabled or endpoint is not null)
  or exists(select 1 from e2_cleanup_identity.cleanup_control where enabled) then raise exception 'Existing operation requires reconciliation';end if;
 select * into s from e2_cleanup_identity.state where singleton;
 if s.user_id is null or s.phase<>'ready' or s.pending_secret_id is not null or s.allowed_session is not null
  or exists(select 1 from public.staff_memberships where user_id=s.user_id)
  or not exists(select 1 from auth.users where id=s.user_id and role='e2_cleanup_worker_test' and email_confirmed_at is not null and (banned_until is null or banned_until<clock_timestamp())) then raise exception 'Identity unavailable';end if;
 select project_ref into ref from e2_cleanup_identity.release_binding where singleton;
 if ref is null or ref !~ '^[a-z0-9]{20}$' or not exists(select 1 from e2_cleanup_identity.cleanup_scope) then raise exception 'Explicit project and scope required';end if;
 if owned_job is not null and not exists(select 1 from cron.job where jobid=owned_job and jobname='e2-assisted-cleanup-recurring' and command='select e2_cleanup_identity.recurring_tick();') then raise exception 'Dedicated job mismatch';end if;
 update e2_cleanup_identity.recurrence set enabled=true,authorization_until=until_time,interval_seconds=cadence_seconds,max_cycles=cycle_limit,
  cycles_started=0,next_due=clock_timestamp(),active_cycle=null,expected_principal=s.user_id,expected_revision=s.revision,expected_project_ref=ref,
  scope_hash=e2_cleanup_identity.recurring_scope_hash(),job_id=owned_job,last_result='armed',job_cancelled=null,updated_at=clock_timestamp() where singleton;
 return jsonb_build_object('armed',true,'automaticScopeEnrollment',false,'intervalSeconds',cadence_seconds,'cycleLimit',cycle_limit);
end $$;
create function e2_cleanup_identity.halt_recurring(reason text) returns jsonb language plpgsql security invoker set search_path='' as $$
declare c e2_cleanup_identity.recurrence; x e2_cleanup_identity.recurring_cycles; r e2_cleanup_identity.cleanup_runs;
 token_value text; reply extensions.http_response; run_token uuid; session_value uuid; secret_value uuid; logout_ok boolean:=null; retired boolean:=null; cancelled boolean:=null;
begin
 perform pg_advisory_xact_lock(61206001);
 if reason not in ('operator_stop','authorization_expired','cycle_limit','binding_changed','scope_changed','identity_changed','operation_conflict','cycle_deadline','receipt_missing','worker_failed','controller_failed','job_changed') then raise exception 'Invalid stop reason';end if;
 select * into c from e2_cleanup_identity.recurrence where singleton;
 update e2_cleanup_identity.recurrence set enabled=false,last_result=reason,updated_at=clock_timestamp() where singleton;
 -- First close every worker gate. Stopping never marks an uncertain deletion complete.
 update e2_cleanup_identity.cleanup_scheduler set enabled=false where singleton;
 update e2_cleanup_identity.cleanup_control set enabled=false where singleton;
 update public.assisted_cleanup_config set enabled=false,endpoint=null where singleton;
 select * into x from e2_cleanup_identity.recurring_cycles where id=c.active_cycle;
 select * into r from e2_cleanup_identity.cleanup_runs where id=x.run_id;
 if (r.id is not null and r.phase='prepared') or (x.lease_id is not null and (
  exists(select 1 from e2_cleanup_identity.state where allowed_session=x.session_id)
  or exists(select 1 from e2_cleanup_identity.operation_lease where token=x.lease_id)
  or exists(select 1 from vault.decrypted_secrets where id=x.jwt_secret_id and decrypted_secret<>'retired'))) then
  run_token:=coalesce(x.lease_id,r.id);session_value:=coalesce(x.session_id,r.session_id);secret_value:=coalesce(x.jwt_secret_id,r.jwt_secret_id);
  update e2_cleanup_identity.state set allowed_session=null,enabled_until=null where allowed_session=session_value;
  update e2_cleanup_identity.operation_lease set token=null,expires_at=null where token=run_token;
  begin
   select decrypted_secret::jsonb->>'jwt' into token_value from vault.decrypted_secrets where id=secret_value;
   if token_value is not null then reply:=e2_cleanup_identity.test_http('/auth/v1/logout?scope=local','{}'::jsonb,token_value);logout_ok:=(reply.status=204);end if;
  exception when others then logout_ok:=false;end;
  token_value:=null;
  begin perform vault.update_secret(secret_value,'retired');select exists(select 1 from vault.decrypted_secrets where id=secret_value and decrypted_secret='retired') into retired;exception when others then retired:=false;end;
  update e2_cleanup_identity.cleanup_runs set phase='failed',error_code='recurrence_stopped',finished_at=clock_timestamp(),logout_status=reply.status where id=run_token;
 end if;
 if x.id is not null then
  update e2_cleanup_identity.recurring_cycles set phase=case when reason='operator_stop' then 'stopped' else 'failed' end,
   error_code=reason,finished_at=clock_timestamp(),logout_confirmed=logout_ok,token_retired=retired
   where id=x.id and phase in ('starting','prepared');
 end if;
 update e2_cleanup_identity.recurrence set active_cycle=null where singleton;
 -- Scheduler catalog failure must not roll back the authorization stop.
 if c.job_id is not null then
  cancelled:=false;
  begin
   if not exists(select 1 from cron.job where jobid=c.job_id) then
    cancelled:=true; -- repeated stop after successful removal is already complete
   elsif exists(select 1 from cron.job where jobid=c.job_id and jobname='e2-assisted-cleanup-recurring' and command='select e2_cleanup_identity.recurring_tick();') then
    cancelled:=cron.unschedule(c.job_id);
   end if;
  exception when others then cancelled:=false;end;
 end if;
 update e2_cleanup_identity.recurrence set job_cancelled=cancelled,
  reconciliation_required=reconciliation_required or reason in ('controller_failed','receipt_missing','worker_failed') or logout_ok is false or retired is false or cancelled is false
  where singleton;
 return jsonb_build_object('enabled',false,'reason',reason,'logoutConfirmed',logout_ok,'tokenRetired',retired,'jobCancelled',cancelled,'reconciliationRequired',(select reconciliation_required from e2_cleanup_identity.recurrence where singleton));
end $$;
create function e2_cleanup_identity.stop_recurring() returns jsonb language sql security invoker set search_path='' as $$
 select e2_cleanup_identity.halt_recurring('operator_stop')
$$;
create function e2_cleanup_identity.recurring_tick() returns void language plpgsql security invoker set search_path='' as $$
declare c e2_cleanup_identity.recurrence; s e2_cleanup_identity.state; x e2_cleanup_identity.recurring_cycles;
 r e2_cleanup_identity.cleanup_runs; cycle_id uuid; deadline_value timestamptz; ids uuid[];
begin
 if not pg_try_advisory_xact_lock(61206001) then return;end if;
 select * into c from e2_cleanup_identity.recurrence where singleton;
 if not c.enabled then return;end if;
 if c.authorization_until is null or c.authorization_until<=clock_timestamp() then perform e2_cleanup_identity.halt_recurring('authorization_expired');return;end if;
 if not exists(select 1 from e2_cleanup_identity.release_binding where singleton and project_ref=c.expected_project_ref) then perform e2_cleanup_identity.halt_recurring('binding_changed');return;end if;
 if c.scope_hash is distinct from e2_cleanup_identity.recurring_scope_hash() then perform e2_cleanup_identity.halt_recurring('scope_changed');return;end if;
 select * into s from e2_cleanup_identity.state where singleton; -- Never lock identity/lease across the worker HTTP request.
 if s.user_id is distinct from c.expected_principal or s.revision is distinct from c.expected_revision or s.phase is distinct from 'ready'
  or s.pending_secret_id is not null or exists(select 1 from public.staff_memberships where user_id=s.user_id)
  or not exists(select 1 from auth.users where id=s.user_id and role='e2_cleanup_worker_test' and email_confirmed_at is not null and (banned_until is null or banned_until<clock_timestamp())) then perform e2_cleanup_identity.halt_recurring('identity_changed');return;end if;
 if c.job_id is not null and not exists(select 1 from cron.job where jobid=c.job_id and jobname='e2-assisted-cleanup-recurring' and command='select e2_cleanup_identity.recurring_tick();') then perform e2_cleanup_identity.halt_recurring('job_changed');return;end if;
 if c.active_cycle is null then
  if c.cycles_started>=c.max_cycles then perform e2_cleanup_identity.halt_recurring('cycle_limit');return;end if;
  if c.next_due is null or c.next_due>clock_timestamp() then return;end if;
  if exists(select 1 from e2_cleanup_identity.cleanup_runs where phase='prepared') or exists(select 1 from e2_cleanup_identity.cleanup_scheduler where enabled)
   or exists(select 1 from e2_cleanup_identity.scheduler where enabled) or s.allowed_session is not null then perform e2_cleanup_identity.halt_recurring('operation_conflict');return;end if;
  -- Rotation/provisioning owns this same persisted lease; do not consume a cycle while busy.
  if exists(select 1 from e2_cleanup_identity.operation_lease where token is not null and expires_at>clock_timestamp()) then return;end if;
  cycle_id:=gen_random_uuid();deadline_value:=least(c.authorization_until,clock_timestamp()+interval '5 minutes');
  insert into e2_cleanup_identity.recurring_cycles(id,started_at,deadline,phase) values(cycle_id,transaction_timestamp(),deadline_value,'starting') returning * into x;
  update e2_cleanup_identity.recurrence set active_cycle=cycle_id,cycles_started=cycles_started+1,updated_at=clock_timestamp() where singleton;
  -- transaction_timestamp matches cleanup_runs.started_at's default now().
  update e2_cleanup_identity.cleanup_scheduler set enabled=true,expires_at=deadline_value,armed_at=transaction_timestamp(),job_id=null,ticks=0 where singleton;
  update e2_cleanup_identity.cleanup_control set enabled=true,expires_at=deadline_value where singleton;
  update public.assisted_cleanup_config set enabled=true,endpoint=null where singleton;
  perform e2_cleanup_identity.cleanup_tick();
  -- Capture the one-use lease/session before checking the receipt. A missing or
  -- additional receipt must not leave its server-side credentials orphaned.
  update e2_cleanup_identity.recurring_cycles p set lease_id=l.token,session_id=identity_row.allowed_session,
   jwt_secret_id=(select v.id from vault.decrypted_secrets v where v.name='e2_test_cleanup_jwt_'||l.token::text)
   from e2_cleanup_identity.operation_lease l cross join e2_cleanup_identity.state identity_row
   where p.id=x.id and l.singleton and identity_row.singleton and identity_row.user_id=c.expected_principal;
  update e2_cleanup_identity.recurring_cycles p set run_id=q.id from e2_cleanup_identity.cleanup_runs q
   where p.id=x.id and q.id=p.lease_id and q.session_id=p.session_id and q.phase='prepared' and q.started_at=x.started_at;
  select array_agg(q.id) into ids from e2_cleanup_identity.cleanup_runs q where q.started_at>=x.started_at and not exists(select 1 from e2_cleanup_identity.recurring_cycles p where p.run_id=q.id and p.id<>x.id);
  if coalesce(cardinality(ids),0)<>1 then perform e2_cleanup_identity.halt_recurring('receipt_missing');return;end if;
  select * into r from e2_cleanup_identity.cleanup_runs where id=ids[1];
  select * into x from e2_cleanup_identity.recurring_cycles where id=x.id;
  if r.phase<>'prepared' then perform e2_cleanup_identity.halt_recurring('worker_failed');return;end if;
  if r.id is distinct from x.run_id or r.id is distinct from x.lease_id or r.session_id is distinct from x.session_id or r.jwt_secret_id is distinct from x.jwt_secret_id then
   perform e2_cleanup_identity.halt_recurring('receipt_missing');return;
  end if;
  update e2_cleanup_identity.recurring_cycles set phase='prepared' where id=x.id;
  update e2_cleanup_identity.recurrence set last_result='prepared' where singleton;
  return; -- Prepared identity must commit before any worker invocation.
 end if;
 select * into x from e2_cleanup_identity.recurring_cycles where id=c.active_cycle;
 if x.id is null or x.run_id is null then perform e2_cleanup_identity.halt_recurring('receipt_missing');return;end if;
 if x.started_at=transaction_timestamp() then return;end if; -- even repeated calls in one transaction cannot execute
 if x.deadline<=clock_timestamp() then perform e2_cleanup_identity.halt_recurring('cycle_deadline');return;end if;
 select * into r from e2_cleanup_identity.cleanup_runs where id=x.run_id;
 if r.phase is distinct from 'prepared' or (select count(*) from e2_cleanup_identity.cleanup_runs where phase='prepared')<>1
  or not exists(select 1 from e2_cleanup_identity.cleanup_scheduler where enabled and armed_at=x.started_at and job_id is null) then perform e2_cleanup_identity.halt_recurring('operation_conflict');return;end if;
 perform e2_cleanup_identity.cleanup_tick();
 select * into r from e2_cleanup_identity.cleanup_runs where id=x.run_id;
 if r.phase not in ('complete','skipped','remaining') or r.worker_status is distinct from 200 or r.worker_accepted is distinct from true or r.logout_status is distinct from 204 then perform e2_cleanup_identity.halt_recurring('worker_failed');return;end if;
 update e2_cleanup_identity.recurring_cycles set phase=r.phase,finished_at=clock_timestamp(),logout_confirmed=true,token_retired=true where id=x.id;
 update e2_cleanup_identity.recurrence set active_cycle=null,next_due=clock_timestamp()+make_interval(secs=>interval_seconds),last_result=r.phase,updated_at=clock_timestamp() where singleton;
 if c.cycles_started>=c.max_cycles then perform e2_cleanup_identity.halt_recurring('cycle_limit');end if;
exception when others then
 -- A worker's external Storage effects cannot be rolled back with this transaction.
 -- The controller never synthesizes a success receipt after such uncertainty.
 perform e2_cleanup_identity.halt_recurring('controller_failed');
end $$;
-- Claim selection AND each pre-delete check see the same current authorization.
-- An idle disabled controller preserves the independently authorized bounded mode.
create function e2_cleanup_identity.recurring_authorization_valid() returns boolean language sql stable security invoker set search_path='' as $$
 select coalesce((select
  (not c.enabled and c.active_cycle is null and not c.reconciliation_required)
  or (c.enabled and c.authorization_until>now() and not c.reconciliation_required
   and c.scope_hash=e2_cleanup_identity.recurring_scope_hash()
   and exists(select 1 from e2_cleanup_identity.release_binding b where b.singleton and b.project_ref=c.expected_project_ref)
   and exists(select 1 from e2_cleanup_identity.recurring_cycles x where x.id=c.active_cycle and x.phase='prepared' and x.deadline>now())
   and exists(select 1 from e2_cleanup_identity.state s join auth.users u on u.id=s.user_id
    where s.singleton and s.user_id=c.expected_principal and s.revision=c.expected_revision and s.phase='ready' and s.pending_secret_id is null
    and u.role='e2_cleanup_worker_test' and (u.banned_until is null or u.banned_until<now())
    and not exists(select 1 from public.staff_memberships m where m.user_id=s.user_id)))
  from e2_cleanup_identity.recurrence c where singleton),false)
$$;
create or replace function public.e2_test_cleanup_context() returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('principal',s.user_id,'enabled',c.enabled and c.expires_at>now() and a.enabled and e2_cleanup_identity.recurring_authorization_valid())
 from e2_cleanup_identity.state s cross join e2_cleanup_identity.cleanup_control c cross join public.assisted_cleanup_config a
$$;
create or replace function public.e2_test_cleanup_allowed(target uuid) returns boolean language sql stable security definer set search_path='' as $$
 select e2_cleanup_identity.recurring_authorization_valid()
  and exists(select 1 from e2_cleanup_identity.cleanup_scope s cross join e2_cleanup_identity.cleanup_control c where s.submission_id=target and c.enabled and c.expires_at>now())
  and public.e2_assisted_cleanup_eligible(target)
$$;
revoke all on function public.e2_test_cleanup_context(),public.e2_test_cleanup_allowed(uuid) from public,anon,authenticated;
grant execute on function public.e2_test_cleanup_context(),public.e2_test_cleanup_allowed(uuid) to service_role;
revoke all on function e2_cleanup_identity.recurring_authorization_valid() from public,anon,authenticated,service_role,supabase_auth_admin;
-- Private operator health read: no JWTs, passwords, object paths or customer data.
create function e2_cleanup_identity.recurring_status() returns jsonb language sql stable security invoker set search_path='' as $$
 select jsonb_build_object('enabled',c.enabled,'lastResult',c.last_result,'authorizationUntil',c.authorization_until,
  'nextDue',c.next_due,'cyclesStarted',c.cycles_started,'cycleLimit',c.max_cycles,'intervalSeconds',c.interval_seconds,
  'reconciliationRequired',c.reconciliation_required,'jobCancelled',c.job_cancelled,
  'pendingCycle',c.active_cycle is not null,
  'overdue',c.enabled and c.active_cycle is null and c.next_due<now()-make_interval(secs=>c.interval_seconds),
  'attentionRequired',c.reconciliation_required or c.job_cancelled is false
   or (c.enabled and c.authorization_until<=now())
   or (c.enabled and c.active_cycle is null and c.next_due<now()-make_interval(secs=>c.interval_seconds)),
  'lastCycle',(select jsonb_build_object('phase',x.phase,'finishedAt',x.finished_at,'errorCode',x.error_code,'logoutConfirmed',x.logout_confirmed,'tokenRetired',x.token_retired)
   from e2_cleanup_identity.recurring_cycles x order by x.started_at desc,x.id desc limit 1))
 from e2_cleanup_identity.recurrence c where singleton
$$;
revoke all on function e2_cleanup_identity.recurring_status() from public,anon,authenticated,service_role,supabase_auth_admin;
revoke all on function e2_cleanup_identity.recurring_scope_hash(),e2_cleanup_identity.arm_recurring(timestamptz,integer,integer,bigint),e2_cleanup_identity.halt_recurring(text),e2_cleanup_identity.stop_recurring(),e2_cleanup_identity.recurring_tick() from public,anon,authenticated,service_role,supabase_auth_admin;
commit;
