// LOCAL synthetic regression for 20261209120000_geran_library.sql: private
// geran library (upload, Drive sync, AI read results, verify), vehicle chosen
// at bank submission with the final geran gate, vehicle change after
// submission, Test loan approved list and permissions. PGlite only, network
// disabled, fictional data. Rollback is replayed at the end.
const fs=require('node:fs');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const http=require('node:http'),https=require('node:https'),net=require('node:net');
const denyNetwork=()=>{throw Error('GERAN LIBRARY LOCAL TEST: network disabled')};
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
 '20261207110000_assisted_optional_vehicle.sql','20261209120000_geran_library.sql'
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
   // LOCAL shims: lifecycle column (202610220001_vehicle_recycle) and the
   // production document broker (applied in production, stored there with CRLF
   // line endings, so it is loaded with CRLF here) come first.
   if(name==='20261209120000_geran_library.sql'){await db.exec(`alter table public.vehicles add column if not exists lifecycle_state text not null default 'active'`);await db.exec(fs.readFileSync('supabase/proposals/document-download-boundary.sql','utf8').replace(/\r?\n/g,'\r\n'));}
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
  const requiredMissing=async(caseId,label)=>{await root();const r=await scalar('select public.e2_finance_required_missing($1)',[caseId]);await as(label);return r};
  const md5=s=>require('node:crypto').createHash('md5').update(s).digest('hex');
  const rpc=(name,args)=>scalar(`select public.${name}(${args.map((_,i)=>'$'+(i+1)).join(',')})`,args.map(a=>a!==null&&typeof a==='object'&&!Array.isArray(a)?JSON.stringify(a):a));
  const geran=async id=>{await root();const g=await row('select * from public.vehicle_gerans where id=$1',[id]);return g};
  const putObject=(path,bytes,mime)=>db.query("insert into storage.objects(bucket_id,name,metadata) values('vehicle-gerans',$1,$2)",[path,JSON.stringify({size:bytes,mimetype:mime})]);
  const goodRead=(plate,extra={})=>({clear:true,issue:'',fields:{plate:{value:plate,confidence:0.97},model:{value:'CITY',confidence:0.95},brand:{value:'HONDA',confidence:0.95},
   manufacture_year:{value:'2020',confidence:0.92},chassis_no:{value:'FICTIONALCHASSIS1',confidence:0.9},engine_cc:{value:'1497',confidence:0.8},...extra}});

  // ---- permissions on the library
  await as('sales');await reject(()=>rpc('e2_geran_search',['','all']),'Salesman cannot search the geran library',/Submission Admin access/);
  await reject(()=>rpc('e2_geran_reserve_upload',['TSX1234','x.pdf','application/pdf',1000,true,{model:'CITY',year:'2020'},null,null]),'Salesman cannot upload gerans',/Submission Admin access/);
  await root();
  for(const fn of ['e2_geran_claim_read(integer)','e2_geran_finish_read(uuid,uuid,jsonb,text,integer,integer,text,text)','e2_geran_drive_upsert(text,text,text,timestamptz,bigint,text,text,boolean,jsonb,text)','e2_geran_drive_seen(text[])','e2_finance_require_geran(uuid,uuid,text)'])
   check(await scalar(`select has_function_privilege('authenticated','public.${fn}','execute') or has_function_privilege('anon','public.${fn}','execute')`),false,'Service/internal function not callable by users: '+fn.split('(')[0]);
  check(await scalar("select public from storage.buckets where id='vehicle-gerans'"),false,'Geran bucket is private');
  check(await scalar("select count(*)::int from information_schema.role_table_grants where table_name like 'vehicle_geran%' and grantee in ('anon','authenticated')"),0,'No direct table grants on geran tables');

  // ---- manual upload (Test loan)
  await as('office');
  await reject(()=>rpc('e2_geran_reserve_upload',['T','x.pdf','application/pdf',1000,true,{model:'CITY',year:'2020'},null,null]),'Plate must be valid',/plate number/);
  await reject(()=>rpc('e2_geran_reserve_upload',['TSX1234','x.pdf','application/pdf',1000,true,{model:'CITY'},null,null]),'Model and year required on upload',/model and manufacture year/);
  await reject(()=>rpc('e2_geran_reserve_upload',['TSX1234','x.pdf','application/pdf',1000,true,{model:'CITY',year:'2020',owner_name:'X'},null,null]),'Owner fields cannot be stored',/Unsupported vehicle field/);
  await reject(()=>rpc('e2_geran_reserve_upload',['TSX1234','x.exe','application/x-msdownload',1000,true,{model:'CITY',year:'2020'},null,null]),'Only PDF/JPEG/PNG accepted',/PDF, JPEG or PNG/);
  const up=await rpc('e2_geran_reserve_upload',['tsx 1234','TSX1234 HONDA CITY.pdf','application/pdf',1000,true,{brand:'HONDA',model:'CITY',variant:'V',engine_cc:'1.5',year:'2020'},null,null]);
  check(/^[0-9a-f-]{36}\/[0-9a-f-]{36}$/.test(up.path),true,'Upload gets a private storage path');
  await as('otherOffice');await reject(()=>putObject(up.path,1000,'application/pdf'),'Another Admin cannot write into someone else\'s pending upload',/row-level security|policy/);
  await as('sales');await reject(()=>putObject(up.path,1000,'application/pdf'),'Salesman cannot write geran storage',/row-level security|policy/);
  await as('office');await reject(()=>rpc('e2_geran_finish_upload',[up.id]),'Finish requires the stored file',/incomplete/);
  await putObject(up.path,1000,'application/pdf');
  let ts=await rpc('e2_geran_finish_upload',[up.id]);
  check([ts.plate,ts.test_loan,ts.state,ts.read_state,ts.verify_state,ts.usable],['TSX1234',true,'ready','pending','unverified',false],'Uploaded Test loan geran is ready, waiting for AI read, not yet usable');
  const resolve=fileId=>scalar("select public.e2_resolve_document_download('geran',$1)",[fileId]);
  const fileId=up.path.split('/')[1];
  check(await scalar("select count(*)::int from storage.objects where bucket_id='vehicle-gerans'"),0,'No direct Storage read even for the uploader (broker only)');
  check(await resolve(fileId),{id:fileId,parent_id:up.id,bucket:'vehicle-gerans',path:up.path,mime_type:'application/pdf',byte_size:1000},'Download broker serves the geran to Submission Admin');
  await as('otherOffice');check((await resolve(fileId)).path,up.path,'Any Submission Admin can open the library file');
  await as('owner');check((await resolve(fileId)).path,up.path,'Super Admin can open the library file');
  await as('sales');check(await scalar("select count(*)::int from storage.objects where bucket_id='vehicle-gerans'"),0,'Salesman cannot read geran files');
  check(await resolve(fileId),null,'Download broker refuses Salesman');
  await as('office');check((await scalar("select public.e2_resolve_document_download('intake',$1)",[fileId])),null,'Geran id cannot be fetched as another document kind');
  await root();await db.exec('set role anon');check(await scalar("select count(*)::int from storage.objects where bucket_id='vehicle-gerans'").catch(()=>0),0,'Public cannot read geran files');
  await as('owner');check((await rpc('e2_geran_search',['honda city','all'])).length,1,'Search by model words finds the geran');
  check((await rpc('e2_geran_search',['TSX','test_loan'])).length,1,'Test loan filter + plate prefix');
  check((await rpc('e2_geran_open',[up.id])).path,up.path,'Opening a geran returns the private path');
  check(await scalar("select count(*)::int from public.vehicle_geran_events where event='opened'").catch(()=>'denied'),'denied','Events are not readable directly');
  await root();check(await scalar("select count(*)::int from public.vehicle_geran_events where event='opened'"),1,'Every open is logged');

  // ---- AI read (service side) and budget
  await root();let claim=await rpc('e2_geran_claim_read',[5]);
  check([claim.status,claim.items.length,claim.items[0].id],['ok',1,up.id],'Ready geran is claimed for one paid read');
  check((await rpc('e2_geran_claim_read',[5])).items.length,0,'Claimed geran is not read twice');
  await reject(()=>rpc('e2_geran_finish_read',[up.id,claim.items[0].claim,goodRead('TSX1234',{owner_name:{value:'X',confidence:1}}),'m',1,1,md5('ts'),null]),'AI result with owner fields is rejected',/Unsupported vehicle field/);
  check(await rpc('e2_geran_finish_read',[up.id,randomUUID(),goodRead('TSX1234'),'m',1,1,md5('ts'),null]),'stale','Wrong claim cannot write a result');
  check(await rpc('e2_geran_finish_read',[up.id,claim.items[0].claim,goodRead('TSX1234'),'gpt-4.1-mini',1200,150,md5('ts'),null]),'read','Clear geran is read');
  let g=await geran(up.id);check([g.read_state,g.read_details.plate.value,g.checksum],['read','TSX1234',md5('ts')],'Read details and checksum stored');
  check(Object.keys(g.read_details).every(k=>['plate','chassis_no','engine_no','brand','model','variant','engine_cc','manufacture_year','registration_date','body_type','colour','fuel','seats'].includes(k)),true,'Only vehicle fields stored');

  // ---- Drive sync
  const drive=(id,name,hash,plate,tl,details={})=>rpc('e2_geran_drive_upsert',[id,name,hash,new Date().toISOString(),2000,'application/pdf',plate,tl,details,null]);
  let d1=await drive('DRIVEFILE00001','VGN2008 TOYOTA RUSH S 1.5 (A) 2021 (MT,E2).pdf',md5('a'),'VGN2008',false,{brand:'TOYOTA',model:'RUSH',variant:'S',engine_cc:'1.5',transmission:'A',year:'2021',origin:'MT'});
  check(d1.action,'store','New Drive geran must be copied');
  check(await rpc('e2_geran_drive_stored',[d1.id,d1.path,md5('a')]).catch(e=>'size'),'size','Stored mark requires the object');
  await putObject(d1.path,2000,'application/pdf');check(await rpc('e2_geran_drive_stored',[d1.id,d1.path,md5('a')]),true,'Drive geran becomes ready after copy');
  check((await drive('DRIVEFILE00001','VGN2008 TOYOTA RUSH S 1.5 (A) 2021 (MT,E2).pdf',md5('a'),'VGN2008',false)).action,'none','Unchanged Drive file is not copied again');
  check((await drive('DRIVEFILE00001','VGN2008 TOYOTA RUSH G 1.5 (A) 2021 (MT,E2).pdf',md5('a'),'VGN2008',false,{model:'RUSH'})).action,'none','Rename only updates the name');
  check(await scalar("select count(*)::int from public.vehicle_geran_events where event='drive_name_changed'"),1,'Rename is logged');
  // upload-then-Drive is recognised as the same file
  const sameAsUpload=await drive('DRIVEFILE00002','TSX1234 HONDA CITY V 1.5 (A) 2020 (TS).pdf',md5('ts'),'TSX1234',true);
  check([sameAsUpload.action,sameAsUpload.id],['none',up.id],'Drive copy of an uploaded geran is linked, not duplicated');
  check(await scalar('select count(*)::int from public.vehicle_gerans'),2,'Library has no duplicate');
  // unparseable name
  const bad=await drive('DRIVEFILE00003','scan 001.pdf',md5('b'),null,false);
  await putObject(bad.path,2000,'application/pdf');await rpc('e2_geran_drive_stored',[bad.id,bad.path,md5('b')]);
  await as('office');let attention=await rpc('e2_geran_search',['','attention']);
  check(attention.some(x=>x.id===bad.id&&x.issues.some(i=>/Plate missing/.test(i))),true,'Unparseable file name goes to attention list');
  // Drive deletion kept
  await root();check(await rpc('e2_geran_drive_seen',[['DRIVEFILE00001','DRIVEFILE00002']]),1,'File missing from Drive is labelled');
  check(!!(await geran(bad.id)).drive_deleted_at,true,'Deleted-in-Drive geran is kept');
  check(await rpc('e2_geran_drive_seen',[[]]),0,'Empty listing never marks everything deleted');
  // unclear copy
  claim=await rpc('e2_geran_claim_read',[5]);check(claim.items.map(x=>x.id).sort(),[d1.id,bad.id].sort(),'Copied Drive gerans are queued for reading');
  const c1=claim.items.find(x=>x.id===d1.id),c2=claim.items.find(x=>x.id===bad.id);
  check(await rpc('e2_geran_finish_read',[d1.id,c1.claim,{clear:false,issue:'Photo blurred',fields:{plate:{value:'VGN2008',confidence:0.5}}},'m',1,1,md5('a'),null]),'unclear','Blurred geran is marked unclear');
  check(await rpc('e2_geran_finish_read',[bad.id,c2.claim,null,'m',0,0,null,'Model call failed']),'failed','Failed read is recorded without details');
  await as('office');let d1row=await rpc('e2_geran_get',[d1.id]);
  check(d1row.issues.some(i=>/request a clear version/.test(i)),true,'Unclear geran asks for a clear version');
  // budget cap
  await root();await db.query("update public.vehicle_geran_budget set reserved_sen=1999");await db.query("update public.vehicle_gerans set read_state='pending' where id=$1",[bad.id]);
  check((await rpc('e2_geran_claim_read',[5])).status,'budget','Monthly cost cap stops paid reads');
  await db.query("update public.vehicle_geran_budget set reserved_sen=0");

  // ---- verify / reject
  await as('office');
  await reject(()=>rpc('e2_geran_verify',[d1.id,d1row.revision,{plate:'VGN2008',model:'RUSH',manufacture_year:'2021',chassis_no:'FICTIONAL2'},null,'']),'Unclear geran needs a checking note',/Explain in the note/);
  await reject(()=>rpc('e2_geran_verify',[d1.id,d1row.revision,{plate:'VGN2008',model:'RUSH',manufacture_year:'2021'},null,'Checked the clear Drive copy by eye.']),'Chassis number required to verify',/chassis/);
  let d1v=await rpc('e2_geran_verify',[d1.id,d1row.revision,{plate:'VGN2008',model:'RUSH',brand:'TOYOTA',manufacture_year:'2021',chassis_no:'FICTIONAL2'},null,'Checked the clear Drive copy by eye.']);
  check([d1v.verify_state,d1v.usable],['verified',true],'Admin verifies the geran');
  ts=await rpc('e2_geran_get',[up.id]);
  ts=await rpc('e2_geran_verify',[up.id,ts.revision,{plate:'TSX1234',model:'CITY',brand:'HONDA',manufacture_year:'2020',chassis_no:'FICTIONALCHASSIS1'},true,'']);
  check(ts.usable,true,'AI-read geran verified without extra note');
  let badRow=await rpc('e2_geran_get',[bad.id]);badRow=await rpc('e2_geran_reject',[bad.id,badRow.revision,'Wrong file uploaded to the folder']);
  check(badRow.verify_state,'rejected','Wrong geran can be rejected');

  // ---- case: undecided vehicle, handover, vehicle at submission
  await root();await makeCar('VGN-2008','Sold');
  const vgnCar=await scalar("select id from public.vehicles where plate='VGN-2008'");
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
  const setCase=(c,args)=>rpc('e2_finance_set_case_vehicle',[c.id,c.revision,args.geran??null,args.stock??null,args.price??null,args.with===undefined?'edda':args.with,args.note??'']);
  const caseRow=async()=>{await root();const r=await row('select * from public.finance_cases where id=$1',[c.id]);await as('office');return r};
  await as('sales');await reject(()=>setCase(c,{geran:ts.id}),'Salesman cannot choose the bank vehicle',/Submission Admin access/);
  await as('otherOffice');await reject(()=>setCase(c,{geran:ts.id}),'Unassigned Submission Admin cannot choose the vehicle',/Assigned/);
  await as('office');
  await reject(()=>setCase(c,{}),'Choose geran or stock car',/Choose a geran/);
  await reject(()=>setCase(c,{geran:ts.id,with:null}),'Who confirmed is required',/who confirmed/);
  await reject(()=>setCase(c,{geran:ts.id,with:'customer'}),'Only Salesman or Edda',/who confirmed/);
  await reject(()=>setCase(c,{geran:ts.id,stock:vgnCar}),'Geran and stock car plates must match',/Plate does not match/);
  await reject(()=>setCase(c,{geran:bad.id}),'Rejected geran cannot be used',/rejected/);

  // bank application before the vehicle is set
  await as('owner');const bank=await row('select * from public.e2_save_finance_institution($1,$2,$3)',[null,JSON.stringify({name:'Synthetic bank',kind:'bank',portal_url:'https://finance.example.com/apply',email_to:'synthetic-bank@example.test',required_documents:['Docs'],active:true}),null]);
  await as('office');
  let app=await row('select * from public.e2_save_finance_application($1,$2,$3,$4)',[c.id,null,JSON.stringify({institution_id:bank.id,assignee:ids.office,channel:'portal',attachment_ids:[],missing_documents:[],note:'FICTIONAL'}),null]);
  const appReview=a=>row('select * from public.e2_review_finance_application($1,$2,$3)',[a.id,a.revision,'FICTIONAL checked destination, contents and the geran.']);
  const submit=a=>row('select * from public.e2_record_finance_submission($1,$2,$3,$4,$5)',[a.id,a.revision,new Date().toISOString(),'FICTIONAL-REF','FICTIONAL portal confirmation recorded by staff.']);
  await reject(()=>appReview(app),'Bank submission review needs the geran',/attach its geran/);
  c=await caseRow();
  let cv=await setCase(c,{geran:ts.id,price:52000,note:'Test loan for customer capacity'});
  check([cv.geran_attached,cv.geran_verified,cv.test_loan,cv.stock.status,cv.confirmed_with],[true,true,true,'not_in_stock','edda'],'Test loan geran attached at submission');
  app=await appReview(app);check([app.status,app.reviewed_geran_id],['ready',ts.id],'Submission review records the geran used');
  // change before submission resets review
  c=await caseRow();cv=await setCase(c,{geran:d1.id,stock:vgnCar,with:'salesman'});
  check([cv.stock.status,cv.plate],['sold','VGN2008'],'Sold stock car with matching geran is allowed and labelled');
  app=await row('select * from public.finance_applications where id=$1',[app.id]).then(async r=>{await root();const x=await row('select * from public.finance_applications where id=$1',[app.id]);await as('office');return x});
  check(app.status,'draft','Vehicle change before submission sends the prepared application back to review');
  await reject(()=>submit(app),'Cannot record submission without new review',/Review the prepared application/);
  // geran content changes after review
  app=await appReview(app);
  await root();const changed=await drive('DRIVEFILE00001','VGN2008 TOYOTA RUSH S 1.5 (A) 2021 (MT,E2).pdf',md5('a2'),'VGN2008',false);
  check(changed.action,'store','Changed Drive file is copied again');await putObject(changed.path,2000,'application/pdf');await rpc('e2_geran_drive_stored',[changed.id,changed.path,md5('a2')]);
  check((await geran(d1.id)).verify_state,'unverified','Changed geran must be verified again');
  check(await scalar("select (detail->'cases')::text from public.vehicle_geran_events where event='drive_file_changed'"),JSON.stringify([c.id]),'Change lists the cases using this geran');
  await as('office');await reject(()=>submit(app),'Changed geran blocks recording',/verify the geran/);
  let d1g=await rpc('e2_geran_get',[d1.id]);await rpc('e2_geran_verify',[d1.id,d1g.revision,{plate:'VGN2008',model:'RUSH',manufacture_year:'2021',chassis_no:'FICTIONAL2'},null,'Re-checked the new Drive copy.']);
  await reject(()=>submit(app),'Reviewed geran version must match',/changed after the submission review/);
  app=await appReview(app);app=await submit(app);check(app.status,'submitted','Submission recorded with verified matching geran');
  await root();check((await row("select evidence from public.finance_events where event='submission_vehicle'")).evidence.plate,'VGN2008','Submission evidence records the vehicle');
  // change after submission -> notice
  await as('office');c=await caseRow();cv=await setCase(c,{geran:ts.id,note:'Customer switched car'});
  check(cv.notice_pending,true,'Vehicle change after submission flags bank notice');
  c=await caseRow();await reject(()=>rpc('e2_finance_ack_vehicle_notice',[c.id,c.revision,'ok']),'Notice acknowledgement needs details',/Record how/);
  cv=await rpc('e2_finance_ack_vehicle_notice',[c.id,c.revision,'Called bank officer and emailed new geran on 9 Dec.']);check(cv.notice_pending,false,'Admin records the bank was told');
  // Salesman view is limited
  await as('office');const ws=await scalar('select public.e2_finance_workspace($1)',[c.id]);check(!!ws.case_vehicle.geran,true,'Admin workspace has geran details');
  await root();await db.query("update public.finance_cases set salesperson=$2 where id=$1",[c.id,ids.sales]);await db.query("update public.intake_submissions set salesperson=$2 where id=$1",[caseIntake,ids.sales]);
  await as('sales');const sws=await scalar('select public.e2_finance_case_vehicle($1)',[c.id]).catch(e=>e.message);
  check(typeof sws==='object'?[sws.geran_attached,'geran' in sws,'note' in sws,sws.can_edit]:sws,[true,false,false,false],'Salesman sees only "geran attached", not the geran');
  await root();await db.query("update public.finance_cases set salesperson=$2 where id=$1",[c.id,ids.office]);await db.query("update public.intake_submissions set salesperson=$2 where id=$1",[caseIntake,ids.office]);
  // approved Test loan list
  await as('office');app=await row('select * from public.e2_record_finance_outcome($1,$2,$3,$4,$5,$6,$7,$8)',[app.id,app.revision,'approved',[],40000,3.25,60,'FICTIONAL written decision reviewed.']);
  check((await rpc('e2_geran_test_loan_approved',[])).length,0,'Approved list uses the geran actually reviewed (VGN2008 is not Test loan)');
  await root();await db.query("update public.vehicle_gerans set test_loan=true where id=$1",[d1.id]);await as('owner');
  const approved=await rpc('e2_geran_test_loan_approved',[]);
  check([approved.length,approved[0].geran.plate,approved[0].institution,Number(approved[0].offer_amount)],[1,'VGN2008','Synthetic bank',40000],'Test loan approved list shows model, bank and LOU amount');
  await as('sales');await reject(()=>rpc('e2_geran_test_loan_approved',[]),'Salesman cannot open the approved Test loan list',/Submission Admin/);

  // ---- daily dispatch capability
  await root();const token='e2geran_'+'a'.repeat(64);const dispatchId=await scalar("insert into public.vehicle_geran_dispatches(token_hash) values(encode(sha256(convert_to($1,'UTF8')),'hex')) returning id",[token]);
  check(await rpc('e2_claim_geran_dispatch',[dispatchId,'e2geran_'+'b'.repeat(64)]),null,'Wrong dispatch token is refused');
  check(await rpc('e2_claim_geran_dispatch',[dispatchId,token]),true,'Dispatch token works once');
  check(await rpc('e2_claim_geran_dispatch',[dispatchId,token]),null,'Dispatch token cannot be reused');
  check(await scalar("select has_function_privilege('authenticated','public.e2_claim_geran_dispatch(uuid,text)','execute')"),false,'Dispatch claim is service-only');
  // ---- rollback
  await root();await db.exec(fs.readFileSync('supabase/proposals/geran-library-rollback.sql','utf8'));
  check(await scalar("select count(*)::int from pg_proc where proname like 'e2_geran%' or proname in ('e2_finance_require_geran','e2_finance_set_case_vehicle')"),0,'Rollback removes geran functions');
  await root();check(/Choose a vehicle/.test(await scalar("select pg_get_functiondef('public.e2_finance_required_missing(uuid)'::regprocedure)")),true,'Rollback restores the handover vehicle check');
  check(/vehicle-gerans/.test(await scalar("select pg_get_functiondef('e2_document_private.resolve_document_download(text,uuid)'::regprocedure)")),false,'Rollback restores the document broker');
  check(/require_geran|case_vehicle/.test(await scalar("select pg_get_functiondef('public.e2_finance_workspace(uuid)'::regprocedure)")+await scalar("select pg_get_functiondef('public.e2_record_finance_submission(uuid,bigint,timestamptz,text,text)'::regprocedure)")),false,'Rollback restores workspace and submission');
  check(await scalar("select count(*)::int from storage.buckets where id='vehicle-gerans'"),1,'Rollback never deletes stored geran files');
  console.log(JSON.stringify({passed,local_only:true,steps:process.env.E2_TEST_VERBOSE==='1'?steps:undefined},null,2));
 }finally{await db.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
