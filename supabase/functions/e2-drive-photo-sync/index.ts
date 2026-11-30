import {createClient} from 'https://esm.sh/@supabase/supabase-js@2.57.4';
import {googleDrive} from '../e2-drive-photos/google.mjs';
import {createHandler} from './sync.mjs';
const db=createClient(Deno.env.get('SUPABASE_URL')||'',Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')||'',{auth:{persistSession:false,autoRefreshToken:false}});
let credentials=null;try{credentials=JSON.parse(Deno.env.get('E2_DRIVE_SERVICE_ACCOUNT_JSON')||'null');}catch{}
const checked=r=>{if(r.error)throw Error('Photo sync database operation failed');return r.data;};
Deno.serve(createHandler({drive:googleDrive(credentials),root:Deno.env.get('E2_DRIVE_ROOT_FOLDER_ID')||'1shtrbAggeUA8mc2lt8eBF4D8v-LFsqjx',
 store:{claim:async(target,lease,token)=>checked(await db.rpc('e2_claim_photo_sync',{target,lease,token})),
 finish:async(target,lease,outcome,items)=>checked(await db.rpc('e2_finish_photo_sync',{target,lease,outcome,items}))}}));

