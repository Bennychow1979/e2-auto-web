begin;
-- Opt-in, server-only synchronization. No default enrollment or cron activation.
create table public.vehicle_photo_sync (
 vehicle_id uuid primary key references public.vehicles(id) on delete cascade,
 folder_id text not null unique check(folder_id ~ '^[A-Za-z0-9_-]{10,200}$'),
 actor_id uuid not null references auth.users(id),
 enabled boolean not null default false,
 next_check_at timestamptz not null default now(),
 lease_id uuid, token_hash text, lease_until timestamptz, claimed_at timestamptz,
 snapshot jsonb, last_checked_at timestamptz, last_synced_at timestamptz,
 last_result text check(last_result in ('updated','unchanged','failed')),
 failures integer not null default 0
);
alter table public.vehicle_photo_sync enable row level security;
revoke all on public.vehicle_photo_sync from public,anon,authenticated;
grant all on public.vehicle_photo_sync to service_role;

create function public.e2_photo_sync_snapshot(target uuid) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('vehicle',jsonb_build_object('id',v.id,'plate',v.plate,'publication',v.publication,
 'lifecycle_state',v.lifecycle_state,'updated_at',v.updated_at),
 'photos',coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'position',p.position,'source',p.source,
 'folder_id',d.folder_id,'file_id',d.file_id,'checksum',d.checksum,'mime_type',d.mime_type,'size_bytes',d.size_bytes)
 order by p.position,p.id) from public.vehicle_photos p left join public.vehicle_drive_photos d on d.photo_id=p.id
 where p.vehicle_id=v.id),'[]'::jsonb))
 from public.vehicles v where v.id=target;
$$;
revoke all on function public.e2_photo_sync_snapshot(uuid) from public,anon,authenticated,service_role;

create function public.e2_dispatch_photo_sync() returns integer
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
   lease_until=now()+interval '5 minutes',claimed_at=null,snapshot=null,next_check_at=now()+interval '1 hour'
   where vehicle_id=cfg.vehicle_id;
  perform net.http_post(url:='https://gkppiuuwsecojcnvkzjl.supabase.co/functions/v1/e2-drive-photo-sync',
   headers:=jsonb_build_object('Content-Type','application/json','Authorization','Bearer '||token),
   body:=jsonb_build_object('vehicle',cfg.vehicle_id,'lease',lease),timeout_milliseconds:=120000);
  total:=total+1;
 end loop;
 return total;
end;$$;
revoke all on function public.e2_dispatch_photo_sync() from public,anon,authenticated,service_role;

create function public.e2_claim_photo_sync(target uuid,lease uuid,token text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare cfg public.vehicle_photo_sync%rowtype; snap jsonb;
begin
 select * into cfg from public.vehicle_photo_sync where vehicle_id=target for update;
 if not found or lease is null or token is null or cfg.lease_until is null or not cfg.enabled or cfg.lease_id is distinct from lease or cfg.claimed_at is not null
 or cfg.lease_until<=now() or cfg.token_hash is distinct from encode(sha256(convert_to(token,'UTF8')),'hex')
 then return null; end if;
 if not exists(select 1 from public.staff_memberships where user_id=cfg.actor_id and active and role in ('super_admin','admin')) then return null; end if;
 snap:=public.e2_photo_sync_snapshot(target);
 if snap->'vehicle'->>'publication' is distinct from 'published' or snap->'vehicle'->>'lifecycle_state' is distinct from 'active'
 then return null; end if;
 update public.vehicle_photo_sync set claimed_at=now(),token_hash=null,snapshot=snap where vehicle_id=target;
 return jsonb_build_object('folder_id',cfg.folder_id,'snapshot',snap);
end;$$;
revoke all on function public.e2_claim_photo_sync(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.e2_claim_photo_sync(uuid,uuid,text) to service_role;

create function public.e2_finish_photo_sync(target uuid,lease uuid,outcome text,items jsonb default null) returns boolean
language plpgsql security definer set search_path='' as $$
declare cfg public.vehicle_photo_sync%rowtype; car public.vehicles%rowtype; item jsonb; photo uuid; pos integer:=0;
begin
 select * into cfg from public.vehicle_photo_sync where vehicle_id=target for update;
 if not found or lease is null or cfg.lease_until is null or not cfg.enabled or cfg.lease_id is distinct from lease or cfg.claimed_at is null
 or cfg.lease_until<=now() then return false; end if;
 if outcome is null or outcome not in ('updated','unchanged','failed') then raise exception 'Invalid outcome'; end if;
 if outcome<>'failed' then
  select * into car from public.vehicles where id=target for update;
  if car.publication is distinct from 'published' or car.lifecycle_state is distinct from 'active'
   or cfg.snapshot is distinct from public.e2_photo_sync_snapshot(target)
   or not exists(select 1 from public.staff_memberships where user_id=cfg.actor_id and active and role in ('super_admin','admin'))
  then raise exception 'Vehicle or album changed during sync'; end if;
 end if;
 if outcome='updated' then
  if jsonb_typeof(items) is distinct from 'array' or jsonb_array_length(items) not between 1 and 30
  then raise exception 'A complete nonempty album is required'; end if;
  if not exists(select 1 from public.vehicle_drive_photos where vehicle_id=target and folder_id=cfg.folder_id)
   or exists(select 1 from public.vehicle_photos p left join public.vehicle_drive_photos d on d.photo_id=p.id
    where p.vehicle_id=target and (p.source<>'drive' or d.folder_id is distinct from cfg.folder_id))
  then raise exception 'Only an existing single-folder Drive album can sync'; end if;
  if exists(select 1 from jsonb_array_elements(items) x where x->>'folder_id' is distinct from cfg.folder_id)
   or (select count(distinct x->>'file_id') from jsonb_array_elements(items) x)<>jsonb_array_length(items)
   or (select count(distinct x->>'checksum') from jsonb_array_elements(items) x)<>jsonb_array_length(items)
  then raise exception 'Invalid or duplicate album entries'; end if;
  -- Existing draft-only triggers stay enabled. Public readers see only the committed album.
  update public.vehicles set publication='draft' where id=target;
  delete from public.vehicle_photos where vehicle_id=target;
  for item in select value from jsonb_array_elements(items) loop
   photo:=gen_random_uuid();
   insert into public.vehicle_drive_photos(photo_id,vehicle_id,folder_id,file_id,checksum,mime_type,size_bytes)
    values(photo,target,cfg.folder_id,item->>'file_id',item->>'checksum',item->>'mime_type',(item->>'size_bytes')::bigint);
   insert into public.vehicle_photos(id,vehicle_id,path,position,source)
    values(photo,target,target::text||'/'||photo::text||'.drive',pos,'drive');
   pos:=pos+1;
  end loop;
  update public.vehicles set publication=car.publication where id=target;
  insert into public.inventory_audit(actor,entity,action,row_id) values(cfg.actor_id,'vehicle_photos','SYNC_DRIVE',target);
 end if;
 update public.vehicle_photo_sync set lease_id=null,lease_until=null,token_hash=null,claimed_at=null,snapshot=null,
  last_checked_at=now(),last_result=outcome,failures=case when outcome='failed' then failures+1 else 0 end,
  last_synced_at=case when outcome='updated' then now() else last_synced_at end
 where vehicle_id=target;
 return true;
end;$$;
revoke all on function public.e2_finish_photo_sync(uuid,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.e2_finish_photo_sync(uuid,uuid,text,jsonb) to service_role;
commit;

