import test from 'node:test';import assert from 'node:assert/strict';import fs from'node:fs';import{createHash}from'node:crypto';import{PGlite}from'@electric-sql/pglite';
import{buildCleanupRelease}from'./build.mjs';
const config={projectRef:'abcdefghijklmnopqrst',publishableKey:'sb_publishable_SYNTHETIC_PUBLIC_KEY_ONLY',operatorId:'11111111-1111-4111-8111-111111111111'};
test('renderer rejects missing, ambiguous and privileged configuration',()=>{
 for(const c of [null,{}, {...config,projectRef:'https://example.test'}, {...config,publishableKey:'sb_secret_never_accepted'}, {...config,operatorId:"x';select 1;--"}, {...config,serverKey:'never'}])assert.throws(()=>buildCleanupRelease(c));
});
test('deterministic scoped package has no activation, test target or operator fallback',()=>{
 const a=buildCleanupRelease(config),b=buildCleanupRelease(config);assert.deepEqual(a,b);
 const all=Object.values(a.files).join('\n');
 assert(!all.includes('ewtcepvcnmiyzzunaaxv'));assert(!all.includes('sb_publishable_Wru46'));
 assert(!all.includes('e2-fixture-owner@example.test'));assert(!/cron\.schedule\s*\(|net\.http_post\s*\(/.test(all));
 assert(!/verify_jwt\s*=\s*false/.test(all));assert(!/insert\s+into\s+e2_cleanup_identity\.cleanup_scope\b/i.test(all));
 assert.equal(a.files['binding.example.env'].split('\n')[0],'E2_CLEANUP_ENABLED=false');
 for(const f of a.manifest.files)assert.equal(createHash('sha256').update(a.files[f.name]).digest('hex'),f.sha256);
 assert.match(a.files['functions/e2-assisted-intake-cleanup/index.ts'],/createCleanupRuntime/);
 assert(!a.files['functions/e2-assisted-intake-cleanup/index.ts'].includes('createHandler'));
});
test('complete ordered SQL replay stays disabled, private and owner-bound',async()=>{
 const db=new PGlite();try{
 await db.exec(`
create role anon;create role authenticated;create role service_role;create role supabase_auth_admin;
create schema auth;create schema vault;create schema extensions;create schema cron;
create table auth.users(id uuid primary key,email text,role text,email_confirmed_at timestamptz,banned_until timestamptz);
create table auth.sessions(id uuid,user_id uuid,not_after timestamptz);
create function auth.role()returns text language sql as $$select current_setting('request.jwt.claim.role',true)$$;
create table public.staff_memberships(user_id uuid,role text,active boolean);
create table vault.decrypted_secrets(id uuid primary key default gen_random_uuid(),decrypted_secret text,name text unique);
create function vault.create_secret(p text,n text,d text)returns uuid language plpgsql as $$declare v uuid;begin insert into vault.decrypted_secrets(decrypted_secret,name)values(p,n)returning id into v;return v;end$$;
create function vault.update_secret(uuid,text)returns void language sql as $$update vault.decrypted_secrets set decrypted_secret=$2 where id=$1$$;
create table public.intake_submissions(id uuid primary key,source text default 'sales_assisted',status text default 'Preparing',submitted_at timestamptz,handed_at timestamptz,office_admin uuid,assisted_cleanup_completed_at timestamptz,assisted_cleanup_started_at timestamptz,expires_at timestamptz default now()-interval '2 days',created_at timestamptz default now()-interval '10 days');
create table public.finance_cases(intake_id uuid);
create table public.assisted_cleanup_config(singleton boolean default true,enabled boolean default false,endpoint text);
insert into public.assisted_cleanup_config(enabled)values(false);
create table public.assisted_cleanup_jobs(submission_id uuid primary key,lease uuid,lease_until timestamptz,attempts integer,next_attempt_at timestamptz default now(),completed_at timestamptz,last_result text,updated_at timestamptz default now());
create table public.assisted_cleanup_dispatches(id uuid,token_hash bytea,expires_at timestamptz);
create type extensions.http_header as(field text,value text);
create type extensions.http_request as(method text,uri text,headers extensions.http_header[],content_type text,content text);
create type extensions.http_response as(status integer,content_type text,headers extensions.http_header[],content text);
create function extensions.http_reset_curlopt()returns boolean language sql as $$select true$$;
create function extensions.http_set_curlopt(text,text)returns boolean language sql as $$select true$$;
create function extensions.http(extensions.http_request)returns extensions.http_response language plpgsql as $$begin raise exception 'Network must remain unused';end$$;
create table cron.job(jobid bigint,jobname text,command text);
create function cron.unschedule(bigint)returns boolean language plpgsql as $$begin delete from cron.job where jobid=$1;return true;end$$;
`);
 const base=fs.readFileSync('supabase/migrations/202612040003_assisted_draft_cleanup.sql','utf8');
 await db.exec(base.slice(base.indexOf('create function public.e2_assisted_cleanup_eligible'),base.indexOf('-- Persistent fence')));
 const pack=buildCleanupRelease(config);for(const[name,sql]of Object.entries(pack.files))if(name.startsWith('sql/'))await db.exec(sql);
 const scalar=async(sql,p=[])=>Object.values((await db.query(sql,p)).rows[0])[0];
 await assert.rejects(()=>db.exec(pack.files['sql/00-preflight.sql']),/Existing identity installation/);
 assert.equal(await scalar('select count(*)::int from cron.job'),0);
 for(const t of ['scheduler','cleanup_scheduler','cleanup_control','recurrence'])assert.equal(await scalar('select enabled from e2_cleanup_identity.'+t),false);
 assert.equal(await scalar('select count(*)::int from e2_cleanup_identity.cleanup_scope'),0);
 assert.equal(await scalar('select count(*)::int from e2_cleanup_identity.state'),0);
 await db.query('select e2_cleanup_identity.recurring_tick()'); // OFF must not use HTTP.
 assert.equal((await scalar('select e2_cleanup_identity.recurring_status()')).enabled,false);
 await db.query('select e2_cleanup_identity.cleanup_tick()'); // OFF makes no network.
 await assert.rejects(()=>db.query('select public.e2_dispatch_assisted_cleanup()'),/Legacy dispatcher disabled/);
 for(const role of ['anon','authenticated']){
  for(const fn of ['public.e2_cleanup_context()','public.e2_cleanup_allowed(uuid)','public.e2_cleanup_identity_control(text,jsonb)','e2_cleanup_identity.recurring_tick()','e2_cleanup_identity.recurring_status()'])assert.equal(await scalar('select has_function_privilege($1,$2,\'execute\')',[role,fn]),false);
  assert.equal(await scalar("select has_table_privilege($1,'e2_cleanup_identity.release_binding','select')",[role]),false);
 }
 const worker='22222222-2222-4222-8222-222222222222';
 await db.query("insert into e2_cleanup_identity.state(user_id,secret_id,phase)values($1,gen_random_uuid(),'revoked')",[worker]);
 let c=await scalar('select public.e2_cleanup_context()');assert.equal(c.project_ref,config.projectRef);assert.equal(c.principal,worker);assert.equal(c.enabled,false);
 const sid='33333333-3333-4333-8333-333333333333';
 await db.query("insert into auth.users values($1,'synthetic-owner@example.test','authenticated',now(),null)",[config.operatorId]);
 await db.query("insert into staff_memberships values($1,'super_admin',true)",[config.operatorId]);
 await db.query("insert into auth.sessions values($1,$2,null)",[sid,config.operatorId]);await db.exec("set request.jwt.claim.role='service_role'");
 assert.equal(await scalar("select public.e2_cleanup_identity_control('admin',$1)",[{user_id:config.operatorId,session_id:sid}]),true);
 assert.equal(await scalar("select public.e2_cleanup_identity_control('admin',$1)",[{user_id:worker,session_id:sid}]),false);
 const ordinary={user_id:config.operatorId,claims:{iat:1000,exp:4600,role:'authenticated'}};
 assert.deepEqual(await scalar('select public.e2_cleanup_token_hook($1)',[ordinary]),ordinary);
 }finally{await db.close()}
});
