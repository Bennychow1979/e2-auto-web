import {createClient} from 'https://esm.sh/@supabase/supabase-js@2.57.4';
import {createCredentialHandler,url,servicePassword,dataApiDenied} from './core.mjs';
if(Deno.env.get('SUPABASE_URL')!==url)throw Error('Exact test project required');
const key=Deno.env.get('SUPABASE_ANON_KEY')||'';
const boundedFetch=(input,init={})=>fetch(input,{...init,cache:'no-store',redirect:'error',signal:AbortSignal.timeout(15000)});
const options={auth:{persistSession:false,autoRefreshToken:false},global:{fetch:boundedFetch}};
const admin=createClient(url,Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')||'',options);
const control=async(op,payload={})=>{const r=await admin.rpc('e2_cleanup_identity_control',{op,payload});if(r.error)throw Error('Credential state unavailable');return r.data};
Deno.serve(createCredentialHandler({
 getUser:t=>admin.auth.getUser(t),createUser:a=>admin.auth.admin.createUser(a),updateUser:(id,a)=>admin.auth.admin.updateUserById(id,a),signOut:t=>admin.auth.admin.signOut(t,'global'),
 isolation:async t=>{
  const r=await boundedFetch(url+'/rest/v1/vehicles?select=id&limit=0',{headers:{Authorization:'Bearer '+t,apikey:key}});
  const b=await r.json();return [{name:'service JWT has no Data API database role',pass:dataApiDenied(r.status,b.code),status:r.status,code:typeof b.code==='string'&&/^[A-Z0-9]{5,12}$/.test(b.code)?b.code:'unclassified'}];
 },
 signIn:a=>createClient(url,key,options).auth.signInWithPassword(a),control,
 probe:async t=>(await boundedFetch(url+'/functions/v1/e2-cleanup-identity-test',{method:'POST',headers:{Authorization:'Bearer '+t,apikey:key,'Content-Type':'application/json'},body:'{}'})).status,
 randomPassword:servicePassword
}));
