// LOCAL synthetic regression for 20261210110214_assisted_optional_vehicle.sql:
// assisted drafts may start with the vehicle not decided, may use reserved or
// sold published stock, and the owner chooses the car later before handover.
// PGlite only, network disabled, fictional data. Rollback is replayed at the end.
const fs=require('node:fs');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const http=require('node:http'),https=require('node:https'),net=require('node:net');
const denyNetwork=()=>{throw Error('ASSISTED OPTIONAL VEHICLE LOCAL TEST: network disabled')};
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
 '20261210110214_assisted_optional_vehicle.sql'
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
  const requiredMissing=async(caseId,label)=>{await root();const r=await scalar('select public.e2_finance_required_missing($1)',[caseId]);await as(label);return r};

  // Start without a vehicle (Office Admin and Sales).
  await as('office');const undecided=randomUUID();
  check(await begin(undecided,null),undecided,'Office Admin starts draft with vehicle not decided');
  check(await begin(undecided,null),undecided,'Repeat begin with undecided vehicle is idempotent');
  await reject(()=>begin(undecided,available),'Same request id with a different vehicle is rejected',/Request unavailable/);
  let read=await action(undecided,'read');
  check([read.vehicle.id,read.vehicle.name,read.vehicle.price],[null,'Not decided yet',null],'Undecided summary is explicit and has no price');
  check((await scalar('select public.e2_staff_intake_drafts()'))[0].vehicle_summary.name,'Not decided yet','Draft list shows Not decided yet');
  await as('sales');const salesUndecided=randomUUID();check(await begin(salesUndecided,null),salesUndecided,'Sales also starts with vehicle not decided');
  // Reserved / sold stock allowed, unpublished still rejected.
  await as('office');
  check(!!await begin(randomUUID(),reserved),true,'Reserved published car can be chosen');
  check(!!await begin(randomUUID(),sold),true,'Sold published car can be chosen');
  check(!!await begin(randomUUID(),available),true,'Available car still works');
  await reject(()=>begin(randomUUID(),hidden),'Unpublished car is still rejected',/published car/);
  await reject(()=>scalar('select public.e2_staff_intake_begin($1,null,$2,false)',[randomUUID(),'worker']),'Customer permission still required',/permission/);
  // Choose / change the vehicle while drafting.
  let out=await setVehicle(undecided,reserved,await rev(undecided));
  check(out.vehicle.plate,'FAKERS1','Owner chooses a reserved car later in the draft');
  out=await setVehicle(undecided,sold,out.revision);
  check(out.vehicle.plate,'FAKESD1','Owner can change the car while still a draft');
  await reject(()=>setVehicle(undecided,available,out.revision-1),'Stale revision cannot change the vehicle',/changed/);
  await reject(()=>setVehicle(undecided,hidden,out.revision),'Unpublished car cannot be chosen later',/published car/);
  for(const label of ['otherOffice','sales','coordinator','owner']){await as(label);await reject(async()=>setVehicle(undecided,available,out.revision),label+' cannot set another owner\'s vehicle',/unavailable/)}
  await as('office');check((await action(undecided,'read')).vehicle.plate,'FAKESD1','Draft keeps the sold car');

  // Submit with vehicle still undecided, then fill it before review/handover.
  const later=randomUUID();await begin(later,null);
  for(const category of ['ic_front','ic_back','driving_license','epf','payslip','bank_statement'])await upload(later,category,['payslip','bank_statement'].includes(category)?months:[]);
  read=await action(later,'read');
  check((await action(later,'submit',{revision:read.revision,details:valid,accurate:true,contacts:true})).reference,later,'Application can be recorded with vehicle not decided');
  check(await row('select vehicle_id,status from public.intake_submissions where id=$1',[later]),{vehicle_id:null,status:'Received by Salesman'},'Submitted record keeps vehicle empty');
  let c=await row("select * from public.e2_open_finance_case('intake',$1)",[later]);
  check((await requiredMissing(c.id,'office')).includes('Choose a vehicle'),true,'Finance completeness still requires a vehicle');
  c=await row('select * from public.e2_review_finance_case($1,$2,true,true,$3,$4)',[c.id,c.revision,[],'FICTIONAL review before vehicle chosen.']);
  check(c.review_state==='complete',false,'Review cannot complete without a vehicle');
  await as('owner');await scalar('select public.e2_configure_finance_dispatcher($1,true,null)',[ids.coordinator]);
  await as('office');await reject(()=>row('select * from public.e2_handoff_finance_case($1,$2,$3,$4)',[c.id,ids.coordinator,'FICTIONAL early handover',c.revision]),'Handover blocked until vehicle chosen');
  const submittedRev=(await row('select revision from public.intake_submissions where id=$1',[later])).revision;
  out=await setVehicle(later,sold,submittedRev);
  check(out.vehicle.plate,'FAKESD1','Owner fills undecided vehicle after recording, with a sold car');
  await reject(()=>setVehicle(later,available,out.revision),'Recorded vehicle cannot be replaced after submission',/already recorded/);
  check((await requiredMissing(c.id,'office')).includes('Choose a vehicle'),false,'Vehicle requirement now satisfied');
  c=await row('select * from public.finance_cases where id=$1',[c.id]);
  c=await row('select * from public.e2_review_finance_case($1,$2,true,true,$3,$4)',[c.id,c.revision,[],'FICTIONAL review after vehicle chosen.']);
  check(c.review_state,'complete','Review completes after vehicle chosen');
  c=await row('select * from public.e2_handoff_finance_case($1,$2,$3,$4)',[c.id,ids.coordinator,'FICTIONAL complete handover',c.revision]);
  check(!!c.handed_at,true,'Handover works once vehicle is recorded');
  check((await rows("select event from public.intake_events where submission_id=$1 and event='Vehicle selected'",[later])).length,1,'Vehicle selection is in the history');

  // Guest/AIRA vehicle rule unchanged.
  check(/stock_status='Available'/.test(await scalar("select pg_get_functiondef('public.e2_intake_assign_vehicle(uuid,uuid,bigint)'::regprocedure)")),true,'Guest assign-vehicle still Available-only');

  // Rollback.
  await root();await db.exec(fs.readFileSync('supabase/proposals/assisted-optional-vehicle-rollback.sql','utf8'));
  check(await scalar("select count(*)::int from pg_proc where proname='e2_staff_intake_set_vehicle'"),0,'Rollback removes set-vehicle RPC');
  await as('office');await reject(()=>begin(randomUUID(),null),'Rollback restores vehicle-required begin',/Select a car/);
  await reject(()=>begin(randomUUID(),sold),'Rollback restores Available-only begin',/available published/);
  check((await action(undecided,'read')).vehicle.plate,'FAKESD1','Rollback keeps existing drafts');
  console.log(JSON.stringify({passed,local_only:true,steps:process.env.E2_TEST_VERBOSE==='1'?steps:undefined},null,2));
 }finally{await db.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
