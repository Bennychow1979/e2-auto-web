-- Document exceptions and utility bill (agreed with Benny 2026-12-12).
-- * Driving licence: if the applicant has one it must be attached. If not, the
--   Salesman (before handover) or the assigned Submission Admin / Super Admin
--   marks "no driving licence", optionally "stand-alone" or "licensed guarantor
--   supports"; the licence file is then not required.
-- * EPF (salary applicants): "none" (payslip has no EPF contribution) or
--   "later" (to follow); EPF is then not required for handover.
--   "later" stays visible as a follow-up item until an EPF file is uploaded.
-- * Notes are optional. IC, payslips and bank statements are unchanged.
-- * New optional upload category utility_bill (electricity / water bill).
-- Rollback: supabase/proposals/finance-document-exceptions-rollback.sql
begin;
alter table public.finance_cases
 add column no_driving_licence boolean not null default false,
 add column licence_basis text check(licence_basis in ('standalone','guarantor')),
 add column epf_status text check(epf_status in ('none','later')),
 add column doc_exception_note text not null default '' check(length(doc_exception_note)<=300 and doc_exception_note !~ '[<>]'),
 add column doc_exception_by uuid references auth.users(id),
 add column doc_exception_at timestamptz,
 add constraint finance_cases_licence_basis check(no_driving_licence or licence_basis is null);
create index finance_cases_doc_exception_by on public.finance_cases(doc_exception_by);

create function public.e2_finance_set_doc_exceptions(target uuid,expected_revision bigint,no_licence boolean,basis text,epf text,note text)
returns public.finance_cases language plpgsql security definer set search_path='' as $$
declare c public.finance_cases;n text:=btrim(coalesce(note,''));b text:=nullif(basis,'');e text:=nullif(epf,'');begin
 c:=public.e2_finance_lock_case(target,expected_revision,'either');
 if no_licence is null then raise exception 'Choose whether the applicant has a driving licence.';end if;
 if b is not null and b not in ('standalone','guarantor') then raise exception 'Unknown licence option.';end if;
 if not no_licence then b:=null;end if;
 if e is not null and e not in ('none','later') then raise exception 'Unknown EPF option.';end if;
 if length(n)>300 or n ~ '[<>]' then raise exception 'Note is too long or has invalid characters.';end if;
 if c.no_driving_licence=no_licence and c.licence_basis is not distinct from b and c.epf_status is not distinct from e and c.doc_exception_note=n then return c;end if;
 update public.finance_cases set no_driving_licence=no_licence,licence_basis=b,epf_status=e,doc_exception_note=n,doc_exception_by=auth.uid(),doc_exception_at=now(),
  revision=revision+1,updated_at=now() where id=target returning * into c;
 insert into public.finance_events(case_id,actor,event,note,evidence) values(target,auth.uid(),'document_exceptions_updated',n,
  jsonb_build_object('no_driving_licence',no_licence,'licence_basis',b,'epf_status',e));
 return c;
end;$$;
revoke all on function public.e2_finance_set_doc_exceptions(uuid,bigint,boolean,text,text,text) from public,anon,authenticated;
grant execute on function public.e2_finance_set_doc_exceptions(uuid,bigint,boolean,text,text,text) to authenticated;

alter table public.intake_files drop constraint intake_files_category_check,
 add constraint intake_files_category_check check(category in ('ic_front','ic_back','driving_license','payslip','bank_statement','epf','company_bank_statement','ssm','utility_bill'));
alter table public.loan_documents drop constraint loan_documents_category_check,
 add constraint loan_documents_category_check check(category in ('ic_front','ic_back','driving_license','payslip','bank_statement','epf','company_bank_statement','ssm','employment','tax','financials','vehicle','guarantor','utility_bill'));

do $$ declare def text;f regprocedure;
 lic text:=$q$foreach v_category in array array['ic_front','ic_back','driving_license'] loop$q$;
 epf text:=$q$if not exists(select 1 from public.e2_finance_files(target) f where f.category='epf') then$q$;
 cat text:=$q$doc_category in ('ic_front','ic_back','driving_license')$q$;
begin
 def:=pg_get_functiondef('public.e2_finance_required_missing(uuid)'::regprocedure);
 if (select count(*) from regexp_matches(def,$q$foreach v_category in array array\['ic_front','ic_back','driving_license'\] loop$q$,'g'))<>1
  or (select count(*) from regexp_matches(def,$q$if not exists\(select 1 from public\.e2_finance_files\(target\) f where f\.category='epf'\) then$q$,'g'))<>1 then
  raise exception 'required_missing changed; no changes made';end if;
 def:=replace(def,lic,$q$foreach v_category in array case when c.no_driving_licence then array['ic_front','ic_back'] else array['ic_front','ic_back','driving_license'] end loop$q$);
 execute replace(def,epf,$q$if c.epf_status is null and not exists(select 1 from public.e2_finance_files(target) f where f.category='epf') then$q$);
 foreach f in array array['public.e2_intake_prepare_file(uuid,uuid,uuid,text,text,text,bigint,text[])'::regprocedure,'public.e2_reserve_document(uuid,text,text,text,bigint,text[],boolean)'::regprocedure] loop
  def:=pg_get_functiondef(f);
  if (select count(*) from regexp_matches(def,$q$doc_category in \('ic_front','ic_back','driving_license'\)$q$,'g'))<>1 then raise exception '% changed; no changes made',f;end if;
  execute replace(def,cat,$q$doc_category in ('ic_front','ic_back','driving_license','utility_bill')$q$);
 end loop;
end $$;
commit;
