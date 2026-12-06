import {PGlite} from '@electric-sql/pglite';import fs from 'node:fs';import assert from 'node:assert/strict';
const db=new PGlite();let checks=0;const ok=v=>{assert(v);checks++},deny=async f=>{await assert.rejects(f);checks++};
await db.exec(`create role anon;create role authenticated;create role service_role;create role supabase_auth_admin;create schema auth;create schema vault;
create table auth.users(id uuid primary key,email text,role text,email_confirmed_at timestamptz,banned_until timestamptz);create table auth.sessions(id uuid,user_id uuid,not_after timestamptz);create table staff_memberships(user_id uuid,role text,active boolean);
create function auth.role() returns text language sql as $$select current_setting('request.jwt.claim.role',true)$$;
create table vault.decrypted_secrets(id uuid primary key default gen_random_uuid(),decrypted_secret text,name text unique);
create function vault.create_secret(p text,n text,d text) returns uuid language plpgsql as $$declare v uuid;begin insert into vault.decrypted_secrets(decrypted_secret,name)values(p,n)returning id into v;return v;end$$;set request.jwt.claim.role='service_role';`);
for(const f of ['state.sql','lease.sql'])await db.exec(fs.readFileSync(new URL(f,import.meta.url),'utf8'));
const a=crypto.randomUUID(),b=crypto.randomUUID(),u=crypto.randomUUID();
await db.query('insert into auth.users values($1,$2,$3,now(),null)',[u,'e2-cleanup-service@example.test','e2_cleanup_worker_test']);
const call=async(op,p={},lease=a)=>(await db.query('select public.e2_cleanup_identity_control($1,$2) v',[op,{...p,_lease:lease}])).rows[0].v;
await deny(()=>call('read'));ok(await call('acquire'));ok(!await call('acquire',{},b));await deny(()=>call('provision',{user_id:u,password:'a'.repeat(64)},b));
await call('provision',{user_id:u,password:'a'.repeat(64)});await call('release',{},b);ok(!await call('acquire',{},b));
await call('revoke');await call('stage_reenroll',{password:'b'.repeat(64)});let s=await call('read');ok(s.phase==='rotating'&&s.re_enrolling&&s.password==='b'.repeat(64));await deny(()=>call('stage_reenroll',{password:'c'.repeat(64)}));
await call('release');ok(await call('acquire',{},b));await deny(()=>call('commit_rotation'));await call('commit_rotation',{},b);s=await call('read',{},b);ok(s.phase==='ready'&&!s.re_enrolling&&s.revision===2);
await db.exec("update e2_cleanup_identity.operation_lease set expires_at=now()-interval '1 second'");await deny(()=>call('read',{},b));ok(await call('acquire'));
await db.exec('set role service_role');await deny(()=>db.query("select public.e2_cleanup_identity_control_v1('read')"));await db.exec('reset role');
for(const role of ['anon','authenticated']){await db.exec('set role '+role);await deny(()=>call('read'));await deny(()=>db.query('select * from e2_cleanup_identity.operation_lease'));await db.exec('reset role')}
console.log(JSON.stringify({passed:checks,local:true,realVault:false}));await db.close();
