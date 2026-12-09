// Read-only Drive client for the dedicated geran service account
// (secret E2_GERAN_DRIVE_SERVICE_ACCOUNT_JSON). Separate from the vehicle-photo
// account on purpose: neither account can see the other's folder.
import {createHash} from 'node:crypto';
const FILE_ID=/^[A-Za-z0-9_-]{10,200}$/;
const b64=bytes=>btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
export function geranDrive(credentials,fetcher=fetch) {
  let cached=null;
  async function token() {
    if(cached&&cached.until>Date.now()+60000)return cached.token;
    if(!credentials?.client_email||!credentials?.private_key)throw Error('Geran Drive account is not connected yet.');
    const now=Math.floor(Date.now()/1000),enc=new TextEncoder();
    const header=b64(enc.encode(JSON.stringify({alg:'RS256',typ:'JWT'})));
    const payload=b64(enc.encode(JSON.stringify({iss:credentials.client_email,scope:'https://www.googleapis.com/auth/drive.readonly',aud:'https://oauth2.googleapis.com/token',iat:now,exp:now+3600})));
    const pem=credentials.private_key.replace(/-----[^-]+-----|\s/g,'');
    const key=await crypto.subtle.importKey('pkcs8',Uint8Array.from(atob(pem),c=>c.charCodeAt(0)),{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['sign']);
    const input=header+'.'+payload,sig=await crypto.subtle.sign('RSASSA-PKCS1-v1_5',key,enc.encode(input));
    const response=await fetcher('https://oauth2.googleapis.com/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},
      body:new URLSearchParams({grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',assertion:input+'.'+b64(sig)})});
    if(!response.ok){await response.body?.cancel();throw Error('Geran Drive access needs attention.');}
    const result=await response.json();
    if(!result.access_token)throw Error('Geran Drive access needs attention.');
    cached={token:result.access_token,until:Date.now()+Math.min(Number(result.expires_in)||3600,3600)*1000};
    return cached.token;
  }
  async function request(path,params) {
    const url=new URL('https://www.googleapis.com/drive/v3/'+path);
    for(const [k,v] of Object.entries({...params,supportsAllDrives:'true'}))url.searchParams.set(k,String(v));
    const response=await fetcher(url,{headers:{Authorization:'Bearer '+await token()},signal:AbortSignal.timeout(30000),redirect:'error'});
    if(!response.ok){await response.body?.cancel();throw Error('Geran folder is unavailable. Check it is shared with the geran account.');}
    return response;
  }
  return {
    // Complete listing or an error: a partial list must never label files deleted.
    async list(folder) {
      if(!FILE_ID.test(folder||''))throw Error('Geran folder is not configured.');
      const files=[];let pageToken='';
      do{
        const result=await (await request('files',{q:"'"+folder+"' in parents and trashed=false",pageSize:1000,orderBy:'name_natural',includeItemsFromAllDrives:'true',
          fields:'nextPageToken,incompleteSearch,files(id,name,mimeType,size,md5Checksum,modifiedTime,trashed,parents)',...(pageToken?{pageToken}:{})})).json();
        if(result.incompleteSearch)throw Error('Drive returned an incomplete folder. Try again.');
        files.push(...(result.files||[]).filter(f=>f.parents?.includes(folder)));pageToken=result.nextPageToken;
        if(files.length>5000)throw Error('Geran folder has more than 5000 files.');
      }while(pageToken);
      return files;
    },
    async download(id,checksum,size) {
      if(!FILE_ID.test(id)||!/^[a-f0-9]{32}$/.test(checksum))throw Error('Invalid geran file.');
      const response=await request('files/'+id,{alt:'media'});
      const reader=response.body.getReader(),chunks=[];let length=0;
      try{for(;;){const {done,value}=await reader.read();if(done)break;length+=value.length;if(length>10*1024*1024)throw Error('Geran exceeds 10 MB.');chunks.push(value)}}finally{await reader.cancel()}
      const bytes=new Uint8Array(length);let offset=0;for(const c of chunks){bytes.set(c,offset);offset+=c.length}
      if(length!==size||createHash('md5').update(bytes).digest('hex')!==checksum)throw Error('Geran changed while copying. Sync again.');
      return bytes;
    }
  };
}
