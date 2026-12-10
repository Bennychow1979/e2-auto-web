// Actual assisted page and document-preview modules, synthetic DOM/transport.
// No browser, hosted requests or customer files.
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict');
let checks=0;const ok=(v,s)=>{assert(v,s);checks++};
const id='00000000-0000-4000-8000-000000000022',fid='00000000-0000-4000-8000-000000000033';
async function scenario(){
 const elements=new Map(),listeners=[],downloads=[],urls=new Set();let pending,denied=false,removed=false;
 function el(id=''){
  const e={id,innerHTML:'',textContent:'',value:'',open:false,dataset:{},children:[],events:{},classList:{add(){},toggle(){}},style:{},
   setAttribute(){},removeAttribute(){},scrollIntoView(){},focus(){},
   addEventListener(n,fn){this.events[n]=fn},append(...xs){this.children.push(...xs)},replaceChildren(...xs){this.children=xs},
   showModal(){this.open=true},close(){this.open=false;this.events.close?.()},
   querySelectorAll(s){if(s==='canvas')return [];const attr=s.match(/^\[data-(preview|remove|draft)\]$/)?.[1];if(!attr)return [];
    return [...this.innerHTML.matchAll(new RegExp('data-'+attr+'="([^"]+)"','g'))].map(m=>{const k=attr+':'+m[1];if(!elements.has(k)){const b=el(k);b.dataset[attr]=m[1];elements.set(k,b)}return elements.get(k)})}};
  return e;
 }
 const get=id=>{if(!elements.has(id))elements.set(id,el(id));return elements.get(id)};
 const ready={id:fid,filename:'Fictional.jpg',category:'ic_front',state:'ready',size:4,months:[]};
 const draft=()=>({id,kind:'worker',details:{},vehicle:{price:50000},revision:1,files:[...removed?[]:[ready],{...ready,id:'incomplete',state:'uploading'}]});
 const db={auth:{onAuthStateChange:fn=>listeners.push(fn)},rpc:async(n,a)=>({data:n==='e2_staff_intake_action'?(a.operation==='read'?draft():a.operation==='remove'?(removed=true,{path:id+'/'+fid}):{}):[],error:null}),storage:{from:()=>({remove:async()=>({data:{},error:null})})}};
 class LocalURL extends URL{static createObjectURL(){const u='blob:synthetic-'+urls.size;urls.add(u);return u}static revokeObjectURL(u){urls.delete(u)}}
 const window={addEventListener(){}};const context=vm.createContext({console,URL:LocalURL,URLSearchParams,Blob,Uint8Array,FormData,Map,Set,document:{querySelector:()=>get('assistedIntake'),getElementById:get,createElement:()=>el()},window,E2_CONFIG:{salesAssistedIntake:true},location:{search:'?add='+id,replace(){}},sessionStorage:{},setTimeout,clearTimeout});
 const modules=new Map();async function load(file){if(modules.has(file))return modules.get(file);let m;
  if(path.basename(file)==='intake-staff-data.js')m=new vm.SyntheticModule(['who','cars','assistedCars','db','check','download'],function(){this.setExport('who',async()=>({id:'staff-a',role:'sales'}));this.setExport('cars',async()=>[]);this.setExport('assistedCars',async()=>[]);this.setExport('db',db);this.setExport('check',r=>{if(r.error)throw r.error;return r.data});this.setExport('download',async p=>{downloads.push(p);if(denied)throw Error('Forbidden');if(pending)await pending;return new Blob([new Uint8Array([255,216,255,224])],{type:'image/jpeg'})})},{context});
  else m=new vm.SourceTextModule(fs.readFileSync(file,'utf8'),{context,identifier:file,initializeImportMeta:m=>m.url='file://'+file});modules.set(file,m);return m;
 }
 const m=await load(path.resolve('staff-assisted-intake.js'));await m.link((s,r)=>load(path.resolve(path.dirname(r.identifier),s.split('?')[0])));await m.evaluate();
 return {get,downloads,urls,signout:()=>listeners.forEach(f=>f('SIGNED_OUT',null)),hold:()=>{let resolve;pending=new Promise(r=>resolve=r);return resolve},deny:()=>denied=true};
}
(async()=>{
 const s=await scenario();ok(s.get('assistedFiles').querySelectorAll('[data-preview]').length===1,'Only ready file has preview');
 await s.get('preview:'+fid).onclick();ok(s.downloads[0]===id+'/'+fid,'Draft preview uses authenticated download adapter with file identity');ok(s.get('staffFilePreview').open&&s.urls.size===1,'Image preview opens and owns one local blob URL');
 s.get('closeStaffFile').events.click();ok(!s.get('staffFilePreview').open&&s.urls.size===0,'Close clears bytes and URL');
 await s.get('preview:'+fid).onclick();ok(s.downloads.length===2,'Reopen invokes authenticated adapter again');
 s.signout();ok(!s.get('staffFilePreview').open&&s.urls.size===0,'Logout closes preview and revokes local URL');
 const late=await scenario(),release=late.hold(),loading=late.get('preview:'+fid).onclick();late.signout();release();await loading;ok(late.urls.size===0&&!late.get('staffFilePreview').open,'In-flight completion after logout cannot show bytes');
 const removal=await scenario(),finish=removal.hold(),reading=removal.get('preview:'+fid).onclick();await removal.get('remove:'+fid).onclick();finish();await reading;ok(removal.urls.size===0&&!removal.get('staffFilePreview').open,'Removal cancels in-flight preview');ok(removal.get('assistedFiles').querySelectorAll('[data-preview]').length===0,'Removed file no longer offers preview');
 const denied=await scenario();denied.deny();await denied.get('preview:'+fid).onclick();ok(denied.urls.size===0,'Denied download produces no blob URL or fallback');ok(denied.get('staffFileBody').children[0].textContent.includes('Could not load'),'Denied download shows a failure');
 const reload=await scenario();ok(reload.get('assistedFiles').querySelectorAll('[data-preview]').length===1,'Reload reconstructs preview from fresh draft read');
 console.log(JSON.stringify({passed:true,assertions:checks,browser:false,hosted:false}));
})().catch(e=>{console.error(e);process.exitCode=1});
