-- PROPOSAL (needs Benny's approval at go-live): daily geran library sync.
-- Requires: migration 20261209120000_geran_library.sql, Edge Function
-- e2-geran-library deployed with E2_GERAN_LIBRARY_ENABLED=true, secrets
-- E2_GERAN_DRIVE_SERVICE_ACCOUNT_JSON and E2_GERAN_DRIVE_FOLDER_ID set.
-- Runs 03:17 Malaysia time (19:17 UTC). Remove with:
--   select cron.unschedule('e2-geran-library-daily');
begin;
create or replace function public.e2_dispatch_geran_sync() returns void language plpgsql security definer set search_path='' as $$
declare token text;dispatch uuid;begin
 perform pg_advisory_xact_lock(20261209,2);
 delete from public.vehicle_geran_dispatches where expires_at<now()-interval '1 day';
 if exists(select 1 from public.vehicle_geran_dispatches where claimed_at is null and expires_at>now()) then return;end if;
 token:='e2geran_'||replace(gen_random_uuid()::text||gen_random_uuid()::text,'-','');
 insert into public.vehicle_geran_dispatches(token_hash) values(encode(sha256(convert_to(token,'UTF8')),'hex')) returning id into dispatch;
 perform net.http_post(url:='https://gkppiuuwsecojcnvkzjl.supabase.co/functions/v1/e2-geran-library',
  headers:=jsonb_build_object('Content-Type','application/json','Authorization','Bearer '||token),
  body:=jsonb_build_object('action','scheduled','dispatch_id',dispatch),timeout_milliseconds:=150000);
end;$$;
revoke all on function public.e2_dispatch_geran_sync() from public,anon,authenticated,service_role;
select cron.schedule('e2-geran-library-daily','17 19 * * *','select public.e2_dispatch_geran_sync()');
commit;
