-- Rollback for 20261207110000_assisted_optional_vehicle.sql.
-- Restores the previous e2_staff_intake_begin (Available cars only, vehicle
-- required) and removes e2_staff_intake_set_vehicle. Records are retained:
-- drafts already created without a vehicle keep vehicle_id null and stay
-- "Not decided yet"; they cannot get a vehicle through the assisted page after
-- rollback, and the finance case still requires a vehicle before handover.
begin;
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
drop function if exists public.e2_staff_intake_set_vehicle(uuid,uuid,bigint);
commit;
