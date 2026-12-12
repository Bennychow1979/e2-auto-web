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
const calls = page => page.evaluate(() => window.__financeFixture.calls.filter(c => c.method === 'setDocExceptions').map(c => c.args));

test('Salesman records no driving licence (guarantor) and EPF to follow, no note needed', async ({page}) => {
  await install(page, {role: 'sales', handed: false, assigned: false});
  const form = page.locator('form[data-action="doc-exceptions"]');
  await form.locator('[name="licence"][value="guarantor"]').check();
  await form.locator('[name="epf"][value="later"]').check();
  await form.getByRole('button', {name: 'Save document status'}).click();
  await expect(page.locator('main')).toContainText('没有驾照 No driving licence — licensed guarantor supports / 有驾照担保人支持 · EPF: to follow / 稍后补');
  await expect(page.locator('main')).toContainText('EPF statement — to follow / 稍后补');
  await expect(page.locator('main')).toContainText('Not needed — no driving licence / 没有驾照 (licensed guarantor supports / 有驾照担保人支持)');
  const [[, saved]] = await calls(page);
  expect(saved).toEqual({no_licence: true, basis: 'guarantor', epf: 'later', note: ''});
});

test('Applicant who has a licence keeps it required', async ({page}) => {
  await install(page, {role: 'sales', handed: false, assigned: false, caseOverrides: {no_driving_licence: true, licence_basis: 'standalone'}});
  const form = page.locator('form[data-action="doc-exceptions"]');
  await form.locator('[name="licence"][value=""]').check();
  await form.locator('[name="epf"][value="none"]').check();
  await form.getByRole('button', {name: 'Save document status'}).click();
  await expect(page.locator('main')).toContainText('EPF: no EPF contribution / 没有扣 EPF');
  await expect(page.locator('main')).not.toContainText('没有驾照 No driving licence');
  const [[, saved]] = await calls(page);
  expect(saved).toEqual({no_licence: false, basis: null, epf: 'none', note: ''});
});

test('Submission Admin sees the exceptions and the optional utility bill', async ({page}) => {
  await install(page, {role: 'office_admin', caseOverrides: {no_driving_licence: true, licence_basis: 'standalone', epf_status: 'none', doc_exception_note: 'Synthetic note'}});
  await expect(page.locator('main')).toContainText('Choose a lender that accepts this and tell the bank when submitting');
  await expect(page.locator('main')).toContainText('Synthetic note');
  await expect(page.locator('main')).toContainText('Utility bill (electricity / water) · Optional · not uploaded');
});

test('Salesman cannot change it after handover', async ({page}) => {
  await install(page, {role: 'sales', caseOverrides: {no_driving_licence: true, licence_basis: null}});
  await expect(page.locator('form[data-action="doc-exceptions"]')).toHaveCount(0);
  await expect(page.locator('main')).toContainText('没有驾照 No driving licence');
});
