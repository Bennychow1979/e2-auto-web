import {test,expect} from '@playwright/test';
const source='00000000-0000-4000-8000-000000000001';
const item={id:'case-a',case_name:'Fictional Customer A',intake_id:source,office_admin:null,salesperson:'sales-a',coordinator:'coordinator-a',handed_at:'2026-12-06T10:00:00Z',review_state:'complete'};
const snapshot={cases:[item],applications:[{id:'bank-a',case_id:'case-a',institution_name:'Fictional Bank A',status:'needs_information',missing_documents:['November payslip'],updated_at:'2026-12-06T11:00:00Z'},{id:'bank-b',case_id:'case-a',institution_name:'Fictional Bank B',status:'approved',updated_at:'2026-12-06T11:30:00Z'}],profiles:[{user_id:'coordinator-a',display_name:'Fictional Coordinator'}],count:1,partial:false};
async function install(page,context,options={}){
 await context.route('**/*',r=>new URL(r.request().url()).hostname==='127.0.0.1'?r.continue():r.abort());
 await page.addInitScript(v=>{window.__overview={...v,calls:[],role:'super_admin',active:true,...v.options};}, {snapshot,options});
 await page.route('**/e2-config.js*',r=>r.fulfill({contentType:'text/javascript',body:`window.E2_CONFIG={financingCases:${JSON.stringify(options.flag??true)}}`}));
 await page.route('**/e2-data.js*',r=>r.fulfill({contentType:'text/javascript',body:'export const db={};'}));
 await page.route('**/financing-overview-data.mjs*',r=>r.fulfill({contentType:'text/javascript',body:`export const PAGE_SIZE=20;export function createOverviewApi(){const s=window.__overview;return {auth:{onAuthStateChange(cb){s.auth=cb}},async who(){if(!s.active)throw Error('Active staff access required.');return {id:s.userId||'staff-a',role:s.role,is_dispatcher:s.role==='super_admin'}},async list(q){s.calls.push(q);if(s.delay)await new Promise(r=>s.release=r);if(s.error)throw Error(s.error);return structuredClone(s.snapshot)},async signOut(){s.auth('SIGNED_OUT',null)}}}` }));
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
 await page.getByLabel('Assignment /').selectOption('unassigned');await page.getByLabel('Case name /').fill('Customer A');await page.getByRole('button',{name:'Apply /'}).click();await expect.poll(()=>page.evaluate(()=>window.__overview.calls.at(-1))).toEqual({filter:'unassigned',search:'Customer A',page:0});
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
