import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHandler} from '../functions/e2-document-download/handler.mjs';
import {downloadDocument} from '../../document-download.mjs';
import {readFileSync} from 'node:fs';

const file_id='11111111-1111-4111-8111-111111111111',parent_id='22222222-2222-4222-8222-222222222222';
const origin='https://preview.example.test';
const tokens={a:'Bearer a.test.signature',b:'Bearer b.test.signature'};
const fixture=new Blob(['FICTIONAL PDF ONLY'],{type:'application/pdf'});
const manifest={id:file_id,parent_id,bucket:'intake-documents',path:`${parent_id}/${file_id}`,mime_type:fixture.type,byte_size:fixture.size};
const req=(token=tokens.a,body={source:'intake',file_id},headers={})=>new Request('https://test.invalid/download',{method:'POST',headers:{Authorization:token,Origin:origin,...headers},body:JSON.stringify(body)});
function setup(overrides={}){
 const state={active:true,assignee:tokens.a,reads:0,checks:0,auths:0};
 const handler=createHandler({origins:new Set([origin]),
  authenticate:async()=>{state.auths++;return state.active},
  resolve:async auth=>{state.checks++;return auth===state.assignee?{...manifest}:null},
  read:async()=>{state.reads++;return fixture},...overrides});
 return {state,handler};
}
function noCache(response){
 assert.match(response.headers.get('Cache-Control'),/no-store/);
 assert.equal(response.headers.get('CDN-Cache-Control'),'no-store');
 assert.equal(response.headers.get('Vary'),'Authorization, Origin');
 for(const h of ['Location','ETag','Last-Modified'])assert.equal(response.headers.get(h),null);
}
test('authorized synthetic file returned as bytes after two current checks, without a URL',async()=>{
 const {state,handler}=setup();const r=await handler(req());assert.equal(r.status,200);noCache(r);
 assert.equal(await r.text(),await fixture.text());assert.equal(state.checks,2);assert.equal(state.auths,2);assert.equal(state.reads,1);
});
for(const mime of ['image/jpeg','image/png'])test('authorized '+mime+' byte transport preserves type and content',async()=>{
 const bytes=new Uint8Array(mime==='image/jpeg'?[255,216,255,224,0,2,255,217]:[137,80,78,71,13,10,26,10]);
 const blob=new Blob([bytes],{type:mime});
 const {handler}=setup({resolve:async()=>({...manifest,mime_type:mime,byte_size:blob.size}),read:async()=>blob});
 const r=await handler(req());assert.equal(r.status,200);noCache(r);assert.equal(r.headers.get('Content-Type'),mime);
 assert.deepEqual(new Uint8Array(await r.arrayBuffer()),bytes);
});
test('warm success then unchanged-token deactivation refuses without Storage read',async()=>{
 const {state,handler}=setup();await handler(req());state.active=false;const r=await handler(req());assert.equal(r.status,401);assert.equal(state.reads,1);noCache(r);
});
test('same endpoint and request body are isolated across assignees and repeated reassignment',async()=>{
 const {state,handler}=setup();assert.equal((await handler(req())).status,200);
 assert.equal((await handler(req(tokens.b))).status,403);state.assignee=tokens.b;
 assert.equal((await handler(req())).status,403);assert.equal((await handler(req(tokens.b))).status,200);
 state.assignee=tokens.a;assert.equal((await handler(req(tokens.b))).status,403);assert.equal(state.reads,2);
});
for(const change of ['reassign','logout','remove','network'])test('in-flight '+change+' discards bytes before response',async()=>{
 let calls=0;const {handler}=setup({
  authenticate:async()=>change!=='logout'||calls===0,
  resolve:async()=>{if(calls&&change==='network')throw Error('sensitive upstream');return calls&&['reassign','remove'].includes(change)?null:manifest},
  read:async()=>{calls++;return fixture},
 });
 const r=await handler(req());assert.ok([401,403,503].includes(r.status));noCache(r);assert.doesNotMatch(await r.text(),/FICTIONAL|sensitive upstream/);
});
for(const step of ['authenticate','resolve','read'])test(step+' network failure is not a successful download',async()=>{
 const {handler}=setup({[step]:async()=>{throw Error('private diagnostic')}});const r=await handler(req());assert.equal(r.status,503);noCache(r);assert.doesNotMatch(await r.text(),/private diagnostic|FICTIONAL/);
});
for(const mutation of [{byte_size:10485761},{path:'invalid'},{bucket:'vehicle-photos'},{mime_type:'text/html'},{id:parent_id}])test('invalid server manifest refused: '+Object.keys(mutation)[0],async()=>{
 const {state,handler}=setup({resolve:async()=>({...manifest,...mutation})});assert.equal((await handler(req())).status,503);assert.equal(state.reads,0);
});
for(const blob of [new Blob(['short'],{type:'application/pdf'}),new Blob(['FICTIONAL PDF ONLY'],{type:'text/html'}),null])test('Storage content mismatch refused '+String(blob?.type),async()=>{
 const {handler}=setup({read:async()=>blob});const r=await handler(req());assert.equal(r.status,503);assert.doesNotMatch(await r.text(),/FICTIONAL/);
});
test('unapproved origin and missing login short-circuit before authority/Storage',async()=>{
 const {state,handler}=setup();assert.equal((await handler(req(tokens.a,undefined,{Origin:'https://other.example.test'}))).status,403);
 assert.equal((await handler(req(''))).status,401);assert.equal(state.auths,0);assert.equal(state.reads,0);
});
test('caller cannot choose bucket/path/URL or oversized payload',async()=>{
 const {state,handler}=setup();for(const body of [{source:'other',file_id},{source:'intake',file_id,path:manifest.path},{source:'intake',file_id:'bad'},{source:'intake',file_id,extra:'x'.repeat(300)}])assert.ok([400,413].includes((await handler(req(tokens.a,body))).status));assert.equal(state.reads,0);
});
test('GET, Range and preflight never read files or redirect',async()=>{
 const {state,handler}=setup();assert.equal((await handler(new Request('https://test.invalid/download'))).status,405);
 assert.equal((await handler(req(tokens.a,undefined,{Range:'bytes=0-1'}))).status,400);
 const r=await handler(new Request('https://test.invalid/download',{method:'OPTIONS',headers:{Origin:origin}}));assert.equal(r.status,204);noCache(r);assert.equal(state.reads,0);
});
test('shared HTTP cache simulation cannot reuse an authorized response for another actor',async()=>{
 const {handler,state}=setup();const cache=new Map();
 const throughCache=async request=>{const key=request.url;if(cache.has(key))return cache.get(key).clone();const r=await handler(request);if(!/no-store/.test(r.headers.get('Cache-Control')||''))cache.set(key,r.clone());return r};
 assert.equal((await throughCache(req())).status,200);assert.equal((await throughCache(req(tokens.b))).status,403);
 state.active=false;assert.equal((await throughCache(req())).status,401);assert.equal(cache.size,0);
});
function client(t, respond) {
 const previous=globalThis.E2_CONFIG;
 globalThis.E2_CONFIG={supabaseUrl:'https://ewtcepvcnmiyzzunaaxv.supabase.co',publishableKey:'sb_publishable_SYNTHETIC'};
 t.after(()=>{if(previous===undefined)delete globalThis.E2_CONFIG;else globalThis.E2_CONFIG=previous});
 const state={token:'synthetic.current.jwt',requests:0};
 const db={auth:{getSession:async()=>({data:{session:state.token?{access_token:state.token}:null},error:null})},
  functions:{invoke:()=>{throw Error('Do not text-decode binary response')}},storage:{from:()=>{throw Error('Forbidden direct fallback')}}};
 t.mock.method(globalThis,'fetch',async(url,options)=>{
  state.requests++;assert.equal(url,globalThis.E2_CONFIG.supabaseUrl+'/functions/v1/e2-document-download');
  assert.equal(options.method,'POST');assert.equal(options.cache,'no-store');assert.equal(options.redirect,'error');assert.equal(options.credentials,'omit');
  assert.equal(options.headers.Authorization,'Bearer '+state.token);assert.equal(options.headers.apikey,'sb_publishable_SYNTHETIC');
  assert.equal(options.headers['Cache-Control'],'no-store');assert.equal(options.headers['Content-Type'],'application/json');
  const body=JSON.parse(options.body);assert.deepEqual(Object.keys(body).sort(),['file_id','source']);assert.equal(body.file_id,file_id);
  return respond(options);
 });
 return {db,state};
}
const binaryFixtures=[
 ['image/jpeg',new Uint8Array([255,216,255,224,0,16,74,70,73,70,0,128,254,255,217])],
 ['image/png',new Uint8Array([137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82,255,128])],
 ['application/pdf',new Uint8Array([...new TextEncoder().encode('%PDF-1.4\n%'),226,227,207,211,0,255,...new TextEncoder().encode('\n%%EOF')])],
];
for(const [mime,bytes] of binaryFixtures)test('client preserves '+mime+' bytes through the real broker handler',async t=>{
 const blob=new Blob([bytes],{type:mime});
 const {handler}=setup({resolve:async()=>({...manifest,mime_type:mime,byte_size:blob.size}),read:async()=>blob});
 const {db,state}=client(t,options=>handler(new Request('https://test.invalid/download',{...options,headers:{...options.headers,Origin:origin}})));
 const result=await downloadDocument(db,'intake',manifest.path);
 assert.equal(result.type,mime);assert.equal(result.size,bytes.length);assert.deepEqual(new Uint8Array(await result.arrayBuffer()),bytes);
 assert.notDeepEqual(new TextEncoder().encode(new TextDecoder().decode(bytes)),bytes,'Fixture detects lossy text round trips');
 state.token='synthetic.refreshed.jwt';await downloadDocument(db,'intake',manifest.path);assert.equal(state.requests,2);
});
test('client handles denial/network, missing session and invalid input without fallback',async t=>{
 let failure='denied';const {db,state}=client(t,()=>{if(failure==='network')throw Error('Synthetic network failure');return new Response('Denied',{status:403})});
 await assert.rejects(downloadDocument(db,'loan',manifest.path),/unavailable/);
 failure='network';await assert.rejects(downloadDocument(db,'loan',manifest.path),/network/);
 state.token=null;await assert.rejects(downloadDocument(db,'loan',manifest.path),/Sign in/);
 await assert.rejects(downloadDocument(db,'intake','invalid'),/unavailable/);
 assert.equal(state.requests,2);
});
for(const kind of ['cached','wrong-type','empty','oversized','partial','redirect','broken-body'])test('client rejects '+kind+' response',async t=>{
 const {db}=client(t,()=>{
  const response=new Response(kind==='empty'?null:kind==='oversized'?new Uint8Array(10485761):fixture,{status:kind==='partial'?206:200,headers:{'Content-Type':kind==='wrong-type'?'text/html':'application/pdf','Cache-Control':kind==='cached'?'private, max-age=3600':'private, no-store'}});
  if(kind==='redirect')Object.defineProperty(response,'redirected',{value:true});
  if(kind==='broken-body')response.blob=async()=>{throw Error('Interrupted body')};
  return response;
 });
 await assert.rejects(downloadDocument(db,'intake',manifest.path));
});
test('all four document consumers use broker; JWT verification on; server defaults off',()=>{
 for(const file of ['intake-staff-data.js','financing-data.js','document-data.js']){
  const source=readFileSync(file,'utf8');assert.match(source,/downloadDocument/);assert.doesNotMatch(source,/\.download\(path\)/);
 }
 assert.doesNotMatch(readFileSync('documents.js','utf8'),/storage\(\)\.download/);
 const config=readFileSync('supabase/config.toml','utf8');
 for(const name of ['e2-document-download','e2-assisted-intake-cleanup'])assert.ok(config.includes(`[functions.${name}]\nverify_jwt = true`));
 assert.match(readFileSync('supabase/functions/e2-document-download/index.ts','utf8'),/E2_DOCUMENT_DOWNLOAD_ENABLED/);
 assert.doesNotMatch(readFileSync('document-download.mjs','utf8'),/SERVICE_ROLE|createSigned|storage\.from/);
});
test('geran library files: only the vehicle-gerans bucket is accepted for source geran',async()=>{
 const geranManifest={...manifest,bucket:'vehicle-gerans'};
 let r=await setup({resolve:async()=>({...geranManifest})}).handler(req(tokens.a,{source:'geran',file_id}));
 assert.equal(r.status,200);noCache(r);
 const wrong=setup({resolve:async()=>({...manifest})});r=await wrong.handler(req(tokens.a,{source:'geran',file_id}));
 assert.equal(r.status,503);assert.equal(wrong.state.reads,0,'Intake bucket manifest is never read for a geran request');
 const cross=setup({resolve:async()=>({...geranManifest})});r=await cross.handler(req(tokens.a,{source:'intake',file_id}));
 assert.equal(r.status,503);assert.equal(cross.state.reads,0,'Geran manifest is never read as an intake document');
 for(const source of ['constructor','__proto__','toString']){r=await setup().handler(req(tokens.a,{source,file_id}));assert.equal(r.status,400);}
});
