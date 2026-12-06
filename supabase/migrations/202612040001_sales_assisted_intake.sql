begin;

alter table public.intake_links drop constraint intake_links_source_check,
 add constraint intake_links_source_check check(source in ('staff','aira','sales_assisted')),
 add constraint intake_links_assisted_private check(source <> 'sales_assisted' or not active);
alter table public.intake_submissions drop constraint intake_submissions_source_check,
 add constraint intake_submissions_source_check check(source in ('staff','aira','sales_assisted'));
create unique index intake_assisted_link_per_staff on public.intake_links(salesperson) where source='sales_assisted';


-- Existing AIRA/customer intake dispatcher visibility is unchanged. For new
-- staff-assisted applications, a Loan Team account gains access via handover.
create or replace function public.e2_finance_case_access(target uuid) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.finance_cases c join public.staff_memberships m on m.user_id=auth.uid() and m.active
 where c.id=target and (m.role='super_admin' or (m.user_id=c.salesperson and m.role in ('sales','admin'))
 or (c.handed_at is not null and m.user_id=c.office_admin and m.role in ('office_admin','admin'))
 or (public.e2_finance_is_dispatcher() and (c.intake_id is null or exists(
     select 1 from public.intake_submissions s where s.id=c.intake_id and (s.source<>'sales_assisted' or c.handed_at is not null)))))
 and (exists(select 1 from public.intake_submissions s where s.id=c.intake_id and s.submitted_at is not null)
   or exists(select 1 from public.loan_applications s where s.id=c.loan_id and s.submitted_at is not null)));
$$;
create or replace function public.e2_intake_access(target uuid) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.intake_submissions a join public.staff_memberships m on m.user_id=auth.uid() and m.active
 where a.id=target and a.submitted_at is not null and
 (m.role='super_admin' or (public.e2_finance_is_dispatcher() and (a.source<>'sales_assisted' or a.handed_at is not null))
  or (a.salesperson=m.user_id and m.role in ('sales','admin'))
  or (a.handed_at is not null and a.office_admin=m.user_id and m.role in ('admin','office_admin'))
  or exists(select 1 from public.finance_cases c where c.intake_id=a.id and public.e2_finance_case_access(c.id))));
$$;

-- Public invitations retain their original token and submit lock. The assisted
-- path is not a bearer link: only the active, owning employee may write.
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
  if allow_received then return a;end if;raise exception 'These details have already been submitted.';
 end if;
 if a.expires_at<=now() then raise exception 'Upload session expired.';end if;
 if a.source<>'sales_assisted' then perform public.e2_intake_context(a.link_id);end if;
 return a;
end $$;
revoke all on function public.e2_intake_session(uuid,uuid,boolean) from public,anon,authenticated;

create function public.e2_staff_intake_begin(request_id uuid,vehicle uuid,kind text,permission_confirmed boolean)
returns uuid language plpgsql security definer set search_path='' as $$
declare a public.intake_submissions; link uuid; summary jsonb;
begin
 if not public.e2_intake_active_staff() then raise exception 'Active sales staff sign-in required.';end if;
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

create function public.e2_staff_intake_drafts()
returns jsonb language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(to_jsonb(x) order by x.updated_at desc),'[]'::jsonb)
 from (select id, vehicle_summary, applicant_type, details->>'name' as customer_name, updated_at,expires_at
       from public.intake_submissions where source='sales_assisted' and salesperson=auth.uid()
       and submitted_at is null and expires_at>now() and public.e2_intake_active_staff()
       order by updated_at desc limit 210) x
$$;

-- Narrow JSON RPC; reuses the existing server-side validation and private
-- storage limits. No customer invitation and no service key reaches the UI.
create function public.e2_staff_intake_action(target uuid, operation text, payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare a public.intake_submissions; f public.intake_files; fid uuid; clean jsonb; path text; months text[];
begin
 if not public.e2_intake_active_staff() then raise exception 'Active sales staff sign-in required.';end if;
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

create function public.e2_staff_intake_object(object_path text, file_state text)
returns boolean language sql stable security definer set search_path='' as $$
 select public.e2_intake_active_staff() and exists(
  select 1 from public.intake_files f join public.intake_submissions s on s.id=f.submission_id
  where f.path=object_path and f.state=file_state
   and s.source='sales_assisted' and s.salesperson=auth.uid()
   and s.submitted_at is null and s.expires_at>now()
 )
$$;
create policy assisted_intake_insert on storage.objects for insert to authenticated
 with check(bucket_id='intake-documents' and public.e2_staff_intake_object(name,'uploading'));
-- Supabase Storage needs SELECT as well as DELETE for object removal.
create policy assisted_intake_select on storage.objects for select to authenticated
 using(bucket_id='intake-documents' and (public.e2_staff_intake_object(name,'removing') or public.e2_staff_intake_object(name,'ready')));
create policy assisted_intake_delete on storage.objects for delete to authenticated
 using(bucket_id='intake-documents' and public.e2_staff_intake_object(name,'removing'));

revoke all on function public.e2_staff_intake_begin(uuid,uuid,text,boolean),public.e2_staff_intake_drafts(),
 public.e2_staff_intake_action(uuid,text,jsonb),public.e2_staff_intake_object(text,text) from public,anon,authenticated;
grant execute on function public.e2_staff_intake_begin(uuid,uuid,text,boolean),public.e2_staff_intake_drafts(),
 public.e2_staff_intake_action(uuid,text,jsonb),public.e2_staff_intake_object(text,text) to authenticated;
-- Reuse the guest intake's service-only cleanup call. Clear expired staff
-- draft details before returning the same expiry-based Storage cleanup batch.
create or replace function public.e2_intake_expired_files() returns table(id uuid,path text)
language plpgsql volatile security definer set search_path='' as $$
begin
 update public.intake_submissions s set details='{}'::jsonb
  where s.id in (select q.id from public.intake_submissions q where q.source='sales_assisted'
   and q.submitted_at is null and q.expires_at<now()-interval '24 hours' and q.details<>'{}'::jsonb
   order by q.expires_at limit 100 for update skip locked);
 return query select f.id,f.path from public.intake_files f join public.intake_submissions a on a.id=f.submission_id
  where a.submitted_at is null and a.expires_at<now()-interval '24 hours' order by f.created_at limit 30;
end $$;
revoke all on function public.e2_intake_expired_files() from public,anon,authenticated;
grant execute on function public.e2_intake_expired_files() to service_role;
commit;
