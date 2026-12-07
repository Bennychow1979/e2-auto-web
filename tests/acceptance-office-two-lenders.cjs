// LOCAL synthetic acceptance: one fictional Office Admin assisted case through
// draft -> upload -> submit -> Salesman review -> handover -> coordinator assignment
// -> two independent lender applications with separately saved progress.
// PGlite only. Network is disabled. No hosted Auth/Storage, no real customer,
// no bank contacted, no production project referenced.
const fs=require('node:fs');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const http=require('node:http'),https=require('node:https'),net=require('node:net');
const denyNetwork=()=>{throw Error('TWO-LENDER LOCAL ACCEPTANCE: network disabled')};
global.fetch=denyNetwork;http.request=denyNetwork;http.get=denyNetwork;https.request=denyNetwork;https.get=denyNetwork;net.connect=denyNetwork;net.createConnection=denyNetwork;
const {PGlite}=require('@electric-sql/pglite');
const migrations=[
 '202609120001_inventory.sql','202609130002_photo_order.sql','202609130003_photo_limit_30.sql',
 '202609130004_super_admin.sql','202609130005_staff_profiles.sql','202609130006_customers.sql',
 '202609140006_saved_vehicles.sql','202609140007_customer_workspace.sql','202609140008_loan_validation.sql',
 '202609140009_loan_workflow.sql','202609140010_loan_documents.sql','202609140011_guest_intake.sql',
 '202609140012_office_admin.sql','202609220001_partner_referrals.sql','202609230001_optional_intake_vehicle.sql',
 '202610080001_case_submissions.sql','202610200006_applicant_upload_defaults.sql','20261116152527_aira_public_intake.sql',
 '202612040001_sales_assisted_intake.sql','202612040002_sales_assisted_finance_followup.sql','202612040003_assisted_draft_cleanup.sql',
 '20261207033438_finance_followup_dates.sql','20261207074744_office_admin_assisted_intake.sql'
];
(async()=>{
 const db=new PGlite();const steps=[];let passed=0;
 const check=(actual,expected,label)=>{assert.deepEqual(actual,expected,label);passed++;steps.push(label)};
 const reject=async(fn,label,pattern)=>{await assert.rejects(fn,pattern,label);passed++;steps.push(label)};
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
  for(const name of migrations){
   let sql=fs.readFileSync('supabase/migrations/'+name,'utf8');
   if(name==='20261116152527_aira_public_intake.sql'){
    const start=sql.indexOf('-- Retain the previously distributed URL'),end=sql.indexOf('create function public.e2_intake_stamp_source()');
    assert(start>0&&end>start);sql=sql.slice(0,start)+'-- LOCAL ONLY: historical invitation conversion omitted.\n'+sql.slice(end);
   }
   assert(!/gkppiuuwsecojcnvkzjl/.test(sql),'No production target: '+name);
   await db.exec(sql);
  }
  await db.exec(fs.readFileSync('supabase/proposals/document-download-boundary.sql','utf8'));
  const roles={owner:'super_admin',office:'office_admin',coordinator:'office_admin',loanAdmin:'office_admin',otherOffice:'office_admin'};
  const ids={},sessions={};
  for(const [label,role] of Object.entries(roles)){
   ids[label]=randomUUID();sessions[label]=randomUUID();
   await db.query('insert into auth.users values($1,$2,now())',[ids[label],label+'@example.test']);
   await db.query('insert into auth.sessions values($1,$2,null)',[sessions[label],ids[label]]);
   await db.query('insert into public.staff_memberships(user_id,role,active) values($1,$2,true)',[ids[label],role]);
   await db.query("insert into public.staff_profiles(user_id,display_name,whatsapp,is_public) values($1,$2,'60100000000',true)",[ids[label],'FICTIONAL '+label]);
  }
  const root=async()=>{await db.exec('reset role');await db.query("select set_config('request.jwt.claim.sub','',false)")};
  const as=async label=>{await root();await db.query("select set_config('request.jwt.claim.sub',$1,false)",[ids[label]]);await db.query("select set_config('request.jwt.claims',$1,false)",[JSON.stringify({sub:ids[label],role:'authenticated',session_id:sessions[label]})]);await db.exec('set role authenticated')};
  const car=await scalar("insert into public.vehicles(plate,brand,model,variant,year,engine_litres,transmission,fuel_type,price) values('FAKE2LND','Synthetic','Sedan','Auto',2021,1.5,'Auto','PETROL',60000) returning id");
  const photo=randomUUID();await db.query("insert into storage.objects(bucket_id,name) values('vehicle-photos',$1)",[car+'/'+photo+'.webp']);await db.query('insert into public.vehicle_photos(id,vehicle_id,path,position) values($1,$2,$3,0)',[photo,car,car+'/'+photo+'.webp']);await db.query("update public.vehicles set publication='published' where id=$1",[car]);
  const {sections}=await import('../loan-fields.js');
  const valid={};for(const [key,,,type,required] of sections({guarantor:'Not requested'}).flat())if(required)valid[key]=Array.isArray(type)?type[0]:type==='email'?'fictional@example.test':type==='tel'?'60100000000':type==='year'?'2020':type==='number'?'2':'FICTIONAL information';
  valid.guarantor='Not requested';valid.deposit='6000';valid.name='FICTIONAL Two-Lender Customer';
  const action=(id,operation,payload={})=>scalar('select public.e2_staff_intake_action($1,$2,$3)',[id,operation,JSON.stringify(payload)]);
  const upload=async(id,category,months=[])=>{const file=randomUUID(),planned=await action(id,'prepare',{file_id:file,category,filename:'FICTIONAL-'+category+'.pdf',mime:'application/pdf',bytes:321,months});await db.query('insert into storage.objects(bucket_id,name,metadata) values($1,$2,$3)',['intake-documents',planned.path,JSON.stringify({size:321,mimetype:'application/pdf'})]);await action(id,'finish',{file_id:file});return file};
  const months=(await rows("select to_char(current_date-n*interval '1 month','YYYY-MM') m from generate_series(1,3) n")).map(x=>x.m);

  // 1. Draft
  await as('office');const app=randomUUID();
  check(await scalar('select public.e2_staff_intake_begin($1,$2,$3,$4)',[app,car,'worker',true]),app,'1 Office Admin creates assisted draft');
  check((await action(app,'save',{revision:1,details:{name:'FICTIONAL partial'}})).revision,2,'1 Office Admin saves partial draft');
  // 2. Upload
  const files={};
  for(const category of ['ic_front','ic_back','driving_license','epf','payslip','bank_statement'])files[category]=await upload(app,category,['payslip','bank_statement'].includes(category)?months:[]);
  const draft=await action(app,'read');
  check(draft.files.filter(f=>f.state==='ready').length,6,'2 Six fictional documents uploaded and ready');
  check((await action(app,'submit',{revision:draft.revision,details:valid,accurate:true,contacts:true})).reference,app,'2 Office Admin submits the assisted application');
  // 3. Review + handover
  let c=await row("select * from public.e2_open_finance_case('intake',$1)",[app]);const caseId=c.id;
  c=await row('select * from public.e2_review_finance_case($1,$2,true,true,$3,$4)',[caseId,c.revision,[],'FICTIONAL originator checked details and documents.']);
  check(c.review_state,'complete','3 Originator completes Salesman review');
  await as('owner');await scalar('select public.e2_configure_finance_dispatcher($1,true,null)',[ids.coordinator]);
  await as('office');c=await row('select * from public.e2_handoff_finance_case($1,$2,$3,$4)',[caseId,ids.coordinator,'FICTIONAL complete handover',c.revision]);
  check([!!c.handed_at,c.coordinator,c.office_admin],[true,ids.coordinator,null],'3 Handover reaches coordinator without implicit Loan Admin');
  // 4. Assignment
  await as('coordinator');c=await row('select * from public.e2_assign_finance_admin($1,$2,$3,$4)',[caseId,ids.loanAdmin,'FICTIONAL assignment',c.revision]);
  check(c.office_admin,ids.loanAdmin,'4 Coordinator assigns the Loan Admin');
  // 5. Two lenders
  await as('owner');
  const bankA=await row('select * from public.e2_save_finance_institution(null,$1,null)',[JSON.stringify({name:'FICTIONAL BANK A',kind:'bank',portal_url:'https://bank-a.example.com/apply',required_documents:['FICTIONAL IC'],active:true})]);
  const bankB=await row('select * from public.e2_save_finance_institution(null,$1,null)',[JSON.stringify({name:'FICTIONAL CREDIT B',kind:'credit_company',email_to:'credit-b@example.com',required_documents:['FICTIONAL payslip'],active:true})]);
  await as('loanAdmin');
  const save=(target,application,payload)=>row('select * from public.e2_save_finance_application($1,$2,$3,$4)',[target,application?.id||null,JSON.stringify(payload),application?.revision||null]);
  const all=Object.values(files);
  let a=await save(caseId,null,{institution_id:bankA.id,assignee:ids.loanAdmin,channel:'portal',attachment_ids:all,missing_documents:[],note:'FICTIONAL portal draft'});
  let b=await save(caseId,null,{institution_id:bankB.id,assignee:ids.loanAdmin,channel:'email',email_subject:'FICTIONAL application',email_body:'FICTIONAL body, not sent.',attachment_ids:[files.ic_front,files.payslip],missing_documents:[],note:'FICTIONAL email draft'});
  check([a.status,b.status,a.institution_id,b.institution_id],['draft','draft',bankA.id,bankB.id],'5 Two separate lender drafts created');
  const aBefore=a;a=await save(caseId,a,{institution_id:bankA.id,assignee:ids.loanAdmin,channel:'portal',attachment_ids:all,missing_documents:[],note:'FICTIONAL portal draft edited'});
  check(a.revision,aBefore.revision+1,'5 Bank A draft edit saves independently');
  await reject(()=>save(caseId,aBefore,{institution_id:bankA.id,assignee:ids.loanAdmin,channel:'portal',attachment_ids:all,missing_documents:[],note:'stale tab'}),'5 Stale Bank A tab cannot overwrite',/changed/);
  check((await row('select note,revision from public.finance_applications where id=$1',[b.id])),{note:'FICTIONAL email draft',revision:b.revision},'5 Bank B untouched by Bank A edits');
  const review=x=>row('select * from public.e2_review_finance_application($1,$2,$3)',[x.id,x.revision,'FICTIONAL destination and documents reviewed.']);
  const submitted=(x,ref)=>row('select * from public.e2_record_finance_submission($1,$2,now(),$3,$4)',[x.id,x.revision,ref,'FICTIONAL record only; no lender contacted.']);
  const outcome=(x,status,missing=[],offer=[null,null,null])=>row('select * from public.e2_record_finance_outcome($1,$2,$3,$4,$5,$6,$7,$8)',[x.id,x.revision,status,missing,...offer,'FICTIONAL lender response record.']);
  a=await submitted(await review(a),'FAKE-A-001');b=await submitted(await review(b),'FAKE-B-001');
  check([a.status,b.status],['submitted','submitted'],'5 Both lender submissions recorded (database only)');
  a=await outcome(a,'under_review');a=await outcome(a,'needs_information',['FICTIONAL latest EPF']);
  b=await outcome(b,'approved',[],[55000,3.1,84]);
  check([a.status,a.missing_documents,a.offer_amount],['needs_information',['FICTIONAL latest EPF'],null],'5 Bank A progress saved: needs information');
  check([b.status,Number(b.offer_amount),Number(b.offer_rate),b.offer_tenure_months],['approved',55000,3.1,84],'5 Bank B progress saved: approved with offer');
  const followDate=await scalar("select to_char((now() at time zone 'Asia/Kuala_Lumpur')::date+3,'YYYY-MM-DD')");
  a=await row('select * from public.e2_save_finance_followup($1,$2,$3,$4::date,$5)',[a.id,a.revision,'schedule',followDate,'FICTIONAL chase latest EPF']);
  check(a.next_followup_on!=null,true,'5 Bank A follow-up date saved');
  const ws=await scalar('select public.e2_finance_workspace($1)',[caseId]);
  check(ws.applications.map(x=>[x.institution_name,x.status]),[['FICTIONAL BANK A','needs_information'],['FICTIONAL CREDIT B','approved']],'6 Workspace shows both lenders with their own status');
  const eventsFor=id=>ws.history.filter(e=>e.application_id===id).map(e=>e.event).sort();
  check(eventsFor(a.id).includes('financier_needs_information')&&!eventsFor(a.id).includes('financier_approved'),true,'6 Bank A history holds only Bank A events');
  check(eventsFor(b.id).includes('financier_approved')&&!eventsFor(b.id).includes('financier_needs_information'),true,'6 Bank B history holds only Bank B events');
  for(const label of ['otherOffice']){await as(label);check(await scalar('select count(*)::int from public.finance_applications where case_id=$1',[caseId]),0,'6 Unassigned Office Admin cannot see the lender records')}
  console.log(JSON.stringify({passed,local_only:true,steps,limits:['PGlite synthetic Auth/Storage only','No hosted test project, browser, bank or email contact']},null,2));
 }finally{await db.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
