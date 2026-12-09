-- Geran (车卡) library + "decide the vehicle at bank submission".
--
-- * Private library of vehicle registration cards: copied read-only from the
--   dedicated Drive folder (Edge Function e2-geran-library, its own service
--   account) or uploaded by Submission Admin / Edda / Benny. Never public.
-- * Access: Super Admin or active Office Admin (Submission Admin). Salesman
--   only sees "geran attached / verified" on their own case.
-- * AI reading stores vehicle fields only (never owner name, IC or address),
--   with a monthly cost cap; unclear copies are flagged for a clear version.
-- * The case vehicle moves from "before handover" to "at bank submission":
--   Submission Admin records the geran, optional stock car, price and who
--   confirmed it. Submission review / recording require a verified geran
--   whose plate matches the stock car, and the same geran version as reviewed.
-- * Changing the vehicle after a bank submission marks the case
--   "vehicle changed, notify the bank" until an Admin acknowledges it.
-- Rollback: supabase/proposals/geran-library-rollback.sql
begin;

create table public.vehicle_gerans(
 id uuid primary key default gen_random_uuid(),
 plate text check(plate ~ '^[A-Z0-9]{2,12}$'),
 source text not null check(source in ('drive','upload')),
 test_loan boolean not null default false,
 drive_file_id text unique check(drive_file_id ~ '^[A-Za-z0-9_-]{10,200}$'),
 drive_name text check(length(drive_name)<=300), drive_md5 text check(drive_md5 ~ '^[a-f0-9]{32}$'),
 drive_modified_at timestamptz, drive_deleted_at timestamptz,
 upload_name text check(length(upload_name)<=160),
 name_details jsonb not null default '{}' check(jsonb_typeof(name_details)='object'),
 name_issue text check(length(name_issue)<=300),
 file_id uuid not null default gen_random_uuid() unique,
 storage_path text not null unique,
 mime_type text not null check(mime_type in ('application/pdf','image/jpeg','image/png')),
 byte_size bigint not null check(byte_size between 1 and 10485760),
 checksum text check(checksum ~ '^[a-f0-9]{32}$'),
 content_version integer not null default 1,
 state text not null default 'uploading' check(state in ('uploading','ready')),
 read_state text not null default 'pending' check(read_state in ('pending','reading','read','unclear','failed')),
 read_claim uuid, read_claimed_at timestamptz,
 read_details jsonb not null default '{}' check(jsonb_typeof(read_details)='object'),
 read_issue text check(length(read_issue)<=300), read_at timestamptz, read_model text,
 verify_state text not null default 'unverified' check(verify_state in ('unverified','verified','rejected')),
 verified_details jsonb check(verified_details is null or jsonb_typeof(verified_details)='object'),
 verified_by uuid references auth.users(id), verified_at timestamptz, verify_note text check(length(verify_note)<=500),
 uploaded_by uuid references auth.users(id),
 revision bigint not null default 1, created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
 check(storage_path=id::text||'/'||file_id::text),
 check(source<>'drive' or drive_file_id is not null),
 check(source<>'upload' or (uploaded_by is not null and upload_name is not null)),
 check(source='drive' or plate is not null),
 check(verify_state<>'verified' or (state='ready' and plate is not null and verified_by is not null and verified_at is not null and verified_details is not null))
);
create index vehicle_gerans_plate on public.vehicle_gerans(plate);
create index vehicle_gerans_read on public.vehicle_gerans(read_state) where read_state in ('pending','reading');
create index vehicle_gerans_uploaded_by on public.vehicle_gerans(uploaded_by);
create index vehicle_gerans_verified_by on public.vehicle_gerans(verified_by);
alter table public.vehicle_gerans enable row level security;
revoke all on public.vehicle_gerans from public,anon,authenticated;

create table public.vehicle_geran_events(
 id bigint generated always as identity primary key,
 geran_id uuid not null references public.vehicle_gerans(id),
 actor uuid references auth.users(id), event text not null check(length(event) between 1 and 60),
 note text not null default '' check(length(note)<=500), detail jsonb not null default '{}', created_at timestamptz not null default now()
);
create index vehicle_geran_events_geran on public.vehicle_geran_events(geran_id,id);
create index vehicle_geran_events_actor on public.vehicle_geran_events(actor);
alter table public.vehicle_geran_events enable row level security;
revoke all on public.vehicle_geran_events from public,anon,authenticated;

-- One row per paid AI read attempt; the monthly cap is checked before any call.
create table public.vehicle_geran_reads(
 id bigint generated always as identity primary key,
 geran_id uuid not null references public.vehicle_gerans(id), content_version integer not null, claim uuid not null unique,
 reserved_sen integer not null check(reserved_sen between 1 and 20), budget_month text not null check(budget_month ~ '^[0-9]{4}-[0-9]{2}$'),
 outcome text check(outcome in ('read','unclear','failed')), model text, input_tokens integer, output_tokens integer,
 created_at timestamptz not null default now(), finished_at timestamptz
);
create index vehicle_geran_reads_geran on public.vehicle_geran_reads(geran_id);
create index vehicle_geran_reads_day on public.vehicle_geran_reads(created_at);
alter table public.vehicle_geran_reads enable row level security;
revoke all on public.vehicle_geran_reads from public,anon,authenticated;
create table public.vehicle_geran_budget(month text primary key check(month ~ '^[0-9]{4}-[0-9]{2}$'),reserved_sen integer not null default 0 check(reserved_sen>=0));
alter table public.vehicle_geran_budget enable row level security;
create table public.vehicle_geran_sync(singleton boolean primary key default true check(singleton),last_run_at timestamptz,last_complete_at timestamptz,last_note text not null default '');
alter table public.vehicle_geran_sync enable row level security;
revoke all on public.vehicle_geran_sync from public,anon,authenticated;
revoke all on public.vehicle_geran_budget from public,anon,authenticated;

alter table public.finance_cases
 add column geran_id uuid references public.vehicle_gerans(id),
 add column case_vehicle_id uuid references public.vehicles(id),
 add column vehicle_price numeric(12,2) check(vehicle_price>0 and vehicle_price<=10000000),
 add column vehicle_confirmed_with text check(vehicle_confirmed_with in ('salesman','edda')),
 add column vehicle_note text not null default '' check(length(vehicle_note)<=500),
 add column vehicle_set_by uuid references auth.users(id),
 add column vehicle_set_at timestamptz,
 add column vehicle_notice_pending boolean not null default false;
create index finance_cases_geran on public.finance_cases(geran_id);
create index finance_cases_case_vehicle on public.finance_cases(case_vehicle_id);
create index finance_cases_vehicle_set_by on public.finance_cases(vehicle_set_by);
alter table public.finance_applications
 add column reviewed_geran_id uuid references public.vehicle_gerans(id),
 add column reviewed_geran_version integer;
