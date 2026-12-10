-- Vehicle decided by the Submission Admin at bank submission (basic launch,
-- without the geran library; gerans are still taken from Drive by staff).
-- * Salesman review / handover no longer require a vehicle.
-- * The assigned Submission Admin (or Super Admin) records the vehicle on the
--   case: a stock car (Available / Reserved / Sold) or a car not in stock
--   (model + year text, plate optional, e.g. test loan), optional price, and who
--   confirmed it (Salesman or Edda).
-- * Submission review and recording require a decided, confirmed vehicle and
--   the same vehicle version that was reviewed. Changing it sends prepared
--   applications back to review; after a bank submission it flags
--   "vehicle changed, notify the bank" until an Admin records the notice.
-- Rollback: supabase/proposals/finance-vehicle-at-submission-rollback.sql
begin;

alter table public.finance_cases
 add column case_vehicle_id uuid references public.vehicles(id),
 add column vehicle_outside text check(vehicle_outside is null or (length(vehicle_outside) between 3 and 120 and vehicle_outside !~ '[\r\n<>]')),
 add column vehicle_outside_plate text check(vehicle_outside_plate is null or vehicle_outside_plate ~ '^[A-Z0-9]{2,12}$'),
 add column vehicle_price numeric(12,2) check(vehicle_price>0 and vehicle_price<=10000000),
 add column vehicle_confirmed_with text check(vehicle_confirmed_with in ('salesman','edda')),
 add column vehicle_note text not null default '' check(length(vehicle_note)<=500),
 add column vehicle_set_by uuid references auth.users(id),
 add column vehicle_set_at timestamptz,
 add column vehicle_version integer not null default 0,
 add column vehicle_notice_pending boolean not null default false,
 add constraint finance_cases_one_vehicle check(case_vehicle_id is null or vehicle_outside is null);
create index finance_cases_case_vehicle on public.finance_cases(case_vehicle_id);
create index finance_cases_vehicle_set_by on public.finance_cases(vehicle_set_by);
alter table public.finance_applications add column reviewed_vehicle_version integer;

create function public.e2_finance_vehicle_staff() returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.staff_memberships where user_id=auth.uid() and active and role in ('super_admin','office_admin'));
$$;
create function public.e2_finance_plate_key(value text) returns text language sql immutable set search_path='' as $$
 select nullif(upper(regexp_replace(coalesce(value,''),'[^A-Za-z0-9]','','g')),'');
$$;
create function public.e2_finance_vehicle_label(v public.vehicles) returns jsonb language sql stable set search_path='' as $$
 select jsonb_build_object('vehicle_id',v.id,'plate',v.plate,'label',concat_ws(' ',v.brand,v.model,v.variant,v.year),
  'status',case v.stock_status when 'Available' then 'in_stock' when 'Reserved' then 'reserved' else 'sold' end,'published',v.publication='published');
$$;

-- Stock search for the Submission Admin (plate, or model words and year).
create function public.e2_finance_vehicle_search(query text) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare key text:=public.e2_finance_plate_key(query);words text[];begin
 if not public.e2_finance_vehicle_staff() then raise exception 'Submission Admin access required.';end if;
 if length(coalesce(query,''))>80 then raise exception 'Search is too long.';end if;
 words:=array(select w from unnest(regexp_split_to_array(upper(btrim(coalesce(query,''))),'\s+')) w where w<>'');
 return coalesce((select jsonb_agg(public.e2_finance_vehicle_label(v) order by v.stock_status='Available' desc,v.updated_at desc) from (
  select v.* from public.vehicles v where v.lifecycle_state='active'
   and (cardinality(words)=0 or (key is not null and public.e2_finance_plate_key(v.plate) like key||'%')
    or not exists(select 1 from unnest(words) w where strpos(upper(concat_ws(' ',v.plate,v.brand,v.model,v.variant,v.year)),w)=0))
  order by v.updated_at desc limit 30) v),'[]'::jsonb);
end;$$;

