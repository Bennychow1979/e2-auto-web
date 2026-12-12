import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createOverviewApi} from '../financing-overview-data.mjs';
function fixture(results={}){
 const calls=[];const db={auth:{getUser:async()=>({data:{user:{id:'staff'}}}),signOut:async()=>({})},rpc:async name=>{calls.push(['rpc',name]);return {data:false}},from(table){const ops=[];calls.push([table,ops]);const q={then(resolve,reject){const result=results[table];return Promise.resolve(typeof result==='function'?result(ops):result??{data:[],count:0}).then(resolve,reject)}};for(const op of ['select','eq','single','not','is','ilike','order','range','in','limit','or'])q[op]=(...args)=>{ops.push([op,...args]);return q};return q}};return {db,calls,api:createOverviewApi(db)};
}
test('inactive, non-staff and missing membership are rejected before overview access',async()=>{
 for(const member of [null,{active:false,role:'super_admin'},{active:true,role:'customer'}]){
  const {api,calls}=fixture({staff_memberships:{data:member}});await assert.rejects(api.who(),/Active staff/);assert(!calls.some(c=>c[0]==='rpc'));
 }
});
test('paged search excludes pre-handover records and treats wildcard input literally',async()=>{
 const {api,calls}=fixture();await api.list({filter:'unassigned',search:' A_%\\ ',page:2});
 const ops=calls[0][1];assert(ops.some(x=>JSON.stringify(x)===JSON.stringify(['not','handed_at','is',null])));assert(ops.some(x=>JSON.stringify(x)===JSON.stringify(['is','office_admin',null])));
 assert.deepEqual(ops.find(x=>x[0]==='ilike'),['ilike','case_name','%A\\_\\%\\\\%']);assert.deepEqual(ops.at(-1),['range',40,59]);assert.equal(calls.length,1);
});
test('lender/profiles are restricted to returned cases and capped without hiding truncation',async()=>{
 const {api,calls}=fixture({finance_cases:{data:[{id:'case1',office_admin:'admin1',salesperson:'sales1'}],count:51},finance_applications:{data:[{case_id:'case1'}],count:1001},staff_profiles:{data:[]}});
 const out=await api.list({filter:'assigned'});assert.equal(out.count,51);assert.equal(out.partial,true);
 assert.deepEqual(calls.find(c=>c[0]==='finance_applications')[1].find(x=>x[0]==='in'),['in','case_id',['case1']]);
 assert.deepEqual(calls.find(c=>c[0]==='finance_applications')[1].at(-1),['limit',1000]);
 assert.deepEqual(calls.find(c=>c[0]==='staff_profiles')[1].find(x=>x[0]==='in'),['in','user_id',['sales1','admin1']]);
});
test('errors fail closed instead of returning an empty successful dashboard',async()=>{
 const {api}=fixture({finance_cases:{error:Error('permission denied')}});await assert.rejects(api.list(),/permission denied/);
 const f=fixture({finance_cases:{data:[{id:'case1'}],count:1},finance_applications:{error:Error('revoked')}});await assert.rejects(f.api.list(),/revoked/);
});
test('invalid filters and page offsets never issue queries',async()=>{
 const {api,calls}=fixture();for(const options of [{task:'guessed'},{task:'unassigned,all'},{filter:'guessed'},{progress:'guessed'},{progress:'approved,withdrawn'},{page:-1},{page:1.5}])await assert.rejects(api.list(options));assert.equal(calls.length,0);
});

test('missing-document queue includes Salesman OR bank requests before pagination, preserving bankless cases',async()=>{
 const {api,calls}=fixture();await api.list({task:'needs_information',page:2});
 const ops=calls[0][1];
 assert(ops[0][1].includes('missing_items'));
 assert(ops[0][1].includes('task_applications:finance_applications!finance_applications_case_id_fkey()'));
 assert(!ops[0][1].includes('!inner'));
 assert.deepEqual(ops.find(x=>x[0]==='eq'),['eq','task_applications.status','needs_information']);
 assert.deepEqual(ops.find(x=>x[0]==='or'),['or','review_state.eq.needs_information,task_applications.not.is.null']);
 assert.deepEqual(ops.at(-1),['range',40,59]);
});

test('awaiting reply uses only submitted or under-review banks and combines safely with existing filters',async()=>{
 const {api,calls}=fixture();await api.list({task:'awaiting_lender',progress:'needs_information',filter:'assigned',search:'A_%',page:1});
 const ops=calls[0][1];
 assert(ops[0][1].includes('matching_applications:finance_applications!finance_applications_case_id_fkey!inner(id)'));
 assert(ops[0][1].includes('task_applications:finance_applications!finance_applications_case_id_fkey()'));
 assert.deepEqual(ops.find(x=>x[0]==='in'),['in','task_applications.status',['submitted','under_review']]);
 assert(ops.some(x=>JSON.stringify(x)===JSON.stringify(['not','task_applications','is',null])));
 assert(ops.some(x=>JSON.stringify(x)===JSON.stringify(['not','office_admin','is',null])));
 assert.deepEqual(ops.find(x=>x[0]==='ilike'),['ilike','case_name','%A\\_\\%%']);
 assert.deepEqual(ops.at(-1),['range',20,39]);
});

