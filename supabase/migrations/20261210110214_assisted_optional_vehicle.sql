-- Staff-assisted applications: vehicle may be "Not decided yet", and Reserved or
-- Sold published stock may be chosen as well as Available. Owner-only follow-up
-- RPC fills or changes the vehicle before handover. Guest/AIRA invitations,
-- e2_intake_assign_vehicle, handover rules and the finance "Choose a vehicle"
-- completeness check are unchanged. Rollback:
-- supabase/proposals/assisted-optional-vehicle-rollback.sql
begin;

create or replace function public.e2_staff_intake_begin(request_id uuid,vehicle uuid,kind text,permission_confirmed boolean)
returns uuid language plpgsql security definer set search_path='' as $$
declare a public.intake_submissions; link uuid; summary jsonb;
begin
 if not e2_assisted_private.active_staff() then raise exception 'Active intake staff sign-in required.';end if;
 if request_id is null or kind is null or kind not in ('worker','commission','self_employed') or permission_confirmed is distinct from true then
  raise exception 'Select an applicant type, and record customer permission first.';
 end if;
 perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text,61204001));
 select * into a from public.intake_submissions where id=request_id;
 if found then
  if a.source<>'sales_assisted' or a.salesperson<>auth.uid() or a.vehicle_id is distinct from vehicle or a.applicant_type<>kind then raise exception 'Request unavailable.';end if;
  return a.id;
 end if;
 if vehicle is null then
  summary:=jsonb_build_object('id',null,'name','Not decided yet','variant',null,'year',null,'plate',null,'price',null);
 else
  select jsonb_build_object('id',v.id,'name',v.brand||' '||v.model,'variant',v.variant,'year',v.year,'plate',v.plate,'price',v.price)
  into summary from public.vehicles v where v.id=vehicle and v.publication='published' and v.stock_status in ('Available','Reserved','Sold');
  if summary is null then raise exception 'Choose a published car (available, reserved or sold), or Not decided yet.';end if;
 end if;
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

-- Owner of an assisted application chooses the vehicle later.
-- Draft: choose or change. Submitted: only fill an undecided vehicle, and only
-- before Salesman/coordinator handover. Finance-case review is invalidated by
-- the existing finance_intake_source_changed trigger.
create function public.e2_staff_intake_set_vehicle(target uuid,vehicle uuid,expected_revision bigint)
returns jsonb language plpgsql security definer set search_path='' as $$
declare a public.intake_submissions; v public.vehicles; summary jsonb;
begin
 if target is null or vehicle is null or expected_revision is null then raise exception 'Choose a vehicle.';end if;
 select * into a from public.intake_submissions where id=target for update;
 if not found or a.source<>'sales_assisted' or a.salesperson is distinct from auth.uid() or not e2_assisted_private.active_staff() then
  raise exception 'Application unavailable.';
 end if;
 if a.revision is distinct from expected_revision then raise exception 'Record changed. Reload before saving.';end if;
 if a.submitted_at is null then
  if a.expires_at<=now() then raise exception 'Upload session expired.';end if;
 else
  if a.vehicle_id is not null then raise exception 'Vehicle already recorded for this application.';end if;
  if a.handed_at is not null or a.status not in ('Received by Salesman','Needs information')
     or exists(select 1 from public.finance_cases c where c.intake_id=a.id and c.handed_at is not null) then
   raise exception 'Vehicle selection is no longer available after handover.';
  end if;
 end if;
 select * into v from public.vehicles where id=vehicle and publication='published' and stock_status in ('Available','Reserved','Sold') for share;
 if not found then raise exception 'Choose a published car (available, reserved or sold).';end if;
 summary:=jsonb_build_object('id',v.id,'name',v.brand||' '||v.model,'variant',v.variant,'year',v.year,'plate',v.plate,'price',v.price);
 update public.intake_submissions set vehicle_id=v.id,vehicle_summary=summary,updated_at=now(),revision=revision+1 where id=target returning * into a;
 insert into public.intake_events(submission_id,actor,event,note)
 values(target,auth.uid(),'Vehicle selected',v.plate||' · '||v.brand||' '||v.model||' ('||v.stock_status||'). Customer answers are unchanged; confirm deposit and financing preferences with the customer.');
 return jsonb_build_object('revision',a.revision,'vehicle',summary);
end $$;
revoke all on function public.e2_staff_intake_set_vehicle(uuid,uuid,bigint) from public,anon,authenticated;
grant execute on function public.e2_staff_intake_set_vehicle(uuid,uuid,bigint) to authenticated;
commit;
