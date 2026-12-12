-- Agreed with Benny 2026-12-12:
-- 1. Office returns a handed-over case to the Salesman for more information
--    (退回给 Salesman 补料). Uses the existing "Needs information" window, so the
--    Salesman can add files to the same application and saves the review again.
--    Not after a bank offer is selected. Submitted bank applications untouched;
--    prepared (unsubmitted) ones go back to review.
--    The Salesman asks for it first with "申请补件" (request to add documents):
--    the case appears in the Office queue "Salesman wants to add documents"
--    and the Office return is prefilled with the requested items.
-- 2. Case notes ("给 Office 的补充说明"): append-only, by the case Salesman or
--    the assigned Submission Admin / Super Admin, kept in case history.
-- 3. Optional upload category "guarantor" (guarantor IC, payslips...) for
--    customer / staff-assisted intake and registered-customer uploads.
-- 4. Relationship "Other" must say who: e1/e2 emergency contacts and guarantor.
-- Requires 20261212102744_finance_document_exceptions.sql.
-- Rollback: supabase/proposals/finance-return-notes-relationship-rollback.sql
begin;

alter table public.finance_cases
 add column supplement_request text[] check(supplement_request is null or (cardinality(supplement_request) between 1 and 40)),
 add column supplement_requested_by uuid references auth.users(id),
 add column supplement_requested_at timestamptz,
 add column supplement_request_note text not null default '' check(length(supplement_request_note)<=1000);
create index finance_cases_supplement_requested on public.finance_cases(supplement_requested_at) where supplement_requested_at is not null;
create index finance_cases_supplement_requested_by on public.finance_cases(supplement_requested_by);

-- Salesman asks the Office to reopen the case for more documents. Empty items cancel the request.
create function public.e2_finance_request_supplement(target uuid,expected_revision bigint,items text[],note text)
returns public.finance_cases language plpgsql security definer set search_path='' as $$
declare c public.finance_cases;n text:=btrim(coalesce(note,''));list text[];begin
 c:=public.e2_finance_lock_case(target,expected_revision,'sales');
 list:=array(select btrim(i) from unnest(coalesce(items,'{}'::text[])) i where btrim(i)<>'');
 if length(n)>1000 or n ~ '[<>]' then raise exception 'Note is too long or has invalid characters.';end if;
 if cardinality(list)=0 then
  if c.supplement_requested_at is null then return c;end if;
  update public.finance_cases set supplement_request=null,supplement_requested_by=null,supplement_requested_at=null,supplement_request_note='',revision=revision+1,updated_at=now()
   where id=target returning * into c;
  insert into public.finance_events(case_id,actor,event,note) values(target,auth.uid(),'supplement_request_cancelled',n);
  return c;
 end if;
 if c.handed_at is null then raise exception 'Before handover you can add files directly.';end if;
 if c.selected_application_id is not null then raise exception 'A bank offer is already selected. Ask the Office to record follow-up on that application.';end if;
 if c.review_state='needs_information' then raise exception 'The Office has already returned this case. Add the files now.';end if;
 if not public.e2_finance_text_list(list) then raise exception 'List what you want to add (one per line, up to 40, 200 characters each).';end if;
 update public.finance_cases set supplement_request=list,supplement_requested_by=auth.uid(),supplement_requested_at=now(),supplement_request_note=n,revision=revision+1,updated_at=now()
  where id=target returning * into c;
 insert into public.finance_events(case_id,actor,event,note,evidence) values(target,auth.uid(),'supplement_requested',n,jsonb_build_object('items',to_jsonb(list)));
 return c;
end;$$;

create function public.e2_finance_return_to_sales(target uuid,expected_revision bigint,items text[],note text)
returns public.finance_cases language plpgsql security definer set search_path='' as $$
declare c public.finance_cases;n text:=btrim(coalesce(note,''));list text[];begin
 c:=public.e2_finance_lock_case(target,expected_revision,'office');
 if c.handed_at is null then raise exception 'Only handed-over cases can be returned to the Salesman.';end if;
 if c.selected_application_id is not null then raise exception 'A bank offer is already selected. Record follow-up on that application instead.';end if;
 list:=array(select btrim(i) from unnest(coalesce(items,'{}'::text[])) i where btrim(i)<>'');
 if cardinality(list)=0 or not public.e2_finance_text_list(list) then raise exception 'List what the Salesman must add (one per line, up to 40, 200 characters each).';end if;
 if length(n)>1000 then raise exception 'Note is too long.';end if;
 update public.finance_cases set review_state='needs_information',missing_items=list,reviewed_content_revision=null,reviewed_by=null,reviewed_at=null,
  supplement_request=null,supplement_requested_by=null,supplement_requested_at=null,supplement_request_note='',
  revision=revision+1,updated_at=now() where id=target returning * into c;
 update public.finance_applications set status='draft',reviewed_at=null,reviewed_by=null,reviewed_content_revision=null,review_note=null,revision=revision+1,updated_at=now()
  where case_id=target and submitted_at is null and status='ready';
 if c.loan_id is not null then update public.loan_applications set status='Needs information',revision=revision+1,updated_at=now() where id=c.loan_id;
 else update public.intake_submissions set status='Needs information',revision=revision+1,updated_at=now() where id=c.intake_id;end if;
 insert into public.finance_events(case_id,actor,event,note,evidence) values(target,auth.uid(),'returned_to_salesman',n,jsonb_build_object('missing_items',to_jsonb(list)));
 return c;
