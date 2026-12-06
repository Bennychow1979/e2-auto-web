// In-memory PostgreSQL fixture. All HTTP/Auth/Vault effects below are synthetic.
import {PGlite} from '@electric-sql/pglite';import fs from 'node:fs';
// Explicit synthetic binding: no runtime credentials or live project target.
const bindTemplate=sql=>sql.replaceAll('__E2_CLEANUP_PROJECT_REF__','abcdefghijklmnopqrst').replaceAll('__E2_CLEANUP_PUBLISHABLE_KEY__','sb_publishable_synthetic_release_test_12345');
export async function createSchedulerFixture(){
const db=new PGlite();
await db.exec(`create role anon;create role authenticated;create role service_role;create role supabase_auth_admin;create schema auth;create schema vault;
create table auth.users(id uuid primary key,email text,role text,email_confirmed_at timestamptz,banned_until timestamptz);create table auth.sessions(id uuid,user_id uuid,not_after timestamptz);create table staff_memberships(user_id uuid,role text,active boolean);
create function auth.role() returns text language sql as $$select current_setting('request.jwt.claim.role',true)$$;
create table vault.decrypted_secrets(id uuid primary key default gen_random_uuid(),decrypted_secret text,name text unique);
create function vault.create_secret(p text,n text,d text) returns uuid language plpgsql as $$declare v uuid;begin insert into vault.decrypted_secrets(decrypted_secret,name)values(p,n)returning id into v;return v;end$$;set request.jwt.claim.role='service_role';`);
for(const f of ['state.sql','lease.sql'])await db.exec(fs.readFileSync(new URL('../identity/'+f,import.meta.url),'utf8'));
await db.exec(`create schema extensions;create schema cron;
create type extensions.http_header as (field text,value text);create type extensions.http_request as (method text,uri text,headers extensions.http_header[],content_type text,content text);create type extensions.http_response as(status integer,content_type text,headers extensions.http_header[],content text);
create function extensions.http_reset_curlopt() returns boolean language sql as $$select true$$;create function extensions.http_set_curlopt(text,text)returns boolean language sql as $$select true$$;
create table cron.job(jobid bigint,jobname text);create function cron.unschedule(bigint) returns boolean language plpgsql as $$begin delete from cron.job where jobid=$1;return true;end$$;
create function vault.update_secret(uuid,text)returns void language sql as $$update vault.decrypted_secrets set decrypted_secret=$2 where id=$1$$;
create table public.test_http_calls(route text);
create function extensions.http(req extensions.http_request)returns extensions.http_response language plpgsql as $$
declare token text;uid uuid;sid uuid;claims jsonb;status integer;
begin
 insert into public.test_http_calls values(req.uri);
 if req.uri not like 'https://abcdefghijklmnopqrst.supabase.co/%' then raise exception 'Wrong target';end if;
 if current_setting('test.error',true)='network' then raise exception 'Network failure';end if;
 if req.uri like '%grant_type=password' then
  select user_id into uid from e2_cleanup_identity.state;sid:=gen_random_uuid();insert into auth.sessions values(sid,uid,null);
  claims:=jsonb_build_object('sub',uid,'role','e2_cleanup_worker_test','iss','https://abcdefghijklmnopqrst.supabase.co/auth/v1','session_id',sid,'iat',extract(epoch from now())::bigint,'exp',extract(epoch from now())::bigint+300);
  token:='e30.'||translate(replace(encode(convert_to(claims::text,'UTF8'),'base64'),E'\n',''),'+/=','-_')||'.sig';
  return row(200,'application/json',null,jsonb_build_object('access_token',token,'user',jsonb_build_object('id',uid,'role','e2_cleanup_worker_test'))::text)::extensions.http_response;
 elsif req.uri like '%e2-assisted-intake-cleanup' then
  if not exists(select 1 from unnest(req.headers) h where h.field='Authorization' and h.value like 'Bearer e30.%') or not exists(select 1 from unnest(req.headers) h where h.field='X-E2-Cleanup-Dispatch' and h.value like 'e2clean_%') then raise exception 'Separate proofs required';end if;
  if current_setting('test.error',true)='empty' then return row(200,'application/json',null,'{"processed":false}')::extensions.http_response;end if;
  if current_setting('test.error',true)='partial' then return row(200,'application/json',null,'{"processed":true,"complete":false,"outcome":"remaining","removed":1}')::extensions.http_response;end if;
  if current_setting('test.error',true)='malformed' then return row(200,'application/json',null,'invalid JSON')::extensions.http_response;end if;
  if current_setting('test.error',true)='over-limit' then return row(200,'application/json',null,'{"processed":true,"complete":true,"outcome":"complete","removed":6}')::extensions.http_response;end if;
  status:=case when current_setting('test.error',true)='worker' then 403 else 200 end;
  return row(status,'application/json',null,jsonb_build_object('processed',true,'complete',status=200,'outcome','complete','removed',3)::text)::extensions.http_response;
 elsif req.uri like '%logout?scope=local' then
  if current_setting('test.error',true)='logout' then return row(503,'application/json',null,'{}')::extensions.http_response;end if;
  delete from auth.sessions;return row(204,'application/json',null,'')::extensions.http_response;
 end if;raise exception 'Unexpected route';end$$;`);
await db.exec(bindTemplate(fs.readFileSync(new URL('probe.sql',import.meta.url),'utf8')));
await db.exec(`create table public.assisted_cleanup_config(singleton boolean default true,enabled boolean,endpoint text);insert into public.assisted_cleanup_config(enabled)values(true);create table public.assisted_cleanup_dispatches(id uuid,token_hash bytea,expires_at timestamptz);create table e2_cleanup_identity.cleanup_control(singleton boolean default true,enabled boolean default true,expires_at timestamptz default now()+interval '10 minutes');insert into e2_cleanup_identity.cleanup_control(enabled)values(true);`);
await db.exec(bindTemplate(fs.readFileSync(new URL('cleanup.sql',import.meta.url),'utf8')));

return db;
}
