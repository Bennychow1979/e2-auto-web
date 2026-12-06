import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createOverviewApi} from '../financing-overview-data.mjs';
function fixture(results={}){
 const calls=[];const db={auth:{getUser:async()=>({data:{user:{id:'staff'}}}),signOut:async()=>({})},rpc:async name=>{calls.push(['rpc',name]);return {data:false}},from(table){const ops=[];calls.push([table,ops]);const q={then(resolve,reject){return Promise.resolve(results[table]??{data:[],count:0}).then(resolve,reject)}};for(const op of ['select','eq','single','not','is','ilike','order','range','in','limit'])q[op]=(...args)=>{ops.push([op,...args]);return q};return q}};return {db,calls,api:createOverviewApi(db)};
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
 const {api,calls}=fixture();for(const options of [{filter:'guessed'},{page:-1},{page:1.5}])await assert.rejects(api.list(options));assert.equal(calls.length,0);
});
