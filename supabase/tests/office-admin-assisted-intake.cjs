// LOCAL, synthetic PGlite regression. No hosted Auth, Storage API, CDN or browser claim.
// The storage.objects rows below are an in-memory metadata simulator, never a hosted seed.
const fs=require('node:fs');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const http=require('node:http'),https=require('node:https'),net=require('node:net');
const denyNetwork=()=>{throw Error('OFFICE ADMIN LOCAL TEST: network disabled')};
global.fetch=denyNetwork;http.request=denyNetwork;http.get=denyNetwork;https.request=denyNetwork;https.get=denyNetwork;net.connect=denyNetwork;net.createConnection=denyNetwork;
const {PGlite}=require('@electric-sql/pglite');
const dependencies=[
 '202609120001_inventory.sql','202609130002_photo_order.sql','202609130003_photo_limit_30.sql',
 '202609130004_super_admin.sql','202609130005_staff_profiles.sql','202609130006_customers.sql',
 '202609140006_saved_vehicles.sql','202609140007_customer_workspace.sql','202609140008_loan_validation.sql',
 '202609140009_loan_workflow.sql','202609140010_loan_documents.sql','202609140011_guest_intake.sql',
 '202609140012_office_admin.sql','202609220001_partner_referrals.sql','202609230001_optional_intake_vehicle.sql',
 '202610080001_case_submissions.sql','202610200006_applicant_upload_defaults.sql','20261116152527_aira_public_intake.sql',
 '202612040001_sales_assisted_intake.sql','202612040002_sales_assisted_finance_followup.sql','202612040003_assisted_draft_cleanup.sql',
 '20261207033438_finance_followup_dates.sql'
];
(async()=>{
 const db=new PGlite();let passed=0;const checks=[];
 const check=(actual,expected,label)=>{assert.deepEqual(actual,expected,label);passed++;checks.push(label)};
 const reject=async(fn,label,pattern)=>{await assert.rejects(fn,pattern,label);passed++;checks.push(label)};
 const rows=async(sql,args=[]) => (await db.query(sql,args)).rows;
 const row=async(sql,args=[]) => (await rows(sql,args))[0];
 const scalar=async(sql,args=[])=>Object.values(await row(sql,args))[0];
 try{
  await db.exec(`create role anon;create role authenticated;create role service_role bypassrls;
   create schema auth;create schema storage;
   create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);
   create table auth.sessions(id uuid primary key,user_id uuid,not_after timestamptz);
   create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
   create function auth.jwt() returns jsonb language sql stable as $$select current_setting('request.jwt.claims',true)::jsonb$$;
   create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
   create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text,metadata jsonb,last_accessed_at timestamptz,version text,updated_at timestamptz,unique(bucket_id,name));
   alter table storage.objects enable row level security;
   grant usage on schema public,auth,storage to anon,authenticated,service_role;
   grant select,insert,update,delete on storage.objects to anon,authenticated;
   grant select,delete on storage.objects to service_role;
   grant execute on function auth.uid(),auth.jwt() to anon,authenticated;
   create function storage.allow_any_operation(ops text[]) returns boolean language sql stable as $$select coalesce(current_setting('test.storage.operation',true)=any(ops),false)$$;
   alter default privileges in schema public grant execute on functions to anon,authenticated;`);
  check(dependencies.some(n=>n.includes('permanent_staff_intake_links')),false,'Denied permanent-link migration excluded from replay');
  for(const name of dependencies){
   let sql=fs.readFileSync('supabase/migrations/'+name,'utf8');
   if(name==='20261116152527_aira_public_intake.sql'){
    const start=sql.indexOf('-- Retain the previously distributed URL'),end=sql.indexOf('create function public.e2_intake_stamp_source()');
    assert(start>0&&end>start&&sql.slice(start,end).includes("raise exception 'Expected generic AIRA invitation is missing'"));
    sql=sql.slice(0,start)+'-- LOCAL ONLY: historical production invitation conversion omitted.\n'+sql.slice(end);
   }
   assert(!/cron\s*\.\s*(schedule|unschedule)|create\s+extension|vault\s*\./i.test(sql),'No scheduler, extension or secret setup: '+name);
   assert(!/gkppiuuwsecojcnvkzjl|2700f7df-7787-4a18-b1bb-eaba47882537/.test(sql),'No production target or seed: '+name);
   if(!name.endsWith('_assisted_draft_cleanup.sql'))assert(!/net\s*\.\s*http|http_(get|post)/i.test(sql),'No network function: '+name);
   await db.exec(sql);
  }
  const originalGuestHelper=await scalar("select pg_get_functiondef('public.e2_intake_active_staff()'::regprocedure)");
  check(await scalar("select count(*)::int from pg_namespace where nspname in ('cron','net','vault')"),0,'No cron/network/secret extensions installed');
  check(await row('select enabled,endpoint from public.assisted_cleanup_config'),{enabled:false,endpoint:null},'Cleanup remains disabled and unconfigured');
  const roles={owner:'super_admin',officeA:'office_admin',officeB:'office_admin',officeC:'office_admin',salesA:'sales',salesB:'sales',coordinator:'office_admin',customer:null,member:null,partner:null};
  const ids={},sessions={};
  for(const [label,role] of Object.entries(roles)){
   ids[label]=randomUUID();sessions[label]=randomUUID();
   await db.query('insert into auth.users values($1,$2,now())',[ids[label],label+'@example.test']);
   await db.query('insert into auth.sessions values($1,$2,null)',[sessions[label],ids[label]]);
   if(role){await db.query('insert into public.staff_memberships(user_id,role,active) values($1,$2,true)',[ids[label],role]);await db.query("insert into public.staff_profiles(user_id,display_name,whatsapp,is_public) values($1,$2,'60100000000',true)",[ids[label],'FICTIONAL '+label+' / different branch label']);}
  }
  await db.query("insert into public.e2_partners(user_id,display_name,code,commission_cents) values($1,'FICTIONAL Partner','OFFICETESTPARTNER',1)",[ids.partner]);
  const root=async()=>{await db.exec('reset role');await db.query("select set_config('request.jwt.claim.sub','',false)")};
  const as=async label=>{await root();await db.query("select set_config('request.jwt.claim.sub',$1,false)",[ids[label]||'']);await db.query("select set_config('request.jwt.claims',$1,false)",[JSON.stringify({sub:ids[label],role:label?'authenticated':'anon',session_id:sessions[label]})]);await db.exec('set role '+(label?'authenticated':'anon'))};
  const car=await scalar("insert into public.vehicles(plate,brand,model,variant,year,engine_litres,transmission,fuel_type,price) values('SYNTHOFF','Synthetic','Car','Auto',2020,1.5,'Auto','PETROL',50000) returning id");
  const photo=randomUUID();await db.query("insert into storage.objects(bucket_id,name) values('vehicle-photos',$1)",[car+'/'+photo+'.webp']);await db.query('insert into public.vehicle_photos(id,vehicle_id,path,position) values($1,$2,$3,0)',[photo,car,car+'/'+photo+'.webp']);await db.query("update public.vehicles set publication='published' where id=$1",[car]);
  const {sections}=await import('../../loan-fields.js');
  const valid={};for(const [key,,sub,type,required] of sections({guarantor:'Not requested'}).flat())if(required)valid[key]=Array.isArray(type)?type[0]:type==='email'?'synthetic@example.test':type==='tel'?'60100000000':type==='year'?'2020':type==='number'?'2':'Synthetic information';
  valid.guarantor='Not requested';valid.deposit='5000';valid.name='FICTIONAL Office Customer';
  const begin=(id=randomUUID(),consent=true)=>scalar('select public.e2_staff_intake_begin($1,$2,$3,$4)',[id,car,'worker',consent]);
  const action=(id,operation,payload={})=>scalar('select public.e2_staff_intake_action($1,$2,$3)',[id,operation,JSON.stringify(payload)]);
  const drafts=()=>scalar('select public.e2_staff_intake_drafts()');
  const resolve=(id,kind='intake')=>scalar('select public.e2_resolve_document_download($1,$2)',[kind,id]);
  const direct=(path,bucket='intake-documents')=>scalar('select count(*)::int from storage.objects where bucket_id=$1 and name=$2',[bucket,path]);
  const syntheticObject=(path,bucket='intake-documents')=>db.query('insert into storage.objects(bucket_id,name,metadata) values($1,$2,$3)',[bucket,path,JSON.stringify({size:123,mimetype:'application/pdf'})]);
  const prepare=(id,file=randomUUID(),category='ic_front',months=[])=>action(id,'prepare',{file_id:file,category,filename:'FICTIONAL.pdf',mime:'application/pdf',bytes:123,months});
  const upload=async(id,category='ic_front',months=[])=>{const file=randomUUID(),planned=await prepare(id,file,category,months);await syntheticObject(planned.path);await action(id,'finish',{file_id:file});return {file,path:planned.path}};
  const submit=async id=>{const state=await action(id,'read');return action(id,'submit',{revision:state.revision,details:valid,accurate:true,contacts:true})};
  await as('officeA');await reject(()=>begin(),'Baseline Office Admin cannot originate',/Active sales staff/);
  await root();await db.exec(fs.readFileSync('supabase/migrations/20261207074744_office_admin_assisted_intake.sql','utf8'));await db.exec(fs.readFileSync('supabase/proposals/document-download-boundary.sql','utf8'));
  check(await scalar("select pg_get_functiondef('public.e2_intake_active_staff()'::regprocedure)"),originalGuestHelper,'Shared public invitation role helper byte-for-byte unchanged');
  for(const role of ['anon','authenticated','service_role']){
   check(await scalar("select has_schema_privilege($1,'e2_assisted_private','usage')",[role]),false,role+' cannot access new private schema');
   for(const sig of ['e2_assisted_private.active_staff()','e2_assisted_private.owns_submission(uuid)'])check(await scalar('select has_function_privilege($1,$2,\'execute\')',[role,sig]),false,role+' cannot directly execute '+sig);
  }
  for(const label of [null,'customer','member','partner']){await as(label);await reject(()=>begin(),(label||'anonymous')+' cannot originate staff intake');if(label)check(await drafts(),[],label+' sees no staff drafts')}
  await as('officeA');await reject(()=>begin(randomUUID(),false),'Office Admin still needs customer consent',/permission/);
  const app=randomUUID();check(await begin(app),app,'Office Admin creates private assisted draft');check(await begin(app),app,'Repeated begin remains idempotent');
  check((await drafts()).map(d=>d.id),[app],'Owner can list own draft');
  check((await action(app,'save',{revision:1,details:{name:'FICTIONAL partial'}})).revision,2,'Owner can save incomplete draft');
  check((await action(app,'read')).details.name,'FICTIONAL partial','Owner resumes saved draft');
  await reject(()=>action(app,'save',{revision:1,details:{name:'stale'}}),'Stale revision rejected',/changed/);
  check(await scalar('select public.e2_finance_is_dispatcher()'),false,'Origination does not grant global coordinator capability');
  check(await scalar('select public.e2_is_admin()'),false,'Origination does not grant inventory Admin');
  check(await scalar('select public.e2_intake_active_staff()'),false,'Office Admin still cannot use guest-invitation staff gate');
  await reject(()=>scalar('select public.e2_create_intake_link($1)',[car]),'Office Admin cannot create public invitation',/Staff sign in/);
  await reject(()=>scalar('select public.e2_configure_finance_dispatcher($1,true,null)',[ids.officeA]),'Office Admin cannot grant coordinator capability');
  const file=randomUUID(),path=app+'/'+file;
  await reject(()=>syntheticObject(path),'Unreserved synthetic upload denied',/row-level security/);
  check((await prepare(app,file)).path,path,'Office Admin reserves own attachment');
  await reject(()=>submit(app),'Pending upload prevents application record',/incomplete uploads/);
  for(const label of ['officeB','officeC','salesA','customer','member','partner','owner']){
   await as(label);check(await drafts(),[],label+' cannot list another owner draft');await reject(()=>action(app,'read'),label+' cannot read owner draft');
   check(await resolve(file),null,label+' cannot resolve owner draft attachment');check(await direct(path),0,label+' cannot read direct Storage path');
  }
  await as('officeB');const other=await begin();check((await drafts()).map(d=>d.id),[other],'Second Office Admin has separate own draft');await reject(()=>prepare(app), 'Second Office Admin cannot reserve on first draft');
  await as('officeA');await syntheticObject(path);check(await resolve(file),null,'Incomplete synthetic object not downloadable');await action(app,'finish',{file_id:file});await action(app,'finish',{file_id:file});
  check((await resolve(file)).id,file,'Owner draft attachment resolves through broker');check(await direct(path),0,'Owner cannot bypass broker through direct Storage');
  check((await rows('delete from storage.objects where name=$1 returning id',[path])).length,0,'Ready owner file cannot be directly deleted');
  await root();await db.query('update public.staff_memberships set active=false where user_id=$1',[ids.officeA]);await as('officeA');
  await reject(()=>action(app,'read'),'Deactivation revokes draft RPC');check(await resolve(file),null,'Deactivation revokes broker without changing session');check(await direct(path),0,'Deactivation keeps direct Storage denied');
  await root();await db.query("update public.staff_memberships set active=true,role='customer' where user_id=$1",[ids.officeA]);await as('officeA');
  await reject(()=>begin(),'Role demotion revokes new draft');await reject(()=>action(app,'read'),'Role demotion revokes draft RPC');check(await resolve(file),null,'Role demotion revokes broker');
  await root();await db.query("update public.staff_memberships set role='office_admin' where user_id=$1",[ids.officeA]);await db.query("update auth.sessions set not_after=now()-interval '1 second' where user_id=$1",[ids.officeA]);await as('officeA');check(await resolve(file),null,'Expired session refuses download');
  await root();await db.query('update auth.sessions set not_after=null where user_id=$1',[ids.officeA]);await as('officeA');check((await resolve(file)).id,file,'Restored valid session retains scoped owner read');
  check((await submit(app)).reference,app,'Office owner records application');check((await submit(app)).reference,app,'Repeat submit remains idempotent');check(await drafts(),[],'Submitted source leaves draft list');
  check(await row('select source,status,salesperson,office_admin from public.intake_submissions where id=$1',[app]),{source:'sales_assisted',status:'Received by Salesman',salesperson:ids.officeA,office_admin:null},'Submission preserves originator and no implicit loan-admin assignment');
  await reject(()=>action(app,'remove',{file_id:file}),'Submitted ready file cannot be removed',/already been submitted/);
  await root();check(await scalar('select count(*)::int from auth.users'),Object.keys(roles).length,'No customer registration created');
  await as('owner');await scalar('select public.e2_configure_finance_dispatcher($1,true,null)',[ids.coordinator]);
  await as('coordinator');check(await resolve(file),null,'Coordinator cannot read assisted source before handover');
  await as('officeA');let c=await row("select * from public.e2_open_finance_case('intake',$1)",[app]);const caseId=c.id;
  check(c.salesperson,ids.officeA,'Office owner starts own finance case');check((await row("select * from public.e2_open_finance_case('intake',$1)",[app])).id,caseId,'Case creation idempotent');
  const getCase=()=>row('select * from public.finance_cases where id=$1',[caseId]);
  const review=async(items=[])=>row('select * from public.e2_review_finance_case($1,$2,true,true,$3,$4)',[caseId,(await getCase()).revision,items,'FICTIONAL owner checked details and document completeness.']);
  for(const label of ['officeB','officeC','salesA','customer','partner','coordinator']){await as(label);check(await scalar('select count(*)::int from public.finance_cases where id=$1',[caseId]),0,label+' cannot see unhanded case');await reject(()=>row("select * from public.e2_open_finance_case('intake',$1)",[app]),label+' cannot open unhanded case')}
  await as('officeA');check(await scalar('select public.e2_staff_intake_supplement_open($1)',[app]),false,'Supplement initially closed');
  c=await review(['FICTIONAL missing files']);check(c.review_state,'needs_information','Office owner can review own incomplete case');check(await scalar('select public.e2_staff_intake_supplement_open($1)',[app]),true,'Recorded missing items open owner supplement');
  await reject(()=>action(app,'remove',{file_id:file}),'Supplement retains original ready file',/retained/);
  const months=(await rows("select to_char(current_date-n*interval '1 month','YYYY-MM') m from generate_series(1,3) n")).map(x=>x.m);
  for(const category of ['ic_back','driving_license','epf','payslip','bank_statement'])await upload(app,category,['payslip','bank_statement'].includes(category)?months:[]);
  c=await review();check(c.review_state,'complete','Office owner completes own source review');check(await scalar('select public.e2_staff_intake_supplement_open($1)',[app]),false,'Complete review closes supplement');
  await reject(()=>row('select * from public.e2_assign_finance_admin($1,$2,$3,$4)',[caseId,ids.officeB,'FICTIONAL attempt',c.revision]),'Office originator cannot assign Loan Admin');
  c=await row('select * from public.e2_handoff_finance_case($1,$2,$3,$4)',[caseId,ids.coordinator,'FICTIONAL complete handover',c.revision]);check(c.office_admin,null,'Handover requires separate assigned Loan Admin');
  await as('coordinator');check((await resolve(file)).id,file,'Coordinator gains handed-over source access');
  c=await row('select * from public.e2_assign_finance_admin($1,$2,$3,$4)',[caseId,ids.officeB,'FICTIONAL assignment to Office B',c.revision]);
  await as('officeB');check((await resolve(file)).id,file,'Assigned Office Admin gains broker access');check(await direct(path),0,'Assigned Office Admin still cannot read direct Storage');
  await as('officeC');check(await resolve(file),null,'Unassigned Office Admin remains denied after handover');
  await as('owner');const bank=await row('select * from public.e2_save_finance_institution(null,$1,null)',[JSON.stringify({name:'FICTIONAL BANK',kind:'bank',portal_url:'https://finance.example.com/apply',required_documents:['FICTIONAL identity review'],active:true})]);
  const bankDraft=()=>row('select * from public.e2_save_finance_application($1,null,$2,null)',[caseId,JSON.stringify({institution_id:bank.id,assignee:ids.officeB,channel:'portal',attachment_ids:[file],missing_documents:[],note:'FICTIONAL draft only'})]);
  await as('officeA');await reject(bankDraft,'Originator does not inherit assigned Loan Admin processing',/Assigned Office Admin/);
  await as('coordinator');await reject(bankDraft,'Coordinator does not inherit Loan Admin processing',/Assigned Office Admin/);
  await as('officeB');let lender=await bankDraft();check(lender.status,'draft','Assigned Office Admin can prepare internal lender record');
  lender=await row('select * from public.e2_review_finance_application($1,$2,$3)',[lender.id,lender.revision,'FICTIONAL documents and destination reviewed.']);
  lender=await row('select * from public.e2_record_finance_submission($1,$2,now(),$3,$4)',[lender.id,lender.revision,'FICTIONAL-ONLY','FICTIONAL database record; no bank contacted.']);
  lender=await row('select * from public.e2_record_finance_outcome($1,$2,$3,$4,null,null,null,$5)',[lender.id,lender.revision,'needs_information',['FICTIONAL updated statement'],'FICTIONAL lender request record.']);
  await as('officeA');check(await scalar('select public.e2_staff_intake_supplement_open($1)',[app]),true,'Lender request reopens Office owner supplement');await upload(app,'payslip',months);c=await getCase();check(c.review_state,'pending','Supplement invalidates completeness for fresh review');c=await review();
  await as('coordinator');c=await row('select * from public.e2_assign_finance_admin($1,$2,$3,$4)',[caseId,ids.officeC,'FICTIONAL reassignment',c.revision]);
  await as('officeB');check(await resolve(file),null,'Old assignee loses broker read with same session');await reject(bankDraft,'Old assignee loses lender mutation');
  await as('officeC');check((await resolve(file)).id,file,'New assignee gains broker read');
  await as('officeA');check((await resolve(file)).id,file,'Originator retains own assisted source after assignment change');check(await scalar('select public.e2_finance_is_dispatcher()'),false,'Assignment changes do not grant originator global access');
  // Cross-source controls: no invitation, AIRA, legacy-loan or global permission expansion.
  await root();
  const controls={};
  for(const source of ['staff','aira']){
   const link=await scalar('insert into public.intake_links(salesperson,source,vehicle_id) values($1,$2,$3) returning id',[ids.salesA,source,car]);
   const id=randomUUID(),f=randomUUID();await db.query("insert into public.intake_submissions(id,link_id,write_hash,vehicle_id,salesperson,vehicle_summary,details,applicant_type,status,submitted_at) values($1,$2,'synthetic'::bytea,$3,$4,'{\"price\":50000}',$5,'worker','Received by Salesman',now())",[id,link,car,ids.salesA,JSON.stringify(valid)]);
   await db.query("insert into public.intake_files(id,submission_id,category,filename,mime_type,byte_size,path,state) values($1,$2,'ic_front','FICTIONAL-control.pdf','application/pdf',123,$3,'ready')",[f,id,id+'/'+f]);await syntheticObject(id+'/'+f);controls[source]={link,id,file:f};
  }
  const loan=await scalar("insert into public.loan_applications(customer_id,vehicle_id,assigned_sales,vehicle_summary,details,applicant_type,status,submitted_at) values($1,$2,$3,'{\"price\":50000}',$4,'worker','Submitted to E2',now()) returning id",[ids.customer,car,ids.salesA,JSON.stringify(valid)]);
  const officeLoan=await scalar("insert into public.loan_applications(customer_id,vehicle_id,assigned_sales,vehicle_summary,details,applicant_type,status,submitted_at) values($1,$2,$3,'{\"price\":50000}',$4,'worker','Submitted to E2',now()) returning id",[ids.member,car,ids.officeA,JSON.stringify(valid)]);
  const loanFile=randomUUID();await db.query("insert into public.loan_documents(id,application_id,category,filename,mime_type,byte_size,path,state) values($1,$2,'ic_front','FICTIONAL-loan.pdf','application/pdf',123,$3,'ready')",[loanFile,loan,loan+'/'+loanFile]);await syntheticObject(loan+'/'+loanFile,'loan-documents');
  check((await scalar("select public.e2_intake_public_entry('aira')")).invite,controls.aira.link,'AIRA entry still resolves only synthetic control invitation');
  for(const label of ['salesA','customer','coordinator']){await as(label);check((await resolve(loanFile,'loan')).id,loanFile,label+' retains existing registered-loan document access')}
  for(const label of ['officeA','officeB','officeC','partner']){
   await as(label);for(const source of ['staff','aira']){check(await resolve(controls[source].file),null,label+' gets no unrelated '+source+' documents');await reject(()=>row("select * from public.e2_open_finance_case('intake',$1)",[controls[source].id]),label+' cannot open unrelated '+source+' case')}
   check(await resolve(loanFile,'loan'),null,label+' gets no unrelated registered-loan documents');
  }
  await as('officeA');await reject(()=>row("select * from public.e2_open_finance_case('loan',$1)",[officeLoan]),'Legacy Office-assigned registered loan still requires Salesman for tracking',/active Salesman/);
  for(const label of ['salesA','coordinator']){await as(label);for(const source of ['staff','aira'])check((await resolve(controls[source].file)).id,controls[source].file,label+' keeps existing '+source+' control access')}
  await as('salesA');const salesDraft=await begin();check((await action(salesDraft,'read')).id,salesDraft,'Existing Sales assisted origination unchanged');const invitation=await row('select * from public.e2_create_intake_link($1)',[car]);check(!!invitation.id,true,'Existing Sales public invitations still work');
  await root();check(await scalar("select pg_get_expr(adbin,adrelid) like '%14 days%' from pg_attrdef where adrelid='public.intake_links'::regclass and adnum=(select attnum from pg_attribute where attrelid='public.intake_links'::regclass and attname='expires_at')"),true,'14-day invitation expiry retained');
  await db.exec('set role service_role');check(await direct(controls.aira.id+'/'+controls.aira.file),1,'AIRA service-only object authority unchanged');await root();
  // Expiry and persistent cleanup fence retain their original semantics.
  await as('officeA');const expired=await begin(),expiredFile=await upload(expired);await root();
  await db.query("update public.intake_submissions set created_at=now()-interval '10 days',expires_at=now()-interval '2 days' where id=$1",[expired]);
  check(await scalar('select public.e2_assisted_cleanup_eligible($1)',[expired]),true,'Expired Office draft enters existing cleanup eligibility');
  check(await scalar('select public.e2_assisted_cleanup_eligible($1)',[app]),false,'Submitted and handed case excluded from cleanup');
  await as('officeA');await reject(()=>action(expired,'read'),'Expired Office draft cannot resume',/expired/);check(await resolve(expiredFile.file),null,'Expired Office attachment cannot resolve');await reject(()=>prepare(expired),'Expired Office draft cannot reserve new file',/expired/);
  await root();await db.query('update public.intake_submissions set assisted_cleanup_started_at=now() where id=$1',[expired]);await as('officeA');check(await scalar("select public.e2_staff_intake_object($1,'ready')",[expiredFile.path]),false,'Cleanup fence denies Office object access');check(await resolve(expiredFile.file),null,'Cleanup fence denies broker');
  await root();await reject(()=>db.query("update public.intake_submissions set expires_at=now()+interval '1 day' where id=$1",[expired]),'Cleanup fence cannot be removed by extending expiry',/fenced/);
  const graceId=randomUUID();await as('officeA');await begin(graceId);await root();await db.query("update public.intake_submissions set created_at=now()-interval '10 days',expires_at=now()-interval '1 hour' where id=$1",[graceId]);check(await scalar('select public.e2_assisted_cleanup_eligible($1)',[graceId]),false,'24-hour cleanup grace retained');
  await as('officeA');const rollbackDraft=await begin(),rollbackFile=await upload(rollbackDraft);await root();
  const snapshot=()=>scalar("select jsonb_build_object('sources',(select jsonb_agg(to_jsonb(s) order by id) from public.intake_submissions s),'files',(select jsonb_agg(to_jsonb(f) order by id) from public.intake_files f),'cases',(select jsonb_agg(to_jsonb(c) order by id) from public.finance_cases c),'objects',(select jsonb_agg(to_jsonb(o) order by id) from storage.objects o))");
  const before=await snapshot();await db.exec(fs.readFileSync('supabase/proposals/office-admin-assisted-intake-rollback.sql','utf8'));check(await snapshot(),before,'Rollback preserves every synthetic source/file/case/object byte');
  check(await scalar("select count(*)::int from pg_namespace where nspname='e2_assisted_private'"),0,'Rollback removes private capability helpers');
  await as('officeA');await reject(()=>begin(),'Rollback revokes Office origination',/Active sales staff/);await reject(()=>action(rollbackDraft,'read'),'Rollback revokes Office draft RPC');check(await resolve(rollbackFile.file),null,'Rollback revokes Office draft broker read');check(await resolve(file),null,'Rollback revokes unassigned originator case read');
  await as('officeC');check((await resolve(file)).id,file,'Rollback preserves currently assigned Office case read');
  lender=await row('select * from public.finance_applications where id=$1',[lender.id]);lender=await row('select * from public.e2_record_finance_outcome($1,$2,$3,$4,null,null,null,$5)',[lender.id,lender.revision,'under_review',[],'FICTIONAL assigned-admin follow-up after rollback.']);check(lender.status,'under_review','Rollback preserves assigned Office processing');
  await as('salesA');check(!!await begin(),true,'Rollback preserves existing Sales origination');await root();
  check(await row('select enabled,endpoint from public.assisted_cleanup_config'),{enabled:false,endpoint:null},'Test leaves cleanup disabled/unconfigured');
  check(await scalar("select pg_get_functiondef('public.e2_intake_active_staff()'::regprocedure)"),originalGuestHelper,'Guest invitation helper remains unchanged after rollback');
  console.log(JSON.stringify({passed,local_only:true,dependencies:dependencies.length,permanent_link_migration_replayed:false,checks:process.env.E2_TEST_VERBOSE==='1'?checks:undefined,limitations:['PGlite identity/session and Storage metadata simulation only','No hosted Auth/Storage/CDN or browser acceptance','No real concurrent transactions','Branch labels do not represent a branch ACL']},null,2));
 }finally{await db.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
