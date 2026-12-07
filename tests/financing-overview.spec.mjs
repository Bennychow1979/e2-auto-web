import {test,expect} from '@playwright/test';
const source='00000000-0000-4000-8000-000000000001';
const item={id:'case-a',case_name:'Fictional Customer A',intake_id:source,office_admin:null,salesperson:'sales-a',coordinator:'coordinator-a',handed_at:'2026-12-06T10:00:00Z',review_state:'complete'};
const snapshot={cases:[item],applications:[{id:'bank-a',case_id:'case-a',institution_name:'Fictional Bank A',status:'needs_information',missing_documents:['November payslip'],updated_at:'2026-12-06T11:00:00Z'},{id:'bank-b',case_id:'case-a',institution_name:'Fictional Bank B',status:'approved',updated_at:'2026-12-06T11:30:00Z'}],profiles:[{user_id:'coordinator-a',display_name:'Fictional Coordinator'}],count:1,partial:false};

function taskSnapshot(){
 const cases=[
  {...item,id:'unassigned',case_name:'Fictional unassigned'},
  {...item,id:'sales-missing',case_name:'Fictional Salesman missing',office_admin:'office-a',review_state:'needs_information',missing_items:['Customer address confirmation']},
  {...item,id:'mixed',case_name:'Fictional mixed banks',office_admin:'office-a'},
  {...item,id:'resolved',case_name:'Fictional no pending reply',office_admin:'office-a'},
  {...item,id:'private',case_name:'Fictional private pre-handover',handed_at:null,review_state:'needs_information'},
 ];
 const applications=[...['needs_information','submitted','under_review','approved'].map((status,n)=>({...snapshot.applications[0],id:'mixed-'+n,case_id:'mixed',institution_name:'Fictional Mixed Bank '+n,status})),...['approved','rejected','withdrawn','draft','ready'].map((status,n)=>({...snapshot.applications[1],id:'resolved-'+n,case_id:'resolved',status})),{...snapshot.applications[0],id:'private-bank',case_id:'private',status:'submitted'}];
 return {...snapshot,cases,applications};
}

