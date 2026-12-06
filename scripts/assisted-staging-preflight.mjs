// LOCAL ONLY. Generates a reviewed allowlist; never connects to Supabase or deploys.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
const deny=()=>{throw Error('LOCAL PREFLIGHT: network disabled')};
globalThis.fetch=deny;http.request=deny;http.get=deny;https.request=deny;https.get=deny;net.connect=deny;net.createConnection=deny;
const {PGlite}=await import('@electric-sql/pglite');
const base='d56d1614dd431334eb3883c9fc9c0384b9f22fd6',project='ewtcepvcnmiyzzunaaxv';
// Unrelated reviewed main commits may follow the pinned business baseline.
// Each historical SQL file is still compared with its exact baseline blob below.
execFileSync('git',['merge-base','--is-ancestor',base,'HEAD']);
const names=[
'202609120001_inventory.sql','202609130002_photo_order.sql','202609130003_photo_limit_30.sql',
'202609130004_super_admin.sql','202609130005_staff_profiles.sql','202609130006_customers.sql',
'202609140006_saved_vehicles.sql','202609140007_customer_workspace.sql','202609140008_loan_validation.sql',
'202609140009_loan_workflow.sql','202609140010_loan_documents.sql','202609140011_guest_intake.sql',
'202609140012_office_admin.sql','202609220001_partner_referrals.sql','202609230001_optional_intake_vehicle.sql',
'202610080001_case_submissions.sql','202610200006_applicant_upload_defaults.sql',
'20261116152527_aira_public_intake.sql','20261116153733_permanent_staff_intake_links.sql',
'202612040001_sales_assisted_intake.sql','202612040002_sales_assisted_finance_followup.sql',
'202612040003_assisted_draft_cleanup.sql'];
const output='acceptance-evidence/staging-preflight';fs.mkdirSync(output+'/replay',{recursive:true});
const hash=s=>createHash('sha256').update(s).digest('hex');
const migrations=[];
for(const [i,name] of names.entries()){
 const file='supabase/migrations/'+name,original=fs.readFileSync(file,'utf8');let sql=original;
 if(!name.startsWith('20261204'))assert(original.replace(/\r\n/g,'\n')===execFileSync('git',['show',base+':'+file],{encoding:'utf8'}).replace(/\r\n/g,'\n'),'Pinned source drift: '+name);
 let adaptation=null;
 if(name==='20261116152527_aira_public_intake.sql'){
  const start=sql.indexOf('-- Retain the previously distributed URL'),end=sql.indexOf('create function public.e2_intake_stamp_source()');
  assert(start>0&&end>start);assert(sql.slice(start,end).includes("raise exception 'Expected generic AIRA invitation is missing'"));
  adaptation='Omit only legacy invitation data conversion/assertion; seed NEW synthetic AIRA link after replay. Schema/functions unchanged.';
  sql=sql.slice(0,start)+'-- STAGING ONLY: legacy production invitation conversion omitted.\n\n'+sql.slice(end);
 }
 if(name==='202612040003_assisted_draft_cleanup.sql'){
  assert(/commit;\s*$/.test(sql));
  sql=sql.replace(/commit;\s*$/,"alter table public.assisted_cleanup_config add constraint staging_cleanup_target check(endpoint is null or endpoint='https://"+project+".supabase.co/functions/v1/e2-assisted-intake-cleanup');\ncommit;\n");
  adaptation='Staging-only endpoint CHECK pins the dedicated dispatcher to this exact test project; no activation.';
 }
 assert(!/gkppiuuwsecojcnvkzjl|2700f7df-7787-4a18-b1bb-eaba47882537/.test(sql),'Production target/seed in replay');
 assert(!/cron\s*\.\s*(schedule|unschedule)|create\s+extension|vault\s*\./i.test(sql),'Scheduler/extension/secret instruction');
 if(!name.endsWith('_assisted_draft_cleanup.sql'))assert(!/net\s*\.\s*http|http_(get|post)/i.test(sql),'Unreviewed network function');
 const generated=String(i+1).padStart(2,'0')+'-'+name;
 fs.writeFileSync(output+'/replay/'+generated,sql);
 migrations.push({order:i+1,source:file,source_sha256:hash(original),replay:generated,replay_sha256:hash(sql),adaptation});
}
const db=new PGlite();let count=0;const check=(v,label)=>{assert(v,label);count++;};
await db.exec(`create role anon;create role authenticated;create role service_role bypassrls;
create schema auth;create schema storage;
create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);
create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text,metadata jsonb,last_accessed_at timestamptz,version text,updated_at timestamptz,unique(bucket_id,name));
alter table storage.objects enable row level security;
grant usage on schema public,auth,storage to anon,authenticated,service_role;
grant select,insert,update,delete on storage.objects to anon,authenticated;
grant execute on function auth.uid() to anon,authenticated;
alter default privileges in schema public grant execute on functions to anon,authenticated;`);
const q=async(s,a=[]) => (await db.query(s,a)).rows;
for(const m of migrations)if(m.order!==19)await db.exec(fs.readFileSync(output+'/replay/'+m.replay,'utf8'));
check(migrations.filter(m=>m.order!==19).length===21,'21 allowed migrations replay; permanent-link step excluded');
for(const table of ['staff_memberships','staff_profiles','customer_profiles','vehicles','intake_links','intake_submissions','finance_cases','finance_institutions','finance_dispatchers','e2_partners'])check((await q('select count(*)::int n from public.'+table))[0].n===0,'No unattended seed: '+table);
check((await q('select * from public.assisted_cleanup_config'))[0].enabled===false,'Cleanup off');
check((await q('select * from public.assisted_cleanup_config'))[0].endpoint===null,'No cleanup endpoint');
await assert.rejects(db.query("update public.assisted_cleanup_config set endpoint='https://gkppiuuwsecojcnvkzjl.supabase.co/functions/v1/e2-assisted-intake-cleanup'"),/staging_cleanup_target/);count++;
await db.query("update public.assisted_cleanup_config set endpoint=$1",['https://'+project+'.supabase.co/functions/v1/e2-assisted-intake-cleanup']);count++;
await db.query('update public.assisted_cleanup_config set endpoint=null');
check((await q('select * from public.assisted_cleanup_config'))[0].enabled===false,'Endpoint validation never enables cleanup');

