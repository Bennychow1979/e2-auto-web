// Local-only operator rehearsal. Real migrations; in-memory PostgreSQL and Storage.
// No Supabase client, Auth service identity, Vault, network, cron or deployment.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';

test('database operator completes bounded manual cleanup using existing 003 contracts',async()=>{
 const db=new PGlite();let checks=0,storageCalls=0;
 const equal=(actual,expected)=>{assert.deepEqual(actual,expected);checks++};
 const deny=async run=>{await assert.rejects(run,/permission denied|lease unavailable|fenced/i);checks++};
 const rows=async(sql,args=[])=>(await db.query(sql,args)).rows;
 const scalar=async(sql,args=[])=>Object.values((await rows(sql,args))[0])[0];
 const call=(name,args=[])=>scalar('select public.'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+')',args);
 const migrate=async name=>db.exec(fs.readFileSync(new URL('../supabase/migrations/'+name,import.meta.url),'utf8'));
 try{
  await db.exec(`
   create role anon;create role authenticated;create role service_role bypassrls;
   create schema auth;create schema storage;
   create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);
   create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
   create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
   create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text,metadata jsonb,last_accessed_at timestamptz,version text,updated_at timestamptz,unique(bucket_id,name));
   alter table storage.objects enable row level security;
   grant usage on schema public,auth,storage to anon,authenticated,service_role;
   grant select,insert,update,delete on storage.objects to anon,authenticated;
   grant execute on function auth.uid() to anon,authenticated;
   alter default privileges in schema public grant execute on functions to anon,authenticated;
  `);
  for(const name of [
   '202609120001_inventory.sql','202609130002_photo_order.sql','202609130003_photo_limit_30.sql',
   '202609130004_super_admin.sql','202609130005_staff_profiles.sql','202609130006_customers.sql',
   '202609140006_saved_vehicles.sql','202609140007_customer_workspace.sql','202609140008_loan_validation.sql',
   '202609140009_loan_workflow.sql','202609140010_loan_documents.sql','202609140011_guest_intake.sql',
   '202609140012_office_admin.sql','202609230001_optional_intake_vehicle.sql','202610080001_case_submissions.sql'
  ])await migrate(name);
  const sales=randomUUID(),owner=randomUUID();
  for(const [id,role]of [[sales,'sales'],[owner,'super_admin']]){
   await db.query('insert into auth.users values($1,$2,now())',[id,'fictional-'+role+'@example.test']);
   await db.query('insert into public.staff_memberships(user_id,role,active) values($1,$2,true)',[id,role]);
  }
  await db.query("insert into public.intake_links(id,salesperson) values('2700f7df-7787-4a18-b1bb-eaba47882537',$1)",[sales]);
  for(const name of [
   '202610200006_applicant_upload_defaults.sql','20261116152527_aira_public_intake.sql',
   '202612040001_sales_assisted_intake.sql','202612040002_sales_assisted_finance_followup.sql',
   '202612040003_assisted_draft_cleanup.sql'
  ])await migrate(name); // Deliberately excludes the permanent-link proposal and scheduler package.
  const link=await scalar("insert into public.intake_links(salesperson,source,active) values($1,'sales_assisted',false) returning id",[sales]);
  const seed=async(count=1)=>{
   const id=randomUUID(),files=[];
   await db.query(`insert into public.intake_submissions(id,link_id,write_hash,salesperson,vehicle_summary,applicant_type,source,details,created_at,expires_at)
    values($1::uuid,$2,sha256(convert_to(($1::uuid)::text,'UTF8')),$3,'{}','worker','sales_assisted','{"name":"FICTIONAL MANUAL REHEARSAL"}',now()-interval '12 days',now()-interval '2 days')`,[id,link,sales]);
   for(let i=0;i<count;i++){
    const file={id:randomUUID()};file.path=id+'/'+file.id;
    await db.query("insert into public.intake_files(id,submission_id,category,filename,mime_type,byte_size,path,state) values($1,$2,'ic_front','FICTIONAL.pdf','application/pdf',123,$3,'ready')",[file.id,id,file.path]);
    await db.query("insert into storage.objects(bucket_id,name,metadata) values('intake-documents',$1,'{\"size\":123,\"mimetype\":\"application/pdf\"}')",[file.path]);
    files.push(file);
   }
   return{id,files};
  };
  const claim=()=>call('e2_claim_assisted_cleanup');
  const files=j=>call('e2_assisted_cleanup_files',[j.id,j.lease]);
  const acknowledge=(j,f)=>call('e2_finish_assisted_cleanup_file',[j.id,j.lease,f.id]);
  const finish=(j,outcome='ok')=>call('e2_finish_assisted_cleanup',[j.id,j.lease,outcome]);
  const enabled=on=>db.query('update public.assisted_cleanup_config set enabled=$1,endpoint=null where singleton',[on]);
  // The runbook enables one DB call only inside a transaction that commits OFF.
  const operatorWindow=async operation=>{
   await db.exec(`begin;set local statement_timeout='15s';set local idle_in_transaction_session_timeout='15s';
    do $guard$ begin
     if not exists(select 1 from public.assisted_cleanup_config where singleton and not enabled and endpoint is null for update)
     then raise exception 'Manual cleanup requires OFF and NULL endpoint';end if;
    end $guard$;update public.assisted_cleanup_config set enabled=true where singleton;`);
   try{const result=await operation();await enabled(false);await db.exec('commit');return result;}
   catch(error){await db.exec('rollback');throw error;}
  };
  const present=path=>scalar("select exists(select 1 from storage.objects where bucket_id='intake-documents' and name=$1)",[path]);
  // Test clock control only. A real operator waits for persisted retry/lease times.
  const elapsed=()=>db.exec("update public.assisted_cleanup_jobs set next_attempt_at=now()-interval '1 second',lease_until=now()-interval '1 second'");
  const storage={remove:async(path,{fail=false}={})=>{
   storageCalls++;
   if(fail)throw Error('Synthetic Storage API failure');
   // This is an in-memory stand-in for official Storage.remove/UI, never deployment SQL.
   await db.query("delete from storage.objects where bucket_id='intake-documents' and name=$1",[path]);
  }};

  const controls=[];
  for(const mode of ['staff','aira','submitted','handed','assigned','case','unexpired','grace','young','status']){
   const draft=await seed();controls.push(draft);
   if(mode==='staff'||mode==='aira')await db.query('update public.intake_submissions set source=$2 where id=$1',[draft.id,mode]);
   if(mode==='submitted')await db.query("update public.intake_submissions set submitted_at=now(),status='Received by Salesman' where id=$1",[draft.id]);
   if(mode==='handed')await db.query('update public.intake_submissions set handed_at=now() where id=$1',[draft.id]);
   if(mode==='assigned')await db.query('update public.intake_submissions set office_admin=$2 where id=$1',[draft.id,owner]);
   if(mode==='case')await db.query("insert into public.finance_cases(intake_id,case_name,salesperson) values($1,'FICTIONAL CONTROL',$2)",[draft.id,sales]);
   if(mode==='unexpired')await db.query("update public.intake_submissions set expires_at=now()+interval '1 day' where id=$1",[draft.id]);
   if(mode==='grace')await db.query("update public.intake_submissions set expires_at=now()-interval '23 hours' where id=$1",[draft.id]);
   if(mode==='young')await db.query("update public.intake_submissions set created_at=now()-interval '7 days' where id=$1",[draft.id]);
   if(mode==='status')await db.query("update public.intake_submissions set status='Needs information' where id=$1",[draft.id]);
   equal(await call('e2_assisted_cleanup_eligible',[draft.id]),false);
  }
  const controlIds=controls.map(d=>d.id);
  const controlSnapshot=async()=>({
   submissions:await rows('select * from public.intake_submissions where id=any($1::uuid[]) order by id',[controlIds]),
   files:await rows('select * from public.intake_files where submission_id=any($1::uuid[]) order by id',[controlIds]),
   objects:await rows("select * from storage.objects where split_part(name,'/',1)=any($1::text[]) order by id",[controlIds])
  });
  const before=await controlSnapshot(),target=await seed(6);
  equal(await scalar('select current_user'),'postgres');
  equal(await claim(),null);
  equal(await scalar('select assisted_cleanup_started_at from public.intake_submissions where id=$1',[target.id]),null);
  for(const [role,id]of [['anon',''],['authenticated',sales],['authenticated',owner]]){
   await db.query("select set_config('request.jwt.claim.sub',$1,false)",[id]);
   await db.exec('set role '+role);
   await deny(claim);
   await deny(()=>files({id:target.id,lease:randomUUID()}));
   await deny(()=>acknowledge({id:target.id,lease:randomUUID()},target.files[0]));
   await deny(()=>finish({id:target.id,lease:randomUUID()}));
   await deny(()=>enabled(true));
   await db.exec('reset role');
  }
  await db.query("select set_config('request.jwt.claim.sub','',false)");
  await enabled(true);
  equal(await call('e2_dispatch_assisted_cleanup'),null); // NULL endpoint; no old HTTP dispatch.
  let job=await claim();equal(job.id,target.id);equal(await claim(),null);
  let manifest=await files(job);equal(manifest.length,5);
  equal(manifest.every(f=>f.path===job.id+'/'+f.id),true);
  await deny(()=>files({...job,lease:randomUUID()}));
  equal(await acknowledge(job,manifest[0]),false);
  equal(await scalar('select count(*)::int from public.intake_files where submission_id=$1',[target.id]),6);
  const premature=await finish(job);equal(premature.complete,false);equal(premature.outcome,'remaining');
  equal(await scalar('select assisted_cleanup_completed_at from public.intake_submissions where id=$1',[target.id]),null);
  equal(await claim(),null); // Retry backoff, not manual lease clearing.
  await elapsed();const oldJob=job;job=await claim();equal(job.id,target.id);equal(job.lease===oldJob.lease,false);
  await deny(()=>files(oldJob));
  await deny(()=>db.query('update public.intake_submissions set submitted_at=now() where id=$1',[target.id]));
  await deny(()=>db.query('update public.intake_submissions set office_admin=$2 where id=$1',[target.id,owner]));
  await enabled(false);await deny(()=>files(job));await deny(()=>acknowledge(job,manifest[0]));await deny(()=>finish(job));
  equal(await present(manifest[0].path),true);
  await enabled(true);manifest=await files(job);
  await assert.rejects(()=>storage.remove(manifest[0].path,{fail:true}),/Synthetic Storage API failure/);checks++;
  equal(await present(manifest[0].path),true);
  equal((await finish(job,'storage_failed')).complete,false);
  equal(await scalar('select lease is null from public.assisted_cleanup_jobs where submission_id=$1',[target.id]),true);
  await enabled(false);equal(await claim(),null);

  await elapsed();await enabled(true);job=await claim();manifest=await files(job);
  // Manual runbook consumes only the original five-item manifest, rechecking each item.
  for(const file of manifest){
   equal((await files(job)).some(f=>f.id===file.id&&f.path===file.path),true);
   await storage.remove(file.path);equal(await acknowledge(job,file),true);
  }
  equal(await acknowledge(job,manifest[0]),true); // Lost acknowledgement is idempotent.
  const firstBatch=await finish(job);equal(firstBatch,{complete:false,outcome:'remaining'});
  equal(await scalar('select count(*)::int from public.intake_files where submission_id=$1',[target.id]),1);
  equal(await scalar("select details->>'name' from public.intake_submissions where id=$1",[target.id]),'FICTIONAL MANUAL REHEARSAL');
  await enabled(false);await elapsed();await enabled(true);job=await claim();manifest=await files(job);equal(manifest.length,1);
  await storage.remove(manifest[0].path); // Simulate process interruption before DB acknowledgement.
  equal(await scalar('select count(*)::int from public.intake_files where submission_id=$1',[target.id]),1);
  await elapsed();await deny(()=>acknowledge(job,manifest[0]));await enabled(false);equal(await claim(),null);
  await enabled(true);const recovered=await claim();equal(recovered.id,target.id);equal(recovered.lease===job.lease,false);
  equal(await present(manifest[0].path),false);
  equal(await acknowledge(recovered,manifest[0]),true);
  equal(await finish(recovered),{complete:true,outcome:'complete'});
  equal(await scalar('select details from public.intake_submissions where id=$1',[target.id]),{});
  equal(await scalar('select assisted_cleanup_completed_at is not null from public.intake_submissions where id=$1',[target.id]),true);
  equal(await claim(),null);

  const stray=await seed(0),strayPath=stray.id+'/'+randomUUID();
  await db.query("insert into storage.objects(bucket_id,name) values('intake-documents',$1)",[strayPath]);
  const strayJob=await claim();equal(strayJob.id,stray.id);equal(await files(strayJob),[]);
  equal(await finish(strayJob),{complete:false,outcome:'verification_failed'});
  equal(await present(strayPath),true); // Unknown objects must never be guessed/deleted.
  await enabled(false);
  equal(await scalar('select enabled=false and endpoint is null from public.assisted_cleanup_config where singleton'),true);
  equal(await scalar('select count(*)::int from public.assisted_cleanup_jobs where lease is not null'),0);
  equal(await scalar('select count(*)::int from public.assisted_cleanup_dispatches'),0);
  equal(await scalar("select count(*)::int from pg_namespace where nspname in ('e2_cleanup_identity','vault','cron','net')"),0);
  equal(await scalar('select count(*)::int from auth.users'),2); // Existing fictional staff only.
  equal(await controlSnapshot(),before);
  // Exact documented short-transaction workflow: persistently OFF even between UI steps.
  const manual=await seed();
  const manualJob=await operatorWindow(claim);equal(manualJob.id,manual.id);
  equal(await scalar('select enabled from public.assisted_cleanup_config where singleton'),false);
  await deny(()=>files(manualJob));
  const manualFiles=await operatorWindow(()=>files(manualJob));equal(manualFiles,manual.files);
  equal(await scalar('select enabled from public.assisted_cleanup_config where singleton'),false);
  await deny(()=>operatorWindow(()=>files({...manualJob,lease:randomUUID()})));
  equal(await scalar('select enabled from public.assisted_cleanup_config where singleton'),false);
  equal(await operatorWindow(()=>acknowledge(manualJob,manualFiles[0])),false);
  await storage.remove(manualFiles[0].path);
  equal(await operatorWindow(()=>acknowledge(manualJob,manualFiles[0])),true);
  equal(await operatorWindow(()=>finish(manualJob)),{complete:true,outcome:'complete'});
  equal(await scalar('select enabled=false and endpoint is null from public.assisted_cleanup_config where singleton'),true);
  equal(await scalar('select count(*)::int from public.assisted_cleanup_jobs where lease is not null'),0);
  console.log(JSON.stringify({passed:checks,storageCalls,local:true,inMemoryPostgres:true,mockedStorage:true,hosted:false,serviceIdentityCreated:false,automaticScheduling:false}));
 }finally{await db.close()}
});
