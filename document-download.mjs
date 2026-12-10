const id = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const types = new Set(['application/pdf', 'image/jpeg', 'image/png']);
// SDK 2.57.4 Functions.invoke text-decodes PDF/images. Read the authenticated
// broker response as bytes instead; never fall back to a Storage or signed URL.
export async function downloadDocument(db, source, path) {
  const parts = typeof path === 'string' ? path.split('/') : [];
  if (!['intake','loan','geran'].includes(source) || parts.length !== 2 || !parts.every(p => id.test(p))) throw Error('Document unavailable.');
  const config = globalThis.E2_CONFIG;
  if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(config?.supabaseUrl || '') ||
      !/^sb_publishable_[A-Za-z0-9_-]+$/.test(config?.publishableKey || '')) throw Error('Document unavailable.');
  const session = await db.auth.getSession();
  const token = session.data?.session?.access_token;
  if (session.error || !token) throw Error('Sign in required.');
  const response = await fetch(config.supabaseUrl + '/functions/v1/e2-document-download', {
    method: 'POST', credentials: 'omit', cache: 'no-store', redirect: 'error',
    headers: {Authorization: 'Bearer ' + token, apikey: config.publishableKey,
      'Content-Type': 'application/json', 'Cache-Control': 'no-store'},
    body: JSON.stringify({source, file_id: parts[1]}),
  });
  if (response.status !== 200 || response.redirected ||
      !/(?:^|,)\s*no-store\s*(?:,|$)/i.test(response.headers.get('Cache-Control') || '')) throw Error('Document unavailable.');
  const mime = response.headers.get('Content-Type')?.split(';')[0].trim();
  if (!types.has(mime)) throw Error('Document unavailable.');
  const blob = await response.blob();
  if (!blob.size || blob.size > 10485760 || blob.type !== mime) throw Error('Document unavailable.');
  return blob;
}
