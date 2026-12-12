// LOCAL synthetic regression for 20261212102744_finance_document_exceptions.sql:
// an applicant without a driving licence can be reviewed and handed over once
// "no driving licence" is recorded with a reason; everything else unchanged.
// PGlite only, network disabled, fictional data. Rollback is replayed at the end.
const fs=require('node:fs');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const http=require('node:http'),https=require('node:https'),net=require('node:net');
const denyNetwork=()=>{throw Error('FINANCE DOCUMENT EXCEPTIONS LOCAL TEST: network disabled')};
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
 '20261207033438_finance_followup_dates.sql','20261207074744_office_admin_assisted_intake.sql',
 '20261210110214_assisted_optional_vehicle.sql','20261210110316_finance_vehicle_at_submission.sql','20261212102744_finance_document_exceptions.sql'
];
(async()=>{
 const db=new PGlite();const steps=[];let passed=0;
 const check=(actual,expected,label)=>{assert.deepEqual(actual,expected,label);passed++;steps.push(label)};
 const reject=async(fn,label,pattern)=>{await assert.rejects(fn,e=>{if(!pattern.test(e.message))throw Error(label+": got "+e.message);return true},label);passed++;steps.push(label)};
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
   // LOCAL shims: lifecycle column (202610220001_vehicle_recycle) and the production
   // document broker proposal, both present in production.
   if(name==='20261210110316_finance_vehicle_at_submission.sql'){await db.exec(`alter table public.vehicles add column if not exists lifecycle_state text not null default 'active'`);await db.exec(fs.readFileSync('supabase/proposals/document-download-boundary.sql','utf8').replace(/\r?\n/g,'\r\n'));}
   await db.exec(sql);
  }
  // Production grants EXECUTE on the existing storage policy helpers to authenticated
  // (checked 2026-12-09); mirror that so authenticated storage writes behave as in production.
  await db.exec('grant execute on function public.e2_staff_intake_object(text,text) to authenticated');
  const roles={owner:'super_admin',office:'office_admin',sales:'sales',coordinator:'office_admin',otherOffice:'office_admin'};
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
  const makeCar=async(plate,stock,published=true)=>{const id=await scalar("insert into public.vehicles(plate,brand,model,variant,year,engine_litres,transmission,fuel_type,price,stock_status) values($1,'Synthetic','Sedan','Auto',2021,1.5,'Auto','PETROL',60000,$2) returning id",[plate,stock]);
   if(published){const photo=randomUUID();await db.query("insert into storage.objects(bucket_id,name) values('vehicle-photos',$1)",[id+'/'+photo+'.webp']);await db.query('insert into public.vehicle_photos(id,vehicle_id,path,position) values($1,$2,$3,0)',[photo,id,id+'/'+photo+'.webp']);await db.query("update public.vehicles set publication='published' where id=$1",[id]);}
   return id;};
  const available=await makeCar('FAKEAV1','Available'),reserved=await makeCar('FAKERS1','Reserved'),sold=await makeCar('FAKESD1','Sold'),hidden=await makeCar('FAKEDR1','Available',false);
  const {sections}=await import('../../loan-fields.js');
  const valid={};for(const [key,,,type,required] of sections({guarantor:'Not requested'}).flat())if(required)valid[key]=Array.isArray(type)?type[0]:type==='email'?'fictional@example.test':type==='tel'?'60100000000':type==='year'?'2020':type==='number'?'2':'FICTIONAL information';
  valid.guarantor='Not requested';valid.deposit='6000';valid.name='FICTIONAL Two-Lender Customer';
  const action=(id,operation,payload={})=>scalar('select public.e2_staff_intake_action($1,$2,$3)',[id,operation,JSON.stringify(payload)]);
  const upload=async(id,category,months=[])=>{const file=randomUUID(),planned=await action(id,'prepare',{file_id:file,category,filename:'FICTIONAL-'+category+'.pdf',mime:'application/pdf',bytes:321,months});await db.query('insert into storage.objects(bucket_id,name,metadata) values($1,$2,$3)',['intake-documents',planned.path,JSON.stringify({size:321,mimetype:'application/pdf'})]);await action(id,'finish',{file_id:file});return file};
  const months=(await rows("select to_char(current_date-n*interval '1 month','YYYY-MM') m from generate_series(1,3) n")).map(x=>x.m);

  const begin=(id,vehicle,kind='worker')=>scalar('select public.e2_staff_intake_begin($1,$2,$3,true)',[id,vehicle,kind]);
  const setVehicle=(id,vehicle,revision)=>scalar('select public.e2_staff_intake_set_vehicle($1,$2,$3)',[id,vehicle,revision]);
  const rev=async id=>(await action(id,'read')).revision;
  const requiredMissing=async(caseId,label)=>{await root();const r=await scalar('select public.e2_finance_required_missing($1)',[caseId]);await as(label);return r};  const rpc=(name,args)=>scalar(`select public.${name}(${args.map((_,i)=>'$'+(i+1)).join(',')})`,args);
  const setEx=(c,noLicence,basis,epf,note='')=>row('select * from public.e2_finance_set_doc_exceptions($1,$2,$3,$4,$5,$6)',[c.id,c.revision,noLicence,basis,epf,note]);
  const caseRow=async(id,label)=>{await root();const r=await row('select * from public.finance_cases where id=$1',[id]);await as(label);return r};
  await root();check(await scalar("select has_function_privilege('anon','public.e2_finance_set_doc_exceptions(uuid,bigint,boolean,text,text,text)','execute')"),false,'Public cannot change document exceptions');

  // salary applicant with IC, payslips and bank statements, but no licence and no EPF; plus a utility bill
  await as('office');const intake=randomUUID();await begin(intake,null);
  for(const category of ['ic_front','ic_back','payslip','bank_statement'])await upload(intake,category,['payslip','bank_statement'].includes(category)?months:[]);
  await upload(intake,'utility_bill',[]);
  await root();check(await scalar("select count(*)::int from public.intake_files where submission_id=$1 and category='utility_bill' and state='ready'",[intake]),1,'Utility bill can be uploaded');
  check(/'utility_bill'/.test(await scalar("select pg_get_functiondef('public.e2_reserve_document(uuid,text,text,text,bigint,text[],boolean)'::regprocedure)")),true,'Registered-customer uploads accept a utility bill too');
  await as('office');
  const read=await action(intake,'read');
  await action(intake,'submit',{revision:read.revision,details:valid,accurate:true,contacts:true});
  let c=await row("select * from public.e2_open_finance_case('intake',$1)",[intake]);
  check((await requiredMissing(c.id,'office')),['driving_license: ready file required','epf: ready file required'],'Licence and EPF required by default; utility bill never required');
  c=await row('select * from public.e2_review_finance_case($1,$2,true,true,$3,$4)',[c.id,c.revision,[],'FICTIONAL review without licence and EPF.']);
  check(c.review_state,'needs_information','Review without licence and EPF shows missing information');
  await as('owner');await scalar('select public.e2_configure_finance_dispatcher($1,true,null)',[ids.coordinator]);await as('office');
  await reject(()=>row('select * from public.e2_handoff_finance_case($1,$2,$3,$4)',[c.id,ids.coordinator,'FICTIONAL handover attempt',c.revision]),'Handover blocked while licence and EPF are missing',/./);
  c=await caseRow(c.id,'otherOffice');
  await reject(()=>setEx(c,true,null,'later'),'Staff not on the case cannot set exceptions',/access|Only the assigned/);
  c=await caseRow(c.id,'office');
  await reject(()=>setEx(c,null,null,null),'Licence answer must be chosen',/Choose whether/);
  await reject(()=>setEx(c,true,'friend',null),'Unknown licence option refused',/Unknown licence option/);
  await reject(()=>setEx(c,true,null,'maybe'),'Unknown EPF option refused',/Unknown EPF option/);
  c=await setEx(c,true,null,null);
  check([c.no_driving_licence,c.licence_basis,c.doc_exception_note],[true,null,''],'No licence recorded without a reason');
  check((await requiredMissing(c.id,'office')),['epf: ready file required'],'Licence no longer required');
  c=await setEx(c,false,'guarantor',null);check([c.no_driving_licence,c.licence_basis],[false,null],'Licence option cleared when the applicant has a licence');
  check((await requiredMissing(c.id,'office')).includes('driving_license: ready file required'),true,'Licence required again');
  c=await setEx(c,true,'guarantor','later','Guarantor (father) has a licence; EPF to follow');
  check([c.licence_basis,c.epf_status],['guarantor','later'],'Guarantor support and EPF to follow recorded');
  check((await requiredMissing(c.id,'office')),[],'Nothing blocks handover now');
  const same=await setEx(c,true,'guarantor','later','Guarantor (father) has a licence; EPF to follow');check(same.revision,c.revision,'Saving the same answers changes nothing');
  c=await row('select * from public.e2_review_finance_case($1,$2,true,true,$3,$4)',[c.id,c.revision,[],'FICTIONAL review with exceptions.']);
  check(c.review_state,'complete','Review completes with recorded exceptions');
  c=await row('select * from public.e2_handoff_finance_case($1,$2,$3,$4)',[c.id,ids.coordinator,'FICTIONAL handover with exceptions',c.revision]);
  check(!!c.handed_at,true,'Handover works without licence and EPF');
  await as('coordinator');c=await row('select * from public.e2_assign_finance_admin($1,$2,$3,$4)',[c.id,ids.office,'FICTIONAL assign',c.revision]);
  await as('office');c=await setEx(c,true,'standalone','none');check([c.licence_basis,c.epf_status],['standalone','none'],'Assigned Submission Admin can update exceptions after handover');
  await root();check(await scalar("select count(*)::int from public.finance_events where case_id=$1 and event='document_exceptions_updated'",[c.id]),4,'Each change is in the case history');
  await db.query("delete from public.intake_files where submission_id=$1 and category='ic_back'",[intake]);
  check((await requiredMissing(c.id,'office')).includes('ic_back: ready file required'),true,'IC is still required');
  await root();await db.query("delete from public.intake_files where submission_id=$1 and category='payslip'",[intake]);
  check((await requiredMissing(c.id,'office')).some(x=>/^payslip/.test(x)),true,'Payslips are still required');

  // rollback (blocked while utility bills exist)
  await root();await assert.rejects(()=>db.exec(fs.readFileSync('supabase/proposals/finance-document-exceptions-rollback.sql','utf8')),/utility_bill files exist/);
  await db.exec('rollback').catch(()=>{});
  await db.query("delete from public.intake_files where category='utility_bill'");
  await db.exec(fs.readFileSync('supabase/proposals/finance-document-exceptions-rollback.sql','utf8'));
  check(await scalar("select count(*)::int from pg_proc where proname='e2_finance_set_doc_exceptions'"),0,'Rollback removes the function');
  check(/no_driving_licence|epf_status/.test(await scalar("select pg_get_functiondef('public.e2_finance_required_missing(uuid)'::regprocedure)")),false,'Rollback restores licence and EPF requirements');
  check(/utility_bill/.test(await scalar("select pg_get_functiondef('public.e2_intake_prepare_file(uuid,uuid,uuid,text,text,text,bigint,text[])'::regprocedure)")),false,'Rollback restores upload categories');
  console.log(JSON.stringify({passed,local_only:true,steps:process.env.E2_TEST_VERBOSE==='1'?steps:undefined},null,2));
 }finally{await db.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
