import test from 'node:test';import assert from 'node:assert/strict';
import {createCleanupRuntime} from '../functions/e2-assisted-intake-cleanup/runtime.mjs';
const ref='abcdefghijklmnopqrst',url='https://'+ref+'.supabase.co',principal='11111111-1111-4111-8111-111111111111',id='22222222-2222-4222-8222-222222222222',file='33333333-3333-4333-8333-333333333333',sid='44444444-4444-4444-8444-444444444444',now=10000;
const claims={sub:principal,iss:url+'/auth/v1',aud:'authenticated',role:'e2_cleanup_worker_test',iat:now-30,exp:now+270,session_id:sid};
const token='e30.'+Buffer.from(JSON.stringify(claims)).toString('base64url')+'.signature';
const req=(headers={})=>new Request('https://local.invalid/',{method:'POST',headers:{Authorization:'Bearer '+token,'X-E2-Cleanup-Dispatch':'e2clean_'+'a'.repeat(64),...headers},body:JSON.stringify({dispatch_id:id})});
function setup(options={}){
 const calls=[];let used=false,removed=false,contextReads=0;
 const env={E2_CLEANUP_ENABLED:'true',E2_CLEANUP_PROJECT_REF:ref,SUPABASE_URL:url,SUPABASE_SERVICE_ROLE_KEY:'SYNTHETIC_SERVER_KEY',...options.env};
 const admin={
  auth:{getUser:async exact=>{calls.push('auth');assert.equal(exact,token);return options.auth||{data:{user:{id:principal,role:claims.role}}}}},
  rpc:async(name,args)=>{
   calls.push(name);
   if(options.fail===name)throw Error('SENSITIVE upstream details');
   let data;
   if(name==='e2_cleanup_context')data={enabled:true,principal,project_ref:ref,role:claims.role,...options.context,...(options.contextAfter?options.contextAfter(++contextReads):{})};
   else if(name==='e2_cleanup_identity_control')data=options.live!==false;
   else if(name==='e2_cleanup_allowed')data=options.scope!==false;
   else if(name==='e2_claim_assisted_cleanup_dispatch'){data=!used;used=true}
   else if(name==='e2_claim_assisted_cleanup')data={id,lease:sid};
   else if(name==='e2_assisted_cleanup_files')data=removed?[]:[{id:file,path:id+'/'+file}];
   else if(name==='e2_finish_assisted_cleanup_file')data=true;
   else if(name==='e2_finish_assisted_cleanup')data={complete:removed,outcome:removed?'complete':args.outcome};
   else throw Error('Unexpected RPC');
   return{data};
  },
  storage:{from:bucket=>{assert.equal(bucket,'intake-documents');return{remove:async paths=>{calls.push('storage');assert.deepEqual(paths,[id+'/'+file]);if(options.storageFail)return{error:{message:'SENSITIVE'}};removed=true;return{data:[]}}}}}
 };
 const handler=createCleanupRuntime({env:key=>env[key],now:()=>now,createAdmin:(u,key)=>{calls.push('init');assert.equal(u,url);assert.equal(key,'SYNTHETIC_SERVER_KEY');return admin}});
 return{handler,calls};
}
for(const[label,env]of [['default off',{E2_CLEANUP_ENABLED:undefined}],['false flag',{E2_CLEANUP_ENABLED:'false'}],['missing binding',{E2_CLEANUP_PROJECT_REF:undefined}],['different project',{SUPABASE_URL:'https://anotherprojectabcdef.supabase.co'}],['HTTP target',{SUPABASE_URL:url.replace('https:','http:')}],['missing server key',{SUPABASE_SERVICE_ROLE_KEY:''}]])test(label+' never initializes client',async()=>{const f=setup({env});assert.equal((await f.handler(req())).status,503);assert.deepEqual(f.calls,[])});
for(const[label,options]of [['wrong DB binding',{context:{project_ref:'ewtcepvcnmiyzzunaaxv'}}],['disabled DB',{context:{enabled:false}}],['privileged role',{context:{role:'service_role'}}],['invalid principal',{context:{principal:'invalid'}}],['unavailable registry',{fail:'e2_cleanup_identity_control'}],['expired lease',{live:false}],['out of scope',{scope:false}],['Auth failure',{auth:{error:{message:'SENSITIVE'}}}],['wrong actual user',{auth:{data:{user:{id:file,role:claims.role}}}}]])test(label+' cannot delete',async()=>{const f=setup(options),r=await f.handler(req());assert(r.status>=400);assert(!f.calls.includes('storage'));assert(!await r.text().then(t=>t.includes('SENSITIVE')))});
test('real runtime requires both proofs and preserves no-store',async()=>{const f=setup(),r=await f.handler(req());assert.equal(r.status,200);assert.equal(r.headers.get('cache-control'),'no-store');assert.deepEqual(await r.json(),{processed:true,removed:1,complete:true,outcome:'complete'});assert(f.calls.filter(x=>x==='auth').length>=5);assert(f.calls.filter(x=>x==='e2_cleanup_allowed').length>=3);assert.equal((await f.handler(req())).status,403)});
test('legacy dispatch cannot reach claim',async()=>{const f=setup(),r=await f.handler(req({Authorization:'Bearer e2clean_'+'a'.repeat(64)}));assert.equal(r.status,401);assert(!f.calls.includes('e2_claim_assisted_cleanup_dispatch'))});
test('revocation via context prevents mutation',async()=>{const f=setup({contextAfter:n=>n>=5?{enabled:false}:{}});assert.equal((await f.handler(req())).status,503);assert(!f.calls.includes('storage'))});
test('changed principal midway cannot authorize old user',async()=>{const f=setup({contextAfter:n=>n>=3?{principal:file}:{}});assert.equal((await f.handler(req())).status,503);assert(!f.calls.includes('storage'))});
test('Storage error preserves failure receipt and no acknowledgement',async()=>{const f=setup({storageFail:true}),r=await f.handler(req());assert.equal(r.status,503);assert.equal((await r.json()).outcome,'storage_failed');assert(!f.calls.includes('e2_finish_assisted_cleanup_file'))});
test('browser rejected before registry query',async()=>{const f=setup();assert.equal((await f.handler(req({Origin:'https://local.invalid'}))).status,403);assert.deepEqual(f.calls,['init'])});
