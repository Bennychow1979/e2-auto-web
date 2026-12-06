const {PGlite}=require('@electric-sql/pglite');
const fs=require('node:fs');const assert=require('node:assert/strict');const {randomUUID}=require('node:crypto');
(async()=>{
 const db=new PGlite();let passed=0;
 const check=(actual,expected,label)=>{assert.deepEqual(actual,expected);passed++;console.log('PASS '+label)};
 const row=async(sql,args=[]) => (await db.query(sql,args)).rows[0];
 const scalar=async(sql,args=[])=>Object.values(await row(sql,args))[0];
 const fail=async(sql,args,label,pattern)=>{await assert.rejects(db.query(sql,args),pattern);passed++;console.log('PASS '+label)};
 await db.exec(`create role anon;create role authenticated;create role service_role bypassrls;create schema auth;create schema storage;
 create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);
 create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
 create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
 create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text,metadata jsonb,last_accessed_at timestamptz,version text,updated_at timestamptz,unique(bucket_id,name));
 alter table storage.objects enable row level security;grant usage on schema public,auth,storage to anon,authenticated,service_role;
 grant select,insert,update,delete on storage.objects to anon,authenticated;grant execute on function auth.uid() to anon,authenticated;
 alter default privileges in schema public grant execute on functions to anon,authenticated;`);
 for(const name of ['202609120001_inventory.sql','202609130002_photo_order.sql','202609130003_photo_limit_30.sql','202609130004_super_admin.sql','202609130005_staff_profiles.sql','202609130006_customers.sql','202609140006_saved_vehicles.sql','202609140007_customer_workspace.sql','202609140008_loan_validation.sql','202609140009_loan_workflow.sql','202609140010_loan_documents.sql','202609140011_guest_intake.sql','202609140012_office_admin.sql','202609230001_optional_intake_vehicle.sql','202610080001_case_submissions.sql'])await db.exec(fs.readFileSync('supabase/migrations/'+name,'utf8'));
 const ids=Array.from({length:10},()=>randomUUID());const [owner,sales,sales2,office,office2,admin,account,customer,other,inactive]=ids;
 for(const [i,id] of ids.entries())await db.query('insert into auth.users values($1,$2,now())',[id,'synthetic'+i+'@example.test']);
 for(const [id,role,active] of [[owner,'super_admin',true],[sales,'sales',true],[sales2,'sales',true],[office,'office_admin',true],[office2,'office_admin',true],[admin,'office_admin',true],[account,'account',true],[inactive,'office_admin',false]]){
  await db.query('insert into public.staff_memberships(user_id,role,active) values($1,$2,$3)',[id,role,active]);
  await db.query("insert into public.staff_profiles(user_id,display_name,whatsapp,is_public) values($1,$2,'60123456789',true)",[id,'Synthetic '+role]);
 }
 const as=async(id)=>{await db.exec('reset role');await db.query("select set_config('request.jwt.claim.sub',$1,false)",[id||'']);await db.exec('set role '+(id?'authenticated':'anon'))};
 const root=async()=>{await db.exec('reset role');await db.query("select set_config('request.jwt.claim.sub','',false)")};
 const {sections}=await import('../../loan-fields.js');
 function details(){const d={};for(const [key,,sub,type,required] of sections({guarantor:'Not requested'}).flat()){if(required)d[key]=Array.isArray(type)?type[0]:type==='email'?'synthetic@example.test':type==='tel'?'60123456789':type==='year'?'2020':type==='number'?'2':'Synthetic information';}d.guarantor='Not requested';d.deposit='5000';return d;}
 const valid=details();
 const car=await scalar("insert into public.vehicles(plate,brand,model,variant,year,engine_litres,transmission,fuel_type,price) values('SYNTHFIN','Synthetic','Car','Auto',2020,1.5,'Auto','PETROL',50000) returning id");
 const photo=randomUUID();await db.query("insert into storage.objects(bucket_id,name) values('vehicle-photos',$1)",[car+'/'+photo+'.webp']);await db.query('insert into public.vehicle_photos(id,vehicle_id,path,position) values($1,$2,$3,0)',[photo,car,car+'/'+photo+'.webp']);await db.query("update public.vehicles set publication='published' where id=$1",[car]);

 // Seed only the existing AIRA migration prerequisite, not a live account or case.
 await db.query("insert into public.intake_links(id,salesperson) values('2700f7df-7787-4a18-b1bb-eaba47882537',$1)",[sales]);
 for(const name of ['202610200006_applicant_upload_defaults.sql','20261116152527_aira_public_intake.sql','20261116153733_permanent_staff_intake_links.sql','202612040001_sales_assisted_intake.sql','202612040002_sales_assisted_finance_followup.sql'])await db.exec(fs.readFileSync('supabase/migrations/'+name,'utf8'));

 await db.exec(fs.readFileSync('supabase/migrations/202612040003_assisted_draft_cleanup.sql','utf8'));
 const {createHandler}=await import('../functions/e2-assisted-intake-cleanup/handler.mjs');
 const query=async(sql,args=[]) => (await db.query(sql,args)).rows;
 const api=async(name,args=[])=>scalar('select public.'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+')',args);
 const enable=async(on)=>{await root();await db.query('update public.assisted_cleanup_config set enabled=$1',[on]);};
 const claim=()=>api('e2_claim_assisted_cleanup');
 const files=j=>api('e2_assisted_cleanup_files',[j.id,j.lease]);
 const finish=(j,outcome='ok')=>api('e2_finish_assisted_cleanup',[j.id,j.lease,outcome]);
 const fresh=async(n=1)=>{
  await as(sales);const id=randomUUID();await api('e2_staff_intake_begin',[id,car,'worker',true]);
  await api('e2_staff_intake_action',[id,'save',JSON.stringify({revision:1,details:{name:'FICTIONAL CLEANUP TEST'}})]);
  const out=[];for(let i=0;i<n;i++){
   const fid=randomUUID();const f=await api('e2_staff_intake_action',[id,'prepare',JSON.stringify({file_id:fid,category:'ic_front',filename:'FICTIONAL.pdf',mime:'application/pdf',bytes:123,months:[]})]);
   // Synthetic Storage fixture ONLY. Production code uses Storage.remove.
   await db.query("insert into storage.objects(bucket_id,name,metadata) values('intake-documents',$1,'{\"size\":123,\"mimetype\":\"application/pdf\"}')",[f.path]);
   await api('e2_staff_intake_action',[id,'finish',JSON.stringify({file_id:fid})]);out.push({id:fid,path:f.path});
  }
  await root();return {id,files:out};
 };
 const age=async(s,expr="interval '25 hours'")=>{await root();await db.query("update public.intake_submissions set created_at=now()-interval '10 days',expires_at=now()-"+expr+' where id=$1',[s.id]);};
 const remaining=async id=>scalar('select count(*)::int from public.intake_files where submission_id=$1',[id]);
 const present=async path=>scalar("select count(*)::int from storage.objects where bucket_id='intake-documents' and name=$1",[path]);
 const ready=async s=>{await root();await db.query('update public.assisted_cleanup_jobs set next_attempt_at=now()-interval \'1 second\',lease_until=now()-interval \'1 second\' where submission_id=$1',[s.id]);};
 const deleteFixture=async path=>{await root();await db.query("delete from storage.objects where bucket_id='intake-documents' and name=$1",[path]);};
 check(await claim(),null,'Default disabled: no claim');
 check(await api('e2_dispatch_assisted_cleanup'),null,'Default disabled: no dispatch');
 const untouched=await fresh();await age(untouched);check(await claim(),null,'Disabled does not fence eligible draft');
 check(await scalar('select assisted_cleanup_started_at from public.intake_submissions where id=$1',[untouched.id]),null,'Default-off has no record mutation');
 for(const role of ['anon','authenticated'])for(const fn of ['e2_claim_assisted_cleanup()','e2_claim_assisted_cleanup_dispatch(uuid,text)','e2_assisted_cleanup_files(uuid,uuid)','e2_finish_assisted_cleanup_file(uuid,uuid,uuid)','e2_finish_assisted_cleanup(uuid,uuid,text)','e2_dispatch_assisted_cleanup()'])
  check(await scalar("select has_function_privilege($1,$2,'execute')",[role,'public.'+fn]),false,role+' cannot call '+fn);
 await as(sales);await assert.rejects(claim(),/permission denied/);passed++;
 await root();check(await scalar("select has_function_privilege('service_role','public.e2_dispatch_assisted_cleanup()','execute')"),false,'Only trusted database scheduler may mint dispatch');
 check(await scalar("select has_table_privilege('authenticated','public.assisted_cleanup_jobs','select')"),false,'Job capabilities not exposed to staff');
 await enable(true);
 const j=await claim();check(j.id,untouched.id,'Only eligible assisted draft claimed');
 check(await claim(),null,'Live lease not double-claimed');
 await assert.rejects(files({...j,lease:randomUUID()}),/lease/);passed++;
 check(await api('e2_finish_assisted_cleanup_file',[j.id,j.lease,untouched.files[0].id]),false,'Cannot remove manifest before Storage object is absent');
 check(await remaining(j.id),1,'Failed verification keeps manifest');
 await assert.rejects(db.query("update public.intake_submissions set submitted_at=now(),status='Received by Salesman' where id=$1",[j.id]),/fenced/);passed++;
 await assert.rejects(db.query("update public.intake_submissions set source='aira' where id=$1",[j.id]),/fenced/);passed++;
 await assert.rejects(db.query("update public.intake_submissions set expires_at=now()+interval '1 day' where id=$1",[j.id]),/fenced/);passed++;
 await assert.rejects(db.query("update public.intake_files set state='uploading' where submission_id=$1",[j.id]),/fenced/);passed++;
 await as(sales);await assert.rejects(api('e2_staff_intake_action',[j.id,'submit',JSON.stringify({revision:2,details:valid,accurate:true,contacts:true})]),/expired/);passed++;
 check(await api('e2_staff_intake_object',[untouched.files[0].path,'ready']),false,'Fenced draft cannot authorize a late Storage access');
 await root();await enable(false);await assert.rejects(files(j),/lease/);passed++;
 check(await present(untouched.files[0].path),1,'Disable before delete leaves object');
 await enable(true);await finish(j,'storage_failed');check(await claim(),null,'Retry backoff blocks immediate retry');
 check(await remaining(j.id),1,'Delete failure keeps manifest');
 await ready(j);const retry=await claim();check(retry.id,j.id,'Failure retried on same source');check(retry.lease!==j.lease,true,'Retry rotates lease');
 await assert.rejects(files(j),/lease/);passed++;
 await deleteFixture(untouched.files[0].path);
 check(await api('e2_finish_assisted_cleanup_file',[retry.id,retry.lease,untouched.files[0].id]),true,'Manifest purged after successful synthetic Storage deletion');
 check(await api('e2_finish_assisted_cleanup_file',[retry.id,retry.lease,untouched.files[0].id]),true,'Repeated file acknowledgement is idempotent');
 check((await finish(retry)).complete,true,'Only verified empty draft completes');
 check(await scalar('select details from public.intake_submissions where id=$1',[j.id]),{},'Details cleared only after files cleaned');
 check(await claim(),null,'Completed draft never reclaimed');
 // Boundary and cross-source guards. All keep their object bytes and manifest.
 const guards=[];
 for(const mode of ['grace23','grace24','young','infinity','received','handed','assigned','ordinary','aira','case']){
  const s=await fresh();await age(s);guards.push(s);
  if(mode==='grace23'||mode==='grace24')await db.query("update public.intake_submissions set expires_at=now()-make_interval(hours=>$2) where id=$1",[s.id,mode==='grace23'?23:24]);
  if(mode==='young')await db.query("update public.intake_submissions set created_at=now()-interval '7 days',expires_at=now()-interval '2 days' where id=$1",[s.id]);
  if(mode==='infinity')await db.query("update public.intake_submissions set expires_at='infinity' where id=$1",[s.id]);
  if(mode==='received')await db.query("update public.intake_submissions set submitted_at=now(),status='Received by Salesman' where id=$1",[s.id]);
  if(mode==='handed')await db.query('update public.intake_submissions set handed_at=now() where id=$1',[s.id]);
  if(mode==='assigned')await db.query('update public.intake_submissions set office_admin=$2 where id=$1',[s.id,office]);
  if(mode==='ordinary'||mode==='aira')await db.query('update public.intake_submissions set source=$2 where id=$1',[s.id,mode==='ordinary'?'staff':'aira']);
  if(mode==='case'){
   // Root fixture represents a legacy draft linked to a case; no guards disabled.
   await db.query("insert into public.finance_cases(intake_id,case_name,salesperson) values($1,'FICTIONAL LEGACY CASE',$2)",[s.id,sales]);
  }
  if(mode==='grace24'){
   // One transaction fixes now() so exact cutoff is tested, not elapsed wall time.
   await db.exec('begin');await db.query("update public.intake_submissions set expires_at=now()-interval '24 hours' where id=$1",[s.id]);
   check(await api('e2_assisted_cleanup_eligible',[s.id]),false,'Exact 24h grace excluded');await db.exec('rollback');
   await db.query("update public.intake_submissions set expires_at=now()-interval '23 hours' where id=$1",[s.id]);
  }
  check(await api('e2_assisted_cleanup_eligible',[s.id]),false,'Guard excludes '+mode);
  check(await present(s.files[0].path),1,'Guard preserves object '+mode);
 }
 check(await claim(),null,'Guard cases cannot be claimed');
 const old=await query('select * from public.e2_intake_expired_files()');
 check(old.some(x=>x.id===guards[7].files[0].id),true,'Legacy ordinary cleanup unchanged');
 check(old.some(x=>x.id===guards[8].files[0].id),true,'Legacy AIRA cleanup unchanged');
 check(old.some(x=>guards.filter((_,i)=>i!==7&&i!==8).some(g=>g.files[0].id===x.id)),false,'Legacy generic cleanup excludes assisted records');
 // Crash after physical deletion: manifest survives, next lease removes missing object again.
 const lost=await fresh();await age(lost);const lostJob=await claim();await deleteFixture(lost.files[0].path);
 check(await remaining(lost.id),1,'Lost delete response retains retry manifest');
 await ready(lost);const recovered=await claim();check(recovered.id,lost.id,'Expired worker lease recoverable');
 await assert.rejects(api('e2_finish_assisted_cleanup_file',[lost.id,lostJob.lease,lost.files[0].id]),/lease/);passed++;
 await api('e2_finish_assisted_cleanup_file',[lost.id,recovered.lease,lost.files[0].id]);check((await finish(recovered)).complete,true,'Retry completes already-absent object');
 // Real handler plus actual migration functions and synthetic Storage implementation.
 const big=await fresh(6);await age(big);let deletes=0;
 const request=async()=>{
  await root();const ticket=randomUUID(),token='e2clean_'+'a'.repeat(64);
  await db.query("insert into public.assisted_cleanup_dispatches(id,token_hash) values($1,sha256(convert_to($2,'UTF8')))",[ticket,token]);
  return new Request('https://isolated.example.test/cleanup',{method:'POST',headers:{Authorization:'Bearer '+token},body:JSON.stringify({dispatch_id:ticket})});
 };
 const worker=createHandler({store:{claimDispatch:(d,t)=>api('e2_claim_assisted_cleanup_dispatch',[d,t]),claim,files,
 finishFile:(j,f)=>api('e2_finish_assisted_cleanup_file',[j.id,j.lease,f]),finish},storage:{remove:async path=>{deletes++;await deleteFixture(path);}}});
 const req=await request(),again=req.clone();let response=await worker(req);let receipt=await response.json();
 check(response.status,200,'Worker batch succeeds');check(receipt.removed,5,'At most five files deleted per dispatch');check(receipt.complete,false,'Remaining file prevents false complete');
 check(await remaining(big.id),1,'Batch retains remaining manifest');check((await worker(again)).status,403,'One-use dispatch replay rejected');
 await ready(big);response=await worker(await request());receipt=await response.json();check(receipt.complete,true,'Second batch completes same draft');check(deletes,6,'Exactly six synthetic Storage calls');
 check((await scalar('select details from public.intake_submissions where id=$1',[big.id])),{},'Batch completion clears details');
 const empty=await fresh(0);await age(empty);check((await (await worker(await request())).json()).complete,true,'File-free expired draft cleared');
 // Claim fence also rejects case creation after claim (before submitted check).
 const fenced=await fresh();await age(fenced);const fj=await claim();
 const c=(await query('select * from public.finance_cases limit 1'))[0];
 await assert.rejects(db.query('update public.finance_cases set intake_id=$1 where id=$2',[fenced.id,c.id]),/fenced/);passed++;
 await finish(fj,'verification_failed');
 // Empty manifest with an unrecognized object never falsely completes or deletes it.
 const stray=await fresh(0);await age(stray);const strayPath=stray.id+'/'+randomUUID();
 await db.query("insert into storage.objects(bucket_id,name) values('intake-documents',$1)",[strayPath]);
 const sj=await claim();check(sj.id,stray.id,'Claim standalone draft with unexpected storage object');
 check((await finish(sj)).complete,false,'Unknown object blocks completion');check(await present(strayPath),1,'Unknown object never guessed/deleted');

 // Both serialized submit/claim orderings: claim-first above rejects submit;
 // a genuine submit-first through the staff RPC must be preserved.
 const submitted=await fresh();await as(sales);
 await api('e2_staff_intake_action',[submitted.id,'submit',JSON.stringify({revision:2,details:valid,accurate:true,contacts:true})]);
 await age(submitted);check(await api('e2_assisted_cleanup_eligible',[submitted.id]),false,'Submit-first RPC wins: no cleanup eligibility');
 check(await present(submitted.files[0].path),1,'Submit-first preserves original object');
 const airaLink=await scalar("select id from public.intake_links where source='aira' limit 1");
 for(const source of ['aira','staff']){
  await as(sales);const link=source==='aira'?airaLink:(await row('select * from public.e2_create_intake_link($1)',[car])).id;await root();const nonce=randomUUID();
  const g=await api('e2_intake_begin',[link,nonce,'worker']);
  check((await api('e2_intake_submit',[g.id,nonce,JSON.stringify(valid),true,true,true])).received,true,source+' guest submit works after cleanup migration');
 }
 await root();await db.exec(`create schema net;create table net.requests(id bigint generated always as identity,url text,headers jsonb,body jsonb);
 create function net.http_post(url text,headers jsonb,body jsonb,timeout_milliseconds integer) returns bigint language plpgsql as $$declare n bigint;begin insert into net.requests(url,headers,body) values(url,headers,body) returning id into n;return n;end $$;`);
 await db.query("update public.assisted_cleanup_config set endpoint='https://abcdefghijklmnopqrst.supabase.co/functions/v1/e2-assisted-intake-cleanup' where singleton");
 await assert.rejects(db.query("update public.assisted_cleanup_config set endpoint='https://example.test/arbitrary'"));passed++;
 const ticket=await api('e2_dispatch_assisted_cleanup');check(typeof ticket,'string','Trusted scheduler creates one synthetic dispatch');
 check(await api('e2_dispatch_assisted_cleanup'),null,'Live unclaimed dispatch not multiplied');
 const dispatched=(await query('select * from net.requests'))[0],bearer=dispatched.headers.Authorization.slice(7);
 check(await api('e2_claim_assisted_cleanup_dispatch',[ticket,'e2clean_'+'b'.repeat(64)]),false,'Wrong dispatch secret rejected');
 await enable(false);check(await api('e2_claim_assisted_cleanup_dispatch',[ticket,bearer]),false,'Disabled worker cannot consume valid dispatch');
 await enable(true);await db.exec('set role service_role');
 check(await api('e2_claim_assisted_cleanup_dispatch',[ticket,bearer]),true,'Actual service role can consume valid one-use dispatch');
 check(await api('e2_claim_assisted_cleanup_dispatch',[ticket,bearer]),false,'Consumed dispatch cannot be replayed');
 await root();const expiredTicket=randomUUID();await db.query("insert into public.assisted_cleanup_dispatches(id,token_hash,expires_at) values($1,sha256(convert_to($2,'UTF8')),now()-interval '1 second')",[expiredTicket,bearer]);
 check(await api('e2_claim_assisted_cleanup_dispatch',[expiredTicket,bearer]),false,'Expired dispatch refused');
 const serviceDraft=await fresh();await age(serviceDraft);await db.exec('set role service_role');
 const serviceJob=await claim();check(serviceJob.id,serviceDraft.id,'Service role can claim eligible draft');
 check((await files(serviceJob)).length,1,'Service role gets scoped manifest');
 check((await finish(serviceJob,'storage_failed')).complete,false,'Service role failure acknowledgement is not completion');
 await root();
 // Post-migration regression suite covers shared helpers separately.
 check(await scalar("select provolatile from pg_proc where oid='public.e2_staff_intake_object(text,text)'::regprocedure"),'v','Storage gate uses volatile locking function');
 check((await scalar("select pg_get_functiondef('public.e2_staff_intake_object(text,text)'::regprocedure)")).includes('for share of a'),true,'Storage authorization shares parent lock with cleanup');

 // Shared release runtime + real SQL fences; Auth and Storage remain synthetic.
 await db.exec("create role supabase_auth_admin;create schema e2_cleanup_identity;create table e2_cleanup_identity.state(user_id uuid);");
 const servicePrincipal=randomUUID();await db.query('insert into e2_cleanup_identity.state values($1)',[servicePrincipal]);
 await db.exec(fs.readFileSync('supabase/proposals/cleanup-platform-auth/scheduler/cleanup-scope.sql','utf8'));
 await db.exec(`create function public.e2_cleanup_context()returns jsonb language sql security definer as $$select public.e2_test_cleanup_context()||'{"project_ref":"abcdefghijklmnopqrst","role":"e2_cleanup_worker_test"}'::jsonb$$;
 create function public.e2_cleanup_allowed(target uuid)returns boolean language sql security definer as $$select public.e2_test_cleanup_allowed(target)$$;
 create function public.e2_cleanup_identity_control(op text,payload jsonb)returns boolean language sql as $$select true$$;
 revoke all on function public.e2_cleanup_context(),public.e2_cleanup_allowed(uuid),public.e2_cleanup_identity_control(text,jsonb) from public,anon,authenticated;
 grant execute on function public.e2_cleanup_context(),public.e2_cleanup_allowed(uuid),public.e2_cleanup_identity_control(text,jsonb) to service_role;`);
 const partial=await fresh(3);await age(partial);
 await db.query('insert into e2_cleanup_identity.cleanup_scope values($1)',[partial.id]);
 await db.exec("update e2_cleanup_identity.cleanup_control set enabled=true,expires_at=now()+interval '1 hour'");
 const {createCleanupRuntime}=await import('../functions/e2-assisted-intake-cleanup/runtime.mjs');
 const t=Math.floor(Date.now()/1000),serviceClaims={sub:servicePrincipal,iss:'https://abcdefghijklmnopqrst.supabase.co/auth/v1',aud:'authenticated',role:'e2_cleanup_worker_test',iat:t-1,exp:t+299,session_id:randomUUID()};
 const syntheticJWT='e30.'+Buffer.from(JSON.stringify(serviceClaims)).toString('base64url')+'.test';
 let loseDeleteReply=true,physicalDeletes=0;
 const runtime=createCleanupRuntime({env:k=>({E2_CLEANUP_ENABLED:'true',E2_CLEANUP_PROJECT_REF:'abcdefghijklmnopqrst',SUPABASE_URL:'https://abcdefghijklmnopqrst.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'SYNTHETIC_SERVER_ONLY'})[k],
 createAdmin:()=>({
  auth:{getUser:async token=>{assert.equal(token,syntheticJWT);return{data:{user:{id:servicePrincipal,role:serviceClaims.role}}}}},
  rpc:async(name,args={})=>{
   await root();await db.exec('set role service_role');
   const order={e2_cleanup_context:[],e2_cleanup_allowed:['target'],e2_cleanup_identity_control:['op','payload'],e2_claim_assisted_cleanup_dispatch:['dispatch','token'],e2_claim_assisted_cleanup:[],e2_assisted_cleanup_files:['target','token'],e2_finish_assisted_cleanup_file:['target','token','file_id'],e2_finish_assisted_cleanup:['target','token','outcome']}[name];
   assert(order);try{return{data:await api(name,order.map(k=>args[k]))}}finally{await root()}
  },
  storage:{from:bucket=>({remove:async paths=>{
   assert.equal(bucket,'intake-documents');assert.equal(paths.length,1);
   const before=await present(paths[0]);await deleteFixture(paths[0]);physicalDeletes+=before;
   if(loseDeleteReply){loseDeleteReply=false;throw Error('Synthetic lost successful delete response')}
   return{data:[]};
  }})}
 })});
 const runtimeRequest=async()=>{const r=await request();const headers=new Headers(r.headers);headers.set('X-E2-Cleanup-Dispatch',headers.get('Authorization').slice(7));headers.set('Authorization','Bearer '+syntheticJWT);return new Request(r,{headers})};
 let rr=await runtime(await runtimeRequest()),rb=await rr.json();
 check(rr.status,503,'Runtime lost successful delete reply is not success');
 check(rb.outcome,'storage_failed','Runtime retains uncertain Storage outcome');
 check(await remaining(partial.id),3,'Lost reply keeps all manifests for reconciliation');
 check(await present(partial.files[0].path)+await present(partial.files[1].path)+await present(partial.files[2].path),2,'Only one synthetic object actually deleted before fault');
 await root();await assert.rejects(db.query("update public.intake_submissions set submitted_at=now() where id=$1",[partial.id]),/fenced/);passed++;
 await ready(partial);rr=await runtime(await runtimeRequest());rb=await rr.json();
 check(rr.status,200,'Runtime retry succeeds through actual SQL lease/fence');
 check(rb.complete,true,'Runtime retry completes only after all acknowledgements');
 check(await remaining(partial.id),0,'Reconciled runtime leaves no manifest orphan');
 check(await present(partial.files[0].path)+await present(partial.files[1].path)+await present(partial.files[2].path),0,'Reconciled runtime leaves no synthetic object');
 check(physicalDeletes,3,'Retry of already absent object does not count duplicate physical deletion');
 await enable(false);
 await db.close();console.log('OK '+passed+' cleanup DB/integrated assertions. PGlite synthetic Storage only; no hosted/concurrent-session claim.');
})().catch(e=>{console.error(e);process.exitCode=1});
