import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHandler} from '../functions/e2-assisted-intake-cleanup/handler.mjs';
const id='11111111-1111-4111-8111-111111111111',lease='22222222-2222-4222-8222-222222222222',fid='33333333-3333-4333-8333-333333333333';
const row={id:fid,path:id+'/'+fid},job={id,lease},token='e2clean_'+'a'.repeat(64);
const request=(body={dispatch_id:id},headers={},method='POST')=>new Request('https://isolated.example.test/cleanup',{method,headers:{Authorization:'Bearer '+token,...headers},...(method==='POST'?{body:typeof body==='string'?body:JSON.stringify(body)}:{})});
function fixture(overrides={}){
 const calls=[];let objects=[row];
 const store={claimDispatch:async()=>{calls.push('dispatch');return true;},claim:async()=>{calls.push('claim');return job;},files:async()=>{calls.push('files');return objects;},finishFile:async()=>{calls.push('ack');objects=[];return true;},finish:async(j,outcome)=>{calls.push('finish:'+outcome);return {complete:outcome==='ok'&&!objects.length,outcome:outcome==='ok'&&!objects.length?'complete':outcome==='ok'?'remaining':outcome};},...overrides.store};
 const storage={remove:async path=>{calls.push('delete:'+path);},...overrides.storage};
 return {handler:createHandler({store,storage}),calls};
}
for(const [label,req,status] of [
 ['browser origin',()=>request(undefined,{Origin:'https://e2auto.my'}),403],
 ['empty origin header',()=>request(undefined,{Origin:''}),403],
 ['GET',()=>request(undefined,{},'GET'),405],
 ['missing bearer',()=>request(undefined,{Authorization:''}),401],
 ['client service-like credential',()=>request(undefined,{Authorization:'Bearer synthetic-service-key'}),401],
 ['oversize',()=>request('x'.repeat(257)),413],
 ['broken JSON',()=>request('{'),400],
 ['caller supplied path',()=>request({dispatch_id:id,path:row.path}),400],
 ['bad ticket',()=>request({dispatch_id:'not-a-uuid'}),400]
])test(label+' rejected before store access',async()=>{const f=fixture();assert.equal((await f.handler(req())).status,status);assert.deepEqual(f.calls,[]);});
test('invalid/expired/used dispatch performs no cleanup',async()=>{const f=fixture({store:{claimDispatch:async()=>false}});assert.equal((await f.handler(request())).status,403);assert.deepEqual(f.calls,[]);});
test('disabled/empty claim has no storage call',async()=>{const f=fixture({store:{claim:async()=>null}});assert.deepEqual(await (await f.handler(request())).json(),{processed:false});assert(!f.calls.some(x=>x.startsWith('delete:')));});
test('happy path rechecks and acknowledges before completion',async()=>{const f=fixture();assert.deepEqual(await (await f.handler(request())).json(),{processed:true,removed:1,complete:true,outcome:'complete'});assert.deepEqual(f.calls,['dispatch','claim','files','files','delete:'+row.path,'ack','finish:ok']);});
for(const [label,list] of [['cross-source path',[{...row,path:lease+'/'+fid}]],['duplicate IDs',[row,row]],['six-file batch',Array(6).fill(row)],['malformed ID',[{id:'bad',path:id+'/bad'}]]])test(label+' fails closed',async()=>{const f=fixture({store:{files:async()=>list}});assert.equal((await f.handler(request())).status,503);assert(!f.calls.some(x=>x.startsWith('delete:')));});
test('lease/config changed before delete stops without acknowledgement',async()=>{let n=0;const f=fixture({store:{files:async()=>{if(n++)throw Error('disabled');return [row];}}});assert.equal((await f.handler(request())).status,503);assert(!f.calls.includes('ack'));assert(!f.calls.some(x=>x.startsWith('delete:')));});
test('manifest identity changed before delete stops',async()=>{let n=0;const f=fixture({store:{files:async()=>n++?[]:[row]}});assert.equal((await f.handler(request())).status,503);assert(!f.calls.some(x=>x.startsWith('delete:')));});
test('Storage failure is retryable, no metadata acknowledgement',async()=>{const f=fixture({storage:{remove:async()=>{throw Error('PRIVATE PATH should not leak');}}});const r=await f.handler(request());assert.equal(r.status,503);const body=await r.json();assert.equal(body.complete,false);assert.equal(body.outcome,'storage_failed');assert(!JSON.stringify(body).includes('PRIVATE'));assert(!f.calls.includes('ack'));assert(f.calls.includes('finish:storage_failed'));});
test('Storage succeeded but object still visible is not success',async()=>{const f=fixture({store:{finishFile:async()=>false}});const r=await f.handler(request());assert.equal(r.status,503);assert.equal((await r.json()).outcome,'verification_failed');});
test('lost acknowledgement response retains recoverability, no success claim',async()=>{const f=fixture({store:{finishFile:async()=>{throw Error('lost');}}});const r=await f.handler(request());assert.equal(r.status,503);assert.equal((await r.json()).complete,false);assert(f.calls.includes('finish:verification_failed'));});
test('lost finish response never claims completion',async()=>{const f=fixture({store:{finish:async()=>{throw Error('lost');}}});const r=await f.handler(request());assert.equal(r.status,503);assert(!Object.hasOwn(await r.json(),'complete'));});
test('invalid receipt fails closed',async()=>{const f=fixture({store:{finish:async()=>({complete:true,outcome:'remaining'})}});assert.equal((await f.handler(request())).status,503);});
test('handler has no SQL storage metadata delete or general cleanup call',async()=>{const sql=await readFile(new URL('../migrations/202612040003_assisted_draft_cleanup.sql',import.meta.url),'utf8');const source=await readFile(new URL('../functions/e2-assisted-intake-cleanup/runtime.mjs',import.meta.url),'utf8');assert(!/delete\s+from\s+storage\.objects/i.test(sql.replace(/--[^\n]*/g,'')));assert(!/e2_intake_(expired_files|purge_expired)/.test(source));assert.match(source,/\.from\('intake-documents'\)\.remove\(\[path\]\)/);assert(!/cron\.schedule|create extension/i.test(sql));});

test('a failed delete cannot be relabeled complete by a bad receipt',async()=>{const f=fixture({storage:{remove:async()=>{throw Error('failed');}},store:{finish:async()=>({complete:true,outcome:'complete'})}});assert.equal((await f.handler(request())).status,503);});