create index finance_applications_reviewed_geran on public.finance_applications(reviewed_geran_id);

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
 values('vehicle-gerans','vehicle-gerans',false,10485760,array['application/pdf','image/jpeg','image/png']);

-- ---------------------------------------------------------------- helpers
create function public.e2_geran_staff() returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.staff_memberships where user_id=auth.uid() and active and role in ('super_admin','office_admin'));
$$;
create function public.e2_plate_key(value text) returns text language sql immutable set search_path='' as $$
 select nullif(upper(regexp_replace(coalesce(value,''),'[^A-Za-z0-9]','','g')),'');
$$;

-- Only vehicle fields are ever stored. Unknown keys are rejected, so owner
-- name, IC or address can never be written through these functions.
create function public.e2_geran_clean(details jsonb,allowed text[]) returns jsonb language plpgsql immutable set search_path='' as $$
declare k text;v jsonb;result jsonb:='{}';s text;begin
 if details is null then return '{}';end if;
 if jsonb_typeof(details)<>'object' then raise exception 'Vehicle details must be an object.';end if;
 for k,v in select * from jsonb_each(details) loop
  if not (k=any(allowed)) then raise exception 'Unsupported vehicle field: %',left(k,40);end if;
  if v is null or jsonb_typeof(v)='null' then continue;end if;
  s:=btrim(case when jsonb_typeof(v)='string' then v#>>'{}' else v::text end);
  if s='' then continue;end if;
  if length(s)>120 or s ~ '[\r\n<>]' then raise exception 'Vehicle field % is too long or has invalid characters.',k;end if;
  result:=result||jsonb_build_object(k,s);
 end loop;
 return result;
end;$$;
create function public.e2_geran_fields() returns text[] language sql immutable set search_path='' as $$
 select array['plate','chassis_no','engine_no','brand','model','variant','engine_cc','manufacture_year','registration_date','body_type','colour','fuel','seats'];
$$;
create function public.e2_geran_name_fields() returns text[] language sql immutable set search_path='' as $$
 select array['brand','model','variant','engine_cc','transmission','year','origin'];
$$;

-- Best known vehicle facts: verified > AI read (values only) > file name.
create function public.e2_geran_summary(g public.vehicle_gerans) returns jsonb language sql stable set search_path='' as $$
 select coalesce(g.verified_details,
  (select coalesce(jsonb_object_agg(k,v->>'value'),'{}') from jsonb_each(g.read_details) r(k,v) where jsonb_typeof(v)='object' and v->>'value' is not null)
  ||jsonb_strip_nulls(jsonb_build_object('brand',g.name_details->>'brand','model',g.name_details->>'model','variant',g.name_details->>'variant',
     'engine_cc',g.name_details->>'engine_cc','manufacture_year',g.name_details->>'year'))
  ||jsonb_build_object('plate',g.plate));
$$;

-- Stock status by plate: in_stock / reserved / sold / not_in_stock.
create function public.e2_geran_stock(plate text) returns jsonb language sql stable security definer set search_path='' as $$
 select coalesce((select jsonb_build_object('vehicle_id',v.id,'plate',v.plate,'status',case v.stock_status when 'Available' then 'in_stock' when 'Reserved' then 'reserved' else 'sold' end,
   'label',concat_ws(' ',v.brand,v.model,v.variant,v.year))
  from public.vehicles v where public.e2_plate_key(v.plate)=public.e2_plate_key(e2_geran_stock.plate) and v.lifecycle_state='active'
  order by v.publication='published' desc,v.updated_at desc limit 1),jsonb_build_object('status','not_in_stock'));
$$;

create function public.e2_geran_issues(g public.vehicle_gerans) returns text[] language plpgsql stable set search_path='' as $$
declare r text[]:='{}';read_plate text:=public.e2_plate_key(g.read_details#>>'{plate,value}');
 read_year text:=g.read_details#>>'{manufacture_year,value}';name_year text:=g.name_details->>'year';
 read_brand text:=upper(g.read_details#>>'{brand,value}');name_brand text:=upper(g.name_details->>'brand');begin
 if g.plate is null then r:=r||coalesce('File name: '||g.name_issue,'Plate missing from file name');end if;
 if g.state<>'ready' then r:=r||'File still uploading';end if;
 if g.read_state='unclear' then r:=r||coalesce('Unclear copy - request a clear version: '||g.read_issue,'Unclear copy - request a clear version');end if;
 if g.read_state='failed' then r:=r||coalesce('AI reading failed - check manually: '||g.read_issue,'AI reading failed - check manually');end if;
 if g.read_state='read' and read_plate is not null and g.plate is not null and read_plate<>g.plate then r:=r||('Plate differs: file '||g.plate||', geran '||read_plate);end if;
 if g.read_state='read' and read_year ~ '^[0-9]{4}$' and name_year ~ '^[0-9]{4}$' and read_year<>name_year then r:=r||('Year differs: file '||name_year||', geran '||read_year);end if;
 if g.read_state='read' and read_brand<>'' and name_brand<>'' and strpos(read_brand,name_brand)=0 and strpos(name_brand,read_brand)=0 then r:=r||('Brand differs: file '||name_brand||', geran '||read_brand);end if;
 if g.verify_state='rejected' then r:=r||coalesce('Rejected: '||g.verify_note,'Rejected');end if;
 return r;
end;$$;

create function public.e2_geran_row(g public.vehicle_gerans,full_detail boolean) returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('id',g.id,'plate',g.plate,'test_loan',g.test_loan,'source',g.source,'state',g.state,
  'read_state',g.read_state,'verify_state',g.verify_state,'drive_deleted',g.drive_deleted_at is not null,
  'summary',public.e2_geran_summary(g),'stock',public.e2_geran_stock(g.plate),'issues',to_jsonb(public.e2_geran_issues(g)),
  'usable',g.state='ready' and g.verify_state='verified','revision',g.revision,'content_version',g.content_version,
  'filename',coalesce(g.drive_name,g.upload_name),'created_at',g.created_at,'updated_at',g.updated_at)
  ||case when full_detail then jsonb_build_object('file_id',g.file_id,'mime_type',g.mime_type,'byte_size',g.byte_size,
   'name_details',g.name_details,'read_details',g.read_details,'read_issue',g.read_issue,'read_at',g.read_at,
   'verified_details',g.verified_details,'verified_at',g.verified_at,'verify_note',g.verify_note,
   'verified_by_name',(select coalesce(nullif(p.display_name,''),'E2 staff') from public.staff_profiles p where p.user_id=g.verified_by),
   'case_count',(select count(*) from public.finance_cases c where c.geran_id=g.id)) else '{}'::jsonb end;
$$;

-- ---------------------------------------------------------------- storage
-- Upload only. There is NO select policy: geran files are read only through
-- the e2-document-download broker (source 'geran'), never Storage/signed URLs.
create function public.e2_geran_storage(object_path text,operation text) returns boolean language sql stable security definer set search_path='' as $$
 select operation='upload' and public.e2_geran_staff() and exists(select 1 from public.vehicle_gerans g where g.storage_path=object_path
  and g.state='uploading' and g.source='upload' and g.uploaded_by=auth.uid());
$$;
create policy geran_file_upload on storage.objects for insert to authenticated with check(bucket_id='vehicle-gerans' and public.e2_geran_storage(name,'upload'));

-- ---------------------------------------------------------------- staff RPCs
create function public.e2_geran_search(query text,filter text default 'all') returns jsonb language plpgsql stable security definer set search_path='' as $$
declare q text:=upper(btrim(coalesce(query,'')));key text:=public.e2_plate_key(query);words text[];begin
 if not public.e2_geran_staff() then raise exception 'Submission Admin access required.';end if;
 if filter not in ('all','attention','test_loan','unverified') then raise exception 'Unknown filter.';end if;
 if length(q)>80 then raise exception 'Search is too long.';end if;
 words:=array(select w from unnest(regexp_split_to_array(q,'\s+')) w where w<>'');
 return coalesce((select jsonb_agg(public.e2_geran_row(g,false) order by g.plate=key desc nulls last,g.updated_at desc) from (
  select g.* from public.vehicle_gerans g
  where (cardinality(words)=0 or (key is not null and g.plate like key||'%') or not exists(select 1 from unnest(words) w where strpos(upper(public.e2_geran_summary(g)::text||' '||coalesce(g.drive_name,g.upload_name,'')),w)=0))
   and (filter='all' or (filter='test_loan' and g.test_loan) or (filter='unverified' and g.verify_state<>'verified' and g.state='ready')
    or (filter='attention' and cardinality(public.e2_geran_issues(g))>0))
  order by g.updated_at desc limit 60) g),'[]'::jsonb);
end;$$;

create function public.e2_geran_get(target uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare g public.vehicle_gerans;begin
 if not public.e2_geran_staff() then raise exception 'Submission Admin access required.';end if;
 select * into g from public.vehicle_gerans where id=target;
 if not found then raise exception 'Geran not found.';end if;
 return public.e2_geran_row(g,true)||jsonb_build_object('history',coalesce((select jsonb_agg(jsonb_build_object('event',e.event,'note',e.note,'at',e.created_at,
   'actor',coalesce((select nullif(p.display_name,'') from public.staff_profiles p where p.user_id=e.actor),case when e.actor is null then 'System' else 'E2 staff' end)) order by e.id desc)
  from (select * from public.vehicle_geran_events where geran_id=target order by id desc limit 30) e),'[]'::jsonb));
end;$$;

-- Logged before the file is opened (view / download / attach evidence).
create function public.e2_geran_open(target uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare g public.vehicle_gerans;begin
 if not public.e2_geran_staff() then raise exception 'Submission Admin access required.';end if;
 select * into g from public.vehicle_gerans where id=target and state='ready';
 if not found then raise exception 'Geran file is not ready.';end if;
 insert into public.vehicle_geran_events(geran_id,actor,event,detail) values(g.id,auth.uid(),'opened',jsonb_build_object('content_version',g.content_version));
 return jsonb_build_object('path',g.storage_path,'mime_type',g.mime_type,'filename',coalesce(g.drive_name,g.upload_name,g.plate||'.pdf'));
end;$$;

create function public.e2_geran_reserve_upload(plate text,file_name text,file_mime text,file_bytes bigint,test_loan boolean,details jsonb,replaces uuid default null,expected_revision bigint default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare g public.vehicle_gerans;key text:=public.e2_plate_key(plate);clean jsonb;new_file uuid:=gen_random_uuid();begin
 if not public.e2_geran_staff() then raise exception 'Submission Admin access required.';end if;
 if file_mime not in ('application/pdf','image/jpeg','image/png') then raise exception 'Upload a PDF, JPEG or PNG geran.';end if;
 if file_bytes is null or file_bytes not between 1 and 10485760 then raise exception 'Geran file must be 10 MB or smaller.';end if;
 if length(btrim(coalesce(file_name,''))) not between 1 and 160 then raise exception 'File name is required.';end if;
 clean:=public.e2_geran_clean(details,array['brand','model','variant','engine_cc','year']);
 if replaces is not null then
  select * into g from public.vehicle_gerans where id=replaces for update;
  if not found then raise exception 'Geran not found.';end if;
  if g.source<>'upload' then raise exception 'This geran comes from Drive. Put the clear version in Drive, then press Sync now.';end if;
  if expected_revision is distinct from g.revision then raise exception 'Geran changed. Reload before replacing it.';end if;
  update public.vehicle_gerans set file_id=new_file,storage_path=id::text||'/'||new_file::text,mime_type=file_mime,byte_size=file_bytes,upload_name=btrim(file_name),
   checksum=null,state='uploading',uploaded_by=auth.uid(),content_version=content_version+1,revision=revision+1,updated_at=now() where id=g.id returning * into g;
  insert into public.vehicle_geran_events(geran_id,actor,event,note) values(g.id,auth.uid(),'replacement_started',btrim(file_name));
 else
  if key is null or key !~ '^[A-Z0-9]{2,12}$' then raise exception 'Enter the plate number on the geran.';end if;
  if not (clean ? 'model') or not (clean ? 'year') or (clean->>'year') !~ '^(19|20)[0-9]{2}$' then raise exception 'Enter at least the model and manufacture year.';end if;
  insert into public.vehicle_gerans(id,plate,source,test_loan,upload_name,name_details,file_id,storage_path,mime_type,byte_size,uploaded_by)
   select x.id,key,'upload',coalesce(test_loan,false),btrim(file_name),clean,new_file,x.id::text||'/'||new_file::text,file_mime,file_bytes,auth.uid()
   from (select gen_random_uuid() id) x returning * into g;
  insert into public.vehicle_geran_events(geran_id,actor,event,note) values(g.id,auth.uid(),'upload_started',btrim(file_name));
 end if;
 return jsonb_build_object('id',g.id,'path',g.storage_path,'revision',g.revision);
end;$$;

create function public.e2_geran_finish_upload(target uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare g public.vehicle_gerans;meta jsonb;begin
 if not public.e2_geran_staff() then raise exception 'Submission Admin access required.';end if;
 select * into g from public.vehicle_gerans where id=target for update;
 if not found or g.source<>'upload' or g.uploaded_by is distinct from auth.uid() then raise exception 'Upload no longer available.';end if;
 if g.state='ready' then return public.e2_geran_row(g,true);end if;
 select metadata into meta from storage.objects where bucket_id='vehicle-gerans' and name=g.storage_path;
 if meta is null or (meta->>'size')::bigint is distinct from g.byte_size or meta->>'mimetype' is distinct from g.mime_type then raise exception 'Upload is incomplete or file metadata changed. Retry the upload.';end if;
 update public.vehicle_gerans set state='ready',read_state='pending',read_details='{}',read_issue=null,read_at=null,read_claim=null,
  verify_state='unverified',verified_details=null,verified_by=null,verified_at=null,verify_note=null,
  revision=revision+1,updated_at=now()
  where id=target returning * into g;
 insert into public.vehicle_geran_events(geran_id,actor,event,detail) values(g.id,auth.uid(),'uploaded',jsonb_build_object('content_version',g.content_version,'bytes',g.byte_size));
 return public.e2_geran_row(g,true);
end;$$;

-- Human check of the geran contents. Unclear / unread copies need a note.
create function public.e2_geran_verify(target uuid,expected_revision bigint,details jsonb,test_loan boolean,note text) returns jsonb language plpgsql security definer set search_path='' as $$
declare g public.vehicle_gerans;clean jsonb;key text;n text:=btrim(coalesce(note,''));begin
 if not public.e2_geran_staff() then raise exception 'Submission Admin access required.';end if;
 select * into g from public.vehicle_gerans where id=target for update;
 if not found then raise exception 'Geran not found.';end if;
 if expected_revision is distinct from g.revision then raise exception 'Geran changed. Reload before verifying.';end if;
 if g.state<>'ready' then raise exception 'Geran file is still uploading.';end if;
 if g.read_state='reading' then raise exception 'AI is reading this geran. Try again in a minute.';end if;
 if g.read_state<>'read' and length(n)<10 then raise exception 'Explain in the note how you checked this geran (it was not read clearly by AI).';end if;
 if length(n)>500 then raise exception 'Note is too long.';end if;
 clean:=public.e2_geran_clean(details,public.e2_geran_fields());
 key:=public.e2_plate_key(clean->>'plate');
 if key is null or key !~ '^[A-Z0-9]{2,12}$' then raise exception 'Enter the plate exactly as on the geran.';end if;
 if not (clean ? 'model') or (clean->>'manufacture_year') !~ '^(19|20)[0-9]{2}$' or not (clean ? 'chassis_no') then raise exception 'Plate, model, manufacture year and chassis number are required.';end if;
 clean:=clean||jsonb_build_object('plate',key);
 update public.vehicle_gerans set plate=key,test_loan=coalesce(e2_geran_verify.test_loan,vehicle_gerans.test_loan),verified_details=clean,verify_state='verified',verified_by=auth.uid(),verified_at=now(),
  verify_note=nullif(n,''),revision=revision+1,updated_at=now() where id=target returning * into g;
 insert into public.vehicle_geran_events(geran_id,actor,event,note,detail) values(g.id,auth.uid(),'verified',n,jsonb_build_object('content_version',g.content_version,'plate',key));
 return public.e2_geran_row(g,true);
end;$$;

create function public.e2_geran_reject(target uuid,expected_revision bigint,reason text) returns jsonb language plpgsql security definer set search_path='' as $$
declare g public.vehicle_gerans;r text:=btrim(coalesce(reason,''));begin
 if not public.e2_geran_staff() then raise exception 'Submission Admin access required.';end if;
 if length(r) not between 5 and 500 then raise exception 'Give the reason (wrong file, wrong car, unclear...).';end if;
 select * into g from public.vehicle_gerans where id=target for update;
 if not found then raise exception 'Geran not found.';end if;
 if expected_revision is distinct from g.revision then raise exception 'Geran changed. Reload first.';end if;
 update public.vehicle_gerans set verify_state='rejected',verified_details=null,verified_by=null,verified_at=null,verify_note=r,revision=revision+1,updated_at=now()
  where id=target returning * into g;
 insert into public.vehicle_geran_events(geran_id,actor,event,note) values(g.id,auth.uid(),'rejected',r);
 return public.e2_geran_row(g,true);
end;$$;

-- Approved bank applications that used a Test loan geran: lets the boss find
-- the same model. Uses the geran reviewed with that application.
create function public.e2_geran_test_loan_approved() returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
 if not public.e2_geran_staff() then raise exception 'Submission Admin access required.';end if;
 return coalesce((select jsonb_agg(x order by x->>'approved_at' desc) from (
  select jsonb_build_object('geran',public.e2_geran_row(g,false),'institution',a.institution_name,'offer_amount',a.offer_amount,
   'offer_tenure_months',a.offer_tenure_months,'approved_at',a.updated_at,'case_id',c.id,
   'case_vehicle',case when c.case_vehicle_id is null then null else public.e2_geran_stock((select v.plate from public.vehicles v where v.id=c.case_vehicle_id)) end) x
  from public.finance_applications a join public.finance_cases c on c.id=a.case_id join public.vehicle_gerans g on g.id=a.reviewed_geran_id
  where a.status='approved' and g.test_loan order by a.updated_at desc limit 200) s),'[]'::jsonb);
end;$$;

-- ---------------------------------------------------------------- case vehicle
create function public.e2_finance_case_vehicle(target uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare c public.finance_cases;g public.vehicle_gerans;source_plate text;stock_plate text;is_staff boolean:=public.e2_geran_staff();begin
 if not public.e2_finance_case_access(target) then raise exception 'Assigned case access required.';end if;
 select * into c from public.finance_cases where id=target;
 if c.geran_id is not null then select * into g from public.vehicle_gerans where id=c.geran_id;end if;
 if c.loan_id is not null then select v.plate into source_plate from public.loan_applications l join public.vehicles v on v.id=l.vehicle_id where l.id=c.loan_id;
 else select v.plate into source_plate from public.intake_submissions s join public.vehicles v on v.id=s.vehicle_id where s.id=c.intake_id;end if;
 select v.plate into stock_plate from public.vehicles v where v.id=c.case_vehicle_id;
 return jsonb_build_object('geran_attached',c.geran_id is not null,'geran_verified',coalesce(g.state='ready' and g.verify_state='verified',false),
  'plate',coalesce(g.plate,public.e2_plate_key(stock_plate)),'test_loan',coalesce(g.test_loan,false),
  'stock',case when coalesce(g.plate,stock_plate) is null then null else public.e2_geran_stock(coalesce(g.plate,stock_plate)) end,
  'case_vehicle_id',c.case_vehicle_id,'price',c.vehicle_price,'confirmed_with',c.vehicle_confirmed_with,'set_at',c.vehicle_set_at,
  'notice_pending',c.vehicle_notice_pending,'source_plate',source_plate,
  'unmatched',source_plate is not null and coalesce(g.plate,public.e2_plate_key(stock_plate)) is not null and public.e2_plate_key(source_plate)<>coalesce(g.plate,public.e2_plate_key(stock_plate)),
  'can_edit',is_staff and (public.e2_is_super_admin() or (c.office_admin=auth.uid() and c.handed_at is not null)))
  ||case when is_staff then jsonb_build_object('note',c.vehicle_note,'geran',case when g.id is null then null else public.e2_geran_row(g,true) end) else '{}'::jsonb end;
end;$$;

create function public.e2_finance_set_case_vehicle(target uuid,expected_revision bigint,geran uuid,stock_vehicle uuid,price numeric,confirmed_with text,note text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare c public.finance_cases;g public.vehicle_gerans;v_plate text;n text:=btrim(coalesce(note,''));submitted boolean;begin
 if not public.e2_geran_staff() then raise exception 'Submission Admin access required to choose the vehicle.';end if;
 c:=public.e2_finance_lock_case(target,expected_revision,'office');
 if geran is null and stock_vehicle is null then raise exception 'Choose a geran from the library or a stock car.';end if;
 if confirmed_with is null or confirmed_with not in ('salesman','edda') then raise exception 'Record who confirmed this vehicle: Salesman or Edda.';end if;
 if price is not null and (price<=0 or price>10000000) then raise exception 'Enter a valid vehicle price.';end if;
 if length(n)>500 then raise exception 'Note is too long.';end if;
 if geran is not null then
  select * into g from public.vehicle_gerans where id=geran for share;
  if not found or g.state<>'ready' then raise exception 'Geran file is not ready.';end if;
  if g.verify_state='rejected' then raise exception 'This geran was rejected. Choose or upload the correct one.';end if;
  if g.plate is null then raise exception 'Fix the plate of this geran in the library first.';end if;
 end if;
 if stock_vehicle is not null then
  select plate into v_plate from public.vehicles where id=stock_vehicle and lifecycle_state='active';
  if v_plate is null then raise exception 'Stock car not found.';end if;
  if g.id is not null and public.e2_plate_key(v_plate)<>g.plate then raise exception 'Plate does not match: stock car % but geran %.',v_plate,g.plate;end if;
 end if;
 if c.geran_id is not distinct from geran and c.case_vehicle_id is not distinct from stock_vehicle and c.vehicle_price is not distinct from price
  and c.vehicle_confirmed_with is not distinct from confirmed_with and c.vehicle_note=n then return public.e2_finance_case_vehicle(target);end if;
 submitted:=exists(select 1 from public.finance_applications where case_id=target and submitted_at is not null and status not in ('rejected','withdrawn'));
 update public.finance_cases set geran_id=geran,case_vehicle_id=stock_vehicle,vehicle_price=price,vehicle_confirmed_with=confirmed_with,vehicle_note=n,
  vehicle_set_by=auth.uid(),vehicle_set_at=now(),
  vehicle_notice_pending=vehicle_notice_pending or (submitted and (c.geran_id is distinct from geran or c.case_vehicle_id is distinct from stock_vehicle)),
  revision=revision+1,updated_at=now() where id=target;
 -- A prepared (not yet submitted) bank application must be reviewed again.
 update public.finance_applications set status='draft',reviewed_at=null,reviewed_by=null,reviewed_content_revision=null,review_note=null,
  reviewed_geran_id=null,reviewed_geran_version=null,revision=revision+1,updated_at=now() where case_id=target and status='ready' and submitted_at is null;
 insert into public.finance_events(case_id,actor,event,note,evidence) values(target,auth.uid(),
  case when submitted and (c.geran_id is distinct from geran or c.case_vehicle_id is distinct from stock_vehicle) then 'vehicle_changed_after_submission' else 'case_vehicle_set' end,n,
  jsonb_build_object('geran_id',geran,'plate',coalesce(g.plate,public.e2_plate_key(v_plate)),'test_loan',g.test_loan,'stock_vehicle',stock_vehicle,'price',price,'confirmed_with',confirmed_with,
   'previous_geran_id',c.geran_id,'previous_stock_vehicle',c.case_vehicle_id));
 if geran is not null then insert into public.vehicle_geran_events(geran_id,actor,event,detail) values(geran,auth.uid(),'attached_to_case',jsonb_build_object('case_id',target));end if;
 return public.e2_finance_case_vehicle(target);
end;$$;

create function public.e2_finance_ack_vehicle_notice(target uuid,expected_revision bigint,note text) returns jsonb language plpgsql security definer set search_path='' as $$
declare c public.finance_cases;n text:=btrim(coalesce(note,''));begin
 if not public.e2_geran_staff() then raise exception 'Submission Admin access required.';end if;
 c:=public.e2_finance_lock_case(target,expected_revision,'office');
 if not c.vehicle_notice_pending then raise exception 'No vehicle change is waiting for bank notice.';end if;
 if length(n) not between 10 and 500 then raise exception 'Record how and when the bank was told about the vehicle change.';end if;
 update public.finance_cases set vehicle_notice_pending=false,revision=revision+1,updated_at=now() where id=target;
 insert into public.finance_events(case_id,actor,event,note) values(target,auth.uid(),'vehicle_change_notified',n);
 return public.e2_finance_case_vehicle(target);
end;$$;

-- Final gate used by submission review ('review') and recording ('record').
create function public.e2_finance_require_geran(target uuid,application uuid,mode text) returns void language plpgsql security definer set search_path='' as $$
declare c public.finance_cases;g public.vehicle_gerans;a public.finance_applications;v_plate text;begin
 select * into c from public.finance_cases where id=target;
 select * into a from public.finance_applications where id=application and case_id=target;
 if c.id is null or a.id is null then raise exception 'Case not found.';end if;
 if c.geran_id is null then raise exception 'Choose the vehicle and attach its geran (车卡) before bank submission.';end if;
 select * into g from public.vehicle_gerans where id=c.geran_id;
 if g.state<>'ready' or g.verify_state<>'verified' then raise exception 'Check and verify the geran (车卡) in the library before bank submission.';end if;
 if c.vehicle_confirmed_with is null then raise exception 'Record who confirmed the vehicle (Salesman or Edda).';end if;
 if c.case_vehicle_id is not null then
  select plate into v_plate from public.vehicles where id=c.case_vehicle_id;
  if public.e2_plate_key(v_plate) is distinct from g.plate then raise exception 'Plate does not match between the stock car and the geran.';end if;
 end if;
 if mode='review' then
  update public.finance_applications set reviewed_geran_id=g.id,reviewed_geran_version=g.content_version where id=a.id;
 elsif mode='record' then
  if a.reviewed_geran_id is distinct from g.id or a.reviewed_geran_version is distinct from g.content_version then raise exception 'Vehicle or geran changed after the submission review. Review the application again.';end if;
  insert into public.finance_events(case_id,application_id,actor,event,evidence) values(c.id,a.id,auth.uid(),'submission_vehicle',
   jsonb_build_object('geran_id',g.id,'content_version',g.content_version,'plate',g.plate,'test_loan',g.test_loan,'stock_vehicle',c.case_vehicle_id,'price',c.vehicle_price,'confirmed_with',c.vehicle_confirmed_with));
 else raise exception 'Unknown mode.';end if;
end;$$;

-- ---------------------------------------------------------------- service (Edge Function only)
create function public.e2_geran_drive_upsert(p_file_id text,p_name text,p_md5 text,p_modified timestamptz,p_size bigint,p_mime text,p_plate text,p_test_loan boolean,p_details jsonb,p_issue text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare g public.vehicle_gerans;clean jsonb:=public.e2_geran_clean(p_details,public.e2_geran_name_fields());key text:=public.e2_plate_key(p_plate);new_file uuid:=gen_random_uuid();begin
 if key is not null and key !~ '^[A-Z0-9]{2,12}$' then key:=null;p_issue:=coalesce(p_issue,'Plate not recognised');end if;
 select * into g from public.vehicle_gerans where drive_file_id=p_file_id for update;
 if not found and p_md5 is not null then
  -- A geran first uploaded in the system and later put in Drive is the same file.
  select * into g from public.vehicle_gerans where source='upload' and drive_file_id is null and checksum=p_md5 order by created_at limit 1 for update;
  if found then
   update public.vehicle_gerans set drive_file_id=p_file_id,drive_name=p_name,drive_md5=p_md5,drive_modified_at=p_modified,drive_deleted_at=null,
    test_loan=test_loan or coalesce(p_test_loan,false),revision=revision+1,updated_at=now() where id=g.id;
   insert into public.vehicle_geran_events(geran_id,event,note) values(g.id,'linked_to_drive',left(p_name,300));
   return jsonb_build_object('id',g.id,'action','none');
  end if;
 end if;
 if g.id is null then
  insert into public.vehicle_gerans(id,plate,source,test_loan,drive_file_id,drive_name,drive_md5,drive_modified_at,name_details,name_issue,file_id,storage_path,mime_type,byte_size)
   select x.id,key,'drive',coalesce(p_test_loan,false),p_file_id,p_name,p_md5,p_modified,clean,p_issue,new_file,x.id::text||'/'||new_file::text,p_mime,p_size
   from (select gen_random_uuid() id) x on conflict (drive_file_id) do nothing returning * into g;
  if g.id is null then return jsonb_build_object('action','none');end if;
  insert into public.vehicle_geran_events(geran_id,event,note) values(g.id,'synced_from_drive',left(p_name,300));
  return jsonb_build_object('id',g.id,'action','store','path',g.storage_path,'mime_type',g.mime_type);
 end if;
 if g.drive_md5 is distinct from p_md5 then
  update public.vehicle_gerans set drive_name=p_name,drive_md5=p_md5,drive_modified_at=p_modified,drive_deleted_at=null,name_details=clean,name_issue=p_issue,
   plate=case when verify_state='verified' then plate else coalesce(key,plate) end,test_loan=coalesce(p_test_loan,false),
   file_id=new_file,storage_path=id::text||'/'||new_file::text,mime_type=p_mime,byte_size=p_size,checksum=null,state='uploading',
   read_state='pending',read_details='{}',read_issue=null,read_at=null,read_claim=null,
   verify_state='unverified',verified_details=null,verified_by=null,verified_at=null,verify_note=null,
   content_version=content_version+1,revision=revision+1,updated_at=now() where id=g.id returning * into g;
  insert into public.vehicle_geran_events(geran_id,event,note,detail) values(g.id,'drive_file_changed',left(p_name,300),jsonb_build_object('content_version',g.content_version,
   'cases',(select coalesce(jsonb_agg(c.id),'[]') from public.finance_cases c where c.geran_id=g.id)));
  return jsonb_build_object('id',g.id,'action','store','path',g.storage_path,'mime_type',g.mime_type);
 end if;
 if g.drive_name is distinct from p_name or g.drive_deleted_at is not null or g.state<>'ready' then
  update public.vehicle_gerans set drive_name=p_name,drive_modified_at=p_modified,drive_deleted_at=null,name_details=clean,name_issue=p_issue,
   plate=case when verify_state='verified' or source='upload' then plate else coalesce(key,plate) end,test_loan=coalesce(p_test_loan,false) or (source='upload' and test_loan),
   revision=revision+1,updated_at=now() where id=g.id returning * into g;
  if g.state<>'ready' then return jsonb_build_object('id',g.id,'action','store','path',g.storage_path,'mime_type',g.mime_type);end if;
  insert into public.vehicle_geran_events(geran_id,event,note) values(g.id,'drive_name_changed',left(p_name,300));
 end if;
 return jsonb_build_object('id',g.id,'action','none');
end;$$;

create function public.e2_geran_drive_stored(p_id uuid,p_path text,p_md5 text) returns boolean language plpgsql security definer set search_path='' as $$
declare g public.vehicle_gerans;meta jsonb;begin
 select * into g from public.vehicle_gerans where id=p_id for update;
 if not found or g.storage_path is distinct from p_path or g.state='ready' then return false;end if;
 select metadata into meta from storage.objects where bucket_id='vehicle-gerans' and name=g.storage_path;
 if meta is null or (meta->>'size')::bigint is distinct from g.byte_size then raise exception 'Stored geran size does not match Drive.';end if;
 update public.vehicle_gerans set state='ready',checksum=p_md5,revision=revision+1,updated_at=now() where id=p_id;
 return true;
end;$$;

-- Drive deletions are kept in the library and only labelled. Called only
-- after a complete folder listing.
create function public.e2_geran_drive_seen(p_ids text[]) returns integer language plpgsql security definer set search_path='' as $$
declare n integer;begin
 if p_ids is null or cardinality(p_ids)=0 then return 0;end if;
 with x as (update public.vehicle_gerans set drive_deleted_at=now(),revision=revision+1,updated_at=now()
  where drive_file_id is not null and drive_deleted_at is null and not (drive_file_id=any(p_ids)) returning id)
 insert into public.vehicle_geran_events(geran_id,event) select id,'deleted_in_drive_kept' from x;
 get diagnostics n=row_count;return n;
end;$$;

-- Each paid read reserves 3 sen; RM20 per month and 300 reads per day cap.
create function public.e2_geran_claim_read(p_limit integer) returns jsonb language plpgsql security definer set search_path='' as $$
declare month_key text:=to_char(now() at time zone 'Asia/Kuala_Lumpur','YYYY-MM');spent integer;today integer;r jsonb:='[]';g public.vehicle_gerans;claim uuid;status text:='ok';begin
 perform pg_advisory_xact_lock(20261209,1);
 update public.vehicle_gerans set read_state='pending',read_claim=null where read_state='reading' and read_claimed_at<now()-interval '15 minutes';
 insert into public.vehicle_geran_budget(month) values(month_key) on conflict do nothing;
 select reserved_sen into spent from public.vehicle_geran_budget where month=month_key for update;
 select count(*) into today from public.vehicle_geran_reads where created_at>=date_trunc('day',now() at time zone 'Asia/Kuala_Lumpur') at time zone 'Asia/Kuala_Lumpur';
 for g in select * from public.vehicle_gerans where state='ready' and read_state='pending' order by updated_at limit least(greatest(coalesce(p_limit,1),1),10) for update skip locked loop
  if spent+3>2000 or today>=300 then status:='budget';exit;end if;
  claim:=gen_random_uuid();spent:=spent+3;today:=today+1;
  update public.vehicle_gerans set read_state='reading',read_claim=claim,read_claimed_at=now() where id=g.id;
  insert into public.vehicle_geran_reads(geran_id,content_version,claim,reserved_sen,budget_month) values(g.id,g.content_version,claim,3,month_key);
  r:=r||jsonb_build_array(jsonb_build_object('id',g.id,'claim',claim,'path',g.storage_path,'mime_type',g.mime_type,'checksum',g.checksum,'plate',g.plate,'name_details',g.name_details));
 end loop;
 update public.vehicle_geran_budget set reserved_sen=spent where month=month_key;
 return jsonb_build_object('status',status,'items',r);
end;$$;

-- p_result: {clear:boolean, issue:text, fields:{key:{value,confidence}}}
create function public.e2_geran_finish_read(p_id uuid,p_claim uuid,p_result jsonb,p_model text,p_input integer,p_output integer,p_md5 text,p_error text) returns text language plpgsql security definer set search_path='' as $$
declare g public.vehicle_gerans;k text;v jsonb;details jsonb:='{}';v_outcome text;conf numeric;issue text;begin
 select * into g from public.vehicle_gerans where id=p_id for update;
 if not found or g.read_claim is distinct from p_claim or g.read_state<>'reading' then return 'stale';end if;
 if p_error is not null then v_outcome:='failed';issue:=left(p_error,300);
 else
  if jsonb_typeof(p_result->'fields')<>'object' then raise exception 'Invalid read result.';end if;
  for k,v in select * from jsonb_each(p_result->'fields') loop
   if not (k=any(public.e2_geran_fields())) then raise exception 'Unsupported vehicle field: %',left(k,40);end if;
   if jsonb_typeof(v)<>'object' or jsonb_typeof(v->'value') not in ('string','null') or jsonb_typeof(v->'confidence')<>'number' then raise exception 'Invalid field %',k;end if;
   conf:=least(greatest((v->>'confidence')::numeric,0),1);
   if nullif(btrim(v->>'value'),'') is null then continue;end if;
   if length(v->>'value')>120 or (v->>'value') ~ '[\r\n<>]' then raise exception 'Invalid value for %',k;end if;
   details:=details||jsonb_build_object(k,jsonb_build_object('value',btrim(v->>'value'),'confidence',round(conf,2)));
  end loop;
  if (p_result->>'clear')::boolean is distinct from true
   or exists(select 1 from unnest(array['plate','model','manufacture_year','chassis_no']) f where coalesce((details#>>array[f,'confidence'])::numeric,0)<0.6) then
   v_outcome:='unclear';issue:=coalesce(nullif(left(btrim(p_result->>'issue'),300),''),'Key details (plate, model, year, chassis) not readable');
  else v_outcome:='read';issue:=null;end if;
 end if;
 update public.vehicle_gerans set read_state=v_outcome,read_details=case when v_outcome='failed' then read_details else details end,read_issue=issue,read_at=now(),read_model=p_model,
  read_claim=null,checksum=coalesce(checksum,case when p_md5 ~ '^[a-f0-9]{32}$' then p_md5 end),revision=revision+1,updated_at=now() where id=p_id returning * into g;
 update public.vehicle_geran_reads set outcome=v_outcome,model=p_model,input_tokens=p_input,output_tokens=p_output,finished_at=now() where claim=p_claim;
 insert into public.vehicle_geran_events(geran_id,event,note,detail) values(g.id,case v_outcome when 'read' then 'ai_read' when 'unclear' then 'ai_unclear_request_clear_copy' else 'ai_read_failed' end,coalesce(issue,''),
  jsonb_build_object('content_version',g.content_version,'issues',to_jsonb(public.e2_geran_issues(g))));
 return v_outcome;
end;$$;

create function public.e2_geran_status() returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
 if not public.e2_geran_staff() then raise exception 'Submission Admin access required.';end if;
 return jsonb_build_object('total',(select count(*) from public.vehicle_gerans),
  'pending_read',(select count(*) from public.vehicle_gerans where state='ready' and read_state in ('pending','reading')),
  'attention',(select count(*) from public.vehicle_gerans g where cardinality(public.e2_geran_issues(g))>0),
  'uploading',(select count(*) from public.vehicle_gerans where state='uploading' and source='drive'),
  'month_sen',(select reserved_sen from public.vehicle_geran_budget where month=to_char(now() at time zone 'Asia/Kuala_Lumpur','YYYY-MM')),
  'last_sync',(select to_jsonb(s)-'singleton' from public.vehicle_geran_sync s));
end;$$;
create function public.e2_geran_sync_mark(p_note text,p_complete boolean) returns void language sql security definer set search_path='' as $$
 insert into public.vehicle_geran_sync(singleton,last_run_at,last_note,last_complete_at) values(true,now(),left(coalesce(p_note,''),500),case when p_complete then now() end)
 on conflict(singleton) do update set last_run_at=now(),last_note=excluded.last_note,last_complete_at=coalesce(excluded.last_complete_at,vehicle_geran_sync.last_complete_at);
$$;

-- Daily sync capability: one-use token, hashed. The dispatcher and schedule
-- are in supabase/proposals/geran-library-schedule.sql (separate approval).
create table public.vehicle_geran_dispatches(id uuid primary key default gen_random_uuid(),token_hash text not null check(token_hash ~ '^[a-f0-9]{64}$'),
 created_at timestamptz not null default now(),expires_at timestamptz not null default now()+interval '10 minutes',claimed_at timestamptz);
alter table public.vehicle_geran_dispatches enable row level security;
revoke all on public.vehicle_geran_dispatches from public,anon,authenticated;
create function public.e2_claim_geran_dispatch(dispatch uuid,token text) returns boolean language sql security definer set search_path='' as $$
 update public.vehicle_geran_dispatches set claimed_at=now() where id=dispatch and claimed_at is null and expires_at>now()
  and token_hash=encode(sha256(convert_to(coalesce(token,''),'UTF8')),'hex') returning true;
$$;
revoke all on function public.e2_claim_geran_dispatch(uuid,text) from public,anon,authenticated;
grant execute on function public.e2_claim_geran_dispatch(uuid,text) to service_role;

-- ---------------------------------------------------------------- existing submission functions
do $$ declare def text;next_def text;begin
 -- 1. The vehicle is no longer required before handover.
 def:=pg_get_functiondef('public.e2_finance_required_missing(uuid)'::regprocedure);
 if (select count(*) from regexp_matches(def,$q$if vehicle is null then result:=array_append\(result,'Choose a vehicle'\);end if;$q$,'g'))<>1 then raise exception 'required_missing changed; no changes made';end if;
 execute replace(def,$q$if vehicle is null then result:=array_append(result,'Choose a vehicle');end if;$q$,$q$-- Vehicle is decided at bank submission (e2_finance_require_geran).$q$);
 -- 2. Submission review requires the verified geran and records its version.
 def:=pg_get_functiondef('public.e2_review_finance_application(uuid,bigint,text)'::regprocedure);
 if (select count(*) from regexp_matches(def,$q$if a\.submitted_at is not null then raise exception 'This application has already been submitted\.';end if;$q$,'g'))<>1 then raise exception 'review_finance_application changed; no changes made';end if;
 execute replace(def,$q$if a.submitted_at is not null then raise exception 'This application has already been submitted.';end if;$q$,
  $q$if a.submitted_at is not null then raise exception 'This application has already been submitted.';end if;
 perform public.e2_finance_require_geran(c.id,a.id,'review');$q$);
 -- 3. Recording the submission requires the same geran version as reviewed.
 def:=pg_get_functiondef('public.e2_record_finance_submission(uuid,bigint,timestamp with time zone,text,text)'::regprocedure);
 next_def:=$q$if a.status<>'ready' or a.submitted_at is not null or a.reviewed_at is null then raise exception 'Review the prepared application before recording actual submission.';end if;$q$;
 if strpos(def,next_def)=0 or strpos(substr(def,strpos(def,next_def)+1),next_def)>0 then raise exception 'record_finance_submission changed; no changes made';end if;
 execute replace(def,next_def,next_def||E'\n perform public.e2_finance_require_geran(c.id,a.id,''record'');');
 -- 4. Workspace returns the case vehicle (limited for Salesman).
 def:=pg_get_functiondef('public.e2_finance_workspace(uuid)'::regprocedure);
 next_def:=$q$'required_missing',to_jsonb(public.e2_finance_required_missing(target))) into result;$q$;
 if strpos(def,next_def)=0 or strpos(substr(def,strpos(def,next_def)+1),next_def)>0 then raise exception 'finance_workspace changed; no changes made';end if;
 execute replace(def,next_def,$q$'required_missing',to_jsonb(public.e2_finance_required_missing(target)),'case_vehicle',public.e2_finance_case_vehicle(target)) into result;$q$);
 -- 5. Download broker serves the current geran file to Submission Admin / Super Admin.
 def:=pg_get_functiondef('e2_document_private.resolve_document_download(text,uuid)'::regprocedure);
 -- Production stores this function with CRLF line endings: match either.
 if (select count(*) from regexp_matches(def,E' end if;\r?\n return result;','g'))<>1 then raise exception 'document resolver changed; no changes made';end if;
 execute regexp_replace(def,E' end if;\r?\n return result;',$q$ elsif source_kind='geran' then
  select jsonb_build_object('id',g.file_id,'parent_id',g.id,'bucket','vehicle-gerans','path',g.storage_path,'mime_type',g.mime_type,'byte_size',g.byte_size) into result
  from public.vehicle_gerans g where g.file_id=$2 and g.state='ready' and public.e2_geran_staff();
 end if;
 return result;$q$);
end $$;

revoke all on function public.e2_geran_staff(),public.e2_plate_key(text),public.e2_geran_clean(jsonb,text[]),public.e2_geran_fields(),public.e2_geran_name_fields(),
 public.e2_geran_summary(public.vehicle_gerans),public.e2_geran_stock(text),public.e2_geran_issues(public.vehicle_gerans),public.e2_geran_row(public.vehicle_gerans,boolean),
 public.e2_geran_storage(text,text),public.e2_geran_search(text,text),public.e2_geran_get(uuid),public.e2_geran_open(uuid),
 public.e2_geran_reserve_upload(text,text,text,bigint,boolean,jsonb,uuid,bigint),public.e2_geran_finish_upload(uuid),public.e2_geran_verify(uuid,bigint,jsonb,boolean,text),
 public.e2_geran_reject(uuid,bigint,text),public.e2_geran_test_loan_approved(),public.e2_finance_case_vehicle(uuid),
 public.e2_finance_set_case_vehicle(uuid,bigint,uuid,uuid,numeric,text,text),public.e2_finance_ack_vehicle_notice(uuid,bigint,text),
 public.e2_finance_require_geran(uuid,uuid,text),public.e2_geran_drive_upsert(text,text,text,timestamptz,bigint,text,text,boolean,jsonb,text),
 public.e2_geran_drive_stored(uuid,text,text),public.e2_geran_drive_seen(text[]),public.e2_geran_claim_read(integer),
 public.e2_geran_finish_read(uuid,uuid,jsonb,text,integer,integer,text,text),public.e2_geran_status(),public.e2_geran_sync_mark(text,boolean) from public,anon,authenticated,service_role;
grant execute on function public.e2_geran_staff(),public.e2_geran_storage(text,text),public.e2_geran_search(text,text),public.e2_geran_get(uuid),public.e2_geran_open(uuid),
 public.e2_geran_reserve_upload(text,text,text,bigint,boolean,jsonb,uuid,bigint),public.e2_geran_finish_upload(uuid),public.e2_geran_verify(uuid,bigint,jsonb,boolean,text),
 public.e2_geran_reject(uuid,bigint,text),public.e2_geran_test_loan_approved(),public.e2_finance_case_vehicle(uuid),
 public.e2_finance_set_case_vehicle(uuid,bigint,uuid,uuid,numeric,text,text),public.e2_finance_ack_vehicle_notice(uuid,bigint,text),public.e2_geran_status() to authenticated;
grant execute on function public.e2_geran_drive_upsert(text,text,text,timestamptz,bigint,text,text,boolean,jsonb,text),public.e2_geran_drive_stored(uuid,text,text),
 public.e2_geran_drive_seen(text[]),public.e2_geran_claim_read(integer),public.e2_geran_finish_read(uuid,uuid,jsonb,text,integer,integer,text,text),
 public.e2_geran_sync_mark(text,boolean) to service_role;
commit;
