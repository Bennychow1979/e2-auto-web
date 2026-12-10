-- Rental: close reason CANCELLED ("交易取消" - the owner cancelled the sale or
-- the loan failed, so the car never came in for rent).
-- * CANCELLED counts as closed for the new-booking guard, like the other close reasons.
-- * Closing as CANCELLED is refused while a reservation is still active or the
--   car is with a renter (cancel the booking / record the return first).
-- Only the internal validator changes; save/move RPCs, permissions, revision
-- checks, history and audit are untouched. Fail-closed if the function differs.
-- Rollback: supabase/proposals/rental-deal-cancelled-rollback.sql
do $$ declare f regprocedure:='public.rental_validate_booking(jsonb,jsonb)'::regprocedure; def text;
 a text:=$q$'LOST','MOVED') then$q$; b text:=E'\n if booking is not null then';
begin
 def:=pg_get_functiondef(f);
 if (select count(*) from regexp_matches(def,$q$'LOST','MOVED'\) then$q$,'g'))<>1
  or (select count(*) from regexp_matches(def,E'\\n if booking is not null then','g'))<>1
  or strpos(def,'Deal cancelled before the car came in')>0 then raise exception 'rental_validate_booking changed; no changes made'; end if;
 def:=replace(def,a,$q$'LOST','MOVED','CANCELLED') then$q$);
 def:=replace(def,b,$q$
 -- Deal cancelled before the car came in: no reservation or renter may remain.
 if proposed->>'car_status'='CANCELLED' and prior->>'car_status' is distinct from 'CANCELLED' then
  if booking is not null then raise exception 'Cancel the reservation (refund the deposit) before closing as deal cancelled'; end if;
  if last_live is not null and coalesce(nullif(last_live->>'type',''),case when upper(coalesce(last_live->>'to','')||' '||coalesce(last_live->>'note',''))~'REPO|RETURN|BTC|STOCK|SHOWROOM|BACK' then 'IN' else 'OUT' end)='OUT' then
   raise exception 'The car is still with a renter. Record the return before closing as deal cancelled'; end if;
 end if;$q$||b);
 execute def;
end $$;