test('task queues count cases once, include Salesman-only missing items and keep all bank records',async({page,context},info)=>{
 await install(page,context,{snapshot:taskSnapshot(),paginate:true,role:'office_admin',dispatcher:true});
 for(const [task,count] of Object.entries({all:4,unassigned:1,needs_information:2,awaiting_lender:1}))await expect(page.locator(`[data-task-count="${task}"]`)).toHaveText(String(count));
 await expect(page.locator('.overviewCard')).toHaveCount(4);
 await expect(page.locator('#overviewRows')).not.toContainText('private pre-handover');
 await page.locator('[data-task="needs_information"]').click();
 await expect(page.locator('[data-task="needs_information"]')).toHaveAttribute('aria-pressed','true');
 await expect(page.locator('.overviewCard')).toHaveCount(2);
 await expect(page.locator('#overviewRows')).toContainText('Customer address confirmation');
 const mixed=page.locator('.overviewCard').filter({has:page.getByRole('heading',{name:'Fictional mixed banks',exact:true})});
 await expect(mixed.locator('.overviewBanks li')).toHaveCount(4);
 await expect(mixed.locator('.taskMatch')).toHaveCount(1);
 await expect(mixed.getByRole('link',{name:'Open case /'})).not.toHaveAttribute('href',/#assignment/);
 await page.screenshot({path:info.outputPath('synthetic-task-overview.png'),fullPage:true});
 await page.locator('[data-task="awaiting_lender"]').click();
 await expect(page.locator('.overviewCard')).toHaveCount(1);
 await expect(mixed.locator('.taskMatch')).toHaveCount(2);
 await expect(mixed.locator('.overviewBanks li')).toHaveCount(4);
 await page.locator('[data-task="unassigned"]').click();
 await expect(page.getByRole('heading',{name:'Fictional unassigned',exact:true})).toBeVisible();
 await expect(page.getByRole('link',{name:'Open & assign Admin'})).toHaveAttribute('href',/#assignment$/);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

test('task totals span all pages; queue selection clears prior filters and resets to page one',async({page,context})=>{
 const data={...snapshot,cases:Array.from({length:25},(_,n)=>({...item,id:'case-'+n,case_name:'Fictional queued '+n})),applications:[]};
 data.applications=data.cases.map(c=>({...snapshot.applications[0],case_id:c.id,status:'submitted'}));
 await install(page,context,{snapshot:data,paginate:true});
 await page.locator('[data-task="awaiting_lender"]').click();
 await expect(page.locator('[data-task-count="awaiting_lender"]')).toHaveText('25');
 await expect(page.locator('.overviewCard')).toHaveCount(20);
 await page.getByRole('button',{name:'Next',exact:true}).click();
 await expect(page.locator('.overviewCard')).toHaveCount(5);
 await expect(page.locator('[data-task-count="awaiting_lender"]')).toHaveText('25');
 await page.getByLabel('Case name /').fill('queued 24');
 await page.getByLabel('Assignment /').selectOption('assigned');
 await page.getByLabel('Lender progress /').selectOption('approved');
 await page.getByRole('button',{name:'Apply /'}).click();
 await expect(page.locator('.overviewCard')).toHaveCount(0);
 await expect(page.locator('[data-task-count="awaiting_lender"]')).toHaveText('25');
 await page.locator('[data-task="unassigned"]').click();
 await expect(page.locator('#overviewPage')).toHaveText('Page 1');
 await expect(page.locator('.overviewCard')).toHaveCount(20);
 await expect(page.getByLabel('Case name /')).toHaveValue('');
 await expect(page.getByLabel('Assignment /')).toHaveValue('all');
 await expect(page.getByLabel('Lender progress /')).toHaveValue('all');
 expect(await page.evaluate(()=>window.__overview.calls.at(-1))).toEqual({task:'unassigned',filter:'all',progress:'all',search:'',page:0});
});

test('queue and bank filters intersect without hiding other banks',async({page,context})=>{
 await install(page,context,{snapshot:taskSnapshot(),paginate:true});
 await page.locator('[data-task="awaiting_lender"]').click();
 await page.getByLabel('Lender progress /').selectOption('needs_information');
 await page.getByLabel('Case name /').fill('mixed');
 await page.getByRole('button',{name:'Apply /'}).click();
 await expect(page.locator('.overviewCard')).toHaveCount(1);
 await expect(page.locator('.overviewBanks li')).toHaveCount(4);
 expect(await page.evaluate(()=>window.__overview.calls.at(-1))).toEqual({task:'awaiting_lender',filter:'all',progress:'needs_information',search:'mixed',page:0});
});

test('failed counts clear old results instead of displaying misleading zero totals',async({page,context})=>{
 await install(page,context);await page.evaluate(()=>window.__overview.totalError='Could not count current cases.');
 await page.getByRole('button',{name:'Refresh /'}).click();
 await expect(page.getByRole('status')).toHaveText('Could not count current cases.');
 await expect(page.locator('[data-task-count],.overviewCard')).toHaveCount(0);
});

test('sign-out ignores a late count response and clears all task totals',async({page,context})=>{
 await install(page,context);await page.evaluate(()=>window.__overview.totalDelay=true);
 await page.getByRole('button',{name:'Refresh /'}).click();
 await expect.poll(()=>page.evaluate(()=>typeof window.__overview.releaseTotals)).toBe('function');
 await expect(page.locator('[data-task-count="all"]')).toHaveText('—');
 await page.getByRole('button',{name:'Sign out',exact:true}).click();
 await page.evaluate(()=>window.__overview.releaseTotals());
 await expect(page.getByRole('status')).toHaveText('Signed out.');
 await expect(page.locator('[data-task-count],.overviewCard')).toHaveCount(0);
});

test('hidden page clears totals and returning refreshes changed task counts',async({page,context})=>{
 await install(page,context,{snapshot:taskSnapshot(),paginate:true});
 await page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,value:true});document.dispatchEvent(new Event('visibilitychange'));});
 await expect(page.locator('[data-task-count="all"]')).toHaveText('—');
 await expect(page.getByRole('status')).toBeEmpty();
 await expect(page.locator('.overviewCard')).toHaveCount(0);
 await page.evaluate(()=>{window.__overview.snapshot.cases=[];Object.defineProperty(document,'hidden',{configurable:true,value:false});document.dispatchEvent(new Event('visibilitychange'));});
 await expect(page.locator('[data-task-count="all"]')).toHaveText('0');
 await expect(page.locator('.overviewCard')).toHaveCount(0);
});

