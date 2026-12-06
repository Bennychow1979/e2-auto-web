import {PGlite} from '@electric-sql/pglite';import fs from 'node:fs';import assert from 'node:assert/strict';
const db=new PGlite();let checks=0;const ok=(v,l)=>{assert(v,l);checks++};
await db.exec(`create role anon;create role authenticated;create role service_role;create role supabase_auth_admin;create schema auth;create schema vault;
create table auth.users(id uuid primary key,email text,role text,email_confirmed_at timestamptz,banned_until timestamptz);
create table auth.sessions(id uuid primary key,user_id uuid,not_after timestamptz);
create table public.staff_memberships(user_id uuid,role text,active boolean);
create function auth.role() returns text language sql as $$select current_setting('request.jwt.claim.role',true)$$;
-- Local fake Vault validates lifecycle, not hosted encryption.
create table vault.decrypted_secrets(id uuid primary key default gen_random_uuid(),decrypted_secret text,name text unique,description text);
create function vault.create_secret(new_secret text,new_name text,new_description text) returns uuid language plpgsql as $$declare id uuid;begin insert into vault.decrypted_secrets(decrypted_secret,name,description) values(new_secret,new_name,new_description) returning vault.decrypted_secrets.id into id;return id;end$$;
set request.jwt.claim.role='service_role';`);
await db.exec(fs.readFileSync('supabase/proposals/cleanup-platform-auth/identity/state.sql','utf8'));
const uid='11111111-1111-4111-8111-111111111111',sid='22222222-2222-4222-8222-222222222222';
await db.query('insert into auth.users values($1,$2,$3,now(),null)',[uid,'e2-cleanup-service@example.test','e2_cleanup_worker_test']);await db.query('insert into auth.sessions values($1,$2,null)',[sid,uid]);
const call=async(op,payload={})=>(await db.query('select public.e2_cleanup_identity_control($1,$2::jsonb) as v',[op,JSON.stringify(payload)])).rows[0].v;
const deny=async fn=>{await assert.rejects(fn);checks++};
await deny(()=>call('provision',{user_id:uid,password:'short'}));await call('provision',{user_id:uid,password:'synthetic-a'.repeat(10)});checks++;
let s=await call('read');ok(s.phase==='ready'&&s.revision===1&&s.password.startsWith('synthetic-a'),'Initial state');await deny(()=>call('provision',{user_id:uid,password:'synthetic-a'.repeat(10)}));
ok(!await call('check',{user_id:uid,session_id:sid}),'Default lease disabled');await call('allow_probe',{session_id:sid});ok(await call('check',{user_id:uid,session_id:sid}),'Live session lease accepted');
await call('stage_rotation',{password:'synthetic-b'.repeat(10)});s=await call('read');ok(s.phase==='rotating'&&s.password.startsWith('synthetic-b'),'Pending credential recoverable');ok(!await call('check',{user_id:uid,session_id:sid}),'Rotation immediately revokes old lease');await deny(()=>call('allow_probe',{session_id:sid}));await deny(()=>call('stage_rotation',{password:'synthetic-c'.repeat(10)}));await call('commit_rotation');s=await call('read');ok(s.phase==='ready'&&s.revision===2&&s.password.startsWith('synthetic-b'),'Committed rotation');await deny(()=>call('commit_rotation'));
await call('allow_probe',{session_id:sid});await db.query('insert into staff_memberships values($1,$2,true)',[uid,'sales']);ok(!await call('check',{user_id:uid,session_id:sid}),'Business membership denies identity');await db.query('delete from staff_memberships where user_id=$1',[uid]);await call('revoke');ok(!await call('check',{user_id:uid,session_id:sid}),'Revocation');await deny(()=>call('allow_probe',{session_id:sid}));
for(const role of ['anon','authenticated']){await db.exec('set role '+role);await deny(()=>call('read'));await deny(()=>db.query('select * from e2_cleanup_identity.state'));await db.exec('reset role')}
const event={user_id:uid,claims:{role:'e2_cleanup_worker_test',iat:10000,exp:13600}};await db.exec('set role supabase_auth_admin');let hook=(await db.query('select public.e2_cleanup_token_hook($1::jsonb) as v',[JSON.stringify(event)])).rows[0].v;ok(hook.claims.exp===10300,'Only worker JWT shortened');event.user_id=sid;hook=(await db.query('select public.e2_cleanup_token_hook($1::jsonb) as v',[JSON.stringify(event)])).rows[0].v;ok(hook.claims.exp===13600,'Unrelated JWT unchanged');await deny(()=>db.query('select secret_id from e2_cleanup_identity.state'));await db.exec('reset role');
console.log(JSON.stringify({passed:checks,local:true,realVault:false}));await db.close();
