begin;

-- Do not reopen an internet-facing invitation or allow rewriting the
-- customer's original details. Only the assigned active Salesman may append
-- to a staff-assisted source when a tracked review or lender requests items.
create function public.e2_assisted_can_supplement(target uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select exists(
  select 1 from public.intake_submissions s join public.finance_cases c on c.intake_id=s.id
  where s.id=target and s.source='sales_assisted' and s.salesperson=auth.uid()
    and s.submitted_at is not null and c.selected_application_id is null and public.e2_intake_active_staff()
    and ((s.status='Needs information' and c.review_state<>'complete') or exists(
      select 1 from public.finance_applications a where a.case_id=c.id and a.submitted_at is not null and a.status='needs_information'))
 )
$$;
revoke all on function public.e2_assisted_can_supplement(uuid) from public,anon,authenticated;
create or replace function public.e2_intake_session(target uuid,nonce uuid,allow_received boolean default false)
returns public.intake_submissions language plpgsql security definer set search_path='' as $$
declare a public.intake_submissions;
begin
 select * into a from public.intake_submissions where id=target and write_hash=sha256(convert_to(nonce::text,'UTF8')) for update;
 if not found then raise exception 'Upload session unavailable.';end if;
 if a.source='sales_assisted' and (a.salesperson is distinct from auth.uid() or not public.e2_intake_active_staff()) then
  raise exception 'Upload session unavailable.';
 end if;
 if a.submitted_at is not null then
  if allow_received or (a.source='sales_assisted' and public.e2_assisted_can_supplement(a.id)) then return a;end if;
  raise exception 'These details have already been submitted.';
 end if;
 if a.expires_at<=now() then raise exception 'Upload session expired.';end if;
 if a.source<>'sales_assisted' then perform public.e2_intake_context(a.link_id);end if;
 return a;
end $$;

create or replace function public.e2_staff_intake_object(object_path text, file_state text)
returns boolean language sql stable security definer set search_path='' as $$
 select public.e2_intake_active_staff() and exists(
  select 1 from public.intake_files f join public.intake_submissions s on s.id=f.submission_id
  where f.path=object_path and f.state=file_state and s.source='sales_assisted' and s.salesperson=auth.uid()
   and ((s.submitted_at is null and s.expires_at>now()) or public.e2_assisted_can_supplement(s.id))
 )
$$;

-- The main app uses this query to show a same-case upload action only to its owner.
create function public.e2_staff_intake_supplement_open(target uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select public.e2_assisted_can_supplement(target)
$$;
revoke all on function public.e2_staff_intake_supplement_open(uuid) from public,anon,authenticated;
grant execute on function public.e2_staff_intake_supplement_open(uuid) to authenticated;

-- Existing guest removal functions are service-only; staff-assisted records
-- may remove failed/pending files but may not remove any submitted ready file.
create or replace function public.e2_intake_remove_file(target uuid,nonce uuid,file_id uuid)
returns text language plpgsql security definer set search_path='' as $$
declare a public.intake_submissions;f public.intake_files;
begin
 a:=public.e2_intake_session(target,nonce);
 select * into f from public.intake_files where id=file_id and submission_id=target;
 if not found then return null;end if;
 if a.submitted_at is not null and f.state='ready' then raise exception 'Submitted documents are retained.';end if;
 update public.intake_files set state='removing' where id=f.id;return f.path;
end $$;
-- Forget is only a cleanup after removal and must not erase the submitted audit.
create or replace function public.e2_intake_forget_file(target uuid,nonce uuid,file_id uuid)
returns void language plpgsql security definer set search_path='' as $$
declare a public.intake_submissions;
begin
 a:=public.e2_intake_session(target,nonce);
 delete from public.intake_files f where id=file_id and submission_id=target
 and (a.submitted_at is null or f.state='removing')
 and not exists(select 1 from storage.objects o where o.bucket_id='intake-documents' and o.name=f.path);
end $$;

-- Existing review remains canonical. A supplement must be finalized before review.
create or replace function public.e2_review_finance_case(target uuid,expected_revision bigint,details_checked boolean,documents_checked boolean,missing_items text[],review_note text) returns public.finance_cases language plpgsql security definer set search_path='' as $$
declare c public.finance_cases;missing text[];complete boolean;begin
 if expected_revision is null then raise exception 'Case revision required.';end if;
 c:=public.e2_finance_lock_case(target,expected_revision,'sales');
 if not public.e2_finance_text_list(missing_items) or length(btrim(coalesce(review_note,''))) not between 1 and 2000 then raise exception 'Add a review note and valid missing items.';end if;
 select coalesce(array_agg(distinct x),'{}'::text[]) into missing from unnest(missing_items||public.e2_finance_required_missing(target)) x;
 if exists(select 1 from public.intake_files f join public.intake_submissions s on s.id=f.submission_id
   where s.id=c.intake_id and s.source='sales_assisted' and f.state<>'ready')
 then missing:=array_append(missing,'Finish or remove incomplete staff uploads');end if;
 complete:=details_checked is true and documents_checked is true and cardinality(missing)=0;
 if complete then
  if c.loan_id is not null then perform public.e2_validate_loan_details(s.details,true,(s.vehicle_summary->>'price')::numeric) from public.loan_applications s where s.id=c.loan_id;
  else perform public.e2_validate_intake_details(s.details,true,(s.vehicle_summary->>'price')::numeric) from public.intake_submissions s where s.id=c.intake_id;end if;
 end if;
 if not complete and cardinality(missing)=0 then missing:=array['Salesman must confirm customer details and document readability/completeness'];end if;
 update public.finance_cases set review_state=case when complete then 'complete' else 'needs_information' end,
 missing_items=missing,review_note=btrim(e2_review_finance_case.review_note),reviewed_by=auth.uid(),reviewed_at=now(),
 reviewed_content_revision=case when complete then content_revision else null end,revision=revision+1,updated_at=now() where id=target returning * into c;
 if complete and c.handed_at is not null then
  -- Rechecking a correction closes the customer edit window without routing the case again.
  if c.loan_id is not null then update public.loan_applications set status=case when c.selected_application_id is not null then 'Outcome recorded' when exists(select 1 from public.finance_applications a where a.case_id=target and a.submitted_at is not null) then 'Submitted to financier' else 'Ready for financier' end,revision=revision+1,updated_at=now() where id=c.loan_id;
  else update public.intake_submissions set status=case when c.selected_application_id is not null then 'Outcome recorded' when exists(select 1 from public.finance_applications a where a.case_id=target and a.submitted_at is not null) then 'Submitted to financier' else 'Sent to Office' end,revision=revision+1,updated_at=now() where id=c.intake_id;end if;
 end if;
 if not complete then
  update public.finance_applications set status='draft',reviewed_at=null,reviewed_by=null,reviewed_content_revision=null,review_note=null,revision=revision+1,updated_at=now() where case_id=target and submitted_at is null;
  if c.loan_id is not null then update public.loan_applications set status='Needs information',revision=revision+1,updated_at=now() where id=c.loan_id;
  else update public.intake_submissions set status='Needs information',revision=revision+1,updated_at=now() where id=c.intake_id;end if;
 end if;
 insert into public.finance_events(case_id,actor,event,note,evidence) values(target,auth.uid(),case when complete then 'sales_review_complete' else 'missing_information' end,btrim(review_note),jsonb_build_object('content_revision',c.content_revision,'missing_items',missing,'details_checked',details_checked is true,'documents_checked',documents_checked is true));
 return c;
end;$$;
commit;
