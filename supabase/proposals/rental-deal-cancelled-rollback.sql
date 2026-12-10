-- Rollback for 20261210090000_rental_deal_cancelled.sql (restores the validator
-- exactly). Records already closed as CANCELLED keep that value; the old
-- frontend would show them as open again, so reopen or re-close them first.
do $$ declare f regprocedure:='public.rental_validate_booking(jsonb,jsonb)'::regprocedure; def text; s int; e int;
begin
 def:=pg_get_functiondef(f);
 s:=strpos(def,E'\n -- Deal cancelled before the car came in');
 e:=strpos(def,E'\n if booking is not null then');
 if s=0 or e<=s or strpos(def,$q$'LOST','MOVED','CANCELLED') then$q$)=0 then raise exception 'validator not in expected state'; end if;
 def:=substr(def,1,s-1)||substr(def,e);
 execute replace(def,$q$'LOST','MOVED','CANCELLED') then$q$,$q$'LOST','MOVED') then$q$);
end $$;
