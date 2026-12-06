begin;
-- No schedules, extensions, endpoint, credentials or live activation are installed.
create table public.assisted_cleanup_config(singleton boolean primary key default true check(singleton),enabled boolean not null default false,endpoint text check(endpoint ~ '^https://[a-z0-9]{20}\.supabase\.co/functions/v1/e2-assisted-intake-cleanup$'));
insert into public.assisted_cleanup_config(singleton) values(true);
alter table public.intake_submissions add column assisted_cleanup_started_at timestamptz,add column assisted_cleanup_completed_at timestamptz;
create index assisted_cleanup_candidates on public.intake_submissions(expires_at,id) where source='sales_assisted' and submitted_at is null and handed_at is null and assisted_cleanup_completed_at is null;
create table public.assisted_cleanup_jobs(
 submission_id uuid primary key references public.intake_submissions(id),
 lease uuid,lease_until timestamptz,attempts integer not null default 0,
 next_attempt_at timestamptz not null default now(),completed_at timestamptz,
 last_result text check(last_result in ('pending','remaining','complete','storage_failed','verification_failed','worker_timeout')),
 updated_at timestamptz not null default now()
);
create table public.assisted_cleanup_dispatches(
 id uuid primary key default gen_random_uuid(),token_hash bytea not null,
 expires_at timestamptz not null default now()+interval '5 minutes',claimed_at timestamptz,request_id bigint
);
alter table public.assisted_cleanup_config enable row level security;
alter table public.assisted_cleanup_jobs enable row level security;
alter table public.assisted_cleanup_dispatches enable row level security;
revoke all on public.assisted_cleanup_config,public.assisted_cleanup_jobs,public.assisted_cleanup_dispatches from public,anon,authenticated;
grant select on public.assisted_cleanup_config,public.assisted_cleanup_jobs to service_role;
-- A source must be BOTH seven days old and 24h past its own expiry. Never select
-- received, handed, assigned or case-linked records, even if their expiry is old.
create function public.e2_assisted_cleanup_eligible(target uuid) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.intake_submissions s where s.id=target and s.source='sales_assisted'
 and s.status='Preparing' and s.submitted_at is null and s.handed_at is null and s.office_admin is null
 and s.assisted_cleanup_completed_at is null
 and greatest(s.expires_at,s.created_at+interval '7 days')<now()-interval '24 hours'
 and not exists(select 1 from public.finance_cases c where c.intake_id=s.id))
$$;
-- Persistent fence: a lease expiring never makes a deleting draft writable again.
create function public.e2_assisted_cleanup_fence() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if old.assisted_cleanup_started_at is not null then
  if (to_jsonb(new)-array['details','assisted_cleanup_completed_at','updated_at','revision']) is distinct from
     (to_jsonb(old)-array['details','assisted_cleanup_completed_at','updated_at','revision'])
     or (new.details is distinct from old.details and new.details<>'{}'::jsonb)
  then raise exception 'Expired staff draft is fenced for cleanup.';end if;
 end if;
 return new;
end $$;
create trigger assisted_cleanup_fence before update on public.intake_submissions for each row execute function public.e2_assisted_cleanup_fence();
create function public.e2_assisted_cleanup_file_fence() returns trigger language plpgsql security definer set search_path='' as $$
declare started timestamptz;
begin
 select assisted_cleanup_started_at into started from public.intake_submissions where id=new.submission_id for share;
 if started is not null then raise exception 'Expired staff draft is fenced for cleanup.';end if;
 return new;
end $$;
create trigger assisted_cleanup_file_fence before insert or update on public.intake_files for each row execute function public.e2_assisted_cleanup_file_fence();
create function public.e2_assisted_cleanup_case_fence() returns trigger language plpgsql security definer set search_path='' as $$
declare started timestamptz;
begin
 if new.intake_id is not null then
  select assisted_cleanup_started_at into started from public.intake_submissions where id=new.intake_id for share;
  if started is not null then raise exception 'Expired staff draft is fenced for cleanup.';end if;
 end if;
 return new;
