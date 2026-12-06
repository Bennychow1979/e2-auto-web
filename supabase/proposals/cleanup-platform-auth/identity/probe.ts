import {createClient} from 'https://esm.sh/@supabase/supabase-js@2.57.4';
import {claims,url,email,role} from './core.mjs';
if(Deno.env.get('SUPABASE_URL')!==url)throw Error('Exact test project required');
const admin=createClient(url,Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')||'',{auth:{persistSession:false,autoRefreshToken:false},global:{fetch:(input,init={})=>fetch(input,{...init,redirect:'error',cache:'no-store',signal:AbortSignal.timeout(10000)})}});
Deno.serve(async req=>{
 const reply=(status)=>new Response(JSON.stringify({accepted:status===200}),{status,headers:{'Cache-Control':'no-store','Content-Type':'application/json'}});
 if(req.headers.has('Origin')||req.method!=='POST')return reply(403);
 try{
  const token=(req.headers.get('Authorization')||'').replace(/^Bearer /,'');const r=await admin.auth.getUser(token);if(r.error||r.data.user?.email!==email||r.data.user.role!==role)return reply(403);
  const c=claims(token);if(c.aud!=='authenticated'||!Number.isFinite(c.iat)||!Number.isFinite(c.exp)||c.iss!==url+'/auth/v1'||c.role!==role||c.sub!==r.data.user.id||c.exp-c.iat>300||c.iat>Date.now()/1000+30||c.exp<=Date.now()/1000)return reply(403);
  const checked=await admin.rpc('e2_cleanup_identity_control',{op:'check',payload:{user_id:c.sub,session_id:c.session_id}});
  return reply(!checked.error&&checked.data===true?200:403);
 }catch{return reply(503)}
});
