-- Office Admin own assisted-application permission, packaged for release.
-- Requires assisted intake 001-003 and existing financing schema. Does not
-- replay historical/permanent-link migrations or change invitation lifetimes.
-- New permission: active Office Admin may originate an assisted application;
-- ownership, explicit coordinator handover and assigned-office processing stay.
begin;
create schema e2_assisted_private;
revoke all on schema e2_assisted_private from public,anon,authenticated,service_role;
create function e2_assisted_private.active_staff() returns boolean
language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.staff_memberships where user_id=auth.uid()
  and active and role in ('super_admin','admin','sales','office_admin'))
$$;
create function e2_assisted_private.owns_submission(target uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select e2_assisted_private.active_staff() and exists(
  select 1 from public.intake_submissions where id=target
   and source='sales_assisted' and salesperson=auth.uid())
$$;
revoke all on function e2_assisted_private.active_staff(),e2_assisted_private.owns_submission(uuid)
 from public,anon,authenticated,service_role;
-- These helpers are reachable only inside the existing guarded definer RPCs.
create or replace function public.e2_staff_intake_begin(request_id uuid,vehicle uuid,kind text,permission_confirmed boolean)
returns uuid language plpgsql security definer set search_path='' as $$
declare a public.intake_submissions; link uuid; summary jsonb;
begin
 if not e2_assisted_private.active_staff() then raise exception 'Active intake staff sign-in required.';end if;
 if request_id is null or vehicle is null or kind is null or kind not in ('worker','commission','self_employed') or permission_confirmed is distinct from true then
  raise exception 'Select a car and applicant type, and record customer permission first.';
 end if;
 perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text,61204001));
 select * into a from public.intake_submissions where id=request_id;
 if found then
  if a.source<>'sales_assisted' or a.salesperson<>auth.uid() or a.vehicle_id<>vehicle or a.applicant_type<>kind then raise exception 'Request unavailable.';end if;
  return a.id;
 end if;
 select jsonb_build_object('id',v.id,'name',v.brand||' '||v.model,'variant',v.variant,'year',v.year,'plate',v.plate,'price',v.price)
 into summary from public.vehicles v where v.id=vehicle and v.publication='published' and v.stock_status='Available';
 if summary is null then raise exception 'Choose an available published car.';end if;
 if (select count(*) from public.intake_submissions s where s.source='sales_assisted' and s.salesperson=auth.uid() and s.created_at>now()-interval '1 day')>=30 then
  raise exception 'Daily assisted intake limit reached.';
 end if;
 insert into public.intake_links(salesperson,active,source) values(auth.uid(),false,'sales_assisted')
 on conflict(salesperson) where source='sales_assisted' do nothing;
 select id into link from public.intake_links where salesperson=auth.uid() and source='sales_assisted';
 insert into public.intake_submissions(id,link_id,write_hash,vehicle_id,salesperson,vehicle_summary,applicant_type,expires_at,privacy_version,privacy_accepted_at)
 values(request_id,link,sha256(convert_to(request_id::text,'UTF8')),vehicle,auth.uid(),summary,kind,now()+interval '7 days','2026-12-04-sales-assisted',now());
 insert into public.intake_events(submission_id,actor,event,note)
 values(request_id,auth.uid(),'Staff draft created','Staff confirmed customer permission for E2 financing follow-up. No bank submission.');
 return request_id;
end $$;

create or replace function public.e2_staff_intake_drafts()
returns jsonb language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(to_jsonb(x) order by x.updated_at desc),'[]'::jsonb)
 from (select id, vehicle_summary, applicant_type, details->>'name' as customer_name, updated_at,expires_at
       from public.intake_submissions where source='sales_assisted' and salesperson=auth.uid()
       and submitted_at is null and expires_at>now() and e2_assisted_private.active_staff()
       order by updated_at desc limit 210) x
$$;

