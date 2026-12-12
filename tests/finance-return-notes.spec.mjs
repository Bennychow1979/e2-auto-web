// Applicant without a driving licence on the financing case page. Synthetic data, mocked data module.
import {test as base, expect} from '@playwright/test';
import {financingDataMock, ids, initializeFinancingFixture, fixture} from './fixtures/financing-fixtures.mjs';
const test = base.extend({
  audit: [async ({page, context, baseURL}, use) => {
    const external = [], errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/e2-config.js*', route => route.fulfill({contentType: 'text/javascript', body: 'window.E2_CONFIG = Object.freeze({financingCases:true});'}));
    await context.route('**/*', async route => {const u = new URL(route.request().url()); if (['http:', 'https:'].includes(u.protocol) && u.origin !== new URL(baseURL).origin) {external.push(u.href); await route.abort('blockedbyclient');} else await route.continue();});
    await use();
    expect(external).toEqual([]); expect(errors).toEqual([]);
    if (!page.isClosed()) await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }, {auto: true}],
});
test.use({timezoneId: 'UTC', serviceWorkers: 'block'});
async function install(page, options) {
  await page.addInitScript(initializeFinancingFixture, fixture(options));
  await page.route('**/financing-data.js*', route => route.fulfill({contentType: 'text/javascript', body: financingDataMock()}));
  await page.goto(`/financing-case.html?source=intake&id=${ids.source}`);
  await expect(page.getByRole('heading', {name: 'Synthetic test applicant', exact: true})).toBeVisible();
}
const calls = (page, m) => page.evaluate(m => window.__financeFixture.calls.filter(c => c.method === m).map(c => c.args), m);

test('Submission Admin returns a handed-over case to the Salesman with items to add', async ({page}) => {
  await install(page, {role: 'office_admin'});
  const form = page.locator('form[data-action="return-to-sales"]');
  await form.locator('[name="items"]').fill('Guarantor IC front and back\nLatest guarantor payslip');
  await form.locator('[name="return_note"]').fill('Bank asked for a guarantor');
  await form.getByRole('button', {name: 'Return to Salesman'}).click();
  await expect(page.locator('main')).toContainText('Returned to the Salesman');
  const [[, items, note]] = await calls(page, 'returnToSales');
  expect([items, note]).toEqual([['Guarantor IC front and back', 'Latest guarantor payslip'], 'Bank asked for a guarantor']);
  await expect(page.locator('#caseNotes')).toContainText('Guarantor IC front and back');
});

test('Salesman adds a note for the office; cannot return the case', async ({page}) => {
  await install(page, {role: 'sales'});
  await expect(page.locator('form[data-action="return-to-sales"]')).toHaveCount(0);
  const form = page.locator('form[data-action="case-note"]');
  await form.locator('[name="case_note"]').fill('Guarantor: father, retired, pension RM3,000');
  await form.getByRole('button', {name: 'Add note'}).click();
  await expect(page.locator('#caseNotes')).toContainText('Guarantor: father, retired, pension RM3,000');
  expect(await calls(page, 'addCaseNote')).toHaveLength(1);
});

test('"COMPLETE" written as a missing item is refused with a clear message', async ({page}) => {
  await install(page, {role: 'sales', handed: false, assigned: false});
  const form = page.locator('form[data-action="review"]');
  await form.locator('[name="missing"]').fill('COMPLETE');
  await form.locator('[name="note"]').fill('COMPLETE');
  await form.locator('[name="details"]').check();
  await form.locator('[name="documents"]').check();
  await form.getByRole('button', {name: 'Save completeness review'}).click();
  await expect(page.locator('#financeError')).toContainText('is not a missing item');
  expect(await calls(page, 'review')).toHaveLength(0);
});
