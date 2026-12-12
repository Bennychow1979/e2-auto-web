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
const calls = page => page.evaluate(() => window.__financeFixture.calls.filter(c => c.method === 'setNoLicence').map(c => c.args));

test('Salesman records that the applicant has no driving licence', async ({page}) => {
  await install(page, {role: 'sales', handed: false, assigned: false});
  const form = page.locator('form[data-action="no-licence"]');
  await form.locator('[name="no_licence"]').check();
  await form.getByRole('button', {name: 'Save licence status'}).click();
  await expect(page.locator('#financeError')).toContainText('Give the reason');
  expect(await calls(page)).toHaveLength(0);
  await form.locator('[name="no_licence_note"]').fill('Wife will drive the car');
  await form.getByRole('button', {name: 'Save licence status'}).click();
  await expect(page.locator('main')).toContainText('客户没有驾照 Applicant has no driving licence: Wife will drive the car');
  const [[, flag, note]] = await calls(page);
  expect([flag, note]).toEqual([true, 'Wife will drive the car']);
});

test('Submission Admin sees the reason and the licence is marked not needed', async ({page}) => {
  await install(page, {role: 'office_admin', caseOverrides: {no_driving_licence: true, no_licence_note: 'Husband drives the car'}});
  await expect(page.locator('main')).toContainText('Tell the bank when submitting');
  await expect(page.locator('main')).toContainText('Not needed — applicant has no driving licence / 客户没有驾照');
});

test('Salesman cannot change it after handover', async ({page}) => {
  await install(page, {role: 'sales', caseOverrides: {no_driving_licence: true, no_licence_note: 'Husband drives the car'}});
  await expect(page.locator('form[data-action="no-licence"]')).toHaveCount(0);
  await expect(page.locator('main')).toContainText('Husband drives the car');
});
