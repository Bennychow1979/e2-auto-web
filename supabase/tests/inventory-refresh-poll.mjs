import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {publicationPlan} from '../../scripts/inventory-refresh-poll.mjs';
import {createHandler} from '../functions/e2-inventory-refresh/handler.mjs';
const id='aaaaaaaa-1111-4111-8111-111111111111';
const job={pending:true,dispatch:id,revision:'349',started_at:new Date().toISOString()};
const req=()=>new Request('https://worker.test/?pending=1');
const json=data=>new Response(JSON.stringify(data));
test('pending endpoint exposes only the non-secret publication receipt and never claims or finishes work',async()=>{
 const handler=createHandler({polling:true,store:{pending:async()=>({...job,lease:'private',token_hash:'private',actor_id:'private'}),claim:()=>assert.fail(),finish:()=>assert.fail()}});
 const response=await handler(req());assert.equal(response.status,200);assert.deepEqual(await response.json(),job);
 assert.equal(response.headers.get('Access-Control-Allow-Origin'),null);
 const browser=req();browser.headers.set('Origin','https://e2auto.my');assert.equal((await handler(browser)).status,403);
 assert.equal((await handler(new Request('https://worker.test/?pending=1&extra=1'))).status,405);
 assert.equal((await handler(new Request('https://worker.test/',{method:'POST',body:'{}'}))).status,401);
});
test('unavailable and malformed pending states fail closed without private diagnostic data',async()=>{
 for(const pending of [async()=>{throw Error('private')},async()=>({...job,dispatch:'bad'}),async()=>({...job,revision:'1\nbuild=true'}),async()=>null]){
  const handler=createHandler({polling:true,store:{pending}}),r=await handler(req());assert.equal(r.status,503);assert(!(await r.text()).includes('private'));
 }
 const handler=createHandler({polling:true,store:{pending:async()=>({pending:false,token:'private'})}});assert.deepEqual(await (await handler(req())).json(),{pending:false});
});
test('polling dispatch needs no GitHub credential or outbound GitHub request',async()=>{
 let outcome;
 const handler=createHandler({polling:true,githubToken:'expired-unused',fetchImpl:()=>assert.fail('No GitHub call'),store:{claimDispatch:async()=>true,claim:async()=>({...job,action:'dispatch',lease:id}),finish:async(_job,value)=>{outcome=value;return true;}}});
 const r=await handler(new Request('https://worker.test/',{method:'POST',headers:{Authorization:'Bearer e2refresh_'+'a'.repeat(64)},body:JSON.stringify({dispatch_id:id})}));
 assert.equal(r.status,200);assert.equal(outcome,'waiting');
});
test('unchanged scheduled tick reads one tiny queue response and skips the full build',async()=>{
 let reads=0;const request=async()=>{reads++;return json({pending:false});};
 assert.deepEqual(await publicationPlan({event:'schedule',request}),{build:false,revision:'',dispatch:''});assert.equal(reads,1);
 assert.equal((await publicationPlan({event:'push',request})).build,true);
 assert.equal((await publicationPlan({event:'workflow_dispatch',request})).build,true);
});
test('pending changes build with validated opaque inputs; invalid or stale queues cannot supply workflow outputs',async()=>{
 const request=async url=>url.includes('?pending=1')?json(job):new Response('old');
 assert.deepEqual(await publicationPlan({event:'schedule',request}),{build:true,revision:job.revision,dispatch:id});
 for(const bad of [{...job,revision:'1\nbuild=true'},{...job,dispatch:'$(echo unsafe)'},{...job,started_at:'2020-01-01'},{pending:'true'},null])await assert.rejects(publicationPlan({event:'schedule',request:async()=>json(bad)}));
 await assert.rejects(publicationPlan({event:'pull_request',request}));
 await assert.rejects(publicationPlan({event:'workflow_dispatch',revision:'12',dispatch:'',request}));
});
test('queue outage does not block an explicit code release, but cannot make scheduled work publish blindly',async()=>{
 const request=async()=>new Response(null,{status:503});
 await assert.rejects(publicationPlan({event:'schedule',request}));
 assert.deepEqual(await publicationPlan({event:'push',request}),{build:true,revision:'',dispatch:''});
 assert.deepEqual(await publicationPlan({event:'workflow_dispatch',restore:true,request:()=>assert.fail()}),{build:true,revision:'',dispatch:''});
});
test('already-live exact publication skips duplicate build while database acknowledgement catches up',async()=>{
 const manifest={inventoryRefresh:{revision:job.revision,dispatch:id},releaseArtifact:true,fetchedAt:job.started_at,builtAt:job.started_at,files:[]};
 const stock=[{format:'e2-stock-v1',complete:true,snapshot_at:job.started_at,built_at:job.started_at,vehicles:0},{end:'e2-stock-v1',vehicles:0}].map(JSON.stringify).join('\n'),sitemap='<urlset/>';
 manifest.publicationHashes=Object.fromEntries(Object.entries({stock,sitemap}).map(([k,v])=>[k,createHash('sha256').update(v).digest('hex')]));
 const request=async url=>url.includes('?pending=1')?json(job):url.includes('manifest')?json(manifest):new Response(url.includes('sitemap')?sitemap:stock);
 assert.equal((await publicationPlan({event:'schedule',request})).build,false);
 manifest.publicationHashes.stock='stale';assert.equal((await publicationPlan({event:'schedule',request})).build,true);
});
