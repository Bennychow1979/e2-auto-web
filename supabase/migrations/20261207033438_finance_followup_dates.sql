begin;

-- Optional, internal reminders only. Existing rows remain unscheduled.
alter table public.finance_applications
 add column next_followup_on date,
 add column followup_note text not null default '' check(length(followup_note)<=2000),
 add constraint finance_followup_active check(next_followup_on is null or
  (submitted_at is not null and status in ('submitted','under_review','needs_information')));
create index finance_followup_due_idx on public.finance_applications(case_id,next_followup_on)
 where next_followup_on is not null and status in ('submitted','under_review','needs_information');

-- Unnamed row arguments are PostgREST computed fields, not public RPC inputs.
-- Read functions remain SECURITY INVOKER so application RLS also governs totals.
create function public.e2_finance_followup_state(public.finance_applications)
returns text language sql stable security invoker set search_path='' as $$
 select case when $1.next_followup_on is null or $1.submitted_at is null or $1.status not in ('submitted','under_review','needs_information') then null
  when $1.next_followup_on < (now() at time zone 'Asia/Kuala_Lumpur')::date then 'overdue'
  when $1.next_followup_on = (now() at time zone 'Asia/Kuala_Lumpur')::date then 'today'
  else 'scheduled' end;
$$;
create function public.e2_finance_followup_next(public.finance_cases)
returns date language sql stable security invoker set search_path='' as $$
 select min(a.next_followup_on) from public.finance_applications a where a.case_id=$1.id
 and a.next_followup_on is not null and a.status in ('submitted','under_review','needs_information');
$$;

-- Existing application lock verifies active assigned Office Admin / Super Admin,
-- case access, parent-before-child locking and optimistic revision on every write.
create function public.e2_save_finance_followup(target uuid,expected_revision bigint,action text,next_date date,note text)
returns public.finance_applications language plpgsql security definer set search_path='' as $$
declare a public.finance_applications; prior date; today date:=(now() at time zone 'Asia/Kuala_Lumpur')::date;
begin
 if auth.uid() is null then raise exception 'Staff sign in required.';end if;
 a:=public.e2_finance_lock_application(target,expected_revision);prior:=a.next_followup_on;
 if a.submitted_at is null or a.status not in ('submitted','under_review','needs_information') then raise exception 'Follow-up dates require an active submitted bank application.';end if;
 if action is null or action not in ('schedule','complete','cancel') then raise exception 'Choose a supported follow-up action.';end if;
 if length(btrim(coalesce(note,''))) not between 10 and 2000 then raise exception 'Add a follow-up note or reason (10-2000 characters).';end if;
 if action='schedule' and next_date is null then raise exception 'Choose the next follow-up date.';end if;
 if action in ('complete','cancel') and prior is null then raise exception 'No scheduled follow-up to complete or cancel.';end if;
 if action='cancel' and next_date is not null then raise exception 'Cancellation cannot set a next date.';end if;
 if next_date is not null and (not isfinite(next_date) or next_date<today or next_date>today+366) then raise exception 'Choose today or a date within the next 366 days (Malaysia time).';end if;
 update public.finance_applications set next_followup_on=next_date,followup_note=btrim(e2_save_finance_followup.note),revision=revision+1,updated_at=now()
 where id=target returning * into a;
 insert into public.finance_events(case_id,application_id,actor,event,note,evidence)
 values(a.case_id,a.id,auth.uid(),'followup_'||action,btrim(note),jsonb_build_object('previous_date',prior,'next_date',next_date,'timezone','Asia/Kuala_Lumpur'));
 return a;
end;$$;

-- Also applies to older clients recording an outcome. Never leave a terminal
-- bank's reminder overdue, or silently reuse it if that bank is later reopened.
create function public.e2_finance_close_followup() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
 if old.next_followup_on is not null and new.status not in ('submitted','under_review','needs_information') then
  new.next_followup_on:=null;new.followup_note:='';
  insert into public.finance_events(case_id,application_id,actor,event,note,evidence)
  values(new.case_id,new.id,auth.uid(),'followup_closed','Follow-up ended after lender status changed.',
   jsonb_build_object('previous_date',old.next_followup_on,'next_date',null,'status',new.status));
 end if;
 return new;
end;$$;
create trigger finance_close_followup before update of status on public.finance_applications
 for each row execute function public.e2_finance_close_followup();

revoke all on function public.e2_finance_followup_state(public.finance_applications),public.e2_finance_followup_next(public.finance_cases),
 public.e2_save_finance_followup(uuid,bigint,text,date,text),public.e2_finance_close_followup() from public,anon,authenticated;
grant execute on function public.e2_finance_followup_state(public.finance_applications),public.e2_finance_followup_next(public.finance_cases),
 public.e2_save_finance_followup(uuid,bigint,text,date,text) to authenticated;
notify pgrst,'reload schema';
commit;
