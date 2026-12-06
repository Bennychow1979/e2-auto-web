import {PGlite} from '@electric-sql/pglite';import fs from 'node:fs';import assert from 'node:assert/strict';
// Explicit synthetic binding: no runtime credentials or live project target.
const bindTemplate=sql=>sql.replaceAll('__E2_CLEANUP_PROJECT_REF__','abcdefghijklmnopqrst').replaceAll('__E2_CLEANUP_PUBLISHABLE_KEY__','sb_publishable_synthetic_release_test_12345');
const db=new PGlite();let checks=0;const ok=v=>{assert(v);checks++},deny=async f=>{await assert.rejects(f);checks++};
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
 elsif req.uri like '%e2-cleanup-identity-test' then
  status:=case when current_setting('test.error',true)='worker' then 403 else 200 end;
  return row(status,'application/json',null,jsonb_build_object('accepted',status=200)::text)::extensions.http_response;
 elsif req.uri like '%logout?scope=local' then
  delete from auth.sessions;return row(204,'application/json',null,'')::extensions.http_response;
 end if;raise exception 'Unexpected route';end$$;`);
await db.exec(bindTemplate(fs.readFileSync(new URL('probe.sql',import.meta.url),'utf8')));
const uid=crypto.randomUUID();await db.query('insert into auth.users values($1,$2,$3,now(),null)',[uid,'e2-cleanup-service@example.test','e2_cleanup_worker_test']);
await db.query("insert into e2_cleanup_identity.state(user_id,secret_id,phase) values($1,vault.create_secret('synthetic-credential','service-pw','test'),'ready')",[uid]);
const row=async sql=>(await db.query(sql)).rows[0];const tick=()=>db.query('select e2_cleanup_identity.probe_tick()');
const reset=async()=>db.exec(`delete from e2_cleanup_identity.scheduler_runs;delete from test_http_calls;delete from auth.sessions;delete from cron.job;insert into cron.job values(1,'e2-test-auth-probe-bounded');update e2_cleanup_identity.scheduler set enabled=true,expires_at=now()+interval '5 minutes',ticks=0,job_id=1;update e2_cleanup_identity.state set phase='ready',allowed_session=null,enabled_until=null;update e2_cleanup_identity.operation_lease set token=null,expires_at=null;set test.error='';`);
await tick();ok((await row('select count(*) n from test_http_calls')).n===0);await deny(()=>db.query("select e2_cleanup_identity.test_http('/not-allowed','{}')"));
await reset();await tick();ok((await row('select phase from e2_cleanup_identity.scheduler_runs')).phase==='prepared');ok((await row('select count(*) n from test_http_calls')).n===1);
await tick();let r=await row('select * from e2_cleanup_identity.scheduler_runs');ok(r.phase==='complete'&&r.worker_status===200&&r.logout_status===204);ok((await row('select count(*) n from auth.sessions')).n===0);ok(!(await row('select enabled from e2_cleanup_identity.scheduler')).enabled);ok((await row('select count(*) n from cron.job')).n===0);ok((await row("select decrypted_secret='retired' retired from vault.decrypted_secrets where id=(select jwt_secret_id from e2_cleanup_identity.scheduler_runs)")).retired);
await tick();ok((await row('select count(*) n from test_http_calls')).n===3);
await reset();await db.exec("update e2_cleanup_identity.operation_lease set token=gen_random_uuid(),expires_at=now()+interval '1 minute'");await tick();ok((await row('select count(*) n from test_http_calls')).n===0);
await reset();await db.exec("set test.error='network'");await tick();ok((await row('select phase from e2_cleanup_identity.scheduler_runs')).phase==='failed');ok(!(await row('select enabled from e2_cleanup_identity.scheduler')).enabled);
await reset();await tick();await db.exec("set test.error='worker'");await tick();r=await row('select * from e2_cleanup_identity.scheduler_runs');ok(r.phase==='failed'&&r.worker_status===403&&r.logout_status===204);
await reset();await tick();await db.exec("update e2_cleanup_identity.scheduler set expires_at=now()-interval '1 second'");await tick();ok((await row('select error_code from e2_cleanup_identity.scheduler_runs')).error_code==='deadline');ok((await row('select allowed_session is null v from e2_cleanup_identity.state')).v);
for(const role of ['anon','authenticated','service_role']){await db.exec('set role '+role);await deny(tick);await deny(()=>db.query('select * from e2_cleanup_identity.scheduler_runs'));await db.exec('reset role')}
console.log(JSON.stringify({passed:checks,local:true,mockedHttp:true}));await db.close();
