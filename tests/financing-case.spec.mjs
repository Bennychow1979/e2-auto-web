import {test as base, expect} from '@playwright/test';
import {readFile} from 'node:fs/promises';
import {application, fixture, financingDataMock, ids, initializeFinancingFixture} from './fixtures/financing-fixtures.mjs';

// Parse emitted browser JavaScript during collection, before Chromium launches,
// and guard against accidentally importing a new unmocked backend export.
const mock = await import(`data:text/javascript;charset=utf-8,${encodeURIComponent(financingDataMock())}`);
const actualDataSource = await readFile(new URL('../financing-data.js', import.meta.url), 'utf8');
const actualExports = [...actualDataSource.matchAll(/export\s+(?:async\s+)?(?:function|const)\s+(\w+)/g)].map(match => match[1]);
for (const [, list] of actualDataSource.matchAll(/export\s*\{([^}]+)\}\s*from/g)) actualExports.push(...list.split(',').map(item => item.trim().split(/\s+as\s+/).pop()));
for (const name of ['db', ...actualExports]) {
  if (!(name in mock)) throw Error(`financing-data.js export is not mocked: ${name}`);
}

const test = base.extend({
  audit: [async ({page, context, baseURL}, use) => {
    const result = {externalRequests: [], pageErrors: [], configLoads: 0};
    page.on('pageerror', error => result.pageErrors.push(error.message));
    // Exercise the enabled branch without changing the deployed default-off flag.
    await page.route('**/e2-config.js*', route => {
      result.configLoads++;
      return route.fulfill({contentType:'text/javascript',body:'window.E2_CONFIG = Object.freeze({financingCases:true});'});
    });
    await context.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (['http:', 'https:'].includes(url.protocol) && url.origin !== new URL(baseURL).origin) {
        result.externalRequests.push(url.href);
        await route.abort('blockedbyclient');
      } else await route.continue();
    });
    await use(result);
    expect(result.configLoads, 'The enabled fixture must intercept the versioned configuration').toBeGreaterThan(0);
    expect(result.externalRequests, 'No remote resources, lender requests, or backend requests are allowed').toEqual([]);
    expect(result.pageErrors, 'No unhandled browser exceptions').toEqual([]);
    if (!page.isClosed()) await expectNoOverflow(page);
  }, {auto: true}],
});

test.use({timezoneId: 'UTC', serviceWorkers: 'block'});

const form = (page, action) => page.locator(`form[data-action="${action}"]`);

test('Office assisted owner reviews and hands to coordinator without bank or assignment powers', async ({page}) => {
  await install(page,{role:'office_admin',handed:false,assigned:false,sourceOverrides:{source:'sales_assisted',salesperson:ids.office},caseOverrides:{salesperson:ids.office}});
  const review=form(page,'review');
  await review.locator('[name="note"]').fill('Fictional Office owner checked customer information and required documents.');
  await review.locator('[name="details"]').check();
  await review.locator('[name="documents"]').check();
  await review.getByRole('button',{name:'Save completeness review'}).click();
  await expect(form(page,'handoff')).toBeVisible();
  await expect(form(page,'assign-admin')).toHaveCount(0);
  const handoff=form(page,'handoff');
  await handoff.locator('[name="office"]').selectOption(ids.coordinator);
  await handoff.locator('[name="note"]').fill('Fictional complete application handed to coordinator for assignment.');
  await handoff.locator('[name="access"]').check();
  await handoff.getByRole('button',{name:'Hand over complete case'}).click();
  await expect(form(page,'handoff')).toHaveCount(0);
  expect(await calls(page,'handoff')).toHaveLength(1);
  await expect(form(page,'assign-admin')).toHaveCount(0);
  expect(await calls(page,'saveApplication')).toHaveLength(0);
  await expectNoOverflow(page);
});

for(const source of ['staff','aira'])test(`Office assisted permission does not enable owner review for ${source}`,async({page})=>{
  await install(page,{role:'office_admin',handed:false,assigned:false,sourceOverrides:{source,salesperson:ids.office},caseOverrides:{salesperson:ids.office}});
  await expect(form(page,'review')).toHaveCount(0);
  await expect(form(page,'handoff')).toHaveCount(0);
  await expect(form(page,'assign-admin')).toHaveCount(0);
});

async function answerDiscard(page, action, accept, type='confirm') {
  const pending=page.waitForEvent('dialog');
  const operation=action();
  const dialog=await pending;
  expect(dialog.type()).toBe(type);
  if(type==='confirm') expect(dialog.message()).toContain('尚未保存');
  await (accept?dialog.accept():dialog.dismiss());
  await operation;
}

test('unsaved guard: refresh cancellation preserves input; confirmed discard reloads once',async({page})=>{
  await install(page,{role:'office_admin',userId:ids.coordinator});
  const assign=form(page,'assign-admin');
  await assign.locator('[name="note"]').fill('Keep this unsaved assignment note.');
  await expect(page.locator('#financeUnsaved')).toBeVisible();
  const refresh=()=>page.getByRole('button',{name:'Refresh case',exact:true}).click();
  await answerDiscard(page,refresh,false);
  expect(await calls(page,'load')).toHaveLength(1);
  await expect(assign.locator('[name="note"]')).toHaveValue('Keep this unsaved assignment note.');
  await expect(page.locator('#financeMain')).toHaveAttribute('aria-busy','false');
  await answerDiscard(page,refresh,true);
  await expect(page.locator('#financeUnsaved')).toBeHidden();
  await expect(assign.locator('[name="note"]')).toHaveValue('');
  expect(await calls(page,'load')).toHaveLength(2);
});

test('unsaved guard: restoring text, choice and checkbox to their initial values clears the warning',async({page})=>{
  await install(page,{role:'office_admin',userId:ids.coordinator});
  const assign=form(page,'assign-admin');
  await assign.locator('[name="note"]').fill('Changed');
  await assign.locator('[name="office"]').selectOption(ids.other);
  await assign.locator('[name="access"]').check();
  await assign.locator('[name="note"]').fill('');
  await assign.locator('[name="office"]').selectOption(ids.office);
  await expect(page.locator('#financeUnsaved')).toBeVisible();
  await assign.locator('[name="access"]').uncheck();
  await expect(page.locator('#financeUnsaved')).toBeHidden();
  const dialogs=[];page.on('dialog',async d=>{dialogs.push(d.type());await d.dismiss();});
  await page.getByRole('button',{name:'Refresh case',exact:true}).click();
  await expect.poll(async()=> (await calls(page,'load')).length).toBe(2);
  expect(dialogs).toEqual([]);
});

test('unsaved guard: saving one form warns about another and failed save retains both edits',async({page})=>{
  await install(page,{applications:[application('portal','draft')]});
  await summary(card(page,application('portal').id),'Edit prepared application').click();
  const existing=page.locator(`form[data-action="save-application"][data-id="${application('portal').id}"]`);
  await existing.locator('[name="note"]').fill('Other unsaved bank note.');
  const draft=await fillDraft(page,'email');
  const save=()=>draft.getByRole('button',{name:'Create application draft',exact:true}).click();
  await answerDiscard(page,save,false);
  expect(await calls(page,'saveApplication')).toEqual([]);
  await page.evaluate(()=>{window.__financeFixture.failures.saveApplication='Synthetic save failure';});
  await answerDiscard(page,save,true);
  await expect(page.getByRole('alert')).toHaveText('Synthetic save failure');
  await expect(existing.locator('[name="note"]')).toHaveValue('Other unsaved bank note.');
  await expect(draft.locator('[name="subject"]')).toHaveValue('Synthetic email subject');
  await expect(page.locator('#financeUnsaved')).toBeVisible();
  await page.evaluate(()=>{delete window.__financeFixture.failures.saveApplication;});
  await answerDiscard(page,save,true);
  await expect(page.locator('.financeApplication')).toHaveCount(2);
  await expect(page.locator('#financeUnsaved')).toBeHidden();
  expect((await state(page)).applications.find(a=>a.id===application('portal').id).note).not.toBe('Other unsaved bank note.');
});

test('unsaved guard: own-form save needs no discard prompt and clears the warning only after success',async({page})=>{
  await install(page);
  const draft=await fillDraft(page,'email');
  const dialogs=[];page.on('dialog',async d=>{dialogs.push(d.type());await d.dismiss();});
  await page.evaluate(()=>{window.__financeFixture.failures.saveApplication='Synthetic retry needed';});
  await draft.getByRole('button').click();
  await expect(page.getByRole('alert')).toHaveText('Synthetic retry needed');
  await expect(page.locator('#financeUnsaved')).toBeVisible();
  await page.evaluate(()=>{delete window.__financeFixture.failures.saveApplication;});
  await draft.getByRole('button').click();
  await expect(page.locator('.financeApplication')).toHaveCount(1);
  await expect(page.locator('#financeUnsaved')).toBeHidden();
  expect(dialogs).toEqual([]);
});

test('unsaved guard: return link uses native leave warning and cancel keeps the case',async({page})=>{
  await page.route('**/intake-workspace.html',route=>route.fulfill({contentType:'text/html',body:'<meta name="viewport" content="width=device-width,initial-scale=1"><h1>Returned to intake</h1>'}));
  await install(page,{role:'office_admin',userId:ids.coordinator});
  await form(page,'assign-admin').locator('[name="note"]').fill('Keep on return cancellation.');
  const back=()=>page.locator('#financeMain a.backLink').click();
  await answerDiscard(page,back,false,'beforeunload');
  await expect(form(page,'assign-admin').locator('[name="note"]')).toHaveValue('Keep on return cancellation.');
  await answerDiscard(page,back,true,'beforeunload');
  await expect(page.getByRole('heading',{name:'Returned to intake'})).toBeVisible();
});

test('unsaved guard: browser Back cancellation and reload cancellation retain the draft',async({page})=>{
  await page.route('**/guard-back-target',route=>route.fulfill({contentType:'text/html',body:'<meta name="viewport" content="width=device-width,initial-scale=1"><h1>Previous page</h1>'}));
  await page.goto('/guard-back-target');
  await install(page,{role:'office_admin',userId:ids.coordinator});
  const note=form(page,'assign-admin').locator('[name="note"]');
  await note.fill('Keep browser-navigation draft.');
  await answerDiscard(page,()=>page.evaluate(()=>history.back()),false,'beforeunload');
  await expect(note).toHaveValue('Keep browser-navigation draft.');
  await answerDiscard(page,()=>page.evaluate(()=>location.reload()),false,'beforeunload');
  await expect(note).toHaveValue('Keep browser-navigation draft.');
});