end $$;
create trigger assisted_cleanup_case_fence before insert or update of intake_id on public.finance_cases for each row execute function public.e2_assisted_cleanup_case_fence();
-- Storage INSERT policy locks the parent until the object transaction commits.
-- Claim's UPDATE lock serializes with it; a previously authorized upload cannot
-- commit after the cleanup fence. No storage schema or metadata is mutated here.
create or replace function public.e2_staff_intake_object(object_path text,file_state text)
returns boolean language plpgsql volatile security definer set search_path='' as $$
declare s public.intake_submissions;
begin
 if not public.e2_intake_active_staff() then return false;end if;
 select a.* into s from public.intake_submissions a join public.intake_files f on f.submission_id=a.id
 where f.path=object_path and f.state=file_state and a.source='sales_assisted' and a.salesperson=auth.uid() for share of a;
 if not found or s.assisted_cleanup_started_at is not null then return false;end if;
 return (s.submitted_at is null and s.expires_at>now()) or public.e2_assisted_can_supplement(s.id);
end $$;
-- Remove assisted drafts from the OLD opportunistic guest cleanup. Its ordinary
-- and AIRA scope is preserved; the new worker never calls either generic RPC.
create or replace function public.e2_intake_expired_files() returns table(id uuid,path text)
language sql stable security definer set search_path='' as $$
 select f.id,f.path from public.intake_files f join public.intake_submissions a on a.id=f.submission_id
 where a.source<>'sales_assisted' and a.submitted_at is null and a.expires_at<now()-interval '24 hours' order by f.created_at limit 30
$$;
create or replace function public.e2_intake_purge_expired(file_id uuid) returns void language sql security definer set search_path='' as $$
 delete from public.intake_files f using public.intake_submissions a where f.id=file_id and f.submission_id=a.id
 and a.source<>'sales_assisted' and a.submitted_at is null and a.expires_at<now()-interval '24 hours'
 and not exists(select 1 from storage.objects o where o.bucket_id='intake-documents' and o.name=f.path)
$$;
create function public.e2_dispatch_assisted_cleanup() returns uuid language plpgsql security definer set search_path='' as $$
declare endpoint text;ticket uuid;token text;request bigint;
begin
 perform pg_advisory_xact_lock(61204003);
 select c.endpoint into endpoint from public.assisted_cleanup_config c where c.singleton and c.enabled;
 if endpoint is null then return null;end if;
 if exists(select 1 from public.assisted_cleanup_dispatches where claimed_at is null and expires_at>now()) then return null;end if;
 -- Dispatch receipts retain hashes only and no customer information; seven days.
 delete from public.assisted_cleanup_dispatches where expires_at<now()-interval '7 days';
 token:='e2clean_'||replace(gen_random_uuid()::text||gen_random_uuid()::text,'-','');
 insert into public.assisted_cleanup_dispatches(token_hash) values(sha256(convert_to(token,'UTF8'))) returning id into ticket;
 select net.http_post(url:=endpoint,headers:=jsonb_build_object('Content-Type','application/json','Authorization','Bearer '||token),body:=jsonb_build_object('dispatch_id',ticket),timeout_milliseconds:=60000) into request;
 update public.assisted_cleanup_dispatches set request_id=request where id=ticket;return ticket;
end $$;
create function public.e2_claim_assisted_cleanup_dispatch(dispatch uuid,token text) returns boolean language plpgsql security definer set search_path='' as $$
begin
 if not exists(select 1 from public.assisted_cleanup_config where singleton and enabled) then return false;end if;
 update public.assisted_cleanup_dispatches set claimed_at=now() where id=dispatch and claimed_at is null and expires_at>now() and token_hash=sha256(convert_to(token,'UTF8'));
 return found;
end $$;
create function public.e2_claim_assisted_cleanup() returns jsonb language plpgsql security definer set search_path='' as $$
declare s public.intake_submissions;j public.assisted_cleanup_jobs;token uuid;
begin
 if not exists(select 1 from public.assisted_cleanup_config where singleton and enabled) then return null;end if;
 select a.* into s from public.intake_submissions a left join public.assisted_cleanup_jobs q on q.submission_id=a.id
 where public.e2_assisted_cleanup_eligible(a.id) and (q.submission_id is null or (q.completed_at is null and q.next_attempt_at<=now() and (q.lease_until is null or q.lease_until<=now())))
 order by coalesce(q.next_attempt_at,a.expires_at),a.id limit 1 for update of a skip locked;
 if not found then return null;end if;
 -- Recheck after obtaining the row lock, not only the earlier query snapshot.
 if not public.e2_assisted_cleanup_eligible(s.id) then return null;end if;
 update public.intake_submissions set assisted_cleanup_started_at=coalesce(assisted_cleanup_started_at,now()) where id=s.id;
 token:=gen_random_uuid();
 insert into public.assisted_cleanup_jobs(submission_id,lease,lease_until,attempts,last_result) values(s.id,token,now()+interval '2 minutes',1,'pending')
 on conflict(submission_id) do update set lease=excluded.lease,lease_until=excluded.lease_until,attempts=assisted_cleanup_jobs.attempts+1,last_result=case when assisted_cleanup_jobs.lease_until is not null then 'worker_timeout' else assisted_cleanup_jobs.last_result end,updated_at=now();
 return jsonb_build_object('id',s.id,'lease',token);
