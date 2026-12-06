// Offline acceptance only. No network, credentials, mutations or activation.
import fs from 'node:fs';
import {pathToFileURL} from 'node:url';
const project='ewtcepvcnmiyzzunaaxv';
const firstId='eb545a86-c4bb-4355-9589-a9bdb7464a2c';
const firstRun='77b46ae3-78cb-468c-9b40-8462b2c5be2f';
const firstFinished='2026-12-05T19:09:06.407639Z';
const nextDue='2026-12-05T20:09:06.407869Z';
const until='2026-12-05T20:37:19.959844Z';
const targets={expired:'b96bb336-41ac-4093-9319-c9f7592df2fb',grace:'67e8d9e9-77d6-4167-be9a-9d351eb61c32',submitted:'771880ba-4d35-46d4-90cf-45dfd3257514'};
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
// Preserve microseconds; rounding to JS milliseconds can turn 3599.999999s into 3600s.
export function utcMicros(value){
 if(typeof value!=='string')throw Error('invalid_timestamp');
 const m=/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?(?:Z|\+00:00)$/.exec(value);
 if(!m)throw Error('invalid_timestamp');
 const [year,month,day,hour,minute,second]=m.slice(1,7).map(Number);
 if(year<2000||month<1||month>12||day<1||day>new Date(Date.UTC(year,month,0)).getUTCDate()||hour>23||minute>59||second>59)throw Error('invalid_timestamp');
 return BigInt(Date.UTC(year,month-1,day,hour,minute,second))*1000n+BigInt((m[7]||'').padEnd(6,'0'));
}
export function normalizeReceipt(input,depth=0){
 if(depth>8)throw Error('unsupported_receipt');
 if(typeof input==='string'){
  if(input.length>2000000)throw Error('oversize_receipt');
  const s=input.trim();
  if(s.startsWith('{')||s.startsWith('['))return normalizeReceipt(JSON.parse(s),depth+1);
  // Supabase also mentions the opening marker inline in its warning. Only
  // unique, complete marker lines delimit data; explanatory prose is ignored.
  const lines=s.split(/\r?\n/),opens=[],closes=[];
  for(let i=0;i<lines.length;i++){
   const open=/^[ \t]*<untrusted-data-([A-Za-z0-9-]+)>[ \t]*$/.exec(lines[i]);
   const close=/^[ \t]*<\/untrusted-data-([A-Za-z0-9-]+)>[ \t]*$/.exec(lines[i]);
   if(open)opens.push({index:i,id:open[1]});if(close)closes.push({index:i,id:close[1]});
  }
  if(opens.length!==1||closes.length!==1||opens[0].id!==closes[0].id||opens[0].index>=closes[0].index)throw Error('unsupported_receipt');
  return normalizeReceipt(JSON.parse(lines.slice(opens[0].index+1,closes[0].index).join('\n')),depth+1);
 }
 if(!input||typeof input!=='object')throw Error('unsupported_receipt');
 if(Array.isArray(input)){if(input.length!==1)throw Error('ambiguous_receipt');return normalizeReceipt(input[0],depth+1)}
 if(input.version===1)return input;
 if(Object.hasOwn(input,'receipt'))return normalizeReceipt(input.receipt,depth+1);
 if(Object.hasOwn(input,'result'))return normalizeReceipt(input.result,depth+1);
 if(Array.isArray(input.content)){
  const blocks=input.content.filter(x=>x?.type==='text'&&typeof x.text==='string');
  if(input.isError===true||blocks.length!==1)throw Error('unsupported_receipt');
  return normalizeReceipt(blocks[0].text,depth+1);
 }
 throw Error('unsupported_receipt');
}
export function verifyReceipt(input){
 const errors=[];let checks=0;
 const check=(value,code)=>{checks++;if(value!==true)errors.push(code)};
 let r;try{r=normalizeReceipt(input)}catch{return{pass:false,checks:0,errors:['receipt_parse_failed']}}
 const time=(value,code)=>{try{return utcMicros(value)}catch{check(false,code);return null}};
 const eqTime=(a,b)=>a!==null&&b!==null&&a===b;
 check(r.projectRef===project,'wrong_project');check(r.version===1,'wrong_version');
 const observed=time(r.observedAt,'observed_time_missing');
 check(r.totalCycles===2,'wrong_total_cycles');
 check(Array.isArray(r.cycles)&&r.cycles.length===2,'need_two_cycles');
 const cycles=Array.isArray(r.cycles)?r.cycles.slice(0,2):[];
 const allCron=[];const clocks=[];
 for(let i=0;i<cycles.length;i++){
  const c=cycles[i];if(!c||typeof c!=='object'){check(false,'cycle_shape');continue}
  for(const k of ['cycleId','runId','sessionId','dispatchId','secretId'])check(uuid.test(c[k]||''),`cycle_${i}_${k}`);
  const phase=i===0?'remaining':'complete';
  check(c.cyclePhase===phase&&c.runPhase===phase,`cycle_${i}_phase`);
  check(c.removed===(i===0?5:1)&&c.workerComplete===(i===1),`cycle_${i}_batch`);
  check(c.workerStatus===200&&c.workerAccepted===true&&c.workerProcessed===true,`cycle_${i}_worker`);
  check(c.logoutStatus===204&&c.logoutConfirmed===true&&c.tokenRetired===true,`cycle_${i}_receipt_cleanup`);
  check(c.actualTokenRetired===true&&c.actualSessionAbsent===true&&c.snapshotMatch===true,`cycle_${i}_independent_cleanup`);
  check(c.cycleError===null&&c.runError===null,`cycle_${i}_error`);
  const start=time(c.startedAt,`cycle_${i}_start`),runStart=time(c.runStartedAt,`cycle_${i}_run_start`),finish=time(c.finishedAt,`cycle_${i}_finish`),workerFinish=time(c.workerFinishedAt,`cycle_${i}_worker_finish`),deadline=time(c.deadline,`cycle_${i}_deadline`);
  check(eqTime(start,runStart),`cycle_${i}_start_match`);
  check(start!==null&&finish!==null&&workerFinish!==null&&deadline!==null&&start<=workerFinish&&workerFinish<=finish&&finish<=deadline&&deadline<=utcMicros(until),`cycle_${i}_chronology`);
  const pair=[];
  for(const k of ['prepareCron','executeCron']){
   check(Array.isArray(c[k])&&c[k].length===1,`cycle_${i}_${k}_unique`);
   const j=Array.isArray(c[k])?c[k][0]:null;
   if(!j){pair.push(null);continue}
   check(Number.isSafeInteger(j.id)&&j.id>0&&j.status==='succeeded'&&j.commandMatches===true,`cycle_${i}_${k}_receipt`);
   allCron.push(j.id);
   const js=time(j.start,`cycle_${i}_${k}_start`),je=time(j.end,`cycle_${i}_${k}_end`);
   check(js!==null&&je!==null&&je>=js,`cycle_${i}_${k}_chronology`);pair.push({start:js,end:je});
  }
  const [p,e]=pair;
  check(!!p&&!!e&&p.start!==null&&p.end!==null&&e.start!==null&&e.end!==null&&start!==null&&finish!==null&&workerFinish!==null&&p.start<=start&&start<=p.end&&p.end<e.start&&e.start<=workerFinish&&finish<=e.end,`cycle_${i}_cron_correlation`);
  clocks.push({start,finish,prepareStart:p?.start,executeEnd:e?.end});
 }
 for(const k of ['cycleId','runId','sessionId','dispatchId','secretId'])check(cycles.length===2&&new Set(cycles.map(c=>c?.[k])).size===2,`duplicate_${k}`);
 check(allCron.length===4&&new Set(allCron).size===4,'cron_runs_not_distinct');
 check(cycles[0]?.cycleId===firstId&&cycles[0]?.runId===firstRun,'first_anchor_mismatch');
 check(eqTime(clocks[0]?.finish??null,utcMicros(firstFinished)),'first_finished_anchor_mismatch');
 check(eqTime(time(r.savedFirstNextDue,'saved_due_missing'),utcMicros(nextDue)),'saved_due_mismatch');
 let idle=null;
 if(clocks.length===2&&clocks[0].finish!==null&&clocks[1].start!==null){idle=clocks[1].start-clocks[0].finish}
 check(idle!==null&&idle>=3600000000n,'real_hour_gap_missing');
 check(clocks[1]?.start!==null&&clocks[1]?.start!==undefined&&clocks[1].start>=utcMicros(nextDue)&&clocks[1].prepareStart!==null&&clocks[1].prepareStart!==undefined&&clocks[1].prepareStart>=utcMicros(nextDue),'second_prepare_before_saved_due');
 check(observed!==null&&clocks[1]?.executeEnd!==null&&clocks[1]?.executeEnd!==undefined&&observed>=clocks[1].executeEnd,'observation_before_completion');
 const c=r.controller||{};
 check(c.enabled===false&&c.pendingCycle===false&&c.lastResult==='cycle_limit'&&c.jobCancelled===true&&c.reconciliationRequired===false,'automatic_stop_not_proven');
 check(c.cyclesStarted===2&&c.cycleLimit===2&&c.intervalSeconds===3600,'controller_contract_changed');
 check(eqTime(time(c.authorizationUntil,'authorization_missing'),utcMicros(until)),'authorization_changed');
 check(c.exactBinding===true&&c.exactScope===true&&c.exactIdentity===true,'binding_or_scope_changed');
 const state=r.state||{};
 for(const k of ['dbOff','scopeOff','boundedOff','probeOff','noPreparedRuns','leaseReleased','livePermissionOff','jobAbsent','dedicatedAbsent'])check(state[k]===true,`state_${k}`);
 check(state.serviceSessions===0&&state.cronNotSucceeded===0,'sessions_or_cron_incomplete');
 check(Array.isArray(r.fixtures)&&r.fixtures.length===3,'need_three_fixtures');
 for(const [label,id] of Object.entries(targets)){
  const matches=Array.isArray(r.fixtures)?r.fixtures.filter(f=>f?.label===label):[];
  check(matches.length===1,`fixture_${label}_unique`);const f=matches[0]||{};const expected=label==='expired'?0:1;
  check(f.id===id&&f.source==='sales_assisted',`fixture_${label}_identity`);
  check(f.manifests===expected&&f.ready===expected&&f.objects===expected&&f.unbacked===0&&f.unmanifested===0,`fixture_${label}_counts`);
  check(f.fenced===(label==='expired')&&f.completed===(label==='expired')&&f.eligible===false,`fixture_${label}_protection`);
  check(f.status===(label==='submitted'?'Received by Salesman':'Preparing')&&f.submitted===(label==='submitted'),`fixture_${label}_workflow`);
  check(label==='expired'?f.cleanupJobs===1&&f.caseLeaseReleased===true&&f.cleanupResult==='complete':f.cleanupJobs===0&&f.caseLeaseReleased===null&&f.cleanupResult===null,`fixture_${label}_cleanup`);
 }
 return{pass:errors.length===0,checks,errors,idleMicroseconds:idle?.toString()??null,evidenceScope:'two synthetic hosted cycles and automatic stop only; no CDN, iPhone or final teardown claim'};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 let result;try{if(process.argv.length!==3)throw Error('usage');result=verifyReceipt(fs.readFileSync(process.argv[2],'utf8'))}catch{result={pass:false,checks:0,errors:['input_unavailable']}}
 console.log(JSON.stringify(result));process.exitCode=result.pass?0:1;
}
