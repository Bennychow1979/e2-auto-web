begin;
-- Repair only on a server-observed failure of an existing published Drive photo.
alter table public.vehicle_photo_sync add column requested_at timestamptz;
alter table public.vehicle_photo_sync add column paused boolean not null default false;
create index vehicle_photo_sync_requested_idx on public.vehicle_photo_sync(requested_at);
update public.vehicle_photo_sync set enabled=false,lease_id=null,token_hash=null,lease_until=null,claimed_at=null,snapshot=null;

-- Retire polling, including any old cron entry an operator has not removed yet.
create or replace function public.e2_dispatch_photo_sync() returns integer
language sql security definer set search_path='' as $$ select 0; $$;

create function public.e2_request_photo_repair(target uuid,failed_photo uuid) returns boolean
language plpgsql security definer set search_path='' as $$
declare folder text; actor uuid; cfg public.vehicle_photo_sync%rowtype; lease uuid; token text;
begin
 -- A single short queue lock makes the concurrency/resource caps exact.
 perform pg_advisory_xact_lock(582220261201::bigint);
 select d.folder_id into folder from public.vehicle_drive_photos d
 join public.vehicle_photos p on p.id=d.photo_id and p.vehicle_id=d.vehicle_id
 join public.vehicles v on v.id=d.vehicle_id
 where d.vehicle_id=target and d.photo_id=failed_photo and p.source='drive'
 and v.publication='published' and v.lifecycle_state='active';
 if not found then return false; end if;
 if exists(select 1 from public.vehicle_photos p left join public.vehicle_drive_photos d on d.photo_id=p.id
  where p.vehicle_id=target and (p.source<>'drive' or d.folder_id is distinct from folder)) then return false; end if;
 select * into cfg from public.vehicle_photo_sync where vehicle_id=target for update;
 if cfg.paused or cfg.requested_at>now()-interval '1 hour' or cfg.lease_until>now() then return false; end if;
 if (select count(*) from public.vehicle_photo_sync where requested_at>now()-interval '1 hour')>=10
 or (select count(*) from public.vehicle_photo_sync where lease_until>now())>=3 then return false; end if;
 select s.actor_id into actor from public.vehicle_import_schedule s join public.staff_memberships m on m.user_id=s.actor_id
 where s.singleton and m.active and m.role in ('super_admin','admin');
 if actor is null then return false; end if;
 lease:=gen_random_uuid(); token:='e2photo_'||replace(gen_random_uuid()::text||gen_random_uuid()::text,'-','');
 insert into public.vehicle_photo_sync(vehicle_id,folder_id,actor_id,enabled,requested_at,next_check_at,lease_id,token_hash,lease_until)
 values(target,folder,actor,true,now(),now()+interval '1 hour',lease,encode(sha256(convert_to(token,'UTF8')),'hex'),now()+interval '5 minutes')
 on conflict(vehicle_id) do update set folder_id=excluded.folder_id,actor_id=excluded.actor_id,enabled=true,requested_at=now(),
 next_check_at=excluded.next_check_at,lease_id=excluded.lease_id,token_hash=excluded.token_hash,lease_until=excluded.lease_until,claimed_at=null,snapshot=null;
 perform net.http_post(url:='https://gkppiuuwsecojcnvkzjl.supabase.co/functions/v1/e2-drive-photo-sync',
 headers:=jsonb_build_object('Content-Type','application/json','Authorization','Bearer '||token),
 body:=jsonb_build_object('vehicle',target,'lease',lease),timeout_milliseconds:=120000);
 return true;
end;$$;
revoke all on function public.e2_request_photo_repair(uuid,uuid) from public,anon,authenticated;
grant execute on function public.e2_request_photo_repair(uuid,uuid) to service_role;

-- Completion disarms the single-use job; paused also revokes an in-flight job.
create function public.e2_photo_repair_disarm() returns trigger
language plpgsql set search_path='' as $$
begin
 if new.paused or (old.lease_id is not null and new.lease_id is null) then new.enabled:=false; end if;
 return new;
end;$$;
revoke all on function public.e2_photo_repair_disarm() from public,anon,authenticated,service_role;
create trigger photo_repair_disarm before update on public.vehicle_photo_sync
for each row execute function public.e2_photo_repair_disarm();
commit;
