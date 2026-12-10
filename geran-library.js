// Geran (车卡) library for Submission Admin, Edda and Benny. Private: files are
// opened through the download broker; Salesman and public have no access.
import * as api from './geran-data.js?v=geran-1';
import {esc} from './loan-ui.js';
import {createDocumentPreview} from './document-preview.js?v=pdf-preview-1';
const $=id=>document.getElementById(id),main=$('geranMain');
const FIELDS=[['plate','Plate 车牌'],['chassis_no','Chassis no. 底盘号'],['engine_no','Engine no. 引擎号'],['brand','Brand 品牌'],['model','Model 型号'],['variant','Variant 配置'],['engine_cc','Engine cc 排量'],
 ['manufacture_year','Manufacture year 制造年份'],['registration_date','First registration 首次注册'],['body_type','Body type 车身'],['colour','Colour 颜色'],['fuel','Fuel 燃料'],['seats','Seats 座位']];
let user=null,rows=[],current=null,busy=false,epoch=0,filter='all',query='';
const preview=createDocumentPreview({dialog:$('geranPreview'),title:$('geranPreviewTitle'),content:$('geranPreviewBody'),closeButton:$('geranPreviewClose'),download:id=>api.open(id)});
const date=v=>v?new Date(v).toLocaleString('en-MY',{dateStyle:'medium',timeStyle:'short'}):'—';
const badge=(text,kind='')=>`<span class="geranBadge ${kind}">${esc(text)}</span>`;
const stateBadge=g=>badge(api.geranState(g),g.usable?'ok':g.verify_state==='rejected'||g.read_state==='unclear'?'warn':'');
function say(message,isError=false){const el=$('geranMessage');if(el){el.textContent=message;el.className=isError?'financeError':'financeMessage';}}
function lock(on){busy=on;main.querySelectorAll('button,input,select,textarea').forEach(el=>{if(on){el.dataset.wasDisabled=el.disabled;el.disabled=true}else{el.disabled=el.dataset.wasDisabled==='true';delete el.dataset.wasDisabled}});}
async function act(fn,done){if(busy)return;const run=epoch;lock(true);say('Working…');try{const r=await fn();if(run!==epoch)return;await done?.(r);}catch(e){if(run===epoch)say(e.message||'Could not finish. Refresh and try again.',true);}finally{if(run===epoch)lock(false);}}
function rowHTML(g){
 return `<li><div><strong>${esc(g.plate||'No plate')} · ${esc(api.describe(g)||g.filename||'')}</strong><small>${stateBadge(g)}${badge(api.stockLabel(g.stock))}${g.test_loan?badge('TS Test loan'):''}${g.drive_deleted?badge('Drive 已删 · kept'):''}${g.source==='upload'?badge('Uploaded in E2'):''}</small>
  ${g.issues?.length?`<small class="geranIssue">${g.issues.map(esc).join(' · ')}</small>`:''}<small>${esc(g.filename||'')}</small></div>
  <span><button class="textButton" data-open="${esc(g.id)}">Open</button> <button class="secondary" data-check="${esc(g.id)}">Check / verify</button></span></li>`;
}
function detailHTML(g){
 const read=g.read_details||{},name=g.name_details||{},verified=g.verified_details||{};
 const nameValue={plate:g.plate,brand:name.brand,model:name.model,variant:name.variant,engine_cc:name.engine_cc,manufacture_year:name.year};
 const start=k=>verified[k]??read[k]?.value??nameValue[k]??'';
 return `<section class="financeSection" id="geranDetail"><h2>${esc(g.plate||'Geran')} · check and verify</h2>
  <p>${stateBadge(g)}${badge(api.stockLabel(g.stock))}${g.test_loan?badge('TS Test loan'):''} Used in ${esc(g.case_count)} case(s). Read by AI ${esc(date(g.read_at))}.${g.verified_at?` Verified by ${esc(g.verified_by_name)} ${esc(date(g.verified_at))}.`:''}</p>
  ${g.issues?.length?`<p class="financeNotice">${g.issues.map(esc).join('<br>')}</p>`:''}
  <p><button class="textButton" data-open="${esc(g.id)}">Open the geran</button> — compare each value with the geran before verifying. AI values are a draft; your check is what counts.</p>
  <form data-action="verify"><table class="geranCompare"><thead><tr><th>Field</th><th>File name</th><th>AI read (confidence)</th><th>Verified value</th></tr></thead><tbody>
  ${FIELDS.map(([k,label])=>`<tr><th scope="row">${esc(label)}</th><td>${esc(nameValue[k]??'')}</td><td>${read[k]?esc(read[k].value)+' <small>('+Math.round((read[k].confidence||0)*100)+'%)</small>':''}</td><td><input name="${k}" value="${esc(start(k))}" maxlength="120" ${['plate','chassis_no','model','manufacture_year'].includes(k)?'required':''} aria-label="${esc(label)}"></td></tr>`).join('')}
  </tbody></table>
  <label class="checkRow"><input type="checkbox" name="test_loan" ${g.test_loan?'checked':''}><span>Test loan (TS) — car not in our stock</span></label>
  <label class="field"><span>Note${g.read_state!=='read'?' (required: AI could not read it clearly — say how you checked)':' (optional)'}</span><textarea name="note" rows="2" maxlength="500" ${g.read_state!=='read'?'required minlength="10"':''}>${esc(g.verify_note||'')}</textarea></label>
  <button class="primary">Verify geran · 车卡内容已核对</button></form>
  <details><summary>Wrong or unclear file?</summary><form data-action="reject"><label class="field"><span>Reason (wrong file, wrong car, unclear…)</span><textarea name="reason" rows="2" minlength="5" maxlength="500" required></textarea></label><button class="secondary">Reject this geran</button></form>
  ${g.source==='upload'?`<form data-action="replace"><label class="field"><span>Upload a clear version (PDF, JPEG or PNG, max 10 MB)</span><input type="file" name="file" accept="application/pdf,image/jpeg,image/png" required></label><button class="secondary">Replace file</button></form>`:'<p class="financeHint">This geran comes from Drive “2. RC GERAN COPY”. Put the clear version in Drive, then press Sync now.</p>'}</details>
  <details><summary>History</summary><ol class="financeTimeline">${(g.history||[]).map(e=>`<li>${esc(e.event)} · ${esc(e.actor)}<small>${esc(date(e.at))}</small>${e.note?`<p>${esc(e.note)}</p>`:''}</li>`).join('')}</ol></details></section>`;
}
async function render(){
 const [status,approved]=await Promise.all([api.status(),api.approvedTestLoans()]);
 rows=await api.search(query,filter);
 main.innerHTML=`<section class="financeIntro"><span class="eyebrow">SUBMISSION · PRIVATE</span><h1>Geran library 车卡库</h1><p>All gerans for bank submission in one private place. Synced read-only from Drive “2. RC GERAN COPY” and uploads by Submission Admin. Only Submission Admin, Edda and Benny can open them; Salesman only sees “geran attached”.</p>
  <div class="geranStats"><p><strong>${esc(status.total)}</strong>gerans</p><p><strong>${esc(status.attention)}</strong>need attention 待处理</p><p><strong>${esc(status.pending_read)}</strong>waiting for AI read</p><p><strong>RM${((status.month_sen||0)/100).toFixed(2)}</strong>AI reading this month (cap RM20)</p><p><strong>${esc(date(status.last_sync?.last_complete_at))}</strong>last full Drive sync</p></div>
  <p><button class="primary" id="syncNow">立即同步 Sync now</button></p><p id="geranMessage" class="financeMessage" role="status" aria-live="polite"></p></section>
  <section class="financeSection"><h2>Find a geran</h2><form data-action="search" class="financeGeranSearch"><label class="field"><span>Plate, or model and year</span><input name="q" type="search" maxlength="80" value="${esc(query)}" placeholder="e.g. VGN2008 or CITY 2020"></label>
   <label class="field"><span>Show</span><select name="filter">${[['all','All'],['attention','Need attention 待处理'],['unverified','Not yet verified'],['test_loan','Test loan (TS)']].map(([v,l])=>`<option value="${v}" ${v===filter?'selected':''}>${l}</option>`).join('')}</select></label><button class="secondary">Search</button></form>
   <ul class="geranList">${rows.map(rowHTML).join('')||'<li>No geran found. Upload it below.</li>'}</ul></section>
  <div id="geranDetailSlot">${current?detailHTML(current):''}</div>
  <section class="financeSection" id="upload"><h2>Upload a geran 上传车卡</h2><p>Use this when the geran is not in Drive, e.g. a test loan. Cars that come into stock: keep uploading to Drive as usual.</p>
   <form data-action="upload"><div class="financeGrid"><label class="field"><span>Plate 车牌</span><input name="plate" required maxlength="20"></label><label class="field"><span>Brand 品牌</span><input name="brand" maxlength="60"></label><label class="field"><span>Model 型号</span><input name="model" required maxlength="80"></label><label class="field"><span>Variant 配置</span><input name="variant" maxlength="80"></label><label class="field"><span>Engine 排量 (e.g. 1.5)</span><input name="engine_cc" maxlength="10"></label><label class="field"><span>Manufacture year 年份</span><input name="year" required inputmode="numeric" pattern="(19|20)[0-9]{2}" maxlength="4"></label></div>
   <label class="checkRow"><input type="checkbox" name="test_loan"><span>Test loan (TS) — car not in our stock</span></label><label class="field"><span>Geran file (PDF, JPEG or PNG, max 10 MB)</span><input type="file" name="file" accept="application/pdf,image/jpeg,image/png" required></label><button class="primary">Upload geran</button></form></section>
  <section class="financeSection"><h2>Test loan approved 已批 Test loan</h2><p>Approved bank applications that used a Test loan geran — find the same model, then link the real car in the case (“换成库存车”).</p>
   <ul class="geranList">${approved.map(a=>`<li><div><strong>${esc(a.geran.plate)} · ${esc(api.describe(a.geran))}</strong><small>${esc(a.institution)} · LOU RM${esc(Number(a.offer_amount||0).toLocaleString('en-MY'))}${a.offer_tenure_months?' · '+esc(a.offer_tenure_months)+' months':''} · approved ${esc(date(a.approved_at))}</small><small>${a.case_vehicle?'Real car linked: '+esc(a.case_vehicle.plate||'')+' · '+esc(api.stockLabel(a.case_vehicle)):'No stock car linked yet'}</small></div><span><button class="textButton" data-open="${esc(a.geran.id)}">Open geran</button></span></li>`).join('')||'<li>No approved Test loan yet.</li>'}</ul></section>`;
}
async function refresh(message=''){const run=++epoch;try{await render();if(run===epoch&&message)say(message);if(location.hash==='#upload')$('upload')?.scrollIntoView();}catch(e){main.innerHTML=`<section class="financeIntro"><h1>Geran library unavailable.</h1><p>${esc(e.message||'Could not load the library.')}</p></section>`;}}
async function showDetail(id){current=await api.get(id);$('geranDetailSlot').innerHTML=detailHTML(current);$('geranDetail').scrollIntoView({block:'start'});}
main.addEventListener('click',event=>{
 const open=event.target.closest('[data-open]');
 if(open){const g=[...rows,current].find(x=>x?.id===open.dataset.open);const run=epoch;void preview.open({id:open.dataset.open,path:open.dataset.open,filename:g?.filename||'geran.pdf',mime_type:g?.mime_type||'application/pdf'},()=>run===epoch);return;}
 const checkButton=event.target.closest('[data-check]');
 if(checkButton&&!busy)return void act(()=>showDetail(checkButton.dataset.check));
 if(event.target.id==='syncNow'&&!busy)return void act(()=>api.runWorker('sync'),async r=>{
  const s=r.sync||{},d=r.read||{};
  await refresh(s.error?'Drive sync: '+s.error:`Drive: ${s.listed??0} files, ${s.copied??0} copied${s.remaining?`, ${s.remaining} more next run`:''}${s.skipped?.length?`, ${s.skipped.length} skipped (not PDF/JPEG/PNG or too big)`:''}${s.failed?.length?`, ${s.failed.length} failed`:''}. AI read: ${d.read??0} clear, ${d.unclear??0} unclear${d.budget_paused?' (monthly cap reached)':''}${d.skipped?' — '+d.skipped:''}.`);});
});
main.addEventListener('submit',event=>{
 const form=event.target.closest('form[data-action]');if(!form)return;event.preventDefault();if(busy)return;
 const v=new FormData(form),get=k=>String(v.get(k)||'').trim();
 switch(form.dataset.action){
  case 'search':query=get('q');filter=get('filter')||'all';return void act(()=>refresh());
  case 'verify':{const details=Object.fromEntries(FIELDS.map(([k])=>[k,get(k)]).filter(([,x])=>x));
   return void act(()=>api.verify(current,details,v.has('test_loan'),get('note')),async g=>{current=null;await refresh(`${g.plate} verified. It can now be used for bank submission.`);});}
  case 'reject':return void act(()=>api.reject(current,get('reason')),async()=>{current=null;await refresh('Geran rejected. Cases cannot use it until a correct copy is verified.');});
  case 'replace':return void act(()=>api.upload({plate:current.plate,file:v.get('file'),testLoan:current.test_loan,details:{},replaces:current}),async()=>{current=null;await refresh('Clear version uploaded. AI will read it again; verify it afterwards.');});
  case 'upload':{const details=Object.fromEntries(['brand','model','variant','engine_cc','year'].map(k=>[k,get(k)]).filter(([,x])=>x));
   return void act(()=>api.upload({plate:get('plate'),file:v.get('file'),testLoan:v.has('test_loan'),details}),async g=>{current=null;query=g.plate;filter='all';await refresh(`${g.plate} uploaded. AI is reading it; then check and verify.`);});}
 }
});
$('geranSignOut').onclick=async()=>{await api.db.auth.signOut({scope:'local'});location.href='portal.html';};
window.addEventListener('pagehide',()=>{epoch++;preview.close();main.replaceChildren();});
try{
 if(!api.db)throw Error('Workspace connection is not configured.');
 user=await api.who();$('geranSignOut').hidden=false;
 const id=new URLSearchParams(location.search).get('id');
 await refresh();
 if(id&&/^[0-9a-f-]{36}$/.test(id))await act(()=>showDetail(id));
}catch(e){main.innerHTML=`<section class="financeIntro"><h1>Geran library.</h1><p>${esc(e.message||'Sign in with your staff account.')}</p><a class="primary" href="portal.html">Staff sign in ↗</a></section>`;}
