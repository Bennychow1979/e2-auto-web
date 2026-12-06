import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {verifyAttachmentCachePlan as verify,manifestDigest,TEST_PROJECT,CONTROL_GROUPS} from './attachment-cache-plan-verify.mjs';
const id=n=>'99999999-9999-4999-8999-'+String(n).padStart(12,'0');
const hash=s=>createHash('sha256').update(s).digest('hex');
const ts=n=>'2026-12-06T00:'+String(n).padStart(2,'0')+':00.000Z';
function fixture(stage='reopen_prerequisites',signed=false){
 const p={schema_version:1,purpose:'synthetic_metadata_preflight',project_ref:TEST_PROJECT,stage,manifest:{revision:3,snapshot_at:ts(0),scope_hash:'',files:['sales_assisted','ordinary','aira','registered_customer'].map((source,i)=>({file_id:id(i+1),parent_id:id(i+11),parent_revision:2,bucket:source==='registered_customer'?'loan-documents':'intake-documents',path:id(i+11)+'/'+id(i+1),source,state:'ready',retention:'none',byte_size:100+i,mime_type:'application/pdf',sha256:hash('FICTIONAL METADATA '+i),link_families:signed?['authenticated','signed']:['authenticated']}))},evidence:[]};
 p.manifest.scope_hash=manifestDigest(p);
 const sequence=['traffic_paused','broker_before','link_inventory','origin_block',...(signed?['old_paths_retired']:[]),'rollback_closed',...(stage==='reopen_prerequisites'?['provider_ack','old_link_checks','broker_after']:[])];
 if(stage!=='review')p.evidence=sequence.map((kind,i)=>({kind,record_id:id(i+101),project_ref:TEST_PROJECT,manifest_revision:p.manifest.revision,scope_hash:p.manifest.scope_hash,artifact_sha256:hash('FICTIONAL EVIDENCE REFERENCE '+kind),observed_at:ts(i+1),targets:p.manifest.files.map(f=>f.file_id),link_families:['link_inventory','old_link_checks','old_paths_retired'].includes(kind)?(signed?['authenticated','signed']:['authenticated']):[],controls:['broker_before','broker_after'].includes(kind)?[...CONTROL_GROUPS]:[]}));
 return p;
}
function rejected(change,stage='reopen_prerequisites',signed=false){const p=fixture(stage,signed);change(p);const r=verify(p);assert.equal(r.plan_structure,'INVALID');assert.equal(r.release_decision,'NO-GO');assert.equal(r.execution_allowed,false);return r}
for(const stage of ['review','purge_prerequisites','reopen_prerequisites'])test('structural '+stage+' never proves provider invalidation or release',()=>{
 const r=verify(fixture(stage));assert.equal(r.plan_structure,'VALID');assert.equal(r.prerequisite_records,'STRUCTURALLY_PRESENT_ONLY');assert.equal(r.provider_evidence,'UNVERIFIED');assert.equal(r.historical_cdn_invalidation,'UNVERIFIED');assert.equal(r.execution_allowed,false);assert.equal(r.release_decision,'NO-GO');
});
test('manifest hashing is canonical without ignoring revisions or file changes',()=>{
 const p=fixture('review'),h=p.manifest.scope_hash;p.manifest.files.reverse();assert.equal(manifestDigest(p),h);p.manifest.revision++;assert.notEqual(manifestDigest(p),h);assert.equal(verify(p).plan_structure,'INVALID');
});
const invalid=[
 ['wrong project',p=>p.project_ref='abcdefghijklmnopqrst'],['unknown source',p=>p.manifest.files[0].source='unknown'],
 ['cross bucket',p=>p.manifest.files[0].bucket='vehicle-photos'],['duplicate identifier',p=>p.manifest.files.push({...p.manifest.files[0]})],
 ['conflicting path',p=>p.manifest.files[1].path=p.manifest.files[0].path],['incomplete upload',p=>p.manifest.files[0].state='uploading'],
 ['removing file',p=>p.manifest.files[0].state='removing'],['retention hold',p=>p.manifest.files[0].retention='hold'],
 ['unknown retention',p=>p.manifest.files[0].retention='unknown'],['missing byte hash',p=>delete p.manifest.files[0].sha256],
 ['zero revision',p=>p.manifest.files[0].parent_revision=0],['empty scope',p=>p.manifest.files=[]],
 ['manifest changed after evidence',p=>p.manifest.files[0].byte_size++],['missing scope hash',p=>p.manifest.scope_hash=''],
 ['unknown link family',p=>p.manifest.files[0].link_families=['unknown']],['document payload forbidden',p=>p.manifest.files[0].document_bytes='FICTIONAL REJECTED INPUT'],
 ['URL field forbidden',p=>p.manifest.files[0].url='FICTIONAL REJECTED FIELD'],['token field forbidden',p=>p.token='FICTIONAL REJECTED FIELD'],
 ['boolean provider assertion',p=>p.provider_passed=true],['boolean evidence',p=>p.evidence=[true]],
 ['stale evidence revision',p=>p.evidence[0].manifest_revision=2],['wrong evidence project',p=>p.evidence[0].project_ref='abcdefghijklmnopqrst'],
 ['wrong evidence scope',p=>p.evidence[0].scope_hash=hash('OTHER FICTIONAL SCOPE')],['missing evidence artifact hash',p=>delete p.evidence[0].artifact_sha256],
 ['incomplete target coverage',p=>p.evidence[0].targets.pop()],['combined target labels are not individual coverage',p=>p.evidence[0].targets=[p.evidence[0].targets.join(',')]],
 ['combined control labels are not individual coverage',p=>{const e=p.evidence.find(x=>x.kind==='broker_after');e.controls=[e.controls.join(',')]}],
 ['duplicate evidence identity',p=>p.evidence[1].record_id=p.evidence[0].record_id],
 ['unknown evidence kind',p=>p.evidence[0].kind='approved'],['missing control group',p=>p.evidence.find(x=>x.kind==='broker_after').controls.pop()],
 ['missing link coverage',p=>p.evidence.find(x=>x.kind==='old_link_checks').link_families=[]],
 ['probe before purge receipt',p=>p.evidence.find(x=>x.kind==='old_link_checks').observed_at=ts(1)],
 ['origin block before pause',p=>p.evidence.find(x=>x.kind==='origin_block').observed_at=ts(0)],
 ['evidence predates snapshot',p=>p.evidence[0].observed_at='2026-12-05T23:59:00.000Z'],
];
for(const [name,change]of invalid)test('reject '+name,()=>rejected(change));
for(const kind of ['traffic_paused','broker_before','link_inventory','origin_block','rollback_closed'])test('purge preflight requires '+kind,()=>rejected(p=>p.evidence=p.evidence.filter(e=>e.kind!==kind),'purge_prerequisites'));
for(const kind of ['provider_ack','old_link_checks','broker_after'])test('reopen preflight requires '+kind,()=>rejected(p=>p.evidence=p.evidence.filter(e=>e.kind!==kind)));
test('signed links need separate old-path retirement reference',()=>{
 assert.equal(verify(fixture('reopen_prerequisites',true)).plan_structure,'VALID');
 rejected(p=>p.evidence=p.evidence.filter(e=>e.kind!=='old_paths_retired'),'purge_prerequisites',true);
 rejected(p=>p.evidence.find(e=>e.kind==='old_paths_retired').observed_at=ts(15),'reopen_prerequisites',true);
});
test('references are declarations only, even a complete fictional bundle stays NO-GO',()=>{
 const r=verify(fixture());assert.equal(r.plan_structure,'VALID');assert.equal(r.provider_evidence,'UNVERIFIED');assert.equal(r.release_decision,'NO-GO');
});
test('no network capability is needed and input is not mutated',()=>{
 const p=fixture(),before=JSON.stringify(p),prior=globalThis.fetch;globalThis.fetch=()=>{throw Error('No network allowed')};try{verify(p)}finally{globalThis.fetch=prior}assert.equal(JSON.stringify(p),before);
});
test('CLI accepts bounded metadata JSON but never publishes an executable verdict',()=>{
 const run=spawnSync(process.execPath,['scripts/attachment-cache-plan-verify.mjs'],{input:JSON.stringify(fixture()),encoding:'utf8'});assert.equal(run.status,0);const r=JSON.parse(run.stdout);assert.equal(r.execution_allowed,false);assert.equal(r.release_decision,'NO-GO');
 for(const input of ['not JSON','x'.repeat(131073)]){const bad=spawnSync(process.execPath,['scripts/attachment-cache-plan-verify.mjs'],{input,encoding:'utf8'});assert.equal(bad.status,1);assert.equal(JSON.parse(bad.stdout).release_decision,'NO-GO');}
});
