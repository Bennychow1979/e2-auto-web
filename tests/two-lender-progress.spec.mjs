import {test as base, expect} from '@playwright/test';
import {application, fixture, financingDataMock, initializeFinancingFixture, ids} from './fixtures/financing-fixtures.mjs';

// Acceptance step "save each lender's progress separately" through the real
// financing page. Synthetic fixture only: no backend, lender or email contact.
const test = base.extend({
  audit: [async ({page, context, baseURL}, use) => {
    const external = [], errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/e2-config.js*', route => route.fulfill({contentType:'text/javascript',body:'window.E2_CONFIG = Object.freeze({financingCases:true});'}));
    await context.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (['http:','https:'].includes(url.protocol) && url.origin !== new URL(baseURL).origin) {external.push(url.href); await route.abort('blockedbyclient');}
      else await route.continue();
    });
    await use();
    expect(external).toEqual([]);
    expect(errors).toEqual([]);
  }, {auto: true}],
});
test.use({timezoneId: 'UTC', serviceWorkers: 'block'});
const card = (page, id) => page.locator(`#application-${id}`);
const form = (parent, action) => parent.locator(`form[data-action="${action}"]`);
const summary = (parent, name) => parent.locator('summary').filter({hasText: name});
const calls = (page, method) => page.evaluate(m => window.__financeFixture.calls.filter(c => c.method === m), method);
const apps = page => page.evaluate(() => window.__financeFixture.applications);

test('two lenders: each progress save targets only its own application', async ({page}) => {
  const bankA = application('portal', 'submitted'), bankB = application('email', 'submitted');
  await page.addInitScript(initializeFinancingFixture, fixture({applications: [bankA, bankB]}));
  await page.route('**/financing-data.js*', route => route.fulfill({contentType:'text/javascript', body: financingDataMock()}));
  await page.goto(`/financing-case.html?source=intake&id=${ids.source}`);
  await expect(page.getByRole('heading', {name: 'Synthetic test applicant', exact: true})).toBeVisible();

  // Bank A: lender asks for more information.
  await summary(card(page, bankA.id), 'Record lender follow-up / offer').click();
  const outA = form(card(page, bankA.id), 'outcome');
  await outA.getByRole('combobox', {name: 'Lender-reported status', exact: true}).selectOption('needs_information');
  await outA.locator('[name="missing"]').fill('FICTIONAL latest EPF\nFICTIONAL utility bill');
  await outA.locator('[name="note"]').fill('Synthetic Bank A requested two more documents.');
  await outA.getByRole('button', {name: 'Record follow-up', exact: true}).click();
  await expect(card(page, bankA.id).locator('.financeDraftBadge')).toHaveText('Missing information');
  await expect(card(page, bankB.id).locator('.financeDraftBadge')).toHaveText('Submitted');

  // Bank B: approved with an offer, saved separately.
  await summary(card(page, bankB.id), 'Record lender follow-up / offer').click();
  const outB = form(card(page, bankB.id), 'outcome');
  await outB.getByRole('combobox', {name: 'Lender-reported status', exact: true}).selectOption('approved');
  await outB.locator('[name="amount"]').fill('55000');
  await outB.locator('[name="rate"]').fill('3.1');
  await outB.locator('[name="tenure"]').fill('84');
  await outB.locator('[name="note"]').fill('Synthetic Bank B approved; flat rate stated by lender.');
  await outB.getByRole('button', {name: 'Record follow-up', exact: true}).click();
  await expect(card(page, bankB.id).locator('.financeDraftBadge')).toHaveText('Approved');

  const recorded = await calls(page, 'outcome');
  expect(recorded.map(c => [c.args[0].id, c.args[1].next_status])).toEqual([[bankA.id,'needs_information'],[bankB.id,'approved']]);
  const final = await apps(page);
  expect(final.find(a => a.id === bankA.id)).toMatchObject({status:'needs_information', missing_documents:['FICTIONAL latest EPF','FICTIONAL utility bill'], offer_amount:null});
  expect(final.find(a => a.id === bankB.id)).toMatchObject({status:'approved', offer_amount:55000, offer_tenure_months:84});
  await expect(card(page, bankA.id)).toContainText('Missing: FICTIONAL latest EPF · FICTIONAL utility bill');
  await expect(page.locator('ul[aria-label="Lender follow-up overview"]')).toContainText('Needs: FICTIONAL latest EPF; FICTIONAL utility bill');
});

test('two lenders: unsaved Bank A edits are protected when Bank B is saved', async ({page}) => {
  const bankA = application('portal', 'submitted'), bankB = application('email', 'submitted');
  await page.addInitScript(initializeFinancingFixture, fixture({applications: [bankA, bankB]}));
  await page.route('**/financing-data.js*', route => route.fulfill({contentType:'text/javascript', body: financingDataMock()}));
  await page.goto(`/financing-case.html?source=intake&id=${ids.source}`);
  await expect(page.getByRole('heading', {name: 'Synthetic test applicant', exact: true})).toBeVisible();
  await summary(card(page, bankA.id), 'Record lender follow-up / offer').click();
  await form(card(page, bankA.id), 'outcome').locator('[name="note"]').fill('Unsaved Bank A note');
  await summary(card(page, bankB.id), 'Record lender follow-up / offer').click();
  const outB = form(card(page, bankB.id), 'outcome');
  await outB.locator('[name="note"]').fill('Synthetic Bank B still under review.');
  let prompted = 0;
  page.once('dialog', d => {prompted++; d.dismiss();});
  await outB.getByRole('button', {name: 'Record follow-up', exact: true}).click();
  await expect.poll(() => prompted).toBe(1);
  expect(await calls(page, 'outcome')).toEqual([]);
  await expect(form(card(page, bankA.id), 'outcome').locator('[name="note"]')).toHaveValue('Unsaved Bank A note');
});
