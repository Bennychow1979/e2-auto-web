begin;
create or replace function public.e2_dispatch_photo_sync() returns integer
language plpgsql security definer set search_path='' as $$
declare cfg record; token text; lease uuid; total integer:=0;
begin
 for cfg in select s.* from public.vehicle_photo_sync s join public.vehicles v on v.id=s.vehicle_id
 where s.enabled and s.next_check_at<=now() and (s.lease_until is null or s.lease_until<=now())
 and v.lifecycle_state='active' and v.publication='published'
 and exists(select 1 from public.staff_memberships m where m.user_id=s.actor_id and m.active and m.role in ('super_admin','admin'))
 order by s.next_check_at limit 3 for update of s skip locked loop
  lease:=gen_random_uuid(); token:='e2photo_'||replace(gen_random_uuid()::text||gen_random_uuid()::text,'-','');
  update public.vehicle_photo_sync set lease_id=lease,token_hash=encode(sha256(convert_to(token,'UTF8')),'hex'),
   lease_until=now()+interval '5 minutes',claimed_at=null,snapshot=null,next_check_at=date_trunc('hour',now())+interval '1 hour'
   where vehicle_id=cfg.vehicle_id;
  perform net.http_post(url:='https://gkppiuuwsecojcnvkzjl.supabase.co/functions/v1/e2-drive-photo-sync',
   headers:=jsonb_build_object('Content-Type','application/json','Authorization','Bearer '||token),
   body:=jsonb_build_object('vehicle',cfg.vehicle_id,'lease',lease),timeout_milliseconds:=120000);
  total:=total+1;
 end loop;
 return total;
end;$$;
revoke all on function public.e2_dispatch_photo_sync() from public,anon,authenticated,service_role;


commit;

