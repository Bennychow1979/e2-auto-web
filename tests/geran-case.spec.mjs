// Vehicle & geran (车卡) section of the financing case page. Synthetic data,
// mocked data module, no backend or remote request.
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

const geran = (id, plate, extra = {}) => ({id, plate, test_loan: false, source: 'drive', state: 'ready', read_state: 'read', verify_state: 'verified', usable: true, drive_deleted: false,
  summary: {brand: 'SYNTHETIC', model: 'SEDAN', manufacture_year: '2020'}, stock: {status: 'not_in_stock'}, issues: [], revision: 1, filename: plate + ' SYNTHETIC.pdf', mime_type: 'application/pdf', ...extra});
const tsGeran = geran('f1f1f1f1-f1f1-4f1f-8f1f-f1f1f1f1f1f1', 'TSX1234', {test_loan: true});
const soldGeran = geran('f2f2f2f2-f2f2-4f2f-8f2f-f2f2f2f2f2f2', 'VGN2008', {stock: {status: 'sold', vehicle_id: 'f3f3f3f3-f3f3-4f3f-8f3f-f3f3f3f3f3f3', plate: 'VGN-2008'}});
const empty = {geran_attached: false, geran_verified: false, plate: null, test_loan: false, stock: null, case_vehicle_id: null, price: null, confirmed_with: null, notice_pending: false, source_plate: null, unmatched: false, can_edit: true, note: '', geran: null};
const vehicleForm = page => page.locator('form[data-action="case-vehicle"]');
const calls = (page, method) => page.evaluate(method => window.__financeFixture.calls.filter(c => c.method === method).map(c => c.args), method);
async function install(page, options) {
  await page.addInitScript(initializeFinancingFixture, fixture(options));
  await page.route('**/financing-data.js*', route => route.fulfill({contentType: 'text/javascript', body: financingDataMock()}));
  await page.goto(`/financing-case.html?source=intake&id=${ids.source}`);
  await expect(page.getByRole('heading', {name: 'Synthetic test applicant', exact: true})).toBeVisible();
}

test('Submission Admin finds a Test loan geran in the library and records who confirmed it', async ({page}) => {
  await install(page, {role: 'office_admin', caseVehicle: empty, gerans: [tsGeran, soldGeran]});
  const section = page.locator('#caseVehicle');
  await expect(section).toContainText('Vehicle not decided / 未定车');
  await expect(section).toContainText('未附车卡 No geran yet');
  const form = vehicleForm(page);
  await form.locator('[name="q"]').fill('TSX');
  await form.getByRole('button', {name: 'Search library'}).click();
  await expect(form.locator('[name="geran"] option')).toHaveCount(3);
  await expect(form.locator('[name="geran"]')).toContainText('TSX1234 · SYNTHETIC SEDAN 2020 · 不在库存 Not in stock · TS · 已核对 Verified');
  await expect(form.locator('[name="geran"]')).toContainText('VGN2008 · SYNTHETIC SEDAN 2020 · 已售 (Sold)');
  await form.locator('[name="geran"]').selectOption(tsGeran.id);
  await form.locator('[name="stock"]').check();
  await form.locator('[name="confirmed_with"][value="edda"]').check();
  await form.getByRole('button', {name: 'Save vehicle & geran'}).click();
  await expect(page.locator('#financeError')).toContainText('No stock car has this plate');
  expect(await calls(page, 'setCaseVehicle')).toHaveLength(0);
  await form.locator('[name="stock"]').uncheck();
  await form.locator('[name="price"]').fill('52000');
  await form.locator('[name="note"]').fill('Synthetic test loan for customer capacity');
  await form.getByRole('button', {name: 'Save vehicle & geran'}).click();
  await expect(section).toContainText('TSX1234 · 不在库存 Not in stock · Test loan (TS) · 已附车卡 · 已核对 Geran attached · verified');
  await expect(section).toContainText('Confirmed with Edda');
  const [[, saved]] = await calls(page, 'setCaseVehicle');
  expect(saved).toEqual({geran: tsGeran.id, stock: null, price: 52000, confirmed_with: 'edda', note: 'Synthetic test loan for customer capacity'});
});

test('Sold stock car is linked by plate and a prepared application goes back to review', async ({page}) => {
  await install(page, {role: 'office_admin', caseVehicle: empty, gerans: [soldGeran], applications: [application('portal', 'ready')]});
  const form = vehicleForm(page);
  await form.getByRole('button', {name: 'Search library'}).click();
  await form.locator('[name="geran"]').selectOption(soldGeran.id);
  await form.locator('[name="stock"]').check();
  await form.locator('[name="confirmed_with"][value="salesman"]').check();
  await form.getByRole('button', {name: 'Save vehicle & geran'}).click();
  await expect(page.locator('#caseVehicle')).toContainText('VGN2008 · 已售 (Sold)');
  const [[, saved]] = await calls(page, 'setCaseVehicle');
  expect(saved.stock).toBe(soldGeran.stock.vehicle_id);
  expect(await page.evaluate(() => window.__financeFixture.applications[0].status)).toBe('draft');
});

test('Vehicle changed after submission must be reported to the bank', async ({page}) => {
  await install(page, {role: 'office_admin', applications: [application('portal', 'submitted')],
    caseVehicle: {...empty, geran_attached: true, geran_verified: true, plate: 'TSX1234', test_loan: true, stock: {status: 'not_in_stock'}, confirmed_with: 'edda', notice_pending: true, geran: tsGeran}});
  await expect(page.locator('#caseVehicle')).toContainText('车辆已更换，需通知银行');
  const notice = page.locator('form[data-action="vehicle-notice"]');
  await notice.locator('[name="note"]').fill('Synthetic: phoned the bank officer and emailed the new geran.');
  await notice.getByRole('button', {name: 'Bank has been told'}).click();
  await expect(page.locator('#caseVehicle')).not.toContainText('车辆已更换，需通知银行');
  expect(await calls(page, 'ackVehicleNotice')).toHaveLength(1);
});

test('Geran opens in the private preview and the unmatched warning is shown', async ({page}) => {
  await install(page, {role: 'office_admin', gerans: [tsGeran],
    caseVehicle: {...empty, geran_attached: true, geran_verified: true, plate: 'TSX1234', test_loan: true, stock: {status: 'not_in_stock'}, confirmed_with: 'salesman', source_plate: 'ABC-1', unmatched: true, geran: tsGeran}});
  await expect(page.locator('#caseVehicle')).toContainText('未配对 Not matched: the Salesman’s car ABC-1 differs from TSX1234');
  await page.getByRole('button', {name: 'Open geran'}).click();
  await expect(page.locator('#financeFilePreview')).toBeVisible();
  expect(await calls(page, 'openGeran')).toEqual([[tsGeran.id]]);
  expect(await calls(page, 'download')).toHaveLength(0);
});

test('Salesman only sees that the geran is attached', async ({page}) => {
  await install(page, {role: 'sales', caseVehicle: {geran_attached: true, geran_verified: true, plate: 'TSX1234', test_loan: true, stock: {status: 'not_in_stock'}, confirmed_with: 'edda', notice_pending: false, can_edit: false, unmatched: false}});
  const section = page.locator('#caseVehicle');
  await expect(section).toContainText('已附车卡 · 已核对');
  await expect(section).toContainText('The Submission Admin has attached the geran.');
  await expect(vehicleForm(page)).toHaveCount(0);
  await expect(section.getByRole('button', {name: 'Open geran'})).toHaveCount(0);
});