test('queue totals use exact parent counts, not visible-page length or bank-row totals',async()=>{
 const {api,calls}=fixture({finance_cases:ops=>({data:null,count:ops.some(x=>x[0]==='or')?8:ops.some(x=>x[0]==='in')?31:ops.some(x=>x[0]==='is')?26:65})});
 assert.deepEqual(await api.totals(),{all:65,unassigned:26,new:26,supplement:65,needs_information:8,awaiting_lender:31,today:65,overdue:65});
 assert.equal(calls.length,8);
 for(const [table,ops] of calls){
  assert.equal(table,'finance_cases');assert.deepEqual(ops[0][2],{head:true,count:'exact'});
  assert(ops.some(x=>JSON.stringify(x)===JSON.stringify(['not','handed_at','is',null])));
  assert(!ops.some(x=>['range','limit','ilike'].includes(x[0])));
 }
});

test('queue count failure or unknown count is not disguised as zero',async()=>{
 for(const result of [{error:Error('revoked')},{data:null,count:null},{data:null,count:-1}]){
  const {api}=fixture({finance_cases:result});await assert.rejects(api.totals());
 }
});

test('every supported lender state filters parent cases before exact counting and pagination using the case FK',async()=>{
 for(const progress of ['draft','ready','submitted','under_review','needs_information','approved','rejected','withdrawn']){
  const {api,calls}=fixture();await api.list({progress,filter:'assigned',search:'Customer',page:1});
  const ops=calls[0][1];
  assert(ops[0][1].includes('matching_applications:finance_applications!finance_applications_case_id_fkey!inner(id)'));
  assert.deepEqual(ops[0][2],{count:'exact'});
  assert.deepEqual(ops.find(x=>x[0]==='eq'),['eq','matching_applications.status',progress]);
  assert.deepEqual(ops.at(-1),['range',20,39]);
  assert(ops.some(x=>x[0]==='not'&&x[1]==='office_admin'));
  assert(ops.some(x=>x[0]==='ilike'&&x[1]==='case_name'));
 }
});

test('all states keeps cases without bank applications and has no inner relation requirement',async()=>{
 const {api,calls}=fixture({finance_cases:{data:[{id:'no-bank'}],count:1}});
 const out=await api.list();assert.equal(out.cases.length,1);
 assert(!calls[0][1][0][1].includes('!inner'));assert(!calls[0][1].some(x=>x[0]==='eq'));
});

test('matching bank IDs are not used to hide other banks or inflate parent count',async()=>{
 const {api,calls}=fixture({finance_cases:{data:[{id:'case1',matching_applications:[{id:'bank-a'},{id:'bank-b'}]}],count:1},finance_applications:{data:[{id:'bank-a',case_id:'case1',status:'approved'},{id:'bank-b',case_id:'case1',status:'approved'},{id:'bank-c',case_id:'case1',status:'needs_information'}],count:3}});
 const out=await api.list({progress:'approved'});
 assert.equal(out.count,1);assert.deepEqual(out.cases,[{id:'case1'}]);assert.equal(out.applications.length,3);
 const ops=calls.find(c=>c[0]==='finance_applications')[1];assert(!ops.some(x=>x[0]==='eq'));assert.deepEqual(ops.find(x=>x[0]==='in'),['in','case_id',['case1']]);
});


test('dated tasks use server state and sort before pagination, independent of device clock',async()=>{
 for(const task of ['today','overdue']){
  const {api,calls}=fixture();await api.list({task,page:1,progress:'needs_information'});const ops=calls[0][1];assert(ops.some(x=>JSON.stringify(x)===JSON.stringify(['eq','task_applications.e2_finance_followup_state',task])));
  assert(ops.some(x=>JSON.stringify(x)===JSON.stringify(['not','task_applications','is',null])));assert.deepEqual(ops.filter(x=>x[0]==='order')[0],['order','e2_finance_followup_next',{ascending:true,nullsFirst:false}]);assert.deepEqual(ops.at(-1),['range',20,39]);
 }
});

test('new queue: assigned to an Admin and no bank application yet',async()=>{
 const {api,calls}=fixture({finance_cases:()=>({data:[],count:0})});
 await api.list({task:'new'});
 const [,ops]=calls[0];
 assert.match(JSON.stringify(ops[0]),/new_applications:finance_applications!finance_applications_case_id_fkey\(\)/);
 assert(ops.some(x=>JSON.stringify(x)===JSON.stringify(['not','office_admin','is',null])));
 assert(ops.some(x=>JSON.stringify(x)===JSON.stringify(['is','new_applications',null])));
 assert(ops.some(x=>JSON.stringify(x)===JSON.stringify(['not','handed_at','is',null])));
});

test('supplement queue: Salesman asked to add documents',async()=>{
 const {api,calls}=fixture({finance_cases:()=>({data:[],count:0})});
 await api.list({task:'supplement'});
 const [,ops]=calls[0];
 assert(ops.some(x=>JSON.stringify(x)===JSON.stringify(['not','supplement_requested_at','is',null])));
});
