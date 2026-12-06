begin;
create table e2_cleanup_identity.cleanup_scope(submission_id uuid primary key references public.intake_submissions(id));
create table e2_cleanup_identity.cleanup_control(singleton boolean primary key default true check(singleton),enabled boolean not null default false,expires_at timestamptz);
insert into e2_cleanup_identity.cleanup_control(singleton)values(true);
alter table e2_cleanup_identity.cleanup_scope enable row level security;
alter table e2_cleanup_identity.cleanup_control enable row level security;
revoke all on e2_cleanup_identity.cleanup_scope,e2_cleanup_identity.cleanup_control from public,anon,authenticated,service_role,supabase_auth_admin;
create function public.e2_test_cleanup_context() returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('principal',s.user_id,'enabled',c.enabled and c.expires_at>now() and a.enabled)
 from e2_cleanup_identity.state s cross join e2_cleanup_identity.cleanup_control c cross join public.assisted_cleanup_config a
$$;
create function public.e2_test_cleanup_allowed(target uuid) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from e2_cleanup_identity.cleanup_scope s cross join e2_cleanup_identity.cleanup_control c where s.submission_id=target and c.enabled and c.expires_at>now()) and public.e2_assisted_cleanup_eligible(target)
$$;
revoke all on function public.e2_test_cleanup_context(),public.e2_test_cleanup_allowed(uuid) from public,anon,authenticated;
grant execute on function public.e2_test_cleanup_context(),public.e2_test_cleanup_allowed(uuid) to service_role;
create or replace function public.e2_claim_assisted_cleanup() returns jsonb language plpgsql security definer set search_path='' as $$
declare s public.intake_submissions;j public.assisted_cleanup_jobs;token uuid;
begin
 if not exists(select 1 from public.assisted_cleanup_config where singleton and enabled) then return null;end if;
 select a.* into s from public.intake_submissions a left join public.assisted_cleanup_jobs q on q.submission_id=a.id
 where public.e2_test_cleanup_allowed(a.id) and public.e2_assisted_cleanup_eligible(a.id) and (q.submission_id is null or (q.completed_at is null and q.next_attempt_at<=now() and (q.lease_until is null or q.lease_until<=now())))
 order by coalesce(q.next_attempt_at,a.expires_at),a.id limit 1 for update of a skip locked;
 if not found then return null;end if;
 -- Recheck after obtaining the row lock, not only the earlier query snapshot.
 if not public.e2_test_cleanup_allowed(s.id) or not public.e2_assisted_cleanup_eligible(s.id) then return null;end if;
 update public.intake_submissions set assisted_cleanup_started_at=coalesce(assisted_cleanup_started_at,now()) where id=s.id;
 token:=gen_random_uuid();
 insert into public.assisted_cleanup_jobs(submission_id,lease,lease_until,attempts,last_result) values(s.id,token,now()+interval '2 minutes',1,'pending')
 on conflict(submission_id) do update set lease=excluded.lease,lease_until=excluded.lease_until,attempts=assisted_cleanup_jobs.attempts+1,last_result=case when assisted_cleanup_jobs.lease_until is not null then 'worker_timeout' else assisted_cleanup_jobs.last_result end,updated_at=now();
 return jsonb_build_object('id',s.id,'lease',token);
end $$;

commit;
