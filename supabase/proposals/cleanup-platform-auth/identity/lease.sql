begin;
-- Serializes server-side credential management across Auth API transactions.
create table e2_cleanup_identity.operation_lease(singleton boolean primary key default true check(singleton), token uuid, expires_at timestamptz);
insert into e2_cleanup_identity.operation_lease(singleton) values(true);
alter table e2_cleanup_identity.operation_lease enable row level security;
revoke all on e2_cleanup_identity.operation_lease from public,anon,authenticated,service_role,supabase_auth_admin;
alter table e2_cleanup_identity.state add column re_enrolling boolean not null default false;
alter function public.e2_cleanup_identity_control(text,jsonb) rename to e2_cleanup_identity_control_v1;
revoke all on function public.e2_cleanup_identity_control_v1(text,jsonb) from public,anon,authenticated,service_role;
create function public.e2_cleanup_identity_control(op text,payload jsonb default '{}'::jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare held e2_cleanup_identity.operation_lease; s e2_cleanup_identity.state; v uuid; p text; result jsonb;
begin
 if auth.role() is distinct from 'service_role' then raise exception 'Service only';end if;
 perform pg_advisory_xact_lock(61205007);
 if op in ('admin','check') then return public.e2_cleanup_identity_control_v1(op,payload);end if;
 select * into held from e2_cleanup_identity.operation_lease where singleton for update;
 v:=(payload->>'_lease')::uuid;
 if op='acquire' then
  if v is null or (held.expires_at>clock_timestamp() and held.token is distinct from v) then return 'false'::jsonb;end if;
  update e2_cleanup_identity.operation_lease set token=v,expires_at=clock_timestamp()+interval '180 seconds' where singleton;
  return 'true'::jsonb;
 elsif op='release' then
  if v is not null and held.token=v then update e2_cleanup_identity.operation_lease set token=null,expires_at=null where singleton;end if;
  return 'true'::jsonb;
 end if;
 if v is null or held.token is distinct from v or held.expires_at is null or held.expires_at<=clock_timestamp() then raise exception 'Operation lease unavailable';end if;
 select * into s from e2_cleanup_identity.state where singleton for update;
 if op='stage_reenroll' then
  if s.phase is distinct from 'revoked' or s.pending_secret_id is not null then raise exception 'Re-enrollment state mismatch';end if;
  p:=payload->>'password';if p is null or length(p)<>64 then raise exception 'Credential length mismatch';end if;
  v:=vault.create_secret(p,'e2_cleanup_test_password_v'||(s.revision+1)::text,'Explicit test service re-enrollment');
  update e2_cleanup_identity.state set phase='rotating',re_enrolling=true,pending_secret_id=v,allowed_session=null,enabled_until=null,updated_at=now() where singleton;
  return '{"stored":true}'::jsonb;
 end if;
 result:=public.e2_cleanup_identity_control_v1(op,payload-'_lease');
 if op='read' and result is not null then return result||jsonb_build_object('re_enrolling',s.re_enrolling);end if;
 if op='commit_rotation' then update e2_cleanup_identity.state set re_enrolling=false where singleton;end if;
 return result;
end $$;
revoke all on function public.e2_cleanup_identity_control(text,jsonb) from public,anon,authenticated;
grant execute on function public.e2_cleanup_identity_control(text,jsonb) to service_role;
commit;
