import {test as base, expect} from '@playwright/test';
import {fixture, financingDataMock, initializeFinancingFixture, ids} from './fixtures/financing-fixtures.mjs';

// Regression: system change notices were prefilled into "Missing items", so a
// Salesman re-review re-sent them and the case stayed in "Missing information".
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
const SYSTEM = 'Source documents changed. Repeat the Salesman and submission checks.';

for (const state of ['pending', 'needs_information']) test(`re-review after documents changed completes (${state})`, async ({page}) => {
  await page.addInitScript(initializeFinancingFixture, fixture({role:'sales', handed:false, caseOverrides:{review_state:state, reviewed_content_revision:null, missing_items:[SYSTEM, 'Customer to resend latest payslip']}}));
  await page.route('**/financing-data.js*', route => route.fulfill({contentType:'text/javascript', body: financingDataMock()}));
  await page.goto(`/financing-case.html?source=intake&id=${ids.source}`);
  await expect(page.getByRole('heading', {name: 'Synthetic test applicant', exact: true})).toBeVisible();
  const review = page.locator('form[data-action="review"]');
  await expect(review.locator('[name="missing"]')).toHaveValue('Customer to resend latest payslip');
  await expect(review).toContainText('rechecked automatically');
  await review.locator('[name="missing"]').fill('');
  await review.locator('[name="note"]').fill('Synthetic re-check after new upload.');
  await review.locator('[name="details"]').check();
  await review.locator('[name="documents"]').check();
  await review.getByRole('button', {name: 'Save completeness review'}).click();
  await expect(page.locator('form[data-action="handoff"]')).toBeVisible();
  const call = (await page.evaluate(() => window.__financeFixture.calls.filter(c => c.method === 'review')))[0];
  expect(call.args[1].missing_items).toEqual([]);
});

// "Items to follow up" lists only what is really missing now; a change notice
// alone becomes one line asking for a new review (no stale "source changed" item).
test('documents complete after customer update: no "source changed" follow-up item', async ({page}) => {
  await page.addInitScript(initializeFinancingFixture, fixture({role:'sales', handed:false, requiredMissing:[], caseOverrides:{review_state:'pending', reviewed_content_revision:null, missing_items:[SYSTEM]}}));
  await page.route('**/financing-data.js*', route => route.fulfill({contentType:'text/javascript', body: financingDataMock()}));
  await page.goto(`/financing-case.html?source=intake&id=${ids.source}`);
  await expect(page.getByRole('heading', {name: 'Synthetic test applicant', exact: true})).toBeVisible();
  await expect(page.getByRole('heading', {name: 'Items to follow up.'})).toHaveCount(0);
  await expect(page.locator('main')).not.toContainText(SYSTEM);
  await expect(page.locator('main')).toContainText('nothing is missing now');
});
test('customer update with documents still missing lists the real missing documents', async ({page}) => {
  await page.addInitScript(initializeFinancingFixture, fixture({role:'sales', handed:false, requiredMissing:['payslip: 3 distinct recent months required', 'Choose a vehicle'], caseOverrides:{review_state:'pending', reviewed_content_revision:null, missing_items:[SYSTEM]}}));
  await page.route('**/financing-data.js*', route => route.fulfill({contentType:'text/javascript', body: financingDataMock()}));
  await page.goto(`/financing-case.html?source=intake&id=${ids.source}`);
  const items = page.locator('section.financeSection', {has: page.getByRole('heading', {name: 'Items to follow up.'})}).locator('li');
  await expect(items).toHaveText(['payslip: 3 distinct recent months required']);
  await expect(page.locator('main')).not.toContainText('nothing is missing now');
});