test('lender filter finds cases beyond the first page and keeps other bank states visible',async({page,context},info)=>{
 const data=structuredClone(snapshot);data.cases=Array.from({length:25},(_,n)=>({...item,id:'case-'+n,case_name:'Fictional Customer '+n}));
 data.applications=data.cases.map((c,n)=>({...snapshot.applications[0],id:'bank-'+n,case_id:c.id,status:n>=22?'needs_information':'under_review'}));
 data.applications.push({...snapshot.applications[1],case_id:'case-24'});
 await install(page,context,{snapshot:data,paginate:true});
 await expect(page.locator('.overviewCard')).toHaveCount(20);
 await page.getByRole('button',{name:'Next',exact:true}).click();
 await expect(page.locator('#overviewPage')).toHaveText('Page 2');
 await page.getByLabel('Lender progress /').selectOption('needs_information');
 await page.getByRole('button',{name:'Apply /'}).click();
 await expect(page.locator('#overviewPage')).toHaveText('Page 1');
 await expect(page.locator('.overviewCard')).toHaveCount(3);
 await expect(page.getByRole('status')).toContainText('3 matching cases');
 const last=page.locator('.overviewCard').filter({has:page.getByRole('heading',{name:'Fictional Customer 24',exact:true})});
 await expect(last.locator('.overviewBanks li')).toHaveCount(2);
 await expect(last.locator('.overviewBanks .overviewBadge')).toHaveCount(1);
 await expect(last.locator('.overviewBanks')).toContainText('Approved');
 await expect(page.getByRole('button',{name:'Next',exact:true})).toBeDisabled();
 expect(await page.evaluate(()=>window.__overview.calls.at(-1))).toEqual({task:'all',filter:'all',progress:'needs_information',search:'',page:0});
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 await page.screenshot({path:info.outputPath('synthetic-progress-filter.png'),fullPage:true});
 await page.getByLabel('Lender progress /').selectOption('all');
 await page.getByRole('button',{name:'Apply /'}).click();
 await expect(page.locator('.overviewCard')).toHaveCount(20);
 await expect(page.locator('.overviewBanks .overviewBadge')).toHaveCount(0);
});

test('lender status combines with assignment and literal case-name search, including empty results',async({page,context})=>{
 await install(page,context,{paginate:true});
 await page.getByLabel('Lender progress /').selectOption('approved');
 await page.getByLabel('Assignment /').selectOption('assigned');
 await page.getByLabel('Case name /').fill('Customer A');
 await page.getByRole('button',{name:'Apply /'}).click();
 await expect(page.locator('.overviewCard')).toHaveCount(0);
 await expect(page.getByRole('status')).toContainText('No handed-over cases match');
 expect(await page.evaluate(()=>window.__overview.calls.at(-1))).toEqual({task:'all',filter:'assigned',progress:'approved',search:'Customer A',page:0});
 await page.getByLabel('Assignment /').selectOption('unassigned');
 await page.getByRole('button',{name:'Apply /'}).click();
 await expect(page.locator('.overviewCard')).toHaveCount(1);
 await expect(page.locator('.overviewBanks li')).toHaveCount(2);
});

