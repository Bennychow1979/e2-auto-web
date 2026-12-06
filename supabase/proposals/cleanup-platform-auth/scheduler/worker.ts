import {createClient} from 'https://esm.sh/@supabase/supabase-js@2.57.4';
import {createPlatformAuthenticatedHandler} from './gate.mjs';
import {claims,url,email,role} from './core.mjs';
if(Deno.env.get('SUPABASE_URL')!==url)throw Error('Exact test project required');
const admin=createClient(url,Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')||'',{auth:{persistSession:false,autoRefreshToken:false},global:{fetch:(input,init={})=>fetch(input,{...init,redirect:'error',cache:'no-store',signal:AbortSignal.timeout(15000)})}});
const rpc=async(name,args={})=>{const r=await admin.rpc(name,args);if(r.error)throw Error('Cleanup operation incomplete');return r.data};
const scope=async id=>{if(!await rpc('e2_test_cleanup_allowed',{target:id}))throw Error('Test scope unavailable')};
const args=j=>({target:j.id,token:j.lease});
Deno.serve(async req=>{
 try{
  const config=await rpc('e2_test_cleanup_context');
  const handler=createPlatformAuthenticatedHandler({enabled:config?.enabled===true,projectUrl:url,principal:config?.principal,
   authenticate:async token=>{
    const u=await admin.auth.getUser(token);if(u.error||u.data.user?.email!==email||u.data.user.role!==role)return null;
    const c=claims(token),live=await rpc('e2_cleanup_identity_control',{op:'check',payload:{user_id:u.data.user.id,session_id:c.session_id}}),current=await rpc('e2_test_cleanup_context');
    return {...c,sessionActive:live===true,workerEnabled:live===true&&current?.enabled===true,hasBusinessRole:live===true?false:true};
   },store:{
    claimDispatch:(dispatch,token)=>rpc('e2_claim_assisted_cleanup_dispatch',{dispatch,token}),
    claim:()=>rpc('e2_claim_assisted_cleanup'),
    files:async j=>{await scope(j.id);return rpc('e2_assisted_cleanup_files',args(j))},
    finishFile:(j,file_id)=>rpc('e2_finish_assisted_cleanup_file',{...args(j),file_id}),
    finish:(j,outcome)=>rpc('e2_finish_assisted_cleanup',{...args(j),outcome})
   },storage:{remove:async path=>{await scope(path.split('/')[0]);const r=await admin.storage.from('intake-documents').remove([path]);if(r.error)throw Error('Storage removal unconfirmed')}}});
  return await handler(req);
 }catch{return new Response(JSON.stringify({error:'Cleanup unavailable'}),{status:503,headers:{'Cache-Control':'no-store','Content-Type':'application/json'}})}
});