create function public.e2_finance_case_vehicle(target uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare c public.finance_cases;v public.vehicles;sv public.vehicles;plate text;begin
 if not public.e2_finance_case_access(target) then raise exception 'Assigned case access required.';end if;
 select * into c from public.finance_cases where id=target;
 if c.case_vehicle_id is not null then select * into v from public.vehicles where id=c.case_vehicle_id;end if;
 if c.loan_id is not null then select x.* into sv from public.loan_applications l join public.vehicles x on x.id=l.vehicle_id where l.id=c.loan_id;
 else select x.* into sv from public.intake_submissions s join public.vehicles x on x.id=s.vehicle_id where s.id=c.intake_id;end if;
 plate:=coalesce(public.e2_finance_plate_key(v.plate),c.vehicle_outside_plate);
 return jsonb_build_object('decided',c.case_vehicle_id is not null or c.vehicle_outside is not null,
  'stock',case when v.id is null then null else public.e2_finance_vehicle_label(v) end,
  'outside',c.vehicle_outside,'outside_plate',c.vehicle_outside_plate,'plate',plate,
  'price',c.vehicle_price,'confirmed_with',c.vehicle_confirmed_with,'note',c.vehicle_note,'set_at',c.vehicle_set_at,'version',c.vehicle_version,
  'notice_pending',c.vehicle_notice_pending,
  'source',case when sv.id is null then null else public.e2_finance_vehicle_label(sv) end,
  'unmatched',sv.id is not null and plate is not null and public.e2_finance_plate_key(sv.plate)<>plate,
  'can_edit',public.e2_finance_vehicle_staff() and (public.e2_is_super_admin() or (c.office_admin=auth.uid() and c.handed_at is not null)));
end;$$;

create function public.e2_finance_set_case_vehicle(target uuid,expected_revision bigint,stock_vehicle uuid,outside text,outside_plate text,price numeric,confirmed_with text,note text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare c public.finance_cases;n text:=btrim(coalesce(note,''));o text:=nullif(upper(btrim(regexp_replace(coalesce(outside,''),'\s+',' ','g'))),'');
 op text:=public.e2_finance_plate_key(outside_plate);changed boolean;submitted boolean;v_plate text;begin
 if not public.e2_finance_vehicle_staff() then raise exception 'Submission Admin access required to choose the vehicle.';end if;
 c:=public.e2_finance_lock_case(target,expected_revision,'office');
 if (stock_vehicle is null)=(o is null) then raise exception 'Choose a stock car, or describe the car not in stock (model and year).';end if;
 if stock_vehicle is not null then
  select plate into v_plate from public.vehicles where id=stock_vehicle and lifecycle_state='active';
  if v_plate is null then raise exception 'Stock car not found.';end if;
  op:=null;
 else
  if length(o) not between 3 and 120 or o ~ '[<>]' then raise exception 'Describe the car: model and year (3-120 characters).';end if;
  if o !~ '(19|20)[0-9]{2}' then raise exception 'Include the manufacture year for a car not in stock.';end if;
  if op is not null and op !~ '^[A-Z0-9]{2,12}$' then raise exception 'Plate must be 2-12 letters or digits.';end if;
 end if;
 if confirmed_with is null or confirmed_with not in ('salesman','edda') then raise exception 'Record who confirmed this vehicle: Salesman or Edda.';end if;
 if price is not null and (price<=0 or price>10000000) then raise exception 'Enter a valid vehicle price.';end if;
 if length(n)>500 then raise exception 'Note is too long.';end if;
 changed:=c.case_vehicle_id is distinct from stock_vehicle or c.vehicle_outside is distinct from o or c.vehicle_outside_plate is distinct from op;
 if not changed and c.vehicle_price is not distinct from price and c.vehicle_confirmed_with is not distinct from confirmed_with and c.vehicle_note=n then
  return public.e2_finance_case_vehicle(target);end if;
 submitted:=exists(select 1 from public.finance_applications where case_id=target and submitted_at is not null and status not in ('rejected','withdrawn'));
 update public.finance_cases set case_vehicle_id=stock_vehicle,vehicle_outside=o,vehicle_outside_plate=op,vehicle_price=price,vehicle_confirmed_with=confirmed_with,vehicle_note=n,
  vehicle_set_by=auth.uid(),vehicle_set_at=now(),vehicle_version=vehicle_version+case when changed then 1 else 0 end,
  vehicle_notice_pending=vehicle_notice_pending or (changed and submitted and c.vehicle_version>0),revision=revision+1,updated_at=now() where id=target;
 -- Any prepared (not yet submitted) application must be reviewed again.
 update public.finance_applications set status='draft',reviewed_at=null,reviewed_by=null,reviewed_content_revision=null,review_note=null,reviewed_vehicle_version=null,
  revision=revision+1,updated_at=now() where case_id=target and status='ready' and submitted_at is null;
 insert into public.finance_events(case_id,actor,event,note,evidence) values(target,auth.uid(),
  case when changed and submitted and c.vehicle_version>0 then 'vehicle_changed_after_submission' else 'case_vehicle_set' end,n,
  jsonb_build_object('stock_vehicle',stock_vehicle,'plate',coalesce(v_plate,op),'outside',o,'price',price,'confirmed_with',confirmed_with,
   'previous_stock_vehicle',c.case_vehicle_id,'previous_outside',c.vehicle_outside));
 return public.e2_finance_case_vehicle(target);
end;$$;

create function public.e2_finance_ack_vehicle_notice(target uuid,expected_revision bigint,note text) returns jsonb language plpgsql security definer set search_path='' as $$
declare c public.finance_cases;n text:=btrim(coalesce(note,''));begin
 if not public.e2_finance_vehicle_staff() then raise exception 'Submission Admin access required.';end if;
 c:=public.e2_finance_lock_case(target,expected_revision,'office');
 if not c.vehicle_notice_pending then raise exception 'No vehicle change is waiting for bank notice.';end if;
 if length(n) not between 10 and 500 then raise exception 'Record how and when the bank was told about the vehicle change.';end if;
 update public.finance_cases set vehicle_notice_pending=false,revision=revision+1,updated_at=now() where id=target;
 insert into public.finance_events(case_id,actor,event,note) values(target,auth.uid(),'vehicle_change_notified',n);
 return public.e2_finance_case_vehicle(target);
end;$$;

-- Gate used by submission review ('review') and recording ('record').
create function public.e2_finance_require_vehicle(target uuid,application uuid,mode text) returns void language plpgsql security definer set search_path='' as $$
declare c public.finance_cases;a public.finance_applications;v_plate text;begin
 select * into c from public.finance_cases where id=target;
 select * into a from public.finance_applications where id=application and case_id=target;
 if c.id is null or a.id is null then raise exception 'Case not found.';end if;
 if c.case_vehicle_id is null and c.vehicle_outside is null then raise exception 'Choose the vehicle (with Salesman or Edda) before bank submission.';end if;
 if c.vehicle_confirmed_with is null then raise exception 'Record who confirmed the vehicle (Salesman or Edda).';end if;
 if mode='review' then
  update public.finance_applications set reviewed_vehicle_version=c.vehicle_version where id=a.id;
 elsif mode='record' then
  if a.reviewed_vehicle_version is distinct from c.vehicle_version then raise exception 'Vehicle changed after the submission review. Review the application again.';end if;
  select plate into v_plate from public.vehicles where id=c.case_vehicle_id;
  insert into public.finance_events(case_id,application_id,actor,event,evidence) values(c.id,a.id,auth.uid(),'submission_vehicle',
   jsonb_build_object('stock_vehicle',c.case_vehicle_id,'plate',coalesce(v_plate,c.vehicle_outside_plate),'outside',c.vehicle_outside,'version',c.vehicle_version,
    'price',c.vehicle_price,'confirmed_with',c.vehicle_confirmed_with));
 else raise exception 'Unknown mode.';end if;
end;$$;

do $$ declare def text;next_def text;begin
 -- 1. Vehicle no longer required before handover.
 def:=pg_get_functiondef('public.e2_finance_required_missing(uuid)'::regprocedure);
 if (select count(*) from regexp_matches(def,$q$if vehicle is null then result:=array_append\(result,'Choose a vehicle'\);end if;$q$,'g'))<>1 then raise exception 'required_missing changed; no changes made';end if;
 execute replace(def,$q$if vehicle is null then result:=array_append(result,'Choose a vehicle');end if;$q$,$q$-- Vehicle is decided at bank submission (e2_finance_require_vehicle).$q$);
 -- 2. Submission review requires the decided vehicle and records its version.
 def:=pg_get_functiondef('public.e2_review_finance_application(uuid,bigint,text)'::regprocedure);
 if (select count(*) from regexp_matches(def,$q$if a\.submitted_at is not null then raise exception 'This application has already been submitted\.';end if;$q$,'g'))<>1 then raise exception 'review_finance_application changed; no changes made';end if;
 execute replace(def,$q$if a.submitted_at is not null then raise exception 'This application has already been submitted.';end if;$q$,
  $q$if a.submitted_at is not null then raise exception 'This application has already been submitted.';end if;
 perform public.e2_finance_require_vehicle(c.id,a.id,'review');$q$);
 -- 3. Recording the submission requires the same vehicle version as reviewed.
 def:=pg_get_functiondef('public.e2_record_finance_submission(uuid,bigint,timestamp with time zone,text,text)'::regprocedure);
 next_def:=$q$if a.status<>'ready' or a.submitted_at is not null or a.reviewed_at is null then raise exception 'Review the prepared application before recording actual submission.';end if;$q$;
 if strpos(def,next_def)=0 or strpos(substr(def,strpos(def,next_def)+1),next_def)>0 then raise exception 'record_finance_submission changed; no changes made';end if;
 execute replace(def,next_def,next_def||E'\n perform public.e2_finance_require_vehicle(c.id,a.id,''record'');');
 -- 4. Workspace returns the case vehicle.
 def:=pg_get_functiondef('public.e2_finance_workspace(uuid)'::regprocedure);
 next_def:=$q$'required_missing',to_jsonb(public.e2_finance_required_missing(target))) into result;$q$;
 if strpos(def,next_def)=0 or strpos(substr(def,strpos(def,next_def)+1),next_def)>0 then raise exception 'finance_workspace changed; no changes made';end if;
 execute replace(def,next_def,$q$'required_missing',to_jsonb(public.e2_finance_required_missing(target)),'case_vehicle',public.e2_finance_case_vehicle(target)) into result;$q$);
end $$;

revoke all on function public.e2_finance_vehicle_staff(),public.e2_finance_plate_key(text),public.e2_finance_vehicle_label(public.vehicles),
 public.e2_finance_vehicle_search(text),public.e2_finance_case_vehicle(uuid),public.e2_finance_set_case_vehicle(uuid,bigint,uuid,text,text,numeric,text,text),
 public.e2_finance_ack_vehicle_notice(uuid,bigint,text),public.e2_finance_require_vehicle(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.e2_finance_vehicle_search(text),public.e2_finance_case_vehicle(uuid),
 public.e2_finance_set_case_vehicle(uuid,bigint,uuid,text,text,numeric,text,text),public.e2_finance_ack_vehicle_notice(uuid,bigint,text) to authenticated;
commit;
