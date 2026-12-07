// Execute the production financing page with synthetic server snapshots.
// This checks rendered role boundaries, not hosted Auth/RLS or a browser engine.
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict');
const root=process.cwd(),owner='00000000-0000-4000-8000-000000000011',other='00000000-0000-4000-8000-000000000012',caseId='00000000-0000-4000-8000-000000000013';
async function render({role='office_admin',source='sales_assisted',kind='intake',owns=true,assigned=false,dispatcher=false,handed=false}={}){
 const elements=new Map();
 function element(id){if(!elements.has(id))elements.set(id,{id,innerHTML:'',hidden:false,textContent:'',querySelectorAll:()=>[],querySelector:()=>null,addEventListener(){},setAttribute(){},removeAttribute(){},replaceChildren(){this.innerHTML=''},focus(){},scrollIntoView(){}});return elements.get(id);}
 const snapshot={source:{id:caseId,source,details:{name:'FICTIONAL OFFICE UI'},vehicle_summary:{name:'FICTIONAL CAR'},applicant_type:'worker',status:'Received by Salesman'},files:[],workspace:{case:{id:caseId,salesperson:owns?owner:other,office_admin:assigned?owner:null,handed_at:handed?'2026-12-07T00:00:00Z':null,review_state:'complete',content_revision:1,reviewed_content_revision:1,missing_items:[]},applications:[],institutions:[],staff:[{user_id:owner,role,active:true,display_name:'FICTIONAL OFFICE',is_dispatcher:dispatcher}],history:[]}};
 const context=vm.createContext({console,URL,URLSearchParams,Date,Map,WeakMap,Set,JSON,FormData,E2_CONFIG:{financingCases:true},location:{search:'?source='+kind+'&id='+caseId,hash:''},document:{getElementById:element,addEventListener(){}},fetch(){throw Error('No network allowed')}});
 context.window={addEventListener(){},confirm(){throw Error('No action expected')}};
 const modules=new Map();
 async function load(file){
  if(modules.has(file))return modules.get(file);
  let m;
  if(path.basename(file)==='financing-data.js'){
   const exports={who:async()=>({id:owner,role,is_dispatcher:dispatcher}),load:async()=>snapshot,db:{auth:{onAuthStateChange(){}}}};
   m=new vm.SyntheticModule(Object.keys(exports),function(){for(const [key,value]of Object.entries(exports))this.setExport(key,value)},{context,identifier:file});
  }else if(path.basename(file)==='document-preview.js'){
   m=new vm.SyntheticModule(['createDocumentPreview'],function(){this.setExport('createDocumentPreview',()=>({close(){}}))},{context,identifier:file});
  }else{
   m=new vm.SourceTextModule(fs.readFileSync(file,'utf8'),{context,identifier:file,importModuleDynamically:async(specifier,ref)=>{const child=await load(path.resolve(path.dirname(ref.identifier),specifier.split('?')[0]));if(child.status==='unlinked')await child.link(link);if(child.status==='linked')await child.evaluate();return child;}});
  }
  modules.set(file,m);return m;
 }
 const link=(specifier,ref)=>load(path.resolve(path.dirname(ref.identifier),specifier.split('?')[0]));
 const entry=await load(path.join(root,'financing-case.js'));await entry.link(link);await entry.evaluate();
 const html=element('financeMain').innerHTML;assert(!html.includes('Case unavailable.'),'Synthetic case must render successfully');
 return html;
}
(async()=>{
 let checks=0;const check=(yes,label)=>{assert(yes,label);checks++;console.log('PASS '+label)};
 for(const [scenario,expected,label]of[
  [{},true,'Office Admin own assisted application'],
  [{owns:false},false,'Office Admin other staff assisted application'],
  [{source:'staff'},false,'Office Admin ordinary guest source'],
  [{source:'aira'},false,'Office Admin AIRA source'],
  [{kind:'loan'},false,'Office Admin registered loan source'],
  [{role:'sales'},true,'Salesman own assisted application'],
  [{role:'sales',source:'staff'},true,'Salesman ordinary guest application'],
  [{role:'admin'},true,'Admin own assisted application'],
  [{role:'super_admin',owns:false},true,'Existing Super Admin review privilege']
 ]){
  const html=await render(scenario);
  check(html.includes('data-action="review"')===expected,label+' review visibility');
  check(html.includes('data-action="handoff"')===expected,label+' handover visibility');
 }
 const creator=await render({handed:true});
 check(!creator.includes('Add an institution application'),'Office creator gains no bank processing without separate assignment');
 check(!creator.includes('data-action="assign-admin"'),'Office creator gains no coordinator assignment capability');
 const assigned=await render({owns:false,handed:true,assigned:true});
 check(assigned.includes('Add an institution application'),'Existing assigned Office Admin processing remains available');
 check(!assigned.includes('data-action="review"'),'Assignment alone does not grant owner completeness review');
 const coordinator=await render({owns:false,handed:true,dispatcher:true});
 check(coordinator.includes('data-action="assign-admin"'),'Existing coordinator assignment remains available');
 check(!coordinator.includes('data-action="review"'),'Coordinator capability alone does not grant owner completeness review');
 console.log(JSON.stringify({passed:true,assertions:checks,scope:'real financing page, synthetic API/DOM; no hosted or browser proof'}));
})().catch(e=>{console.error(e);process.exitCode=1});
