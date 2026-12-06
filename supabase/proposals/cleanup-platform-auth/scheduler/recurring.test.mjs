import assert from 'node:assert/strict';import fs from 'node:fs';
import {createSchedulerFixture} from './fixture.mjs';
const db=await createSchedulerFixture();let checks=0;
const ok=(value,label)=>{assert(value,label);checks++};
const deny=async(fn,label)=>{await assert.rejects(fn,undefined,label);checks++};
const row=async sql=>(await db.query(sql)).rows[0];
const scalar=async sql=>Object.values(await row(sql))[0];
const tick=()=>db.query('select e2_cleanup_identity.recurring_tick()');
const arm=()=>db.query("select e2_cleanup_identity.arm_recurring(now()+interval '1 day',3600,3,99)");
const uid='11111111-1111-4111-8111-111111111111';
try{
await db.exec(`alter table cron.job add column command text;
create table e2_cleanup_identity.release_binding(singleton boolean default true,project_ref text);
insert into e2_cleanup_identity.release_binding values(true,'ewtcepvcnmiyzzunaaxv');
create table public.intake_submissions(id uuid primary key,source text default 'sales_assisted',status text default 'Preparing',submitted_at timestamptz,handed_at timestamptz,office_admin uuid,assisted_cleanup_completed_at timestamptz,assisted_cleanup_started_at timestamptz,expires_at timestamptz default now()-interval '2 days',created_at timestamptz default now()-interval '10 days');
create table public.finance_cases(intake_id uuid);
create table public.assisted_cleanup_jobs(submission_id uuid primary key,lease uuid,lease_until timestamptz,attempts integer,next_attempt_at timestamptz default now(),completed_at timestamptz,last_result text,updated_at timestamptz default now());
create table e2_cleanup_identity.cleanup_scope(submission_id uuid primary key references public.intake_submissions(id));
insert into public.intake_submissions(id,status) values('22222222-2222-4222-8222-222222222222','Preparing'),('33333333-3333-4333-8333-333333333333','Preparing');
insert into auth.users values('${uid}','e2-cleanup-service@example.test','e2_cleanup_worker_test',now(),null);
insert into e2_cleanup_identity.state(user_id,secret_id,phase)values('${uid}',vault.create_secret('synthetic-credential','service-pw','test'),'ready');`);
const baseSQL=fs.readFileSync('supabase/migrations/202612040003_assisted_draft_cleanup.sql','utf8');
await db.exec(baseSQL.slice(baseSQL.indexOf('create function public.e2_assisted_cleanup_eligible'),baseSQL.indexOf('-- Persistent fence')));
const scopeSQL=fs.readFileSync(new URL('cleanup-scope.sql',import.meta.url),'utf8');
await db.exec(scopeSQL.slice(scopeSQL.indexOf('create or replace function public.e2_claim_assisted_cleanup'),scopeSQL.lastIndexOf('commit;')));
await db.exec(fs.readFileSync(new URL('recurring.sql',import.meta.url),'utf8'));
const reset=async()=>db.exec(`
set test.error='';delete from public.assisted_cleanup_jobs;delete from public.finance_cases;delete from e2_cleanup_identity.recurring_cycles;delete from e2_cleanup_identity.cleanup_runs;
delete from test_http_calls;delete from auth.sessions;delete from staff_memberships;delete from cron.job;
insert into cron.job values(99,'e2-assisted-cleanup-recurring','select e2_cleanup_identity.recurring_tick();'),(100,'unrelated-job','select 1');
update auth.users set banned_until=null,role='e2_cleanup_worker_test';
update e2_cleanup_identity.state set phase='ready',revision=1,pending_secret_id=null,allowed_session=null,enabled_until=null;
update e2_cleanup_identity.operation_lease set token=null,expires_at=null;
update e2_cleanup_identity.cleanup_scheduler set enabled=false,expires_at=null,job_id=null,ticks=0;
update e2_cleanup_identity.scheduler set enabled=false;
update e2_cleanup_identity.cleanup_control set enabled=false,expires_at=null;
update public.assisted_cleanup_config set enabled=false,endpoint=null;
update e2_cleanup_identity.release_binding set project_ref='ewtcepvcnmiyzzunaaxv';
update public.intake_submissions set status='Preparing',source='sales_assisted',submitted_at=null,handed_at=null,office_admin=null,assisted_cleanup_started_at=null;
delete from e2_cleanup_identity.cleanup_scope;insert into e2_cleanup_identity.cleanup_scope values('22222222-2222-4222-8222-222222222222');
update e2_cleanup_identity.recurrence set enabled=false,authorization_until=null,cycles_started=0,active_cycle=null,next_due=null,last_result=null,reconciliation_required=false;
`);
const gatesOff=async()=>{
 ok(await scalar('select not enabled from e2_cleanup_identity.recurrence'),'controller off');
 ok(await scalar('select not enabled from e2_cleanup_identity.cleanup_scheduler'),'bounded scheduler off');
 ok(await scalar('select not enabled from e2_cleanup_identity.cleanup_control'),'scope off');
 ok(await scalar('select not enabled and endpoint is null from assisted_cleanup_config'),'DB off');
 ok(await scalar('select count(*)=1 from cron.job where jobid=100'),'unrelated job preserved');
};
await tick();ok(await scalar('select count(*)=0 from test_http_calls'),'install/tick is inert');
ok(await scalar('select not enabled from e2_cleanup_identity.recurrence'),'default off');
await reset();await db.exec('delete from e2_cleanup_identity.cleanup_scope');await deny(arm,'empty scope rejected');
for(const args of ["null,3600,3,99","now()+interval '2 minutes',3600,3,99","now()+interval '40 days',3600,3,99","now()+interval '1 day',60,3,99","now()+interval '1 day',3600,0,99","now()+interval '1 day',3600,3,100"]){
 await reset();await deny(()=>db.query('select e2_cleanup_identity.arm_recurring('+args+')'),'invalid authorization rejected');
}
await reset();await arm();await deny(arm,'cannot overwrite existing authorization');
await db.exec('begin;select e2_cleanup_identity.recurring_tick();select e2_cleanup_identity.recurring_tick();commit;');
ok(await scalar('select count(*)=1 from test_http_calls'),'same transaction cannot execute prepared worker');
ok(await scalar("select r.started_at=s.armed_at from e2_cleanup_identity.cleanup_runs r cross join e2_cleanup_identity.cleanup_scheduler s"),'receipt timestamp matches bounded arm');
ok(await scalar("select c.run_id=r.id from e2_cleanup_identity.recurring_cycles c cross join e2_cleanup_identity.cleanup_runs r"),'exact run correlation');
await tick();ok(await scalar("select phase='complete' and logout_confirmed and token_retired from e2_cleanup_identity.recurring_cycles"),'first cycle completes');
ok(await scalar('select enabled and active_cycle is null and next_due>now()+interval \'59 minutes\' from e2_cleanup_identity.recurrence'),'wait at least cadence');
await tick();ok(await scalar('select count(*)=3 from test_http_calls'),'duplicate idle tick does not call network');
for(let i=0;i<2;i++){await db.exec("update e2_cleanup_identity.recurrence set next_due=now()-interval '1 second'");await tick();await tick();}
ok(await scalar('select count(*)=3 from e2_cleanup_identity.recurring_cycles'),'three separate cycles');
ok(await scalar('select count(distinct run_id)=3 from e2_cleanup_identity.recurring_cycles'),'fresh one-use run each cycle');
ok(await scalar('select count(*)=0 from auth.sessions'),'all synthetic sessions logged out');
ok(await scalar("select last_result='cycle_limit' from e2_cleanup_identity.recurrence"),'bounded total cycle limit');await gatesOff();
const stoppedAfterLimit=await scalar('select e2_cleanup_identity.stop_recurring()');
ok(stoppedAfterLimit.jobCancelled===true&&!stoppedAfterLimit.reconciliationRequired,'stop after cycle limit is idempotent');
await reset();await arm();await tick();
const firstStop=await scalar('select e2_cleanup_identity.stop_recurring()');
const secondStop=await scalar('select e2_cleanup_identity.stop_recurring()');
ok(firstStop.jobCancelled===true&&secondStop.jobCancelled===true&&!secondStop.reconciliationRequired,'repeated stop remains complete');
ok(await scalar('select e2_cleanup_identity.recurring_authorization_valid()'),'clean stopped controller preserves independent bounded authorization');
const callsAfterStop=await scalar('select count(*) from test_http_calls');await tick();ok(await scalar('select count(*) from test_http_calls')===callsAfterStop,'stopped controller stays off');
await reset();await arm();await db.exec("update e2_cleanup_identity.operation_lease set token=gen_random_uuid(),expires_at=now()+interval '1 minute'");await tick();
ok(await scalar('select cycles_started=0 and enabled from e2_cleanup_identity.recurrence'),'credential maintenance lease does not consume cycle');ok(await scalar('select count(*)=0 from test_http_calls'),'busy lease has no HTTP');
for(const [sql,reason] of [
 ["insert into e2_cleanup_identity.cleanup_scope values('33333333-3333-4333-8333-333333333333')",'scope_changed'],
 ["delete from e2_cleanup_identity.cleanup_scope",'scope_changed'],
 ["update e2_cleanup_identity.state set revision=2",'identity_changed'],
 ["update e2_cleanup_identity.state set phase='revoked'",'identity_changed'],
 ["update auth.users set banned_until=now()+interval '1 day'",'identity_changed'],
 ["insert into staff_memberships values('"+uid+"','salesperson',true)",'identity_changed'],
 ["update e2_cleanup_identity.release_binding set project_ref='abcdefghijklmnopqrst'",'binding_changed'],
 ["update e2_cleanup_identity.recurrence set authorization_until=now()-interval '1 second'",'authorization_expired'],
 ["update cron.job set command='select 1' where jobid=99",'job_changed']
]){
 await reset();await arm();await tick();await db.exec(sql);await tick();await gatesOff();
 ok((await row('select last_result from e2_cleanup_identity.recurrence')).last_result===reason,reason);
 ok(await scalar('select allowed_session is null from e2_cleanup_identity.state'),'prepared session permission removed');
 ok(await scalar("select decrypted_secret='retired' from vault.decrypted_secrets where id=(select jwt_secret_id from e2_cleanup_identity.cleanup_runs)"),'prepared token retired');
 ok(await scalar('select count(*)=2 from test_http_calls'),'stop only logs out; no worker call');
 if(reason==='job_changed')ok(await scalar('select count(*)=1 from cron.job where jobid=99'),'do not cancel changed job');
}
await reset();await arm();const hash=await scalar("select encode(scope_hash,'hex') from e2_cleanup_identity.recurrence");
await db.exec("update public.intake_submissions set status='Submitted'");await tick();
ok(await scalar("select encode(e2_cleanup_identity.recurring_scope_hash(),'hex')")===hash,'normal case state change does not change allowed IDs');
ok(await scalar("select last_result='prepared' from e2_cleanup_identity.recurrence"),'eligibility remains worker responsibility');
await reset();await arm();await tick();await db.exec("set test.error='partial'");await tick();
ok(await scalar("select phase='remaining' from e2_cleanup_identity.recurring_cycles"),'partial never complete');
ok(await scalar('select enabled and active_cycle is null from e2_cleanup_identity.recurrence'),'partial permitted next interval');
await db.exec("update e2_cleanup_identity.recurrence set next_due=now()-interval '1 second';set test.error='';");await tick();await tick();
ok(await scalar("select count(*)=1 from e2_cleanup_identity.recurring_cycles where phase='complete'"),'next cycle retries after interval');
for(const mode of ['worker','malformed','over-limit','logout','network']){
 await reset();await arm();await tick();await db.exec("set test.error='"+mode+"'");await tick();await gatesOff();
 ok(await scalar("select last_result='worker_failed' from e2_cleanup_identity.recurrence"),'failure latches off '+mode);
 ok(await scalar("select phase='failed' from e2_cleanup_identity.recurring_cycles"),'failed cycle preserved '+mode);
 const calls=await scalar('select count(*) from test_http_calls');await tick();ok(await scalar('select count(*) from test_http_calls')===calls,'no automatic restart '+mode);
}
await reset();await arm();await tick();await db.exec("set test.error='logout'");
const stopped=await scalar('select e2_cleanup_identity.stop_recurring()');
ok(stopped.enabled===false&&stopped.logoutConfirmed===false&&stopped.tokenRetired===true,'stop reports uncertain logout honestly');
ok(await scalar('select count(*)=1 from auth.sessions'),'uncertain session not falsely deleted');
ok(await scalar('select allowed_session is null and enabled_until is null from e2_cleanup_identity.state'),'uncertain token loses live permission');await gatesOff();
await reset();await arm();await tick();await db.exec("update e2_cleanup_identity.recurring_cycles set deadline=now()-interval '1 second'");await tick();
ok(await scalar("select last_result='cycle_deadline' from e2_cleanup_identity.recurrence"),'per cycle deadline');await gatesOff();
await reset();await arm();await tick();await db.exec('update e2_cleanup_identity.cleanup_scheduler set enabled=false');await tick();
ok(await scalar("select last_result='operation_conflict' from e2_cleanup_identity.recurrence"),'manual lower-layer stop cannot auto-rearm active cycle');await gatesOff();
// A scope/identity change after prepare is denied even before another tick.
await reset();await arm();await tick();
ok(await scalar("select public.e2_test_cleanup_allowed('22222222-2222-4222-8222-222222222222')"),'prepared authorized source positive');
ok(await scalar("select (public.e2_test_cleanup_context()->>'enabled')::boolean"),'context positive');
await db.exec("insert into e2_cleanup_identity.cleanup_scope values('33333333-3333-4333-8333-333333333333')");
ok(!(await scalar("select public.e2_test_cleanup_allowed('33333333-3333-4333-8333-333333333333')")),'newly added ID cannot enter active cycle');
ok(!(await scalar("select public.e2_test_cleanup_allowed('22222222-2222-4222-8222-222222222222')")),'scope drift blocks pre-delete check');
ok(!(await scalar("select (public.e2_test_cleanup_context()->>'enabled')::boolean")),'scope drift blocks context');
await reset();await arm();await tick();await db.exec('update e2_cleanup_identity.state set revision=2');
ok(!(await scalar("select public.e2_test_cleanup_allowed('22222222-2222-4222-8222-222222222222')")),'credential revision changed between worker checks');
await reset();await arm();await tick();await db.exec("update public.intake_submissions set status='Submitted'");
ok(await scalar('select e2_cleanup_identity.recurring_authorization_valid()'),'business status does not alter authorized ID set');
ok(!(await scalar("select public.e2_test_cleanup_allowed('22222222-2222-4222-8222-222222222222')")),'original eligibility predicate still excludes submitted');
// Actual candidate eligibility and claim SQL under the recurring guard.
await reset();
const controls=Array.from({length:7},()=>crypto.randomUUID());
for(const id of controls){await db.query('insert into intake_submissions(id)values($1)',[id]);await db.query('insert into e2_cleanup_identity.cleanup_scope values($1)',[id]);}
for(const [i,change] of [
 [0,"source='aira'"],[1,"source='ordinary'"],[2,'submitted_at=now()'],[3,'handed_at=now()'],[4,'office_admin=gen_random_uuid()'],[5,"expires_at=now()-interval '1 hour'"]
])await db.query('update intake_submissions set '+change+' where id=$1',[controls[i]]);
await db.query('insert into finance_cases values($1)',[controls[6]]);
await arm();await tick();
const claim=await scalar('select public.e2_claim_assisted_cleanup()');
ok(claim.id==='22222222-2222-4222-8222-222222222222','real claim selects only eligible authorized assisted draft');
ok(await scalar('select public.e2_claim_assisted_cleanup()')===null,'real claim excludes protected control cases and active lease');
ok(await scalar('select count(*)=1 from intake_submissions where assisted_cleanup_started_at is not null'),'exactly one cleanup fence');
for(const id of controls)ok(!(await db.query('select public.e2_test_cleanup_allowed($1) allowed',[id])).rows[0].allowed,'real retention/source/state control excluded');
await db.exec("insert into e2_cleanup_identity.cleanup_scope values('33333333-3333-4333-8333-333333333333')");
ok(await scalar('select public.e2_claim_assisted_cleanup()')===null,'scope mutation cannot fence newly added candidate');
ok(await scalar('select count(*)=1 from intake_submissions where assisted_cleanup_started_at is not null'),'scope drift does not add a fence');
// Cancellation is ancillary: catalog failure cannot undo the stop transaction.
await reset();await arm();await tick();
await db.exec(`create or replace function cron.unschedule(bigint) returns boolean language plpgsql as $$begin raise exception 'Synthetic catalog unavailable';end$$;`);
const failedCancel=await scalar('select e2_cleanup_identity.stop_recurring()');
ok(failedCancel.jobCancelled===false&&failedCancel.logoutConfirmed===true&&failedCancel.tokenRetired===true,'catalog failure independently observed');
await gatesOff();ok(await scalar('select count(*)=1 from cron.job where jobid=99'),'failed unschedule keeps job for reconciliation');
ok(await scalar('select allowed_session is null and enabled_until is null from e2_cleanup_identity.state'),'catalog failure cannot retain authorization');
const stoppedCalls=await scalar('select count(*) from test_http_calls');await tick();ok(await scalar('select count(*) from test_http_calls')===stoppedCalls,'leftover job is inert');
await db.exec(`create or replace function cron.unschedule(bigint) returns boolean language plpgsql as $$begin delete from cron.job where jobid=$1;return true;end$$;`);
// Missing and duplicate receipts cannot retain the current one-use credential.
for(const fault of ['duplicate','missing','phase-changed']){
 await reset();await arm();
 await db.exec(`create function public.test_receipt_fault() returns trigger language plpgsql as $$begin
  if new.phase='prepared' then
   ${fault==='duplicate'?"insert into e2_cleanup_identity.cleanup_runs(id,phase)values(gen_random_uuid(),'failed');":fault==='missing'?"delete from e2_cleanup_identity.cleanup_runs where id=new.id;":"update e2_cleanup_identity.cleanup_runs set phase='failed' where id=new.id;"}
  end if;return new;end$$;
  create trigger test_receipt_fault after insert on e2_cleanup_identity.cleanup_runs for each row execute function public.test_receipt_fault();`);
 await tick();await gatesOff();
 ok(await scalar("select last_result in ('receipt_missing','worker_failed') and reconciliation_required from e2_cleanup_identity.recurrence"),'uncertain receipt requires reconciliation '+fault);
 ok(await scalar('select allowed_session is null from e2_cleanup_identity.state'),'missing association clears authorization '+fault);
 ok(await scalar('select token is null from e2_cleanup_identity.operation_lease'),'missing association releases own lease '+fault);
 ok(await scalar("select v.decrypted_secret='retired' from vault.decrypted_secrets v join e2_cleanup_identity.recurring_cycles c on c.jwt_secret_id=v.id"),'missing association retires own token '+fault);
 ok(await scalar('select count(*)=0 from auth.sessions'),'mock logout confirmed '+fault);
 await deny(arm,'uncertain receipt blocks rearm '+fault);
 await db.exec('drop trigger test_receipt_fault on e2_cleanup_identity.cleanup_runs;drop function public.test_receipt_fault();');
}
// SQL rollback cannot prove that external GoTrue sessions disappeared. Persist
// an explicit reconciliation gate instead of declaring zero external sessions.
await reset();await arm();
await db.exec(`create function public.test_controller_fault() returns trigger language plpgsql as $$begin
 if new.lease_id is not null then raise exception 'Synthetic post-Auth persistence failure';end if;return new;end$$;
 create trigger test_controller_fault before update on e2_cleanup_identity.recurring_cycles for each row execute function public.test_controller_fault();`);
await tick();await gatesOff();
ok(await scalar("select last_result='controller_failed' and reconciliation_required from e2_cleanup_identity.recurrence"),'post-Auth rollback remains explicitly uncertain');
await deny(arm,'post-Auth rollback cannot automatically restart');
await db.exec('drop trigger test_controller_fault on e2_cleanup_identity.recurring_cycles;drop function public.test_controller_fault();');
// A DB failure after external worker execution must never manufacture success.
await reset();await arm();await tick();
await db.exec(`create function public.test_controller_fault() returns trigger language plpgsql as $$begin
 if new.phase='complete' then raise exception 'Synthetic post-worker persistence failure';end if;return new;end$$;
 create trigger test_controller_fault before update on e2_cleanup_identity.recurring_cycles for each row execute function public.test_controller_fault();`);
await tick();await gatesOff();
ok(await scalar("select last_result='controller_failed' and reconciliation_required from e2_cleanup_identity.recurrence"),'post-worker persistence failure remains uncertain');
ok(await scalar("select count(*)=0 from e2_cleanup_identity.recurring_cycles where phase='complete'"),'no successful cycle fabricated');
ok(await scalar('select allowed_session is null from e2_cleanup_identity.state'),'post-worker rollback closes live authorization');
await deny(arm,'post-worker rollback requires explicit reconciliation');
await db.exec('drop trigger test_controller_fault on e2_cleanup_identity.recurring_cycles;drop function public.test_controller_fault();');
const health=await scalar('select e2_cleanup_identity.recurring_status()');
ok(health.attentionRequired&&health.reconciliationRequired&&!health.enabled,'private health exposes unresolved error');
ok(!/password|jwt|secret|session_id|path|user_id/.test(JSON.stringify(health)),'private health omits credentials and file identity');
await reset();await arm();await db.exec("update e2_cleanup_identity.recurrence set next_due=now()-interval '2 hours'");
ok((await scalar('select e2_cleanup_identity.recurring_status()')).overdue,'stalled schedule observable without external notification');
for(const role of ['anon','authenticated','service_role','supabase_auth_admin']){
 await db.exec('set role '+role);await deny(()=>db.query('select e2_cleanup_identity.recurring_status()'),'private monitoring denied '+role);await deny(tick,'private tick denied '+role);await deny(arm,'private arm denied '+role);
 await deny(()=>db.query('select e2_cleanup_identity.stop_recurring()'),'private stop denied '+role);
 await deny(()=>db.query('select * from e2_cleanup_identity.recurrence'),'private status denied '+role);await db.exec('reset role');
}
console.log(JSON.stringify({passed:checks,local:true,inMemoryPostgres:true,mockedHttpAuthVault:true,hosted:false,automaticActivation:false}));
}finally{await db.close()}
