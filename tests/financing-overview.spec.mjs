import {test,expect} from '@playwright/test';
const source='00000000-0000-4000-8000-000000000001';
const item={id:'case-a',case_name:'Fictional Customer A',intake_id:source,office_admin:null,salesperson:'sales-a',coordinator:'coordinator-a',handed_at:'2026-12-06T10:00:00Z',review_state:'complete'};
const snapshot={cases:[item],applications:[{id:'bank-a',case_id:'case-a',institution_name:'Fictional Bank A',status:'needs_information',missing_documents:['November payslip'],updated_at:'2026-12-06T11:00:00Z'},{id:'bank-b',case_id:'case-a',institution_name:'Fictional Bank B',status:'approved',updated_at:'2026-12-06T11:30:00Z'}],profiles:[{user_id:'coordinator-a',display_name:'Fictional Coordinator'}],count:1,partial:false};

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
 expect(await page.evaluate(()=>window.__overview.calls.at(-1))).toEqual({filter:'all',progress:'needs_information',search:'',page:0});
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
 expect(await page.evaluate(()=>window.__overview.calls.at(-1))).toEqual({filter:'assigned',progress:'approved',search:'Customer A',page:0});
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
 await page.route('**/financing-overview-data.mjs*',r=>r.fulfill({contentType:'text/javascript',body:`export const PAGE_SIZE=20;export function createOverviewApi(){const s=window.__overview;return {auth:{onAuthStateChange(cb){s.auth=cb}},async who(){if(!s.active)throw Error('Active staff access required.');return {id:s.userId||'staff-a',role:s.role,is_dispatcher:s.role==='super_admin'}},async list(q){s.calls.push(q);if(s.delay)await new Promise(r=>s.release=r);if(s.error)throw Error(s.error);const data=structuredClone(s.snapshot);if(s.paginate){let rows=data.cases.filter(c=>(q.filter==='all'||(q.filter==='assigned'?!!c.office_admin:!c.office_admin))&&(!q.search||c.case_name.includes(q.search))&&(q.progress==='all'||data.applications.some(a=>a.case_id===c.id&&a.status===q.progress)));data.count=rows.length;data.cases=rows.slice(q.page*20,(q.page+1)*20);data.applications=data.applications.filter(a=>data.cases.some(c=>c.id===a.case_id));}return data},async signOut(){s.auth('SIGNED_OUT',null)}}}` }));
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
 await page.getByLabel('Assignment /').selectOption('unassigned');await page.getByLabel('Case name /').fill('Customer A');await page.getByRole('button',{name:'Apply /'}).click();await expect.poll(()=>page.evaluate(()=>window.__overview.calls.at(-1))).toEqual({filter:'unassigned',progress:'all',search:'Customer A',page:0});
});
test('unknown identities are explicit and HTML strings cannot inject markup',async({page,context})=>{
 await install(page,context);await page.evaluate(()=>{const s=window.__overview.snapshot;s.cases[0].case_name='<img src=x onerror=alert(1)>';s.profiles[0].display_name='<script>bad</script>'});await page.getByRole('button',{name:'Refresh /'}).click();await expect(page.getByRole('heading',{name:'<img src=x onerror=alert(1)>'})).toBeVisible();await expect(page.locator('.overviewPeople')).toContainText('sales-a');await expect(page.locator('.overviewCard img,.overviewCard script')).toHaveCount(0);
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
