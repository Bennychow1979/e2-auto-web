import {appendFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {inventoryReceipt} from './inventory-refresh-receipt.mjs';
import {publicationMatches} from '../supabase/functions/e2-inventory-refresh/handler.mjs';
const endpoint='https://gkppiuuwsecojcnvkzjl.supabase.co/functions/v1/e2-inventory-refresh?pending=1';
const options=()=>({credentials:'omit',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(15000),headers:{'Cache-Control':'no-cache'}});
export async function publicationPlan({event,revision='',dispatch='',restore=false,request=fetch,now=Date.now}={}){
 if(!['schedule','push','workflow_dispatch'].includes(event))throw Error('Untrusted publication event');
 const explicit=inventoryReceipt(revision,dispatch);
 if(restore)return {build:true,revision:'',dispatch:''};
 if(explicit)return {build:true,...explicit};
 let job;
 try{
  const response=await request(endpoint,options());
  if(!response.ok)throw Error('Queue unavailable');
  const text=await response.text();if(text.length>1024)throw Error('Invalid queue response');
  job=JSON.parse(text);
  if(job?.pending!==true&&job?.pending!==false)throw Error('Invalid queue response');
  if(job.pending){
   inventoryReceipt(job.revision,job.dispatch);
   const age=now()-Date.parse(job.started_at);
   if(!Number.isFinite(age)||age< -60000||age>=30*60000)throw Error('Stale publication ticket');
  }
 }catch(error){
  if(event==='schedule')throw error;
  // An unavailable queue cannot block an explicitly requested code release.
  return {build:true,revision:'',dispatch:''};
 }
 if(!job.pending)return {build:event!=='schedule',revision:'',dispatch:''};
 if(event==='schedule'){
  try{
   const suffix='?refresh='+job.dispatch+'&t='+Math.floor(now()/60000);
   const paths=['vehicle-pages-manifest.json','stock.txt','sitemap.xml','stock-sold.txt'];
   const responses=await Promise.all(paths.map(path=>request('https://e2auto.my/'+path+suffix,options())));
   if(responses.every(r=>r.ok)){
    const [m,s,x,sold]=await Promise.all(responses.map(r=>r.text()));
    if(await publicationMatches(job,JSON.parse(m),s,x,sold))return {build:false,revision:'',dispatch:''};
   }
  }catch{/* A missing/stale public receipt means a build is still needed. */}
 }
 return {build:true,...inventoryReceipt(job.revision,job.dispatch)};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const plan=await publicationPlan({event:process.env.GITHUB_EVENT_NAME,revision:process.env.INVENTORY_REVISION,
  dispatch:process.env.INVENTORY_DISPATCH,restore:process.env.RESTORE==='true'});
 if(!process.env.GITHUB_OUTPUT)throw Error('GitHub output file is required');
 await appendFile(process.env.GITHUB_OUTPUT,'build='+plan.build+'\nrevision='+plan.revision+'\ndispatch='+plan.dispatch+'\n');
 console.log(plan.build?'Verified release requested':'No unpublished inventory; full build skipped');
}
