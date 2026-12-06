// Offline metadata preflight only. No network, Storage, credentials or execution API.
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
export const TEST_PROJECT='ewtcepvcnmiyzzunaaxv';
export const CONTROL_GROUPS=['registered_customer','ordinary','aira','sales_owner','assigned_admin','revoked_staff','previous_admin','unrelated_same_bucket'];
const stages=['review','purge_prerequisites','reopen_prerequisites'];
const kinds=['traffic_paused','broker_before','link_inventory','origin_block','old_paths_retired','provider_ack','old_link_checks','broker_after','rollback_closed'];
const families=['authenticated','signed','transformed'];
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const sha=/^[a-f0-9]{64}$/;
const digest=s=>createHash('sha256').update(s).digest('hex');
const canonical=v=>Array.isArray(v)?'['+v.map(canonical).join(',')+']':v&&typeof v==='object'?'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}':JSON.stringify(v);
const plain=v=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&Object.getPrototypeOf(v)===Object.prototype;
const exact=(v,keys)=>plain(v)&&Object.keys(v).sort().join(',')===[...keys].sort().join(',');
const positive=v=>Number.isSafeInteger(v)&&v>0;
const time=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
const hash=v=>typeof v==='string'&&sha.test(v)&&v!=='0'.repeat(64);
const setEqual=(a,b)=>Array.isArray(a)&&a.length===b.length&&a.length===new Set(a).size&&a.every(v=>typeof v==='string'&&b.includes(v));
export function manifestDigest(plan){
 const m=plan.manifest;
 return digest(canonical({project_ref:plan.project_ref,revision:m.revision,snapshot_at:m.snapshot_at,files:m.files.map(f=>({...f,link_families:[...f.link_families].sort()})).sort((a,b)=>a.file_id.localeCompare(b.file_id))}));
}
export function verifyAttachmentCachePlan(plan){
 const errors=[];const require=(yes,code)=>{if(!yes)errors.push(code)};
 const result=()=>({plan_structure:errors.length?'INVALID':'VALID',requested_stage:stages.includes(plan?.stage)?plan.stage:'unsupported',prerequisite_records:errors.length?'INCOMPLETE_OR_INVALID':'STRUCTURALLY_PRESENT_ONLY',provider_evidence:'UNVERIFIED',historical_cdn_invalidation:'UNVERIFIED',execution_allowed:false,release_decision:'NO-GO',errors});
 require(exact(plan,['schema_version','purpose','project_ref','stage','manifest','evidence']),'plan_fields');
 if(errors.length)return result();
 require(plan.schema_version===1&&plan.purpose==='synthetic_metadata_preflight','synthetic_schema_required');
 require(plan.project_ref===TEST_PROJECT,'test_project_binding');require(stages.includes(plan.stage),'stage');
 const m=plan.manifest;
 require(exact(m,['revision','snapshot_at','scope_hash','files']),'manifest_fields');
 if(errors.length)return result();
 require(positive(m.revision),'manifest_revision');require(time(m.snapshot_at),'manifest_snapshot');require(hash(m.scope_hash),'manifest_hash_format');
 require(Array.isArray(m.files)&&m.files.length>0&&m.files.length<=50,'bounded_nonempty_scope');
 require(Array.isArray(plan.evidence)&&plan.evidence.length<=16,'bounded_evidence');
 if(errors.length)return result();
 const ids=new Set(),paths=new Set();
 m.files.forEach((f,i)=>{
  const at='file_'+i+'_';
  require(exact(f,['file_id','parent_id','parent_revision','bucket','path','source','state','retention','byte_size','mime_type','sha256','link_families']),at+'fields');
  if(!plain(f))return;
  require(uuid.test(f.file_id||'')&&uuid.test(f.parent_id||'')&&positive(f.parent_revision),at+'identity_revision');
  require(!ids.has(f.file_id),at+'duplicate_id');ids.add(f.file_id);
  require(['sales_assisted','ordinary','aira','registered_customer'].includes(f.source),at+'source');
  require(f.bucket===(f.source==='registered_customer'?'loan-documents':'intake-documents'),at+'bucket');
  require(f.path===f.parent_id+'/'+f.file_id,at+'path_binding');
  const key=f.bucket+'/'+f.path;require(!paths.has(key),at+'duplicate_path');paths.add(key);
  require(f.state==='ready',at+'ready_required');require(f.retention==='none',at+'retention_exception');
  require(positive(f.byte_size)&&f.byte_size<=10485760,at+'size');require(['application/pdf','image/jpeg','image/png'].includes(f.mime_type),at+'mime');require(hash(f.sha256),at+'hash');
  require(Array.isArray(f.link_families)&&f.link_families.length>0&&f.link_families.length<=3&&new Set(f.link_families).size===f.link_families.length&&f.link_families.every(v=>families.includes(v)),at+'known_link_families');
 });
 if(errors.length)return result();
 require(manifestDigest(plan)===m.scope_hash,'manifest_digest_mismatch');
 const allFamilies=[...new Set(m.files.flatMap(f=>f.link_families))];const records=new Map(),recordIds=new Set();
 plan.evidence.forEach((e,i)=>{
  const at='evidence_'+i+'_';
  require(exact(e,['kind','record_id','project_ref','manifest_revision','scope_hash','artifact_sha256','observed_at','targets','link_families','controls']),at+'fields');
  if(!plain(e))return;
  require(kinds.includes(e.kind)&&!records.has(e.kind),at+'kind_unique');
  require(uuid.test(e.record_id||'')&&!recordIds.has(e.record_id),at+'record_id_unique');recordIds.add(e.record_id);
  require(e.project_ref===plan.project_ref&&e.manifest_revision===m.revision&&e.scope_hash===m.scope_hash,at+'scope_revision_binding');
  require(hash(e.artifact_sha256),'evidence_artifact_hash');require(time(e.observed_at)&&e.observed_at>=m.snapshot_at,at+'timestamp');
  require(setEqual(e.targets,[...ids]),at+'exact_target_coverage');
  require(setEqual(e.link_families,['link_inventory','old_link_checks','old_paths_retired'].includes(e.kind)?allFamilies:[]),at+'link_coverage');
  require(setEqual(e.controls,['broker_before','broker_after'].includes(e.kind)?CONTROL_GROUPS:[]),at+'control_coverage');
  records.set(e.kind,e);
 });
 const requiresRetirement=allFamilies.some(v=>v==='signed'||v==='transformed');
 const before=['traffic_paused','broker_before','link_inventory','origin_block',...(requiresRetirement?['old_paths_retired']:[]),'rollback_closed'];
 const after=[...before,'provider_ack','old_link_checks','broker_after'];
 const needed=plan.stage==='purge_prerequisites'?before:plan.stage==='reopen_prerequisites'?after:[];
 for(const kind of needed)require(records.has(kind),'missing_'+kind);
 // Declared chronology is checked; the referenced artifacts are NOT fetched or authenticated.
 const order=[['traffic_paused','broker_before'],['broker_before','origin_block'],['link_inventory','origin_block'],['origin_block','provider_ack'],['rollback_closed','provider_ack'],['provider_ack','old_link_checks'],['old_link_checks','broker_after']];
 if(requiresRetirement)order.push(['origin_block','old_paths_retired'],['old_paths_retired','provider_ack']);
 for(const [a,b]of order)if(records.has(a)&&records.has(b))require(records.get(a).observed_at<=records.get(b).observed_at,'chronology_'+a+'_'+b);
 return result();
}
// JSON stdin only; closed fields reject document contents, URLs, tokens and flags.
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 let output;
 try{
  if(process.argv.length!==2)throw Error('arguments');
  let size=0;const chunks=[];
  for await(const chunk of process.stdin){size+=chunk.length;if(size>131072)throw Error('oversized');chunks.push(chunk)}
  output=verifyAttachmentCachePlan(JSON.parse(Buffer.concat(chunks).toString('utf8')));
 }catch{output={plan_structure:'INVALID',provider_evidence:'UNVERIFIED',historical_cdn_invalidation:'UNVERIFIED',execution_allowed:false,release_decision:'NO-GO',errors:['bounded_metadata_json_required']}}
 console.log(JSON.stringify(output));process.exitCode=output.plan_structure==='VALID'?0:1;
}