check((await q('select public.e2_dispatch_assisted_cleanup() v'))[0].v===null,'Disabled dispatch returns null without net installed');
check((await q("select count(*)::int n from pg_namespace where nspname in ('cron','net','vault')"))[0].n===0,'No cron/net/vault installed by replay');
const networkFunctions=await q("select p.proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.prosrc ~* 'net[.]http|https://[a-z0-9]{20}[.]supabase[.]co'");
check(networkFunctions.length===1&&networkFunctions[0].proname==='e2_dispatch_assisted_cleanup','Only disabled dedicated dispatch has network path');
check((await q("select count(*)::int n from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname in ('public','e2_intake_private') and c.relkind='r' and not c.relrowsecurity"))[0].n===0,'Every selected application table enables RLS');
check((await q("select count(*)::int n from storage.buckets where id in ('loan-documents','intake-documents') and public is false"))[0].n===2,'Document buckets private');
for(const role of ['anon','authenticated','service_role'])check(!(await q("select has_function_privilege($1,'public.e2_dispatch_assisted_cleanup()','execute') v",[role]))[0].v,'No client or service-role minting');
// The following identities exist ONLY in the in-memory database, never hosted Auth.
const sales=randomUUID(),member=randomUUID(),partner=randomUUID();
for(const [id,label] of [[sales,'sales-a'],[member,'member'],[partner,'partner']])await db.query('insert into auth.users values($1,$2,now())',[id,label+'@example.test']);
await db.query("insert into public.staff_memberships(user_id,role,active) values($1,'sales',true)",[sales]);
await db.query("insert into public.staff_profiles(user_id,display_name,whatsapp,is_public) values($1,'FICTIONAL SALES A','60100000000',true)",[sales]);
await db.query("insert into public.e2_partners(user_id,display_name,code,commission_cents) values($1,'FICTIONAL PARTNER','E2TESTPARTNER',1)",[partner]);
const aira=(await q("insert into public.intake_links(salesperson,source) values($1,'aira') returning id",[sales]))[0].id;
check(aira!=='2700f7df-7787-4a18-b1bb-eaba47882537','AIRA uses new synthetic invitation');
check((await q("select public.e2_intake_public_entry('aira') v"))[0].v.invite===aira,'AIRA entry resolves synthetic link');
for(const id of [member,partner]){
 await db.query("select set_config('request.jwt.claim.sub',$1,false)",[id]);await db.exec('set role authenticated');
 check((await q('select public.e2_intake_active_staff() v'))[0].v===false,'Member/actual Partner not staff');
 await assert.rejects(db.query('select public.e2_staff_intake_begin($1,$2,$3,true)',[randomUUID(),randomUUID(),'worker']),/Active sales staff/);count++;
 await db.exec('reset role');
}
check((await q("select count(*)::int n from information_schema.columns where table_schema='public' and column_name ~* 'branch'"))[0].n===0,'Branch access model absent: cannot claim branch-policy verification');
const rpcNames=new Set();
for(const file of ['staff-assisted-intake.js','intake-staff-data.js','financing-data.js'])for(const m of fs.readFileSync(file,'utf8').matchAll(/rpc\('([^']+)'/g))rpcNames.add(m[1]);
for(const name of rpcNames)check((await q("select count(*)::int n from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname=$1",[name]))[0].n>0,'UI RPC exists: '+name);
await db.close();
const e2=fs.readFileSync('e2-data.js','utf8');
const expression=e2.match(/const staffPage = ([^\n]+);/)[1];
const pageConfig=pathname=>Function('location','URL','return '+expression)({pathname,search:''},URL);
check(pageConfig('/intake-workspace.html')===true,'Existing staff entry preserves session');
check(pageConfig('/staff-assisted-intake.html')===true,'Applied local repair preserves assisted staff session');
const originalE2=execFileSync('git',['show',base+':e2-data.js'],{encoding:'utf8'});
const lines=originalE2.split('\n'),i=lines.findIndex(x=>x.startsWith('const staffPage'));
const corrected=lines[i].replace("'/intake-workspace.html'","'/staff-assisted-intake.html','/intake-workspace.html'");
fs.writeFileSync(output+'/auth-session-fix.patch',`--- a/e2-data.js
+++ b/e2-data.js
@@ -${i},3 +${i},3 @@
 ${lines[i-1]}
-${lines[i]}
+${corrected}
 ${lines[i+1]}
`);
execFileSync('git',['apply','--reverse','--check',output+'/auth-session-fix.patch']);
check(Function('location','URL','return '+corrected.match(/const staffPage = (.*);/)[1])({pathname:'/staff-assisted-intake.html',search:''},URL)===true,'Applied patch route mapping verified; patch remains separately reviewable');
// Isolated deployment copies only, not deployed and not part of the release patch.
for(const name of ['e2-guest-intake','e2-assisted-intake-cleanup']){
 const dest=output+'/functions/'+name;fs.mkdirSync(dest,{recursive:true});
 let index=fs.readFileSync('supabase/functions/'+name+'/index.ts','utf8');
 const guard="if (Deno.env.get('SUPABASE_URL') !== 'https://"+project+".supabase.co') throw new Error('Isolated test project required');\n";
 index=guard+index;
 let handler=fs.readFileSync('supabase/functions/'+name+'/handler.mjs','utf8');
 if(name==='e2-guest-intake'){
  const original="const origins=new Set(['https://e2auto.my','https://bennychow1979.github.io']);";
  assert(handler.includes(original));
  handler=handler.replace(original,"const origins=new Set([Deno.env.get('E2_STAGING_ORIGIN')||'https://not-configured.invalid']);");
  index="const origin=Deno.env.get('E2_STAGING_ORIGIN')||'';\nif (!/^https:\\/\\/[^/]+$/.test(origin)||/e2auto\\.my|bennychow1979\\.github\\.io|supabase\\.co/.test(origin)) throw new Error('Reviewed isolated preview origin required');\n"+index;
 }
 fs.writeFileSync(dest+'/index.ts',index);fs.writeFileSync(dest+'/handler.mjs',handler);
 check(index.includes(project),'Worker pinned to isolated project: '+name);
 const boot=Function('Deno',index.slice(0,index.indexOf('import ')));
 const env=(url,origin='https://e2-test.example.test')=>({env:{get:key=>key==='SUPABASE_URL'?url:key==='E2_STAGING_ORIGIN'?origin:undefined}});
 boot(env('https://'+project+'.supabase.co'));count++;
 assert.throws(()=>boot(env('https://gkppiuuwsecojcnvkzjl.supabase.co')));count++;
 assert.throws(()=>boot(env(undefined)));count++;
 if(name==='e2-guest-intake'){
  assert.throws(()=>boot(env('https://'+project+'.supabase.co','https://e2auto.my')));count++;
  assert.throws(()=>boot(env('https://'+project+'.supabase.co','')));count++;
 }

}

const walk=d=>fs.readdirSync(d,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(path.join(d,e.name)):[path.join(d,e.name)]);
const hazards=[];
for(const file of [...walk('supabase/migrations'),...walk('supabase/functions'),...walk('scripts'),...walk('.github/workflows'),...fs.readdirSync('supabase').filter(x=>/^activate.*\.sql$/.test(x)).map(x=>'supabase/'+x)]){
 if(!/\.(sql|[cm]?js|ts|py|ya?ml)$/.test(file))continue;
 for(const [i,line] of fs.readFileSync(file,'utf8').split('\n').entries())if(/gkppiuuwsecojcnvkzjl|cron\s*\.\s*(schedule|unschedule)|net\s*\.\s*http|api\.telegram\.org|api\.github\.com|api\.openai\.com|oauth2\.googleapis|www\.googleapis\.com|inviteUserByEmail|https:\/\/e2auto\.my/.test(line))hazards.push({file,line:i+1,evidence:line.trim().slice(0,220)});
}
const result={project,base,local_only:true,assertions:count,network:'JS network disabled; PGlite has no network extensions; no hosted calls',migrations,hazards,resolved:['Employee-session page-list repair applied locally'],blockers:['Hosted Auth/Storage, concurrency and physical iPhone acceptance outstanding'],limitations:['PGlite auth/storage are stubs, not hosted acceptance','No real multi-session concurrency','No branch field/policy in selected schema','No iPhone or browser acceptance']};
fs.writeFileSync(output+'/manifest.json',JSON.stringify(result,null,2)+'\n');
console.log(JSON.stringify({passed:true,assertions:count,migrations:migrations.length,hazard_hits:hazards.length,manifest:output+'/manifest.json'}));
