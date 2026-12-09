-- Rollback for 20261209120000_geran_library.sql. Restores the previous
-- submission functions exactly, then removes the library objects.
-- Geran files in the private bucket are NOT deleted: the bucket is dropped
-- only when it is empty (export / delete files first if that is intended).
begin;
do $$ declare def text;begin
 def:=pg_get_functiondef('public.e2_finance_required_missing(uuid)'::regprocedure);
 if strpos(def,$q$-- Vehicle is decided at bank submission (e2_finance_require_geran).$q$)=0 then raise exception 'required_missing not in expected state';end if;
 execute replace(def,$q$-- Vehicle is decided at bank submission (e2_finance_require_geran).$q$,$q$if vehicle is null then result:=array_append(result,'Choose a vehicle');end if;$q$);
 def:=pg_get_functiondef('public.e2_review_finance_application(uuid,bigint,text)'::regprocedure);
 if strpos(def,$q$
 perform public.e2_finance_require_geran(c.id,a.id,'review');$q$)=0 then raise exception 'review function not in expected state';end if;
 execute replace(def,$q$
 perform public.e2_finance_require_geran(c.id,a.id,'review');$q$,'');
 def:=pg_get_functiondef('public.e2_record_finance_submission(uuid,bigint,timestamp with time zone,text,text)'::regprocedure);
 if strpos(def,E'\n perform public.e2_finance_require_geran(c.id,a.id,''record'');')=0 then raise exception 'record function not in expected state';end if;
 execute replace(def,E'\n perform public.e2_finance_require_geran(c.id,a.id,''record'');','');
 def:=pg_get_functiondef('public.e2_finance_workspace(uuid)'::regprocedure);
 if strpos(def,$q$,'case_vehicle',public.e2_finance_case_vehicle(target)) into result;$q$)=0 then raise exception 'workspace not in expected state';end if;
 execute replace(def,$q$,'case_vehicle',public.e2_finance_case_vehicle(target)) into result;$q$,$q$) into result;$q$);
 def:=pg_get_functiondef('e2_document_private.resolve_document_download(text,uuid)'::regprocedure);
 if strpos(def,$q$ elsif source_kind='geran' then$q$)=0 then raise exception 'document resolver not in expected state';end if;
 execute replace(def,$q$ elsif source_kind='geran' then
  select jsonb_build_object('id',g.file_id,'parent_id',g.id,'bucket','vehicle-gerans','path',g.storage_path,'mime_type',g.mime_type,'byte_size',g.byte_size) into result
  from public.vehicle_gerans g where g.file_id=$2 and g.state='ready' and public.e2_geran_staff();
$q$,'');
end $$;
drop policy if exists geran_file_upload on storage.objects;
drop function public.e2_finance_require_geran(uuid,uuid,text),public.e2_finance_ack_vehicle_notice(uuid,bigint,text),
 public.e2_finance_set_case_vehicle(uuid,bigint,uuid,uuid,numeric,text,text),public.e2_finance_case_vehicle(uuid),public.e2_geran_test_loan_approved(),
 public.e2_geran_reject(uuid,bigint,text),public.e2_geran_verify(uuid,bigint,jsonb,boolean,text),public.e2_geran_finish_upload(uuid),
 public.e2_geran_reserve_upload(text,text,text,bigint,boolean,jsonb,uuid,bigint),public.e2_geran_open(uuid),public.e2_geran_get(uuid),public.e2_geran_search(text,text),
 public.e2_geran_storage(text,text),public.e2_geran_drive_upsert(text,text,text,timestamptz,bigint,text,text,boolean,jsonb,text),public.e2_geran_drive_stored(uuid,text,text),
 public.e2_geran_drive_seen(text[]),public.e2_geran_claim_read(integer),public.e2_geran_finish_read(uuid,uuid,jsonb,text,integer,integer,text,text),
 public.e2_geran_status(),public.e2_geran_sync_mark(text,boolean),public.e2_geran_row(public.vehicle_gerans,boolean),public.e2_geran_issues(public.vehicle_gerans),
 public.e2_geran_summary(public.vehicle_gerans),public.e2_geran_stock(text),public.e2_geran_clean(jsonb,text[]),public.e2_geran_fields(),public.e2_geran_name_fields(),
 public.e2_plate_key(text),public.e2_geran_staff();
alter table public.finance_applications drop column reviewed_geran_id,drop column reviewed_geran_version;
alter table public.finance_cases drop column geran_id,drop column case_vehicle_id,drop column vehicle_price,drop column vehicle_confirmed_with,
 drop column vehicle_note,drop column vehicle_set_by,drop column vehicle_set_at,drop column vehicle_notice_pending;
drop function if exists public.e2_dispatch_geran_sync();
drop function public.e2_claim_geran_dispatch(uuid,text);
drop table public.vehicle_geran_dispatches,public.vehicle_geran_sync,public.vehicle_geran_budget,public.vehicle_geran_reads,public.vehicle_geran_events,public.vehicle_gerans;
delete from storage.buckets where id='vehicle-gerans' and not exists(select 1 from storage.objects where bucket_id='vehicle-gerans');
commit;
