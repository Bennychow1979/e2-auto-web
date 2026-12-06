// LOCAL PGlite/RLS acceptance. Branch labels are fixture metadata, never ACL fields.
const fs=require('node:fs'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const {PGlite}=require('@electric-sql/pglite');
global.fetch=()=>{throw Error('Local test has no network')};
(async()=>{
 const db=new PGlite();let assertions=0;const evidence=[];
 const check=(got,want,label)=>{assert.deepEqual(got,want,label);assertions++;evidence.push({label,pass:true});};
 const q=async(sql,args=[]) => (await db.query(sql,args)).rows;
 const scalar=async(sql,args=[])=>Object.values((await q(sql,args))[0])[0];
 const bootstrap=fs.readFileSync('supabase/tests/case-submissions.cjs','utf8').match(/await db\.exec\(`([\s\S]+?)`\);/)[1];
 await db.exec(bootstrap);
 const dir='acceptance-evidence/staging-preflight',manifest=JSON.parse(fs.readFileSync(dir+'/manifest.json'));
 const {createHash}=require('node:crypto');
 for(const m of manifest.migrations){const sql=fs.readFileSync(dir+'/replay/'+m.replay,'utf8');assert.equal(createHash('sha256').update(sql).digest('hex'),m.replay_sha256);await db.exec(sql);}
 const roles={owner:['super_admin','Gamma'],salesA:['sales','Alpha'],salesB:['sales','Beta'],salesC:['sales','Alpha'],coordinatorA:['office_admin','Alpha'],coordinatorB:['office_admin','Beta'],adminA:['office_admin','Gamma'],adminB:['office_admin','Beta'],plainAdmin:['admin','Gamma'],customer:[null,'Alpha'],member:[null,'Beta'],partner:[null,'Beta']};
 const ids={};
 for(const [name,[role,branch]] of Object.entries(roles)){
  ids[name]=randomUUID();await db.query('insert into auth.users values($1,$2,now())',[ids[name],name+'@example.test']);
  if(role){await db.query('insert into public.staff_memberships(user_id,role,active) values($1,$2,true)',[ids[name],role]);await db.query('insert into public.staff_profiles(user_id,display_name,whatsapp) values($1,$2,$3)',[ids[name],'FICTIONAL '+branch+' '+name,'60100000000']);}
 }
 await db.query("insert into public.e2_partners(user_id,display_name,code,commission_cents) values($1,'FICTIONAL Beta Partner','E2TESTPARTNER',1)",[ids.partner]);
 for(const name of ['coordinatorA','coordinatorB'])await db.query('insert into public.finance_dispatchers(user_id) values($1)',[ids[name]]);
 const as=async name=>{await db.exec('reset role');await db.query("select set_config('request.jwt.claim.sub',$1,false)",[ids[name]||'']);await db.exec('set role '+(name?'authenticated':'anon'))};
 const root=()=>db.exec('reset role');
 const links={};for(const source of ['sales_assisted','staff','aira'])links[source]=await scalar('insert into public.intake_links(salesperson,source,active) values($1,$2,$3) returning id',[ids.salesA,source,source!=='sales_assisted']);
 const sources={};
 for(const [key,source,submitted,handed] of [['draft','sales_assisted',false,false],['received','sales_assisted',true,false],['handed','sales_assisted',true,true],['ordinary','staff',true,false],['aira','aira',true,false]]){
  const id=randomUUID(),file=randomUUID();
  await db.query("insert into public.intake_submissions(id,link_id,write_hash,salesperson,vehicle_summary,details,applicant_type,status,submitted_at,handed_at,expires_at) values($1,$2,$3,$4,'{}','{\"name\":\"FICTIONAL ONLY\"}','worker',$5,case when $6 then now() end,case when $7 then now() end,now()+interval '7 days')",[id,links[source],Buffer.from(randomUUID()),ids.salesA,submitted?'Received by Salesman':'Preparing',submitted,handed]);
  // Only the in-memory Storage metadata simulator; never run this seed hosted.
  await db.query("insert into public.intake_files(id,submission_id,category,filename,mime_type,byte_size,path,state) values($1,$2,'ic_front','FICTIONAL.pdf','application/pdf',123,$3,'ready')",[file,id,id+'/'+file]);
  await db.query("insert into storage.objects(bucket_id,name,metadata) values('intake-documents',$1,'{\"size\":123,\"mimetype\":\"application/pdf\"}')",[id+'/'+file]);
  let caseId=null;if(submitted)caseId=await scalar('insert into public.finance_cases(intake_id,case_name,salesperson,coordinator,handed_at) values($1,$2,$3,$4,case when $5 then now() end) returning id',[id,'FICTIONAL '+key,ids.salesA,handed?ids.coordinatorA:null,handed]);
  sources[key]={id,file,path:id+'/'+file,caseId};
 }

 const car=await scalar("insert into public.vehicles(plate,brand,model,variant,year,engine_litres,transmission,fuel_type,price) values('SYNTHFIN','Synthetic','Car','Auto',2020,1.5,'Auto','PETROL',50000) returning id");
 const loan=await scalar("insert into public.loan_applications(customer_id,vehicle_id,assigned_sales,vehicle_summary,applicant_type,status,submitted_at) values($1,$2,$3,'{}','worker','Submitted to E2',now()) returning id",[ids.customer,car,ids.salesA]);
 const loanFile=randomUUID(),loanPath=loan+'/'+loanFile;
 await db.query("insert into public.loan_documents(id,application_id,category,filename,mime_type,byte_size,path,state) values($1,$2,'ic_front','FICTIONAL.pdf','application/pdf',123,$3,'ready')",[loanFile,loan,loanPath]);
 await db.query("insert into storage.objects(bucket_id,name,metadata) values('loan-documents',$1,'{\"size\":123,\"mimetype\":\"application/pdf\"}')",[loanPath]);
 for(const [name,expected] of [['salesA',1],['salesB',0],['salesC',0],['adminA',0],['adminB',0],['plainAdmin',0],['member',0],['partner',0],['owner',1],['coordinatorA',1],['coordinatorB',1]]){
  await as(name);
  check(await scalar('select count(*)::int from public.loan_applications where id=$1',[loan]),expected,name+' registered submitted source scope');
  check(await scalar('select count(*)::int from public.loan_documents where id=$1',[loanFile]),expected,name+' registered document metadata scope');
  check(await scalar("select count(*)::int from storage.objects where bucket_id='loan-documents' and name=$1",[loanPath]),expected,name+' registered private object scope');
 }
 await root();
 const visible=async(key)=>({source:await scalar('select count(*)::int from public.intake_submissions where id=$1',[sources[key].id]),case:sources[key].caseId?await scalar('select count(*)::int from public.finance_cases where id=$1',[sources[key].caseId]):0,file:await scalar('select count(*)::int from public.intake_files where id=$1',[sources[key].file]),object:await scalar("select count(*)::int from storage.objects where bucket_id='intake-documents' and name=$1",[sources[key].path])});
 const none={source:0,case:0,file:0,object:0},all={source:1,case:1,file:1,object:1};
 for(const name of ['salesB','salesC','adminA','adminB','plainAdmin','member','partner']){
  await as(name);for(const key of ['received','handed'])check(await visible(key),none,name+' '+roles[name][1]+' cannot read unowned/unassigned '+key);
  check((await visible('draft')).object,0,name+' cannot read owner draft object');
 }
 await as('salesA');for(const key of ['received','handed'])check(await visible(key),all,'Owning Sales Alpha reads '+key);
 check((await visible('draft')).object,1,'Owning Sales reads private draft object through dedicated policy');
 for(const name of ['coordinatorA','coordinatorB']){
  await as(name);check(await visible('received'),none,name+' cannot read assisted before handover');check((await visible('draft')).object,0,name+' cannot read private assisted draft');
  check(await visible('handed'),all,name+' reads handed case globally across fictional branches');
  for(const key of ['ordinary','aira'])check(await visible(key),all,name+' existing global submitted '+key+' read is preserved');
  await assert.rejects(db.query('select * from public.e2_assign_finance_admin($1,$2,$3,$4)',[sources.received.caseId,ids.adminA,'FICTIONAL assignment',1]),/Assigned case access|required|handover/);assertions++;
  await assert.rejects(db.query('select * from public.e2_save_finance_application($1,null,$2,null)',[sources.handed.caseId,'{}']),/Assigned Office Admin/);assertions++;
 }
 const assign=async actor=>{await as(actor);const rev=await scalar('select revision from public.finance_cases where id=$1',[sources.handed.caseId]);return q('select * from public.e2_assign_finance_admin($1,$2,$3,$4)',[sources.handed.caseId,ids.adminA,'FICTIONAL cross-branch assignment',rev]);};
 await assign('coordinatorB'); // Other coordinator, not the named handover recipient.
 await as('adminA');check(await visible('handed'),all,'Assigned Loan Admin Gamma reads Alpha case after Beta coordinator assignment');
 check(await visible('received'),none,'Assigned Admin cannot read a second unassigned case');
 await as('adminB');check(await visible('handed'),none,'Unassigned Loan Admin Beta stays denied');
 await as('owner');for(const key of ['received','handed'])check(await visible(key),all,'Existing Super Admin global submitted access: '+key);
 check((await visible('draft')).object,0,'Super Admin does not gain owner-only assisted draft object');
 for(const actor of ['salesA','adminA','coordinatorA','coordinatorB']){
  await root();await db.query('update public.staff_memberships set active=false where user_id=$1',[ids[actor]]);await as(actor);
  check(await visible('handed'),none,'Inactive membership immediately blocks '+actor+' across read surfaces');
  await root();await db.query('update public.staff_memberships set active=true where user_id=$1',[ids[actor]]);
 }

 await root();await db.query('update public.finance_dispatchers set active=false where user_id=$1',[ids.coordinatorB]);await as('coordinatorB');
 check(await visible('handed'),none,'Revoked coordinator capability immediately blocks global read');
 await as('coordinatorA');const revision=await scalar('select revision from public.finance_cases where id=$1',[sources.handed.caseId]);
 await q('select * from public.e2_assign_finance_admin($1,$2,$3,$4)',[sources.handed.caseId,ids.adminB,'FICTIONAL reassignment',revision]);
 await as('adminA');check(await visible('handed'),none,'Previous assigned Admin loses case and file access after reassignment');
 await as('adminB');check(await visible('handed'),all,'New assigned Admin gains case and file access after reassignment');
 await as('partner');await assert.rejects(db.query('select public.e2_staff_intake_begin($1,$2,$3,true)',[randomUUID(),randomUUID(),'worker']),/Active sales staff/);assertions++;
 await as(null);await assert.rejects(db.query('select * from public.intake_files'));assertions++;
 check(await scalar("select count(*)::int from storage.objects where bucket_id='intake-documents'"),0,'Anonymous cannot read any synthetic private object');
 await root();check(await scalar("select count(*)::int from information_schema.columns where table_schema='public' and column_name ~* 'branch'"),0,'Branch labels do not introduce a branch ACL');
 await db.close();
 fs.writeFileSync('acceptance-evidence/assisted-access-boundaries.json',JSON.stringify({passed:true,assertions,fixture_branches:roles,evidence,limitations:['Local PostgreSQL/RLS simulator; not hosted Auth/Storage','Branch names are labels only','All configured coordinators may dispatch handed assisted cases; ordinary/AIRA submitted visibility remains global']},null,2)+'\n');
 console.log(JSON.stringify({passed:true,assertions,scope:'local RLS, actual Partner membership, distinct fictional branch labels; no branch ACL'}));
})().catch(e=>{console.error(e);process.exitCode=1});