test('unsaved guard: sign-out can be cancelled but auth revocation always clears private edits',async({page})=>{
  await install(page,{role:'office_admin',userId:ids.coordinator});
  await form(page,'assign-admin').locator('[name="note"]').fill('Private synthetic unsaved note.');
  await answerDiscard(page,()=>page.locator('#financeSignOut').click(),false);
  expect(await calls(page,'signOut')).toEqual([]);
  await expect(page.locator('#financeUnsaved')).toBeVisible();
  await page.evaluate(()=>window.__financeFixture.auth('SIGNED_OUT',null));
  await expectPrivateUICleared(page);
  expect(await page.evaluate(()=>!window.dispatchEvent(new Event('beforeunload',{cancelable:true})))).toBe(false);
});

test('unsaved guard: confirmed sign-out clears edits without retaining a leave warning',async({page})=>{
  await install(page,{role:'office_admin',userId:ids.coordinator});
  await form(page,'assign-admin').locator('[name="note"]').fill('Synthetic sign-out discard.');
  await answerDiscard(page,()=>page.locator('#financeSignOut').click(),true);
  await expectPrivateUICleared(page);
  expect(await calls(page,'signOut')).toHaveLength(1);
  expect(await page.evaluate(()=>!window.dispatchEvent(new Event('beforeunload',{cancelable:true})))).toBe(false);
});

test('unsaved guard: read-only loads do not warn, but an unfinished save remains protected through reload',async({page})=>{
  await install(page,{role:'sales',tracking:false,handed:false});
  const blocked=()=>page.evaluate(()=>!window.dispatchEvent(new Event('beforeunload',{cancelable:true})));
  expect(await blocked()).toBe(false);
  await page.evaluate(()=>window.__financeFixture.defer.push('load','start'));
  await page.getByRole('button',{name:'Refresh case',exact:true}).click();
  expect(await blocked()).toBe(false);
  await release(page,'load',2);
  await page.getByRole('button',{name:'Start case tracking',exact:true}).click();
  expect(await blocked()).toBe(true);
  await release(page,'start');
  await expect.poll(async()=> (await calls(page,'load')).length).toBe(3);
  expect(await blocked()).toBe(true);
  await release(page,'load',3);
  expect(await blocked()).toBe(false);
});

test('unsaved guard: account change clears unsaved private inputs without requesting confirmation',async({page})=>{
  await install(page,{role:'office_admin',userId:ids.coordinator});
  await form(page,'assign-admin').locator('[name="note"]').fill('Synthetic old-account note.');
  const dialogs=[];page.on('dialog',async d=>{dialogs.push(d.type());await d.dismiss();});
  await page.evaluate(()=>window.__financeFixture.auth('USER_UPDATED',{user:{id:'different-authenticated-user'}}));
  await expectPrivateUICleared(page);
  expect(dialogs).toEqual([]);
  expect(await page.evaluate(()=>!window.dispatchEvent(new Event('beforeunload',{cancelable:true})))).toBe(false);
});

test('unsaved guard: confirmed page exit during a save clears inputs and the pending leave warning',async({page})=>{
  await install(page,{defer:['saveApplication']});
  const draft=await fillDraft(page,'email');
  await draft.getByRole('button').click();
  await expect.poll(async()=> (await calls(page,'saveApplication')).length).toBe(1);
  await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true})));
  await expect(page.locator('#financeMain')).toBeEmpty();
  expect(await page.evaluate(()=>!window.dispatchEvent(new Event('beforeunload',{cancelable:true})))).toBe(false);
  await release(page,'saveApplication');
  await expect(page.locator('#financeMain')).toBeEmpty();
  expect(await calls(page,'load')).toHaveLength(1);
});

test('case refresh: blocks stale assignment and repeated refresh until the new case arrives',async({page})=>{
  await install(page,{role:'office_admin',userId:ids.coordinator});
  const assign=form(page,'assign-admin');
  await assign.locator('[name="office"]').selectOption(ids.other);
  await assign.locator('[name="note"]').fill('Synthetic reassignment awaiting fresh case.');
  await assign.locator('[name="access"]').check();
  await page.evaluate(()=>window.__financeFixture.defer.push('load'));
  await answerDiscard(page,()=>page.getByRole('button',{name:'Refresh case',exact:true}).click(),true);
  await expect(page.locator('#financeMain')).toHaveAttribute('aria-busy','true');
  await expect(assign.locator('[name="office"]')).toBeDisabled();
  await expect(assign.getByRole('button')).toBeDisabled();
  await page.evaluate(()=>{
    document.getElementById('financeRefresh').onclick();
    document.querySelector('form[data-action="assign-admin"]').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
  });
  expect(await calls(page,'load')).toHaveLength(2);
  expect(await calls(page,'assignAdmin')).toEqual([]);
  await release(page,'load',2);
  await expect(page.locator('#financeMain')).toHaveAttribute('aria-busy','false');
  await expect(assign.locator('[name="office"]')).toBeEnabled();
  await expect(assign.getByRole('button')).toBeDisabled();
  await assign.locator('[name="office"]').selectOption(ids.other);
  await expect(assign.getByRole('button')).toBeEnabled();
});

