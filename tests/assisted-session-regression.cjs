// Execute real page/data modules with a synthetic DOM and auth/storage transport.
// No network, browser engine or hosted Supabase. Run with --experimental-vm-modules.
const vm=require('node:vm'),fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=process.cwd(),stored=new Map(),clients=[];let checks=0,active=true,role='sales';
const check=(v,n)=>{assert(v,n);checks++;console.log('PASS '+n)};
const user={id:'00000000-0000-4000-8000-000000000011'};
const memory=()=>({getItem:k=>stored.get(k)||null,setItem:(k,v)=>stored.set(k,v),removeItem:k=>stored.delete(k)});
function createClient(url,key,{auth:options}){
 assert.equal(url,'https://ewtcepvcnmiyzzunaaxv.supabase.co');
 const listeners=[],client={options,session:options.persistSession?JSON.parse(stored.get(options.storageKey)||'null'):null};clients.push(client);
 const broadcast=(event,s)=>{for(const c of clients){c.session=s;c.listeners.forEach(fn=>fn(event,s));}};client.listeners=listeners;
 const result=data=>({data,error:null});
 client.auth={getUser:async()=>result({user:client.session?.user||null}),onAuthStateChange:fn=>{listeners.push(fn);return {data:{subscription:{unsubscribe(){}}}}},
 signInWithPassword:async()=>{client.session={user};if(options.persistSession)stored.set(options.storageKey,JSON.stringify(client.session));return result({session:client.session})},
 signOut:async({scope})=>{assert.equal(scope,'local');stored.delete(options.storageKey);broadcast('SIGNED_OUT',null);return result(null)}};
 client.from=table=>{const query={select(){return query},eq(){return query},order(){return query},range(){return query},limit(){return query},
 single:async()=>result({role,active}),then:(resolve,reject)=>Promise.resolve(result([])).then(resolve,reject)};return query};
 client.rpc=async name=>result(name==='e2_finance_is_dispatcher'?false:[]);
 client.storage={from:()=>({})};return client;
}
async function page(route,entry){
 const elements=new Map();function element(id){if(!elements.has(id))elements.set(id,{id,innerHTML:'',textContent:'',hidden:false,open:false,value:'',classList:{add(){},remove(){},toggle(){}},querySelectorAll:()=>[],querySelector:()=>null,addEventListener(){},setAttribute(){},removeAttribute(){},replaceChildren(){},focus(){},close(){},scrollIntoView(){}});return elements.get(id)}
 const config={salesAssistedIntake:true,financingCases:true,supabaseUrl:'https://ewtcepvcnmiyzzunaaxv.supabase.co',publishableKey:'sb_publishable_SYNTHETIC'};
 const location={pathname:route,search:'',href:'https://preview.example.test'+route,replace:to=>{location.redirect=to}};
 const document={getElementById:element,querySelectorAll:()=>[],querySelector:s=>s.startsWith('#')?element(s.slice(1)):null,addEventListener(){}};
 const context=vm.createContext({console,URL,URLSearchParams,TextEncoder,TextDecoder,Date,JSON,Map,Set,FormData,Blob,crypto:require('node:crypto').webcrypto,location,document,E2_CONFIG:config,localStorage:memory(),sessionStorage:memory(),setTimeout:()=>0,setInterval:()=>0,clearTimeout(){},fetch:()=>{throw Error('No network allowed')}});
 context.window=context;context.addEventListener=()=>{};context.scrollTo=()=>{};context.HTMLImageElement=class{};
 const modules=new Map();
 async function load(file){
  if(modules.has(file))return modules.get(file);
  if(file.startsWith('https:')){
   assert.equal(file,'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.57.4/+esm');
   const m=new vm.SyntheticModule(['createClient'],function(){this.setExport('createClient',createClient)},{context,identifier:file});modules.set(file,m);return m;
  }
  let code=fs.readFileSync(file,'utf8');
  if(process.argv.includes('--negative-control')&&file.endsWith('/e2-data.js'))code=code.replace("'/staff-assisted-intake.html',",'');
  const m=new vm.SourceTextModule(code,{context,identifier:file,initializeImportMeta:meta=>{meta.url='file://'+file}});modules.set(file,m);return m;
 }
 const m=await load(path.join(root,entry.split('?')[0]));
 await m.link((specifier,reference)=>load(specifier.startsWith('https:')?specifier:path.resolve(path.dirname(reference.identifier),specifier.split('?')[0])));
 await m.evaluate();return {elements,location,modules,client:clients.at(-1),element};
}
(async()=>{
 for(const staffRole of ['sales','office_admin']){
 role=staffRole;active=true;stored.clear();clients.length=0;
 // Real e2-data configuration creates/persists the synthetic staff session.
 const login=await page('/portal.html','e2-data.js');await login.client.auth.signInWithPassword({email:'sales-a@example.test',password:'synthetic-only'});
 const workspace=await page('/intake-workspace.html','intake-workspace.js');
 const html=workspace.element('intakeWorkspace').innerHTML;
 check(html.includes('id="createIntake"')===(staffRole==='sales'),staffRole+' retains its original public-invitation capability');
 const route=html.match(/href="([^"]+)"[^>]*>Upload for a customer/)[1];
 check(route==='staff-assisted-intake.html',staffRole+' real Customer intake entry links to assisted page');
 const document=fs.readFileSync(route,'utf8'),entry=document.match(/type="module" src="([^"]+)"/)[1];
 const assisted=await page('/'+route,entry);
 check(assisted.element('assistedIntake').innerHTML.includes('Start for a customer'),'Following real entry renders authenticated assisted page');
 const reload=await page('/'+route,entry);
 check(reload.element('assistedIntake').innerHTML.includes('Start for a customer'),'Fresh module/document reload recovers staff session');
 check(reload.client.options.persistSession&&reload.client.options.autoRefreshToken&&reload.client.options.detectSessionInUrl,'Assisted client enables all staff session options');
 for(const route of ['/intake.html','/car.html','/']){
  const publicPage=await page(route,'e2-data.js');check((await publicPage.client.auth.getUser()).data.user===null,'Public route does not inherit staff session: '+route);
 }
 await workspace.element('staffIntakeSignOut').onclick();
 check(!stored.has('e2-staff-auth'),'Actual workspace logout clears persistent staff key');
 check(reload.location.redirect==='intake-workspace.html','Open assisted page handles logout and returns to staff gate');
 check(!reload.element('assistedIntake').innerHTML.includes('Start for a customer'),'Logout clears assisted page content');
 const signedOut=await page('/'+route,entry);
 check(!signedOut.element('assistedIntake').innerHTML.includes('Start for a customer'),'Reload after logout cannot restore session');
 await login.client.auth.signInWithPassword({});active=false;
 const revoked=await page('/'+route,entry);
 check(revoked.element('assistedIntake').innerHTML.includes('Staff intake access required'),'Reload rechecks active membership');
 }
 for(const deniedRole of ['account','customer','partner']){
 role=deniedRole;active=true;stored.clear();clients.length=0;
 const login=await page('/portal.html','e2-data.js');await login.client.auth.signInWithPassword({});
 const denied=await page('/staff-assisted-intake.html','staff-assisted-intake.js');
 check(!denied.element('assistedIntake').innerHTML.includes('Start for a customer'),deniedRole+' cannot enter assisted application');
 }
 console.log(JSON.stringify({passed:true,assertions:checks,scope:'real page modules, synthetic DOM/Auth transport; not browser/hosted proof'}));
})().catch(e=>{console.error(e);process.exitCode=1});
