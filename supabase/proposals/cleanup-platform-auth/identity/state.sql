-- Isolated service identity support. No cron, deletion worker or business grants.
begin;
create schema e2_cleanup_identity;
revoke all on schema e2_cleanup_identity from public,anon,authenticated;
create table e2_cleanup_identity.state(
 singleton boolean primary key default true check(singleton), user_id uuid unique not null,
 secret_id uuid not null, pending_secret_id uuid, revision bigint not null default 1,
 phase text not null check(phase in ('ready','rotating','revoked')),
 allowed_session uuid, enabled_until timestamptz, updated_at timestamptz not null default now()
);
alter table e2_cleanup_identity.state enable row level security;
revoke all on e2_cleanup_identity.state from public,anon,authenticated;
grant usage on schema e2_cleanup_identity to supabase_auth_admin;
grant select(user_id) on e2_cleanup_identity.state to supabase_auth_admin;
create policy hook_identity on e2_cleanup_identity.state for select to supabase_auth_admin using(true);
-- Only this service identity receives a five-minute JWT. Other test users unchanged.
create function public.e2_cleanup_token_hook(event jsonb) returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare claims jsonb; uid uuid;
begin
 select user_id into uid from e2_cleanup_identity.state where user_id=(event->>'user_id')::uuid;
 if uid is null then return event;end if;
 claims:=event->'claims';
 if claims->>'role'<>'e2_cleanup_worker_test' then raise exception 'Service identity role mismatch';end if;
 claims:=jsonb_set(claims,'{exp}',to_jsonb(least((claims->>'exp')::bigint,(claims->>'iat')::bigint+300)));
 return jsonb_set(event,'{claims}',claims);
end $$;
revoke all on function public.e2_cleanup_token_hook(jsonb) from public,anon,authenticated,service_role;
grant execute on function public.e2_cleanup_token_hook(jsonb) to supabase_auth_admin;
-- Service-only credential operations. Plaintext never returned to the browser/tool.
create function public.e2_cleanup_identity_control(op text, payload jsonb default '{}'::jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare s e2_cleanup_identity.state; v uuid; p text;
begin
 if auth.role() is distinct from 'service_role' then raise exception 'Service only';end if;
 perform pg_advisory_xact_lock(61205007);
 select * into s from e2_cleanup_identity.state where singleton for update;
 if op='admin' then
  return to_jsonb(exists(select 1 from auth.users u join public.staff_memberships m on m.user_id=u.id join auth.sessions a on a.user_id=u.id
   where u.id=(payload->>'user_id')::uuid and a.id=(payload->>'session_id')::uuid and (a.not_after is null or a.not_after>now())
   and u.email='e2-fixture-owner@example.test' and m.role='super_admin' and m.active));
 elsif op='provision' then
  if s.user_id is not null then raise exception 'Already provisioned';end if;
  v:=(payload->>'user_id')::uuid;p:=payload->>'password';
  if p is null or length(p)<64 or not exists(select 1 from auth.users where id=v and email='e2-cleanup-service@example.test' and role='e2_cleanup_worker_test' and email_confirmed_at is not null) then raise exception 'Identity mismatch';end if;
  insert into e2_cleanup_identity.state(user_id,secret_id,phase) values(v,vault.create_secret(p,'e2_cleanup_test_password_v1','Dedicated test worker; no business role'), 'ready');
 elsif s.user_id is null then return null;
 elsif op='read' then
  select decrypted_secret into p from vault.decrypted_secrets where id=coalesce(s.pending_secret_id,s.secret_id);
  return jsonb_build_object('user_id',s.user_id,'phase',s.phase,'revision',s.revision,'password',p);
 elsif op='stage_rotation' then
  if s.phase<>'ready' or s.pending_secret_id is not null then raise exception 'Rotation state mismatch';end if;
  p:=payload->>'password';if p is null or length(p)<64 then raise exception 'Credential too short';end if;
  v:=vault.create_secret(p,'e2_cleanup_test_password_v'||(s.revision+1)::text,'Pending server-side password rotation');
  update e2_cleanup_identity.state set phase='rotating',pending_secret_id=v,allowed_session=null,enabled_until=null,updated_at=now() where singleton;
 elsif op='commit_rotation' then
  if s.phase<>'rotating' or s.pending_secret_id is null then raise exception 'Rotation state mismatch';end if;
  update e2_cleanup_identity.state set secret_id=pending_secret_id,pending_secret_id=null,revision=revision+1,phase='ready',updated_at=now() where singleton;
 elsif op='allow_probe' then
  if s.phase<>'ready' then raise exception 'Inactive identity';end if;
  v:=(payload->>'session_id')::uuid;
  if not exists(select 1 from auth.sessions where id=v and user_id=s.user_id and (not_after is null or not_after>now())) then raise exception 'Session unavailable';end if;
  update e2_cleanup_identity.state set allowed_session=v,enabled_until=now()+interval '5 minutes',updated_at=now() where singleton;
 elsif op='check' then
  return to_jsonb(s.phase='ready' and s.user_id=(payload->>'user_id')::uuid and s.allowed_session=(payload->>'session_id')::uuid and s.enabled_until>now()
   and exists(select 1 from auth.sessions a join auth.users u on u.id=a.user_id where a.id=s.allowed_session and a.user_id=s.user_id and (a.not_after is null or a.not_after>now()) and u.role='e2_cleanup_worker_test' and (u.banned_until is null or u.banned_until<now()))
   and not exists(select 1 from public.staff_memberships where user_id=s.user_id));
 elsif op='disable' then
  update e2_cleanup_identity.state set allowed_session=null,enabled_until=null,updated_at=now() where singleton;
 elsif op='revoke' then
  update e2_cleanup_identity.state set phase='revoked',allowed_session=null,enabled_until=null,updated_at=now() where singleton;
 else raise exception 'Unsupported identity operation';end if;
 return jsonb_build_object('stored',true);
end $$;
revoke all on function public.e2_cleanup_identity_control(text,jsonb) from public,anon,authenticated;
grant execute on function public.e2_cleanup_identity_control(text,jsonb) to service_role;
commit;
