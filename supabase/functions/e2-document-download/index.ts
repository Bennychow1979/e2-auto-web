import {createClient} from 'https://esm.sh/@supabase/supabase-js@2.57.4';
import {createHandler} from './handler.mjs';

const url = Deno.env.get('SUPABASE_URL') || '';
const key = Deno.env.get('SUPABASE_ANON_KEY') || '';
const secret = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
const origins = new Set((Deno.env.get('E2_DOCUMENT_ALLOWED_ORIGINS') || '').split(',').filter(Boolean));
for (const origin of origins) if (new URL(origin).protocol !== 'https:' || new URL(origin).origin !== origin) throw Error('Exact HTTPS origins required');
const boundedFetch = (input: RequestInfo | URL, init: RequestInit = {}) => fetch(input, {...init, cache: 'no-store', redirect: 'error',
  signal: AbortSignal.any(init.signal ? [init.signal, AbortSignal.timeout(15000)] : [AbortSignal.timeout(15000)])});
const options = {auth: {persistSession: false, autoRefreshToken: false}, global: {fetch: boundedFetch}};
// Only this server module can access the privileged key. Not imported by the UI.
const admin = createClient(url, secret, options);
const caller = (authorization: string) => createClient(url, key, {...options, global: {...options.global, headers: {Authorization: authorization}}});
const handler = createHandler({origins,
  authenticate: async (authorization: string) => {
    const result = await admin.auth.getUser(authorization.slice(7));
    return !result.error && !!result.data.user && !result.data.user.is_anonymous;
  },
  resolve: async (authorization: string, {source, file_id}: {source: string; file_id: string}) => {
    const result = await caller(authorization).rpc('e2_resolve_document_download', {source_kind: source, file_id});
    if (result.error) throw Error('Authorization unavailable');
    return result.data;
  },
  read: async (manifest: {bucket: string; path: string}) => {
    const result = await admin.storage.from(manifest.bucket).download(manifest.path);
    if (result.error) throw Error('Storage unavailable');
    return result.data;
  },
});
// Deliberately default off. Enabling requires independent hosted boundary/cache tests.
Deno.serve(request => Deno.env.get('E2_DOCUMENT_DOWNLOAD_ENABLED') === 'true'
  ? handler(request)
  : new Response('Unavailable', {status: 503, headers: {'Cache-Control':'no-store','CDN-Cache-Control':'no-store'}}));
