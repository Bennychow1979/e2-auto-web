import {financingEnabled} from './financing-feature.mjs';
import {esc} from './loan-ui.js';
import {label} from './financing-core.mjs';
import {createOverviewApi,PAGE_SIZE} from './financing-overview-data.mjs?v=supplement-1';
const main=document.getElementById('overviewMain'),signOut=document.getElementById('overviewSignOut');
let api,user,epoch=0,page=0,task='all',filter='all',progress='all',search='';
const progressLabels={all:'All lender states / 全部银行进度',needs_information:'Missing information / 银行待补件',under_review:'Under review / 银行审核中',submitted:'Submitted / 已向银行提交',approved:'Approved / 银行已批',rejected:'Rejected / 银行拒绝',withdrawn:'Withdrawn / 已撤回',draft:'Application draft / 银行申请草稿',ready:'Ready, not submitted / 已检查，尚未提交'};
const taskLabels={all:'All handed-over cases / 全部已交接',unassigned:'Waiting for Admin / 待分派',new:'New — not started / 新案件未开始',supplement:'Salesman wants to add documents / Salesman 要补件',needs_information:'Missing documents / 待补件',awaiting_lender:'Awaiting lender reply / 等待银行回复',today:'Follow up today / 今天要跟进',overdue:'Overdue follow-up / 已逾期'};
const taskDescriptions={all:'Within your current access / 仅显示你有权查看的案件',unassigned:'No Office Admin assigned yet / 尚未指定 Office Admin',new:'Assigned to an Admin, no bank application yet / 已分派，还没开银行申请',supplement:'Salesman asked to return the case to add documents / Salesman 申请退回补件',needs_information:'Salesman missing information or bank document request / Salesman 缺件或银行补件',awaiting_lender:'Submitted or under review; approved cases are excluded unless another bank is still waiting / 已提交或审核中；已批银行不计入',today:'Scheduled for today, Malaysia time / 按马来西亚日期，今天应跟进',overdue:'Past due date, earliest first / 已超过跟进日期，逾期最久优先'};
const taskBankMatch=a=>['today','overdue'].includes(task)?a.followup_state===task:task==='needs_information'?a.status==='needs_information':task==='awaiting_lender'&&['submitted','under_review'].includes(a.status);
function clearTaskCounts(){main.querySelectorAll('[data-task-count]').forEach(el=>el.textContent='—');document.getElementById('overviewStatus')?.replaceChildren();}
function updateTaskSelection(){main.querySelectorAll('[data-task]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.task===task)));document.getElementById('overviewTaskHint').textContent=taskLabels[task]+' · '+taskDescriptions[task];}
const date=v=>v?new Date(v).toLocaleString('en-MY'):'Not recorded';
function gate(message){epoch++;user=null;signOut.hidden=true;main.innerHTML=`<h1>Financing overview</h1><p role="status">${esc(message)}</p><a href="portal.html">Staff sign in</a>`}
function shell(){main.innerHTML=`<section class="overviewIntro"><span class="eyebrow">案件进度总览 · FINANCING</span><h1>Case assignment &amp; progress.</h1><p>查看待分派案件、负责人及各银行进度。<br>Only handed-over cases within your current access. Private drafts and cases awaiting handover are not included.</p></section><section class="overviewTasks" aria-labelledby="overviewTasksTitle"><h2 id="overviewTasksTitle">Follow-up tasks / 跟进待办</h2><nav class="overviewTaskGrid" aria-label="Case task queues">${Object.entries(taskLabels).map(([key,title])=>`<button type="button" class="overviewTask" data-task="${key}" aria-pressed="${key===task}"><span>${esc(title)}</span><strong data-task-count="${key}">—</strong></button>`).join('')}</nav><p class="overviewHint">All accessible handed-over cases; counts ignore filters and may overlap. / 全部可见的已交接案件；数字不随筛选变化，同案可跨类。未安排日期不会计入逾期。</p></section><p id="overviewTaskHint" class="overviewHint"></p><form id="overviewFilters" class="overviewFilters"><label>Assignment / 分派状态<select id="overviewFilter"><option value="all">All handed-over cases / 全部已交接</option><option value="unassigned">Waiting for Admin / 待分派</option><option value="assigned">Admin assigned / 已分派</option></select></label><label>Lender progress / 银行进度<select id="overviewProgress">${Object.entries(progressLabels).map(([value,title])=>`<option value="${value}">${esc(title)}</option>`).join('')}</select></label><label>Case name / 案件名称<input id="overviewSearch" maxlength="100" placeholder="Search case name" value="${esc(search)}"></label><button class="primary">Apply / 查询</button><button type="button" id="overviewRefresh" class="secondary">Refresh / 刷新</button></form><p class="overviewHint" id="overviewFilterHint">A case matches when at least one bank has the selected status; all its bank records remain visible. / 任一银行符合进度即列出案件，其他银行记录仍保留显示。</p><p id="overviewStatus" role="status" aria-live="polite"></p><div id="overviewRows"></div><nav class="overviewPaging" aria-label="Case pages"><button id="overviewPrevious" class="secondary">Previous</button><span id="overviewPage"></span><button id="overviewNext" class="secondary">Next</button></nav><p class="overviewHint">Open a case to assign or reassign its Submission Admin and record follow-up. Approval does not mean disbursement or vehicle delivery.</p>`;
 updateTaskSelection();
 main.querySelectorAll('[data-task]').forEach(button=>button.onclick=()=>{task=button.dataset.task;filter='all';progress='all';search='';page=0;document.getElementById('overviewFilter').value=filter;document.getElementById('overviewProgress').value=progress;document.getElementById('overviewSearch').value='';updateTaskSelection();void refresh();});
 document.getElementById('overviewFilter').value=filter;
 document.getElementById('overviewProgress').value=progress;
 document.getElementById('overviewFilters').onsubmit=e=>{e.preventDefault();filter=document.getElementById('overviewFilter').value;progress=document.getElementById('overviewProgress').value;search=document.getElementById('overviewSearch').value.trim();page=0;void refresh()};
 document.getElementById('overviewRefresh').onclick=()=>void refresh();
 document.getElementById('overviewPrevious').onclick=()=>{if(page>0){page--;void refresh()}};
 document.getElementById('overviewNext').onclick=()=>{page++;void refresh()};
}
function card(c,data){
 const person=id=>{if(!id)return 'Not assigned / 未分派';const p=data.profiles.find(x=>x.user_id===id);return `${esc(p?.display_name||'Staff account')}<small>${esc(id)}</small>`};
 const apps=data.applications.filter(a=>a.case_id===c.id);
 const source=c.intake_id?'intake':'loan',id=c.intake_id||c.loan_id;
 const url=`financing-case.html?source=${source}&amp;id=${encodeURIComponent(id)}`;
 const assign=user.role==='super_admin'||user.is_dispatcher;
 return `<article class="overviewCard"><span class="overviewBadge ${c.office_admin?'':'pending'}">${c.office_admin?'Admin assigned / 已分派':'Waiting for Admin / 待分派'}</span><h2>${esc(c.case_name)}</h2><p class="overviewMeta">${source==='intake'?'Customer intake':'Registered application'} · Handed over ${esc(date(c.handed_at))}</p><div class="overviewPeople"><p><strong>Salesman</strong><br>${person(c.salesperson)}</p><p><strong>Coordinator / 协调员</strong><br>${person(c.coordinator)}</p><p><strong>Office Admin</strong><br>${person(c.office_admin)}</p></div>${c.review_state==='needs_information'&&c.missing_items?.length?`<p class="overviewWarning">Salesman missing items / Salesman 待补：${esc(c.missing_items.join('; '))}</p>`:''}${c.review_state!=='complete'?'<p class="overviewWarning">Salesman review required before further submissions / 需要 Salesman 重新检查资料</p>':''}<h3>Lender progress / 银行进度</h3>${apps.length?`<ul class="overviewBanks">${apps.map(a=>`<li>${taskBankMatch(a)?'<span class="overviewBadge taskMatch">To follow up / 待跟进</span> ':''}${progress!=='all'&&a.status===progress?'<span class="overviewBadge">Matches filter / 符合筛选</span> ':''}<strong>${esc(a.institution_name)}</strong> · ${esc(a.status==='ready'?'Ready, not submitted':label(a.status))}<span class="overviewMeta"> · ${esc(date(a.updated_at))}</span>${a.next_followup_on?`<p class="overviewFollowup">${a.followup_state==='overdue'?'Overdue / 已逾期 · ':a.followup_state==='today'?'Due today / 今天跟进 · ':''}Next follow-up / 下次跟进：${esc(a.next_followup_on)} (MYT)${a.followup_note?'<br>'+esc(a.followup_note):''}</p>`:''}${a.status==='needs_information'&&a.missing_documents?.length?`<p>Missing / 待补：${esc(a.missing_documents.join('; '))}</p>`:''}</li>`).join('')}</ul>`:`<p>${data.partial?'Open case for lender records.':'No lender applications recorded yet / 尚未建立银行申请'}</p>`}<div class="overviewActions"><a class="primary" href="${url}${assign&&!c.office_admin?'#assignment':''}">${assign&&!c.office_admin?'Open & assign Admin / 打开并分派':'Open case / 打开案件'}</a></div></article>`;
}
async function refresh(){
 const run=++epoch;
 document.getElementById('overviewRows').replaceChildren();clearTaskCounts();
 document.getElementById('overviewStatus').textContent='Loading current cases…';
 main.querySelectorAll('button').forEach(b=>b.disabled=true);
 try{
  const current=await api.who();if(run!==epoch)return;
  if(user&&current.id!==user.id){gate('Account changed. Reload this page.');return}user=current;
  const [data,totals]=await Promise.all([api.list({task,filter,progress,search,page}),api.totals()]);if(run!==epoch)return;
  main.querySelectorAll('[data-task-count]').forEach(el=>el.textContent=String(totals[el.dataset.taskCount]));
  document.getElementById('overviewRows').innerHTML=data.cases.map(c=>card(c,data)).join('');
  document.getElementById('overviewStatus').textContent=data.cases.length?`${data.count??'Unknown'} matching cases${task==='all'?'':' · '+taskLabels[task]}${progress==='all'?'':' · '+progressLabels[progress]} · Showing ${page*PAGE_SIZE+1}-${page*PAGE_SIZE+data.cases.length}${data.partial?' · Lender summary is incomplete. Open each case for its full current records.':''}`:'No handed-over cases match this filter / 没有符合条件的已交接案件';
  document.getElementById('overviewPage').textContent=`Page ${page+1}`;
  main.querySelectorAll('button').forEach(b=>b.disabled=false);
  document.getElementById('overviewPrevious').disabled=page===0;
  document.getElementById('overviewNext').disabled=data.count==null?data.cases.length<PAGE_SIZE:(page+1)*PAGE_SIZE>=data.count;
 }catch(e){if(run!==epoch)return;gate(e.message||'Could not load cases. Reload to retry.');}
}
if(!financingEnabled())gate('Financing is not enabled.');
else try{
 const {db}=await import('./e2-data.js?v=overview-1');api=createOverviewApi(db);
 api.auth.onAuthStateChange((event,session)=>{if(event==='SIGNED_OUT'||user&&session?.user?.id!==user.id)gate('Sign in with your staff account.');});
 const start=++epoch,current=await api.who();
 if(start===epoch){user=current;signOut.hidden=false;shell();await refresh();}
}catch(e){gate(e.message||'Staff access required.');}
signOut.onclick=async()=>{gate('Signing out…');try{await api.signOut();gate('Signed out.')}catch{gate('Sign-out could not be confirmed. Reload and try again.')}};
document.addEventListener('visibilitychange',()=>{if(!api||!user)return;if(document.hidden){epoch++;document.getElementById('overviewRows')?.replaceChildren();clearTaskCounts();}else void refresh();});
