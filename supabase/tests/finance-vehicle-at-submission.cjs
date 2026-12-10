// LOCAL synthetic regression for 20261210110316_finance_vehicle_at_submission.sql:
// handover without a vehicle, vehicle chosen by the Submission Admin at bank
// submission (stock incl. Reserved/Sold, or not in stock), final gate in
// submission review/recording, change after submission, permissions.
// PGlite only, network disabled, fictional data. Rollback is replayed at the end.
const fs=require('node:fs');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const http=require('node:http'),https=require('node:https'),net=require('node:net');
const denyNetwork=()=>{throw Error('FINANCE VEHICLE AT SUBMISSION LOCAL TEST: network disabled')};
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
 '20261210110214_assisted_optional_vehicle.sql','20261210110316_finance_vehicle_at_submission.sql'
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

  // ---- permissions and stock search
  await root();
  for(const fn of ['e2_finance_require_vehicle(uuid,uuid,text)','e2_finance_vehicle_staff()','e2_finance_vehicle_label(public.vehicles)'])
   check(await scalar(`select has_function_privilege('authenticated','public.${fn}','execute') or has_function_privilege('anon','public.${fn}','execute')`),false,'Internal function not callable by users: '+fn.split('(')[0]);
  check(await scalar("select has_function_privilege('anon','public.e2_finance_set_case_vehicle(uuid,bigint,uuid,text,text,numeric,text,text)','execute')"),false,'Public cannot set a case vehicle');
  await makeCar('VGN-2008','Sold');await makeCar('ABC-1234','Reserved');
  const vgnCar=await scalar("select id from public.vehicles where plate='VGN-2008'"),abcCar=await scalar("select id from public.vehicles where plate='ABC-1234'");
  await as('sales');await reject(()=>rpc('e2_finance_vehicle_search',['VGN']),'Salesman cannot use the Admin stock search',/Submission Admin access/);
  await as('office');let found=await rpc('e2_finance_vehicle_search',['vgn 2008']);
  check([found.length,found[0].status,found[0].plate],[1,'sold','VGN-2008'],'Admin finds a sold car by plate');
  check((await rpc('e2_finance_vehicle_search',['ABC'])).map(v=>v.status),['reserved'],'Reserved car is searchable');

  // ---- Salesman: undecided vehicle, review and handover
  await as('office');const caseIntake=randomUUID();await begin(caseIntake,null);
  for(const category of ['ic_front','ic_back','driving_license','epf','payslip','bank_statement'])await upload(caseIntake,category,['payslip','bank_statement'].includes(category)?months:[]);
  const read=await action(caseIntake,'read');
  await action(caseIntake,'submit',{revision:read.revision,details:valid,accurate:true,contacts:true});
  let c=await row("select * from public.e2_open_finance_case('intake',$1)",[caseIntake]);
  check((await requiredMissing(c.id,'office')).includes('Choose a vehicle'),false,'Vehicle no longer required before handover');
  c=await row('select * from public.e2_review_finance_case($1,$2,true,true,$3,$4)',[c.id,c.revision,[],'FICTIONAL review with vehicle not decided.']);
  check(c.review_state,'complete','Salesman review completes without a vehicle');
  await as('owner');await scalar('select public.e2_configure_finance_dispatcher($1,true,null)',[ids.coordinator]);
  await as('office');c=await row('select * from public.e2_handoff_finance_case($1,$2,$3,$4)',[c.id,ids.coordinator,'FICTIONAL handover, vehicle not decided',c.revision]);
  check(!!c.handed_at,true,'Handover works with vehicle not decided');
  await as('coordinator');c=await row('select * from public.e2_assign_finance_admin($1,$2,$3,$4)',[c.id,ids.office,'FICTIONAL assign Submission Admin',c.revision]);
  const setCase=(c,a)=>rpc('e2_finance_set_case_vehicle',[c.id,c.revision,a.stock??null,a.outside??null,a.plate??null,a.price??null,a.with===undefined?'edda':a.with,a.note??'']);
  const caseRow=async()=>{await root();const r=await row('select * from public.finance_cases where id=$1',[c.id]);await as('office');return r};
  const appRow=async id=>{await root();const r=await row('select * from public.finance_applications where id=$1',[id]);await as('office');return r};

  // ---- Submission Admin chooses the vehicle
  await as('sales');await reject(()=>setCase(c,{stock:vgnCar}),'Salesman cannot choose the bank vehicle',/Submission Admin access/);
  await as('otherOffice');await reject(()=>setCase(c,{stock:vgnCar}),'Unassigned Submission Admin cannot choose the vehicle',/Assigned/);
  await as('office');
  await reject(()=>setCase(c,{}),'Choose stock or describe the car',/Choose a stock car/);
  await reject(()=>setCase(c,{stock:vgnCar,outside:'HONDA CITY 2020'}),'Not both stock and outside car',/Choose a stock car/);
  await reject(()=>setCase(c,{outside:'HONDA CITY'}),'Car not in stock needs a year',/manufacture year/);
  await reject(()=>setCase(c,{outside:'HONDA CITY 2020',plate:'TOOLONGPLATE123'}),'Plate format checked',/Plate must be/);
  await reject(()=>setCase(c,{stock:vgnCar,with:null}),'Who confirmed is required',/who confirmed/);
  await reject(()=>setCase(c,{stock:vgnCar,with:'customer'}),'Only Salesman or Edda',/who confirmed/);
  await reject(()=>setCase(c,{stock:randomUUID()}),'Unknown stock car refused',/Stock car not found/);

  await as('owner');const bank=await row('select * from public.e2_save_finance_institution($1,$2,$3)',[null,JSON.stringify({name:'Synthetic bank',kind:'bank',portal_url:'https://finance.example.com/apply',email_to:'synthetic-bank@example.test',required_documents:['Docs'],active:true}),null]);
  await as('office');
  let app=await row('select * from public.e2_save_finance_application($1,$2,$3,$4)',[c.id,null,JSON.stringify({institution_id:bank.id,assignee:ids.office,channel:'portal',attachment_ids:[],missing_documents:[],note:'FICTIONAL'}),null]);
  const appReview=a=>row('select * from public.e2_review_finance_application($1,$2,$3)',[a.id,a.revision,'FICTIONAL checked destination, contents and the vehicle.']);
  const submit=a=>row('select * from public.e2_record_finance_submission($1,$2,$3,$4,$5)',[a.id,a.revision,new Date().toISOString(),'FICTIONAL-REF','FICTIONAL portal confirmation recorded by staff.']);
  await reject(()=>appReview(app),'Bank submission review needs the vehicle',/Choose the vehicle/);
  c=await caseRow();
  let cv=await setCase(c,{outside:'honda  city 1.5 v 2020',plate:'tsx 1234',price:52000,note:'Test loan for customer capacity'});
  check([cv.decided,cv.outside,cv.outside_plate,cv.stock,cv.confirmed_with,Number(cv.price),cv.version],[true,'HONDA CITY 1.5 V 2020','TSX1234',null,'edda',52000,1],'Car not in stock recorded (test loan)');
  app=await appReview(app);check([app.status,app.reviewed_vehicle_version],['ready',1],'Submission review records the vehicle version');
  // same vehicle, only price changes: no re-review needed
  c=await caseRow();cv=await setCase(c,{outside:'HONDA CITY 1.5 V 2020',plate:'TSX1234',price:51000,note:'Test loan for customer capacity'});
  check(cv.version,1,'Price change keeps the vehicle version');
  check((await appRow(app.id)).status,'draft','Any vehicle record change sends prepared applications back to review');
  app=await appReview(await appRow(app.id));
  // switch to a sold stock car
  c=await caseRow();cv=await setCase(c,{stock:vgnCar,with:'salesman'});
  check([cv.stock.status,cv.plate,cv.outside,cv.version],['sold','VGN2008',null,2],'Sold stock car allowed and labelled');
  app=await appRow(app.id);check(app.status,'draft','Vehicle change before submission resets review');
  await reject(()=>submit(app),'Cannot record without a new review',/Review the prepared application/);
  app=await appReview(app);
  // vehicle changes between review and recording (simulated stale review)
  await root();await db.query('update public.finance_cases set vehicle_version=vehicle_version+1 where id=$1',[c.id]);await as('office');
  await reject(async()=>submit(await appRow(app.id)),'Reviewed vehicle version must match',/changed after the submission review/);
  await root();await db.query('update public.finance_cases set vehicle_version=vehicle_version-1 where id=$1',[c.id]);await as('office');
  app=await submit(await appRow(app.id));check(app.status,'submitted','Submission recorded with the decided vehicle');
  await root();check((await row("select evidence from public.finance_events where event='submission_vehicle'")).evidence.plate,'VGN-2008','Submission evidence records the vehicle');
  // change after submission -> notice
  await as('office');c=await caseRow();cv=await setCase(c,{stock:abcCar,note:'Customer switched car'});
  check(cv.notice_pending,true,'Vehicle change after submission flags bank notice');
  check((await appRow(app.id)).status,'submitted','Submitted application is not altered');
  c=await caseRow();await reject(()=>rpc('e2_finance_ack_vehicle_notice',[c.id,c.revision,'ok']),'Notice acknowledgement needs details',/Record how/);
  cv=await rpc('e2_finance_ack_vehicle_notice',[c.id,c.revision,'Called bank officer and emailed the new car details.']);check(cv.notice_pending,false,'Admin records the bank was told');
  c=await caseRow();await reject(()=>rpc('e2_finance_ack_vehicle_notice',[c.id,c.revision,'Nothing pending here at all.']),'No notice to acknowledge',/No vehicle change/);
  // views
  const ws=await scalar('select public.e2_finance_workspace($1)',[c.id]);check([ws.case_vehicle.stock.plate,ws.case_vehicle.can_edit],['ABC-1234',true],'Workspace returns the case vehicle');
  await root();await db.query("update public.finance_cases set salesperson=$2 where id=$1",[c.id,ids.sales]);await db.query("update public.intake_submissions set salesperson=$2 where id=$1",[caseIntake,ids.sales]);
  await as('sales');const sws=await scalar('select public.e2_finance_case_vehicle($1)',[c.id]);
  check([sws.decided,sws.stock.plate,sws.can_edit],[true,'ABC-1234',false],'Salesman sees the decided car but cannot change it');
  await root();await db.query("update public.finance_cases set salesperson=$2 where id=$1",[c.id,ids.office]);await db.query("update public.intake_submissions set salesperson=$2 where id=$1",[caseIntake,ids.office]);
  // a case whose Salesman picked a different car shows "not matched"
  await root();await db.query('update public.intake_submissions set vehicle_id=$2 where id=$1',[caseIntake,vgnCar]);await as('office');
  check((await rpc('e2_finance_case_vehicle',[c.id])).unmatched,true,'Different Salesman car is flagged as not matched');

  // ---- rollback
  await root();await db.exec(fs.readFileSync('supabase/proposals/finance-vehicle-at-submission-rollback.sql','utf8'));
  check(await scalar("select count(*)::int from pg_proc where proname in ('e2_finance_set_case_vehicle','e2_finance_require_vehicle','e2_finance_case_vehicle','e2_finance_vehicle_search')"),0,'Rollback removes the new functions');
  check(/Choose a vehicle/.test(await scalar("select pg_get_functiondef('public.e2_finance_required_missing(uuid)'::regprocedure)")),true,'Rollback restores the handover vehicle check');
  check(/require_vehicle|case_vehicle/.test(await scalar("select pg_get_functiondef('public.e2_finance_workspace(uuid)'::regprocedure)")+await scalar("select pg_get_functiondef('public.e2_record_finance_submission(uuid,bigint,timestamptz,text,text)'::regprocedure)")+await scalar("select pg_get_functiondef('public.e2_review_finance_application(uuid,bigint,text)'::regprocedure)")),false,'Rollback restores workspace, review and recording');
  console.log(JSON.stringify({passed,local_only:true,steps:process.env.E2_TEST_VERBOSE==='1'?steps:undefined},null,2));
 }finally{await db.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