test('a rejected lender filter clears previous results without falling back to all cases',async({page,context})=>{
 await install(page,context);await page.evaluate(()=>window.__overview.error='Could not filter current cases.');
 await page.getByLabel('Lender progress /').selectOption('needs_information');
 await page.getByRole('button',{name:'Apply /'}).click();
 await expect(page.getByRole('status')).toHaveText('Could not filter current cases.');
 await expect(page.locator('.overviewCard')).toHaveCount(0);
 expect(await page.evaluate(()=>window.__overview.calls)).toHaveLength(2);
});
async function install(page,context,options={}){
 await context.route('**/*',r=>new URL(r.request().url()).hostname==='127.0.0.1'?r.continue():r.abort());
 await page.addInitScript(v=>{window.__overview={...v,calls:[],role:'super_admin',active:true,...v.options};}, {snapshot,options});
 await page.route('**/e2-config.js*',r=>r.fulfill({contentType:'text/javascript',body:`window.E2_CONFIG={financingCases:${JSON.stringify(options.flag??true)}}`}));
 await page.route('**/e2-data.js*',r=>r.fulfill({contentType:'text/javascript',body:'export const db={};'}));
 await page.route('**/financing-overview-data.mjs*',r=>r.fulfill({contentType:'text/javascript',body:`
 export const PAGE_SIZE=20;
 export function createOverviewApi(){
  const s=window.__overview;
  const match=(c,task)=>['today','overdue'].includes(task)&&s.snapshot.applications.some(a=>a.case_id===c.id&&a.followup_state===task)||task==='all'||task==='unassigned'&&!c.office_admin||task==='needs_information'&&(c.review_state==='needs_information'||s.snapshot.applications.some(a=>a.case_id===c.id&&a.status==='needs_information'))||task==='awaiting_lender'&&s.snapshot.applications.some(a=>a.case_id===c.id&&['submitted','under_review'].includes(a.status));
  return {
   auth:{onAuthStateChange(cb){s.auth=cb}},
   async who(){if(!s.active)throw Error('Active staff access required.');return {id:s.userId||'staff-a',role:s.role,is_dispatcher:s.role==='super_admin'||!!s.dispatcher}},
   async totals(){s.totalCalls=(s.totalCalls||0)+1;if(s.totalDelay)await new Promise(r=>s.releaseTotals=r);if(s.totalError)throw Error(s.totalError);return Object.fromEntries(['all','unassigned','needs_information','awaiting_lender','today','overdue'].map(task=>[task,s.snapshot.cases.filter(c=>c.handed_at&&match(c,task)).length]));},
   async list(q){s.calls.push(q);if(s.delay)await new Promise(r=>s.release=r);if(s.error)throw Error(s.error);const data=structuredClone(s.snapshot);
    if(s.paginate){let rows=data.cases.filter(c=>c.handed_at&&match(c,q.task)&&(q.filter==='all'||(q.filter==='assigned'?!!c.office_admin:!c.office_admin))&&(!q.search||c.case_name.includes(q.search))&&(q.progress==='all'||data.applications.some(a=>a.case_id===c.id&&a.status===q.progress)));data.count=rows.length;data.cases=rows.slice(q.page*20,(q.page+1)*20);data.applications=data.applications.filter(a=>data.cases.some(c=>c.id===a.case_id));}return data;},
   async signOut(){s.auth('SIGNED_OUT',null)}
  };
 }` }));
 await page.goto('/financing-overview.html');
 if(options.flag===undefined||options.flag===true)await expect(page.getByRole('status')).not.toContainText('Loading');
}
test('shows separate lender states and links directly to assignment without a write',async({page,context},info)=>{
 await install(page,context);await expect(page.getByRole('heading',{name:'Fictional Customer A'})).toBeVisible();
 await expect(page.locator('.overviewBanks')).toContainText('Fictional Bank A · Missing information');await expect(page.locator('.overviewBanks')).toContainText('Fictional Bank B · Approved');await expect(page.locator('.overviewBanks')).toContainText('November payslip');
 await expect(page.getByRole('link',{name:'Open & assign Admin'})).toHaveAttribute('href',`financing-case.html?source=intake&id=${source}#assignment`);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 await page.screenshot({path:info.outputPath('overview.png'),fullPage:true});
});
test('filters and search reset pagination; next page uses server count',async({page,context})=>{
 await install(page,context);await page.evaluate(()=>window.__overview.snapshot.count=41);await page.getByRole('button',{name:'Refresh /'}).click();await expect(page.getByRole('button',{name:'Next',exact:true})).toBeEnabled();await page.getByRole('button',{name:'Next',exact:true}).click();await expect(page.locator('#overviewPage')).toHaveText('Page 2');
 await page.getByLabel('Assignment /').selectOption('unassigned');await page.getByLabel('Case name /').fill('Customer A');await page.getByRole('button',{name:'Apply /'}).click();await expect.poll(()=>page.evaluate(()=>window.__overview.calls.at(-1))).toEqual({task:'all',filter:'unassigned',progress:'all',search:'Customer A',page:0});
});
test('unknown identities are explicit and HTML strings cannot inject markup',async({page,context})=>{
 await install(page,context);await page.evaluate(()=>{const s=window.__overview.snapshot;s.cases[0].case_name='<img src=x onerror=alert(1)>';s.profiles[0].display_name='<script>bad</script>';s.cases[0].review_state='needs_information';s.cases[0].missing_items=['<img src=x onerror=alert(2)>']});await page.getByRole('button',{name:'Refresh /'}).click();await expect(page.getByRole('heading',{name:'<img src=x onerror=alert(1)>'})).toBeVisible();await expect(page.locator('.overviewPeople')).toContainText('sales-a');await expect(page.locator('.overviewCard')).toContainText('<img src=x onerror=alert(2)>');await expect(page.locator('.overviewCard img,.overviewCard script')).toHaveCount(0);
});
test('Office Admin gets case access link, not coordinator assignment action',async({page,context})=>{
 await install(page,context,{role:'office_admin'});await expect(page.getByRole('link',{name:'Open case /'})).toHaveAttribute('href',`financing-case.html?source=intake&id=${source}`);await expect(page.getByRole('link',{name:'Open & assign Admin'})).toHaveCount(0);
});
test('feature disabled does not load staff backend',async({page,context})=>{
 let backend=0;page.on('request',r=>{if(r.url().includes('/e2-data.js'))backend++});await install(page,context,{flag:'true'});await expect(page.getByRole('status')).toHaveText('Financing is not enabled.');expect(backend).toBe(0);
});
test('sign out clears data and ignores a late list response',async({page,context})=>{
 await install(page,context);await page.evaluate(()=>window.__overview.delay=true);await page.getByRole('button',{name:'Refresh /'}).click();await expect.poll(()=>page.evaluate(()=>typeof window.__overview.release)).toBe('function');await page.getByRole('button',{name:'Sign out',exact:true}).click();await page.evaluate(()=>window.__overview.release());await expect(page.getByRole('status')).toHaveText('Signed out.');await expect(page.getByRole('heading',{name:'Fictional Customer A'})).toHaveCount(0);
});
test('revocation clears previously visible cases on refresh',async({page,context})=>{
 await install(page,context);await page.evaluate(()=>window.__overview.active=false);await page.getByRole('button',{name:'Refresh /'}).click();await expect(page.getByRole('status')).toHaveText('Active staff access required.');await expect(page.locator('.overviewCard')).toHaveCount(0);
});
test('truncated lender results are never presented as a complete empty lender list',async({page,context})=>{
 await install(page,context);await page.evaluate(()=>{window.__overview.snapshot.partial=true;window.__overview.snapshot.applications=[]});await page.getByRole('button',{name:'Refresh /'}).click();await expect(page.getByRole('status')).toContainText('Lender summary is incomplete');await expect(page.locator('.overviewCard')).toContainText('Open case for lender records.');
});


