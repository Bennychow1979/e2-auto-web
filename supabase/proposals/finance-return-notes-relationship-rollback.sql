-- Rollback for 20261212080000_finance_return_notes_relationship.sql. Restores
-- the previous functions exactly. Refuses while guarantor intake files exist.
-- Saved *_relation_other answers stay in stored details but are no longer accepted on save.
begin;
do $$ declare def text;f regprocedure;s int;e int;
 extra text:=$q${"e1_relation_other":{"label":"Emergency contact 1 relationship (who)","type":"text","required":false,"max":100},"e2_relation_other":{"label":"Emergency contact 2 relationship (who)","type":"text","required":false,"max":100},"g_relation_other":{"label":"Guarantor relationship (who)","type":"text","required":false,"max":100},$q$;
begin
 if exists(select 1 from public.intake_files where category='guarantor') then raise exception 'guarantor intake files exist; handle them before rollback';end if;
 foreach f in array array['public.e2_intake_prepare_file(uuid,uuid,uuid,text,text,text,bigint,text[])'::regprocedure,'public.e2_reserve_document(uuid,text,text,text,bigint,text[],boolean)'::regprocedure] loop
  def:=pg_get_functiondef(f);
  if strpos(def,$q$doc_category in ('ic_front','ic_back','driving_license','utility_bill','guarantor')$q$)=0 then raise exception '% not in expected state',f;end if;
  execute replace(def,$q$doc_category in ('ic_front','ic_back','driving_license','utility_bill','guarantor')$q$,$q$doc_category in ('ic_front','ic_back','driving_license','utility_bill')$q$);
 end loop;
 foreach f in array array['public.e2_validate_intake_details(jsonb,boolean,numeric)'::regprocedure,'public.e2_validate_loan_details(jsonb,boolean,numeric)'::regprocedure] loop
  def:=pg_get_functiondef(f);
  s:=strpos(def,'-- Relationship "Other" must say who');e:=strpos(def,E'\n return clean;');
  if strpos(def,'$schema$'||extra)=0 or s=0 or e<=s then raise exception '% not in expected state',f;end if;
  def:=substr(def,1,s-1)||substr(def,e+2);
  execute replace(def,'$schema$'||extra,'$schema${');
 end loop;
end $$;
alter table public.intake_files drop constraint intake_files_category_check,
 add constraint intake_files_category_check check(category in ('ic_front','ic_back','driving_license','payslip','bank_statement','epf','company_bank_statement','ssm','utility_bill'));
drop function public.e2_finance_request_supplement(uuid,bigint,text[],text),public.e2_finance_return_to_sales(uuid,bigint,text[],text),public.e2_finance_add_case_note(uuid,text);
alter table public.finance_cases drop column supplement_request,drop column supplement_requested_by,drop column supplement_requested_at,drop column supplement_request_note;
commit;
