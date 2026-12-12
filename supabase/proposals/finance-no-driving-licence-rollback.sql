-- Rollback for 20261212030000_finance_no_driving_licence.sql. Restores the
-- licence requirement exactly; recorded reasons are dropped (history stays in finance_events).
begin;
do $$ declare def text;b text:=$q$foreach v_category in array case when c.no_driving_licence then array['ic_front','ic_back'] else array['ic_front','ic_back','driving_license'] end loop$q$;begin
 def:=pg_get_functiondef('public.e2_finance_required_missing(uuid)'::regprocedure);
 if strpos(def,b)=0 then raise exception 'required_missing not in expected state';end if;
 execute replace(def,b,$q$foreach v_category in array array['ic_front','ic_back','driving_license'] loop$q$);
end $$;
drop function public.e2_finance_set_no_licence(uuid,bigint,boolean,text);
alter table public.finance_cases drop constraint finance_cases_no_licence_note,drop column no_driving_licence,drop column no_licence_note,drop column no_licence_by,drop column no_licence_at;
commit;