test('dated queues count cases once and escape notes while keeping all bank records',async({page,context},info)=>{
 const data=taskSnapshot();data.applications=data.applications.map(a=>({...a,next_followup_on:null,followup_state:null}));
 Object.assign(data.applications[0],{next_followup_on:'2026-12-05',followup_state:'overdue',followup_note:'<img src=x onerror=alert(1)> synthetic'});
 Object.assign(data.applications[1],{next_followup_on:'2026-12-07',followup_state:'today'});Object.assign(data.applications[2],{next_followup_on:'2026-12-06',followup_state:'overdue'});
 await install(page,context,{snapshot:data,paginate:true});for(const key of ['today','overdue']){
  await expect(page.locator(`[data-task-count="${key}"]`)).toHaveText('1');await page.locator(`[data-task="${key}"]`).click();await expect(page.locator('.overviewCard')).toHaveCount(1);await expect(page.locator('.taskMatch')).toHaveCount(key==='today'?1:2);
 }
 await expect(page.locator('.overviewFollowup')).toHaveCount(3);await expect(page.locator('.overviewBanks')).toContainText('<img src=x onerror=alert(1)>');await expect(page.locator('.overviewBanks img')).toHaveCount(0);await expect(page.locator('.overviewPeople')).toContainText('office-a');
 await page.screenshot({path:info.outputPath('followup-overdue-overview.png'),fullPage:true});
});
