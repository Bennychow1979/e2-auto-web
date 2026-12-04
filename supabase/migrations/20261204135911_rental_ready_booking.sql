begin;

-- Allow reservations on READY as well as pending cars. Keep revision locking,
-- permission checks, positive deposits and append-only booking history in the existing RPCs.
-- Legacy handovers without a type follow the same in/out classification as the UI.
create or replace function public.rental_validate_booking(prior jsonb, proposed jsonb)
returns void language plpgsql security invoker set search_path='' as $$
declare
 pending boolean; tracked boolean; booking jsonb; prior_booking jsonb;
 hist jsonb; prior_hist jsonb; entry jsonb; archived jsonb; last_live jsonb;
 hands jsonb; pays jsonb; i integer; amount numeric;
begin
 prior=coalesce(prior,'{}'::jsonb);
 if proposed ? 'pending_disbursement' and jsonb_typeof(proposed->'pending_disbursement')<>'boolean' then
  raise exception 'Invalid pending disbursement flag';
 end if;
 if prior ? 'pending_disbursement' and not proposed ? 'pending_disbursement' then
  raise exception 'Keep the disbursement state when saving';
 end if;
 pending=coalesce(proposed->>'pending_disbursement','false')='true';
 tracked=prior ? 'pending_disbursement' or proposed ? 'pending_disbursement';
 pays=coalesce(proposed->'payments','[]'::jsonb);
 hands=coalesce(nullif(proposed->'handovers','null'::jsonb),'[]'::jsonb);
 if jsonb_typeof(pays)<>'array' or jsonb_typeof(hands)<>'array' then raise exception 'Invalid payment or handover list'; end if;
 if pending then
  if jsonb_array_length(pays)>0 or exists(select 1 from jsonb_array_elements(hands) h where coalesce(nullif(h->>'type',''),case when upper(coalesce(h->>'to','')||' '||coalesce(h->>'note',''))~'REPO|RETURN|BTC|STOCK|SHOWROOM|BACK' then 'IN' else 'OUT' end)='OUT' and coalesce(h->>'void','false')<>'true') then
   raise exception 'Loan not disbursed: cannot record payments or rent out';
  end if;
 elsif tracked then
  if coalesce(proposed->>'account_no','')!~'^[0-9]+$' or nullif(proposed->>'first_payment_date','') is null then
   raise exception 'Complete account number and first payment date before disbursement';
  end if;
  perform public.rental_date(proposed->>'first_payment_date');
 end if;

 booking=nullif(proposed->'booking','null'::jsonb);
 prior_booking=nullif(prior->'booking','null'::jsonb);
 hist=coalesce(proposed->'booking_history','[]'::jsonb);
 prior_hist=coalesce(prior->'booking_history','[]'::jsonb);
 if jsonb_typeof(hist)<>'array' or jsonb_typeof(prior_hist)<>'array' then raise exception 'Invalid booking history'; end if;
 -- Existing cancellation/conversion evidence is append-only.
 if jsonb_array_length(hist)<jsonb_array_length(prior_hist) then raise exception 'Keep booking history'; end if;
 for i in 0..jsonb_array_length(prior_hist)-1 loop
  if hist->i is distinct from prior_hist->i then raise exception 'Keep booking history'; end if;
 end loop;
 select h.value into last_live from jsonb_array_elements(hands) with ordinality h(value,ord)
  where coalesce(h.value->>'void','false')<>'true' order by h.ord desc limit 1;
 if booking is not null then
  if jsonb_typeof(booking)<>'object' or jsonb_typeof(booking->'deposit') is distinct from 'number'
     or nullif(btrim(booking->>'to'),'') is null or nullif(btrim(booking->>'phone'),'') is null
     or nullif(booking->>'date','') is null then raise exception 'Booking needs a renter, phone, date and positive deposit'; end if;
  if (booking->>'deposit')::numeric<=0 then raise exception 'Booking deposit must be positive'; end if;
  perform public.rental_date(booking->>'date');
  if coalesce(nullif(last_live->>'type',''),case when upper(coalesce(last_live->>'to','')||' '||coalesce(last_live->>'note',''))~'REPO|RETURN|BTC|STOCK|SHOWROOM|BACK' then 'IN' else 'OUT' end)='OUT' and last_live is not null then raise exception 'Convert or cancel the booking before rent-out'; end if;
  if prior_booking is null and proposed->>'car_status' in ('RETURNED','OWNER TAKE BACK','REDEEM','AUCTIONED','LOST','MOVED') then
   raise exception 'New bookings require an active in-stock vehicle';
  end if;
 end if;
 if prior_booking is not null and prior_booking is distinct from booking then
  select h.value into archived from jsonb_array_elements(hist) with ordinality h(value,ord)
   where h.ord>jsonb_array_length(prior_hist) and h.value @> prior_booking
     and h.value->>'status' in ('CANCELLED','CONVERTED') order by h.ord desc limit 1;
  if archived is null then raise exception 'Archive the original booking before clearing or replacing it'; end if;
  if archived->>'status'='CONVERTED' then
   if pending or last_live->>'type' is distinct from 'OUT'
      or last_live->'deposit' is distinct from prior_booking->'deposit'
      or jsonb_typeof(proposed->'actual_rent') is distinct from 'number'
      or proposed->'actual_rent' is distinct from last_live->'rent'
      or hands is not distinct from coalesce(prior->'handovers','[]'::jsonb) then
    raise exception 'Booking conversion needs a rent-out and matching total upfront';
   end if;
  end if;
 end if;
 -- Deposit remains part of the total even when the handover is edited later.
 for entry in select value from jsonb_array_elements(hands) loop
  if nullif(entry->'deposit','null'::jsonb) is not null then
   if jsonb_typeof(entry->'deposit')<>'number' or jsonb_typeof(entry->'rent') is distinct from 'number' then
    raise exception 'Total upfront must include the booking deposit';
   end if;
   amount=(entry->>'deposit')::numeric;
   if amount<=0 or (entry->>'rent')::numeric<amount then raise exception 'Total upfront must include the booking deposit'; end if;
  end if;
 end loop;
end $$;
revoke all on function public.rental_validate_booking(jsonb,jsonb) from public,anon,authenticated;


commit;
