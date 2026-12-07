const {PGlite}=require('@electric-sql/pglite');
const fs=require('node:fs');const assert=require('node:assert/strict');const {randomUUID}=require('node:crypto');
(async()=>{
 const db=new PGlite();let passed=0;
 const check=(actual,expected,label)=>{assert.deepEqual(actual,expected);passed++;console.log('PASS '+label)};
 const row=async(sql,args=[]) => (await db.query(sql,args)).rows[0];
 const scalar=async(sql,args=[])=>Object.values(await row(sql,args))[0];
 // Parent-row semantics used by the overview's PostgREST inner embed.
 const progressCases=async status=>(await db.query('select c.id from public.finance_cases c where c.handed_at is not null and exists (select 1 from public.finance_applications a where a.case_id=c.id and a.status=$1) order by c.handed_at desc,c.id limit 20',[status])).rows.map(c=>c.id);
 const taskConditions={all:'true',unassigned:'c.office_admin is null',needs_information:"(c.review_state='needs_information' or exists (select 1 from public.finance_applications a where a.case_id=c.id and a.status='needs_information'))",awaiting_lender:"exists (select 1 from public.finance_applications a where a.case_id=c.id and a.status in ('submitted','under_review'))"};
 const taskCases=async task=>(await db.query('select c.id from public.finance_cases c where c.handed_at is not null and '+taskConditions[task]+' order by c.handed_at desc,c.id')).rows.map(c=>c.id);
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
 await db.exec(fs.readFileSync('supabase/migrations/20261207033438_finance_followup_dates.sql','utf8'));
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
 const mkLoan=async({staff=sales,draft=false,who=customer}={})=>{
  await root();return scalar("insert into public.loan_applications(customer_id,vehicle_id,assigned_sales,vehicle_summary,details,applicant_type,status,submitted_at) values($1,$2,$3,'{\"price\":50000}', $4,'worker',$5,case when $5='Draft' then null else now() end) returning id",[who,car,staff,JSON.stringify(valid),draft?'Draft':'Submitted to E2']);
 };
 const mkIntake=async({staff=sales,draft=false,vehicle=car}={})=>{
  await root();const link=await scalar('insert into public.intake_links(vehicle_id,salesperson) values($1,$2) returning id',[vehicle,staff]);
  return scalar("insert into public.intake_submissions(link_id,write_hash,vehicle_id,salesperson,vehicle_summary,details,applicant_type,status,submitted_at) values($1,'abc'::bytea,$2,$3,'{\"price\":50000}',$4,'worker',$5,case when $5='Preparing' then null else now() end) returning id",[link,vehicle,staff,JSON.stringify(valid),draft?'Preparing':'Received by Salesman']);
 };
 const months=(await db.query("select to_char(current_date-n*interval '1 month','YYYY-MM') m from generate_series(1,6) n")).rows.map(x=>x.m);
 async function addFile(source,kind,category='ic_front',covered=[]){
  await root();const id=randomUUID(),path=source+'/'+id;
  if(kind==='loan')await db.query("insert into public.loan_documents(id,application_id,category,filename,mime_type,byte_size,covered_months,path,state) values($1,$2,$3,'Synthetic.pdf','application/pdf',123,$4,$5,'ready')",[id,source,category,covered,path]);
  else await db.query("insert into public.intake_files(id,submission_id,category,filename,mime_type,byte_size,covered_months,path,state) values($1,$2,$3,'Synthetic.pdf','application/pdf',123,$4,$5,'ready')",[id,source,category,covered,path]);
  await db.query('insert into storage.objects(bucket_id,name,metadata) values($1,$2,$3)',[kind==='loan'?'loan-documents':'intake-documents',path,JSON.stringify({size:123,mimetype:'application/pdf'})]);return id;
 }
 async function completeFiles(source,kind){const files=[];for(const category of ['ic_front','ic_back','driving_license','epf','payslip','bank_statement'])files.push(await addFile(source,kind,category,['payslip','bank_statement'].includes(category)?months.slice(0,3):[]));return files;}
 const loan=await mkLoan(),guest=await mkIntake(),crossLoan=await mkLoan({staff:sales2}),draftLoan=await mkLoan({draft:true}),draftGuest=await mkIntake({draft:true}),optionalGuest=await mkIntake({vehicle:null});
 const loanFiles=await completeFiles(loan,'loan'),guestFiles=await completeFiles(guest,'intake'),crossFiles=await completeFiles(crossLoan,'loan');
 const draftLoanFile=await addFile(draftLoan,'loan'),draftGuestFile=await addFile(draftGuest,'intake');
 await root();
 for(const source of [loan,crossLoan,draftLoan])await db.query("insert into public.loan_events(application_id,actor,event,note) values($1,$2,'Synthetic source event','Private source history')",[source,customer]);
 for(const source of [guest,draftGuest])await db.query("insert into public.intake_events(submission_id,actor,event,note) values($1,$2,'Synthetic source event','Private source history')",[source,sales]);
 await db.query("insert into public.customer_profiles(user_id,full_name,phone,privacy_version,privacy_accepted_at) values($1,'Private synthetic customer','60123456789','2026-09-13',now())",[other]);
 check(await scalar('select count(*)::int from public.finance_dispatchers'),0,'Migration seeds no real or synthetic coordinator grants');
 const open=async(kind,id)=>row('select * from public.e2_open_finance_case($1,$2)',[kind,id]);
 const getCase=async(id)=>row('select * from public.finance_cases where id=$1',[id]);
 const getApp=async(id)=>row('select * from public.finance_applications where id=$1',[id]);
 const review=async(c,complete=true,missing=[])=>row('select * from public.e2_review_finance_case($1,$2,$3,$3,$4,$5)',[c.id,c.revision,complete,missing,'Synthetic Salesman checked the current details, latest statement months and readable documents.']);
 const handoff=async(c,who=office)=>{
  c=await row('select * from public.e2_handoff_finance_case($1,$2,$3,$4)',[c.id,admin,'Synthetic checked coordinator handover',c.revision]);
  check(c.office_admin,null,'Coordinator handover does not silently assign Submission Admin');
  await as(admin);check(await scalar('select public.e2_finance_is_dispatcher()'),true,'Configured coordinator has dispatcher capability');
  await fail('select * from public.e2_save_finance_application($1,null,$2,null)',[c.id,'{}'],'Coordinator cannot prepare submissions before separate Admin assignment',/Assigned Office Admin access required/);
  c=await row('select * from public.e2_assign_finance_admin($1,$2,$3,$4)',[c.id,who,'Synthetic coordinator assigns submission Admin',c.revision]);
  await as(sales);return c;
 };
 const config={name:'Synthetic bank',kind:'bank',portal_url:'https://finance.example.com/apply',email_to:'synthetic-bank@example.test',required_documents:['Verified current identity and income documents'],active:true};
 const institution=async(target,payload,revision)=>row('select * from public.e2_save_finance_institution($1,$2,$3)',[target,JSON.stringify(payload),revision]);
 const appSave=async(c,id,payload,rev)=>row('select * from public.e2_save_finance_application($1,$2,$3,$4)',[c.id,id,JSON.stringify(payload),rev]);
 const appReview=async(a)=>row('select * from public.e2_review_finance_application($1,$2,$3)',[a.id,a.revision,'Synthetic human verified destination, contents and current attachment selection.']);
 const submit=async(a,overrides={})=>row('select * from public.e2_record_finance_submission($1,$2,$3,$4,$5)',[a.id,a.revision,overrides.at||new Date().toISOString(),overrides.ref??'SYNTHETIC-REF',overrides.evidence??'Synthetic manual portal confirmation or Sent-folder evidence, recorded by staff.']);
 const outcome=async(a,status='approved',overrides={})=>row('select * from public.e2_record_finance_outcome($1,$2,$3,$4,$5,$6,$7,$8)',[a.id,a.revision,status,overrides.missing||[],overrides.amount===undefined?40000:overrides.amount,overrides.rate===undefined?3.25:overrides.rate,overrides.months===undefined?60:overrides.months,overrides.note||'Synthetic written decision was reviewed by Office Admin.']);
 const choose=async(c,a,evidence='Synthetic customer chose this exact offer by phone at the documented time.',appRevision=a.revision)=>row('select * from public.e2_select_finance_offer($1,$2,$3,$4,$5)',[c.id,a.id,c.revision,appRevision,evidence]);
 const rejected=async(fn,label,pattern)=>{await assert.rejects(fn,pattern);passed++;console.log('PASS '+label)};
 await as(owner);await row('select * from public.e2_configure_finance_dispatcher($1,true,null)',[admin]);
 await as(admin);
 check(await scalar('select public.e2_finance_is_dispatcher()'),true,'Explicit Office Admin capability enables global coordination');
 check(await scalar('select count(*)::int from public.loan_applications'),2,'Coordinator lists all submitted untracked registered sources across Salesmen');
 check(await scalar('select count(*)::int from public.intake_submissions'),2,'Coordinator lists all submitted untracked guest sources');
 check(await scalar('select count(*)::int from public.loan_applications where id=$1',[draftLoan]),0,'Coordinator cannot read unsubmitted registered answers');
 check(await scalar('select count(*)::int from public.intake_submissions where id=$1',[draftGuest]),0,'Coordinator cannot read unsubmitted guest answers');
 check(await scalar('select count(*)::int from public.loan_documents'),12,'Coordinator reads ready registered files across Salesmen');
 check(await scalar('select count(*)::int from public.intake_files'),6,'Coordinator reads submitted guest file records');
 check(await scalar("select count(*)::int from storage.objects where bucket_id in ('loan-documents','intake-documents')"),18,'Coordinator downloads submitted files of both origins, excluding ready draft files');
 check(await scalar('select count(*)::int from public.loan_events'),2,'Coordinator reads registered source history through source RLS');
 check(await scalar('select count(*)::int from public.intake_events'),1,'Coordinator reads guest source history through source RLS');
 check(await scalar('select count(*)::int from public.loan_events where application_id=$1',[draftLoan]),0,'Registered draft history stays private');
 check(await scalar('select count(*)::int from public.intake_events where submission_id=$1',[draftGuest]),0,'Guest draft history stays private');
 check(await scalar('select public.e2_is_admin()'),false,'Coordinator capability grants no inventory-admin role');
 check(await scalar('select public.e2_can_read_stock()'),false,'Coordinator capability grants no internal stock access');
 check(await scalar('select count(*)::int from public.customer_profiles where user_id=$1',[other]),0,'Coordinator cannot enumerate unrelated private customer profiles');
 await fail('select * from auth.users',[],'Coordinator has no direct Auth-user enumeration');
 await fail('select * from public.e2_list_staff()',[],'Coordinator has no privileged account-directory access');
 await fail("select public.e2_update_staff($1,'admin',true,1)",[office],'Coordinator cannot grant user roles');
 await fail('select * from public.e2_configure_finance_dispatcher($1,true,null)',[office],'Coordinator cannot grant another coordinator capability');
 check((await db.query("update public.vehicles set model='Unauthorized edit' where id=$1 returning id",[car])).rows.length,0,'Coordinator cannot edit inventory');
 await fail("select * from public.e2_update_loan_status($1,'Ready for financier','Unauthorized legacy progression',1)",[crossLoan],'Global source reads do not grant legacy loan mutation');
 await fail('select public.e2_intake_handoff($1,$2,$3,1)',[guest,office,'Unauthorized legacy handover'],'Global guest reads do not grant Salesman handover');
 await as(null);await rejected(()=>open('loan',loan),'Anonymous cannot open finance case');await fail('select * from public.finance_cases',[],'Anonymous cannot read case data');
 await root();check(await scalar("select has_function_privilege('anon','public.e2_record_finance_submission(uuid,bigint,timestamptz,text,text)','execute')"),false,'New RPC is not leaked by permissive default grants');
 for(const signature of ['e2_finance_files(uuid)','e2_finance_lock_case(uuid,bigint,text)','e2_finance_lock_application(uuid,bigint)','e2_finance_invalidate_case(uuid,text)','e2_legacy_intake_handoff(uuid,uuid,text,bigint)','e2_legacy_update_loan_status(uuid,text,text,bigint)'])check(await scalar("select has_function_privilege('authenticated',$1,'execute')",['public.'+signature]),false,'Internal helper denied: '+signature);
 for(const user of [owner,sales,office,admin,customer]){await as(user);await rejected(()=>open('loan',draftLoan),'Registered drafts stay outside finance tracking');await rejected(()=>open('intake',draftGuest),'Guest drafts stay outside finance tracking');}
 for(const user of [office,office2,sales2,account,customer,other,inactive]){await as(user);await rejected(()=>open('loan',loan),'Unassigned/ineligible identity cannot open loan case');}
 await as(sales);let c=await open('loan',loan),g=await open('intake',guest);check((await open('loan',loan)).id,c.id,'Tracking the same submitted source is idempotent');check(c.salesperson,sales,'Source Salesman preserved on common case');
 await as(sales2);const otherCase=await open('loan',crossLoan);await as(sales);check(await scalar('select count(*)::int from public.finance_cases'),2,'Salesman sees only own tracked cases');
 for(const user of [office,office2,account,customer,other,inactive]){await as(user);check(await scalar('select count(*)::int from public.finance_cases'),0,'Unhanded case hidden from non-owner staff/customer');await rejected(()=>row('select public.e2_finance_workspace($1)',[c.id]),'Workspace rejects cross-case read');}
 await as(admin);check(await scalar('select count(*)::int from public.finance_cases'),3,'Coordinator sees submitted tracked cases before Salesman handoff across Salesmen');
 check((await scalar('select public.e2_finance_workspace($1)',[otherCase.id])).source.id,crossLoan,'Coordinator workspace reads another Salesman source');
 check((await open('loan',crossLoan)).id,otherCase.id,'Coordinator can reopen an existing cross-Salesman case without changing routing');
 await fail('select * from public.e2_rename_finance_case($1,$2,$3)',[otherCase.id,'Unauthorized globally visible rename',otherCase.revision],'Global coordinator read and dispatch capability cannot rename another Salesman case',/Assigned Salesman or Submission Admin/);
 await rejected(()=>review(c),'Global coordinator cannot perform the assigned Salesman review');
 await rejected(()=>row('select * from public.e2_handoff_finance_case($1,$2,$3,$4)',[c.id,admin,'Unauthorized coordinator self handover',c.revision]),'Global coordinator cannot bypass Salesman handoff');
 await fail('select * from public.e2_assign_finance_admin($1,$2,$3,$4)',[c.id,office,'Attempt assignment before Salesman handoff',c.revision],'Global coordinator cannot assign Admin before Salesman handoff',/Salesman handover required/);
 await as(sales);await fail("update public.finance_cases set case_name='Forged'",[],'Case direct writes denied');await fail("insert into public.finance_events(case_id,event) values($1,'Forged')",[c.id],'Audit direct inserts denied');await fail('delete from public.finance_events',[],'Audit deletion denied');
 await rejected(()=>handoff(c),'Handoff requires explicit completed review');await fail('select public.e2_intake_handoff($1,$2,$3,1)',[guest,office,'Legacy bypass'],'Legacy intake handoff blocked once tracked');await fail("select public.e2_update_loan_status($1,'Ready for financier','Legacy bypass',1)",[loan],'Legacy registered progression blocked once tracked');
 c=await review(c,false,['Customer address needs confirmation']);check(c.review_state,'needs_information','Salesman records missing information explicitly');check(await scalar('select status from public.loan_applications where id=$1',[loan]),'Needs information','Registered customer receives existing correction state');await rejected(()=>handoff(c),'Missing information blocks handoff');
 c=await review(c);check(c.review_state,'complete','Complete docs and explicit Salesman confirmations pass review');const stale=c;c=await row('select * from public.e2_rename_finance_case($1,$2,$3)',[c.id,'Synthetic financing case',c.revision]);await rejected(()=>review(stale),'Stale case revision is rejected');
 c=await handoff(c);check(c.office_admin,office,'Office assignment is separate from original Salesman');check(await scalar('select assigned_sales from public.loan_applications where id=$1',[loan]),sales,'Loan source Salesman is not replaced at handoff');
 g=await review(g);g=await handoff(g);check(await scalar('select office_admin from public.intake_submissions where id=$1',[guest]),office,'Guest source Office assignment stays synchronized');
 await as(office);check(await scalar('select count(*)::int from public.finance_cases'),2,'Office sees exactly handed-over cases');check(await scalar('select count(*)::int from public.loan_applications'),1,'Office can read handed-over registered source');check(await scalar('select count(*)::int from public.loan_documents where application_id=$1',[loan]),6,'Office sees handed-over private registered documents');check(await scalar("select count(*)::int from storage.objects where bucket_id='loan-documents'"),6,'Office storage read is limited to own handed-over loan');check(await scalar("select count(*)::int from storage.objects where bucket_id='intake-documents'"),6,'Office reads assigned guest private files');
 await rejected(()=>review(c),'Office cannot perform Salesman completeness check');await rejected(()=>handoff(c,office2),'Office cannot transfer own case');await fail("update public.loan_applications set details='{}'",[],'Office cannot edit customer answers');check(await scalar('select public.e2_is_admin()'),false,'Office has no inventory-admin permission');
 await as(office2);check(await scalar('select count(*)::int from public.loan_documents'),0,'Unassigned Office cannot query cross-case files');check(await scalar("select count(*)::int from storage.objects where bucket_id in ('loan-documents','intake-documents')"),0,'Unassigned Office cannot download either source kind');
 await as(owner);let bank=await institution(null,config,null);let credit=await institution(null,{...config,name:'Synthetic credit company',kind:'credit_company'},null);check(await scalar('select count(*)::int from public.finance_institutions'),2,'Institutions are configurable without seeded recipients');
 for(const url of ['javascript:alert(1)','http://finance.vendor.com','https://user:password@finance.vendor.com','https://127.0.0.1/x','https://localhost/x','https://finance.internal/x','https://finance.vendor.com:444/x','https://finance.vendor.com/\nBcc:test@example.test'])await rejected(()=>institution(null,{...config,portal_url:url},null),'Unsafe portal URL rejected: '+url.replaceAll('\n','\\n'));
 for(const email of ['test@example.test\r\nBcc:bad@example.test','a@example.test,b@example.test','Name <a@example.test>'])await rejected(()=>institution(null,{...config,email_to:email},null),'Injected/multiple email recipient rejected');
 await rejected(()=>institution(bank.id,config,999),'Institution stale revision rejected');await as(office);await rejected(()=>institution(null,config,null),'Only Super Admin configures institutions');
 const payload={institution_id:bank.id,assignee:office,channel:'email',email_subject:'Synthetic financing review',email_body:'Synthetic reviewed application contents, no real customer information.',attachment_ids:[loanFiles[0]],missing_documents:[],note:'Synthetic internal preparation'};
 let a=await appSave(c,null,payload,null);let portal=await appSave(c,null,{...payload,institution_id:credit.id,channel:'portal',attachment_ids:[]},null);check(a.status,'draft','Creating email is a draft and never marks submitted');check(a.email_to,config.email_to,'Email destination is snapshotted');check(portal.portal_url,config.portal_url,'Portal destination is snapshotted');check(await scalar('select count(*)::int from public.finance_applications where case_id=$1',[c.id]),2,'Two independent applications coexist for one case');
 await rejected(()=>appSave(c,null,{...payload,attachment_ids:[crossFiles[0]]},null),'Cross-case document attachments rejected');await rejected(()=>appSave(c,null,{...payload,email_subject:'Hello\nBcc: bad@example.test'},null),'Email subject header injection rejected');await rejected(()=>appSave(c,null,{...payload,assignee:inactive},null),'Inactive app assignee rejected');
 await rejected(()=>submit(a),'Draft cannot be recorded as actually submitted');await rejected(()=>outcome(a),'Draft cannot receive a fake approval');await rejected(()=>choose(c,a),'Unapproved offer cannot be selected');
 let noAttachments=await appSave(c,null,{...payload,attachment_ids:[]},null);await rejected(()=>appReview(noAttachments),'Email review requires a selected ready attachment');
 a=await appReview(a);portal=await appReview(portal);check(a.status,'ready','Human email review remains separate from actual submission');check(a.submitted_at,null,'Review does not create submission timestamp');
 await as(owner);bank=await institution(bank.id,{...config,email_to:'changed-recipient@example.test',portal_url:'https://new.example.com/apply'},bank.revision);await as(office);check((await getApp(a.id)).email_to,config.email_to,'Institution edits cannot silently change reviewed destination');await rejected(()=>submit(a),'Changed institution configuration blocks stale ready submission');a=await appSave(c,a.id,payload,a.revision);a=await appReview(a);check(a.email_to,'changed-recipient@example.test','Explicit save and re-review adopts current institution destination');
 await rejected(()=>submit(a,{ref:''}),'Actual submission requires external reference');await rejected(()=>submit(a,{evidence:'yes'}),'Actual submission requires detailed human evidence');await rejected(()=>submit(a,{at:new Date(Date.now()+600000).toISOString()}),'Future submission timestamp rejected');await rejected(()=>submit(a,{at:'2020-01-01T00:00:00Z'}),'Submission before source receipt rejected');
 a=await submit(a);check(a.status,'submitted','Actual human submission is explicitly recorded');check(Boolean(a.submitted_at&&a.submitted_by&&a.external_reference&&a.submission_evidence),true,'Actual submission fields all recorded');await rejected(()=>submit(a),'Actual submission cannot be recorded twice');await rejected(()=>appSave(c,a.id,payload,a.revision),'Submitted snapshot is immutable');
 portal=await submit(portal);a=await outcome(a,'needs_information',{missing:['Updated payslip']});check(a.missing_documents,['Updated payslip'],'Financier missing-document follow-up is per application');check((await getApp(portal.id)).status,'submitted','Other bank status is unaffected');
 check((await progressCases('needs_information')).includes(c.id),true,'Lender missing-information filter includes the authorized case');
 check((await progressCases('submitted')).includes(c.id),true,'Independent submitted bank also matches the same case');
 check((await progressCases('approved')).includes(c.id),false,'Unapproved case is not returned by approval filter');
 check((await taskCases('needs_information')).includes(c.id),true,'Bank missing-document request enters the task queue');
 check((await taskCases('awaiting_lender')).includes(c.id),true,'Another submitted bank puts the same case in waiting-for-reply tasks');
 // Temporary synthetic variations exercise the same predicates under actual RLS.
 await db.exec('begin');await root();
 await db.query("update public.finance_cases set review_state='needs_information',missing_items=array['Synthetic Salesman missing item'],office_admin=null where id=$1",[g.id]);
 await db.query("update public.finance_applications set status='under_review',missing_documents='{}' where id=$1",[a.id]);
 await as(admin);
 check((await taskCases('all')).includes(otherCase.id),false,'Global task queues exclude cases awaiting Salesman handover');
 check((await taskCases('unassigned')).includes(g.id),true,'Coordinator task queue includes handed-over case awaiting Admin');
 check((await taskCases('needs_information')).includes(g.id),true,'Salesman-only missing case is included without any bank rows');
 check((await taskCases('needs_information')).includes(c.id),false,'Resolved bank request leaves missing queue without borrowing other case requests');
 check((await taskCases('awaiting_lender')).filter(id=>id===c.id).length,1,'Submitted and under-review banks count as one waiting case');
 await as(office);
 check((await taskCases('unassigned')).includes(g.id),false,'Former assigned Admin cannot discover newly unassigned case via totals');
 check((await taskCases('needs_information')).includes(g.id),false,'Case-level OR cannot bypass current case RLS');
 await as(sales2);
 for(const task of Object.keys(taskConditions))check(await taskCases(task),[],'Unrelated Salesman cannot discover handed-over '+task+' tasks');
 await db.exec('rollback');await as(office);
 await rejected(()=>outcome(a,'approved',{amount:-1}),'Negative approval amount rejected');await rejected(()=>outcome(a,'approved',{rate:101}),'Out-of-range approval rate rejected');await rejected(()=>outcome(a,'approved',{months:121}),'Out-of-range approval tenure rejected');await rejected(()=>outcome(a,'approved',{amount:null}),'Approved offer requires amount');await rejected(()=>outcome(a,'approved',{missing:['Unresolved']}),'Approved offer cannot hide unresolved documents');
 a=await outcome(a);portal=await outcome(portal,'approved',{amount:42000,rate:3.75,months:72});c=await getCase(c.id);
 check((await progressCases('approved')).filter(id=>id===c.id).length,1,'Two matching bank approvals count as one parent case');
 check((await progressCases('needs_information')).includes(c.id),false,'Resolved missing-information status no longer matches');
 check((await taskCases('awaiting_lender')).includes(c.id),false,'Approved banks and remaining draft do not count as waiting for reply');
 const oldOffer=a;a=await outcome(a,'approved',{amount:39500});await rejected(()=>choose(c,a,undefined,oldOffer.revision),'Stale offer revision cannot record a different set of terms');await rejected(()=>choose(c,a,''),'Customer selection requires documented customer instruction');
 await rejected(()=>choose(otherCase,a),'Customer choice cannot cross cases');c=await choose(c,a);check(c.selected_application_id,a.id,'Customer-selected approved offer recorded on case');check((await getApp(portal.id)).status,'approved','Selecting one offer preserves the independent alternative');await rejected(()=>outcome(a,'rejected'),'Selected offer terms/outcome are locked');
 check(await scalar("select count(*)::int from public.finance_events where application_id=$1 and event='actual_submission_recorded'",[a.id]),1,'Exactly one immutable actual-submission audit record');await fail("update public.finance_events set note='Tampered'",[],'Confirmation audit cannot be edited');
 await root();const storedBefore=await getCase(c.id);await db.query("update storage.objects set last_accessed_at=now() where bucket_id='loan-documents' and name=$1",[loan+'/'+loanFiles[0]]);check((await getCase(c.id)).revision,storedBefore.revision,'Storage access bookkeeping does not invalidate checked documents');await as(office);
 check((await getApp(a.id)).attachment_manifest[0].filename,'Synthetic.pdf','Reviewed email keeps immutable attachment filename manifest');
 await as(admin);check(await scalar('select count(*)::int from public.intake_submissions where id=$1',[guest]),1,'Coordinator can read handed-over guest source');check(await scalar("select count(*)::int from storage.objects where bucket_id='intake-documents'"),6,'Coordinator can read its handed-over guest documents');check(await scalar('select count(*)::int from public.loan_applications where id=$1',[loan]),1,'Coordinator can read handed-over registered source');await rejected(()=>outcome(portal),'Coordinator still cannot mutate submissions after assigning another Admin',/Assigned Office Admin access required/);
 await as(owner);await row('select * from public.e2_configure_finance_dispatcher($1,true,null)',[office2]);
 await as(office2);check(await scalar('select public.e2_finance_is_dispatcher()'),true,'Second configured dispatcher has global routing capability');check(await scalar('select count(*)::int from public.finance_cases'),3,'Global coordinator sees cases routed to a different receiving coordinator');
 c=await row('select * from public.e2_assign_finance_admin($1,$2,$3,$4)',[c.id,office2,'Synthetic cross-coordinator assignment',c.revision]);check(c.coordinator,admin,'Cross-coordinator assignment preserves original receiving coordinator audit');
 await as(admin);c=await row('select * from public.e2_assign_finance_admin($1,$2,$3,$4)',[c.id,office2,'Synthetic reassignment to another submission Admin',c.revision]);g=await row('select * from public.e2_assign_finance_admin($1,$2,$3,$4)',[g.id,office2,'Synthetic guest reassignment',g.revision]);
 await as(office);check(await scalar('select count(*)::int from public.finance_cases'),0,'Former Admin loses case access immediately on reassignment');check(await scalar('select count(*)::int from public.loan_applications'),0,'Former Admin loses registered source access');check(await scalar('select count(*)::int from public.intake_submissions'),0,'Former Admin loses guest source access');check(await scalar("select count(*)::int from storage.objects where bucket_id in ('loan-documents','intake-documents')"),0,'Former Admin loses both sources private downloads');await rejected(()=>outcome(portal),'Former Admin cannot update previously assigned applications');
 check(await progressCases('approved'),[],'Lender filtering cannot restore a former Admin access after reassignment');
 for(const task of Object.keys(taskConditions))check(await taskCases(task),[],'Reassignment revokes previous Admin '+task+' task visibility');
 await as(office2);check(await scalar('select count(*)::int from public.finance_cases'),3,'Assigned Admin with global capability still sees all submitted cases');
 await as(owner);await row('select * from public.e2_configure_finance_dispatcher($1,false,1)',[office2]);
 await as(office2);check(await scalar('select count(*)::int from public.finance_cases'),2,'Capability revocation leaves only authorized assigned Admin cases');check(await scalar('select count(*)::int from public.loan_applications'),1,'Capability revocation removes unassigned registered source reads');check(await scalar("select count(*)::int from storage.objects where bucket_id='loan-documents'"),6,'Capability revocation preserves only assigned registered downloads');
 await fail('select * from public.e2_assign_finance_admin($1,$2,$3,$4)',[c.id,office,'Attempt to reassign without global capability',c.revision],'Assigned Admin without capability cannot reassign another Admin');
 await as(admin);c=await row('select * from public.e2_assign_finance_admin($1,$2,$3,$4)',[c.id,office,'Synthetic return assignment',c.revision]);g=await row('select * from public.e2_assign_finance_admin($1,$2,$3,$4)',[g.id,office,'Synthetic guest return assignment',g.revision]);
 await as(owner);await row('select * from public.e2_configure_finance_dispatcher($1,false,1)',[admin]);await as(admin);check(await scalar('select count(*)::int from public.finance_cases'),0,'Revoking coordinator capability removes all global case reads');check(await scalar("select count(*)::int from storage.objects where bucket_id in ('loan-documents','intake-documents')"),0,'Revoked coordinator cannot download case files');await fail('select * from public.e2_assign_finance_admin($1,$2,$3,$4)',[c.id,office2,'Revoked dispatcher attempt',c.revision],'Revoked coordinator cannot assign an Admin');
 await as(admin);check(await scalar('select count(*)::int from public.loan_applications'),0,'Revoked coordinator loses untracked and tracked registered source reads');check(await scalar('select count(*)::int from public.intake_submissions'),0,'Revoked coordinator loses untracked and tracked guest source reads');check(await scalar('select count(*)::int from public.loan_events'),0,'Revoked coordinator loses registered history');check(await scalar('select count(*)::int from public.intake_events'),0,'Revoked coordinator loses guest history');await rejected(()=>scalar('select public.e2_finance_workspace($1)',[c.id]),'Revoked coordinator cannot use workspace snapshot');
 await as(owner);await row('select * from public.e2_configure_finance_dispatcher($1,true,2)',[admin]);
 await db.query("select public.e2_update_staff($1,'sales',true,1)",[admin]);
 await as(admin);check(await scalar('select public.e2_finance_is_dispatcher()'),false,'Ineligible membership role immediately disables still-active capability');check(await scalar('select count(*)::int from public.finance_cases'),0,'Coordinator role change removes all unrelated case reads');check(await scalar('select count(*)::int from public.loan_applications'),0,'Coordinator role change removes global registered source reads');check(await scalar('select count(*)::int from public.intake_submissions'),0,'Coordinator role change removes global guest source reads');check(await scalar("select count(*)::int from storage.objects where bucket_id in ('loan-documents','intake-documents')"),0,'Coordinator role change removes global private downloads');await fail('select * from public.e2_assign_finance_admin($1,$2,$3,$4)',[c.id,office2,'Role changed coordinator assignment attempt',c.revision],'Coordinator role change immediately removes dispatch writes');
 await as(owner);await db.query("select public.e2_update_staff($1,'office_admin',false,2)",[admin]);
 await as(admin);check(await scalar('select public.e2_finance_is_dispatcher()'),false,'Inactive membership immediately disables coordinator capability');check(await scalar('select count(*)::int from public.finance_cases'),0,'Inactive coordinator loses all case reads');await fail('select * from public.e2_assign_finance_admin($1,$2,$3,$4)',[c.id,office2,'Inactive coordinator assignment attempt',c.revision],'Inactive coordinator cannot dispatch');
 await as(owner);await db.query("select public.e2_update_staff($1,'office_admin',true,3)",[admin]);await as(office);await fail('select * from public.e2_configure_finance_dispatcher($1,true,null)',[office],'Submission Admin cannot grant dispatcher capability');
 const workspace=await scalar('select public.e2_finance_workspace($1)',[c.id]);check(workspace.case.case_name,'Synthetic financing case','Workspace returns configured case name');check(workspace.source.id,loan,'Workspace returns source inside the same stable snapshot');check(workspace.files.map(f=>f.id).sort(),loanFiles.slice().sort(),'Workspace returns only same-case current ready files');check(workspace.staff.some(x=>x.user_id===sales),true,'Workspace includes original Salesman name');check(workspace.history.some(x=>x.event==='customer_offer_selected'),true,'Workspace includes customer confirmation history');
 check(workspace.history.every(e=>e.case_id===c.id),true,'Workspace history contains only this authorized case');
 check(workspace.history.every((e,n,events)=>n===0||Number(events[n-1].id)>Number(e.id)),true,'History order uses descending event IDs even for same-time writes');
 const lenderHistory=workspace.history.filter(e=>e.application_id===a.id);
 check(lenderHistory.filter(e=>e.event==='financier_approved').map(e=>e.evidence.offer_amount),[39500,40000],'Earlier offer terms survive a later revised approval');
 check(lenderHistory.find(e=>e.event==='financier_needs_information').evidence.missing_documents,['Updated payslip'],'Earlier lender missing items survive resolution and approval');
 check(workspace.history.filter(e=>e.application_id===portal.id&&e.event==='financier_approved').map(e=>e.evidence.offer_amount),[42000],'Independent application retains its own historical offer');
 check(lenderHistory.find(e=>e.event==='actual_submission_recorded').evidence.external_reference,a.external_reference,'History preserves actual submission reference after later follow-up');
 const guestSnapshot=await scalar('select public.e2_finance_workspace($1)',[g.id]);check('write_hash' in guestSnapshot.source,false,'Guest workspace omits secret write hash');
 await as(sales);await rejected(()=>appSave(c,null,payload,null),'Salesman cannot write Office submission drafts');check(await scalar('select count(*)::int from public.finance_applications where case_id=$1',[c.id]),3,'Assigned Salesman can inspect own case applications');
 await as(owner);await db.query("select public.e2_update_staff($1,'office_admin',false,1)",[office]);await as(office);check(await scalar('select count(*)::int from public.finance_cases'),0,'Office deactivation immediately revokes case reads');check(await scalar('select count(*)::int from public.finance_applications'),0,'Office deactivation revokes application reads');check(await scalar("select count(*)::int from storage.objects where bucket_id in ('loan-documents','intake-documents')"),0,'Office deactivation revokes all case downloads');await rejected(()=>outcome(portal),'Office deactivation revokes write RPCs');
 await as(owner);await db.query("select public.e2_update_staff($1,'office_admin',true,2)",[office]);
 // A separate active registered case exercises customer-owned replacement after completion.
 const mutable=await mkLoan();const mutableFiles=await completeFiles(mutable,'loan');await as(sales);let m=await open('loan',mutable);m=await review(m);m=await handoff(m);await as(office);let pending=await appSave(m,null,{...payload,attachment_ids:[mutableFiles[0]]},null);pending=await appReview(pending);const untouchedDraft=await appSave(m,null,{...payload,attachment_ids:[mutableFiles[1]]},null);
 await as(sales);m=await review(m,false,['Customer must correct address']);await as(customer);let source=await row('select * from public.loan_applications where id=$1',[mutable]);await row('select * from public.e2_save_loan($1,$2,2,$3)',[mutable,JSON.stringify({...valid,address:'Synthetic changed address'}),source.revision]);
 await as(sales);m=await getCase(m.id);check(m.review_state,'pending','Customer correction invalidates previous Salesman review');check((await getApp(pending.id)).status,'draft','Customer correction invalidates ready submission review');await rejected(()=>handoff(m),'Changed source cannot reuse old completeness check');
 await as(customer);source=await row('select * from public.loan_applications where id=$1',[mutable]);await row('select * from public.e2_save_loan($1,$2,2,$3)',[mutable,JSON.stringify({...valid,name:''}),source.revision]);await as(sales);m=await getCase(m.id);await rejected(()=>review(m),'Manual checkboxes cannot override incomplete customer details');await as(customer);source=await row('select * from public.loan_applications where id=$1',[mutable]);await row('select * from public.e2_save_loan($1,$2,2,$3)',[mutable,JSON.stringify(valid),source.revision]);await as(sales);m=await review(await getCase(m.id));await as(office);await rejected(()=>appReview(untouchedDraft),'Stale unreviewed draft revision cannot approve an old packet after fresh source check',/Application changed/);await as(sales);check(m.office_admin,office,'Corrected review retains assigned Submission Admin');await rejected(()=>handoff(m),'Original Salesman cannot reroute an already handed-over case');m=await review(m,false,['Synthetic replacement now requested']);
 await as(customer);const removed=await scalar('select public.e2_remove_document($1)',[mutableFiles[0]]);await as(sales);m=await getCase(m.id);check(m.review_state,'pending','Customer file removal invalidates completed review');m=await review(m);check(m.review_state,'needs_information','Missing required source file prevents complete review');
 await as(customer);const newDoc=await row("select * from public.e2_reserve_document($1,'ic_front','Replacement.pdf','application/pdf',123,array[]::text[],true)",[mutable]);await db.query("insert into storage.objects(bucket_id,name,metadata) values('loan-documents',$1,'{\"size\":123,\"mimetype\":\"application/pdf\"}')",[newDoc.path]);await row('select * from public.e2_finish_document($1,null)',[newDoc.id]);await as(sales);m=await review(await getCase(m.id));check(m.review_state,'complete','Current replacement can pass a fresh explicit check');check(m.office_admin,office,'Fresh completeness check preserves coordinator routing');check(await scalar('select status from public.loan_applications where id=$1',[mutable]),'Ready for financier','Fresh review closes customer correction upload window');
 await as(customer);await fail('select public.e2_remove_document($1)',[newDoc.id],'Customer cannot remove checked files after completed handed-over review');await fail("select * from public.e2_reserve_document($1,'ic_front','Blocked.pdf','application/pdf',123,array[]::text[],true)",[mutable],'Customer cannot reserve replacement after completed handed-over review');
 await as(office);await rejected(async()=>appSave(m,pending.id,{...payload,attachment_ids:[mutableFiles[0]]},(await getApp(pending.id)).revision),'Removed original cannot remain email attachment');pending=await appSave(m,pending.id,{...payload,attachment_ids:[newDoc.id]},(await getApp(pending.id)).revision);pending=await appReview(pending);
 await root();await db.query("update storage.objects set metadata='{\"size\":124,\"mimetype\":\"application/pdf\"}' where bucket_id='loan-documents' and name=$1",[newDoc.path]);await as(office);check((await getApp(pending.id)).status,'draft','Storage-object mutation invalidates prepared application');await rejected(()=>submit(pending),'Stale prepared app cannot submit after storage mutation');
 await as(sales);let opt=await open('intake',optionalGuest);opt=await review(opt);check(opt.review_state,'needs_information','Guest without vehicle/files remains a hard completeness blocker');await rejected(()=>handoff(opt),'Optional-vehicle guest cannot hand off without later completeness');
 await as(owner);await fail('select * from public.e2_assign_loan($1,$2,(select revision from public.loan_applications where id=$1))',[loan,office2],'Tracked registered loans cannot replace Salesman with Office Admin');
 await row('select * from public.e2_assign_loan($1,$2,(select revision from public.loan_applications where id=$1))',[loan,sales2]);await as(sales);check(await scalar('select count(*)::int from public.finance_cases where id=$1',[c.id]),0,'Reassigned former Salesman immediately loses case access');await as(sales2);check((await getCase(c.id)).salesperson,sales2,'Source Salesman reassignment synchronizes bridge');check((await getCase(c.id)).review_state,'pending','Salesman reassignment requires fresh review');
 await as(owner);await row("select public.e2_update_staff($1,'office_admin',true,1)",[sales2]);await as(sales2);check(await scalar('select count(*)::int from public.finance_cases'),0,'A Salesman role change immediately removes tracked case access');check(await scalar('select count(*)::int from public.loan_applications where id=$1',[loan]),0,'Legacy loan policy cannot restore access to a demoted Salesman');check(await scalar("select count(*)::int from storage.objects where bucket_id='loan-documents'"),0,'Legacy file policy cannot restore access to a demoted Salesman');
 await as(owner);await row("select public.e2_update_staff($1,'sales',true,2)",[sales2]);
 const legacyGuest=await mkIntake();await as(sales);await db.query('select public.e2_intake_handoff($1,$2,$3,1)',[legacyGuest,office,'Synthetic legacy handover retained']);await rejected(()=>open('intake',legacyGuest),'Legacy handover cannot bypass the new coordinator stage',/Legacy handed-over case needs reviewed coordinator migration/);await as(office);check(await scalar('select count(*)::int from public.intake_submissions where id=$1',[legacyGuest]),1,'Rejected legacy adoption does not revoke existing office access');await db.query("select public.e2_intake_progress($1,'Submitted to financier','Synthetic legacy evidence retained',2)",[legacyGuest]);check(await scalar('select status from public.intake_submissions where id=$1',[legacyGuest]),'Submitted to financier','Untracked guest legacy workflow remains available after adoption guard');
 // Legacy untracked paths still work, and cannot be called via renamed implementation RPCs.
 const legacy=await mkLoan();await as(sales);await row("select * from public.e2_update_loan_status($1,'Ready for financier','Synthetic legacy documents reviewed',1)",[legacy]);check(await scalar('select status from public.loan_applications where id=$1',[legacy]),'Ready for financier','Untracked registered legacy workflow remains compatible');
 // Global coordination covers adoption and routing across both origins and receiving coordinators.
 const adoptedLoan=await mkLoan({staff:sales2,who:other}),adoptedGuest=await mkIntake({staff:sales2});
 const adoptedLoanFiles=await completeFiles(adoptedLoan,'loan'),adoptedGuestFiles=await completeFiles(adoptedGuest,'intake');
 await root();await db.query("insert into public.loan_events(application_id,actor,event) values($1,$2,'Cross-Salesman synthetic receipt')",[adoptedLoan,other]);await db.query("insert into public.intake_events(submission_id,actor,event) values($1,$2,'Cross-Salesman synthetic receipt')",[adoptedGuest,sales2]);
 await as(admin);check(await scalar('select count(*)::int from public.loan_applications where id=$1',[adoptedLoan]),1,'Coordinator reads an untracked registered source owned by another customer');check(await scalar('select count(*)::int from public.intake_submissions where id=$1',[adoptedGuest]),1,'Coordinator reads an untracked guest source of another Salesman');
 check(await scalar('select count(*)::int from public.loan_documents where application_id=$1',[adoptedLoan]),6,'Coordinator reads untracked cross-Salesman loan file details');check(await scalar('select count(*)::int from public.intake_files where submission_id=$1',[adoptedGuest]),6,'Coordinator reads untracked cross-Salesman guest file details');
 check(await scalar('select count(*)::int from public.loan_events where application_id=$1',[adoptedLoan]),1,'Coordinator reads untracked cross-Salesman registered history');check(await scalar('select count(*)::int from public.intake_events where submission_id=$1',[adoptedGuest]),1,'Coordinator reads untracked cross-Salesman guest history');
 let al=await open('loan',adoptedLoan),ag=await open('intake',adoptedGuest);
 for(const adopted of [al,ag]){check(adopted.salesperson,sales2,'Global coordinator adoption preserves the configured Salesman');check([adopted.handed_at,adopted.coordinator,adopted.office_admin],[null,null,null],'Adoption never fabricates a handover or Admin assignment');await rejected(()=>review(adopted),'Adoption does not let coordinator certify Salesman completeness');await fail('select * from public.e2_assign_finance_admin($1,$2,$3,$4)',[adopted.id,office,'Synthetic premature global assignment',adopted.revision],'Adopted case still requires Salesman handover before Admin assignment',/Salesman handover required/);}
 await as(owner);await row('select * from public.e2_configure_finance_dispatcher($1,true,2)',[office2]);
 await as(sales2);al=await review(al);ag=await review(ag);
 al=await row('select * from public.e2_handoff_finance_case($1,$2,$3,$4)',[al.id,office2,'Synthetic handover to alternate receiving coordinator',al.revision]);ag=await row('select * from public.e2_handoff_finance_case($1,$2,$3,$4)',[ag.id,office2,'Synthetic guest handover to alternate receiving coordinator',ag.revision]);
 await as(admin);check((await getCase(al.id)).coordinator,office2,'Global coordinator sees registered case received by another coordinator');check((await getCase(ag.id)).coordinator,office2,'Global coordinator sees guest case received by another coordinator');
 const globalLoanSnapshot=await scalar('select public.e2_finance_workspace($1)',[al.id]),globalGuestSnapshot=await scalar('select public.e2_finance_workspace($1)',[ag.id]);
 check(globalLoanSnapshot.files.map(f=>f.id).sort(),adoptedLoanFiles.slice().sort(),'Global workspace snapshot contains cross-Salesman loan files');check(globalGuestSnapshot.files.map(f=>f.id).sort(),adoptedGuestFiles.slice().sort(),'Global workspace snapshot contains cross-Salesman guest files');check('write_hash' in globalGuestSnapshot.source,false,'Global workspace keeps guest secret hash out of response');check(globalGuestSnapshot.history.some(e=>e.event==='coordinator_handoff'),true,'Global workspace exposes cross-coordinator handover history');check(globalLoanSnapshot.staff.some(staff=>[customer,other].includes(staff.user_id)),false,'Coordinator choices do not enumerate customer accounts');check(globalLoanSnapshot.staff.some(staff=>'email' in staff),false,'Coordinator choices contain no Auth account email metadata');check(await scalar("select provolatile from pg_proc where oid='public.e2_finance_workspace(uuid)'::regprocedure"),'s','Workspace uses one stable database snapshot');
 await rejected(()=>appSave(al,null,{...payload,attachment_ids:[adoptedLoanFiles[0]]},null),'Global coordinator cannot prepare a submission without separate Admin assignment',/Assigned Office Admin access required/);
 al=await row('select * from public.e2_assign_finance_admin($1,$2,$3,$4)',[al.id,office,'Synthetic global assignment across receiving coordinators',al.revision]);ag=await row('select * from public.e2_assign_finance_admin($1,$2,$3,$4)',[ag.id,office,'Synthetic global guest assignment across receiving coordinators',ag.revision]);check(al.coordinator,office2,'Cross-coordinator loan routing retains original receiving coordinator');check(ag.coordinator,office2,'Cross-coordinator guest routing retains original receiving coordinator');
 await as(office);let globalApp=await appSave(al,null,{...payload,attachment_ids:[adoptedLoanFiles[0]]},null);globalApp=await appReview(globalApp);let globalGuestApp=await appSave(ag,null,{...payload,attachment_ids:[adoptedGuestFiles[0]]},null);globalGuestApp=await appReview(globalGuestApp);
 await as(office);al=await row('select * from public.e2_rename_finance_case($1,$2,$3)',[al.id,…10546 tokens truncated…age})=>{
  await install(page,{role:'office_admin',userId:ids.coordinator});
  await form(page,'assign-admin').locator('[name="note"]').fill('Synthetic sign-out discard.');
  await answerDiscard(page,()=>page.locator('#financeSignOut').click(),true);
  await expectPrivateUICleared(page);
  expect(await calls(page,'signOut')).toHaveLength(1);
  expect(await page.evaluate(()=>!window.dispatchEvent(new Event('beforeunload',{cancelable:true})))).toBe(false);
});

test('unsaved guard: read-only loads do not warn, but an unfinished save remains protected through reload',async({page})=>{
  await install(page,{role:'sales',tracking:false,handed:false});
  const blocked=()=>page.evaluate(()=>!window.dispatchEvent(new Event('beforeunload',{cancelable:true})));
  expect(await blocked()).toBe(false);
  await page.evaluate(()=>window.__financeFixture.defer.push('load','start'));
  await page.getByRole('button',{name:'Refresh case',exact:true}).click();
  expect(await blocked()).toBe(false);
  await release(page,'load',2);
  await page.getByRole('button',{name:'Start case tracking',exact:true}).click();
  expect(await blocked()).toBe(true);
  await release(page,'start');
  await expect.poll(async()=> (await calls(page,'load')).length).toBe(3);
  expect(await blocked()).toBe(true);
  await release(page,'load',3);
  expect(await blocked()).toBe(false);
});

test('unsaved guard: account change clears unsaved private inputs without requesting confirmation',async({page})=>{
  await install(page,{role:'office_admin',userId:ids.coordinator});
  await form(page,'assign-admin').locator('[name="note"]').fill('Synthetic old-account note.');
  const dialogs=[];page.on('dialog',async d=>{dialogs.push(d.type());await d.dismiss();});
  await page.evaluate(()=>window.__financeFixture.auth('USER_UPDATED',{user:{id:'different-authenticated-user'}}));
  await expectPrivateUICleared(page);
  expect(dialogs).toEqual([]);
  expect(await page.evaluate(()=>!window.dispatchEvent(new Event('beforeunload',{cancelable:true})))).toBe(false);
});

test('unsaved guard: confirmed page exit during a save clears inputs and the pending leave warning',async({page})=>{
  await install(page,{defer:['saveApplication']});
  const draft=await fillDraft(page,'email');
  await draft.getByRole('button').click();
  await expect.poll(async()=> (await calls(page,'saveApplication')).length).toBe(1);
  await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true})));
  await expect(page.locator('#financeMain')).toBeEmpty();
  expect(await page.evaluate(()=>!window.dispatchEvent(new Event('beforeunload',{cancelable:true})))).toBe(false);
  await release(page,'saveApplication');
  await expect(page.locator('#financeMain')).toBeEmpty();
  expect(await calls(page,'load')).toHaveLength(1);
});

