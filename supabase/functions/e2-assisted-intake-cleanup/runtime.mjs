import {createPlatformAuthenticatedHandler} from './platform-auth.mjs';
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const deny=()=>new Response(JSON.stringify({error:'Cleanup unavailable'}),{status:503,headers:{'Cache-Control':'no-store','Content-Type':'application/json'}});
function decodeVerified(token){
 const encoded=token.split('.')[1].replace(/-/g,'+').replace(/_/g,'/');
 return JSON.parse(atob(encoded));
}
// No fallback project, identity, service key, legacy authentication or direct paths.
export function createCleanupRuntime({env,createAdmin,now}){
 const ref=env('E2_CLEANUP_PROJECT_REF'),url=env('SUPABASE_URL');
 if(env('E2_CLEANUP_ENABLED')!=='true'||!/^[a-z0-9]{20}$/.test(ref||'')||url!=='https://'+ref+'.supabase.co'||!env('SUPABASE_SERVICE_ROLE_KEY'))return async()=>deny();
 let admin;
 try{admin=createAdmin(url,env('SUPABASE_SERVICE_ROLE_KEY'))}catch{return async()=>deny()}
 const rpc=async(name,args={})=>{const r=await admin.rpc(name,args);if(r.error)throw Error('Cleanup operation incomplete');return r.data};
 const context=async()=>{
  const c=await rpc('e2_cleanup_context');
  if(c?.project_ref!==ref||c.enabled!==true||!uuid.test(c.principal||'')||c.role!=='e2_cleanup_worker_test')throw Error('Cleanup binding unavailable');
  return c;
 };
 const scope=async id=>{if(!uuid.test(id)||await rpc('e2_cleanup_allowed',{target:id})!==true)throw Error('Cleanup scope unavailable')};
 const args=j=>({target:j.id,token:j.lease});
 return async req=>{
  if(req.headers.has('Origin'))return new Response(null,{status:403,headers:{'Cache-Control':'no-store'}});
  if(req.method!=='POST')return new Response(null,{status:405,headers:{'Cache-Control':'no-store'}});
  try{
   const configured=await context();
   return await createPlatformAuthenticatedHandler({enabled:true,projectUrl:url,expectedProjectRef:ref,principal:configured.principal,now,
    authenticate:async token=>{
     // Verify exact token through Auth before examining any decoded claim.
     const u=await admin.auth.getUser(token);
     if(u.error||u.data?.user?.id!==configured.principal||u.data.user.role!==configured.role)return null;
     const c=decodeVerified(token),current=await context();
     if(current.principal!==configured.principal||current.role!==configured.role)return null;
     const live=await rpc('e2_cleanup_identity_control',{op:'check',payload:{user_id:u.data.user.id,session_id:c.session_id}});
     return {...c,sessionActive:live===true,workerEnabled:live===true,hasBusinessRole:live===true?false:true};
    },
    store:{
     claimDispatch:(dispatch,token)=>rpc('e2_claim_assisted_cleanup_dispatch',{dispatch,token}),
     claim:()=>rpc('e2_claim_assisted_cleanup'),
     files:async j=>{await scope(j.id);return rpc('e2_assisted_cleanup_files',args(j))},
     finishFile:(j,file_id)=>rpc('e2_finish_assisted_cleanup_file',{...args(j),file_id}),
     finish:(j,outcome)=>rpc('e2_finish_assisted_cleanup',{...args(j),outcome})
    },
    storage:{remove:async path=>{await scope(path.split('/')[0]);const r=await admin.storage.from('intake-documents').remove([path]);if(r.error)throw Error('Storage removal unconfirmed')}}
   })(req);
  }catch{return deny()}
 };
}
