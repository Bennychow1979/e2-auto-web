import assert from 'node:assert/strict';import {createSchedulerFixture} from './fixture.mjs';
const db=await createSchedulerFixture();let checks=0;const ok=v=>{assert(v);checks++},deny=async f=>{await assert.rejects(f);checks++};
const uid=crypto.randomUUID();await db.query('insert into auth.users values($1,$2,$3,now(),null)',[uid,'e2-cleanup-service@example.test','e2_cleanup_worker_test']);
await db.query("insert into e2_cleanup_identity.state(user_id,secret_id,phase) values($1,vault.create_secret('synthetic-credential','service-pw','test'),'ready')",[uid]);
const row=async sql=>(await db.query(sql)).rows[0];const tick=()=>db.query('select e2_cleanup_identity.cleanup_tick()');
const reset=async()=>db.exec(`delete from e2_cleanup_identity.cleanup_runs;delete from test_http_calls;delete from auth.sessions;delete from cron.job;insert into cron.job values(1,'e2-test-cleanup-bounded');update e2_cleanup_identity.cleanup_scheduler set enabled=true,expires_at=now()+interval '5 minutes',ticks=0,job_id=1;update e2_cleanup_identity.state set phase='ready',allowed_session=null,enabled_until=null;update e2_cleanup_identity.operation_lease set token=null,expires_at=null;update e2_cleanup_identity.cleanup_control set enabled=true,expires_at=now()+interval '10 minutes';update public.assisted_cleanup_config set enabled=true;set test.error='';`);
await tick();ok((await row('select count(*) n from test_http_calls')).n===0);await deny(()=>db.query("select e2_cleanup_identity.test_http('/not-allowed','{}')"));
await reset();await tick();ok((await row('select phase from e2_cleanup_identity.cleanup_runs')).phase==='prepared');ok((await row('select count(*) n from test_http_calls')).n===1);
await tick();let r=await row('select * from e2_cleanup_identity.cleanup_runs');ok(r.phase==='complete'&&r.worker_status===200&&r.logout_status===204);ok((await row('select count(*) n from auth.sessions')).n===0);ok(!(await row('select enabled from e2_cleanup_identity.cleanup_scheduler')).enabled);ok((await row('select count(*) n from cron.job')).n===0);ok((await row("select decrypted_secret='retired' retired from vault.decrypted_secrets where id=(select jwt_secret_id from e2_cleanup_identity.cleanup_runs)")).retired);
await tick();ok((await row('select count(*) n from test_http_calls')).n===3);
await reset();await db.exec("update e2_cleanup_identity.operation_lease set token=gen_random_uuid(),expires_at=now()+interval '1 minute'");await tick();ok((await row('select count(*) n from test_http_calls')).n===0);
await reset();await db.exec("set test.error='network'");await tick();ok((await row('select phase from e2_cleanup_identity.cleanup_runs')).phase==='failed');ok(!(await row('select enabled from e2_cleanup_identity.cleanup_scheduler')).enabled);
await reset();await tick();await db.exec("set test.error='worker'");await tick();r=await row('select * from e2_cleanup_identity.cleanup_runs');ok(r.phase==='failed'&&r.worker_status===403&&r.logout_status===204);
await reset();await tick();await db.exec("update e2_cleanup_identity.cleanup_scheduler set expires_at=now()-interval '1 second'");await tick();ok((await row('select error_code from e2_cleanup_identity.cleanup_runs')).error_code==='deadline');ok((await row('select allowed_session is null v from e2_cleanup_identity.state')).v);
await reset();await tick();await db.exec("set test.error='empty'");await tick();r=await row('select * from e2_cleanup_identity.cleanup_runs');ok(r.phase==='skipped'&&r.worker_processed===false&&r.removed===null);
for(const [mode,expected] of [['partial','remaining'],['malformed','failed'],['over-limit','failed'],['logout','failed'],['network','failed']]){
 await reset();await tick();await db.exec("set test.error='"+mode+"'");await tick();
 r=await row('select * from e2_cleanup_identity.cleanup_runs');ok(r.phase===expected);
 ok(!(await row('select enabled from e2_cleanup_identity.cleanup_scheduler')).enabled);
 ok((await row('select count(*) n from cron.job')).n===0);
 ok((await row('select allowed_session is null and enabled_until is null disabled from e2_cleanup_identity.state')).disabled);
 ok((await row("select decrypted_secret='retired' retired from vault.decrypted_secrets where id=(select jwt_secret_id from e2_cleanup_identity.cleanup_runs)")).retired);
 if(mode==='logout'||mode==='network')ok((await row('select count(*) n from auth.sessions')).n===1); // Logout uncertainty is retained, not claimed gone.
 if(mode==='partial')ok(r.removed===1&&r.worker_complete===false);
 if(mode==='logout')ok(r.logout_status===503);
}
for(const role of ['anon','authenticated','service_role']){await db.exec('set role '+role);await deny(tick);await deny(()=>db.query('select * from e2_cleanup_identity.cleanup_runs'));await db.exec('reset role')}
console.log(JSON.stringify({passed:checks,local:true,mockedHttp:true}));await db.close();
