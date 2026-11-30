import {checkFolder,validPhoto,uniquePhotos,MIME,UUID} from '../e2-drive-photos/core.mjs';
export function albumPlan(files,folder){
 const imageFiles=files.filter(f=>MIME.has(f.mimeType));
 if(imageFiles.some(f=>!validPhoto(f,folder)))throw Error('Invalid image metadata');
 const sorted=[...imageFiles].sort((a,b)=>a.name.localeCompare(b.name,'en',{numeric:true})||a.id.localeCompare(b.id));
 const {photos}=uniquePhotos(sorted,folder);
 if(!photos.length||photos.length>30||photos.reduce((n,p)=>n+Number(p.size),0)>100*1024*1024)throw Error('Album outside supported limits');
 return photos.map(f=>({folder_id:folder,file_id:f.id,checksum:f.md5Checksum,mime_type:f.mimeType,size_bytes:Number(f.size)}));
}
const signature=items=>JSON.stringify(items.map(p=>[p.folder_id,p.file_id,p.checksum,p.mime_type,Number(p.size_bytes)]));
export async function syncAlbum({drive,store,root,target,lease,job}){
 const {snapshot,folder_id:folder}=job;
 if(snapshot.vehicle.id!==target||snapshot.vehicle.publication!=='published'||snapshot.vehicle.lifecycle_state!=='active'
 ||!snapshot.photos.length||snapshot.photos.some(p=>p.source!=='drive'||p.folder_id!==folder))throw Error('Album not eligible');
 checkFolder(await drive.metadata(folder),root,snapshot.vehicle.plate);
 const files=await drive.list(folder),items=albumPlan(files,folder);
 const changed=signature(items)!==signature(snapshot.photos);
 if(changed){
  const current=new Set(snapshot.photos.map(p=>signature([p])));
  // Validate bytes only for new or changed photos. Nothing is copied into Storage.
  for(const item of items)if(!current.has(signature([item])))await drive.image(item.file_id,item.checksum,item.mime_type);
 }
 checkFolder(await drive.metadata(folder),root,snapshot.vehicle.plate);
 if(signature(albumPlan(await drive.list(folder),folder))!==signature(items))throw Error('Folder changed during sync');
 const accepted=await store.finish(target,lease,changed?'updated':'unchanged',changed?items:null);
 if(!accepted)throw Error('Sync lease expired');
 return changed?'updated':'unchanged';
}
export function createHandler({drive,store,root}){
 return async req=>{
  const reply=(status,body)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json','Cache-Control':'no-store'}});
  if(req.headers.has('Origin'))return reply(403,{error:'Server only'});
  if(req.method!=='POST')return reply(405,{error:'Use POST'});
  const auth=req.headers.get('Authorization')||'';
  if(!/^Bearer e2photo_[a-f0-9]{64}$/.test(auth))return reply(401,{error:'Unauthorized'});
  let body;try{const raw=await req.text();if(raw.length>512)return reply(413,{error:'Too large'});body=JSON.parse(raw);}
  catch{return reply(400,{error:'Invalid request'});}
  if(!UUID.test(body?.vehicle||'')||!UUID.test(body?.lease||''))return reply(400,{error:'Invalid request'});
  let job;
  try{
   job=await store.claim(body.vehicle,body.lease,auth.slice(7));
   if(!job)return reply(401,{error:'Unauthorized'});
   const outcome=await syncAlbum({drive,store,root,target:body.vehicle,lease:body.lease,job});
   return reply(200,{ok:true,outcome});
  }catch{
   if(job)try{await store.finish(body.vehicle,body.lease,'failed',null);}catch{}
   return reply(500,{error:'Photo sync needs review; saved album retained'});
  }
 };
}

