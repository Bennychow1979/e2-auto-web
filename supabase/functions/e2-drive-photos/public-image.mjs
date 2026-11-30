import {UUID,FILE_ID,MIME,MAX_BYTES,checkFolder,validPhoto,imageType} from './core.mjs';

const unavailable='Public vehicle image is unavailable.';
const checked=result=>{if(result.error)throw Error(unavailable);return result.data;};
const photoFields='id,vehicle_id,source,path,position';
const linkFields='photo_id,vehicle_id,folder_id,file_id,checksum,mime_type,size_bytes';
const same=(a,b,fields)=>!!a&&!!b&&fields.every(key=>a[key]===b[key]);

// Object UUIDs are generated before upload. They are independent of photo row IDs.
// Use the exact associated path, restricted to this vehicle's canonical namespace.
export function validUploadPath(path,vehicle){
  if(typeof path!=='string'||!UUID.test(vehicle||''))return false;
  const parts=path.split('/');
  return parts.length===2&&parts[0]===vehicle&&/^[0-9a-f-]{36}\.webp$/.test(parts[1])&&UUID.test(parts[1].slice(0,-5));
}

export async function publicVehicleImage(req,{publicClient,admin,drive,driveReady,root,headers,variant,onDriveFailure}){
  const reply=(status,error=unavailable)=>new Response(JSON.stringify({error}),{status,headers});
  const timings=[];
  const timed=async(name,work)=>{const start=Date.now();try{return await work();}finally{timings.push(name+';dur='+Math.max(0,Date.now()-start));}};
  try{
    const params=new URL(req.url).searchParams,ids=params.getAll('public_vehicle');
    if(!['GET','HEAD'].includes(req.method)||ids.length!==1||!UUID.test(ids[0])||[...params.keys()].some(key=>!['public_vehicle','width'].includes(key))||params.getAll('width').length>1||(params.has('width')&&!['400','800','1280'].includes(params.get('width'))))
      return reply(400,'Invalid public vehicle image request.');
    const id=ids[0].toLowerCase();
    const readCar=async()=>checked(await publicClient.from('vehicles').select('id,plate,publication').eq('id',id).eq('publication','published').maybeSingle());
    const readPhoto=async()=>checked(await publicClient.from('vehicle_photos').select(photoFields).eq('vehicle_id',id).order('position').order('id').limit(1).maybeSingle());
    // Both reads use the anonymous client's RLS. No object access starts before
    // both identities are checked; independent network round trips can overlap.
    const [car,photo]=await timed('inventory',()=>Promise.all([readCar(),readPhoto()]));
    if(!car||car.id!==id||car.publication!=='published')return reply(404);
    if(!photo||!UUID.test(photo.id||'')||photo.vehicle_id!==id)return reply(404);
    let bytes=null,mime,link=null;
    const readLink=async()=>checked(await admin.from('vehicle_drive_photos').select(linkFields).eq('photo_id',photo.id).eq('vehicle_id',id).maybeSingle());
    if(photo.source==='upload'){
      if(!validUploadPath(photo.path,id))return reply(404);
      mime='image/webp';
      if(req.method==='GET'){
        const result=await publicClient.storage.from('vehicle-photos').download(photo.path);
        if(result.error||!result.data||result.data.size<1||result.data.size>3145728)return reply(404);
        bytes=new Uint8Array(await result.data.arrayBuffer());
        if(bytes.length!==result.data.size||imageType(bytes)!==mime)return reply(404);
      }
    }else if(photo.source==='drive'){
      if(photo.path!==id+'/'+photo.id+'.drive')return reply(404);
      if(!driveReady())return reply(503);
      link=await timed('link',readLink);
      if(!link||link.photo_id!==photo.id||link.vehicle_id!==id||!FILE_ID.test(link.folder_id||'')||!FILE_ID.test(link.file_id||'')||
        !/^[a-f0-9]{32}$/.test(link.checksum||'')||!MIME.has(link.mime_type)||!Number.isInteger(link.size_bytes)||link.size_bytes<1||link.size_bytes>MAX_BYTES)return reply(404);
      try {
      const [folder,meta]=await timed('drive_metadata',()=>Promise.all([drive.metadata(link.folder_id),drive.metadata(link.file_id)]));
      if(folder.id!==link.folder_id)throw Error(unavailable);
      checkFolder(folder,root,car.plate);
      if(meta.id!==link.file_id||!validPhoto(meta,link.folder_id)||meta.md5Checksum!==link.checksum||meta.mimeType!==link.mime_type||Number(meta.size)!==link.size_bytes)throw Error(unavailable);
      mime=link.mime_type;
      if(req.method==='GET'){
        const load=async()=>{const data=await drive.image(link.file_id,link.checksum,mime);if(data.length!==link.size_bytes||imageType(data)!==mime)throw Error(unavailable);return data;};
        if(variant&&req.headers.get('Accept')?.includes('image/webp')){
          const result=await timed('image',()=>variant({key:id+':'+photo.id+':'+link.file_id+':'+link.checksum,width:params.has('width')?Number(params.get('width')):'original',mime,load}));bytes=result.bytes;mime=result.mime;
        }else bytes=await timed('image',load);
      }
      } catch {
        try { await onDriveFailure?.(id,photo.id); } catch {}
        return reply(404);
      }
    }else return reply(404);
    // Do not serve a former first photo or a replaced link after any awaited read.
    const [currentPhoto,currentLink]=await timed('relations',()=>Promise.all([readPhoto(),link?readLink():null]));
    if(!same(photo,currentPhoto,photoFields.split(',')))return reply(404);
    if(link&&!same(link,currentLink,linkFields.split(',')))return reply(404);
    // Publication is checked last, even when other checks overlap.
    const latest=await timed('publication',readCar);
    if(!same(car,latest,['id','plate','publication']))return reply(404);
    return new Response(bytes,{headers:{...headers,'Server-Timing':timings.join(', '),'Vary':'Origin, Accept','Content-Type':mime,'X-E2-Public-Image':'v2','X-Content-Type-Options':'nosniff','Content-Disposition':'inline','Referrer-Policy':'no-referrer'}});
  }catch{
    // Public responses never reflect SDK errors, Drive IDs, credentials or URLs.
    return reply(404);
  }
}
