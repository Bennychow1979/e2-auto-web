// LOCAL synthetic PostgreSQL/RLS tests, not hosted Auth/CDN evidence.
const fs=require('node:fs'),assert=require('node:assert/strict'),{randomUUID,createHash}=require('node:crypto');
const {PGlite}=require('@electric-sql/pglite');
global.fetch=()=>{throw Error('No network in local database acceptance')};
(async()=>{
 const db=new PGlite();let assertions=0;const evidence=[];
 const check=(got,want,label)=>{assert.deepEqual(got,want,label);assertions++;evidence.push({label,pass:true})};
 const q=async(sql,args=[]) => (await db.query(sql,args)).rows;
 const scalar=async(sql,args=[])=>Object.values((await q(sql,args))[0])[0];
 const bootstrap=fs.readFileSync('supabase/tests/case-submissions.cjs','utf8').match(/await db\.exec\(`([\s\S]+?)`\);/)[1];
 await db.exec(bootstrap);
 const dir='acceptance-evidence/staging-preflight',manifest=JSON.parse(fs.readFileSync(dir+'/manifest.json'));
 for(const m of manifest.migrations){
  if(m.order===19)continue; // Explicit denial stays excluded, including local replay.
  const sql=fs.readFileSync(dir+'/replay/'+m.replay,'utf8');
  assert.equal(createHash('sha256').update(sql).digest('hex'),m.replay_sha256);await db.exec(sql);
 }
 await db.exec(`create table auth.sessions(id uuid primary key,user_id uuid,not_after timestamptz);
 create function auth.jwt() returns jsonb language sql stable as $$select current_setting('request.jwt.claims',true)::jsonb$$;
 -- Storage operation context is a simulator: real hosted delete semantics remain a gate.
 create function storage.allow_any_operation(ops text[]) returns boolean language sql stable as $$select coalesce(current_setting('test.storage.operation',true)=any(ops),false)$$;
 grant select,delete on storage.objects to service_role;`);
 const roles={owner:'super_admin',salesA:'sales',salesB:'sales',coordA:'office_admin',coordB:'office_admin',adminA:'office_admin',adminB:'office_admin',customer:null,member:null,partner:null};
 const ids={},sessions={};
 for(const [name,role] of Object.entries(roles)){
  ids[name]=randomUUID();sessions[name]=randomUUID();
  await db.query('insert into auth.users values($1,$2,now())',[ids[name],name+'@example.test']);
  await db.query('insert into auth.sessions values($1,$2,null)',[sessions[name],ids[name]]);
  if(role){await db.query('insert into public.staff_memberships(user_id,role,active) values($1,$2,true)',[ids[name],role]);await db.query("insert into public.staff_profiles(user_id,display_name,whatsapp) values($1,$2,'60100000000')",[ids[name],'FICTIONAL '+name]);}
 }
 await db.query("insert into public.e2_partners(user_id,display_name,code,commission_cents) values($1,'FICTIONAL','DOWNLOADTEST',1)",[ids.partner]);
 for(const name of ['coordA','coordB'])await db.query('insert into public.finance_dispatchers(user_id) values($1)',[ids[name]]);
 const as=async name=>{await db.exec('reset role');await db.query("select set_config('request.jwt.claim.sub',$1,false)",[ids[name]||'']);await db.query("select set_config('request.jwt.claims',$1,false)",[JSON.stringify({sub:ids[name],role:name?'authenticated':'anon',session_id:sessions[name]})]);await db.exec('set role '+(name?'authenticated':'anon'))};
 const root=()=>db.exec('reset role');
 const sources={};
 for(const [key,source,submitted,handed] of [['draft','sales_assisted',false,false],['received','sales_assisted',true,false],['handed','sales_assisted',true,true],['ordinary','staff',true,false],['aira','aira',true,false]]){
  const link=await scalar('insert into public.intake_links(salesperson,source,active) values($1,$2,$3) on conflict(salesperson) where source=\'sales_assisted\' do update set salesperson=excluded.salesperson returning id',[ids.salesA,source,source!=='sales_assisted']);
  const id=randomUUID(),file=randomUUID();
  await db.query("insert into public.intake_submissions(id,link_id,write_hash,salesperson,vehicle_summary,details,applicant_type,status,submitted_at,handed_at,expires_at) values($1,$2,$3,$4,'{}','{}','worker',$5,case when $6 then now() end,case when $7 then now() end,now()+interval '7 days')",[id,link,Buffer.from(randomUUID()),ids.salesA,submitted?'Received by Salesman':'Preparing',submitted,handed]);
  await db.query("insert into public.intake_files(id,submission_id,category,filename,mime_type,byte_size,path,state) values($1,$2,'ic_front','FICTIONAL.pdf','application/pdf',123,$3,'ready')",[file,id,id+'/'+file]);
  // Only in-memory metadata simulation. Never copy this fixture to hosted SQL.
  await db.query("insert into storage.objects(bucket_id,name,metadata) values('intake-documents',$1,'{\"size\":123,\"mimetype\":\"application/pdf\"}')",[id+'/'+file]);
  let caseId=null;if(submitted)caseId=await scalar('insert into public.finance_cases(intake_id,case_name,salesperson,coordinator,handed_at) values($1,$2,$3,$4,case when $5 then now() end) returning id',[id,'FICTIONAL '+key,ids.salesA,handed?ids.coordA:null,handed]);
  sources[key]={id,file,path:id+'/'+file,caseId};
 }
 const car=await scalar("insert into public.vehicles(plate,brand,model,variant,year,engine_litres,transmission,fuel_type,price) values('SYNTHDWN','Synthetic','Car','Auto',2020,1.5,'Auto','PETROL',50000) returning id");
 const loan=await scalar("insert into public.loan_applications(customer_id,vehicle_id,assigned_sales,vehicle_summary,applicant_type,status,submitted_at) values($1,$2,$3,'{}','worker','Submitted to E2',now()) returning id",[ids.customer,car,ids.salesA]);
 const loanFile=randomUUID(),loanPath=loan+'/'+loanFile;
 await db.query("insert into public.loan_documents(id,application_id,category,filename,mime_type,byte_size,path,state) values($1,$2,'ic_front','FICTIONAL.pdf','application/pdf',123,$3,'ready')",[loanFile,loan,loanPath]);
 await db.query("insert into storage.objects(bucket_id,name) values('loan-documents',$1)",[loanPath]);
 await db.exec(fs.readFileSync('supabase/proposals/document-download-boundary.sql','utf8'));
 const resolve=(source,id)=>scalar('select public.e2_resolve_document_download($1,$2)',[source,id]);
 const direct=(bucket,path)=>scalar('select count(*)::int from storage.objects where bucket_id=$1 and name=$2',[bucket,path]);
 await as(null);await assert.rejects(resolve('intake',sources.handed.file),/permission denied/);assertions++;evidence.push({label:'Anonymous cannot invoke resolver',pass:true});await root();
 for(const name of Object.keys(roles)){
  await as(name);
  for(const key of Object.keys(sources)){
   const allowed=key==='draft'?name==='salesA':['owner','salesA',...(['ordinary','aira','handed'].includes(key)?['coordA','coordB']:[])].includes(name);
   check(!!await resolve('intake',sources[key].file),allowed,name+' '+key+' broker permission');
   check(await direct('intake-documents',sources[key].path),0,name+' '+key+' direct Storage closed');
  }
  check(!!await resolve('loan',loanFile),['owner','salesA','coordA','coordB','customer'].includes(name),name+' registered customer/staff compatibility');
  check(await direct('loan-documents',loanPath),0,name+' registered direct Storage closed');
 }
 await as('coordB');
 const assign=async name=>{const revision=await scalar('select revision from public.finance_cases where id=$1',[sources.handed.caseId]);await q('select * from public.e2_assign_finance_admin($1,$2,$3,$4)',[sources.handed.caseId,ids[name],'FICTIONAL assignment',revision]);};
 await assign('adminA');await as('adminA');check(!!await resolve('intake',sources.handed.file),true,'Assigned admin positive');
 await as('coordB');await assign('adminB');await as('adminA');check(await resolve('intake',sources.handed.file),null,'Old assignee denied with unchanged session');
 await as('adminB');check(!!await resolve('intake',sources.handed.file),true,'New assignee positive');
 for(const name of ['salesA','adminB','coordA']){
  await root();await q('update public.staff_memberships set active=false where user_id=$1',[ids[name]]);await as(name);
  check(await resolve('intake',sources.handed.file),null,name+' deactivated same session denied');
  await root();await q('update public.staff_memberships set active=true where user_id=$1',[ids[name]]);
 }
 await root();await q('update public.finance_dispatchers set active=false where user_id=$1',[ids.coordB]);await as('coordB');
 check(await resolve('intake',sources.handed.file),null,'Coordinator capability revoked');
 await root();await q('delete from auth.sessions where id=$1',[sessions.adminB]);await as('adminB');
 check(await resolve('intake',sources.handed.file),null,'Logout removes live session');
 await root();await q("update auth.sessions set not_after=now()-interval '1 second' where user_id=$1",[ids.salesA]);await as('salesA');
 check(await resolve('intake',sources.handed.file),null,'Expired session refused');
 await root();await q('update auth.sessions set not_after=null where user_id=$1',[ids.salesA]);await as('salesA');
 await db.query("select set_config('request.jwt.claims',$1,false)",[JSON.stringify({role:'authenticated',session_id:sessions.customer})]);
 check(await resolve('intake',sources.handed.file),null,'Session belonging to another actor refused');
 await as('salesA');check(await resolve('loan',sources.handed.file),null,'Cross-source ID refused');
 check(await resolve('intake',randomUUID()),null,'Unknown file refused');
 await root();await q("update public.intake_files set state='removing' where id=$1",[sources.draft.file]);await as('salesA');
 check(await resolve('intake',sources.draft.file),null,'Removing file not downloadable');
 for(const op of ['storage.object.get_authenticated','storage.object.sign','storage.object.sign_many','storage.object.copy','storage.object.list','storage.render.image_authenticated','storage.s3.object.get','']){
  await db.query("select set_config('test.storage.operation',$1,false)",[op]);check(await direct('intake-documents',sources.draft.path),0,'Protected SELECT refused for '+(op||'unset context'));
 }
 for(const op of ['storage.object.delete','storage.object.delete_many']){
  await db.query("select set_config('test.storage.operation',$1,false)",[op]);check(await direct('intake-documents',sources.draft.path),1,'Own removing draft SELECT allowed only for '+op);
 }
 // Another permissive policy must never reopen a protected ready file.
 await root();await db.exec("create policy local_broad_control on storage.objects for select to authenticated using(true)");await as('salesA');
 await db.query("select set_config('test.storage.operation','storage.object.get_authenticated',false)");
 check(await direct('intake-documents',sources.handed.path),0,'Restrictive guard survives a permissive SELECT policy');
 await root();await db.exec('drop policy local_broad_control on storage.objects');await as('salesA');
 await db.query("select set_config('test.storage.operation','storage.object.delete_many',false)");
 check((await q('delete from storage.objects where name=$1 returning id',[sources.draft.path])).length,1,'Owner removal still works in Storage operation simulation');
 await root();await q('update public.loan_documents set removed_at=now() where id=$1',[loanFile]);await as('customer');
 check(await resolve('loan',loanFile),null,'Removed customer file not downloadable');
 check(await direct('loan-documents',loanPath),1,'Customer cleanup SELECT preserved');
 check((await q('delete from storage.objects where name=$1 returning id',[loanPath])).length,1,'Customer removal preserved');
 await root();await db.exec("create policy local_unrelated_control on storage.objects for select to authenticated using(name='unrelated-control'); insert into storage.objects(bucket_id,name) values('intake-documents','unrelated-control'),('loan-documents','unrelated-control'),('vehicle-photos','unrelated-control');");
 await as('member');await db.query("select set_config('test.storage.operation','',false)");
 for(const b of ['intake-documents','loan-documents','vehicle-photos'])check(await direct(b,'unrelated-control'),1,b+' unrelated control unchanged');
 await root();await db.exec('set role service_role');
 check(await direct('intake-documents',sources.aira.path),1,'AIRA service-only Storage authority unchanged');
 await assert.rejects(resolve('intake',sources.aira.file),/permission denied/);assertions++;evidence.push({label:'Service key cannot substitute a user in the resolver',pass:true});
 await root();check(await scalar("select pg_get_expr(adbin,adrelid) like '%14 days%' from pg_attrdef where adrelid='public.intake_links'::regclass and adnum=(select attnum from pg_attribute where attrelid='public.intake_links'::regclass and attname='expires_at')"),true,'14-day expiry retained');
 // Reversibility in a local transaction; no data or bucket move is required.
 await db.exec('begin; drop policy document_download_boundary on storage.objects;');await as('salesA');
 check(await direct('intake-documents',sources.handed.path),1,'Structural rollback restores historical rule (unsafe for release)');
 await root();await db.exec('rollback');await as('salesA');check(await direct('intake-documents',sources.handed.path),0,'Rollback test leaves protection installed');
 fs.writeFileSync('acceptance-evidence/document-download-db.json',JSON.stringify({local_only:true,assertions,evidence,limitations:['Simulated auth.sessions and Storage operation context','No real CDN invalidation or HTTP deletion proof']},null,2));
 console.log(JSON.stringify({passed:assertions,local_only:true}));await db.close();
})().catch(e=>{console.error(e);process.exitCode=1});
