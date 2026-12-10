const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const types = new Set(['application/pdf', 'image/jpeg', 'image/png']);
const maximum = 10485760;
// Geran (车卡) library files: resolver allows Super Admin / Submission Admin only.
const buckets = Object.freeze({intake: 'intake-documents', loan: 'loan-documents', geran: 'vehicle-gerans'});
const safeHeaders = {
  'Cache-Control': 'private, no-store, max-age=0',
  'CDN-Cache-Control': 'no-store', 'Surrogate-Control': 'no-store',
  'Pragma': 'no-cache', 'Expires': '0',
  'Vary': 'Authorization, Origin', 'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; sandbox",
};

// No shared caller client, decision cache, signed URL, redirects or path proxy.
// Buffer the bounded file before the final permission check; never stream early.
export function createHandler({authenticate, resolve, read, origins = new Set()}) {
  return async request => {
    const origin = request.headers.get('Origin');
    const headers = {...safeHeaders};
    if (origin && origins.has(origin)) headers['Access-Control-Allow-Origin'] = origin;
    const reply = (status, error) => new Response(JSON.stringify({error}), {
      status, headers: {...headers, 'Content-Type': 'application/json'},
    });
    if (origin && !origins.has(origin)) return reply(403, 'Request unavailable');
    if (request.method === 'OPTIONS') return new Response(null, {status: 204, headers: {
      ...headers, 'Access-Control-Allow-Methods': 'POST',
      'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info, cache-control',
      'Access-Control-Max-Age': '0',
    }});
    if (request.method !== 'POST') return reply(405, 'Use POST');
    if (request.headers.has('Range')) return reply(400, 'Request unavailable');
    const authorization = request.headers.get('Authorization') || '';
    if (!/^Bearer [A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(authorization)) return reply(401, 'Sign in required');
    try {
      if (!await authenticate(authorization)) return reply(401, 'Sign in required');
      const reader = request.body?.getReader();
      if (!reader) return reply(400, 'Invalid request');
      let size = 0; const parts = [];
      for (;;) {
        const {done, value} = await reader.read(); if (done) break;
        size += value.byteLength;
        if (size > 256) {await reader.cancel(); return reply(413, 'Invalid request');}
        parts.push(value);
      }
      let body;
      try {body = JSON.parse(await new Blob(parts).text());} catch {return reply(400, 'Invalid request');}
      if (!body || Object.keys(body).sort().join() !== 'file_id,source' ||
          !Object.hasOwn(buckets, body.source) || !uuid.test(body.file_id)) return reply(400, 'Invalid request');
      const manifest = await resolve(authorization, body);
      if (!manifest) return reply(403, 'Document unavailable');
      const valid = m => m && m.id === body.file_id && uuid.test(m.parent_id) &&
        m.bucket === buckets[body.source] &&
        m.path === `${m.parent_id}/${body.file_id}` && types.has(m.mime_type) &&
        Number.isSafeInteger(m.byte_size) && m.byte_size > 0 && m.byte_size <= maximum;
      if (!valid(manifest)) return reply(503, 'Document unavailable');
      const blob = await read(manifest);
      if (!(blob instanceof Blob) || blob.size !== manifest.byte_size || blob.type !== manifest.mime_type) return reply(503, 'Document unavailable');
      // Auth/DB failure or changes while Storage was in flight discard all bytes.
      if (!await authenticate(authorization)) return reply(401, 'Sign in required');
      const current = await resolve(authorization, body);
      if (!valid(current) || ['id','parent_id','bucket','path','mime_type','byte_size'].some(k => current[k] !== manifest[k])) return reply(403, 'Document unavailable');
      const extension = {'application/pdf':'pdf','image/jpeg':'jpg','image/png':'png'}[manifest.mime_type];
      return new Response(blob, {status: 200, headers: {...headers,
        'Content-Type': manifest.mime_type, 'Content-Length': String(blob.size),
        'Content-Disposition': `attachment; filename="document.${extension}"`,
      }});
    } catch {
      // Never forward upstream bodies, URLs, tokens, error details or partial bytes.
      return reply(503, 'Document unavailable; try again');
    }
  };
}
