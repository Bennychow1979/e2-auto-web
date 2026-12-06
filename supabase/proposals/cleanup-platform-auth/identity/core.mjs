// Synthetic service identity lifecycle. No Storage/cleanup jobs or user-selected targets.
export const url='https://ewtcepvcnmiyzzunaaxv.supabase.co';
export const email='e2-cleanup-service@example.test',role='e2_cleanup_worker_test';
export function dataApiDenied(status,code){return status===401&&code==='22023'}
export function servicePassword(){return Array.from(crypto.getRandomValues(new Uint8Array(32)),b=>b.toString(16).padStart(2,'0')).join('')}
export function claims(token){return JSON.parse(atob(token.split('.')[1].replace(/-/g,'+').replace(/_/g,'/')))}
export function createCredentialHandler({getUser,createUser,updateUser,signOut,signIn,control:rawControl,probe,isolation,randomPassword}){
 const reply=(s,b)=>new Response(JSON.stringify(b),{status:s,headers:{'Cache-Control':'no-store','Content-Type':'application/json'}});
 const must=(r)=>{if(r.error)throw Error('Identity operation incomplete');return r.data};
 return async req=>{
  if(req.headers.has('Origin'))return reply(403,{error:'Server test only'});
  if(req.method!=='POST')return reply(405,{error:'POST required'});
  const token=(req.headers.get('Authorization')||'').replace(/^Bearer /,'');
  let activeToken,createdUser,authorized=false,locked=false;const lease=crypto.randomUUID();
  const control=(op,p={})=>rawControl(op,{...p,_lease:lease});
  try{
   const owner=must(await getUser(token)).user;
   if(owner?.email!=='e2-fixture-owner@example.test'||!await control('admin',{user_id:owner.id,session_id:claims(token).session_id}))return reply(403,{error:'Unavailable'});
   authorized=true;
   const reader=req.body?.getReader();if(!reader)return reply(400,{error:'Invalid request'});
   let raw='',size=0;for(;;){const{done,value}=await reader.read();if(done)break;size+=value.length;if(size>128){await reader.cancel();return reply(413,{error:'Invalid request'})}raw+=new TextDecoder().decode(value)}
   const body=JSON.parse(raw);if(Object.keys(body).join()!=='operation'||!['provision','verify','rotate','revoke','reenroll'].includes(body.operation))return reply(400,{error:'Invalid request'});
   if(!await control('acquire'))return reply(409,{error:'Credential operation busy'});locked=true;
   let state=await control('read');
   if(body.operation==='provision'){
    if(state)return reply(409,{error:'Identity already exists'});
    const password=randomPassword();
    createdUser=must(await createUser({email,password,email_confirm:true,role})).user;
    if(createdUser.email!==email||createdUser.role!==role)throw Error('Unexpected service identity');
    await control('provision',{user_id:createdUser.id,password});createdUser=null;
    return reply(200,{provisioned:true,enabled:false});
   }
   if(!state)return reply(409,{error:'Identity not provisioned'});
   if(body.operation==='revoke'){
    await control('revoke');must(await updateUser(state.user_id,{ban_duration:'876000h'}));
    const attempt=await signIn({email,password:state.password});
    if(!attempt.error){if(attempt.data?.session?.access_token)await signOut(attempt.data.session.access_token);return reply(422,{revoked:true,enabled:false,loginDenied:false})}
    return reply(200,{revoked:true,enabled:false,loginDenied:true});
   }
   if(body.operation==='reenroll'){
    if(state.phase==='revoked'){await control('stage_reenroll',{password:randomPassword()});state=await control('read')}
    if(state.phase!=='rotating'||!state.re_enrolling)return reply(409,{error:'Re-enrollment not staged'});
    must(await updateUser(state.user_id,{password:state.password,ban_duration:'none'}));await control('commit_rotation');
    return reply(200,{reenrolled:true,enabled:false});
   }
   if(state.phase==='revoked')return reply(409,{error:'Identity revoked'});
   const login=async password=>{
    const s=must(await signIn({email,password})).session;
    if(!s?.access_token)throw Error('No service session');
    const u=must(await getUser(s.access_token)).user;
    if(u.id!==state.user_id||u.role!==role||u.email!==email)throw Error('Wrong service identity');
    return s.access_token;
   };
   const checks=[];let priorToken,oldPassword;
   if(body.operation==='rotate'){
    if(state.phase==='ready'){
     oldPassword=state.password;priorToken=await login(oldPassword);
     await control('allow_probe',{session_id:claims(priorToken).session_id});
     checks.push({name:'old identity valid before rotation',pass:(await probe(priorToken))===200});
     await control('stage_rotation',{password:randomPassword()});
    }
    // A failed Auth update is retried with the same encrypted pending password.
    state=await control('read');if(state.phase!=='rotating')throw Error('Rotation not staged');
    must(await updateUser(state.user_id,{password:state.password}));await control('commit_rotation');
    state=await control('read');
    if(oldPassword)checks.push({name:'old password refused',pass:!!(await signIn({email,password:oldPassword})).error});
   }
   activeToken=await login(state.password);
   checks.push(...await isolation(activeToken));
   const c=claims(activeToken);checks.push({name:'dedicated role and five-minute JWT',pass:c.role===role&&c.exp-c.iat<=300&&c.exp>Date.now()/1000});
   await control('allow_probe',{session_id:c.session_id});
   checks.push({name:'real platform JWT and live service lease accepted',pass:(await probe(activeToken))===200});
   if(priorToken)checks.push({name:'previous session cannot use rotated identity',pass:[401,403].includes(await probe(priorToken))});
   await control('disable');
   checks.push({name:'disabled lease rejects same JWT',pass:[401,403].includes(await probe(activeToken))});
   must(await signOut(activeToken));activeToken=null;
   const pass=checks.every(c=>c.pass);return reply(pass?200:422,{pass,checks,enabled:false});
  }catch{
   // Revoke authorization before any error response; preserve pending Vault
   // material for recovery if password update/commit had an uncertain outcome.
   if(authorized&&locked)try{await control('disable')}catch{}
   if(createdUser)try{await updateUser(createdUser.id,{ban_duration:'876000h'})}catch{}
   return reply(503,{error:'Identity operation incomplete; inspect phase before retry'});
  }finally{if(activeToken)try{await signOut(activeToken)}catch{};if(locked)try{await control('release')}catch{}}
 };
}