test('case refresh: blocks stale assignment and repeated refresh until the new case arrives',async({page})=>{
  await install(page,{role:'office_admin',userId:ids.coordinator});
  const assign=form(page,'assign-admin');
  await assign.locator('[name="office"]').selectOption(ids.other);
  await assign.locator('[name="note"]').fill('Synthetic reassignment awaiting fresh case.');
  await assign.locator('[name="access"]').check();
  await page.evaluate(()=>window.__financeFixture.defer.push('load'));
  await answerDiscard(page,()=>page.getByRole('button',{name:'Refresh case',exact:true}).click(),true);
  await expect(page.locator('#financeMain')).toHaveAttribute('aria-busy','true');
  await expect(assign.locator('[name="office"]')).toBeDisabled();
  await expect(assign.getByRole('button')).toBeDisabled();
  await page.evaluate(()=>{
    document.getElementById('financeRefresh').onclick();
    document.querySelector('form[data-action="assign-admin"]').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
  });
  expect(await calls(page,'load')).toHaveLength(2);
  expect(await calls(page,'assignAdmin')).toEqual([]);
  await release(page,'load',2);
  await expect(page.locator('#financeMain')).toHaveAttribute('aria-busy','false');
  await expect(assign.locator('[name="office"]')).toBeEnabled();
  await expect(assign.getByRole('button')).toBeDisabled();
  await assign.locator('[name="office"]').selectOption(ids.other);
  await expect(assign.getByRole('button')).toBeEnabled();
});

