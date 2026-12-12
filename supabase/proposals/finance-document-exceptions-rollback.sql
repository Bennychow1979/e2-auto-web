-- Rollback for 20261212030000_finance_document_exceptions.sql. Restores the
-- previous functions exactly. Fails if utility_bill files exist (move or
-- delete them first). Recorded exceptions are dropped; history stays in finance_events.
begin;
do $$ declare def text;f regprocedure;
 lic text:=$q$foreach v_category in array case when c.no_driving_licence then array['ic_front','ic_back'] else array['ic_front','ic_back','driving_license'] end loop$q$;
 epf text:=$q$if c.epf_status is null and not exists(select 1 from public.e2_finance_files(target) f where f.category='epf') then$q$;
 cat text:=$q$doc_category in ('ic_front','ic_back','driving_license','utility_bill')$q$;
begin
 if exists(select 1 from public.intake_files where category='utility_bill') or exists(select 1 from public.loan_documents where category='utility_bill') then
  raise exception 'utility_bill files exist; handle them before rollback';end if;
 def:=pg_get_functiondef('public.e2_finance_required_missing(uuid)'::regprocedure);
 if strpos(def,lic)=0 or strpos(def,epf)=0 then raise exception 'required_missing not in expected state';end if;
 def:=replace(def,lic,$q$foreach v_category in array array['ic_front','ic_back','driving_license'] loop$q$);
 execute replace(def,epf,$q$if not exists(select 1 from public.e2_finance_files(target) f where f.category='epf') then$q$);
 foreach f in array array['public.e2_intake_prepare_file(uuid,uuid,uuid,text,text,text,bigint,text[])'::regprocedure,'public.e2_reserve_document(uuid,text,text,text,bigint,text[],boolean)'::regprocedure] loop
  def:=pg_get_functiondef(f);
  if strpos(def,cat)=0 then raise exception '% not in expected state',f;end if;
  execute replace(def,cat,$q$doc_category in ('ic_front','ic_back','driving_license')$q$);
 end loop;
end $$;
alter table public.intake_files drop constraint intake_files_category_check,
 add constraint intake_files_category_check check(category in ('ic_front','ic_back','driving_license','payslip','bank_statement','epf','company_bank_statement','ssm'));
alter table public.loan_documents drop constraint loan_documents_category_check,
 add constraint loan_documents_category_check check(category in ('ic_front','ic_back','driving_license','payslip','bank_statement','epf','company_bank_statement','ssm','employment','tax','financials','vehicle','guarantor'));
drop function public.e2_finance_set_doc_exceptions(uuid,bigint,boolean,text,text,text);
alter table public.finance_cases drop constraint finance_cases_licence_basis,drop column no_driving_licence,drop column licence_basis,drop column epf_status,
 drop column doc_exception_note,drop column doc_exception_by,drop column doc_exception_at;
commit;