test('case refresh: failed reload clears old controls and retry restores interaction',async({page})=>{
  await install(page);
  await page.evaluate(()=>{const s=window.__financeFixture;s.defer.push('load');s.failures.load='Synthetic refresh access failure.';});
  await page.getByRole('button',{name:'Refresh case',exact:true}).click();
  await expect(page.locator('#financeMain')).toHaveAttribute('aria-busy','true');
  await release(page,'load',2);
  await expect(page.getByRole('heading',{name:'Case unavailable.',exact:true})).toBeVisible();
  await expect(page.locator('#financeMain form')).toHaveCount(0);
  await expect(page.locator('#financeMain')).toHaveAttribute('aria-busy','false');
  await page.evaluate(()=>{const s=window.__financeFixture;delete s.failures.load;s.defer=[];});
  await page.getByRole('button',{name:'Check again',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Synthetic test applicant',exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'Refresh case',exact:true})).toBeEnabled();
  await expect(page.locator('#financeMain')).toHaveAttribute('aria-busy','false');
});

test('case refresh: successful save stays locked through its reload and then unlocks new controls',async({page})=>{
  await install(page);
  const draft=await fillDraft(page,'portal');
  await page.evaluate(()=>window.__financeFixture.defer.push('load'));
  await draft.getByRole('button',{name:'Create application draft',exact:true}).click();
  await expect.poll(async()=> (await calls(page,'load')).length).toBe(2);
  await expect(draft.locator('[name="assignee"]')).toBeDisabled();
  await draft.evaluate(node=>node.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
  expect(await calls(page,'saveApplication')).toHaveLength(1);
  await release(page,'load',2);
  await expect(page.locator('#financeMain')).toHaveAttribute('aria-busy','false');
  await expect(page.getByRole('button',{name:'Refresh case',exact:true})).toBeEnabled();
  await expect.poll(async()=> (await state(page)).applications.length).toBe(1);
  await summary(page,'Add an institution application').click();
  await expect(form(page,'save-application').filter({has:page.locator('button', {hasText:'Create application draft'})}).locator('[name="assignee"]')).toBeEnabled();
});

test('case refresh: signing out during a manual reload cannot restore old controls',async({page})=>{
  await install(page);
  await page.evaluate(()=>window.__financeFixture.defer.push('load'));
  await page.getByRole('button',{name:'Refresh case',exact:true}).click();
  await expect(page.locator('#financeMain')).toHaveAttribute('aria-busy','true');
  await page.locator('#financeSignOut').click();
  await expectPrivateUICleared(page);
  await release(page,'load',2);
  await expectPrivateUICleared(page);
  await expect(page.locator('#financeMain')).toHaveAttribute('aria-busy','false');
});

async function duplicateStaffNames(page) {
  await page.evaluate(() => {
    const s=window.__financeFixture;
    s.staff.forEach(p=>{p.display_name='Same Staff Name';});
    s.staff.find(p=>p.user_id===s.ids.super).display_name='  ';
  });
  await page.getByRole('button',{name:'Refresh case',exact:true}).click();
  await expect(page.locator('.financeMessage')).toContainText('Case refreshed');
}

for(const width of [390,1280]) test(`staff identity: duplicate-name assignment remains identifiable at ${width}px`,async({page})=>{
  await page.setViewportSize({width,height:844});
  await install(page,{role:'office_admin',userId:ids.coordinator});
  await duplicateStaffNames(page);
  const assign=form(page,'assign-admin'), select=assign.getByRole('combobox',{name:'Responsible Submission Admin',exact:true});
  await expect(select.locator(`option[value="${ids.office}"]`)).toContainText(`Same Staff Name · ${ids.office}`);
  await expect(select.locator(`option[value="${ids.other}"]`)).toContainText(`Same Staff Name · ${ids.other}`);
  await expect(select.locator(`option[value="${ids.super}"]`)).toContainText(`Staff account · ${ids.super}`);
  await expect(assign.locator('[data-staff-identity]')).toContainText(ids.office);
  await select.selectOption('');
  await expect(assign.locator('[data-staff-identity]')).toContainText('尚未选择员工');
  await select.selectOption(ids.other);
  await expect(assign.locator('[data-staff-identity]')).toHaveText(`Selected account / 所选账号：Same Staff Name · ${ids.other} · Inventory Admin`);
  expect(await calls(page,'assignAdmin')).toEqual([]);
  await expectNoOverflow(page);
  await assign.screenshot({path:`test-results/staff-identity-${width}.png`});
  await assign.locator('[name="note"]').fill('Synthetic duplicate-name account checked.');
  await assign.locator('[name="access"]').check();
  await assign.getByRole('button').click();
  await expect.poll(async()=> (await state(page)).financeCase.office_admin).toBe(ids.other);
  expect((await calls(page,'assignAdmin'))[0].args[1]).toBe(ids.other);
});

test('staff identity: coordinator handover shows and sends the chosen account',async({page})=>{
  await install(page,{role:'sales',handed:false,caseOverrides:{review_state:'complete',reviewed_content_revision:1}});
  await duplicateStaffNames(page);
  const handoff=form(page,'handoff');
  await expect(handoff.locator('[data-staff-identity]')).toContainText('尚未选择员工');
  await handoff.getByRole('combobox',{name:'Receiving coordinator',exact:true}).selectOption(ids.coordinator);
  await expect(handoff.locator('[data-staff-identity]')).toContainText(`Same Staff Name · ${ids.coordinator}`);
  await handoff.locator('[name="note"]').fill('Synthetic coordinator account checked.');
  await handoff.locator('[name="access"]').check();
  await handoff.getByRole('button').click();
  await expect(handoff).toHaveCount(0);
  expect((await calls(page,'handoff'))[0].args[1]).toBe(ids.coordinator);
});

test('staff identity: lender tracking owner is distinct and stored by account ID',async({page})=>{
  await install(page);
  await duplicateStaffNames(page);
  const draft=await fillDraft(page,'portal');
  const select=draft.getByRole('combobox',{name:'Application assignee (tracking only)',exact:true});
  await select.selectOption(ids.other);
  await expect(draft.locator('[data-staff-identity]')).toHaveText(`Selected account / 所选账号：Same Staff Name · ${ids.other}`);
  await draft.getByRole('button',{name:'Create application draft',exact:true}).click();
  await expect.poll(async()=> (await state(page)).applications.length).toBe(1);
  expect((await state(page)).applications[0].assignee).toBe(ids.other);
  expect((await state(page)).financeCase.office_admin).toBe(ids.office);
});

test('staff identity: account names remain literal text in choices and selected preview',async({page})=>{
  await install(page,{role:'office_admin',userId:ids.coordinator});
  const name='<img src=x onerror="window.staffInjected=true"> & Account';
  await page.evaluate(({id,name})=>{window.__financeFixture.staff.find(p=>p.user_id===id).display_name=name;},{id:ids.other,name});
  await page.getByRole('button',{name:'Refresh case',exact:true}).click();
  await expect(page.locator('.financeMessage')).toContainText('Case refreshed');
  const assign=form(page,'assign-admin');
  await assign.locator('[name="office"]').selectOption(ids.other);
  await expect(assign.locator('[data-staff-identity]')).toContainText(name);
  await expect(assign.locator('img')).toHaveCount(0);
  expect(await page.evaluate(()=>window.staffInjected)).toBeUndefined();
});
const card = (page, id) => page.locator(`#application-${id}`);
const lenderHistory = (page, id) => card(page, id).locator('details[data-application-history]');

test('same-assignee UI guard preserves reviews and does not submit an assignment request', async ({page},testInfo) => {
  await install(page,{role:'office_admin',userId:ids.coordinator,applications:[application('portal','ready')]});
  const assign=form(page,'assign-admin'), button=assign.getByRole('button',{name:'Save Admin assignment',exact:true});
  const before=await state(page);
  await expect(button).toBeDisabled();
  await assign.getByRole('combobox',{name:'Responsible Submission Admin',exact:true}).selectOption(ids.other);
  await expect(button).toBeEnabled();
  await assign.getByRole('combobox',{name:'Responsible Submission Admin',exact:true}).selectOption(ids.office);
  await expect(button).toBeDisabled();
  await assign.evaluate(node=>node.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
  expect(await calls(page,'assignAdmin')).toEqual([]);
  expect(await state(page)).toEqual(before);
  await expect(assign.locator('[data-assignment-hint]')).toContainText('This Admin is already assigned.');
  await assign.screenshot({path:testInfo.outputPath('synthetic-assignment-guard.png')});
});

test('unassigned case requires an Admin choice and clearing the choice disables assignment again', async ({page}) => {
  await install(page,{role:'office_admin',userId:ids.coordinator,assigned:false});
  const assign=form(page,'assign-admin'),button=assign.getByRole('button');
  await expect(button).toBeDisabled();
  await expect(assign.locator('[data-assignment-hint]')).toContainText('Choose the responsible Admin');
  await assign.locator('[name="office"]').selectOption(ids.office);
  await expect(button).toBeEnabled();
  await assign.locator('[name="office"]').selectOption('');
  await expect(button).toBeDisabled();
  await assign.evaluate(node=>node.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
  expect(await calls(page,'assignAdmin')).toEqual([]);
});


for (const cancellation of ['close', 'leave page']) {
  test('email preview: '+cancellation+' invalidates the earlier pending validation', async ({page}) => {
    const a = application('email', 'ready');
    await install(page, {applications:[a]});
    await page.evaluate(() => window.__financeFixture.defer.push('load'));
    const view = card(page,a.id), toggle = summary(view,'Review prepared email & attachment checklist');
    const email = view.getByRole('textbox',{name:'Prepared email review',exact:true});
    await toggle.click();
    await expect.poll(async () => (await calls(page,'load')).length).toBe(2);
    if (cancellation === 'close') await toggle.click();
    else await page.evaluate(() => {
      Object.defineProperty(document,'hidden',{configurable:true,value:true});
      document.dispatchEvent(new Event('visibilitychange'));
      delete document.hidden;
    });
    await expect(view.locator('details[data-email]')).not.toHaveAttribute('open','');
    await page.evaluate(() => window.__financeFixture.financeCase.revision++);
    await toggle.click();
    await expect.poll(async () => (await calls(page,'load')).length).toBe(3);
    await release(page,'load',2);
    await expect(email).not.toBeVisible();
    await release(page,'load',3);
    await expect(page.getByRole('alert')).toContainText('Case or institution configuration changed.');
    await expect(email).not.toBeVisible();
    expect(await calls(page,'recordSubmission')).toEqual([]);
  });
}

test('email preview: a cancelled request failure cannot close a newer validated preview', async ({page}) => {
  const a = application('email','ready');
  await install(page,{applications:[a]});
  await page.evaluate(() => window.__financeFixture.defer.push('load'));
  const view=card(page,a.id), toggle=summary(view,'Review prepared email & attachment checklist');
  const email=view.getByRole('textbox',{name:'Prepared email review',exact:true});
  await toggle.click();
  await expect.poll(async () => (await calls(page,'load')).length).toBe(2);
  await toggle.click();
  await expect(view.locator('details[data-email]')).not.toHaveAttribute('open','');
  await toggle.click();
  await expect.poll(async () => (await calls(page,'load')).length).toBe(3);
  await page.evaluate(() => {
    const pending=window.__financeFixture.pending.filter(p=>p.method==='load'&&!p.released)[1];
    pending.released=true;pending.resolve();
  });
  await expect(email).toBeVisible();
  await page.evaluate(() => {window.__financeFixture.failures.load='Synthetic cancelled request failure.';});
  await release(page,'load',3);
  await expect(email).toBeVisible();
  await expect(page.getByRole('alert')).toBeEmpty();
});

test('repeated Admin assignment stays locked and refresh disables the new current Admin', async ({page}) => {
  await install(page,{role:'office_admin',userId:ids.coordinator,defer:['assignAdmin']});
  const assign=form(page,'assign-admin');
  await assign.locator('[name="office"]').selectOption(ids.other);
  await assign.locator('[name="note"]').fill('Synthetic workload reassignment.');
  await assign.locator('[name="access"]').check();
  await assign.getByRole('button',{name:'Save Admin assignment',exact:true}).click();
  await expect(assign.getByRole('button')).toBeDisabled();
  await assign.evaluate(node=>{
    node.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
    node.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
  });
  expect(await calls(page,'assignAdmin')).toHaveLength(1);
  await release(page,'assignAdmin');
  await expect(form(page,'assign-admin').locator('[name="office"]')).toHaveValue(ids.other);
  await expect(form(page,'assign-admin').getByRole('button')).toBeDisabled();
  expect(await calls(page,'assignAdmin')).toHaveLength(1);
});

test('stale Admin reassignment preserves the newer owner and recovers through explicit refresh', async ({page}) => {
  await install(page,{role:'office_admin',userId:ids.coordinator,applications:[application('portal','ready')]});
  const assign=form(page,'assign-admin');
  await assign.locator('[name="office"]').selectOption(ids.other);
  await assign.locator('[name="note"]').fill('Synthetic attempted reassignment from an old view.');
  await assign.locator('[name="access"]').check();
  await page.evaluate(other=>{
    const s=window.__financeFixture;
    s.financeCase.office_admin=other;s.financeCase.revision++;
    s.failures.assignAdmin='Case changed. Reload before saving.';
  },ids.other);
  const current=await state(page);
  await assign.getByRole('button').click();
  await expect(page.getByRole('alert')).toHaveText('Case changed. Reload before saving.');
  expect(await state(page)).toEqual(current);
  expect((await calls(page,'assignAdmin'))[0].args[0].revision).toBe(1);
  await expect(assign.locator('[name="note"]')).toHaveValue('Synthetic attempted reassignment from an old view.');
  await answerDiscard(page,()=>page.getByRole('button',{name:'Refresh case',exact:true}).click(),true);
  await expect(form(page,'assign-admin').locator('[name="office"]')).toHaveValue(ids.other);
  await expect(form(page,'assign-admin').getByRole('button')).toBeDisabled();
  expect(await calls(page,'assignAdmin')).toHaveLength(1);
});

function historyEvent(application, event, evidence = {}, note = 'Synthetic historical staff note.') {
  return {id: 1, case_id: ids.case, application_id: application.id, event, evidence, note,
    actor: ids.office, created_at: '2026-01-03T10:00:00.000Z'};
}
for (const source of ['intake', 'loan']) {
  test(`${source}: lender history retains each missing-document request and earlier offer after later follow-up`, async ({page}, testInfo) => {
    const portal = application('portal', 'submitted'), email = application('email', 'submitted');
    await install(page, {applications: [portal, email], history: [
      historyEvent(portal, 'actual_submission_recorded', {external_reference: 'SYNTHETIC-PORTAL-RECEIPT', submitted_at: portal.submitted_at, channel: 'portal'}),
      {...historyEvent(email, 'actual_submission_recorded', {external_reference: 'SYNTHETIC-EMAIL-RECEIPT', submitted_at: email.submitted_at, channel: 'email'}), id: 2},
    ]}, source);
    const view = card(page, portal.id);
    const record = async (status, missing, note, amount = '', rate = '', tenure = '') => {
      await summary(view, 'Record lender follow-up / offer').click();
      const followup = form(view, 'outcome');
      await followup.locator('[name="status"]').selectOption(status);
      for (const [name, value] of Object.entries({missing, note, amount, rate, tenure})) await followup.locator(`[name="${name}"]`).fill(value);
      await followup.getByRole('button', {name: 'Record follow-up', exact: true}).click();
      await expect(view.locator('.financeDraftBadge')).toHaveText({needs_information: 'Missing information', under_review: 'Under review', approved: 'Approved'}[status]);
    };
    await record('needs_information', 'Synthetic updated employment letter', 'Synthetic bank requested an updated employment letter.');
    await record('under_review', '', 'Synthetic bank confirmed receipt of the additional letter.');
    await record('approved', '', 'Synthetic original flat-rate offer; externally verified.', '55000', '0', '60');
    await record('approved', '', 'Synthetic revised flat-rate offer; awaiting customer choice.', '52500', '3.25', '48');
    await expect(view.locator('dd').filter({hasText: 'RM52,500'})).toBeVisible();
    const history = lenderHistory(page, portal.id);
    await expect(history.locator('summary')).toHaveText('Application history (5)');
    await history.locator('summary').click();
    await expect(history).toContainText('Synthetic updated employment letter');
    await expect(history).toContainText('Synthetic bank confirmed receipt');
    await expect(history).toContainText('RM55,000');
    await expect(history).toContainText('0%');
    await expect(history).toContainText('60 months');
    await expect(history).toContainText('RM52,500');
    await expect(history).toContainText('SYNTHETIC-PORTAL-RECEIPT');
    await expect(history.locator('li').first()).toContainText('Synthetic revised flat-rate offer');
    await expect(history).not.toContainText('SYNTHETIC-EMAIL-RECEIPT');
    const otherHistory = lenderHistory(page, email.id);
    await otherHistory.locator('summary').click();
    await expect(otherHistory).toContainText('SYNTHETIC-EMAIL-RECEIPT');
    await expect(otherHistory).not.toContainText('employment letter');
    await expect(card(page, email.id).locator('.financeDraftBadge')).toHaveText('Submitted');
    const timeline = page.locator('#financeCaseHistory');
    await timeline.locator('summary').click();
    await expect(timeline.getByRole('link', {name: portal.institution_name, exact: true})).toHaveCount(5);
    await expect(timeline.getByRole('link', {name: email.institution_name, exact: true})).toHaveAttribute('href', `#application-${email.id}`);
    expect(await calls(page, 'recordSubmission')).toEqual([]);
    expect(await calls(page, 'selectOffer')).toEqual([]);
    expect(await calls(page, 'download')).toEqual([]);
    await history.scrollIntoViewIfNeeded();
    await page.screenshot({path: testInfo.outputPath(`synthetic-lender-history-${source}-${testInfo.project.name}.png`)});
  });
}

test('lender history groups by application ID even when an institution has multiple applications', async ({page}) => {
  const first = application('portal', 'approved'), second = application('portal', 'rejected', {id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'});
  await install(page, {applications: [first, second], history: [
    historyEvent(first, 'financier_approved', {offer_amount: 49000, offer_rate: 2.5, offer_tenure_months: 72, missing_documents: []}, 'Synthetic first application approval.'),
    {...historyEvent(second, 'financier_rejected', {}, 'Synthetic second application rejection.'), id: 2},
    {...historyEvent(first, 'submission_admin_assigned', {}, 'Synthetic case-level reassignment.'), id: 3, application_id: null},
  ]});
  for (const a of [first, second]) await lenderHistory(page, a.id).locator('summary').click();
  await expect(lenderHistory(page, first.id)).toContainText('first application approval');
  await expect(lenderHistory(page, first.id)).not.toContainText('second application rejection');
  await expect(lenderHistory(page, second.id)).toContainText('second application rejection');
  await expect(lenderHistory(page, second.id)).not.toContainText('first application approval');
  await expect(lenderHistory(page, first.id)).not.toContainText('case-level reassignment');
  const timeline = page.locator('#financeCaseHistory');
  await timeline.locator('summary').click();
  await expect(timeline).toContainText('Submission Admin assigned');
  await expect(timeline.locator(`a[href="#application-${first.id}"]`)).toHaveCount(1);
  await expect(timeline.locator(`a[href="#application-${second.id}"]`)).toHaveCount(1);
});

test('lender history escapes recorded text, omits arbitrary evidence and clears on account change', async ({page}) => {
  const a = application('email', 'approved');
  const text = '<img src=x onerror="window.historyInjected=true">';
  await install(page, {applications: [a], history: [
    historyEvent(a, 'financier_needs_information', {missing_documents: [text], internal_test_extra: 'DO-NOT-RENDER-ARBITRARY-EVIDENCE'}, text),
    {...historyEvent(a, 'customer_offer_selected', {institution_name: 'Synthetic original institution name', offer_amount: 47000, offer_rate: 0, offer_tenure_months: 48}, 'Synthetic previous customer instruction.'), id: 2, actor: ids.other},
  ]});
  const history = lenderHistory(page, a.id);
  await history.locator('summary').click();
  await expect(history).toContainText(text);
  await expect(history.locator('img,script,a[href^="http"]')).toHaveCount(0);
  await expect(history).not.toContainText('DO-NOT-RENDER');
  await expect(history).toContainText('Synthetic original institution name');
  await expect(history).toContainText('Other Synthetic Admin');
  await expect(history).toContainText('RM47,000');
  expect(await page.evaluate(() => window.historyInjected)).toBeUndefined();
  await page.evaluate(() => window.__financeFixture.auth('USER_UPDATED', {user: {id: 'different-authenticated-user'}}));
  await expectPrivateUICleared(page);
  await expect(page.locator('[data-application-history], #financeCaseHistory')).toHaveCount(0);
});

test('lender history has an explicit empty state without borrowing current terms as past evidence', async ({page}) => {
  const a = application('portal', 'approved');
  await install(page, {applications: [a]});
  const history = lenderHistory(page, a.id);
  await history.locator('summary').click();
  await expect(history).toContainText('No application events recorded yet.');
  await expect(history).not.toContainText('RM55,000');
});

const calls = (page, method) => page.evaluate(method => window.__financeFixture.calls.filter(call => call.method === method), method);
const state = page => page.evaluate(() => ({financeCase: window.__financeFixture.financeCase, applications: window.__financeFixture.applications}));
const summary = (parent, name) => parent.locator('summary').filter({hasText: name});

async function install(page, options = {}, source = 'intake', ready = true) {
  await page.addInitScript(initializeFinancingFixture, fixture(options));
  await page.route('**/financing-data.js*', route => route.fulfill({contentType: 'text/javascript', body: financingDataMock()}));
  await page.goto(`/financing-case.html?source=${source}&id=${ids.source}`);
  if (ready) await expect(page.getByRole('heading', {name: 'Synthetic test applicant', exact: true})).toBeVisible();
}
async function expectNoOverflow(page) {
  await expect.poll(() => page.evaluate(() => ({
    viewport: innerWidth, width: document.documentElement.scrollWidth,
  }))).toEqual({viewport: page.viewportSize().width, width: page.viewportSize().width});
}
async function release(page, method, settled = 1) {
  await page.evaluate(method => window.__financeFixture.release(method), method);
  await expect.poll(() => page.evaluate(method => window.__financeFixture.settled[method] || 0, method)).toBe(settled);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}
async function expectPrivateUICleared(page) {
  await expect(page.getByRole('link', {name: /staff sign in/i})).toBeVisible();
  await expect(page.locator('#financeMain')).not.toContainText('Synthetic');
  await expect(page.locator('#financeMain form, .financeApplication, [data-file]')).toHaveCount(0);
  await expect(page.locator('#financeFilePreview')).not.toBeVisible();
  await expect(page.locator('#financeFilePreview canvas, #financeFilePreview img, #financeFilePreview a[download]')).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.__financeFixture.liveURLs.size)).toBe(0);
}
// Match the computed accessible name, not a wrapping label's raw descendant
// text: nested select options and server-rendered textarea contents are text
// descendants but are correctly excluded from the control's accessible name.
async function fillDraft(page, channel) {
  await summary(page, 'Add an institution application').click();
  const draft = page.locator('form[data-action="save-application"][data-id=""]');
  await draft.getByRole('combobox', {name: 'Bank / credit company', exact: true}).selectOption(ids[channel]);
  const channelSelect = draft.getByRole('combobox', {name: 'Submission channel', exact: true});
  await expect(channelSelect).toHaveValue('');
  await expect(channelSelect).toHaveAttribute('required', '');
  await channelSelect.selectOption(channel);
  await draft.getByRole('checkbox', {name: 'synthetic-identity.pdf', exact: true}).check();
  if (channel === 'email') {
    await draft.getByRole('textbox', {name: 'Email subject (email only)', exact: true}).fill('Synthetic email subject');
    await draft.getByRole('textbox', {name: 'Email message (email only)', exact: true}).fill('Synthetic prepared email. Attach documents manually.');
  }
  return draft;
}

for (const source of ['intake', 'loan']) {
  test(`${source}: opening an application is read-only until Start case tracking is pressed`, async ({page}) => {
    await install(page, {role: 'sales', tracking: false, handed: false}, source);
    expect(await calls(page, 'start')).toEqual([]);
    await expect(page.getByRole('button', {name: 'Start case tracking', exact: true})).toBeVisible();
    await expect(form(page, 'review')).toHaveCount(0);
    await page.getByRole('button', {name: 'Start case tracking', exact: true}).click();
    await expect(form(page, 'review')).toBeVisible();
    expect((await calls(page, 'start')).map(call => call.args)).toEqual([[source, ids.source]]);
    await expect(page.getByRole('button', {name: 'Start case tracking', exact: true})).toHaveCount(0);
  });
}

test('Salesman records missing documents, checks completeness, and explicitly hands over to a coordinator', async ({page}) => {
  await install(page, {role: 'sales', handed: false});
  let review = form(page, 'review');
  await review.getByRole('textbox', {name: 'Missing items, one per line', exact: true}).fill('Latest statement month\nClear back of identity document');
  await review.getByRole('textbox', {name: 'Review / customer follow-up note', exact: true}).fill('Synthetic review: ask customer through approved channel.');
  await review.getByRole('button', {name: 'Save completeness review', exact: true}).click();
  await expect(page.getByRole('heading', {name: 'Items to follow up.', exact: true})).toBeVisible();
  await expect(form(page, 'handoff')).toHaveCount(0);
  expect((await state(page)).financeCase.review_state).toBe('needs_information');
  expect((await calls(page, 'review'))[0].args[1].missing_items).toEqual(['Latest statement month', 'Clear back of identity document']);
  await expect(page.getByText(/no message has been sent automatically/)).toBeVisible();

  review = form(page, 'review');
  await review.getByRole('textbox', {name: 'Missing items, one per line', exact: true}).fill('');
  await review.getByRole('textbox', {name: 'Review / customer follow-up note', exact: true}).fill('All required synthetic documents checked.');
  await review.locator('[name="details"]').check();
  await review.locator('[name="documents"]').check();
  await review.getByRole('button', {name: 'Save completeness review', exact: true}).click();
  const handoff = form(page, 'handoff');
  await expect(handoff).toBeVisible();
  await handoff.getByRole('combobox', {name: 'Receiving coordinator', exact: true}).selectOption(ids.coordinator);
  await handoff.getByRole('textbox', {name: 'Handover note', exact: true}).fill('Synthetic complete package ready for independent lender applications.');
  await handoff.getByRole('button', {name: 'Hand over complete case →', exact: true}).click();
  expect(await calls(page, 'handoff')).toEqual([]);
  await handoff.locator('[name="access"]').check();
  await handoff.getByRole('button', {name: 'Hand over complete case →', exact: true}).click();
  await expect(handoff).toHaveCount(0);
  expect((await calls(page, 'handoff'))[0].args.slice(1)).toEqual([ids.coordinator, 'Synthetic complete package ready for independent lender applications.']);
  await expect(page.locator('summary').filter({hasText: 'Add an institution application'})).toHaveCount(0);
});

test('Admin creates independent portal/email drafts and email remains a manual attachment checklist', async ({page}, testInfo) => {
  await install(page);
  await expect(form(page, 'review')).toHaveCount(0);
  await expect(form(page, 'institution')).toHaveCount(0);
  const portalDraft = await fillDraft(page, 'portal');
  await portalDraft.getByRole('button', {name: 'Create application draft', exact: true}).click();
  await expect(page.locator('.financeApplication')).toHaveCount(1);
  const emailDraft = await fillDraft(page, 'email');
  await emailDraft.getByRole('textbox', {name: 'Institution-specific missing documents, one per line', exact: true}).fill('Synthetic additional employment letter');
  await emailDraft.getByRole('button', {name: 'Create application draft', exact: true}).click();
  await expect(page.locator('.financeApplication')).toHaveCount(2);
  const applications = (await state(page)).applications;
  expect(applications.map(a => [a.channel, a.status, a.submitted_at])).toEqual([['portal', 'draft', null], ['email', 'draft', null]]);
  expect(applications[0].missing_documents).toEqual([]);
  expect(applications[1].missing_documents).toEqual(['Synthetic additional employment letter']);
  expect(applications[0].id).not.toBe(applications[1].id);
  expect(await calls(page, 'recordSubmission')).toEqual([]);
  const portal = card(page, applications[0].id), email = card(page, applications[1].id);
  await expect(portal.getByRole('button', {name: /Open configured lender portal/})).toHaveCount(0);
  await summary(portal, 'Review before submission').click();
  const review = form(portal, 'review-application');
  await review.locator('[name="note"]').fill('Synthetic destination and portal package checked.');
  await review.locator('[name="review"]').check();
  await review.getByRole('button', {name: 'Mark reviewed, not submitted', exact: true}).click();
  await expect(portal.getByRole('button', {name: /Open configured lender portal/})).toHaveAttribute('data-portal', applications[0].id);
  await summary(email, 'Review prepared email & attachment checklist').click();
  const text = email.getByRole('textbox', {name: 'Prepared email review', exact: true});
  await expect(text).toBeVisible();
  await expect(text).toHaveValue(/To: financing@example.test\nSubject: Synthetic email subject/);
  await expect(text).toHaveValue(/Attachment checklist \(attach these files manually\):\n- synthetic-identity.pdf/);
  await expect(text).not.toHaveValue(/- synthetic-statement.pdf/);
  await expect(text).toHaveValue(/Prepared only\. This does not send email or attach files\./);
  await expect(text).toHaveAttribute('readonly', '');
  await expect(page.locator('a[href^="mailto:"], button[data-send], form[action^="http"]')).toHaveCount(0);
  await expect(page.getByRole('button', {name: /^(send email|submit to lender|send now)$/i})).toHaveCount(0);
  await expectNoOverflow(page);
  await page.screenshot({path: testInfo.outputPath(`synthetic-admin-multi-application-${testInfo.project.name}.png`), fullPage: true});
});

test('review is explicitly confirmed and never marks a draft as submitted', async ({page}) => {
  const a = application();
  await install(page, {applications: [a]});
  const view = card(page, a.id);
  await expect(form(view, 'submission')).toHaveCount(0);
  await summary(view, 'Review before submission').click();
  const review = form(view, 'review-application');
  await review.getByRole('textbox', {name: 'Document and destination review note', exact: true}).fill('Synthetic destination and file checklist checked.');
  await review.getByRole('button', {name: 'Mark reviewed, not submitted', exact: true}).click();
  expect(await calls(page, 'reviewApplication')).toEqual([]);
  await review.locator('[name="review"]').check();
  await review.getByRole('button', {name: 'Mark reviewed, not submitted', exact: true}).click();
  await expect(view.locator('.financeDraftBadge')).toHaveText('Reviewed, not submitted');
  expect((await state(page)).applications[0].submitted_at).toBeNull();
  expect(await calls(page, 'recordSubmission')).toEqual([]);
  await expect(view.locator('dd').filter({hasText: 'Not recorded'})).toHaveCount(2);
});

for (const channel of ['portal', 'email']) {
  test(`${channel}: actual submission requires time, reference, evidence, and personal confirmation`, async ({page}) => {
    const a = application(channel, 'ready');
    await install(page, {applications: [a]});
    const view = card(page, a.id);
    await summary(view, `Record an actual ${channel === 'email' ? 'email sent' : 'portal submission'}`).click();
    const submission = form(view, 'submission'), submit = submission.getByRole('button', {name: 'Record completed submission', exact: true});
    await submission.locator('[name="time"]').fill('');
    await submit.click();
    expect(await calls(page, 'recordSubmission')).toEqual([]);
    await submission.locator('[name="time"]').fill('2026-01-03T10:25');
    await submit.click();
    expect(await calls(page, 'recordSubmission')).toEqual([]);
    await submission.locator('[name="reference"]').fill(`SYNTHETIC-${channel}-ref`);
    await submit.click();
    expect(await calls(page, 'recordSubmission')).toEqual([]);
    await submission.locator('[name="evidence"]').fill(channel === 'email' ? 'Synthetic sent-message ID verified with recipient and attachment list.' : 'Synthetic portal completed result and reference verified.');
    await submit.click();
    expect(await calls(page, 'recordSubmission')).toEqual([]);
    await submission.locator('[name="confirmed"]').check();
    await submission.locator('[name="time"]').fill('2099-01-01T10:25');
    await submit.click();
    await expect(page.getByRole('alert')).toContainText('not a future date');
    expect(await calls(page, 'recordSubmission')).toEqual([]);
    await expect(submission.locator('[name="reference"]')).toHaveValue(`SYNTHETIC-${channel}-ref`);
    await submission.locator('[name="time"]').fill('2026-01-03T10:25');
    await expectNoOverflow(page);
    await submit.click();
    await expect(view.locator('.financeDraftBadge')).toHaveText('Submitted');
    const recorded = await calls(page, 'recordSubmission');
    expect(recorded).toHaveLength(1);
    expect(recorded[0].args[1]).toEqual({submitted_at: '2026-01-03T10:25:00.000Z', external_reference: `SYNTHETIC-${channel}-ref`, evidence: channel === 'email' ? 'Synthetic sent-message ID verified with recipient and attachment list.' : 'Synthetic portal completed result and reference verified.'});
    await expect(form(view, 'submission')).toHaveCount(0);
    await expect(view).toContainText(`SYNTHETIC-${channel}-ref`);
  });
}

test('only an approved offer can be recorded as the customer choice with explicit instructions', async ({page}) => {
  const portal = application('portal', 'submitted'), email = application('email', 'under_review');
  await install(page, {applications: [portal, email]});
  await expect(form(page, 'select')).toHaveCount(0);
  const view = card(page, portal.id);
  await summary(view, 'Record lender follow-up / offer').click();
  const outcome = form(view, 'outcome');
  await outcome.getByRole('combobox', {name: 'Lender-reported status', exact: true}).selectOption('approved');
  await outcome.locator('[name="amount"]').fill('55000');
  await outcome.locator('[name="rate"]').fill('3.25');
  await outcome.locator('[name="tenure"]').fill('60');
  await outcome.locator('[name="note"]').fill('Synthetic lender response: approved, flat annual rate; conditions verified externally.');
  await outcome.getByRole('button', {name: 'Record follow-up', exact: true}).click();
  await expect(view.locator('.financeDraftBadge')).toHaveText('Approved');
  await expect(card(page, email.id).locator('.financeDraftBadge')).toHaveText('Under review');
  await expect(form(card(page, email.id), 'select')).toHaveCount(0);
  await summary(view, 'Record this as the customer’s selected offer').click();
  const select = form(view, 'select'), submit = select.getByRole('button', {name: 'Record customer-selected offer', exact: true});
  await submit.click();
  expect(await calls(page, 'selectOffer')).toEqual([]);
  await select.locator('[name="instruction"]').fill('Synthetic customer explicitly selected this approved offer during a verified call.');
  await submit.click();
  expect(await calls(page, 'selectOffer')).toEqual([]);
  await select.locator('[name="choice"]').check();
  await submit.click();
  await expect(view.getByText('Customer-selected offer', {exact: true})).toBeVisible();
  await expect(page.locator('.financeNotice').filter({hasText: 'Customer-selected offer:'})).toContainText('RM55,000 · 3.25% · 60 months');
  expect((await state(page)).financeCase.selected_application_id).toBe(portal.id);
  expect((await calls(page, 'selectOffer'))[0].args[1]).toMatchObject({id: portal.id, revision: 2, status: 'approved'});
  expect((await state(page)).applications[1].status).toBe('under_review');
  await expect(form(view, 'select')).toHaveCount(0);
});

for (const role of ['sales', 'office_admin', 'admin']) {
  test(`unrelated ${role} has no review, handover, application, outcome, choice, or configuration controls`, async ({page}) => {
    await install(page, {role, userId: ids.other, applications: [application('portal', 'ready'), application('email', 'approved')]});
    await expect(page.locator('#financeMain form')).toHaveCount(0);
    await expect(page.locator('summary').filter({hasText: 'Add an institution application'})).toHaveCount(0);
    await expect(page.locator('summary').filter({hasText: 'Institution settings'})).toHaveCount(0);
    expect((await calls(page, 'load')).length).toBe(1);
  });
}

test('only Super Admin sees institution configuration controls', async ({page}) => {
  await install(page, {role: 'super_admin'});
  await summary(page, 'Institution settings · Super Admin').click();
  await expect(form(page, 'institution')).toHaveCount(3);
  await summary(page, 'Add a verified institution').click();
  await expect(page.getByRole('textbox', {name: 'Verified HTTPS portal URL', exact: true}).last()).toBeVisible();
});

test('repeated draft submission is locked until completion and creates only one application', async ({page}) => {
  await install(page, {defer: ['saveApplication']});
  const draft = await fillDraft(page, 'portal');
  await draft.getByRole('button', {name: 'Create application draft', exact: true}).click();
  await expect(page.locator('#financeMain')).toHaveAttribute('aria-busy', 'true');
  await expect(draft.getByRole('button', {name: 'Create application draft', exact: true})).toBeDisabled();
  await draft.evaluate(node => {node.dispatchEvent(new Event('submit', {bubbles: true, cancelable: true})); node.dispatchEvent(new Event('submit', {bubbles: true, cancelable: true}));});
  expect(await calls(page, 'saveApplication')).toHaveLength(1);
  await release(page, 'saveApplication');
  await expect(page.locator('.financeApplication')).toHaveCount(1);
  expect((await state(page)).applications).toHaveLength(1);
});

test('save failure preserves every entered field and allows a deliberate retry', async ({page}) => {
  await install(page);
  await page.evaluate(() => {window.__financeFixture.failures.saveApplication = 'Synthetic revision conflict. Review and retry.';});
  const draft = await fillDraft(page, 'email');
  await draft.getByRole('textbox', {name: 'Internal application note', exact: true}).fill('Keep this synthetic draft note.');
  await draft.getByRole('button', {name: 'Create application draft', exact: true}).click();
  await expect(page.getByRole('alert')).toHaveText('Synthetic revision conflict. Review and retry.');
  await expect(draft.getByRole('combobox', {name: 'Bank / credit company', exact: true})).toHaveValue(ids.email);
  await expect(draft.getByRole('combobox', {name: 'Submission channel', exact: true})).toHaveValue('email');
  await expect(draft.getByRole('textbox', {name: 'Email subject (email only)', exact: true})).toHaveValue('Synthetic email subject');
  await expect(draft.getByRole('textbox', {name: 'Email message (email only)', exact: true})).toHaveValue('Synthetic prepared email. Attach documents manually.');
  await expect(draft.getByRole('textbox', {name: 'Internal application note', exact: true})).toHaveValue('Keep this synthetic draft note.');
  await expect(draft.getByRole('checkbox', {name: 'synthetic-identity.pdf', exact: true})).toBeChecked();
  await expect(draft.getByRole('button', {name: 'Create application draft', exact: true})).toBeEnabled();
  await expectNoOverflow(page);
  await page.evaluate(() => {delete window.__financeFixture.failures.saveApplication;});
  await draft.getByRole('button', {name: 'Create application draft', exact: true}).click();
  await expect(page.locator('.financeApplication')).toHaveCount(1);
  expect(await calls(page, 'saveApplication')).toHaveLength(2);
});

for (const event of ['SIGNED_OUT', 'USER_UPDATED']) {
  for (const pending of ['who', 'load', 'download']) {
    test(`${event}: a pending ${pending} cannot restore sensitive case data`, async ({page}) => {
      await install(page, {applications: [application('email', 'ready')], defer: [pending]}, 'intake', pending === 'download');
      if (pending === 'download') {
        await summary(card(page, application('email').id), 'Review prepared email & attachment checklist').click();
        await page.locator(`[data-file="${ids.file}"]`).click();
        await expect(page.locator('#financeFilePreview')).toBeVisible();
      }
      await expect.poll(() => page.evaluate(method => window.__financeFixture.pending.filter(item => item.method === method).length, pending)).toBe(1);
      await page.evaluate(event => window.__financeFixture.auth(event, event === 'SIGNED_OUT' ? null : {user: {id: 'different-authenticated-user'}}), event);
      if (pending === 'who' && event === 'USER_UPDATED') {
        await expect(page.locator('#financeMain')).not.toContainText('Synthetic');
        expect(await calls(page, 'load')).toEqual([]);
      } else await expectPrivateUICleared(page);
      await release(page, pending);
      await expectPrivateUICleared(page);
      if (pending === 'who') expect(await calls(page, 'load')).toEqual([]);
    });
  }
}

test('Sign out clears a rendered PDF, prepared email, and private object URLs', async ({page}) => {
  const a = application('email', 'ready');
  await install(page, {applications: [a]});
  await summary(card(page, a.id), 'Review prepared email & attachment checklist').click();
  await page.locator(`[data-file="${ids.file}"]`).click();
  await expect(page.locator('#financeFilePreview canvas')).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.__financeFixture.liveURLs.size)).toBe(1);
  // A modal blocks the header button, so use the actual auth callback as the
  // backend would on expiration; the ordinary header button has its own test.
  await page.evaluate(() => window.__financeFixture.auth('SIGNED_OUT', null));
  await expectPrivateUICleared(page);
});

test('Sign out button clears the case while a save is pending', async ({page}) => {
  await install(page, {defer: ['saveApplication']});
  const draft = await fillDraft(page, 'email');
  await draft.getByRole('button', {name: 'Create application draft', exact: true}).click();
  await answerDiscard(page,()=>page.getByRole('button', {name: 'Sign out', exact: true}).click(),true);
  await expectPrivateUICleared(page);
  await release(page, 'saveApplication');
  await expectPrivateUICleared(page);
  expect(await calls(page, 'signOut')).toHaveLength(1);
});


test('coordinator assigns and reassigns the Admin but cannot process lender applications', async ({page}) => {
  await install(page, {role: 'office_admin', userId: ids.coordinator, assigned: false, applications: [application('portal', 'ready'), application('email', 'approved')]});
  await expect(page.locator('#financeMain form')).toHaveCount(1);
  await expect(form(page, 'assign-admin')).toBeVisible();
  await expect(page.locator('summary').filter({hasText: 'Add an institution application'})).toHaveCount(0);
  await expect(form(page, 'submission')).toHaveCount(0);
  await expect(form(page, 'outcome')).toHaveCount(0);
  await expect(form(page, 'select')).toHaveCount(0);
  await expect(page.getByRole('button', {name: /Open configured lender portal/})).toHaveCount(0);
  let assign = form(page, 'assign-admin');
  await assign.getByRole('combobox', {name: 'Responsible Submission Admin', exact: true}).selectOption(ids.office);
  await assign.getByRole('textbox', {name: 'Assignment / reassignment reason', exact: true}).fill('Synthetic initial assignment to available submission staff.');
  await assign.getByRole('button', {name: 'Save Admin assignment', exact: true}).click();
  expect(await calls(page, 'assignAdmin')).toEqual([]);
  await assign.locator('[name="access"]').check();
  await assign.getByRole('button', {name: 'Save Admin assignment', exact: true}).click();
  await expect.poll(async () => (await state(page)).financeCase.office_admin).toBe(ids.office);
  await expect(page.locator('#financeMain form')).toHaveCount(1);
  assign = form(page, 'assign-admin');
  await assign.getByRole('combobox', {name: 'Responsible Submission Admin', exact: true}).selectOption(ids.other);
  await assign.getByRole('textbox', {name: 'Assignment / reassignment reason', exact: true}).fill('Synthetic reassignment for workload coverage.');
  await assign.locator('[name="access"]').check();
  await assign.getByRole('button', {name: 'Save Admin assignment', exact: true}).click();
  await expect.poll(async () => (await state(page)).financeCase.office_admin).toBe(ids.other);
  expect((await state(page)).financeCase.coordinator).toBe(ids.coordinator);
  expect((await calls(page, 'assignAdmin')).map(call => call.args[1])).toEqual([ids.office, ids.other]);
  await expect(page.locator('#financeMain form')).toHaveCount(1);
});

test('global coordinator can route another receiving coordinator’s handed-over case without submission powers', async ({page}) => {
  await install(page, {role: 'office_admin', userId: ids.coordinator, caseOverrides: {coordinator: ids.other}, applications: [application('portal', 'ready')]});
  const assign = form(page, 'assign-admin');
  await expect(assign).toBeVisible();
  await expect(page.getByText('Your coordinator capability covers all submitted loan cases.', {exact: false})).toBeVisible();
  await expect(form(page, 'submission')).toHaveCount(0);
  await expect(form(page, 'outcome')).toHaveCount(0);
  await expect(page.getByRole('button', {name: /Open configured lender portal/})).toHaveCount(0);
  await assign.getByRole('combobox', {name: 'Responsible Submission Admin', exact: true}).selectOption(ids.other);
  await assign.getByRole('textbox', {name: 'Assignment / reassignment reason', exact: true}).fill('Synthetic global coordinator workload reassignment.');
  await assign.locator('[name="access"]').check();
  await assign.getByRole('button', {name: 'Save Admin assignment', exact: true}).click();
  await expect.poll(async () => (await state(page)).financeCase.office_admin).toBe(ids.other);
  expect((await state(page)).financeCase.coordinator).toBe(ids.other);
  expect(await calls(page, 'assignAdmin')).toHaveLength(1);
  await expect(form(page, 'assign-admin')).toBeVisible();
});

for (const source of ['intake', 'loan']) {
  test(`${source}: global coordinator can review a submitted case before handover but cannot bypass the Salesman check`, async ({page}) => {
    await install(page, {role: 'office_admin', userId: ids.coordinator, handed: false}, source);
    await expect(page.getByRole('heading', {name: 'Synthetic test applicant', exact: true})).toBeVisible();
    await expect(page.locator('[data-file]')).toHaveCount(2);
    await expect(form(page, 'assign-admin')).toHaveCount(0);
    await expect(form(page, 'review')).toHaveCount(0);
    await expect(form(page, 'handoff')).toHaveCount(0);
    await expect(form(page, 'submission')).toHaveCount(0);
    expect(await calls(page, 'assignAdmin')).toHaveLength(0);
  });
}

test('global coordinator explicitly adopts a legacy handover without changing source or bypassing review', async ({page}) => {
  const legacy = {office_admin: ids.office, handed_at: '2026-01-02T00:00:00.000Z', status: 'Sent to Office', revision: 7};
  await install(page, {role: 'office_admin', userId: ids.coordinator, tracking: false, sourceOverrides: legacy});
  expect(await calls(page, 'adoptLegacy')).toHaveLength(0);
  expect(await calls(page, 'start')).toHaveLength(0);
  await expect(page.getByRole('button', {name: 'Start case tracking', exact: true})).toHaveCount(0);
  await expect(page.getByText('Existing Salesman account', {exact:true})).toBeVisible();
  await expect(page.getByText(ids.sales, {exact:true})).toBeVisible();
  await expect(page.getByText('Current Submission Admin account', {exact:true})).toBeVisible();
  await expect(page.getByText(ids.office, {exact:true})).toBeVisible();
  const original = await page.evaluate(() => structuredClone(window.__financeFixture.source));
  const adopt = form(page, 'adopt-legacy');
  await adopt.getByRole('textbox', {name: 'Reason for adopting this existing handover', exact: true}).fill('Synthetic coordinator reviewed the existing Salesman and Admin mapping.');
  await adopt.getByRole('button', {name: 'Adopt legacy handover into case tracking', exact: true}).click();
  expect(await calls(page, 'adoptLegacy')).toHaveLength(0);
  await adopt.locator('[name="adopt"]').check();
  await adopt.getByRole('button', {name: 'Adopt legacy handover into case tracking', exact: true}).click();
  await expect(form(page, 'assign-admin')).toBeVisible();
  expect((await state(page)).financeCase.office_admin).toBe(ids.office);
  expect((await state(page)).financeCase.review_state).toBe('pending');
  expect((await state(page)).financeCase.coordinator).toBe(ids.coordinator);
  expect(await page.evaluate(() => window.__financeFixture.source)).toEqual(original);
  expect((await calls(page, 'adoptLegacy'))[0].args[1].revision).toBe(7);
  await expect(page.locator('summary').filter({hasText: 'Add an institution application'})).toHaveCount(0);
  await expect(form(page, 'submission')).toHaveCount(0);
});

for (const role of ['sales','office_admin']) {
  test(`${role}: legacy adoption is unavailable without global coordinator capability`, async ({page}) => {
    await install(page, {role, tracking: false, sourceOverrides: {office_admin: ids.office, handed_at: '2026-01-02T00:00:00.000Z', revision: 7}});
    await expect(form(page, 'adopt-legacy')).toHaveCount(0);
    await expect(page.getByRole('button', {name: 'Start case tracking', exact: true})).toHaveCount(0);
    await expect(page.getByText('A configured global loan coordinator or Super Admin must review and explicitly adopt this existing handover.', {exact: true})).toBeVisible();
    expect(await calls(page, 'adoptLegacy')).toHaveLength(0);
    expect(await calls(page, 'start')).toHaveLength(0);
  });
}

test('coordinator id without active dispatcher capability grants no assignment controls', async ({page}) => {
  await install(page, {role: 'office_admin', userId: ids.coordinator, dispatcher: false, assigned: false});
  await expect(page.locator('#financeMain form')).toHaveCount(0);
});

test('previously assigned Admin has no processing controls after case reassignment', async ({page}) => {
  await install(page, {caseOverrides: {office_admin: ids.other}, applications: [application('portal', 'ready'), application('email', 'approved')]});
  await expect(page.locator('#financeMain form')).toHaveCount(0);
  await expect(page.getByRole('button', {name: /Open configured lender portal/})).toHaveCount(0);
});

test('stale institution configuration disables destinations and submission until fresh draft review', async ({page}) => {
  const portal = application('portal', 'ready', {institution_revision: 0});
  const email = application('email', 'ready', {institution_revision: 0});
  await install(page, {applications: [portal, email]});
  await expect(page.locator('.financeNotice').filter({hasText: 'Institution configuration changed or is inactive.'})).toHaveCount(2);
  await expect(page.getByRole('button', {name: /Open configured lender portal/})).toHaveCount(0);
  await expect(page.getByRole('textbox', {name: 'Prepared email review', exact: true})).toHaveCount(0);
  await expect(form(page, 'submission')).toHaveCount(0);
  await expect(form(page, 'review-application')).toHaveCount(0);
  const portalView = card(page, portal.id);
  await summary(portalView, 'Edit prepared application').click();
  await form(portalView, 'save-application').getByRole('button', {name: 'Save draft changes', exact: true}).click();
  await expect(portalView.locator('.financeDraftBadge')).toHaveText('Draft');
  await expect(form(portalView, 'review-application')).toHaveCount(1);
  await expect(form(portalView, 'submission')).toHaveCount(0);
  expect((await state(page)).applications[0].institution_revision).toBe(1);
  expect((await state(page)).applications[1].institution_revision).toBe(0);
});

test('changing reviewed draft fields invalidates readiness without recording a submission', async ({page}) => {
  const a = application('email', 'ready');
  await install(page, {applications: [a]});
  const view = card(page, a.id);
  await summary(view, 'Edit prepared application').click();
  const edit = form(view, 'save-application');
  await edit.getByRole('textbox', {name: 'Email subject (email only)', exact: true}).fill('Changed synthetic subject requires a new review');
  await edit.getByRole('button', {name: 'Save draft changes', exact: true}).click();
  await expect(view.locator('.financeDraftBadge')).toHaveText('Draft');
  await expect(form(view, 'submission')).toHaveCount(0);
  expect((await state(page)).applications[0].submitted_at).toBeNull();
  expect(await calls(page, 'recordSubmission')).toEqual([]);
});


test('repeated completion confirmation records one actual submission while the request is pending', async ({page}) => {
  const a = application('email', 'ready');
  await install(page, {applications: [a], defer: ['recordSubmission']});
  const view = card(page, a.id);
  await summary(view, 'Record an actual email sent').click();
  const submission = form(view, 'submission');
  await submission.locator('[name="time"]').fill('2026-01-03T10:25');
  await submission.locator('[name="reference"]').fill('SYNTHETIC-ONE-SEND');
  await submission.locator('[name="evidence"]').fill('Synthetic sent-message receipt with correct recipient and attachment list.');
  await submission.locator('[name="confirmed"]').check();
  await submission.getByRole('button', {name: 'Record completed submission', exact: true}).click();
  await expect(submission.getByRole('button', {name: 'Record completed submission', exact: true})).toBeDisabled();
  await submission.evaluate(node => {node.dispatchEvent(new Event('submit', {bubbles: true, cancelable: true})); node.dispatchEvent(new Event('submit', {bubbles: true, cancelable: true}));});
  expect(await calls(page, 'recordSubmission')).toHaveLength(1);
  await release(page, 'recordSubmission');
  await expect(view.locator('.financeDraftBadge')).toHaveText('Submitted');
  await expect(form(view, 'submission')).toHaveCount(0);
  expect(await calls(page, 'recordSubmission')).toHaveLength(1);
});


for (const channel of ['portal', 'email']) {
  test(`${channel}: revalidates prepared destination before opening or revealing it`, async ({page}) => {
    const a = application(channel, 'ready');
    await install(page, {applications: [a]});
    await page.evaluate(() => {window.__financeFixture.defer.push('load');});
    const view = card(page, a.id);
    if (channel === 'portal') await view.getByRole('button', {name: /Open configured lender portal/}).click();
    else await summary(view, 'Review prepared email & attachment checklist').click();
    await expect.poll(async () => (await calls(page, 'load')).length).toBe(2);
    expect(await page.evaluate(() => window.__financeFixture.openedWindows)).toEqual(channel === 'portal' ? [['about:blank', '_blank']] : []);
    expect(await page.evaluate(() => window.__financeFixture.lenderNavigations)).toEqual([]);
    if (channel === 'portal') expect(await page.evaluate(() => window.__financeFixture.popups[0])).toMatchObject({opener: null, closed: false, navigations: []});
    if (channel === 'email') await expect(view.getByRole('textbox', {name: 'Prepared email review', exact: true})).not.toBeVisible();
    await release(page, 'load', 2);
    if (channel === 'portal') {
      await expect.poll(() => page.evaluate(() => window.__financeFixture.lenderNavigations)).toEqual(['https://portal.example.test/financing']);
      expect(await page.evaluate(() => window.__financeFixture.popups[0])).toMatchObject({opener: null, closed: false, navigations: ['https://portal.example.test/financing']});
    } else await expect(view.getByRole('textbox', {name: 'Prepared email review', exact: true})).toBeVisible();
    expect(await calls(page, 'recordSubmission')).toEqual([]);
  });

  for (const changed of ['institution', 'application', 'case']) {
    test(`${channel}: a live ${changed} revision change blocks the stale prepared destination`, async ({page}) => {
      const a = application(channel, 'ready');
      await install(page, {applications: [a]});
      await page.evaluate(({changed, institutionId}) => {
        const s = window.__financeFixture;
        if (changed === 'institution') s.institutions.find(i => i.id === institutionId).revision++;
        else if (changed === 'application') s.applications[0].revision++;
        else s.financeCase.revision++;
      }, {changed, institutionId: ids[channel]});
      const view = card(page, a.id);
      if (channel === 'portal') await view.getByRole('button', {name: /Open configured lender portal/}).click();
      else await summary(view, 'Review prepared email & attachment checklist').click();
      await expect(page.getByRole('alert')).toContainText('Case or institution configuration changed.');
      expect(await calls(page, 'load')).toHaveLength(2);
      expect(await page.evaluate(() => window.__financeFixture.openedWindows)).toEqual(channel === 'portal' ? [['about:blank', '_blank']] : []);
      expect(await page.evaluate(() => window.__financeFixture.lenderNavigations)).toEqual([]);
      if (channel === 'portal') expect(await page.evaluate(() => window.__financeFixture.popups[0])).toMatchObject({opener: null, closed: true, navigations: []});
      if (channel === 'email') {
        await expect(view.locator('details[data-email]')).not.toHaveAttribute('open', '');
        await expect(view.getByRole('textbox', {name: 'Prepared email review', exact: true})).not.toBeVisible();
      }
      expect(await calls(page, 'recordSubmission')).toEqual([]);
      if (changed === 'institution') {
        await page.getByRole('button', {name: 'Refresh case', exact: true}).click();
        await expect(view).toContainText('Institution configuration changed or is inactive.');
        await expect(view.getByRole('button', {name: /Open configured lender portal/})).toHaveCount(0);
        await expect(view.locator('details[data-email]')).toHaveCount(0);
      }
    });
  }

  test(`${channel}: sign out during destination revalidation prevents late opening or email reveal`, async ({page}) => {
    const a = application(channel, 'ready');
    await install(page, {applications: [a]});
    await page.evaluate(() => {window.__financeFixture.defer.push('load');});
    const view = card(page, a.id);
    if (channel === 'portal') await view.getByRole('button', {name: /Open configured lender portal/}).click();
    else await summary(view, 'Review prepared email & attachment checklist').click();
    await expect.poll(async () => (await calls(page, 'load')).length).toBe(2);
    await page.getByRole('button', {name: 'Sign out', exact: true}).click();
    await expectPrivateUICleared(page);
    await release(page, 'load', 2);
    await expectPrivateUICleared(page);
    expect(await page.evaluate(() => window.__financeFixture.openedWindows)).toEqual(channel === 'portal' ? [['about:blank', '_blank']] : []);
    expect(await page.evaluate(() => window.__financeFixture.lenderNavigations)).toEqual([]);
    if (channel === 'portal') expect(await page.evaluate(() => window.__financeFixture.popups[0])).toMatchObject({opener: null, closed: true, navigations: []});
  });
}

test('leaving the page hides prepared email and returning requires a fresh destination check', async ({page}) => {
  const a = application('email', 'ready');
  await install(page, {applications: [a]});
  const view = card(page, a.id), email = view.getByRole('textbox', {name: 'Prepared email review', exact: true});
  await summary(view, 'Review prepared email & attachment checklist').click();
  await expect(email).toBeVisible();
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', {configurable: true, value: true});
    document.dispatchEvent(new Event('visibilitychange'));
    delete document.hidden;
    window.__financeFixture.institutions.find(i => i.kind === 'credit_company').revision++;
  });
  await expect(email).not.toBeVisible();
  await expect(view.locator('details[data-email]')).not.toHaveAttribute('open', '');
  await summary(view, 'Review prepared email & attachment checklist').click();
  await expect(page.getByRole('alert')).toContainText('Case or institution configuration changed.');
  await expect(email).not.toBeVisible();
  expect(await calls(page, 'load')).toHaveLength(3);
});


test('blocked portal popup shows a recoverable message without verifying or navigating a destination', async ({page}) => {
  const a = application('portal', 'ready');
  await install(page, {applications: [a]});
  await page.evaluate(() => {window.__financeFixture.popupBlocked = true;});
  const open = card(page, a.id).getByRole('button', {name: /Open configured lender portal/});
  await open.click();
  await expect(page.getByRole('alert')).toHaveText('The browser blocked the portal tab. Allow popups for E2 and try again.');
  await expect(open).toBeEnabled();
  expect(await calls(page, 'load')).toHaveLength(1);
  expect(await page.evaluate(() => window.__financeFixture.openedWindows)).toEqual([['about:blank', '_blank']]);
  expect(await page.evaluate(() => window.__financeFixture.popups)).toEqual([]);
  expect(await page.evaluate(() => window.__financeFixture.lenderNavigations)).toEqual([]);
  expect(await calls(page, 'recordSubmission')).toEqual([]);
});

function registeredListMock(dispatcher = true) {
  const userId = dispatcher ? ids.coordinator : ids.office;
  const rows = [{id:ids.source,vehicle_summary:{name:'Synthetic registered vehicle',plate:'TEST ONLY',price:60000},details:{name:'Synthetic registered applicant'},status:'Submitted to E2',assigned_sales:dispatcher?ids.sales:ids.office,submitted_at:'2026-01-01T00:00:00Z',updated_at:'2026-01-01T00:00:00Z',revision:1}];
  return `
    export const check = r => { if(r.error) throw r.error; return r.data; };
    const rows = ${JSON.stringify(rows)};
    export const db = {
      auth: { getSession: async () => ({data:{session:{user:{id:${JSON.stringify(userId)}}}}}),
        onAuthStateChange(callback) {window.__registeredAuth=callback;},
        signOut: async () => {window.__registeredAuth('SIGNED_OUT',null);return {data:null};}},
      rpc: async name => {if(name==='e2_is_super_admin')return {data:false};if(name==='e2_finance_is_dispatcher')return {data:${dispatcher}};throw Error('Unexpected mutation in read-only registered-list fixture: '+name);},
      from(table) {const q={select(){return q},eq(){return q},not(){return q},order(){return q},range(){return q},
        single:async()=>({data:table==='staff_memberships'?{role:'office_admin',active:true}:rows[0]}),
        then(resolve,reject){return Promise.resolve({data:table==='loan_events'?[]:rows}).then(resolve,reject)}};return q;}
    };`;
}
for (const dispatcher of [true,false]) {
  // Parse the mock even if CI cannot launch its browser.
  await import(`data:text/javascript;charset=utf-8,${encodeURIComponent(registeredListMock(dispatcher))}`);
}

test('global coordinator registered-loan list exposes read access without unrelated legacy progress controls', async ({page}) => {
  await page.route('**/e2-data.js*', route=>route.fulfill({contentType:'text/javascript',body:registeredListMock(true)}));
  await page.goto('/loans.html');
  await expect(page.getByText('All submitted registered loan cases are visible to your coordinator capability.',{exact:false})).toBeVisible();
  await page.locator(`[data-loan="${ids.source}"]`).click();
  await expect(page.getByRole('heading',{name:'Synthetic registered applicant',exact:true})).toBeVisible();
  await expect(page.locator('#statusLoan,#assignLoan')).toHaveCount(0);
  await expect(page.getByRole('link',{name:'Review & submit financing case ↗',exact:true})).toHaveAttribute('href',`financing-case.html?source=loan&id=${ids.source}`);
  await page.evaluate(()=>window.__registeredAuth('USER_UPDATED',{user:{id:'different-synthetic-account'}}));
  await expect(page.getByRole('link',{name:'Staff sign in ↗',exact:true})).toBeVisible();
  await expect(page.locator('#staffLoans')).not.toContainText('Synthetic registered applicant');
});

test('assigned legacy registered-loan Admin keeps their own permitted follow-up controls', async ({page}) => {
  await page.route('**/e2-data.js*', route=>route.fulfill({contentType:'text/javascript',body:registeredListMock(false)}));
  await page.goto('/loans.html');
  await expect(page.getByText('Submitted applications within your assigned access.',{exact:false})).toBeVisible();
  await page.locator(`[data-loan="${ids.source}"]`).click();
  await expect(page.locator('#statusLoan')).toBeVisible();
  await expect(page.locator('#assignLoan')).toHaveCount(0);
});


test('follow-up schedule, completion, cancellation and history retain dates and revisions',async({page},info)=>{
 await install(page,{applications:[application('portal','under_review')]});
 const open=()=>page.getByText('Follow-up date / 跟进安排',{exact:true}).click();
 await open();let f=form(page,'followup');
 await f.locator('[name="next_date"]').fill('2026-12-08');await f.locator('[name="note"]').fill('Synthetic call bank tomorrow for an update.');await f.getByRole('button').click();
 await expect(page.locator('#financeUnsaved')).toBeHidden();expect((await calls(page,'saveFollowup'))[0].args[1]).toEqual({action:'schedule',next_date:'2026-12-08',note:'Synthetic call bank tomorrow for an update.'});
 await open();f=form(page,'followup');await f.locator('[name="action"]').selectOption('complete');await expect(f.locator('[name="next_date"]')).toHaveValue('');
 await f.locator('[name="next_date"]').fill('2026-12-09');await f.locator('[name="note"]').fill('Synthetic bank contacted; awaiting reply tomorrow.');await f.getByRole('button').click();
 expect((await calls(page,'saveFollowup'))[1].args[0].revision).toBe(2);
 await page.locator('[data-application-history] summary').click();await expect(page.locator('[data-application-history]')).toContainText('2026-12-08');await expect(page.locator('[data-application-history]')).toContainText('2026-12-09');
 await page.screenshot({path:info.outputPath('followup-date-history.png'),fullPage:true});
 await open();f=form(page,'followup');await f.locator('[name="action"]').selectOption('cancel');await expect(f.locator('[name="next_date"]')).toBeDisabled();await f.locator('[name="note"]').fill('Synthetic reminder cancelled for documented reason.');await f.getByRole('button').click();
 expect((await calls(page,'saveFollowup'))[2].args[1].next_date).toBeNull();await expect(page.locator('.financeApplication')).toContainText('Not scheduled /');
});

test('failed follow-up save retains date and note with unsaved protection',async({page})=>{
 await install(page,{applications:[application('portal','submitted')]});await page.getByText('Follow-up date / 跟进安排',{exact:true}).click();const f=form(page,'followup');
 await f.locator('[name="next_date"]').fill('2026-12-08');await f.locator('[name="note"]').fill('Synthetic pending work must be retained.');await page.evaluate(()=>window.__financeFixture.failures.saveFollowup='Application changed. Reload before saving.');
 await f.getByRole('button').click();await expect(page.locator('#financeError')).toContainText('Application changed');await expect(f.locator('[name="next_date"]')).toHaveValue('2026-12-08');
 await answerDiscard(page,()=>page.getByRole('button',{name:'Refresh case',exact:true}).click(),false);await expect(f.locator('[name="note"]')).toHaveValue('Synthetic pending work must be retained.');
});

test('follow-up writes hidden from Salesman, coordinator and terminal bank states',async({page})=>{
 for(const data of [{role:'sales'},{role:'office_admin',userId:ids.coordinator},{role:'admin'},...['draft','ready','approved','rejected','withdrawn'].map(status=>({applications:[application('portal',status)]}))]){
  await install(page,{applications:[application('portal','submitted')],...data});await expect(form(page,'followup')).toHaveCount(0);
 }
 await install(page,{role:'super_admin',applications:[application('portal','needs_information')]});await expect(form(page,'followup')).toHaveCount(1);
});