test('case refresh: failed reload clears old controls and retry restores interaction',async({page})=>{
  await install(page);
  await page.evaluate(()=>{const s=window.__financeFixture;s.defer.push('load');s.failures.load='Synthetic refresh access failure.';});
  await page.getByRole('button',{name:'Refresh case',exact:true}).click();
  await expect(page.locator('#financeMain')).toHaveAttribute('aria-busy','true');
  await release(page,'load',2);
  await expect(page.getByRole('heading',{name:'Case unavailable.',exact:true})).toBeVisible();
  await expect(page.locator('#financeMain form')).toHaveCount(0);
  await expect(page.locator('#financeMain')).toHaveAttribute('aria-busy','false');
  await page.evaluate(()=>{const s=window.__financeFixture;delete s.failures.load;s.defer=[];});
  await page.getByRole('button',{name:'Check again',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Synthetic test applicant',exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'Refresh case',exact:true})).toBeEnabled();
  await expect(page.locator('#financeMain')).toHaveAttribute('aria-busy','false');
});

test('case refresh: successful save stays locked through its reload and then unlocks new controls',async({page})=>{
  await install(page);
  const draft=await fillDraft(page,'portal');
  await page.evaluate(()=>window.__financeFixture.defer.push('load'));
  await draft.getByRole('button',{name:'Create application draft',exact:true}).click();
  await expect.poll(async()=> (await calls(page,'load')).length).toBe(2);
  await expect(draft.locator('[name="assignee"]')).toBeDisabled();
  await draft.evaluate(node=>node.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
  expect(await calls(page,'saveApplication')).toHaveLength(1);
  await release(page,'load',2);
  await expect(page.locator('#financeMain')).toHaveAttribute('aria-busy','false');
  await expect(page.getByRole('button',{name:'Refresh case',exact:true})).toBeEnabled();
  await expect.poll(async()=> (await state(page)).applications.length).toBe(1);
  await summary(page,'Add an institution application').click();
  await expect(form(page,'save-application').filter({has:page.locator('button', {hasText:'Create application draft'})}).locator('[name="assignee"]')).toBeEnabled();
});

test('case refresh: signing out during a manual reload cannot restore old controls',async({page})=>{
  await install(page);
  await page.evaluate(()=>window.__financeFixture.defer.push('load'));
  await page.getByRole('button',{name:'Refresh case',exact:true}).click();
  await expect(page.locator('#financeMain')).toHaveAttribute('aria-busy','true');
  await page.locator('#financeSignOut').click();
  await expectPrivateUICleared(page);
  await release(page,'load',2);
  await expectPrivateUICleared(page);
  await expect(page.locator('#financeMain')).toHaveAttribute('aria-busy','false');
});

async function duplicateStaffNames(page) {
  await page.evaluate(() => {
    const s=window.__financeFixture;
    s.staff.forEach(p=>{p.display_name='Same Staff Name';});
    s.staff.find(p=>p.user_id===s.ids.super).display_name='  ';
  });
  await page.getByRole('button',{name:'Refresh case',exact:true}).click();
  await expect(page.locator('.financeMessage')).toContainText('Case refreshed');
}

for(const width of [390,1280]) test(`staff identity: duplicate-name assignment remains identifiable at ${width}px`,async({page})=>{
  await page.setViewportSize({width,height:844});
  await install(page,{role:'office_admin',userId:ids.coordinator});
  await duplicateStaffNames(page);
  const assign=form(page,'assign-admin'), select=assign.getByRole('combobox',{name:'Responsible Submission Admin',exact:true});
  await expect(select.locator(`option[value="${ids.office}"]`)).toContainText(`Same Staff Name · ${ids.office}`);
  await expect(select.locator(`option[value="${ids.other}"]`)).toContainText(`Same Staff Name · ${ids.other}`);
  await expect(select.locator(`option[value="${ids.super}"]`)).toContainText(`Staff account · ${ids.super}`);
  await expect(assign.locator('[data-staff-identity]')).toContainText(ids.office);
  await select.selectOption('');
  await expect(assign.locator('[data-staff-identity]')).toContainText('尚未选择员工');
  await select.selectOption(ids.other);
  await expect(assign.locator('[data-staff-identity]')).toHaveText(`Selected account / 所选账号：Same Staff Name · ${ids.other} · Inventory Admin`);
  expect(await calls(page,'assignAdmin')).toEqual([]);
  await expectNoOverflow(page);
  await assign.screenshot({path:`test-results/staff-identity-${width}.png`});
  await assign.locator('[name="note"]').fill('Synthetic duplicate-name account checked.');
  await assign.locator('[name="access"]').check();
  await assign.getByRole('button').click();
  await expect.poll(async()=> (await state(page)).financeCase.office_admin).toBe(ids.other);
  expect((await calls(page,'assignAdmin'))[0].args[1]).toBe(ids.other);
});

test('staff identity: coordinator handover shows and sends the chosen account',async({page})=>{
  await install(page,{role:'sales',handed:false,caseOverrides:{review_state:'complete',reviewed_content_revision:1}});
  await duplicateStaffNames(page);
  const handoff=form(page,'handoff');
  await expect(handoff.locator('[data-staff-identity]')).toContainText('尚未选择员工');
  await handoff.getByRole('combobox',{name:'Receiving coordinator',exact:true}).selectOption(ids.coordinator);
  await expect(handoff.locator('[data-staff-identity]')).toContainText(`Same Staff Name · ${ids.coordinator}`);
  await handoff.locator('[name="note"]').fill('Synthetic coordinator account checked.');
  await handoff.locator('[name="access"]').check();
  await handoff.getByRole('button').click();
  await expect(handoff).toHaveCount(0);
  expect((await calls(page,'handoff'))[0].args[1]).toBe(ids.coordinator);
});

test('staff identity: lender tracking owner is distinct and stored by account ID',async({page})=>{
  await install(page);
  await duplicateStaffNames(page);
  const draft=await fillDraft(page,'portal');
  const select=draft.getByRole('combobox',{name:'Application assignee (tracking only)',exact:true});
  await select.selectOption(ids.other);
  await expect(draft.locator('[data-staff-identity]')).toHaveText(`Selected account / 所选账号：Same Staff Name · ${ids.other}`);
  await draft.getByRole('button',{name:'Create application draft',exact:true}).click();
  await expect.poll(async()=> (await state(page)).applications.length).toBe(1);
  expect((await state(page)).applications[0].assignee).toBe(ids.other);
  expect((await state(page)).financeCase.office_admin).toBe(ids.office);
});

test('staff identity: account names remain literal text in choices and selected preview',async({page})=>{
  await install(page,{role:'office_admin',userId:ids.coordinator});
  const name='<img src=x onerror="window.staffInjected=true"> & Account';
  await page.evaluate(({id,name})=>{window.__financeFixture.staff.find(p=>p.user_id===id).display_name=name;},{id:ids.other,name});
  await page.getByRole('button',{name:'Refresh case',exact:true}).click();
  await expect(page.locator('.financeMessage')).toContainText('Case refreshed');
  const assign=form(page,'assign-admin');
  await assign.locator('[name="office"]').selectOption(ids.other);
  await expect(assign.locator('[data-staff-identity]')).toContainText(name);
  await expect(assign.locator('img')).toHaveCount(0);
  expect(await page.evaluate(()=>window.staffInjected)).toBeUndefined();
});
const card = (page, id) => page.locator(`#application-${id}`);
const lenderHistory = (page, id) => card(page, id).locator('details[data-application-history]');

test('same-assignee UI guard preserves reviews and does not submit an assignment request', async ({page},testInfo) => {
  await install(page,{role:'office_admin',userId:ids.coordinator,applications:[application('portal','ready')]});
  const assign=form(page,'assign-admin'), button=assign.getByRole('button',{name:'Save Admin assignment',exact:true});
  const before=await state(page);
  await expect(button).toBeDisabled();
  await assign.getByRole('combobox',{name:'Responsible Submission Admin',exact:true}).selectOption(ids.other);
  await expect(button).toBeEnabled();
  await assign.getByRole('combobox',{name:'Responsible Submission Admin',exact:true}).selectOption(ids.office);
  await expect(button).toBeDisabled();
  await assign.evaluate(node=>node.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
  expect(await calls(page,'assignAdmin')).toEqual([]);
  expect(await state(page)).toEqual(before);
  await expect(assign.locator('[data-assignment-hint]')).toContainText('This Admin is already assigned.');
  await assign.screenshot({path:testInfo.outputPath('synthetic-assignment-guard.png')});
});

test('unassigned case requires an Admin choice and clearing the choice disables assignment again', async ({page}) => {
  await install(page,{role:'office_admin',userId:ids.coordinator,assigned:false});
  const assign=form(page,'assign-admin'),button=assign.getByRole('button');
  await expect(button).toBeDisabled();
  await expect(assign.locator('[data-assignment-hint]')).toContainText('Choose the responsible Admin');
  await assign.locator('[name="office"]').selectOption(ids.office);
  await expect(button).toBeEnabled();
  await assign.locator('[name="office"]').selectOption('');
  await expect(button).toBeDisabled();
  await assign.evaluate(node=>node.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
  expect(await calls(page,'assignAdmin')).toEqual([]);
});


for (const cancellation of ['close', 'leave page']) {
  test('email preview: '+cancellation+' invalidates the earlier pending validation', async ({page}) => {
    const a = application('email', 'ready');
    await install(page, {applications:[a]});
    await page.evaluate(() => window.__financeFixture.defer.push('load'));
    const view = card(page,a.id), toggle = summary(view,'Review prepared email & attachment checklist');
    const email = view.getByRole('textbox',{name:'Prepared email review',exact:true});
    await toggle.click();
    await expect.poll(async () => (await calls(page,'load')).length).toBe(2);
    if (cancellation === 'close') await toggle.click();
    else await page.evaluate(() => {
      Object.defineProperty(document,'hidden',{configurable:true,value:true});
      document.dispatchEvent(new Event('visibilitychange'));
      delete document.hidden;
    });
    await expect(view.locator('details[data-email]')).not.toHaveAttribute('open','');
    await page.evaluate(() => window.__financeFixture.financeCase.revision++);
    await toggle.click();
    await expect.poll(async () => (await calls(page,'load')).length).toBe(3);
    await release(page,'load',2);
    await expect(email).not.toBeVisible();
    await release(page,'load',3);
    await expect(page.getByRole('alert')).toContainText('Case or institution configuration changed.');
    await expect(email).not.toBeVisible();
    expect(await calls(page,'recordSubmission')).toEqual([]);
  });
}

test('email preview: a cancelled request failure cannot close a newer validated preview', async ({page}) => {
  const a = application('email','ready');
  await install(page,{applications:[a]});
  await page.evaluate(() => window.__financeFixture.defer.push('load'));
  const view=card(page,a.id), toggle=summary(view,'Review prepared email & attachment checklist');
  const email=view.getByRole('textbox',{name:'Prepared email review',exact:true});
  await toggle.click();
  await expect.poll(async () => (await calls(page,'load')).length).toBe(2);
  await toggle.click();
  await expect(view.locator('details[data-email]')).not.toHaveAttribute('open','');
  await toggle.click();
  await expect.poll(async () => (await calls(page,'load')).length).toBe(3);
  await page.evaluate(() => {
    const pending=window.__financeFixture.pending.filter(p=>p.method==='load'&&!p.released)[1];
    pending.released=true;pending.resolve();
  });
  await expect(email).toBeVisible();
  await page.evaluate(() => {window.__financeFixture.failures.load='Synthetic cancelled request failure.';});
  await release(page,'load',3);
  await expect(email).toBeVisible();
  await expect(page.getByRole('alert')).toBeEmpty();
});

test('repeated Admin assignment stays locked and refresh disables the new current Admin', async ({page}) => {
  await install(page,{role:'office_admin',userId:ids.coordinator,defer:['assignAdmin']});
  const assign=form(page,'assign-admin');
  await assign.locator('[name="office"]').selectOption(ids.other);
  await assign.locator('[name="note"]').fill('Synthetic workload reassignment.');
  await assign.locator('[name="access"]').check();
  await assign.getByRole('button',{name:'Save Admin assignment',exact:true}).click();
  await expect(assign.getByRole('button')).toBeDisabled();
  await assign.evaluate(node=>{
    node.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
    node.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
  });
  expect(await calls(page,'assignAdmin')).toHaveLength(1);
  await release(page,'assignAdmin');
  await expect(form(page,'assign-admin').locator('[name="office"]')).toHaveValue(ids.other);
  await expect(form(page,'assign-admin').getByRole('button')).toBeDisabled();
  expect(await calls(page,'assignAdmin')).toHaveLength(1);
});

test('stale Admin reassignment preserves the newer owner and recovers through explicit refresh', async ({page}) => {
  await install(page,{role:'office_admin',userId:ids.coordinator,applications:[application('portal','ready')]});
  const assign=form(page,'assign-admin');
  await assign.locator('[name="office"]').selectOption(ids.other);
  await assign.locator('[name="note"]').fill('Synthetic attempted reassignment from an old view.');
  await assign.locator('[name="access"]').check();
  await page.evaluate(other=>{
    const s=window.__financeFixture;
    s.financeCase.office_admin=other;s.financeCase.revision++;
    s.failures.assignAdmin='Case changed. Reload before saving.';
  },ids.other);
  const current=await state(page);
  await assign.getByRole('button').click();
  await expect(page.getByRole('alert')).toHaveText('Case changed. Reload before saving.');
  expect(await state(page)).toEqual(current);
  expect((await calls(page,'assignAdmin'))[0].args[0].revision).toBe(1);
  await expect(assign.locator('[name="note"]')).toHaveValue('Synthetic attempted reassignment from an old view.');
  await answerDiscard(page,()=>page.getByRole('button',{name:'Refresh case',exact:true}).click(),true);
  await expect(form(page,'assign-admin').locator('[name="office"]')).toHaveValue(ids.other);
  await expect(form(page,'assign-admin').getByRole('button')).toBeDisabled();
  expect(await calls(page,'assignAdmin')).toHaveLength(1);
});

function historyEvent(application, event, evidence = {}, note = 'Synthetic historical staff note.') {
  return {id: 1, case_id: ids.case, application_id: application.id, event, evidence, note,
    actor: ids.office, created_at: '2026-01-03T10:00:00.000Z'};
}
for (const source of ['intake', 'loan']) {
  test(`${source}: lender history retains each missing-document request and earlier offer after later follow-up`, async ({page}, testInfo) => {
    const portal = application('portal', 'submitted'), email = application('email', 'submitted');
    await install(page, {applications: [portal, email], history: [
      historyEvent(portal, 'actual_submission_recorded', {external_reference: 'SYNTHETIC-PORTAL-RECEIPT', submitted_at: portal.submitted_at, channel: 'portal'}),
      {...historyEvent(email, 'actual_submission_recorded', {external_reference: 'SYNTHETIC-EMAIL-RECEIPT', submitted_at: email.submitted_at, channel: 'email'}), id: 2},
    ]}, source);
    const view = card(page, portal.id);
    const record = async (status, missing, note, amount = '', rate = '', tenure = '') => {
      await summary(view, 'Record lender follow-up / offer').click();
      const followup = form(view, 'outcome');
      await followup.locator('[name="status"]').selectOption(status);
      for (const [name, value] of Object.entries({missing, note, amount, rate, tenure})) await followup.locator(`[name="${name}"]`).fill(value);
      await followup.getByRole('button', {name: 'Record follow-up', exact: true}).click();
      await expect(view.locator('.financeDraftBadge')).toHaveText({needs_information: 'Missing information', under_review: 'Under review', approved: 'Approved'}[status]);
    };
    await record('needs_information', 'Synthetic updated employment letter', 'Synthetic bank requested an updated employment letter.');
    await record('under_review', '', 'Synthetic bank confirmed receipt of the additional letter.');
    await record('approved', '', 'Synthetic original flat-rate offer; externally verified.', '55000', '0', '60');
    await record('approved', '', 'Synthetic revised flat-rate offer; awaiting customer choice.', '52500', '3.25', '48');
    await expect(view.locator('dd').filter({hasText: 'RM52,500'})).toBeVisible();
    const history = lenderHistory(page, portal.id);
    await expect(history.locator('summary')).toHaveText('Application history (5)');
    await history.locator('summary').click();
    await expect(history).toContainText('Synthetic updated employment letter');
    await expect(history).toContainText('Synthetic bank confirmed receipt');
    await expect(history).toContainText('RM55,000');
    await expect(history).toContainText('0%');
    await expect(history).toContainText('60 months');
    await expect(history).toContainText('RM52,500');
    await expect(history).toContainText('SYNTHETIC-PORTAL-RECEIPT');
    await expect(history.locator('li').first()).toContainText('Synthetic revised flat-rate offer');
    await expect(history).not.toContainText('SYNTHETIC-EMAIL-RECEIPT');
    const otherHistory = lenderHistory(page, email.id);
    await otherHistory.locator('summary').click();
    await expect(otherHistory).toContainText('SYNTHETIC-EMAIL-RECEIPT');
    await expect(otherHistory).not.toContainText('employment letter');
    await expect(card(page, email.id).locator('.financeDraftBadge')).toHaveText('Submitted');
    const timeline = page.locator('#financeCaseHistory');
    await timeline.locator('summary').click();
    await expect(timeline.getByRole('link', {name: portal.institution_name, exact: true})).toHaveCount(5);
    await expect(timeline.getByRole('link', {name: email.institution_name, exact: true})).toHaveAttribute('href', `#application-${email.id}`);
    expect(await calls(page, 'recordSubmission')).toEqual([]);
    expect(await calls(page, 'selectOffer')).toEqual([]);
    expect(await calls(page, 'download')).toEqual([]);
    await history.scrollIntoViewIfNeeded();
    await page.screenshot({path: testInfo.outputPath(`synthetic-lender-history-${source}-${testInfo.project.name}.png`)});
  });
}

test('lender history groups by application ID even when an institution has multiple applications', async ({page}) => {
  const first = application('portal', 'approved'), second = application('portal', 'rejected', {id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'});
  await install(page, {applications: [first, second], history: [
    historyEvent(first, 'financier_approved', {offer_amount: 49000, offer_rate: 2.5, offer_tenure_months: 72, missing_documents: []}, 'Synthetic first application approval.'),
    {...historyEvent(second, 'financier_rejected', {}, 'Synthetic second application rejection.'), id: 2},
    {...historyEvent(first, 'submission_admin_assigned', {}, 'Synthetic case-level reassignment.'), id: 3, application_id: null},
  ]});
  for (const a of [first, second]) await lenderHistory(page, a.id).locator('summary').click();
  await expect(lenderHistory(page, first.id)).toContainText('first application approval');
  await expect(lenderHistory(page, first.id)).not.toContainText('second application rejection');
  await expect(lenderHistory(page, second.id)).toContainText('second application rejection');
  await expect(lenderHistory(page, second.id)).not.toContainText('first application approval');
  await expect(lenderHistory(page, first.id)).not.toContainText('case-level reassignment');
  const timeline = page.locator('#financeCaseHistory');
  await timeline.locator('summary').click();
  await expect(timeline).toContainText('Submission Admin assigned');
  await expect(timeline.locator(`a[href="#application-${first.id}"]`)).toHaveCount(1);
  await expect(timeline.locator(`a[href="#application-${second.id}"]`)).toHaveCount(1);
});

test('lender history escapes recorded text, omits arbitrary evidence and clears on account change', async ({page}) => {
  const a = application('email', 'approved');
  const text = '<img src=x onerror="window.historyInjected=true">';
  await install(page, {applications: [a], history: [
    historyEvent(a, 'financier_needs_information', {missing_documents: [text], internal_test_extra: 'DO-NOT-RENDER-ARBITRARY-EVIDENCE'}, text),
    {...historyEvent(a, 'customer_offer_selected', {institution_name: 'Synthetic original institution name', offer_amount: 47000, offer_rate: 0, offer_tenure_months: 48}, 'Synthetic previous customer instruction.'), id: 2, actor: ids.other},
  ]});
  const history = lenderHistory(page, a.id);
  await history.locator('summary').click();
  await expect(history).toContainText(text);
  await expect(history.locator('img,script,a[href^="http"]')).toHaveCount(0);
  await expect(history).not.toContainText('DO-NOT-RENDER');
  await expect(history).toContainText('Synthetic original institution name');
  await expect(history).toContainText('Other Synthetic Admin');
  await expect(history).toContainText('RM47,000');
  expect(await page.evaluate(() => window.historyInjected)).toBeUndefined();
  await page.evaluate(() => window.__financeFixture.auth('USER_UPDATED', {user: {id: 'different-authenticated-user'}}));
  await expectPrivateUICleared(page);
  await expect(page.locator('[data-application-history], #financeCaseHistory')).toHaveCount(0);
});

test('lender history has an explicit empty state without borrowing current terms as past evidence', async ({page}) => {
  const a = application('portal', 'approved');
  await install(page, {applications: [a]});
  const history = lenderHistory(page, a.id);
  await history.locator('summary').click();
  await expect(history).toContainText('No application events recorded yet.');
  await expect(history).not.toContainText('RM55,000');
});

const calls = (page, method) => page.evaluate(method => window.__financeFixture.calls.filter(call => call.method === method), method);
const state = page => page.evaluate(() => ({financeCase: window.__financeFixture.financeCase, applications: window.__financeFixture.applications}));
const summary = (parent, name) => parent.locator('summary').filter({hasText: name});

async function install(page, options = {}, source = 'intake', ready = true) {
  await page.addInitScript(initializeFinancingFixture, fixture(options));
  await page.route('**/financing-data.js*', route => route.fulfill({contentType: 'text/javascript', body: financingDataMock()}));
  await page.goto(`/financing-case.html?source=${source}&id=${ids.source}`);
  if (ready) await expect(page.getByRole('heading', {name: 'Synthetic test applicant', exact: true})).toBeVisible();
}
async function expectNoOverflow(page) {
  await expect.poll(() => page.evaluate(() => ({
    viewport: innerWidth, width: document.documentElement.scrollWidth,
  }))).toEqual({viewport: page.viewportSize().width, width: page.viewportSize().width});
}
async function release(page, method, settled = 1) {
  await page.evaluate(method => window.__financeFixture.release(method), method);
  await expect.poll(() => page.evaluate(method => window.__financeFixture.settled[method] || 0, method)).toBe(settled);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}
async function expectPrivateUICleared(page) {
  await expect(page.getByRole('link', {name: /staff sign in/i})).toBeVisible();
  await expect(page.locator('#financeMain')).not.toContainText('Synthetic');
  await expect(page.locator('#financeMain form, .financeApplication, [data-file]')).toHaveCount(0);
  await expect(page.locator('#financeFilePreview')).not.toBeVisible();
  await expect(page.locator('#financeFilePreview canvas, #financeFilePreview img, #financeFilePreview a[download]')).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.__financeFixture.liveURLs.size)).toBe(0);
}
// Match the computed accessible name, not a wrapping label's raw descendant
// text: nested select options and server-rendered textarea contents are text
// descendants but are correctly excluded from the control's accessible name.
async function fillDraft(page, channel) {
  await summary(page, 'Add an institution application').click();
  const draft = page.locator('form[data-action="save-application"][data-id=""]');
  await draft.getByRole('combobox', {name: 'Bank / credit company', exact: true}).selectOption(ids[channel]);
  const channelSelect = draft.getByRole('combobox', {name: 'Submission channel', exact: true});
  await expect(channelSelect).toHaveValue('');
  await expect(channelSelect).toHaveAttribute('required', '');
  await channelSelect.selectOption(channel);
  await draft.getByRole('checkbox', {name: 'synthetic-identity.pdf', exact: true}).check();
  if (channel === 'email') {
    await draft.getByRole('textbox', {name: 'Email subject (email only)', exact: true}).fill('Synthetic email subject');
    await draft.getByRole('textbox', {name: 'Email message (email only)', exact: true}).fill('Synthetic prepared email. Attach documents manually.');
  }
  return draft;
}

for (const source of ['intake', 'loan']) {
  test(`${source}: opening an application is read-only until Start case tracking is pressed`, async ({page}) => {
    await install(page, {role: 'sales', tracking: false, handed: false}, source);
    expect(await calls(page, 'start')).toEqual([]);
    await expect(page.getByRole('button', {name: 'Start case tracking', exact: true})).toBeVisible();
    await expect(form(page, 'review')).toHaveCount(0);
    await page.getByRole('button', {name: 'Start case tracking', exact: true}).click();
    await expect(form(page, 'review')).toBeVisible();
    expect((await calls(page, 'start')).map(call => call.args)).toEqual([[source, ids.source]]);
    await expect(page.getByRole('button', {name: 'Start case tracking', exact: true})).toHaveCount(0);
  });
}

test('Salesman records missing documents, checks completeness, and explicitly hands over to a coordinator', async ({page}) => {
  await install(page, {role: 'sales', handed: false});
  let review = form(page, 'review');
  await review.getByRole('textbox', {name: 'Missing items, one per line', exact: true}).fill('Latest statement month\nClear back of identity document');
  await review.getByRole('textbox', {name: 'Review / customer follow-up note', exact: true}).fill('Synthetic review: ask customer through approved channel.');
  await review.getByRole('button', {name: 'Save completeness review', exact: true}).click();
  await expect(page.getByRole('heading', {name: 'Items to follow up.', exact: true})).toBeVisible();
  await expect(form(page, 'handoff')).toHaveCount(0);
  expect((await state(page)).financeCase.review_state).toBe('needs_information');
  expect((await calls(page, 'review'))[0].args[1].missing_items).toEqual(['Latest statement month', 'Clear back of identity document']);
  await expect(page.getByText(/no message has been sent automatically/)).toBeVisible();

  review = form(page, 'review');
  await review.getByRole('textbox', {name: 'Missing items, one per line', exact: true}).fill('');
  await review.getByRole('textbox', {name: 'Review / customer follow-up note', exact: true}).fill('All required synthetic documents checked.');
  await review.locator('[name="details"]').check();
  await review.locator('[name="documents"]').check();
  await review.getByRole('button', {name: 'Save completeness review', exact: true}).click();
  const handoff = form(page, 'handoff');
  await expect(handoff).toBeVisible();
  await handoff.getByRole('combobox', {name: 'Receiving coordinator', exact: true}).selectOption(ids.coordinator);
  await handoff.getByRole('textbox', {name: 'Handover note', exact: true}).fill('Synthetic complete package ready for independent lender applications.');
  await handoff.getByRole('button', {name: 'Hand over complete case →', exact: true}).click();
  expect(await calls(page, 'handoff')).toEqual([]);
  await handoff.locator('[name="access"]').check();
  await handoff.getByRole('button', {name: 'Hand over complete case →', exact: true}).click();
  await expect(handoff).toHaveCount(0);
  expect((await calls(page, 'handoff'))[0].args.slice(1)).toEqual([ids.coordinator, 'Synthetic complete package ready for independent lender applications.']);
  await expect(page.locator('summary').filter({hasText: 'Add an institution application'})).toHaveCount(0);
});

test('Admin creates independent portal/email drafts and email remains a manual attachment checklist', async ({page}, testInfo) => {
  await install(page);
  await expect(form(page, 'review')).toHaveCount(0);
  await expect(form(page, 'institution')).toHaveCount(0);
  const portalDraft = await fillDraft(page, 'portal');
  await portalDraft.getByRole('button', {name: 'Create application draft', exact: true}).click();
  await expect(page.locator('.financeApplication')).toHaveCount(1);
  const emailDraft = await fillDraft(page, 'email');
  await emailDraft.getByRole('textbox', {name: 'Institution-specific missing documents, one per line', exact: true}).fill('Synthetic additional employment letter');
  await emailDraft.getByRole('button', {name: 'Create application draft', exact: true}).click();
  await expect(page.locator('.financeApplication')).toHaveCount(2);
  const applications = (await state(page)).applications;
  expect(applications.map(a => [a.channel, a.status, a.submitted_at])).toEqual([['portal', 'draft', null], ['email', 'draft', null]]);
  expect(applications[0].missing_documents).toEqual([]);
  expect(applications[1].missing_documents).toEqual(['Synthetic additional employment letter']);
  expect(applications[0].id).not.toBe(applications[1].id);
  expect(await calls(page, 'recordSubmission')).toEqual([]);
  const portal = card(page, applications[0].id), email = card(page, applications[1].id);
  await expect(portal.getByRole('button', {name: /Open configured lender portal/})).toHaveCount(0);
  await summary(portal, 'Review before submission').click();
  const review = form(portal, 'review-application');
  await review.locator('[name="note"]').fill('Synthetic destination and portal package checked.');
  await review.locator('[name="review"]').check();
  await review.getByRole('button', {name: 'Mark reviewed, not submitted', exact: true}).click();
  await expect(portal.getByRole('button', {name: /Open configured lender portal/})).toHaveAttribute('data-portal', applications[0].id);
  await summary(email, 'Review prepared email & attachment checklist').click();
  const text = email.getByRole('textbox', {name: 'Prepared email review', exact: true});
  await expect(text).toBeVisible();
  await expect(text).toHaveValue(/To: financing@example.test\nSubject: Synthetic email subject/);
  await expect(text).toHaveValue(/Attachment checklist \(attach these files manually\):\n- synthetic-identity.pdf/);
  await expect(text).not.toHaveValue(/- synthetic-statement.pdf/);
  await expect(text).toHaveValue(/Prepared only\. This does not send email or attach files\./);
  await expect(text).toHaveAttribute('readonly', '');
  await expect(page.locator('a[href^="mailto:"], button[data-send], form[action^="http"]')).toHaveCount(0);
  await expect(page.getByRole('button', {name: /^(send email|submit to lender|send now)$/i})).toHaveCount(0);
  await expectNoOverflow(page);
  await page.screenshot({path: testInfo.outputPath(`synthetic-admin-multi-application-${testInfo.project.name}.png`), fullPage: true});
});

test('review is explicitly confirmed and never marks a draft as submitted', async ({page}) => {
  const a = application();
  await install(page, {applications: [a]});
  const view = card(page, a.id);
  await expect(form(view, 'submission')).toHaveCount(0);
  await summary(view, 'Review before submission').click();
  const review = form(view, 'review-application');
  await review.getByRole('textbox', {name: 'Document and destination review note', exact: true}).fill('Synthetic destination and file checklist checked.');
  await review.getByRole('button', {name: 'Mark reviewed, not submitted', exact: true}).click();
  expect(await calls(page, 'reviewApplication')).toEqual([]);
  await review.locator('[name="review"]').check();
  await review.getByRole('button', {name: 'Mark reviewed, not submitted', exact: true}).click();
  await expect(view.locator('.financeDraftBadge')).toHaveText('Reviewed, not submitted');
  expect((await state(page)).applications[0].submitted_at).toBeNull();
  expect(await calls(page, 'recordSubmission')).toEqual([]);
  await expect(view.locator('dd').filter({hasText: 'Not recorded'})).toHaveCount(2);
});

for (const channel of ['portal', 'email']) {
  test(`${channel}: actual submission requires time, reference, evidence, and personal confirmation`, async ({page}) => {
    const a = application(channel, 'ready');
    await install(page, {applications: [a]});
    const view = card(page, a.id);
    await summary(view, `Record an actual ${channel === 'email' ? 'email sent' : 'portal submission'}`).click();
    const submission = form(view, 'submission'), submit = submission.getByRole('button', {name: 'Record completed submission', exact: true});
    await submission.locator('[name="time"]').fill('');
    await submit.click();
    expect(await calls(page, 'recordSubmission')).toEqual([]);
    await submission.locator('[name="time"]').fill('2026-01-03T10:25');
    await submit.click();
    expect(await calls(page, 'recordSubmission')).toEqual([]);
    await submission.locator('[name="reference"]').fill(`SYNTHETIC-${channel}-ref`);
    await submit.click();
    expect(await calls(page, 'recordSubmission')).toEqual([]);
    await submission.locator('[name="evidence"]').fill(channel === 'email' ? 'Synthetic sent-message ID verified with recipient and attachment list.' : 'Synthetic portal completed result and reference verified.');
    await submit.click();
    expect(await calls(page, 'recordSubmission')).toEqual([]);
    await submission.locator('[name="confirmed"]').check();
    await submission.locator('[name="time"]').fill('2099-01-01T10:25');
    await submit.click();
    await expect(page.getByRole('alert')).toContainText('not a future date');
    expect(await calls(page, 'recordSubmission')).toEqual([]);
    await expect(submission.locator('[name="reference"]')).toHaveValue(`SYNTHETIC-${channel}-ref`);
    await submission.locator('[name="time"]').fill('2026-01-03T10:25');
    await expectNoOverflow(page);
    await submit.click();
    await expect(view.locator('.financeDraftBadge')).toHaveText('Submitted');
    const recorded = await calls(page, 'recordSubmission');
    expect(recorded).toHaveLength(1);
    expect(recorded[0].args[1]).toEqual({submitted_at: '2026-01-03T10:25:00.000Z', external_reference: `SYNTHETIC-${channel}-ref`, evidence: channel === 'email' ? 'Synthetic sent-message ID verified with recipient and attachment list.' : 'Synthetic portal completed result and reference verified.'});
    await expect(form(view, 'submission')).toHaveCount(0);
    await expect(view).toContainText(`SYNTHETIC-${channel}-ref`);
  });
}

test('only an approved offer can be recorded as the customer choice with explicit instructions', async ({page}) => {
  const portal = application('portal', 'submitted'), email = application('email', 'under_review');
  await install(page, {applications: [portal, email]});
  await expect(form(page, 'select')).toHaveCount(0);
  const view = card(page, portal.id);
  await summary(view, 'Record lender follow-up / offer').click();
  const outcome = form(view, 'outcome');
  await outcome.getByRole('combobox', {name: 'Lender-reported status', exact: true}).selectOption('approved');
  await outcome.locator('[name="amount"]').fill('55000');
  await outcome.locator('[name="rate"]').fill('3.25');
  await outcome.locator('[name="tenure"]').fill('60');
  await outcome.locator('[name="note"]').fill('Synthetic lender response: approved, flat annual rate; conditions verified externally.');
  await outcome.getByRole('button', {name: 'Record follow-up', exact: true}).click();
  await expect(view.locator('.financeDraftBadge')).toHaveText('Approved');
  await expect(card(page, email.id).locator('.financeDraftBadge')).toHaveText('Under review');
  await expect(form(card(page, email.id), 'select')).toHaveCount(0);
  await summary(view, 'Record this as the customer’s selected offer').click();
  const select = form(view, 'select'), submit = select.getByRole('button', {name: 'Record customer-selected offer', exact: true});
  await submit.click();
  expect(await calls(page, 'selectOffer')).toEqual([]);
  await select.locator('[name="instruction"]').fill('Synthetic customer explicitly selected this approved offer during a verified call.');
  await submit.click();
  expect(await calls(page, 'selectOffer')).toEqual([]);
  await select.locator('[name="choice"]').check();
  await submit.click();
  await expect(view.getByText('Customer-selected offer', {exact: true})).toBeVisible();
  await expect(page.locator('.financeNotice').filter({hasText: 'Customer-selected offer:'})).toContainText('RM55,000 · 3.25% · 60 months');
  expect((await state(page)).financeCase.selected_application_id).toBe(portal.id);
  expect((await calls(page, 'selectOffer'))[0].args[1]).toMatchObject({id: portal.id, revision: 2, status: 'approved'});
  expect((await state(page)).applications[1].status).toBe('under_review');
  await expect(form(view, 'select')).toHaveCount(0);
});

for (const role of ['sales', 'office_admin', 'admin']) {
  test(`unrelated ${role} has no review, handover, application, outcome, choice, or configuration controls`, async ({page}) => {
    await install(page, {role, userId: ids.other, applications: [application('portal', 'ready'), application('email', 'approved')]});
    await expect(page.locator('#financeMain form')).toHaveCount(0);
    await expect(page.locator('summary').filter({hasText: 'Add an institution application'})).toHaveCount(0);
    await expect(page.locator('summary').filter({hasText: 'Institution settings'})).toHaveCount(0);
    expect((await calls(page, 'load')).length).toBe(1);
  });
}

test('only Super Admin sees institution configuration controls', async ({page}) => {
  await install(page, {role: 'super_admin'});
  await summary(page, 'Institution settings · Super Admin').click();
  await expect(form(page, 'institution')).toHaveCount(3);
  await summary(page, 'Add a verified institution').click();
  await expect(page.getByRole('textbox', {name: 'Verified HTTPS portal URL', exact: true}).last()).toBeVisible();
});

test('repeated draft submission is locked until completion and creates only one application', async ({page}) => {
  await install(page, {defer: ['saveApplication']});
  const draft = await fillDraft(page, 'portal');
  await draft.getByRole('button', {name: 'Create application draft', exact: true}).click();
  await expect(page.locator('#financeMain')).toHaveAttribute('aria-busy', 'true');
  await expect(draft.getByRole('button', {name: 'Create application draft', exact: true})).toBeDisabled();
  await draft.evaluate(node => {node.dispatchEvent(new Event('submit', {bubbles: true, cancelable: true})); node.dispatchEvent(new Event('submit', {bubbles: true, cancelable: true}));});
  expect(await calls(page, 'saveApplication')).toHaveLength(1);
  await release(page, 'saveApplication');
  await expect(page.locator('.financeApplication')).toHaveCount(1);
  expect((await state(page)).applications).toHaveLength(1);
});

test('save failure preserves every entered field and allows a deliberate retry', async ({page}) => {
  await install(page);
  await page.evaluate(() => {window.__financeFixture.failures.saveApplication = 'Synthetic revision conflict. Review and retry.';});
  const draft = await fillDraft(page, 'email');
  await draft.getByRole('textbox', {name: 'Internal application note', exact: true}).fill('Keep this synthetic draft note.');
  await draft.getByRole('button', {name: 'Create application draft', exact: true}).click();
  await expect(page.getByRole('alert')).toHaveText('Synthetic revision conflict. Review and retry.');
  await expect(draft.getByRole('combobox', {name: 'Bank / credit company', exact: true})).toHaveValue(ids.email);
  await expect(draft.getByRole('combobox', {name: 'Submission channel', exact: true})).toHaveValue('email');
  await expect(draft.getByRole('textbox', {name: 'Email subject (email only)', exact: true})).toHaveValue('Synthetic email subject');
  await expect(draft.getByRole('textbox', {name: 'Email message (email only)', exact: true})).toHaveValue('Synthetic prepared email. Attach documents manually.');
  await expect(draft.getByRole('textbox', {name: 'Internal application note', exact: true})).toHaveValue('Keep this synthetic draft note.');
  await expect(draft.getByRole('checkbox', {name: 'synthetic-identity.pdf', exact: true})).toBeChecked();
  await expect(draft.getByRole('button', {name: 'Create application draft', exact: true})).toBeEnabled();
  await expectNoOverflow(page);
  await page.evaluate(() => {delete window.__financeFixture.failures.saveApplication;});
  await draft.getByRole('button', {name: 'Create application draft', exact: true}).click();
  await expect(page.locator('.financeApplication')).toHaveCount(1);
  expect(await calls(page, 'saveApplication')).toHaveLength(2);
});

for (const event of ['SIGNED_OUT', 'USER_UPDATED']) {
  for (const pending of ['who', 'load', 'download']) {
    test(`${event}: a pending ${pending} cannot restore sensitive case data`, async ({page}) => {
      await install(page, {applications: [application('email', 'ready')], defer: [pending]}, 'intake', pending === 'download');
      if (pending === 'download') {
        await summary(card(page, application('email').id), 'Review prepared email & attachment checklist').click();
        await page.locator(`[data-file="${ids.file}"]`).click();
        await expect(page.locator('#financeFilePreview')).toBeVisible();
      }
      await expect.poll(() => page.evaluate(method => window.__financeFixture.pending.filter(item => item.method === method).length, pending)).toBe(1);
      await page.evaluate(event => window.__financeFixture.auth(event, event === 'SIGNED_OUT' ? null : {user: {id: 'different-authenticated-user'}}), event);
      if (pending === 'who' && event === 'USER_UPDATED') {
        await expect(page.locator('#financeMain')).not.toContainText('Synthetic');
        expect(await calls(page, 'load')).toEqual([]);
      } else await expectPrivateUICleared(page);
      await release(page, pending);
      await expectPrivateUICleared(page);
      if (pending === 'who') expect(await calls(page, 'load')).toEqual([]);
    });
  }
}

test('Sign out clears a rendered PDF, prepared email, and private object URLs', async ({page}) => {
  const a = application('email', 'ready');
  await install(page, {applications: [a]});
  await summary(card(page, a.id), 'Review prepared email & attachment checklist').click();
  await page.locator(`[data-file="${ids.file}"]`).click();
  await expect(page.locator('#financeFilePreview canvas')).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.__financeFixture.liveURLs.size)).toBe(1);
  // A modal blocks the header button, so use the actual auth callback as the
  // backend would on expiration; the ordinary header button has its own test.
  await page.evaluate(() => window.__financeFixture.auth('SIGNED_OUT', null));
  await expectPrivateUICleared(page);
});

test('Sign out button clears the case while a save is pending', async ({page}) => {
  await install(page, {defer: ['saveApplication']});
  const draft = await fillDraft(page, 'email');
  await draft.getByRole('button', {name: 'Create application draft', exact: true}).click();
  await answerDiscard(page,()=>page.getByRole('button', {name: 'Sign out', exact: true}).click(),true);
  await expectPrivateUICleared(page);
  await release(page, 'saveApplication');
  await expectPrivateUICleared(page);
  expect(await calls(page, 'signOut')).toHaveLength(1);
});


test('coordinator assigns and reassigns the Admin but cannot process lender applications', async ({page}) => {
  await install(page, {role: 'office_admin', userId: ids.coordinator, assigned: false, applications: [application('portal', 'ready'), application('email', 'approved')]});
  await expect(page.locator('#financeMain form')).toHaveCount(1);
  await expect(form(page, 'assign-admin')).toBeVisible();
  await expect(page.locator('summary').filter({hasText: 'Add an institution application'})).toHaveCount(0);
  await expect(form(page, 'submission')).toHaveCount(0);
  await expect(form(page, 'outcome')).toHaveCount(0);
  await expect(form(page, 'select')).toHaveCount(0);
  await expect(page.getByRole('button', {name: /Open configured lender portal/})).toHaveCount(0);
  let assign = form(page, 'assign-admin');
  await assign.getByRole('combobox', {name: 'Responsible Submission Admin', exact: true}).selectOption(ids.office);
  await assign.getByRole('textbox', {name: 'Assignment / reassignment reason', exact: true}).fill('Synthetic initial assignment to available submission staff.');
  await assign.getByRole('button', {name: 'Save Admin assignment', exact: true}).click();
  expect(await calls(page, 'assignAdmin')).toEqual([]);
  await assign.locator('[name="access"]').check();
  await assign.getByRole('button', {name: 'Save Admin assignment', exact: true}).click();
  await expect.poll(async () => (await state(page)).financeCase.office_admin).toBe(ids.office);
  await expect(page.locator('#financeMain form')).toHaveCount(1);
  assign = form(page, 'assign-admin');
  await assign.getByRole('combobox', {name: 'Responsible Submission Admin', exact: true}).selectOption(ids.other);
  await assign.getByRole('textbox', {name: 'Assignment / reassignment reason', exact: true}).fill('Synthetic reassignment for workload coverage.');
  await assign.locator('[name="access"]').check();
  await assign.getByRole('button', {name: 'Save Admin assignment', exact: true}).click();
  await expect.poll(async () => (await state(page)).financeCase.office_admin).toBe(ids.other);
  expect((await state(page)).financeCase.coordinator).toBe(ids.coordinator);
  expect((await calls(page, 'assignAdmin')).map(call => call.args[1])).toEqual([ids.office, ids.other]);
  await expect(page.locator('#financeMain form')).toHaveCount(1);
});

test('global coordinator can route another receiving coordinator’s handed-over case without submission powers', async ({page}) => {
  await install(page, {role: 'office_admin', userId: ids.coordinator, caseOverrides: {coordinator: ids.other}, applications: [application('portal', 'ready')]});
  const assign = form(page, 'assign-admin');
  await expect(assign).toBeVisible();
  await expect(page.getByText('Your coordinator capability covers all submitted loan cases.', {exact: false})).toBeVisible();
  await expect(form(page, 'submission')).toHaveCount(0);
  await expect(form(page, 'outcome')).toHaveCount(0);
  await expect(page.getByRole('button', {name: /Open configured lender portal/})).toHaveCount(0);
  await assign.getByRole('combobox', {name: 'Responsible Submission Admin', exact: true}).selectOption(ids.other);
  await assign.getByRole('textbox', {name: 'Assignment / reassignment reason', exact: true}).fill('Synthetic global coordinator workload reassignment.');
  await assign.locator('[name="access"]').check();
  await assign.getByRole('button', {name: 'Save Admin assignment', exact: true}).click();
  await expect.poll(async () => (await state(page)).financeCase.office_admin).toBe(ids.other);
  expect((await state(page)).financeCase.coordinator).toBe(ids.other);
  expect(await calls(page, 'assignAdmin')).toHaveLength(1);
  await expect(form(page, 'assign-admin')).toBeVisible();
});

for (const source of ['intake', 'loan']) {
  test(`${source}: global coordinator can review a submitted case before handover but cannot bypass the Salesman check`, async ({page}) => {
    await install(page, {role: 'office_admin', userId: ids.coordinator, handed: false}, source);
    await expect(page.getByRole('heading', {name: 'Synthetic test applicant', exact: true})).toBeVisible();
    await expect(page.locator('[data-file]')).toHaveCount(2);
    await expect(form(page, 'assign-admin')).toHaveCount(0);
    await expect(form(page, 'review')).toHaveCount(0);
    await expect(form(page, 'handoff')).toHaveCount(0);
    await expect(form(page, 'submission')).toHaveCount(0);
    expect(await calls(page, 'assignAdmin')).toHaveLength(0);
  });
}

test('global coordinator explicitly adopts a legacy handover without changing source or bypassing review', async ({page}) => {
  const legacy = {office_admin: ids.office, handed_at: '2026-01-02T00:00:00.000Z', status: 'Sent to Office', revision: 7};
  await install(page, {role: 'office_admin', userId: ids.coordinator, tracking: false, sourceOverrides: legacy});
  expect(await calls(page, 'adoptLegacy')).toHaveLength(0);
  expect(await calls(page, 'start')).toHaveLength(0);
  await expect(page.getByRole('button', {name: 'Start case tracking', exact: true})).toHaveCount(0);
  await expect(page.getByText('Existing Salesman account', {exact:true})).toBeVisible();
  await expect(page.getByText(ids.sales, {exact:true})).toBeVisible();
  await expect(page.getByText('Current Submission Admin account', {exact:true})).toBeVisible();
  await expect(page.getByText(ids.office, {exact:true})).toBeVisible();
  const original = await page.evaluate(() => structuredClone(window.__financeFixture.source));
  const adopt = form(page, 'adopt-legacy');
  await adopt.getByRole('textbox', {name: 'Reason for adopting this existing handover', exact: true}).fill('Synthetic coordinator reviewed the existing Salesman and Admin mapping.');
  await adopt.getByRole('button', {name: 'Adopt legacy handover into case tracking', exact: true}).click();
  expect(await calls(page, 'adoptLegacy')).toHaveLength(0);
  await adopt.locator('[name="adopt"]').check();
  await adopt.getByRole('button', {name: 'Adopt legacy handover into case tracking', exact: true}).click();
  await expect(form(page, 'assign-admin')).toBeVisible();
  expect((await state(page)).financeCase.office_admin).toBe(ids.office);
  expect((await state(page)).financeCase.review_state).toBe('pending');
  expect((await state(page)).financeCase.coordinator).toBe(ids.coordinator);
  expect(await page.evaluate(() => window.__financeFixture.source)).toEqual(original);
  expect((await calls(page, 'adoptLegacy'))[0].args[1].revision).toBe(7);
  await expect(page.locator('summary').filter({hasText: 'Add an institution application'})).toHaveCount(0);
  await expect(form(page, 'submission')).toHaveCount(0);
});

for (const role of ['sales','office_admin']) {
  test(`${role}: legacy adoption is unavailable without global coordinator capability`, async ({page}) => {
    await install(page, {role, tracking: false, sourceOverrides: {office_admin: ids.office, handed_at: '2026-01-02T00:00:00.000Z', revision: 7}});
    await expect(form(page, 'adopt-legacy')).toHaveCount(0);
    await expect(page.getByRole('button', {name: 'Start case tracking', exact: true})).toHaveCount(0);
    await expect(page.getByText('A configured global loan coordinator or Super Admin must review and explicitly adopt this existing handover.', {exact: true})).toBeVisible();
    expect(await calls(page, 'adoptLegacy')).toHaveLength(0);
    expect(await calls(page, 'start')).toHaveLength(0);
  });
}

test('coordinator id without active dispatcher capability grants no assignment controls', async ({page}) => {
  await install(page, {role: 'office_admin', userId: ids.coordinator, dispatcher: false, assigned: false});
  await expect(page.locator('#financeMain form')).toHaveCount(0);
});

test('previously assigned Admin has no processing controls after case reassignment', async ({page}) => {
  await install(page, {caseOverrides: {office_admin: ids.other}, applications: [application('portal', 'ready'), application('email', 'approved')]});
  await expect(page.locator('#financeMain form')).toHaveCount(0);
  await expect(page.getByRole('button', {name: /Open configured lender portal/})).toHaveCount(0);
});

test('stale institution configuration disables destinations and submission until fresh draft review', async ({page}) => {
  const portal = application('portal', 'ready', {institution_revision: 0});
  const email = application('email', 'ready', {institution_revision: 0});
  await install(page, {applications: [portal, email]});
  await expect(page.locator('.financeNotice').filter({hasText: 'Institution configuration changed or is inactive.'})).toHaveCount(2);
  await expect(page.getByRole('button', {name: /Open configured lender portal/})).toHaveCount(0);
  await expect(page.getByRole('textbox', {name: 'Prepared email review', exact: true})).toHaveCount(0);
  await expect(form(page, 'submission')).toHaveCount(0);
  await expect(form(page, 'review-application')).toHaveCount(0);
  const portalView = card(page, portal.id);
  await summary(portalView, 'Edit prepared application').click();
  await form(portalView, 'save-application').getByRole('button', {name: 'Save draft changes', exact: true}).click();
  await expect(portalView.locator('.financeDraftBadge')).toHaveText('Draft');
  await expect(form(portalView, 'review-application')).toHaveCount(1);
  await expect(form(portalView, 'submission')).toHaveCount(0);
  expect((await state(page)).applications[0].institution_revision).toBe(1);
  expect((await state(page)).applications[1].institution_revision).toBe(0);
});

test('changing reviewed draft fields invalidates readiness without recording a submission', async ({page}) => {
  const a = application('email', 'ready');
  await install(page, {applications: [a]});
  const view = card(page, a.id);
  await summary(view, 'Edit prepared application').click();
  const edit = form(view, 'save-application');
  await edit.getByRole('textbox', {name: 'Email subject (email only)', exact: true}).fill('Changed synthetic subject requires a new review');
  await edit.getByRole('button', {name: 'Save draft changes', exact: true}).click();
  await expect(view.locator('.financeDraftBadge')).toHaveText('Draft');
  await expect(form(view, 'submission')).toHaveCount(0);
  expect((await state(page)).applications[0].submitted_at).toBeNull();
  expect(await calls(page, 'recordSubmission')).toEqual([]);
});


test('repeated completion confirmation records one actual submission while the request is pending', async ({page}) => {
  const a = application('email', 'ready');
  await install(page, {applications: [a], defer: ['recordSubmission']});
  const view = card(page, a.id);
  await summary(view, 'Record an actual email sent').click();
  const submission = form(view, 'submission');
  await submission.locator('[name="time"]').fill('2026-01-03T10:25');
  await submission.locator('[name="reference"]').fill('SYNTHETIC-ONE-SEND');
  await submission.locator('[name="evidence"]').fill('Synthetic sent-message receipt with correct recipient and attachment list.');
  await submission.locator('[name="confirmed"]').check();
  await submission.getByRole('button', {name: 'Record completed submission', exact: true}).click();
  await expect(submission.getByRole('button', {name: 'Record completed submission', exact: true})).toBeDisabled();
  await submission.evaluate(node => {node.dispatchEvent(new Event('submit', {bubbles: true, cancelable: true})); node.dispatchEvent(new Event('submit', {bubbles: true, cancelable: true}));});
  expect(await calls(page, 'recordSubmission')).toHaveLength(1);
  await release(page, 'recordSubmission');
  await expect(view.locator('.financeDraftBadge')).toHaveText('Submitted');
  await expect(form(view, 'submission')).toHaveCount(0);
  expect(await calls(page, 'recordSubmission')).toHaveLength(1);
});


for (const channel of ['portal', 'email']) {
  test(`${channel}: revalidates prepared destination before opening or revealing it`, async ({page}) => {
    const a = application(channel, 'ready');
    await install(page, {applications: [a]});
    await page.evaluate(() => {window.__financeFixture.defer.push('load');});
    const view = card(page, a.id);
    if (channel === 'portal') await view.getByRole('button', {name: /Open configured lender portal/}).click();
    else await summary(view, 'Review prepared email & attachment checklist').click();
    await expect.poll(async () => (await calls(page, 'load')).length).toBe(2);
    expect(await page.evaluate(() => window.__financeFixture.openedWindows)).toEqual(channel === 'portal' ? [['about:blank', '_blank']] : []);
    expect(await page.evaluate(() => window.__financeFixture.lenderNavigations)).toEqual([]);
    if (channel === 'portal') expect(await page.evaluate(() => window.__financeFixture.popups[0])).toMatchObject({opener: null, closed: false, navigations: []});
    if (channel === 'email') await expect(view.getByRole('textbox', {name: 'Prepared email review', exact: true})).not.toBeVisible();
    await release(page, 'load', 2);
    if (channel === 'portal') {
      await expect.poll(() => page.evaluate(() => window.__financeFixture.lenderNavigations)).toEqual(['https://portal.example.test/financing']);
      expect(await page.evaluate(() => window.__financeFixture.popups[0])).toMatchObject({opener: null, closed: false, navigations: ['https://portal.example.test/financing']});
    } else await expect(view.getByRole('textbox', {name: 'Prepared email review', exact: true})).toBeVisible();
    expect(await calls(page, 'recordSubmission')).toEqual([]);
  });

  for (const changed of ['institution', 'application', 'case']) {
    test(`${channel}: a live ${changed} revision change blocks the stale prepared destination`, async ({page}) => {
      const a = application(channel, 'ready');
      await install(page, {applications: [a]});
      await page.evaluate(({changed, institutionId}) => {
        const s = window.__financeFixture;
        if (changed === 'institution') s.institutions.find(i => i.id === institutionId).revision++;
        else if (changed === 'application') s.applications[0].revision++;
        else s.financeCase.revision++;
      }, {changed, institutionId: ids[channel]});
      const view = card(page, a.id);
      if (channel === 'portal') await view.getByRole('button', {name: /Open configured lender portal/}).click();
      else await summary(view, 'Review prepared email & attachment checklist').click();
      await expect(page.getByRole('alert')).toContainText('Case or institution configuration changed.');
      expect(await calls(page, 'load')).toHaveLength(2);
      expect(await page.evaluate(() => window.__financeFixture.openedWindows)).toEqual(channel === 'portal' ? [['about:blank', '_blank']] : []);
      expect(await page.evaluate(() => window.__financeFixture.lenderNavigations)).toEqual([]);
      if (channel === 'portal') expect(await page.evaluate(() => window.__financeFixture.popups[0])).toMatchObject({opener: null, closed: true, navigations: []});
      if (channel === 'email') {
        await expect(view.locator('details[data-email]')).not.toHaveAttribute('open', '');
        await expect(view.getByRole('textbox', {name: 'Prepared email review', exact: true})).not.toBeVisible();
      }
      expect(await calls(page, 'recordSubmission')).toEqual([]);
      if (changed === 'institution') {
        await page.getByRole('button', {name: 'Refresh case', exact: true}).click();
        await expect(view).toContainText('Institution configuration changed or is inactive.');
        await expect(view.getByRole('button', {name: /Open configured lender portal/})).toHaveCount(0);
        await expect(view.locator('details[data-email]')).toHaveCount(0);
      }
    });
  }

  test(`${channel}: sign out during destination revalidation prevents late opening or email reveal`, async ({page}) => {
    const a = application(channel, 'ready');
    await install(page, {applications: [a]});
    await page.evaluate(() => {window.__financeFixture.defer.push('load');});
    const view = card(page, a.id);
    if (channel === 'portal') await view.getByRole('button', {name: /Open configured lender portal/}).click();
    else await summary(view, 'Review prepared email & attachment checklist').click();
    await expect.poll(async () => (await calls(page, 'load')).length).toBe(2);
    await page.getByRole('button', {name: 'Sign out', exact: true}).click();
    await expectPrivateUICleared(page);
    await release(page, 'load', 2);
    await expectPrivateUICleared(page);
    expect(await page.evaluate(() => window.__financeFixture.openedWindows)).toEqual(channel === 'portal' ? [['about:blank', '_blank']] : []);
    expect(await page.evaluate(() => window.__financeFixture.lenderNavigations)).toEqual([]);
    if (channel === 'portal') expect(await page.evaluate(() => window.__financeFixture.popups[0])).toMatchObject({opener: null, closed: true, navigations: []});
  });
}

test('leaving the page hides prepared email and returning requires a fresh destination check', async ({page}) => {
  const a = application('email', 'ready');
  await install(page, {applications: [a]});
  const view = card(page, a.id), email = view.getByRole('textbox', {name: 'Prepared email review', exact: true});
  await summary(view, 'Review prepared email & attachment checklist').click();
  await expect(email).toBeVisible();
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', {configurable: true, value: true});
    document.dispatchEvent(new Event('visibilitychange'));
    delete document.hidden;
    window.__financeFixture.institutions.find(i => i.kind === 'credit_company').revision++;
  });
  await expect(email).not.toBeVisible();
  await expect(view.locator('details[data-email]')).not.toHaveAttribute('open', '');
  await summary(view, 'Review prepared email & attachment checklist').click();
  await expect(page.getByRole('alert')).toContainText('Case or institution configuration changed.');
  await expect(email).not.toBeVisible();
  expect(await calls(page, 'load')).toHaveLength(3);
});


test('blocked portal popup shows a recoverable message without verifying or navigating a destination', async ({page}) => {
  const a = application('portal', 'ready');
  await install(page, {applications: [a]});
  await page.evaluate(() => {window.__financeFixture.popupBlocked = true;});
  const open = card(page, a.id).getByRole('button', {name: /Open configured lender portal/});
  await open.click();
  await expect(page.getByRole('alert')).toHaveText('The browser blocked the portal tab. Allow popups for E2 and try again.');
  await expect(open).toBeEnabled();
  expect(await calls(page, 'load')).toHaveLength(1);
  expect(await page.evaluate(() => window.__financeFixture.openedWindows)).toEqual([['about:blank', '_blank']]);
  expect(await page.evaluate(() => window.__financeFixture.popups)).toEqual([]);
  expect(await page.evaluate(() => window.__financeFixture.lenderNavigations)).toEqual([]);
  expect(await calls(page, 'recordSubmission')).toEqual([]);
});

function registeredListMock(dispatcher = true) {
  const userId = dispatcher ? ids.coordinator : ids.office;
  const rows = [{id:ids.source,vehicle_summary:{name:'Synthetic registered vehicle',plate:'TEST ONLY',price:60000},details:{name:'Synthetic registered applicant'},status:'Submitted to E2',assigned_sales:dispatcher?ids.sales:ids.office,submitted_at:'2026-01-01T00:00:00Z',updated_at:'2026-01-01T00:00:00Z',revision:1}];
  return `
    export const check = r => { if(r.error) throw r.error; return r.data; };
    const rows = ${JSON.stringify(rows)};
    export const db = {
      auth: { getSession: async () => ({data:{session:{user:{id:${JSON.stringify(userId)}}}}}),
        onAuthStateChange(callback) {window.__registeredAuth=callback;},
        signOut: async () => {window.__registeredAuth('SIGNED_OUT',null);return {data:null};}},
      rpc: async name => {if(name==='e2_is_super_admin')return {data:false};if(name==='e2_finance_is_dispatcher')return {data:${dispatcher}};throw Error('Unexpected mutation in read-only registered-list fixture: '+name);},
      from(table) {const q={select(){return q},eq(){return q},not(){return q},order(){return q},range(){return q},
        single:async()=>({data:table==='staff_memberships'?{role:'office_admin',active:true}:rows[0]}),
        then(resolve,reject){return Promise.resolve({data:table==='loan_events'?[]:rows}).then(resolve,reject)}};return q;}
    };`;
}
for (const dispatcher of [true,false]) {
  // Parse the mock even if CI cannot launch its browser.
  await import(`data:text/javascript;charset=utf-8,${encodeURIComponent(registeredListMock(dispatcher))}`);
}

test('global coordinator registered-loan list exposes read access without unrelated legacy progress controls', async ({page}) => {
  await page.route('**/e2-data.js*', route=>route.fulfill({contentType:'text/javascript',body:registeredListMock(true)}));
  await page.goto('/loans.html');
  await expect(page.getByText('All submitted registered loan cases are visible to your coordinator capability.',{exact:false})).toBeVisible();
  await page.locator(`[data-loan="${ids.source}"]`).click();
  await expect(page.getByRole('heading',{name:'Synthetic registered applicant',exact:true})).toBeVisible();
  await expect(page.locator('#statusLoan,#assignLoan')).toHaveCount(0);
  await expect(page.getByRole('link',{name:'Review & submit financing case ↗',exact:true})).toHaveAttribute('href',`financing-case.html?source=loan&id=${ids.source}`);
  await page.evaluate(()=>window.__registeredAuth('USER_UPDATED',{user:{id:'different-synthetic-account'}}));
  await expect(page.getByRole('link',{name:'Staff sign in ↗',exact:true})).toBeVisible();
  await expect(page.locator('#staffLoans')).not.toContainText('Synthetic registered applicant');
});

test('assigned legacy registered-loan Admin keeps their own permitted follow-up controls', async ({page}) => {
  await page.route('**/e2-data.js*', route=>route.fulfill({contentType:'text/javascript',body:registeredListMock(false)}));
  await page.goto('/loans.html');
  await expect(page.getByText('Submitted applications within your assigned access.',{exact:false})).toBeVisible();
  await page.locator(`[data-loan="${ids.source}"]`).click();
  await expect(page.locator('#statusLoan')).toBeVisible();
  await expect(page.locator('#assignLoan')).toHaveCount(0);
});


test('follow-up schedule, completion, cancellation and history retain dates and revisions',async({page},info)=>{
 await install(page,{applications:[application('portal','under_review')]});
 const open=()=>page.getByText('Follow-up date / 跟进安排',{exact:true}).click();
 await open();let f=form(page,'followup');
 await f.locator('[name="next_date"]').fill('2026-12-08');await f.locator('[name="note"]').fill('Synthetic call bank tomorrow for an update.');await f.getByRole('button').click();
 await expect(page.locator('#financeUnsaved')).toBeHidden();expect((await calls(page,'saveFollowup'))[0].args[1]).toEqual({action:'schedule',next_date:'2026-12-08',note:'Synthetic call bank tomorrow for an update.'});
 await open();f=form(page,'followup');await f.locator('[name="action"]').selectOption('complete');await expect(f.locator('[name="next_date"]')).toHaveValue('');
 await f.locator('[name="next_date"]').fill('2026-12-09');await f.locator('[name="note"]').fill('Synthetic bank contacted; awaiting reply tomorrow.');await f.getByRole('button').click();
 expect((await calls(page,'saveFollowup'))[1].args[0].revision).toBe(2);
 await page.locator('[data-application-history] summary').click();await expect(page.locator('[data-application-history]')).toContainText('2026-12-08');await expect(page.locator('[data-application-history]')).toContainText('2026-12-09');
 await page.screenshot({path:info.outputPath('followup-date-history.png'),fullPage:true});
 await open();f=form(page,'followup');await f.locator('[name="action"]').selectOption('cancel');await expect(f.locator('[name="next_date"]')).toBeDisabled();await f.locator('[name="note"]').fill('Synthetic reminder cancelled for documented reason.');await f.getByRole('button').click();
 expect((await calls(page,'saveFollowup'))[2].args[1].next_date).toBeNull();await expect(page.locator('.financeApplication')).toContainText('Not scheduled /');
});

test('failed follow-up save retains date and note with unsaved protection',async({page})=>{
 await install(page,{applications:[application('portal','submitted')]});await page.getByText('Follow-up date / 跟进安排',{exact:true}).click();const f=form(page,'followup');
 await f.locator('[name="next_date"]').fill('2026-12-08');await f.locator('[name="note"]').fill('Synthetic pending work must be retained.');await page.evaluate(()=>window.__financeFixture.failures.saveFollowup='Application changed. Reload before saving.');
 await f.getByRole('button').click();await expect(page.locator('#financeError')).toContainText('Application changed');await expect(f.locator('[name="next_date"]')).toHaveValue('2026-12-08');
 await answerDiscard(page,()=>page.getByRole('button',{name:'Refresh case',exact:true}).click(),false);await expect(f.locator('[name="note"]')).toHaveValue('Synthetic pending work must be retained.');
});

test('follow-up writes hidden from Salesman, coordinator and terminal bank states',async({page})=>{
 for(const data of [{role:'sales'},{role:'office_admin',userId:ids.coordinator},{role:'admin'},...['draft','ready','approved','rejected','withdrawn'].map(status=>({applications:[application('portal',status)]}))]){
  await install(page,{applications:[application('portal','submitted')],...data});await expect(form(page,'followup')).toHaveCount(0);
 }
 await install(page,{role:'super_admin',applications:[application('portal','needs_information')]});await expect(form(page,'followup')).toHaveCount(1);
});