end;$$;

create function public.e2_finance_add_case_note(target uuid,note text) returns void language plpgsql security definer set search_path='' as $$
declare c public.finance_cases;n text:=btrim(coalesce(note,''));begin
 c:=public.e2_finance_lock_case(target,null,'either');
 if length(n) not between 3 and 1000 or n ~ '[<>]' then raise exception 'Write the note (3-1000 characters, no < or >).';end if;
 if (select count(*) from public.finance_events where case_id=target and event='case_note' and created_at>now()-interval '1 day')>=50 then raise exception 'Too many notes today on this case.';end if;
 insert into public.finance_events(case_id,actor,event,note) values(target,auth.uid(),'case_note',n);
end;$$;

revoke all on function public.e2_finance_request_supplement(uuid,bigint,text[],text),public.e2_finance_return_to_sales(uuid,bigint,text[],text),public.e2_finance_add_case_note(uuid,text) from public,anon,authenticated;
grant execute on function public.e2_finance_request_supplement(uuid,bigint,text[],text),public.e2_finance_return_to_sales(uuid,bigint,text[],text),public.e2_finance_add_case_note(uuid,text) to authenticated;

alter table public.intake_files drop constraint intake_files_category_check,
 add constraint intake_files_category_check check(category in ('ic_front','ic_back','driving_license','payslip','bank_statement','epf','company_bank_statement','ssm','utility_bill','guarantor'));

do $$ declare def text;f regprocedure;
 cat text:=$q$doc_category in ('ic_front','ic_back','driving_license','utility_bill')$q$;
 extra text:=$q${"e1_relation_other":{"label":"Emergency contact 1 relationship (who)","type":"text","required":false,"max":100},"e2_relation_other":{"label":"Emergency contact 2 relationship (who)","type":"text","required":false,"max":100},"g_relation_other":{"label":"Guarantor relationship (who)","type":"text","required":false,"max":100},$q$;
 rule text:=$q$-- Relationship "Other" must say who (emergency contacts and guarantor).
 if input->>'e1_relation' is distinct from 'Other' then clean:=clean||jsonb_build_object('e1_relation_other','');end if;
 if input->>'e2_relation' is distinct from 'Other' then clean:=clean||jsonb_build_object('e2_relation_other','');end if;
 if input->>'guarantor' is distinct from 'Yes' or input->>'g_relation' is distinct from 'Other' then clean:=clean-'g_relation_other';end if;
 if complete then
  if input->>'e1_relation'='Other' and coalesce(clean->>'e1_relation_other','')='' then raise exception 'Complete: Emergency contact 1 — who is this person (relationship)?';end if;
  if input->>'e2_relation'='Other' and coalesce(clean->>'e2_relation_other','')='' then raise exception 'Complete: Emergency contact 2 — who is this person (relationship)?';end if;
  if input->>'guarantor'='Yes' and input->>'g_relation'='Other' and coalesce(clean->>'g_relation_other','')='' then raise exception 'Complete: Guarantor — relationship with the hirer?';end if;
 end if;
 return clean;$q$;
begin
 foreach f in array array['public.e2_intake_prepare_file(uuid,uuid,uuid,text,text,text,bigint,text[])'::regprocedure,'public.e2_reserve_document(uuid,text,text,text,bigint,text[],boolean)'::regprocedure] loop
  def:=pg_get_functiondef(f);
  if (select count(*) from regexp_matches(def,$q$doc_category in \('ic_front','ic_back','driving_license','utility_bill'\)$q$,'g'))<>1 then raise exception '% changed; no changes made',f;end if;
  execute replace(def,cat,$q$doc_category in ('ic_front','ic_back','driving_license','utility_bill','guarantor')$q$);
 end loop;
 foreach f in array array['public.e2_validate_intake_details(jsonb,boolean,numeric)'::regprocedure,'public.e2_validate_loan_details(jsonb,boolean,numeric)'::regprocedure] loop
  def:=pg_get_functiondef(f);
  if (length(def)-length(replace(def,'$schema${','')))/length('$schema${')<>1 or (length(def)-length(replace(def,'return clean;','')))/length('return clean;')<>1
   or strpos(def,'relation_other')>0 or strpos(def,'"e1_relation":')=0 or strpos(def,'"g_relation":')=0 then raise exception '% changed; no changes made',f;end if;
  def:=replace(def,'$schema${','$schema$'||extra);
  execute replace(def,'return clean;',rule);
 end loop;
end $$;
commit;
