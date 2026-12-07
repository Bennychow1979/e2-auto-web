-- One-off private settings update, NOT a schema migration.
-- Run this SELECT separately first. Confirm CIMB, 14 numeric digits, prefix 9872.
select s.revision, f
from public.rental_settings s, jsonb_array_elements(s.data->'financiers') f
where s.id='lists' and f->>'code'='GFS';

-- Run only after the preflight has been reviewed. Recheck under a row lock.
-- Existing stamp/audit triggers advance revision and capture the before/after.
do $$
declare current_data jsonb; gfs jsonb; matches integer; next_financiers jsonb;
begin
 select data into current_data from public.rental_settings where id='lists' for update;
 if current_data is null or jsonb_typeof(current_data->'financiers') is distinct from 'array' then
  raise exception 'Missing financier settings; no changes made';
 end if;
 select count(*) into matches from jsonb_array_elements(current_data->'financiers') f where f->>'code'='GFS';
 if matches<>1 then raise exception 'Expected exactly one GFS rule; no changes made'; end if;
 select f into gfs from jsonb_array_elements(current_data->'financiers') f where f->>'code'='GFS';
 if gfs#>>'{alt,bank}' is distinct from 'CIMB'
    or gfs#>'{alt,acct_digits}' is distinct from '14'::jsonb
    or jsonb_typeof(gfs#>'{alt,acct_prefixes}') is distinct from 'array'
    or not coalesce((gfs#>'{alt,acct_prefixes}') ? '9872',false) then
  raise exception 'GFS CIMB rule must be 14 digits with prefix 9872; no changes made';
 end if;
 -- A repeat run must not generate another revision/audit entry.
 if not (gfs->'alt' ? 'only') and gfs#>>'{alt,label}'='CIMB' then return; end if;
 select jsonb_agg(case when f->>'code'='GFS'
   then jsonb_set(f #- '{alt,only}','{alt,label}','"CIMB"'::jsonb)
   else f end order by ord)
 into next_financiers from jsonb_array_elements(current_data->'financiers') with ordinality t(f,ord);
 update public.rental_settings set data=jsonb_set(current_data,'{financiers}',next_financiers) where id='lists';
end $$;

select s.revision, f
from public.rental_settings s, jsonb_array_elements(s.data->'financiers') f
where s.id='lists' and f->>'code'='GFS';