end $$;
create function public.e2_assisted_cleanup_files(target uuid,token uuid) returns jsonb language plpgsql security definer set search_path='' as $$
begin
 perform 1 from public.intake_submissions where id=target for update;
 if not exists(select 1 from public.assisted_cleanup_config where singleton and enabled) or not public.e2_assisted_cleanup_eligible(target)
 or not exists(select 1 from public.assisted_cleanup_jobs where submission_id=target and lease=token and lease_until>now() and completed_at is null) then raise exception 'Cleanup lease unavailable.';end if;
 return coalesce((select jsonb_agg(to_jsonb(f)) from (select id,path from public.intake_files where submission_id=target order by created_at,id limit 5) f),'[]'::jsonb);
end $$;
create function public.e2_finish_assisted_cleanup_file(target uuid,token uuid,file_id uuid) returns boolean language plpgsql security definer set search_path='' as $$
begin
 perform public.e2_assisted_cleanup_files(target,token);
 -- Only our application manifest can be removed, and only after Storage API
 -- succeeded and its object row is gone. Never DELETE storage.objects via SQL.
 if exists(select 1 from public.intake_files f join storage.objects o on o.bucket_id='intake-documents' and o.name=f.path where f.id=file_id and f.submission_id=target) then return false;end if;
 delete from public.intake_files where id=file_id and submission_id=target;return true;
end $$;
create function public.e2_finish_assisted_cleanup(target uuid,token uuid,outcome text) returns jsonb language plpgsql security definer set search_path='' as $$
declare done boolean;delay integer;
begin
 perform public.e2_assisted_cleanup_files(target,token);
 if outcome not in ('ok','storage_failed','verification_failed') or outcome is null then raise exception 'Invalid cleanup result.';end if;
 done:=outcome='ok' and not exists(select 1 from public.intake_files where submission_id=target)
 and not exists(select 1 from storage.objects where bucket_id='intake-documents' and name like target::text||'/%');
 if outcome='ok' and not done and not exists(select 1 from public.intake_files where submission_id=target) then outcome:='verification_failed';end if;
 if done then update public.intake_submissions set details='{}',assisted_cleanup_completed_at=now(),updated_at=now(),revision=revision+1 where id=target;end if;
 select least(3600,60*power(2,least(attempts-1,6)))::integer into delay from public.assisted_cleanup_jobs where submission_id=target;
 update public.assisted_cleanup_jobs set lease=null,lease_until=null,completed_at=case when done then now() else null end,
 last_result=case when done then 'complete' when outcome='ok' then 'remaining' else outcome end,
 next_attempt_at=now()+make_interval(secs=>case when outcome='ok' then 60 else delay end),updated_at=now() where submission_id=target;
 return jsonb_build_object('complete',done,'outcome',case when done then 'complete' when outcome='ok' then 'remaining' else outcome end);
end $$;
-- Supabase projects may grant function execute by default. Revoke explicitly.
revoke all on function public.e2_assisted_cleanup_eligible(uuid),public.e2_assisted_cleanup_fence(),public.e2_assisted_cleanup_file_fence(),public.e2_assisted_cleanup_case_fence(),public.e2_dispatch_assisted_cleanup(),public.e2_claim_assisted_cleanup_dispatch(uuid,text),public.e2_claim_assisted_cleanup(),public.e2_assisted_cleanup_files(uuid,uuid),public.e2_finish_assisted_cleanup_file(uuid,uuid,uuid),public.e2_finish_assisted_cleanup(uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.e2_claim_assisted_cleanup_dispatch(uuid,text),public.e2_claim_assisted_cleanup(),public.e2_assisted_cleanup_files(uuid,uuid),public.e2_finish_assisted_cleanup_file(uuid,uuid,uuid),public.e2_finish_assisted_cleanup(uuid,uuid,text) to service_role;
commit;
