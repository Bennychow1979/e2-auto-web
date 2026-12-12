-- Applicant (hirer) without a driving licence. The Salesman (or the assigned
-- Submission Admin / Super Admin) records "no driving licence" with a reason;
-- the driving-licence file is then no longer a required case document.
-- IC front/back, applicant-type documents and every other check are unchanged.
-- The reason is shown on the case so the Admin tells the bank.
-- Rollback: supabase/proposals/finance-no-driving-licence-rollback.sql
begin;
alter table public.finance_cases
 add column no_driving_licence boolean not null default false,
 add column no_licence_note text not null default '' check(length(no_licence_note)<=300),
 add column no_licence_by uuid references auth.users(id),
 add column no_licence_at timestamptz,
 add constraint finance_cases_no_licence_note check(not no_driving_licence or length(btrim(no_licence_note))>=5);
create index finance_cases_no_licence_by on public.finance_cases(no_licence_by);

create function public.e2_finance_set_no_licence(target uuid,expected_revision bigint,no_licence boolean,note text)
returns public.finance_cases language plpgsql security definer set search_path='' as $$
declare c public.finance_cases;n text:=btrim(coalesce(note,''));begin
 c:=public.e2_finance_lock_case(target,expected_revision,'either');
 if no_licence is null then raise exception 'Choose whether the applicant has a driving licence.';end if;
 if no_licence and length(n) not between 5 and 300 then raise exception 'Give the reason (e.g. who will drive the car), 5-300 characters.';end if;
 if not no_licence then n:='';end if;
 if c.no_driving_licence=no_licence and c.no_licence_note=n then return c;end if;
 update public.finance_cases set no_driving_licence=no_licence,no_licence_note=n,no_licence_by=auth.uid(),no_licence_at=now(),revision=revision+1,updated_at=now()
  where id=target returning * into c;
 insert into public.finance_events(case_id,actor,event,note) values(target,auth.uid(),case when no_licence then 'no_driving_licence_recorded' else 'no_driving_licence_cleared' end,n);
 return c;
end;$$;
revoke all on function public.e2_finance_set_no_licence(uuid,bigint,boolean,text) from public,anon,authenticated;
grant execute on function public.e2_finance_set_no_licence(uuid,bigint,boolean,text) to authenticated;

do $$ declare def text;a text:=$q$foreach v_category in array array['ic_front','ic_back','driving_license'] loop$q$;begin
 def:=pg_get_functiondef('public.e2_finance_required_missing(uuid)'::regprocedure);
 if (select count(*) from regexp_matches(def,$q$foreach v_category in array array\['ic_front','ic_back','driving_license'\] loop$q$,'g'))<>1 then raise exception 'required_missing changed; no changes made';end if;
 execute replace(def,a,$q$foreach v_category in array case when c.no_driving_licence then array['ic_front','ic_back'] else array['ic_front','ic_back','driving_license'] end loop$q$);
end $$;
commit;
