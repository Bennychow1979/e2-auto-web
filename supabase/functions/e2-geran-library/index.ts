// Geran library worker: copies the "2. RC GERAN COPY" Drive folder into the
// private vehicle-gerans bucket and reads vehicle fields with AI.
// Callers: Submission Admin / Super Admin ("Sync now", after an upload) or the
// daily database dispatch (one-use token). Default off: E2_GERAN_LIBRARY_ENABLED.
import {createClient} from 'https://esm.sh/@supabase/supabase-js@2.57.4';
import {geranDrive} from './drive.mjs';
import {runSync,runRead,recognizeGeran} from './core.mjs';

const origins=new Set(['https://e2auto.my','https://bennychow1979.github.io']);
const url=Deno.env.get('SUPABASE_URL')||'',anon=Deno.env.get('SUPABASE_ANON_KEY')||'';
const options={auth:{persistSession:false,autoRefreshToken:false}};
const admin=createClient(url,Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')||'',options);
// Dedicated geran account only. The vehicle-photo account is never read here.
let credentials=null;try{credentials=JSON.parse(Deno.env.get('E2_GERAN_DRIVE_SERVICE_ACCOUNT_JSON')||'null')}catch{}
const drive=geranDrive(credentials),folder=Deno.env.get('E2_GERAN_DRIVE_FOLDER_ID')||'';
const apiKey=Deno.env.get('E2_GERAN_OPENAI_API_KEY')||Deno.env.get('E2_MILEAGE_OPENAI_API_KEY')||'';
const checked=(r:{error:unknown,data:unknown})=>{if(r.error)throw Error('Geran library could not finish. Try again.');return r.data as any};
const bucket=()=>admin.storage.from('vehicle-gerans');
const store={
  upsert:async(args:object)=>checked(await admin.rpc('e2_geran_drive_upsert',args)),
  put:async(path:string,bytes:Uint8Array,mime:string)=>checked(await bucket().upload(path,new Blob([bytes],{type:mime}),{contentType:mime,upsert:true})),
  stored:async(args:object)=>checked(await admin.rpc('e2_geran_drive_stored',args)),
  seen:async(ids:string[])=>checked(await admin.rpc('e2_geran_drive_seen',{p_ids:ids})),
  claim:async(limit:number)=>checked(await admin.rpc('e2_geran_claim_read',{p_limit:limit})),
  get:async(path:string)=>new Uint8Array(await (checked(await bucket().download(path)) as Blob).arrayBuffer()),
  finish:async(args:object)=>checked(await admin.rpc('e2_geran_finish_read',args)),
  mark:async(note:string,complete:boolean)=>checked(await admin.rpc('e2_geran_sync_mark',{p_note:note,p_complete:complete})),
};

Deno.serve(async req=>{
  const origin=req.headers.get('Origin')||'';
  const headers:Record<string,string>={'Content-Type':'application/json','Cache-Control':'no-store','Vary':'Origin',
    'Access-Control-Allow-Headers':'authorization, x-client-info, apikey, content-type','Access-Control-Allow-Methods':'POST, OPTIONS',
    ...(origins.has(origin)?{'Access-Control-Allow-Origin':origin}:{})};
  const reply=(status:number,body:unknown)=>new Response(JSON.stringify(body),{status,headers});
  if(origin&&!origins.has(origin))return reply(403,{error:'Origin not allowed'});
  if(req.method==='OPTIONS')return new Response(null,{status:204,headers});
  if(req.method!=='POST')return reply(405,{error:'Use POST'});
  try{
    const raw=await req.text();if(raw.length>500)return reply(413,{error:'Request too large'});
    const body=JSON.parse(raw||'{}');
    const auth=req.headers.get('Authorization')||'';
    if(!auth.startsWith('Bearer '))return reply(401,{error:'Sign in with a Submission Admin account.'});
    if(Deno.env.get('E2_GERAN_LIBRARY_ENABLED')!=='true')return reply(503,{error:'Geran library sync is not switched on yet.'});
    let scheduled=false;
    if(body.action==='scheduled'){
      if(origin||!/^Bearer e2geran_[a-f0-9]{64}$/.test(auth)||!/^[a-f0-9-]{36}$/.test(body.dispatch_id||''))return reply(403,{error:'Invalid scheduled request.'});
      if(!checked(await admin.rpc('e2_claim_geran_dispatch',{dispatch:body.dispatch_id,token:auth.slice(7)})))return reply(403,{error:'Scheduled request expired or already used.'});
      scheduled=true;
    }else{
      if(!['sync','read'].includes(body.action))return reply(400,{error:'Unknown action'});
      const user=await createClient(url,anon,options).auth.getUser(auth.slice(7));
      const id=user.data?.user?.id;if(user.error||!id)return reply(401,{error:'Sign in with a Submission Admin account.'});
      const staff=checked(await admin.from('staff_memberships').select('role,active').eq('user_id',id).maybeSingle());
      if(!staff?.active||!['super_admin','office_admin'].includes(staff.role))return reply(403,{error:'Submission Admin access required.'});
    }
    const output:Record<string,unknown>={};
    if(scheduled||body.action==='sync'){
      try{output.sync=await runSync({drive,store,folder,maxCopies:scheduled?40:15});await store.mark('ok',!(output.sync as any).remaining);}
      catch(e){output.sync={error:e instanceof Error?e.message:'Drive sync failed.'};await store.mark(String((output.sync as any).error),false).catch(()=>{});}
    }
    // Without an API key nothing is claimed, so no budget is reserved for failures.
    output.read=apiKey?await runRead({store,recognize:(bytes:Uint8Array,mime:string)=>recognizeGeran(bytes,mime,{apiKey}),limit:scheduled?10:5}):{skipped:'AI reading is not configured yet.'};
    // Counts only: no vehicle or file details in scheduled HTTP logs.
    return reply(200,scheduled?{recorded:true}:output);
  }catch(error){
    return reply(400,{error:error instanceof Error?error.message:'Geran library could not finish. Try again.'});
  }
});
