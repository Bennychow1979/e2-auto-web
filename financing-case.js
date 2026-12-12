import {financingEnabled} from './financing-feature.mjs';
// Do not initialize staff Auth or query new schema before rollout activation.
const enabled=financingEnabled();
const api=enabled?await import('./financing-data.js?v=supplement-1'):null;
import {esc, rm} from './loan-ui.js';
import {checklist, categoryProgress} from './document-fields.js';
import {createDocumentPreview} from './document-preview.js?v=pdf-preview-1';
import {uuid, label, items, staffMissingItems, isSystemMissingItem, isChangeNotice, portalURL, emailAddress, localDateTime, isoDateTime, offerNumber, emailReviewText} from './financing-core.mjs?v=finance-basic-1';

const $ = id => document.getElementById(id), main = $('financeMain');
const params = new URLSearchParams(location.search), sourceKind = params.get('source'), sourceId = params.get('id');
const back = sourceKind === 'loan' ? 'loans.html' : 'intake-workspace.html';
let user = null, snapshot = null, epoch = 0, busy = false, saving = false, observedAuthUser;
const locked = new Map();
const formBaselines = new Map();
function formState(form) {
  // Disabled fields still count while a save is pending; FormData would omit them.
  return JSON.stringify([...form.querySelectorAll('input,textarea,select')].map(el=>
    [el.name,el.type,['checkbox','radio'].includes(el.type)?el.checked:el.value]));
}
function hasUnsaved(except = null) {
  return [...formBaselines].some(([form,baseline])=>form!==except && form.isConnected && formState(form)!==baseline);
}
function updateUnsaved() {
  const hint=$('financeUnsaved');
  if(hint) hint.hidden=!hasUnsaved();
}
function confirmDiscard(except = null) {
  return !hasUnsaved(except) || window.confirm(except
    ? 'Other forms have unsaved changes. Continuing will discard them after this save. Continue?\n其他表单尚未保存；本次保存成功后会丢弃那些修改。继续？'
    : 'You have unsaved changes. Discard them and continue?\n内容尚未保存。确定丢弃修改并继续？');
}
const emailChecks = new WeakMap();
const preview = createDocumentPreview({dialog:$('financeFilePreview'),title:$('financeFileTitle'),content:$('financeFileBody'),closeButton:$('financeFileClose'),download:path => api.download(sourceKind, path)});
const date = value => value ? new Date(value).toLocaleString('en-MY', {dateStyle:'medium',timeStyle:'short'}) : 'Not recorded';
const field = (name, title, type = 'text', value = '', extra = '') => `<label class="field"><span>${esc(title)}</span><input name="${name}" type="${type}" value="${esc(value)}" ${extra}></label>`;
const textArea = (name, title, value = '', extra = '') => `<label class="field"><span>${esc(title)}</span><textarea name="${name}" rows="3" ${extra.includes('maxlength=') ? '' : 'maxlength="1000"'} ${extra}>${esc(value)}</textarea></label>`;
const check = (name, text, required = true, checked = false) => `<label class="checkRow"><input type="checkbox" name="${name}" ${required ? 'required' : ''} ${checked ? 'checked' : ''}><span>${esc(text)}</span></label>`;
const options = (rows, value, key = 'id', display = 'name') => rows.map(row => `<option value="${esc(row[key])}" ${value === row[key] ? 'selected' : ''}>${esc(row[display])}</option>`).join('');
function lock(value) {
  // Saving followed by reloading shares one lock; preserve original disabled states.
  if (value && busy) return;
  busy = value;
  if (value) main.querySelectorAll('button,input,textarea,select').forEach(el => {locked.set(el, el.disabled); el.disabled = true;});
  else {for (const [el, disabled] of locked) if (el.isConnected) el.disabled = disabled; locked.clear();}
  main.setAttribute('aria-busy', String(value));
}
function gate(message) {
  epoch++; user = null; snapshot = null; saving = false; formBaselines.clear(); preview.close(); lock(false);
  main.innerHTML = `<section class="financeIntro"><h1>Financing case.</h1><p>${esc(message)}</p><a class="primary" href="portal.html">Staff sign in ↗</a></section>`;
  $('financeSignOut').hidden = true;
}
function error(message) {
  const target = $('financeError');
  if (!target) return;
  target.textContent = message; target.focus(); target.scrollIntoView({block:'nearest'});
}
async function refresh(message = '') {
  preview.close(); const run = ++epoch; lock(true);
  try {
    const result = await api.load(sourceKind, sourceId);
    if (run !== epoch || !user) return;
    snapshot = result; render(message);
  } catch (e) {
    if (run !== epoch || !user) return;
    snapshot = null; formBaselines.clear();
    main.innerHTML = `<section class="financeIntro"><a href="${back}" class="backLink">← Applications</a><h1>Case unavailable.</h1><p>${esc(e.message || 'Could not load this case.')}</p><p>Access may have changed, or case tracking has not been activated in the database. Do not enter or submit an application until this is resolved.</p><button id="financeRetry" class="secondary">Check again</button></section>`;
    $('financeRetry').onclick = () => refresh();
  } finally {if (run === epoch && user) lock(false);}
}
async function change(action, message = 'Saved. The case has been refreshed.', form = null) {
  if (busy || !user || !snapshot || !confirmDiscard(form)) return;
  const run = epoch; saving = true; lock(true); $('financeError').textContent = '';
  try {
    await action();
    if (run === epoch && user) await refresh(message);
  } catch (e) {
    if (run === epoch && user) error(e.message || 'Could not save. Review the error and refresh before retrying.');
  } finally {saving = false; if (run === epoch && user) lock(false);}
}
function render(message = '') {
  formBaselines.clear();
  const {source, files, workspace:w} = snapshot, c = w?.case;
  const staff = (w?.staff || []).map(p=>({...p,identity_name:`${p.display_name?.trim() || 'Staff account'} · ${p.user_id}`})), applications = w?.applications || [], institutions = w?.institutions || [];
  const person = id => staff.find(p => p.user_id === id)?.display_name || (id ? id : 'Not assigned');
  const assisted = sourceKind === 'intake' && source.source === 'sales_assisted';
  const sales = c && (user.role === 'super_admin' || c.salesperson === user.id &&
    (['sales','admin'].includes(user.role) || assisted && user.role === 'office_admin'));
  const office = c && (user.role === 'super_admin' || c.handed_at && c.office_admin === user.id && ['office_admin','admin'].includes(user.role));
  const officeChoices = staff.filter(p => p.active !== false && ['super_admin','office_admin','admin'].includes(p.role)).map(p=>({...p,choice_name:p.identity_name+' · '+(p.role==='office_admin'?'Submission Admin':p.role==='super_admin'?'Super Admin':'Inventory Admin')}));
  const coordinators = officeChoices.filter(p=>p.is_dispatcher);
  const globalCoordinator = staff.some(p=>p.user_id===user.id && p.is_dispatcher && p.active!==false);
  const canAssign = c && c.handed_at && (user.role === 'super_admin' || globalCoordinator);
  const canSupplement = assisted && c?.salesperson === user.id && !c?.selected_application_id &&
    ((source.status==='Needs information' && c?.review_state!=='complete') || applications.some(a=>a.submitted_at && a.status==='needs_information'));
  const ready = c?.review_state === 'complete' && c.reviewed_content_revision === c.content_revision;
  // "Items to follow up": real missing items only. Change notices (customer
  // updated details/files) are not missing items; live system checks are.
  const changeNotice = c && c.review_state !== 'complete' && (c.missing_items || []).some(isChangeNotice);
  const toFollow = c?.epf_status === 'later' && !files.some(f => f.category === 'epf') ? ['EPF statement — to follow / 稍后补'] : [];
  const followItems = c ? [...toFollow, ...new Set([...(c.missing_items || []).filter(item => !isChangeNotice(item) && item !== 'Choose a vehicle'), ...(c.review_state === 'complete' ? [] : (w?.required_missing || []).filter(item => item !== 'Choose a vehicle'))])] : [];
  const canProcess = office && c.handed_at && ready;
  const selected = applications.find(a => a.id === c?.selected_application_id);
  const legacyHandover = !c && sourceKind==='intake' && !!source.handed_at;
  const canAdopt = legacyHandover && (user.role==='super_admin' || user.is_dispatcher);
  main.innerHTML = `<div class="financeActions"><a class="backLink" href="${back}">← ${sourceKind === 'loan' ? 'Registered applications' : 'Customer intake'}</a><button class="textButton" id="financeRefresh">Refresh case</button></div>
    <section class="financeIntro"><span class="eyebrow">E2 FINANCING FOLLOW-UP</span><h1>${esc(c?.case_name || source.details?.name || 'Customer case')}</h1><p>${esc(source.vehicle_summary?.name)}${source.vehicle_summary?.plate ? ' · ' + esc(source.vehicle_summary.plate) : ''}</p><p>Case reference ${esc(c?.id || source.id)}</p></section>
    <div class="financeNotice">Customer-provided information requires staff review. Lender decisions and customer choices are recorded by staff. E2 does not log in to a lender portal or send financing email from this page.</div>
    <p id="financeError" class="financeError" role="alert" tabindex="-1"></p><p class="financeMessage" role="status">${esc(message)}</p><p id="financeUnsaved" class="financeHint" role="status" hidden>Unsaved changes — save the relevant form before leaving. / 内容尚未保存，请先保存对应表单。</p>
    ${!c ? `<section class="financeSection"><h2>${legacyHandover?'Review the existing handover.':'Start a clear case record.'}</h2>${legacyHandover ? `<div class="financeOwners"><p><strong>Existing Salesman account</strong><span>${esc(source.salesperson || 'Missing assignment')}</span></p><p><strong>Current Submission Admin account</strong><span>${esc(source.office_admin || 'Missing assignment')}</span></p><p><strong>Existing handover</strong><span>${esc(date(source.handed_at))}</span></p></div><p class="financeHint">Verify these existing account IDs against your confirmed staff records before adopting. Names alone are not identity confirmation.</p><p>This legacy guest case has already been handed over. Adopting it switches future progress to the checked financing workflow. Customer details, files, current Admin and existing handover are preserved; new lender applications need a fresh Salesman completeness review.</p>${canAdopt ? `<form data-action="adopt-legacy">${textArea('reason','Reason for adopting this existing handover','','required minlength="10"')}${check('adopt','I reviewed the current Salesman and Admin mapping. Preserve that assignment and start a fresh completeness review before any new lender application.')}<button class="primary">Adopt legacy handover into case tracking</button></form>` : '<p>A configured global loan coordinator or Super Admin must review and explicitly adopt this existing handover.</p>'}` : '<p>Keep the original application and uploaded files. Add a completeness review, Salesman-to-Admin handover and separate application records for each bank or credit company.</p><button class="primary" id="startFinance">Start case tracking</button>'}</section>` : `
    <section class="financeOwners"><p><strong>Salesman</strong><span>${esc(person(c.salesperson))}</span></p><p><strong>Case coordinator</strong><span>${esc(person(c.coordinator))}</span></p><p><strong>Submission Admin</strong><span>${esc(person(c.office_admin))}</span></p><p><strong>${esc(label(c.review_state))}</strong><span>${c.handed_at ? 'Handed over ' + esc(date(c.handed_at)) : 'Salesman review before handover'}</span></p></section>
    ${selected ? `<p class="financeNotice">Customer-selected offer: ${esc(selected.institution_name || institutions.find(i => i.id === selected.institution_id)?.name || 'Institution')} · ${rm(selected.offer_amount)} · ${esc(selected.offer_rate)}% · ${esc(selected.offer_tenure_months)} months. Instruction recorded: ${esc(c.selection_evidence)}</p>` : ''}
    ${canSupplement ? `<p><a class="secondary" href="staff-assisted-intake.html?add=${encodeURIComponent(source.id)}">Upload requested files for this customer →</a></p>` : ''}
    ${assisted && sales && !source.vehicle_id && !c.handed_at ? `<p class="financeNotice">Vehicle not decided yet — that is fine. The Submission Admin confirms the car with you or Edda at bank submission. / 尚未定车没关系，送银行时由 Submission Admin 跟你或 Edda 确认。 <a class="secondary" href="intake-workspace.html?received=${encodeURIComponent(source.id)}">Note the customer’s car →</a></p>` : ''}
    ${followItems.length ? `<section class="financeSection"><h2>Items to follow up.</h2><ul>${followItems.map(item => `<li>${esc(item)}</li>`).join('')}</ul><p>This is an internal request record. Contact the customer through your approved channel; no message has been sent automatically.  ${assisted?'Use the same staff application for requested files.':sourceKind === 'intake' ? 'Salesman follow-up is required: this guest invitation cannot reopen the submitted case or upload extra files. A separate secure supplemental-upload process is not part of this version.' : 'The registered customer can use their existing application and document pages when information is requested.'}</p></section>` : ''}
    ${!followItems.length && changeNotice ? `<p class="financeNotice">Customer details or documents were updated and nothing is missing now. Review again and hand over. / 客户资料或文件已更新，目前没有缺件，请重新审核后交接。</p>` : ''}
    ${sales ? `<section class="financeSection"><h2>1. Salesman completeness review.</h2><p>Review the customer details in the original application and every required document below. Record missing items before handover. Upload counts do not verify authenticity or legibility.</p><form data-action="review">
      ${textArea('missing','Missing items, one per line', staffMissingItems(c.missing_items).join('\n'), 'maxlength="6000"')}
      ${(c.missing_items || []).some(isSystemMissingItem) ? '<p class="financeHint">System items such as changed documents, vehicle or required files are rechecked automatically when you save. Do not type them here. / 系统项目（文件变更、选车、必需文件）保存时会自动重新检查，不用填在这里。</p>' : ''}
      ${textArea('note','Review / customer follow-up note', c.review_note, 'required')}
      ${check('details','I have checked the customer details and vehicle.',false)}
      ${check('documents','I have opened and checked the required documents and statement months.',false)}
      <p class="financeHint">Both checks and no missing items are required to mark the case complete. Saving missing items does not notify the customer.${assisted?' Requested documents are added to the same application by the assigned Salesman.':sourceKind === 'intake' ? ' Guest supplemental uploads are not available; follow up directly and resolve the supported document path before handover.' : ''}</p><button class="secondary">Save completeness review</button></form></section>` : ''}
    ${sales && ready && !c.handed_at ? `<section class="financeSection"><h2>2. Hand over to case coordinator.</h2><form data-action="handoff"><label class="field"><span>Receiving coordinator</span><select name="office" required><option value="">Choose the receiving coordinator</option>${options(coordinators,c.coordinator,'user_id','choice_name')}</select></label><p class="financeStaffIdentity" data-staff-identity aria-live="polite"></p>${textArea('note','Handover note','','required')}${check('access','I confirm the case is complete. This coordinator will receive its details and documents, then assign the Submission Admin.')}<button class="primary">Hand over complete case →</button><p class="financeHint">${coordinators.length ? 'The coordinator receives the case and controls Admin assignment.' : 'No receiving coordinator is configured. Super Admin must verify the staff identity and enable the dispatcher capability before handover.'}</p></form></section>` : ''}
    ${canAssign ? `<section class="financeSection" id="assignment"><h2>Assign the Submission Admin.</h2><p>Your coordinator capability covers all submitted loan cases. You can assign or reassign this Admin after Salesman handover. Submission actions belong to the assigned Admin.</p><form data-action="assign-admin" data-current-admin="${esc(c.office_admin || '')}"><label class="field"><span>Responsible Submission Admin</span><select name="office" required><option value="">Choose the Admin</option>${options(officeChoices,c.office_admin,'user_id','choice_name')}</select></label><p class="financeStaffIdentity" data-staff-identity aria-live="polite"></p>${textArea('note','Assignment / reassignment reason','','required')}${check('access','Give this Admin access to the case and its documents. The previous Admin loses assigned-case access unless separately authorized as a global loan coordinator or Super Admin.')}<p class="financeHint" data-assignment-hint role="status"></p><button class="primary" disabled>Save Admin assignment</button></form></section>` : ''}
    ${c.handed_at && !c.office_admin ? `<p class="financeNotice">Awaiting ${esc(person(c.coordinator))} to assign the Submission Admin.</p>` : ''}
    ${notesHTML(c, w?.history || [], (sales || office), person)}
    ${supplementRequestHTML(c, sales, office, person)}
    ${office && c.handed_at && !c.selected_application_id ? `<section class="financeSection" id="returnToSales"><h2>Return to Salesman for more information · 退回给 Salesman 补料</h2><form data-action="return-to-sales">${textArea('items','What must the Salesman add? One item per line / 要补什么（一行一项）',(c.supplement_request || []).join('\n'),'required maxlength="4000"')}${textArea('return_note','Note to the Salesman (optional)','','maxlength="1000"')}<p class="financeHint">The Salesman can then add files to this application and saves the completeness review again. Bank applications already submitted are not changed; prepared ones go back to review. / Salesman 补件后要再保存一次审核；已送出的银行申请不受影响，已准备未送的要重审。</p><button class="secondary">Return to Salesman</button></form></section>` : ''}
    ${c.handed_at ? vehicleHTML(w?.case_vehicle) : ''}
    <section class="financeSection"><h2>Bank & credit applications.</h2><p>Each institution has its own submission, reference, follow-up and offer. Approval is not disbursement or delivery.</p>
      ${applications.length?`<ul aria-label="Lender follow-up overview">${applications.map(a=>`<li><strong>${esc(a.institution_name||institutions.find(i=>i.id===a.institution_id)?.name||'Institution')}</strong> · ${esc(label(a.status))} · ${esc(person(a.assignee||c.office_admin))}${a.missing_documents?.length?` · Needs: ${esc(a.missing_documents.join('; '))}`:(a.status==='under_review'?' · Awaiting lender response':'')}</li>`).join('')}</ul>`:''}${!ready && c.handed_at ? '<p class="financeNotice">Customer details or files need Salesman review before further submissions.</p>' : ''}
      ${applications.map(a => applicationHTML(a,{c,files,institutions,staff,person,canProcess,office,history:w.history || []})).join('') || '<p>No lender applications recorded yet.</p>'}
      ${canProcess ? `<details><summary>Add an institution application</summary>${institutions.some(i=>i.active) ? applicationForm(null,{c,files,institutions,staff}) : '<p>Ask Super Admin to configure verified institution details first. No real institutions or email recipients are supplied automatically.</p>'}</details>` : !c.handed_at ? '<p>Complete the Salesman review and explicit Admin handover first.</p>' : ''}</section>
    ${user.role === 'super_admin' ? institutionHTML(institutions) : ''}
    <section class="financeSection"><details id="financeCaseHistory"><summary>Case history</summary>${historyHTML(w.history || [],person,applications)}</details></section>`}
    <section class="financeSection"><h2>Customer documents.</h2><p>${files.length} available files · ${esc(source.applicant_type || 'Applicant type not set')}</p><ul>${checklist(source.applicant_type).map(item=>`<li>${esc(item.label)} · ${esc(docLine(item, files, c))}</li>`).join('')}</ul>
    ${exceptionNotice(c)}
    ${c && ((sales && !c.handed_at) || office) ? exceptionForm(c, source.applicant_type) : ''}<p class="financeHint">Open a file to preview or download it securely. For a lender portal, upload only the required downloaded files. For email, attach the selected files manually in the approved email tool.</p><ul class="financeFiles">${files.map(f=>`<li><span>${esc(f.filename)}<br><small>${esc(f.category)}${f.covered_months?.length ? ' · '+esc(f.covered_months.join(', ')) : ''}</small></span><button class="textButton" data-file="${esc(f.id)}">Preview / download</button></li>`).join('')}</ul></section>`;
  const assignmentForm=main.querySelector('form[data-action="assign-admin"]');
  if(assignmentForm) updateAssignmentChoice(assignmentForm);
  main.querySelectorAll('[data-staff-identity]').forEach(hint=>updateStaffIdentity(hint.closest('form')));
  main.querySelectorAll('form[data-action]').forEach(form=>formBaselines.set(form,formState(form)));
  if(location.hash==='#assignment')$('assignment')?.scrollIntoView({block:'start'});
  $('financeRefresh').onclick=()=>{if(!busy && confirmDiscard())void refresh('Case refreshed. Review any changes before continuing.');};
  if ($('startFinance')) $('startFinance').onclick = () => change(()=>api.start(sourceKind,sourceId),'Case tracking started. Review completeness before handover.');
}
// Vehicle decided by the Submission Admin at bank submission (车辆). Gerans
// still come from Drive "2. RC GERAN COPY" until the geran library launches.
let stockResults = [];
const stockText = s => ({in_stock: '在库 In stock', reserved: '已订 Reserved', sold: '已售 (Sold)'}[s?.status] || '');
const stockOption = (v, selected, prefix = '') => `<option value="${esc(v.vehicle_id)}" ${selected ? 'selected' : ''}>${esc([prefix + v.plate, v.label, stockText(v)].filter(Boolean).join(' · '))}</option>`;
function vehicleHTML(cv) {
  if (!cv) return '';
  const current = cv.stock ? [cv.stock.plate, cv.stock.label, stockText(cv.stock)].filter(Boolean).join(' · ')
    : cv.outside ? ['不在库存 Not in stock', cv.outside, cv.outside_plate].filter(Boolean).join(' · ') : 'Vehicle not decided / 未定车';
  const pre = cv.stock || (!cv.decided && cv.source) || null;
  const options = [pre ? stockOption(pre, !cv.outside, cv.stock ? '' : 'Salesman: ') : '', ...stockResults.filter(r => r.vehicle_id !== pre?.vehicle_id).map(r => stockOption(r, false))].join('');
  return `<section class="financeSection" id="caseVehicle"><h2>Vehicle for bank submission · 送银行的车</h2>
    <p><strong>${esc(current)}</strong>${cv.price ? ' · RM' + esc(Number(cv.price).toLocaleString('en-MY')) : ''}${cv.confirmed_with ? ' · Confirmed with ' + (cv.confirmed_with === 'edda' ? 'Edda' : 'Salesman') : ''}</p>
    ${cv.notice_pending ? `<p class="financeNotice"><strong>车辆已更换，需通知银行 Vehicle changed after bank submission — tell the bank.</strong></p>${cv.can_edit ? `<form data-action="vehicle-notice">${textArea('note','How and when was the bank told? / 如何通知银行','','required minlength="10" maxlength="500"')}<button class="secondary">Bank has been told</button></form>` : ''}` : ''}
    ${cv.unmatched ? `<p class="financeNotice">未配对 Not matched: the Salesman’s car ${esc(cv.source.plate)} differs from ${esc(cv.plate)}. Confirm which car goes to the bank.</p>` : ''}
    ${cv.can_edit ? `<form data-action="case-vehicle"><div class="financeGeranSearch"><label class="field"><span>Find a stock car (plate, or model and year)</span><input name="q" type="search" maxlength="80" autocomplete="off" placeholder="e.g. VGN2008 or CITY 2020"></label><button type="button" class="secondary" data-stock-search>Search stock</button></div>
      <label class="field"><span>Car for this bank submission (在库 / 已订 / 已售)</span><select name="vehicle"><option value="">${options ? 'Choose the car' : 'Search stock first, or choose “not in stock”'}</option>${options}<option value="outside" ${cv.outside ? 'selected' : ''}>不在库存 Not in stock (test loan / pre-order)</option></select></label>
      <div class="financeGrid" data-outside ${cv.outside ? '' : 'hidden'}>${field('outside','Not in stock: model and year (e.g. HONDA CITY 1.5 V 2020)','text',cv.outside || '','maxlength="120"')}${field('outside_plate','Plate if known (optional)','text',cv.outside_plate || '','maxlength="20"')}</div>
      ${field('price','Vehicle price for this application (RM, optional)','number',cv.price ?? '','min="1" max="10000000" step="0.01"')}
      <fieldset class="field"><legend>Who confirmed this car? / 跟谁确认</legend><label class="checkRow"><input type="radio" name="confirmed_with" value="salesman" required ${cv.confirmed_with === 'salesman' ? 'checked' : ''}><span>Salesman</span></label><label class="checkRow"><input type="radio" name="confirmed_with" value="edda" ${cv.confirmed_with === 'edda' ? 'checked' : ''}><span>Edda</span></label></fieldset>
      ${textArea('note','Note (optional)',cv.note || '','maxlength="500"')}
      <p class="financeHint">Take the geran / VOC from Drive “2. RC GERAN COPY” as usual and attach it in the bank application. The car must be decided before submission review. Changing it sends prepared applications back to review.<br>车卡照常从 Drive「2. RC GERAN COPY」拿，附进银行申请。送件审核前一定要先定车；改车后，已准备好的申请要重新审核。</p>
      <button class="primary">Save vehicle</button></form>`
    : `<p class="financeHint">${cv.decided ? 'The Submission Admin has decided the car for bank submission.' : 'The Submission Admin confirms the car with you or Edda at bank submission.'}</p>`}</section>`;
}
// Document exceptions: no driving licence (stand-alone / licensed guarantor)
// and EPF none / to follow. Notes optional. Utility bill is an optional upload.
const licenceBasis = {standalone: 'stand-alone application / 单独申请', guarantor: 'licensed guarantor supports / 有驾照担保人支持'};
const epfText = {none: 'no EPF contribution / 没有扣 EPF', later: 'to follow / 稍后补'};
function docLine(item, files, c) {
  const has = files.some(f => f.category === item.key);
  if (item.key === 'driving_license' && c?.no_driving_licence && !has) return 'Not needed — no driving licence / 没有驾照' + (c.licence_basis ? ' (' + licenceBasis[c.licence_basis] + ')' : '');
  if (item.key === 'epf' && c?.epf_status && !has) return c.epf_status === 'later' ? 'To follow — not needed for handover / 稍后补' : 'Not needed — ' + epfText.none;
  if (item.key === 'utility_bill' && has) return categoryProgress(item, files) + ' · check the address matches the application / 核对地址和申请表一样';
  return categoryProgress(item, files);
}
function exceptionNotice(c) {
  if (!c || (!c.no_driving_licence && !c.epf_status)) return '';
  const parts = [c.no_driving_licence ? '没有驾照 No driving licence' + (c.licence_basis ? ' — ' + licenceBasis[c.licence_basis] : '') : '', c.epf_status ? 'EPF: ' + epfText[c.epf_status] : ''].filter(Boolean);
  return `<p class="financeNotice"><strong>${esc(parts.join(' · '))}</strong>${c.doc_exception_note ? ' · ' + esc(c.doc_exception_note) : ''}. Choose a lender that accepts this and tell the bank when submitting. / 请选接受的贷款公司，送件时告诉银行。</p>`;
}
function exceptionForm(c, kind) {
  return `<form data-action="doc-exceptions" class="financeNoLicence"><fieldset class="field"><legend>Driving licence / 驾照</legend>
    <label class="checkRow"><input type="radio" name="licence" value="" ${!c.no_driving_licence ? 'checked' : ''}><span>Applicant has a licence — must be uploaded / 有驾照（一定要上传）</span></label>
    <label class="checkRow"><input type="radio" name="licence" value="none" ${c.no_driving_licence && !c.licence_basis ? 'checked' : ''}><span>No driving licence / 没有驾照</span></label>
    <label class="checkRow"><input type="radio" name="licence" value="standalone" ${c.licence_basis === 'standalone' ? 'checked' : ''}><span>No licence — stand-alone application / 没驾照，单独申请</span></label>
    <label class="checkRow"><input type="radio" name="licence" value="guarantor" ${c.licence_basis === 'guarantor' ? 'checked' : ''}><span>No licence — licensed guarantor supports / 没驾照，有驾照担保人支持</span></label></fieldset>
    ${kind === 'worker' ? `<fieldset class="field"><legend>EPF</legend>
    <label class="checkRow"><input type="radio" name="epf" value="" ${!c.epf_status ? 'checked' : ''}><span>EPF statement uploaded / required / 要上传 EPF</span></label>
    <label class="checkRow"><input type="radio" name="epf" value="none" ${c.epf_status === 'none' ? 'checked' : ''}><span>No EPF — payslip has no EPF contribution / 没有扣 EPF</span></label>
    <label class="checkRow"><input type="radio" name="epf" value="later" ${c.epf_status === 'later' ? 'checked' : ''}><span>EPF to follow — continue without it now / 稍后补</span></label></fieldset>` : ''}
    ${field('doc_exception_note','Note (optional) / 备注（可不填）','text',c.doc_exception_note || '','maxlength="300"')}
    <button class="secondary">Save document status</button><p class="financeHint">Then save the completeness review again. / 保存后请再保存一次审核。</p></form>`;
}
// Salesman asks the Office to reopen the case for more documents (申请补件).
function supplementRequestHTML(c, sales, office, person) {
  if (!c?.handed_at || c.selected_application_id) return '';
  const pending = c.supplement_requested_at ? `<p class="financeNotice"><strong>Salesman wants to add documents / Salesman 要补件</strong> · ${esc(person(c.supplement_requested_by))} · ${esc(date(c.supplement_requested_at))}</p><ul>${(c.supplement_request || []).map(i => `<li>${esc(i)}</li>`).join('')}</ul>${c.supplement_request_note ? `<p>${esc(c.supplement_request_note)}</p>` : ''}` : '';
  if (sales && !office && c.review_state === 'complete') return `<section class="financeSection" id="supplementRequest"><h2>Request to add documents · 申请补件</h2>
    ${pending ? `${pending}<p class="financeHint">Waiting for the Office to return the case. / 等 Office 退回。</p><form data-action="supplement-request"><input type="hidden" name="cancel" value="1"><button class="textButton">Cancel request</button></form>`
      : `<p class="financeHint">The case is with the Office. Ask them to return it so you can add files to this application. / 案件在 Office，申请退回后才能补件。</p><form data-action="supplement-request">${textArea('sup_items','What do you want to add? One item per line / 要补什么（一行一项）','','required maxlength="4000"')}${textArea('sup_note','Note (optional)','','maxlength="1000"')}<button class="secondary">Request to add documents</button></form>`}</section>`;
  return office && pending ? `<section class="financeSection" id="supplementRequest"><h2>Salesman wants to add documents · Salesman 要补件</h2>${pending}<p class="financeHint">Use “Return to Salesman” below; the items are already filled in. / 用下面的「退回给 Salesman 补料」，要补的东西已帮你填好。</p></section>` : '';
}
// Notes to the office / Salesman (append-only, in case history).
function notesHTML(c, history, canWrite, person) {
  if (!c) return '';
  const notes = history.filter(e => e.event === 'case_note' || e.event === 'returned_to_salesman').slice(0, 20);
  if (!notes.length && !canWrite) return '';
  return `<section class="financeSection" id="caseNotes"><h2>Notes for the office · 给 Office 的补充说明</h2>
    ${notes.length ? `<ul class="financeNotes">${notes.map(e => `<li><strong>${e.event === 'returned_to_salesman' ? 'Returned to Salesman / 退回补料' : 'Note'}</strong> · ${esc(e.actor ? person(e.actor) : '')} · ${esc(date(e.created_at))}${e.note ? `<p>${esc(e.note)}</p>` : ''}${Array.isArray(e.evidence?.missing_items) && e.evidence.missing_items.length ? `<ul>${e.evidence.missing_items.map(i => `<li>${esc(i)}</li>`).join('')}</ul>` : ''}</li>`).join('')}</ul>` : '<p class="financeHint">No notes yet.</p>'}
    ${canWrite ? `<form data-action="case-note">${textArea('case_note','Add a note, e.g. guarantor name, relationship, income / 补充说明，例如担保人姓名、关系、收入','','required minlength="3" maxlength="1000"')}<button class="secondary">Add note</button></form>` : ''}</section>`;
}
function applicationForm(a, {c, files, institutions, staff}) {
  const choices = institutions.filter(i => i.active || i.id === a?.institution_id);
  const assignees = staff.filter(p => p.active !== false && ['office_admin','admin','super_admin'].includes(p.role));
  return `<form data-action="save-application" data-id="${esc(a?.id || '')}"><div class="financeGrid">
    <label class="field"><span>Bank / credit company</span><select name="institution" required><option value="">Choose an institution</option>${options(choices,a?.institution_id)}</select></label>
    <label class="field"><span>Submission channel</span><select name="channel" required><option value="">Choose a confirmed channel</option><option value="portal" ${a?.channel === 'portal' ? 'selected' : ''}>Lender portal</option><option value="email" ${a?.channel === 'email' ? 'selected' : ''}>Email</option></select></label>
    <div class="full"><label class="field"><span>Application assignee (tracking only)</span><select name="assignee" required>${options(assignees,a?.assignee || c.office_admin,'user_id','identity_name')}</select></label><p class="financeStaffIdentity" data-staff-identity aria-live="polite"></p></div>
    ${field('subject','Email subject (email only)','text',a?.email_subject || '', 'maxlength="200"')}
    <div class="full">${textArea('body','Email message (email only)',a?.email_body || '', 'maxlength="5000"')}</div></div>
    <fieldset class="financeChecks"><legend>Documents for this institution</legend>${files.map(file=>check('attachment',file.filename,false,(a?.attachment_ids || []).includes(file.id)).replace('name="attachment"',`name="attachment" value="${esc(file.id)}"`)).join('')}<p class="financeHint">This saves a checklist. It does not attach or send files.</p></fieldset>
    ${textArea('missing','Institution-specific missing documents, one per line',(a?.missing_documents || []).join('\n'),'maxlength="6000"')}
    ${textArea('note','Internal application note',a?.note || '')}
    <button class="secondary">${a ? 'Save draft changes' : 'Create application draft'}</button></form>`;
}
function applicationHTML(a, {c, files, institutions, staff, person, canProcess, office, history}) {
  const events = history.filter(e=>e.application_id===a.id);
  const i = institutions.find(i=>i.id===a.institution_id), selected=c.selected_application_id===a.id;
  const canEdit=canProcess && ['draft','ready'].includes(a.status);
  const submitted=!!a.submitted_at, portal=portalURL(a.portal_url);
  const destinationCurrent=!!i?.active && a.institution_revision === i.revision;
  const canUsePrepared=canProcess && destinationCurrent && a.status==='ready';
  return `<article class="financeApplication" id="application-${esc(a.id)}"><header><div><h3>${esc(a.institution_name || i?.name || 'Institution')}</h3><span class="financeDraftBadge">${esc(a.status === 'ready' ? 'Reviewed, not submitted' : label(a.status))}</span>${selected ? '<p class="selectedOffer">Customer-selected offer</p>' : ''}</div><p>${esc(label(a.channel))}</p></header>
    <dl><div><dt>Assignee</dt><dd>${esc(person(a.assignee))}</dd></div><div><dt>Submitted</dt><dd>${esc(date(a.submitted_at))}</dd></div><div><dt>Reference</dt><dd>${esc(a.external_reference || 'Not recorded')}</dd></div>${a.offer_amount != null ? `<div><dt>Offer amount</dt><dd>${rm(a.offer_amount)}</dd></div><div><dt>Rate, lender-stated %</dt><dd>${esc(a.offer_rate)}%</dd></div><div><dt>Tenure</dt><dd>${esc(a.offer_tenure_months)} months</dd></div>` : ''}</dl>
    ${a.missing_documents?.length ? `<p>Missing: ${a.missing_documents.map(esc).join(' · ')}</p>` : ''}
    ${i?.required_documents?.length ? `<p class="financeHint">Institution checklist: ${i.required_documents.map(esc).join(' · ')}</p>` : ''}
    ${!submitted && !destinationCurrent ? '<p class="financeNotice">Institution configuration changed or is inactive. Refresh the draft and repeat the review before using a destination or recording submission.</p>' : ''}
    ${a.channel==='portal' ? `<p>${portal && canUsePrepared ? `<button class="secondary" data-portal="${esc(a.id)}">Open configured lender portal ↗</button>` : portal ? 'Recorded portal: '+esc(portal) : 'No verified HTTPS portal configured.'}</p><p class="financeHint">${submitted ? 'Historical destination. Submission was recorded by staff.' : canUsePrepared ? 'Download the needed files below, sign in to the lender portal yourself, and submit there. Return with the actual reference and submission time.' : 'Review the prepared application before using this portal for submission.'}</p>` : submitted || destinationCurrent ? `<details ${submitted ? '' : `data-email="${esc(a.id)}"`}><summary>${submitted ? 'Recorded email & attachment checklist' : 'Review prepared email & attachment checklist'}</summary><div ${submitted ? '' : 'data-email-body hidden'}><p>Recipient snapshot: ${esc(a.email_to || 'Not configured')}</p><textarea class="financeEmailReview" aria-label="Prepared email review" readonly>${esc(emailReviewText(a,i,a.attachment_manifest || files))}</textarea><p class="financeHint">${submitted ? 'Historical preparation snapshot. The successful send was explicitly confirmed by staff; E2 did not send it.' : canUsePrepared ? 'Copy the reviewed text into your approved email tool and attach each listed file manually. Confirm the destination and authority to share the documents before sending. A prepared email is not a submitted application.' : 'Internal preparation only. Save and review the application before using it for a real email. No email has been sent.'}</p></div></details>` : ''}
    ${a.submission_evidence ? `<p class="financeHint">Recorded submission evidence: ${esc(a.submission_evidence)}</p>` : ''}
    ${a.note ? `<p class="financeHistoryNote">Latest note / rate basis: ${esc(a.note)}</p>` : ''}<p class="financeHint">Last updated: ${esc(date(a.updated_at || a.created_at))}</p>
    <p class="financeHint">Next follow-up / 下次跟进（MYT）：${esc(a.next_followup_on || 'Not scheduled / 未安排')}${a.followup_note ? '<br>'+esc(a.followup_note) : ''}</p>
    ${office && submitted && ['submitted','under_review','needs_information'].includes(a.status) ? `<details><summary>Follow-up date / 跟进安排</summary><form data-action="followup" data-id="${esc(a.id)}"><label class="field"><span>Follow-up action / 跟进操作</span><select name="action"><option value="schedule">Schedule or reschedule / 安排或更改日期</option>${a.next_followup_on ? '<option value="complete">Record completed follow-up / 记录已跟进</option><option value="cancel">Cancel reminder / 取消提醒</option>' : ''}</select></label>${field('next_date','Next follow-up date / 下次跟进日期（MYT）','date',a.next_followup_on || '','required')}${textArea('note','Follow-up note or reason / 跟进记录或原因','','required minlength="10" maxlength="2000"')}<p class="financeHint">Use today or the next 366 days, Malaysia time. On completion, leave the date blank to finish this reminder, or choose the next date. This records internal follow-up only; lender status is unchanged.<br>可选今天或未来 366 天。记录已跟进时，日期留空即结束本次提醒，也可安排下一次。银行进度请另行更新。</p><button class="secondary">Save follow-up / 保存跟进</button></form></details>` : ''}
    ${canEdit ? `<details><summary>Edit prepared application</summary>${applicationForm(a,{c,files,institutions,staff})}</details>` : ''}
    ${canProcess && destinationCurrent && a.status==='draft' ? `<details><summary>Review before submission</summary><form data-action="review-application" data-id="${esc(a.id)}">${textArea('note','Document and destination review note','','required')}${check('review','I have checked this institution, submission channel, destination and selected attachments.')}<button class="secondary">Mark reviewed, not submitted</button></form></details>` : ''}
    ${canUsePrepared ? `<details><summary>Record an actual ${a.channel==='email'?'email sent':'portal submission'}</summary><form data-action="submission" data-id="${esc(a.id)}"><p class="financeNotice">Only record a completed action. This form does not send email or submit to a lender. For email, check the sent message and attachment list in your email tool first.</p><div class="financeGrid">${field('time','Actual submission time (your local time)','datetime-local',localDateTime(new Date()),'required step="1"')}${field('reference','Lender reference / sent-message reference','text','','required maxlength="200"')}</div>${textArea('evidence',a.channel==='email'?'Human confirmation: sent-message reference, recipient and evidence of successful sending':'Human confirmation: portal result and reference evidence','','required')}${check('confirmed',a.channel==='email'?'I personally verified this email was sent successfully with the reviewed attachments.':'I personally confirmed successful submission on the lender portal.')}<button class="primary">Record completed submission</button></form></details>` : ''}
    ${office && submitted && !selected ? `<details><summary>Record lender follow-up / offer</summary><form data-action="outcome" data-id="${esc(a.id)}"><label class="field"><span>Lender-reported status</span><select name="status">${['under_review','needs_information','approved','rejected','withdrawn'].map(s=>`<option value="${s}" ${a.status===s?'selected':''}>${esc(label(s))}</option>`).join('')}</select></label>${textArea('missing','Missing documents requested by lender, one per line',(a.missing_documents || []).join('\n'),'maxlength="6000"')}<div class="financeGrid">${field('amount','Offered amount (RM)','number',a.offer_amount??'','min="1" max="100000000" step="0.01"')}${field('rate','Lender-stated annual rate (%)','number',a.offer_rate??'','min="0" max="100" step="0.001"')}${field('tenure','Offered tenure (months)','number',a.offer_tenure_months??'','min="1" max="120" step="1"')}</div>${textArea('note','Actual lender response and rate basis / conditions','','required')}<p class="financeHint">Record whether the rate is flat or effective and any conditions in the note. No eligibility decision is made by E2.</p><button class="secondary">Record follow-up</button></form></details>` : ''}
    ${office && a.status==='approved' && !selected ? `<details><summary>Record this as the customer’s selected offer</summary><form data-action="select" data-id="${esc(a.id)}">${textArea('instruction','Customer instruction: when and how this offer was chosen','','required')}${check('choice','The customer explicitly chose this offer. Recording it does not accept a lender contract or disburse funds.')}<button class="primary">Record customer-selected offer</button></form></details>` : ''}
    <details data-application-history><summary>Application history (${events.length})</summary><p class="financeHint">Newest records first. These are staff-recorded events; earlier terms and missing items describe that point in time.</p>${historyHTML(events,person)}</details>
    </article>`;
}
function historyHTML(events, person, applications) {
  const titles = {
    followup_schedule:'Follow-up scheduled / 已安排跟进', followup_complete:'Follow-up completed / 已记录跟进', followup_cancel:'Follow-up cancelled / 已取消提醒', followup_closed:'Follow-up ended / 跟进提醒已结束',
    case_opened:'Case tracking started', legacy_case_adopted:'Legacy handover adopted', case_renamed:'Case renamed',
    sales_review_complete:'Salesman review completed', missing_information:'Missing information recorded',
    coordinator_handoff:'Handed over to coordinator', submission_admin_assigned:'Submission Admin assigned',
    application_draft_saved:'Application draft saved', submission_reviewed:'Submission preparation reviewed',
    actual_submission_recorded:'Actual submission recorded', customer_offer_selected:'Customer offer choice recorded',
    source_changed:'Customer details or documents changed', financier_under_review:'Lender review in progress',
    returned_to_salesman:'Returned to Salesman for more information / 退回给 Salesman 补料', supplement_requested:'Salesman asked to add documents / Salesman 申请补件', supplement_request_cancelled:'Add-documents request cancelled / 取消申请补件', case_note:'Note / 补充说明', document_exceptions_updated:'Document status updated / 文件状态更新',
    case_vehicle_set:'Vehicle recorded / 已定车', vehicle_changed_after_submission:'Vehicle changed after submission / 送件后换车', vehicle_change_notified:'Bank told about vehicle change / 已通知银行换车', submission_vehicle:'Vehicle at submission / 送件车辆',
    financier_needs_information:'Lender requested information', financier_approved:'Lender approval recorded',
    financier_rejected:'Lender rejection recorded', financier_withdrawn:'Withdrawal recorded',
  };
  return `<ol class="financeTimeline">${events.map(e=>{
    const evidence=e.evidence || {}, application=applications?.find(a=>a.id===e.application_id);
    const outcome=['financier_under_review','financier_needs_information','financier_approved','financier_rejected','financier_withdrawn'].includes(e.event);
    const missing=outcome ? evidence.missing_documents : e.event==='missing_information' ? evidence.missing_items : null;
    const terms=['financier_approved','customer_offer_selected'].includes(e.event) && [evidence.offer_amount,evidence.offer_rate,evidence.offer_tenure_months].every(v=>v!=null);
    // Show only supported evidence fields from this event. Never backfill older
    // terms, missing items or references from the application's current state.
    return `<li><strong>${esc(titles[e.event] || e.event)}</strong>${application ? `<p><a href="#application-${esc(application.id)}">${esc(application.institution_name || 'Institution application')}</a></p>` : applications && e.application_id ? '<p>Institution application unavailable</p>' : ''}<small>${esc(date(e.created_at))}${e.actor ? ' - '+esc(person(e.actor)) : ''}</small>
      ${e.event==='actual_submission_recorded' ? `<p>Recorded reference: ${esc(evidence.external_reference || 'Not recorded')}<br>Actual submission time: ${esc(date(evidence.submitted_at))}${evidence.channel ? '<br>Channel: '+esc(label(evidence.channel)) : ''}</p>` : ''}
      ${Array.isArray(missing) ? missing.length ? `<p>Missing items at this update:</p><ul>${missing.map(item=>`<li>${esc(item)}</li>`).join('')}</ul>` : '<p>No missing items recorded at this update.</p>' : ''}
      ${e.event==='customer_offer_selected' && evidence.institution_name ? `<p>Recorded institution: ${esc(evidence.institution_name)}</p>` : ''}
      ${terms ? `<p>Recorded offer: ${rm(evidence.offer_amount)} / ${esc(evidence.offer_rate)}% / ${esc(evidence.offer_tenure_months)} months</p>` : ''}
      ${e.event.startsWith('followup_') ? `<p>Previous date / 原日期：${esc(evidence.previous_date || '—')} · Next date / 下次日期：${esc(evidence.next_date || '—')} (MYT)${evidence.status ? ' · '+esc(label(evidence.status)) : ''}</p>` : ''}
      ${e.note ? `<p class="financeHistoryNote">${esc(e.note)}</p>` : ''}</li>`;
  }).join('') || `<li>${applications ? 'No events yet.' : 'No application events recorded yet.'}</li>`}</ol>`;
}
function institutionHTML(institutions) {
  const form = i => `<form data-action="institution" data-id="${esc(i?.id || '')}"><div class="financeGrid">${field('name','Institution display name','text',i?.name || '','required maxlength="120"')}<label class="field"><span>Institution type</span><select name="kind"><option value="bank">Bank</option><option value="credit_company" ${i?.kind==='credit_company'?'selected':''}>Credit company</option></select></label>${field('portal','Verified HTTPS portal URL','url',i?.portal_url || '','maxlength="1000"')}${field('email','Verified financing email recipient','email',i?.email_to || '','maxlength="254"')}</div>${textArea('required','Required documents, one per line',(i?.required_documents || []).join('\n'),'maxlength="6000"')}${check('active','Available for new applications',false,i?.active??true)}<p class="financeHint">Verify destinations with the institution before enabling. Do not enter credentials, customer details or tokens. This configuration does not send anything.</p><button class="secondary">Save institution configuration</button></form>`;
  return `<section class="financeSection"><details><summary>Institution settings · Super Admin</summary>${institutions.map(i=>`<details><summary>${esc(i.name)}${i.active?'':' · inactive'}</summary>${form(i)}</details>`).join('')}<details><summary>Add a verified institution</summary>${form(null)}</details></details></section>`;
}
async function verifyPreparation(application) {
  const run=epoch, c=snapshot?.workspace?.case;
  if(!user || !c) throw Error('Refresh the case before continuing.');
  const fresh=await api.load(sourceKind,sourceId);
  if(run!==epoch || !user) return false;
  const next=fresh.workspace?.applications.find(a=>a.id===application.id);
  const institution=fresh.workspace?.institutions.find(i=>i.id===application.institution_id);
  if(!next || next.revision!==application.revision || fresh.workspace.case.revision!==c.revision || !institution?.active || institution.revision!==application.institution_revision || fresh.workspace.case.review_state!=='complete') throw Error('Case or institution configuration changed. Refresh the case and repeat the review before using a submission destination.');
  return true;
}
main.addEventListener('toggle', async event=>{
  const details=event.target.closest('details[data-email]');
  if(!details || event.target!==details) return;
  const body=details.querySelector('[data-email-body]'); body.hidden=true;
  // Every open/close invalidates older checks, including late failures.
  const checkToken={}; emailChecks.set(details,checkToken);
  const current=()=>emailChecks.get(details)===checkToken && details.isConnected && details.open && !document.hidden;
  if(!details.open || !snapshot || !user) return;
  const app=snapshot.workspace.applications.find(a=>a.id===details.dataset.email);
  try {if(app && await verifyPreparation(app) && current()) body.hidden=false;}
  catch(e){if(current()){details.open=false;error(e.message);}}
},true);
document.addEventListener('visibilitychange',()=>{
  if(document.hidden) main.querySelectorAll('details[data-email]').forEach(details=>{emailChecks.delete(details);details.open=false;details.querySelector('[data-email-body]').hidden=true;});
});
main.addEventListener('click', async event => {
  const portalButton=event.target.closest('[data-portal]');
  if(portalButton && !busy && snapshot && user){
    const app=snapshot.workspace.applications.find(a=>a.id===portalButton.dataset.portal),run=epoch;
    // Reserve a blank tab during the click gesture (Safari blocks late popups).
    // Detach its opener immediately; no lender destination is loaded until the
    // fresh server snapshot validates this preparation. Close on every failure.
    const popup=window.open('about:blank','_blank');
    if(!popup){error('The browser blocked the portal tab. Allow popups for E2 and try again.');return;}
    popup.opener=null;
    let navigated=false;lock(true);
    try {if(app && await verifyPreparation(app)){const url=portalURL(app.portal_url);if(url){popup.location.replace(url);navigated=true;}}}
    catch(e){if(run===epoch&&user)error(e.message);}
    finally {if(!navigated)popup.close();if(user)lock(false);}
    return;
  }
  const stockSearch=event.target.closest('[data-stock-search]');
  if(stockSearch && !busy && snapshot && user){
    const form=stockSearch.closest('form'),query=String(form.elements.q.value||'').trim(),run=epoch;
    stockSearch.disabled=true;
    try{
      const rows=await api.searchStock(query);if(run!==epoch||!user)return;
      stockResults=rows;const select=form.elements.vehicle,current=select.value;
      const keep=[...select.options].filter(o=>o.value&&o.value!=='outside'&&o.value===current);
      select.innerHTML=`<option value="">${rows.length?'Choose the car':'No stock car found — choose “not in stock” if needed'}</option>`+keep.map(o=>o.outerHTML).join('')+rows.filter(r=>r.vehicle_id!==current).map(r=>stockOption(r,false)).join('')+'<option value="outside">不在库存 Not in stock (test loan / pre-order)</option>';
      select.value=current;
    }catch(e){if(run===epoch&&user)error(e.message);}
    finally{stockSearch.disabled=false;}
    return;
  }
  const button=event.target.closest('[data-file]');
  if (!button || busy || !snapshot || !user) return;
  const file=snapshot.files.find(file=>file.id===button.dataset.file), run=epoch;
  if(file) void preview.open(file,()=>run===epoch&&!!user);
});
function updateStaffIdentity(form) {
  const select=form.querySelector('select[name="office"],select[name="assignee"]');
  const hint=form.querySelector('[data-staff-identity]');
  if(hint && select) hint.textContent=select.value
    ? 'Selected account / 所选账号：'+select.selectedOptions[0].textContent
    : 'No staff selected / 尚未选择员工。';
}
function updateAssignmentChoice(form) {
  const selected=form.elements.namedItem('office').value;
  const unchanged=selected===form.dataset.currentAdmin;
  form.querySelector('button.primary').disabled=!selected || unchanged;
  form.querySelector('[data-assignment-hint]').textContent=!selected
    ? 'Choose the responsible Admin / 请选择负责人。'
    : unchanged ? 'This Admin is already assigned. Choose a different Admin to reassign / 当前负责人未改变，无需重复保存。'
    : 'Review the reason and confirm access before saving / 请填写原因并确认权限后保存。';
}
main.addEventListener('input',updateUnsaved);
main.addEventListener('change',updateUnsaved);
main.addEventListener('change', event => {const select=event.target.closest('form[data-action="case-vehicle"] select[name="vehicle"]');if(select)select.form.querySelector('[data-outside]').hidden=select.value!=='outside';});
main.addEventListener('change', event => {
  const form=event.target.closest('form[data-action]');
  if(form?.dataset.action==='followup' && event.target.name==='action' && !busy){const input=form.elements.namedItem('next_date');input.value='';input.disabled=event.target.value==='cancel';input.required=event.target.value==='schedule';updateUnsaved();return;}
  if(!form || busy || !['office','assignee'].includes(event.target.name)) return;
  updateStaffIdentity(form);
  if(form.dataset.action==='assign-admin') updateAssignmentChoice(form);
});
main.addEventListener('submit', event => {
  const form=event.target.closest('form[data-action]'); if(!form) return; event.preventDefault();
  if(busy||!snapshot) return;
  const save=(action,message)=>change(action,message,form);
  if(form.dataset.action==='adopt-legacy'){const values=new FormData(form);return void save(()=>api.adoptLegacy(sourceKind,snapshot.source,String(values.get('reason')||'').trim()),'Legacy handover adopted. The existing Admin is retained; a fresh Salesman review is required before new lender applications.');}
  if(!snapshot.workspace) return;
  const values=new FormData(form), get=name=>String(values.get(name)||'').trim(), c=snapshot.workspace.case;
  const app=snapshot.workspace.applications.find(a=>a.id===form.dataset.id);
  try {
    switch(form.dataset.action) {
      case 'review': {
        // "COMPLETE" written as a missing item would itself block the case.
        const notMissing=items(get('missing')).filter(item=>/^(complete|completed|ok|okay|nil|none|no|done|n\/a|na|-+|齐|完成|没有)$/i.test(item.trim()));
        if(notMissing.length) throw Error(`“${notMissing[0]}” is not a missing item. When nothing is missing, leave Missing items empty and tick both checks. / 文件齐了，缺件那格请留空。`);
        return void save(()=>api.review(c,{details_checked:values.has('details'),documents_checked:values.has('documents'),missing_items:items(get('missing')),review_note:get('note')}));
      }
      case 'supplement-request': {
        if(get('cancel')) return void save(()=>api.requestSupplement(c,[],''),'Request cancelled.');
        return void save(()=>api.requestSupplement(c,items(get('sup_items')),get('sup_note')),'Request sent. The case is now in the Office queue “Salesman wants to add documents”.');
      }
      case 'return-to-sales': return void save(()=>api.returnToSales(c,items(get('items')),get('return_note')),'Returned to the Salesman. The case is now in Missing documents until the Salesman saves the review again.');
      case 'case-note': return void save(()=>api.addCaseNote(c,get('case_note')),'Note added to the case.');
      case 'case-vehicle': {
        const choice=get('vehicle');
        if(!choice) throw Error('Choose the car, or “not in stock”.');
        const outside=choice==='outside';
        if(outside&&!get('outside')) throw Error('Describe the car not in stock: model and year.');
        return void save(()=>api.setCaseVehicle(c,{stock:outside?null:choice,outside:outside?get('outside'):null,outside_plate:outside?get('outside_plate'):null,
          price:get('price')?Number(get('price')):null,confirmed_with:get('confirmed_with'),note:get('note')}),'Vehicle saved. Review prepared bank applications again before submitting.');
      }
      case 'doc-exceptions': {
        const licence=get('licence');
        return void save(()=>api.setDocExceptions(c,{no_licence:!!licence,basis:['standalone','guarantor'].includes(licence)?licence:null,epf:get('epf')||null,note:get('doc_exception_note')}),'Document status saved. Save the completeness review again.');
      }
      case 'vehicle-notice': return void save(()=>api.ackVehicleNotice(c,get('note')),'Recorded that the bank was told about the vehicle change.');
      case 'handoff': return void save(()=>api.handoff(c,get('office'),get('note')),'Complete case handed over to the receiving coordinator.');
      case 'assign-admin': if(!get('office') || get('office')===c.office_admin){updateAssignmentChoice(form);return} return void save(()=>api.assignAdmin(c,get('office'),get('note')),'Submission Admin assignment saved.');
      case 'save-application': {
        const payload={institution_id:get('institution'),assignee:get('assignee'),channel:get('channel'),email_subject:get('subject'),email_body:get('body'),attachment_ids:values.getAll('attachment'),missing_documents:items(get('missing')),note:get('note')};
        return void save(()=>api.saveApplication(c,app,payload),'Draft saved. No application has been submitted.');
      }
      case 'review-application': return void save(()=>api.reviewApplication(app,get('note')),'Application reviewed. Complete the actual submission outside E2 before recording it.');
      case 'submission': {
        const payload={submitted_at:isoDateTime(get('time')),external_reference:get('reference'),evidence:get('evidence')};
        return void save(()=>api.recordSubmission(app,payload),'Your confirmed submission has been recorded.');
      }
      case 'followup': return void save(()=>api.saveFollowup(app,{action:get('action'),next_date:get('next_date')||null,note:get('note')}),'Follow-up saved / 跟进已保存。');
      case 'outcome': {
        const payload={next_status:get('status'),missing_documents:items(get('missing')),offer_amount:offerNumber(get('amount'),'amount',1e8),offer_rate:offerNumber(get('rate'),'rate',100),offer_tenure_months:offerNumber(get('tenure'),'tenure',120),note:get('note')};
        return void save(()=>api.outcome(app,payload));
      }
      case 'select': return void save(()=>api.selectOffer(c,app,get('instruction')),'The customer’s selected offer has been recorded.');
      case 'institution': {
        const institution=snapshot.workspace.institutions.find(i=>i.id===form.dataset.id);
        if(get('portal')&&!portalURL(get('portal'))) throw Error('Use a verified public HTTPS portal URL without credentials or a fragment.');
        if(get('email')&&!emailAddress(get('email'))) throw Error('Enter one verified email address without extra headers or recipients.');
        const payload={name:get('name'),kind:get('kind'),portal_url:get('portal')||null,email_to:get('email')||null,required_documents:items(get('required')),active:values.has('active')};
        return void save(()=>api.saveInstitution(institution,payload));
      }
    }
  } catch(e) {error(e.message);}
});
$('financeSignOut').onclick=async()=>{if(!confirmDiscard())return;try{await api.signOut();gate('Signed out.')}catch(e){gate(e.message)}};
api?.db?.auth.onAuthStateChange((event, session)=>{
  if (session?.user?.id) observedAuthUser=session.user.id;
  if(event==='SIGNED_OUT'){observedAuthUser=null;gate('Sign in with your staff account.');}
  else if(user && observedAuthUser !== undefined && observedAuthUser !== user.id) gate('Sign in with your staff account.');
});
window.addEventListener('beforeunload',event=>{if(user && (saving || hasUnsaved())){event.preventDefault();event.returnValue='';}});
window.addEventListener('pagehide',()=>{epoch++;saving=false;formBaselines.clear();preview.close();snapshot=null;main.replaceChildren();});
window.addEventListener('pageshow',event=>{if(event.persisted)location.reload()});
if(!enabled){
  main.innerHTML=`<section class="financeIntro"><h1>Financing case tracking is not enabled yet.</h1><p>Continue using the existing staff application pages while setup is reviewed.</p><div class="financeActions"><a class="primary" href="intake-workspace.html">Customer intake ↗</a><a class="secondary" href="loans.html">Registered applications ↗</a></div></section>`;
}else try {
  if(!['intake','loan'].includes(sourceKind)||!uuid(sourceId)) throw Error('Open a financing case from Customer intake or Registered applications.');
  const run=epoch, signedIn=await api.who();
  if(run===epoch){
    if(observedAuthUser !== undefined && observedAuthUser !== signedIn.id) gate('Your signed-in account changed. Open this case again with your staff account.');
    else {user=signedIn;$('financeSignOut').hidden=false;await refresh();}
  }
} catch(e){gate(e.message)}
