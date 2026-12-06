const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
// One dispatch, one expired draft, at most five objects. No caller-supplied paths.
export function createHandler({store,storage}){
 const reply=(status,data)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json','Cache-Control':'no-store'}});
 return async req=>{
  if(req.headers.has('Origin'))return reply(403,{error:'Database dispatch only'});
  if(req.method!=='POST')return reply(405,{error:'Use POST'});
  const auth=req.headers.get('Authorization')||'';
  if(!/^Bearer e2clean_[a-f0-9]{64}$/.test(auth))return reply(401,{error:'Invalid dispatch'});
  let job;
  try{
   const reader=req.body?.getReader();let raw='';let size=0;
   if(!reader)return reply(400,{error:'Invalid request'});
   while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>256){await reader.cancel();return reply(413,{error:'Request too large'});}raw+=new TextDecoder().decode(value);}
   let body;try{body=JSON.parse(raw)}catch{return reply(400,{error:'Invalid request'});}
   if(!body||Object.keys(body).join()!=='dispatch_id'||!uuid.test(body.dispatch_id))return reply(400,{error:'Invalid dispatch'});
   if(!await store.claimDispatch(body.dispatch_id,auth.slice(7)))return reply(403,{error:'Dispatch expired or used'});
   job=await store.claim();if(!job)return reply(200,{processed:false});
   if(!uuid.test(job.id)||!uuid.test(job.lease))throw Error('Invalid job');
   const files=await store.files(job);
   if(!Array.isArray(files)||files.length>5||new Set(files.map(f=>f.id)).size!==files.length||files.some(f=>!uuid.test(f.id)||f.path!==job.id+'/'+f.id))throw Error('Invalid manifest');
   let removed=0,outcome='ok';
   for(const file of files){
    // Recheck current lease, enabled state, provenance, expiry and file identity
    // immediately before EACH irreversible Storage operation.
    const current=await store.files(job);
    if(!Array.isArray(current)||!current.some(f=>f.id===file.id&&f.path===file.path))throw Error('Manifest changed');
    try{await storage.remove(file.path);}catch{outcome='storage_failed';break;}
    try{if(!await store.finishFile(job,file.id)){outcome='verification_failed';break;}}catch{outcome='verification_failed';break;}
    removed++;
   }
   const result=await store.finish(job,outcome);
   if(typeof result?.complete!=='boolean'||!['complete','remaining','storage_failed','verification_failed'].includes(result.outcome)||result.complete!==(result.outcome==='complete')||(outcome!=='ok'&&result.outcome!==outcome))throw Error('Invalid receipt');
   return reply(['complete','remaining'].includes(result.outcome)?200:503,{processed:true,removed,complete:result.complete,outcome:result.outcome});
  }catch{
   // Lost DB response or lease: manifests and the persistent fence survive.
   // Never claim success, log customer paths, or start a second job here.
   return reply(503,{error:'Cleanup incomplete; inspect job receipt or retry after lease expiry'});
  }
 };
}
