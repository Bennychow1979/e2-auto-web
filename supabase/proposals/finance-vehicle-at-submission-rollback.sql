-- Rollback for 20261210110316_finance_vehicle_at_submission.sql. Restores the
-- previous functions exactly. Dropping the columns removes recorded case
-- vehicles (history stays in finance_events): export them first if needed.
begin;
do $$ declare def text;begin
 def:=pg_get_functiondef('public.e2_finance_required_missing(uuid)'::regprocedure);
 if strpos(def,$q$-- Vehicle is decided at bank submission (e2_finance_require_vehicle).$q$)=0 then raise exception 'required_missing not in expected state';end if;
 execute replace(def,$q$-- Vehicle is decided at bank submission (e2_finance_require_vehicle).$q$,$q$if vehicle is null then result:=array_append(result,'Choose a vehicle');end if;$q$);
 def:=pg_get_functiondef('public.e2_review_finance_application(uuid,bigint,text)'::regprocedure);
 if strpos(def,$q$
 perform public.e2_finance_require_vehicle(c.id,a.id,'review');$q$)=0 then raise exception 'review function not in expected state';end if;
 execute replace(def,$q$
 perform public.e2_finance_require_vehicle(c.id,a.id,'review');$q$,'');
 def:=pg_get_functiondef('public.e2_record_finance_submission(uuid,bigint,timestamp with time zone,text,text)'::regprocedure);
 if strpos(def,E'\n perform public.e2_finance_require_vehicle(c.id,a.id,''record'');')=0 then raise exception 'record function not in expected state';end if;
 execute replace(def,E'\n perform public.e2_finance_require_vehicle(c.id,a.id,''record'');','');
 def:=pg_get_functiondef('public.e2_finance_workspace(uuid)'::regprocedure);
 if strpos(def,$q$,'case_vehicle',public.e2_finance_case_vehicle(target)) into result;$q$)=0 then raise exception 'workspace not in expected state';end if;
 execute replace(def,$q$,'case_vehicle',public.e2_finance_case_vehicle(target)) into result;$q$,$q$) into result;$q$);
end $$;
drop function public.e2_finance_require_vehicle(uuid,uuid,text),public.e2_finance_ack_vehicle_notice(uuid,bigint,text),
 public.e2_finance_set_case_vehicle(uuid,bigint,uuid,text,text,numeric,text,text),public.e2_finance_case_vehicle(uuid),public.e2_finance_vehicle_search(text),
 public.e2_finance_vehicle_label(public.vehicles),public.e2_finance_plate_key(text),public.e2_finance_vehicle_staff();
alter table public.finance_applications drop column reviewed_vehicle_version;
alter table public.finance_cases drop constraint finance_cases_one_vehicle,drop column case_vehicle_id,drop column vehicle_outside,drop column vehicle_outside_plate,
 drop column vehicle_price,drop column vehicle_confirmed_with,drop column vehicle_note,drop column vehicle_set_by,drop column vehicle_set_at,
 drop column vehicle_version,drop column vehicle_notice_pending;
commit;
