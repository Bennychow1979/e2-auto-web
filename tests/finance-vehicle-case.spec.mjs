// Vehicle for bank submission on the financing case page, and the
// "Items to follow up" display. Synthetic data, mocked data module, no backend.
import {test as base, expect} from '@playwright/test';
import {financingDataMock, ids, initializeFinancingFixture, fixture, application} from './fixtures/financing-fixtures.mjs';

const test = base.extend({
  audit: [async ({page, context, baseURL}, use) => {
    const result = {externalRequests: [], pageErrors: []};
    page.on('pageerror', error => result.pageErrors.push(error.message));
    await page.route('**/e2-config.js*', route => route.fulfill({contentType:'text/javascript',body:'window.E2_CONFIG = Object.freeze({financingCases:true});'}));
    await context.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (['http:', 'https:'].includes(url.protocol) && url.origin !== new URL(baseURL).origin) {result.externalRequests.push(url.href); await route.abort('blockedbyclient');}
      else await route.continue();
    });
    await use(result);
    expect(result.externalRequests).toEqual([]);
    expect(result.pageErrors).toEqual([]);
    if (!page.isClosed()) await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }, {auto: true}],
});
test.use({timezoneId: 'UTC', serviceWorkers: 'block'});


const car = (id, plate, status, label = 'SYNTHETIC SEDAN 1.5 2020') => ({vehicle_id: id, plate, label, status, published: true});
const sold = car('f3f3f3f3-f3f3-4f3f-8f3f-f3f3f3f3f3f3', 'VGN-2008', 'sold');
const reserved = car('f4f4f4f4-f4f4-4f4f-8f4f-f4f4f4f4f4f4', 'ABC-1234', 'reserved');
const empty = {decided: false, stock: null, outside: null, outside_plate: null, plate: null, price: null, confirmed_with: null, note: '', version: 0, notice_pending: false, source: null, unmatched: false, can_edit: true};
const vehicleForm = page => page.locator('form[data-action="case-vehicle"]');
const calls = (page, method) => page.evaluate(method => window.__financeFixture.calls.filter(c => c.method === method).map(c => c.args), method);
async function install(page, options) {
  await page.addInitScript(initializeFinancingFixture, fixture(options));
  await page.route('**/financing-data.js*', route => route.fulfill({contentType: 'text/javascript', body: financingDataMock()}));
  await page.goto(`/financing-case.html?source=intake&id=${ids.source}`);
  await expect(page.getByRole('heading', {name: 'Synthetic test applicant', exact: true})).toBeVisible();
}

test('Submission Admin picks a sold stock car and records who confirmed it', async ({page}) => {
  await install(page, {role: 'office_admin', caseVehicle: empty, stock: [sold, reserved]});
  const section = page.locator('#caseVehicle');
  await expect(section).toContainText('Vehicle not decided / 未定车');
  await expect(section).toContainText('2. RC GERAN COPY');
  const form = vehicleForm(page);
  await expect(form.locator('[data-outside]')).toBeHidden();
  await form.locator('[name="q"]').fill('VGN');
  await form.getByRole('button', {name: 'Search stock'}).click();
  await expect(form.locator('[name="vehicle"]')).toContainText('VGN-2008 · SYNTHETIC SEDAN 1.5 2020 · 已售 (Sold)');
  await expect(form.locator('[name="vehicle"]')).toContainText('ABC-1234 · SYNTHETIC SEDAN 1.5 2020 · 已订 Reserved');
  await form.locator('[name="vehicle"]').selectOption(sold.vehicle_id);
  await form.locator('[name="price"]').fill('52000');
  await form.locator('[name="confirmed_with"][value="salesman"]').check();
  await form.getByRole('button', {name: 'Save vehicle'}).click();
  await expect(section).toContainText('VGN-2008 · SYNTHETIC SEDAN 1.5 2020 · 已售 (Sold) · RM52,000 · Confirmed with Salesman');
  const [[, saved]] = await calls(page, 'setCaseVehicle');
  expect(saved).toEqual({stock: sold.vehicle_id, outside: null, outside_plate: null, price: 52000, confirmed_with: 'salesman', note: ''});
});

test('Car not in stock (test loan) and prepared applications go back to review', async ({page}) => {
  await install(page, {role: 'office_admin', caseVehicle: empty, applications: [application('portal', 'ready')]});
  const form = vehicleForm(page);
  await form.locator('[name="vehicle"]').selectOption('outside');
  await expect(form.locator('[data-outside]')).toBeVisible();
  await form.locator('[name="confirmed_with"][value="edda"]').check();
  await form.getByRole('button', {name: 'Save vehicle'}).click();
  await expect(page.locator('#financeError')).toContainText('model and year');
  expect(await calls(page, 'setCaseVehicle')).toHaveLength(0);
  await form.locator('[name="outside"]').fill('Honda City 1.5 V 2020');
  await form.locator('[name="outside_plate"]').fill('TSX1234');
  await form.getByRole('button', {name: 'Save vehicle'}).click();
  await expect(page.locator('#caseVehicle')).toContainText('不在库存 Not in stock · HONDA CITY 1.5 V 2020 · TSX1234');
  expect(await page.evaluate(() => window.__financeFixture.applications[0].status)).toBe('draft');
});

test('Salesman-chosen car is preselected and a different car shows "not matched"', async ({page}) => {
  await install(page, {role: 'office_admin', caseVehicle: {...empty, source: reserved}});
  await expect(vehicleForm(page).locator('[name="vehicle"]')).toHaveValue(reserved.vehicle_id);
  await expect(vehicleForm(page).locator('[name="vehicle"] option:checked')).toContainText('Salesman: ABC-1234');
});

test('Vehicle changed after submission must be reported to the bank', async ({page}) => {
  await install(page, {role: 'office_admin', applications: [application('portal', 'submitted')],
    caseVehicle: {...empty, decided: true, stock: sold, plate: 'VGN2008', confirmed_with: 'edda', version: 2, notice_pending: true, source: reserved, unmatched: true}});
  await expect(page.locator('#caseVehicle')).toContainText('车辆已更换，需通知银行');
  await expect(page.locator('#caseVehicle')).toContainText('未配对 Not matched: the Salesman’s car ABC-1234 differs from VGN2008');
  const notice = page.locator('form[data-action="vehicle-notice"]');
  await notice.locator('[name="note"]').fill('Synthetic: phoned the bank officer and emailed the new car details.');
  await notice.getByRole('button', {name: 'Bank has been told'}).click();
  await expect(page.locator('#caseVehicle')).not.toContainText('车辆已更换，需通知银行');
  expect(await calls(page, 'ackVehicleNotice')).toHaveLength(1);
});

test('Salesman sees the decided car but cannot change it', async ({page}) => {
  await install(page, {role: 'sales', caseVehicle: {...empty, decided: true, stock: sold, confirmed_with: 'edda', can_edit: false}});
  await expect(page.locator('#caseVehicle')).toContainText('VGN-2008');
  await expect(page.locator('#caseVehicle')).toContainText('The Submission Admin has decided the car for bank submission.');
  await expect(vehicleForm(page)).toHaveCount(0);
});
