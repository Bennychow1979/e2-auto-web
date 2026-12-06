import {createClient} from 'https://esm.sh/@supabase/supabase-js@2.57.4';
import {createCleanupRuntime} from './runtime.mjs';
// Explicit per-environment binding and opt-in; no client asset or default target.
Deno.serve(createCleanupRuntime({
 env:name=>Deno.env.get(name),
 createAdmin:(url,key)=>createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false},global:{
  fetch:(input,init={})=>fetch(input,{...init,redirect:'error',cache:'no-store',signal:AbortSignal.timeout(15000)})
 }})
}));
