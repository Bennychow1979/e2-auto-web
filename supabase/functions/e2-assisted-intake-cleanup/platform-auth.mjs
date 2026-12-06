// Shared release gate. Missing binding or opt-in always fails closed.
// No JWT minting, credential storage, scheduling, or platform-auth bypass.
import {createHandler} from './handler.mjs';
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const jwt=/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const capability=/^e2clean_[a-f0-9]{64}$/;
const refuse=(status)=>new Response(JSON.stringify({error:'Cleanup unavailable'}),{status,headers:{'Content-Type':'application/json','Cache-Control':'no-store'}});
export function createPlatformAuthenticatedHandler({enabled=false,projectUrl,expectedProjectRef,principal,authenticate,store,storage,now=()=>Date.now()/1000}){
 return async req=>{
  if(!enabled)return refuse(503);
  if(req.headers.has('Origin'))return refuse(403);
  if(req.method!=='POST')return refuse(405);
  // A dedicated non-business principal and exact project are server configuration.
  if(!/^[a-z0-9]{20}$/.test(expectedProjectRef||'')||projectUrl!=='https://'+expectedProjectRef+'.supabase.co'||!uuid.test(principal||'')||typeof authenticate!=='function')return refuse(503);
  const auth=req.headers.get('Authorization')||'',token=auth.startsWith('Bearer ')?auth.slice(7):'',dispatch=req.headers.get('X-E2-Cleanup-Dispatch')||'';
  if(token.length>8192||!jwt.test(token)||!capability.test(dispatch))return refuse(401);
  async function current(){
   // Adapter MUST cryptographically verify this exact token using the project's
   // supported Auth API/JWKS, then independently check live session, revocation,
   // principal allowlist and absence of business roles in a non-exposed registry.
   // Never implement this callback by decoding unverified JWT/user_metadata.
   const controller=new AbortController();let timer,v;
   try{v=await Promise.race([
    Promise.resolve().then(()=>authenticate(token,{signal:controller.signal})),
    new Promise((_,reject)=>{timer=setTimeout(()=>{controller.abort();reject(Error('Identity check timeout'))},5000)})
   ])}finally{clearTimeout(timer)}
   const t=now();
   return v?.sub===principal&&v.iss===projectUrl+'/auth/v1'&&v.aud==='authenticated'&&v.role==='e2_cleanup_worker_test'&&uuid.test(v.session_id||'')&&v.sessionActive===true&&v.workerEnabled===true&&v.hasBusinessRole===false&&Number.isFinite(v.iat)&&Number.isFinite(v.exp)&&v.iat<=t+30&&v.exp>t+10&&v.exp>v.iat&&v.exp-v.iat<=300;
  }
  try{if(!await current())return refuse(403);}catch{return refuse(503);}
  const check=async()=>{if(!await current())throw Error('Dispatch identity unavailable')};
  // Recheck before capability consumption, claim and each manifest/delete step.
  // If revoked after a delete, retain acknowledgements/receipts for reconciliation.
  const checkedStore={...store,
   claimDispatch:async(...args)=>{await check();return store.claimDispatch(...args)},
   claim:async(...args)=>{await check();return store.claim(...args)},
   files:async(...args)=>{await check();return store.files(...args)}
  };
  const checkedStorage={remove:async(...args)=>{await check();return storage.remove(...args)}};
  const headers=new Headers(req.headers);headers.set('Authorization','Bearer '+dispatch);headers.delete('X-E2-Cleanup-Dispatch');headers.delete('apikey');
  // Internal adaptation only after independent authentication. External traffic
  // must reach this wrapper with verify_jwt=true; no second legacy endpoint.
  return createHandler({store:checkedStore,storage:checkedStorage})(new Request(req,{headers}));
 };
}