create or replace function public.e2_staff_intake_action(target uuid, operation text, payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare a public.intake_submissions; f public.intake_files; fid uuid; clean jsonb; path text; months text[];
begin
 if not e2_assisted_private.active_staff() then raise exception 'Active intake staff sign-in required.';end if;
 if not exists(select 1 from public.intake_submissions where id=target and source='sales_assisted' and salesperson=auth.uid()) then raise exception 'Staff application unavailable.';end if;
 a:=public.e2_intake_session(target,target,operation in ('read','submit'));
 if operation='read' then
  return jsonb_build_object('id',a.id,'details',a.details,'vehicle',a.vehicle_summary,'kind',a.applicant_type,
   'revision',a.revision,'submitted_at',a.submitted_at,'expires_at',a.expires_at,
   'files',coalesce((select jsonb_agg(jsonb_build_object('id',i.id,'filename',i.filename,'category',i.category,'state',i.state,'size',i.byte_size,'months',i.covered_months) order by i.created_at,i.id) from public.intake_files i where i.submission_id=a.id),'[]'::jsonb));
 elsif operation in ('save','submit') then
  if a.submitted_at is not null then return jsonb_build_object('revision',a.revision,'received',true,'reference',a.id);end if;
  if a.revision is distinct from (payload->>'revision')::bigint then raise exception 'Record changed. Reopen your draft before saving.';end if;
  clean:=public.e2_validate_intake_details(payload->'details',operation='submit',(a.vehicle_summary->>'price')::numeric);
  if operation='submit' then
   if payload->'accurate' is distinct from 'true'::jsonb or payload->'contacts' is distinct from 'true'::jsonb then
    raise exception 'Confirm customer-checked details and permission for any supplied contacts.';
   end if;
   if exists(select 1 from public.intake_files where submission_id=a.id and state<>'ready') then raise exception 'Finish or remove incomplete uploads first.';end if;
   update public.intake_submissions set submitted_at=now(),status='Received by Salesman',details=clean,updated_at=now(),revision=revision+1 where id=a.id;
   insert into public.intake_events(submission_id,actor,event,note)
   values(a.id,auth.uid(),'Received by Salesman','Staff-assisted upload with recorded customer permission. Not submitted to any bank.');
  else
   update public.intake_submissions set details=clean,updated_at=now(),revision=revision+1 where id=a.id;
  end if;
  return jsonb_build_object('revision',a.revision+1,'received',operation='submit','reference',a.id);
 elsif operation in ('prepare','finish','remove','forget') then
  fid:=(payload->>'file_id')::uuid;
  if fid is null then raise exception 'File reference required.';end if;
  if operation='prepare' then
   select array(select jsonb_array_elements_text(payload->'months')) into months;
   f:=public.e2_intake_prepare_file(a.id,a.id,fid,payload->>'category',payload->>'filename',payload->>'mime',(payload->>'bytes')::bigint,months);
   return jsonb_build_object('path',f.path,'state',f.state);
  elsif operation='finish' then
   perform public.e2_intake_finish_file(a.id,a.id,fid);
   insert into public.intake_events(submission_id,actor,event,note)
   select a.id,auth.uid(),'Staff document uploaded · '||fid::text,''
   where not exists(select 1 from public.intake_events where submission_id=a.id and event='Staff document uploaded · '||fid::text);
  elsif operation='remove' then
   path:=public.e2_intake_remove_file(a.id,a.id,fid);return jsonb_build_object('path',path);
  else
   perform public.e2_intake_forget_file(a.id,a.id,fid);
  end if;
  return '{}'::jsonb;
 end if;
 raise exception 'Unknown staff intake action.';
end $$;

create or replace function public.e2_intake_session(target uuid,nonce uuid,allow_received boolean default false)
returns public.intake_submissions language plpgsql security definer set search_path='' as $$
declare a public.intake_submissions;
begin
 select * into a from public.intake_submissions where id=target and write_hash=sha256(convert_to(nonce::text,'UTF8')) for update;
 if not found then raise exception 'Upload session unavailable.';end if;
 if a.source='sales_assisted' and (a.salesperson is distinct from auth.uid() or not e2_assisted_private.active_staff()) then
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

create or replace function public.e2_assisted_can_supplement(target uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select exists(
  select 1 from public.intake_submissions s join public.finance_cases c on c.intake_id=s.id
  where s.id=target and s.source='sales_assisted' and s.salesperson=auth.uid()
    and s.submitted_at is not null and c.selected_application_id is null and e2_assisted_private.active_staff()
    and ((s.status='Needs information' and c.review_state<>'complete') or exists(
      select 1 from public.finance_applications a where a.case_id=c.id and a.submitted_at is not null and a.status='needs_information'))
 )
$$;

create or replace function public.e2_staff_intake_object(object_path text,file_state text)
returns boolean language plpgsql volatile security definer set search_path='' as $$
declare s public.intake_submissions;
begin
 if not e2_assisted_private.active_staff() then return false;end if;
 select a.* into s from public.intake_submissions a join public.intake_files f on f.submission_id=a.id
 where f.path=object_path and f.state=file_state and a.source='sales_assisted' and a.salesperson=auth.uid() for share of a;
 if not found or s.assisted_cleanup_started_at is not null then return false;end if;
 return (s.submitted_at is null and s.expires_at>now()) or public.e2_assisted_can_supplement(s.id);
end $$;

create or replace function public.e2_intake_access(target uuid) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.intake_submissions a join public.staff_memberships m on m.user_id=auth.uid() and m.active
 where a.id=target and a.submitted_at is not null and
 (m.role='super_admin' or (public.e2_finance_is_dispatcher() and (a.source<>'sales_assisted' or a.handed_at is not null))
  or (a.salesperson=m.user_id and (m.role in ('sales','admin') or (m.role='office_admin' and a.source='sales_assisted')))
  or (a.handed_at is not null and a.office_admin=m.user_id and m.role in ('admin','office_admin'))
  or exists(select 1 from public.finance_cases c where c.intake_id=a.id and public.e2_finance_case_access(c.id))));
$$;

create or replace function public.e2_finance_case_access(target uuid) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.finance_cases c join public.staff_memberships m on m.user_id=auth.uid() and m.active
 where c.id=target and (m.role='super_admin' or (m.user_id=c.salesperson and (m.role in ('sales','admin') or (m.role='office_admin' and e2_assisted_private.owns_submission(c.intake_id))))
 or (c.handed_at is not null and m.user_id=c.office_admin and m.role in ('office_admin','admin'))
 or (public.e2_finance_is_dispatcher() and (c.intake_id is null or exists(
     select 1 from public.intake_submissions s where s.id=c.intake_id and (s.source<>'sales_assisted' or c.handed_at is not null)))))
 and (exists(select 1 from public.intake_submissions s where s.id=c.intake_id and s.submitted_at is not null)
   or exists(select 1 from public.loan_applications s where s.id=c.loan_id and s.submitted_at is not null)));
