import {who, assistedCars, db, check, download} from './intake-staff-data.js?v=assisted-vehicle-1';
import {sections, missing} from './intake-fields.js';
import {steps, submissionDetails, visibleField} from './loan-fields.js';
import {esc, renderField} from './loan-ui.js';
import {applicantTypes, checklist, fileType, MAX_BYTES, recentMonths} from './document-fields.js';

import {createDocumentPreview} from './document-preview.js';

const main=document.querySelector('#assistedIntake'), get=id=>document.getElementById(id);
const allowed=['sales','admin','super_admin','office_admin'];
const rpc=(name,args={})=>db.rpc(name,args).then(check);
const action=(id,operation,payload={})=>rpc('e2_staff_intake_action',{target:id,operation,payload});
const label=c=>[c.plate,c.year,c.name??[c.brand,c.model].join(' '),c.variant].filter(Boolean).join(' · ');
const button=(s,cls='primary')=>'<button class="'+cls+'">'+s+'</button>';
// Vehicle may stay undecided; reserved and sold published stock can be chosen too.
const vehicleOptions=(stock,selected='')=>'<option value="">Not decided yet / 尚未决定</option>'+['Available','Reserved','Sold'].map(status=>{
 const rows=stock.filter(c=>c.stock_status===status);
 return rows.length?`<optgroup label="${esc(status)}">${rows.map(c=>`<option value="${esc(c.id)}" ${c.id===selected?'selected':''}>${esc(label(c))}</option>`).join('')}</optgroup>`:'';
}).join('');
const banner='<p><a class="backLink" href="intake-workspace.html">← Customer intake</a></p>';
const note='<p id="assistedStatus" class="intakeHint" role="status" aria-live="polite"></p>';
let busy=false, draft=null, details={}, dirty=false, staff,supplement=false;
let preview=null, previewEpoch=0;
function closePreview(){previewEpoch++;preview?.close()}
function previewFile(id){
 const currentDraft=draft, currentStaff=staff, epoch=previewEpoch;
 const file=currentDraft?.files.find(f=>f.id===id&&f.state==='ready');
 if(!file||!currentStaff)return;
 preview??=createDocumentPreview({dialog:get('staffFilePreview'),title:get('staffFileTitle'),content:get('staffFileBody'),closeButton:get('closeStaffFile'),download});
 // Only the file id is sent to the broker, which rechecks current access.
 return preview.open({...file,path:currentDraft.id+'/'+file.id},()=>previewEpoch===epoch&&draft===currentDraft&&staff===currentStaff&&draft.files.some(f=>f.id===id&&f.state==='ready'));
}
const say=(s,failed=false)=>{const el=get('assistedStatus');if(el){el.classList.toggle('formError',failed);el.textContent=s;if(failed)el.scrollIntoView({block:'nearest'})}};
async function run(fn){
 if(busy)return;busy=true;main.querySelectorAll('button').forEach(b=>b.disabled=true);
 try{await fn()}catch(e){say(e?.message||'Could not complete this step. Please try again.',true)}
 finally{busy=false;main.querySelectorAll('button').forEach(b=>b.disabled=false)}
}
function renderGate(s){closePreview();main.innerHTML=banner+'<h1>Staff-assisted application</h1><p>'+esc(s)+'</p>'}
const pendingKey=u=>'e2-assisted-request-'+u.id;
async function home(){
 closePreview();
 const [stock,list]=await Promise.all([assistedCars(),rpc('e2_staff_intake_drafts')]);
 draft=null; details={};dirty=false;supplement=false;
 main.innerHTML=banner+`<section class="wizardBody"><h1>Start for a customer</h1>
 <p>No customer account required. Only enter information provided by the customer. This is internal intake, not a bank submission.</p>
 <form id="assistedStart"><label class="field"><span>Vehicle</span><select name="vehicle">${vehicleOptions(stock)}</select></label>
 <p class="intakeHint">Not decided yet is fine. Choose the car later in this draft, or in Customer intake before handover. Available, reserved and sold cars are listed.</p>
 <label class="field"><span>Applicant type</span><select name="kind" required><option value="">Choose one</option>${applicantTypes.map(([id,text])=>`<option value="${esc(id)}">${esc(text)}</option>`).join('')}</select></label>
 <label class="checkRow"><input type="checkbox" required name="permission"><span>I showed the customer the <a href="intake-privacy.html" target="_blank" rel="noopener">privacy notice</a> and they agreed that E2 may collect these documents and details for financing follow-up.</span></label>
 ${button('Create private draft →')}</form>${note}</section>
 <section class="intakeHead"><h2>My drafts</h2><p>Private to the staff member who created them. Drafts expire after 7 days.</p>
 ${list.map(d=>`<article class="appRow"><div><h3>${esc(d.customer_name||'Unnamed draft')}</h3><p>${esc(label(d.vehicle_summary))}</p></div><button class="secondary" data-draft="${esc(d.id)}">Resume draft →</button></article>`).join('')||'<p>No drafts.</p>'}</section>`;
 get('assistedStart').onsubmit=e=>{e.preventDefault();const f=new FormData(e.target);run(async()=>{
  let key;try{key=JSON.parse(sessionStorage.getItem(pendingKey(staff)))}catch{}
  const vehicle=f.get('vehicle')||null;
  if(!key||(key.vehicle??null)!==vehicle||key.kind!==f.get('kind')){
   key={id:crypto.randomUUID(),vehicle,kind:f.get('kind')};sessionStorage.setItem(pendingKey(staff),JSON.stringify(key))
  }
  const id=await rpc('e2_staff_intake_begin',{request_id:key.id,vehicle:key.vehicle,kind:key.kind,permission_confirmed:f.has('permission')});
  await open(id);sessionStorage.removeItem(pendingKey(staff));
 })};
 main.querySelectorAll('[data-draft]').forEach(b=>b.onclick=()=>run(()=>open(b.dataset.draft)));
}
function collect(){
 for(const e of get('assistedDetails').querySelectorAll('[name]'))details[e.name]=e.value;
}
function drawFields(){
 const prior=[...get('assistedDetails').querySelectorAll('details')].map(e=>e.open);
 get('assistedDetails').innerHTML=sections(details).map((group,i)=>`<details ${prior[i]??(i===1)?'open':''}><summary>${esc(steps[i])}</summary>
 <div class="fields">${group.filter(f=>visibleField(f[0],details)).map(f=>renderField([
  f[0],f[0].startsWith('e1_')?'Emergency contact 1 · '+f[1]:f[0].startsWith('e2_')?'Emergency contact 2 · '+f[1]:f[1],f[2],f[3],f[4]
 ],details,draft.vehicle?.price??99999999)).join('')}</div></details>`).join('');
}
function drawFiles(){
 closePreview();
 const list=get('assistedFiles');list.innerHTML=draft.files.map(f=>`<article><strong>${esc(f.filename)}</strong><p>${esc(f.category)} · ${esc(f.state==='ready'?'Uploaded':'Incomplete · remove and reselect')}${f.months.length?' · '+esc(f.months.join(', ')):''}</p>
 ${f.state==='ready'?`<button type="button" class="secondary" data-preview="${esc(f.id)}">Preview</button>`:''}
 ${!supplement||f.state!=='ready'?`<button type="button" class="textButton" data-remove="${esc(f.id)}">Remove</button>`:''}</article>`).join('')||'<p>No files uploaded yet.</p>';
 list.querySelectorAll('[data-preview]').forEach(b=>b.onclick=()=>previewFile(b.dataset.preview));
 list.querySelectorAll('[data-remove]').forEach(b=>b.onclick=()=>run(async()=>{
  closePreview();
  const p=await action(draft.id,'remove',{file_id:b.dataset.remove});
  if(p.path)check(await db.storage.from('intake-documents').remove([p.path]));
  await action(draft.id,'forget',{file_id:b.dataset.remove});
  await refreshFiles();say('File removed.');
 }));
}
async function refreshFiles(){
 const latest=await action(draft.id,'read');
 // Do not silently adopt a newer details revision from a concurrent editor.
 draft.files=latest.files;drawFiles();
}
async function save(operation,accurate=false,contacts=false){
 collect();
 if(operation==='submit'&&missing(details).length)throw Error('Complete required details in: '+missing(details).map(i=>steps[i]).join(', ')+'.');
 const out=await action(draft.id,operation,{revision:draft.revision,details:submissionDetails(details),accurate,contacts});
 draft.revision=out.revision;dirty=false;
 if(out.received)receipt(out.reference);else say('Draft saved. You can return from My drafts.');
}
function receipt(id){
 closePreview();
 draft=null;details={};dirty=false;
 main.innerHTML=banner+`<section class="wizardBody"><h1>Application recorded</h1><p>Reference: ${esc(id)}</p>
 <p>Open it in Customer intake to review and hand it to the Loan Team. Nothing was sent to a bank.</p>
 <a class="primary" href="intake-workspace.html?received=${encodeURIComponent(id)}">Open received application →</a></section>`;
}
async function open(id){
 closePreview();
 const data=await action(id,'read');
 supplement=!!data.submitted_at&&await rpc('e2_staff_intake_supplement_open',{target:id});
 if(data.submitted_at&&!supplement){receipt(id);return}
 const stock=supplement?[]:await assistedCars();
 draft=data;details=data.details;dirty=false;
 const items=checklist(draft.kind);
 main.innerHTML=banner+`<section class="wizardBody"><h1>${supplement?'Add requested documents':'Staff-assisted application'}</h1><p id="assistedVehicleLabel">${esc(label(data.vehicle||{name:'Not decided yet'}))}</p>
 ${supplement?'':`<form id="assistedVehicle"><label class="field"><span>Vehicle</span><select name="vehicle" required>${vehicleOptions(stock,data.vehicle?.id||'')}</select></label><button class="secondary">Save vehicle</button><p class="intakeHint">You can record the application before the car is decided. The Salesman review needs a vehicle before handover.</p></form>`}
 ${supplement?`<p>Reference: ${esc(id)}. Uploads stay on the same case. Original details and ready files cannot be changed here.</p>`:'<p>Customer permission recorded. You can save while details or files are incomplete.</p><p><a class="secondary" href="#assistedDocuments">Go to document upload ↓</a></p><div id="assistedDetails"></div><p><button id="assistedSave" class="secondary">Save draft</button></p>'}
 <section class="intakeFiles" id="assistedDocuments"><h2>Customer documents</h2><p>JPG, PNG or PDF · 10 MB per file, 30 files, 100 MB total.</p>
 <form id="assistedUpload"><label class="field"><span>Document category</span><select id="assistedCategory">${items.map(i=>`<option value="${esc(i.key)}">${esc(i.label)}</option>`).join('')}</select></label>
 <div id="assistedMonths"></div><label class="field"><span>Choose files</span><input id="assistedFile" type="file" accept="image/jpeg,image/png,application/pdf" multiple required></label>${button('Upload to this draft','secondary')}</form>
 <div id="assistedFiles" class="intakeFileList"></div></section>
 ${supplement?`<p><a class="primary" href="financing-case.html?source=intake&amp;id=${encodeURIComponent(id)}">Return to financing case →</a></p>`:`<form id="assistedSubmit"><h2>Finish intake</h2>
 <label class="checkRow"><input name="accurate" type="checkbox" required><span>The customer checked the details, and I recorded them as provided.</span></label>
 <label class="checkRow"><input name="contacts" type="checkbox" required><span>The customer confirmed permission for any emergency contacts and guarantor details provided.</span></label>
 <p>This records the application in E2. It does not send anything to a financier.</p>${button('Record application →')}</form>`}${note}</section>`;
 if(!supplement){drawFields();
 get('assistedDetails').oninput=()=>{dirty=true};
 get('assistedDetails').onchange=e=>{
  if(['guarantor','credit','g_credit','e1_relation','e2_relation','g_relation'].includes(e.target.name)){collect();drawFields()}
 };
 get('assistedSave').onclick=()=>run(()=>save('save'));
 get('assistedVehicle').onsubmit=e=>{e.preventDefault();const vehicle=new FormData(e.target).get('vehicle');run(async()=>{
  if(!vehicle)throw Error('Choose a car to save. Otherwise leave it as Not decided yet.');
  collect();
  const out=await rpc('e2_staff_intake_set_vehicle',{target:draft.id,vehicle,expected_revision:draft.revision});
  draft.revision=out.revision;draft.vehicle=out.vehicle;get('assistedVehicleLabel').textContent=label(out.vehicle);drawFields();
  say('Vehicle saved. Customer details are unchanged.');
 })};}
 drawFiles();
 const category=()=>items.find(i=>i.key===get('assistedCategory').value);
 get('assistedCategory').onchange=()=>{
  const item=category();get('assistedFile').multiple=!item.months;
  get('assistedMonths').innerHTML=item.months?`<p>Months covered by this file</p><div class="monthChoices">${recentMonths(item.months,new Date(),item.includeCurrentMonth).map(m=>`<label><input type="checkbox" value="${m}"> ${m}</label>`).join('')}</div>`:'';
 };
 get('assistedUpload').onsubmit=e=>{e.preventDefault();run(async()=>{
  const fs=[...get('assistedFile').files],item=category(),months=[...get('assistedMonths').querySelectorAll('input:checked')].map(x=>x.value);
  const incomingBytes=fs.reduce((n,f)=>n+f.size,0),knownBytes=draft.files.reduce((n,f)=>n+Number(f.size),0);
  if(!fs.length||draft.files.length+fs.length>30||incomingBytes+knownBytes>104857600)throw Error('Choose files within the application limits.');
  if(item.months&&(fs.length!==1||!months.length))throw Error('Choose one statement and mark its covered months.');
  const selected=[];
  for(const file of fs){
   if(file.size<1||file.size>MAX_BYTES||file.name.length>160)throw Error('Use files up to 10 MB, with filenames up to 160 characters.');
   selected.push({id:crypto.randomUUID(),file,mime:await fileType(file)});
  }
  try{
   for(const {id,file,mime} of selected){
    say('Uploading to private storage…');
    const row=await action(data.id,'prepare',{file_id:id,category:item.key,filename:file.name,mime,bytes:file.size,months});
    if(row.state!=='ready')check(await db.storage.from('intake-documents').upload(row.path,file,{contentType:mime,upsert:false}));
    await action(data.id,'finish',{file_id:id});
   }
   get('assistedFile').value='';say('Upload complete.');
  }finally{await refreshFiles()}
 })};
 if(!supplement)get('assistedSubmit').onsubmit=e=>{e.preventDefault();const f=new FormData(e.target);run(async()=>{
  if(get('assistedFile').files.length)throw Error('Upload or clear the selected files before recording.');
  await save('submit',f.has('accurate'),f.has('contacts'));
 })};
}
window.addEventListener('beforeunload',e=>{if(dirty||busy){e.preventDefault();e.returnValue=''}});
if(globalThis.E2_CONFIG?.salesAssistedIntake!==true)renderGate('Staff-assisted intake is not enabled.');
else try{staff=await who();if(!allowed.includes(staff.role))throw Error('Active application staff access required.');const id=new URLSearchParams(location.search).get('add');
 if(id&&/^[0-9a-f-]{36}$/i.test(id))await open(id);else await home()}catch(e){renderGate(e.message)}

if(globalThis.E2_CONFIG?.salesAssistedIntake===true)db?.auth.onAuthStateChange((event,s)=>{
 if(event==='SIGNED_OUT'||staff&&s?.user?.id!==staff.id){
  staff=null;draft=null;details={};dirty=false;
  renderGate('Sign in with your staff account.');
  location.replace('intake-workspace.html');
 }
});