$$;

create or replace function public.e2_open_finance_case(source_kind text,source_id uuid) returns public.finance_cases language plpgsql security definer set search_path='' as $$
declare c public.finance_cases;sales uuid;office uuid;handed timestamptz;title text;begin
 if source_kind='intake' then
  select salesperson,office_admin,handed_at,coalesce(nullif(details->>'name',''),'Guest enquiry') into sales,office,handed,title from public.intake_submissions where id=source_id and submitted_at is not null for update;
  if not found or not public.e2_intake_access(source_id) then raise exception 'Submitted source access required.';end if;
 elsif source_kind='loan' then
  select assigned_sales,coalesce(nullif(details->>'name',''),'Registered application') into sales,title from public.loan_applications where id=source_id and submitted_at is not null for update;
  if not found or not public.e2_finance_source_loan_access(source_id) then raise exception 'Submitted source access required.';end if;
 else raise exception 'Choose intake or loan source.';end if;
 if not public.e2_finance_active_staff() then raise exception 'Staff access required.';end if;
 -- Office Admin originators are eligible only for an assisted source. Registered loans and ordinary/AIRA invitations retain their existing owner rules.
 if not exists(select 1 from public.staff_memberships where user_id=sales and active
  and (role in ('sales','admin','super_admin') or (role='office_admin' and source_kind='intake'
   and exists(select 1 from public.intake_submissions where id=source_id and source='sales_assisted' and salesperson=sales)))) then raise exception 'Assign an active Salesman before starting case tracking.';end if;
 select * into c from public.finance_cases where (source_kind='intake' and intake_id=source_id) or (source_kind='loan' and loan_id=source_id);
 if found then if not public.e2_finance_case_access(c.id) then raise exception 'Assigned case access required.';end if;return c;end if;
 if source_kind='intake' and handed is not null then raise exception 'Legacy handed-over case needs reviewed coordinator migration before starting new tracking. Its existing workflow remains available.';end if;
 insert into public.finance_cases(intake_id,loan_id,case_name,salesperson,office_admin,handed_at)
 values(case when source_kind='intake' then source_id end,case when source_kind='loan' then source_id end,left(title,140)||' financing',sales,office,handed) returning * into c;
 insert into public.finance_events(case_id,actor,event,note) values(c.id,auth.uid(),'case_opened','Internal financing tracking started. Existing source remains private.');return c;
end;$$;

create or replace function public.e2_finance_lock_case(target uuid,expected bigint,access_mode text) returns public.finance_cases language plpgsql security definer set search_path='' as $$
declare c public.finance_cases;begin
 select * into c from public.finance_cases where id=target;
 if not found or not public.e2_finance_case_access(target) then raise exception 'Assigned case access required.';end if;
 if c.intake_id is not null then perform 1 from public.intake_submissions where id=c.intake_id for update;else perform 1 from public.loan_applications where id=c.loan_id for update;end if;
 select * into c from public.finance_cases where id=target for update;
 if not public.e2_finance_case_access(target) then raise exception 'Assigned case access required.';end if;
 if expected is not null and expected is distinct from c.revision then raise exception 'Case changed. Reload before saving.';end if;
 if access_mode='sales' and not coalesce((public.e2_is_super_admin() or (c.salesperson=auth.uid() and exists(select 1 from public.staff_memberships where user_id=auth.uid() and active and (role in ('sales','admin') or (role='office_admin' and e2_assisted_private.owns_submission(c.intake_id)))))) ,false) then raise exception 'Only the assigned intake owner or Super Admin can review and hand over.';end if;
 if access_mode='office' and not coalesce((public.e2_is_super_admin() or (c.office_admin=auth.uid() and c.handed_at is not null and exists(select 1 from public.staff_memberships where user_id=auth.uid() and active and role in ('office_admin','admin')))) ,false) then raise exception 'Assigned Office Admin access required.';end if;
 if access_mode='dispatch' and not coalesce((public.e2_is_super_admin() or public.e2_finance_is_dispatcher()) ,false) then raise exception 'Configured case coordinator access required.';end if;
 if access_mode='either' and not (public.e2_is_super_admin() or exists(select 1 from public.staff_memberships m where m.user_id=auth.uid() and m.active and ((m.user_id=c.salesperson and (m.role in ('sales','admin') or (m.role='office_admin' and e2_assisted_private.owns_submission(c.intake_id)))) or (c.handed_at is not null and m.user_id=c.office_admin and m.role in ('office_admin','admin'))))) then raise exception 'Assigned Salesman or Submission Admin access required to edit the case.';end if;
 return c;
end;$$;
commit;
