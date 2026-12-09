// Geran library page (车卡库). Mocked data module, synthetic gerans only.
import {test as base, expect} from '@playwright/test';
import {readFile} from 'node:fs/promises';

const actual = await readFile(new URL('../geran-data.js', import.meta.url), 'utf8');
const exported = [...actual.matchAll(/export\s+(?:async\s+)?(?:function|const)\s+(\w+)/g)].map(m => m[1]).concat(['db']);
const mock = `
const s = () => window.__geran;
const log = (method, args) => s().calls.push({method, args: JSON.parse(JSON.stringify(args, (k, v) => v instanceof File ? {file: v.name, type: v.type, size: v.size} : v))});
export const db = {auth: {signOut: async () => {}}};
export const who = async () => {if (s().denied) throw Error('The geran library is for Submission Admin, Edda and Benny only.'); return {id: 'u1', role: 'office_admin'};};
export const search = async (...a) => {log('search', a); return structuredClone(s().rows);};
export const get = async id => {log('get', [id]); return structuredClone(s().detail);};
export const status = async () => structuredClone(s().status);
export const approvedTestLoans = async () => structuredClone(s().approved);
export const open = async id => {log('open', [id]); return new Blob(['%PDF-1.4 synthetic'], {type: 'application/pdf'});};
export const verify = async (...a) => {log('verify', a); return {plate: a[1].plate};};
export const reject = async (...a) => {log('reject', a); return {};};
export const upload = async a => {log('upload', [a]); return {plate: a.plate.toUpperCase()};};
export const runWorker = async (...a) => {log('runWorker', a); return {sync: {listed: 120, copied: 3, remaining: 0, skipped: ['photo.webp'], failed: []}, read: {read: 2, unclear: 1, failed: 0, budget_paused: false}};};
export const setCaseVehicle = async () => {throw Error('not used');};
export const ackVehicleNotice = async () => {throw Error('not used');};
export const stockLabel = s => ({in_stock: '在库 In stock', reserved: '已订 Reserved', sold: '已售 (Sold)', not_in_stock: '不在库存 Not in stock'}[s?.status] || '—');
export const geranState = g => !g ? '未附车卡 No geran' : g.verify_state === 'rejected' ? '已退回 Rejected' : g.usable || g.verify_state === 'verified' ? '已核对 Verified' : g.read_state === 'unclear' ? '不清楚，需要清楚版本 Unclear' : '待核对 Needs checking';
export const describe = g => {const d = g?.summary || {}; return [d.brand, d.model, d.variant, d.engine_cc, d.manufacture_year].filter(Boolean).join(' ');};
`;
for (const name of exported) if (!new RegExp('export const ' + name + '\\b').test(mock)) throw Error('geran-data.js export not mocked: ' + name);

const unclear = {id: 'a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1', plate: 'VGN2008', test_loan: false, source: 'drive', state: 'ready', read_state: 'unclear', verify_state: 'unverified', usable: false, drive_deleted: true,
  summary: {brand: 'TOYOTA', model: 'RUSH', variant: 'S', engine_cc: '1.5', manufacture_year: '2021', plate: 'VGN2008'}, stock: {status: 'sold', vehicle_id: 'x'}, issues: ['Unclear copy - request a clear version: Photo blurred'],
  filename: 'VGN2008 TOYOTA RUSH S 1.5 (A) 2021 (MT,E2).pdf', mime_type: 'application/pdf', revision: 3};
const state = {calls: [], denied: false, rows: [unclear], status: {total: 412, attention: 7, pending_read: 2, month_sen: 186, last_sync: {last_complete_at: '2026-12-09T03:17:00Z'}},
  approved: [{geran: {...unclear, plate: 'TSX1234', test_loan: true}, institution: 'Synthetic Bank', offer_amount: 40000, offer_tenure_months: 60, approved_at: '2026-12-01T00:00:00Z', case_vehicle: null}],
  detail: {...unclear, case_count: 2, name_details: {brand: 'TOYOTA', model: 'RUSH', variant: 'S', engine_cc: '1.5', year: '2021'},
    read_details: {plate: {value: 'VGN2008', confidence: 0.5}, model: {value: 'RUSH', confidence: 0.4}}, history: [{event: 'ai_unclear_request_clear_copy', actor: 'System', at: '2026-12-09T03:20:00Z', note: 'Photo blurred'}]}};

const test = base.extend({
  audit: [async ({page, context, baseURL}, use) => {
    const r = {external: [], errors: []};
    page.on('pageerror', e => r.errors.push(e.message));
    await page.route('**/e2-config.js*', route => route.fulfill({contentType: 'text/javascript', body: 'window.E2_CONFIG = Object.freeze({});'}));
    await page.route('**/geran-data.js*', route => route.fulfill({contentType: 'text/javascript', body: mock}));
    await context.route('**/*', async route => {const u = new URL(route.request().url()); if (['http:', 'https:'].includes(u.protocol) && u.origin !== new URL(baseURL).origin) {r.external.push(u.href); await route.abort();} else await route.continue();});
    await use(r);
    expect(r.external).toEqual([]); expect(r.errors).toEqual([]);
    if (!page.isClosed()) await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }, {auto: true}],
});
test.use({timezoneId: 'UTC', serviceWorkers: 'block'});
const install = async (page, overrides = {}) => {
  await page.addInitScript(data => {window.__geran = data;}, {...structuredClone(state), ...overrides});
  await page.goto('/geran-library.html');
};
const calls = (page, m) => page.evaluate(m => window.__geran.calls.filter(c => c.method === m).map(c => c.args), m);

test('library shows status, attention items, stock labels and approved Test loans', async ({page}) => {
  await install(page);
  await expect(page.getByRole('heading', {name: 'Geran library 车卡库'})).toBeVisible();
  await expect(page.locator('.geranStats')).toContainText('412gerans');
  await expect(page.locator('.geranStats')).toContainText('RM1.86');
  const row = page.locator('.geranList li').first();
  await expect(row).toContainText('VGN2008 · TOYOTA RUSH S 1.5 2021');
  await expect(row).toContainText('不清楚，需要清楚版本 Unclear');
  await expect(row).toContainText('已售 (Sold)');
  await expect(row).toContainText('Drive 已删 · kept');
  await expect(page.getByText('Synthetic Bank · LOU RM40,000 · 60 months')).toBeVisible();
  await page.getByRole('button', {name: '立即同步 Sync now'}).click();
  await expect(page.locator('#geranMessage')).toContainText('Drive: 120 files, 3 copied, 1 skipped');
  await expect(page.locator('#geranMessage')).toContainText('AI read: 2 clear, 1 unclear');
  expect(await calls(page, 'runWorker')).toEqual([['sync']]);
});

test('unclear geran needs a checking note before it is verified', async ({page}) => {
  await install(page);
  await page.getByRole('button', {name: 'Check / verify'}).click();
  const detail = page.locator('#geranDetail');
  await expect(detail).toContainText('VGN2008 (50%)');
  const form = detail.locator('form[data-action="verify"]');
  await expect(form.locator('[name="note"]')).toHaveAttribute('required', '');
  await form.locator('[name="chassis_no"]').fill('SYNTHETICCHASSIS01');
  await form.getByRole('button', {name: /Verify geran/}).click();
  expect(await calls(page, 'verify')).toHaveLength(0);
  await form.locator('[name="note"]').fill('Checked the clear Drive copy by eye.');
  await form.getByRole('button', {name: /Verify geran/}).click();
  await expect(page.locator('#geranMessage')).toContainText('VGN2008 verified');
  const [[g, details, testLoan, note]] = await calls(page, 'verify');
  expect([g.id, details.plate, details.model, details.manufacture_year, details.chassis_no, testLoan, note]).toEqual([unclear.id, 'VGN2008', 'RUSH', '2021', 'SYNTHETICCHASSIS01', false, 'Checked the clear Drive copy by eye.']);
  await page.getByRole('button', {name: 'Open'}).first().click();
  await expect(page.locator('#geranPreview')).toBeVisible();
});

test('upload a Test loan geran that is not in Drive', async ({page}) => {
  await install(page, {rows: []});
  const form = page.locator('form[data-action="upload"]');
  await form.locator('[name="plate"]').fill('tsx1234');
  await form.locator('[name="brand"]').fill('HONDA');
  await form.locator('[name="model"]').fill('CITY');
  await form.locator('[name="year"]').fill('2020');
  await form.locator('[name="test_loan"]').check();
  await form.locator('[name="file"]').setInputFiles({name: 'TSX1234.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 synthetic')});
  await form.getByRole('button', {name: 'Upload geran'}).click();
  await expect(page.locator('#geranMessage')).toContainText('TSX1234 uploaded');
  const [[sent]] = await calls(page, 'upload');
  expect(sent).toEqual({plate: 'tsx1234', file: {file: 'TSX1234.pdf', type: 'application/pdf', size: 18}, testLoan: true, details: {brand: 'HONDA', model: 'CITY', year: '2020'}});
});

test('Salesman and other staff are refused', async ({page}) => {
  await install(page, {denied: true});
  await expect(page.locator('#geranMain')).toContainText('The geran library is for Submission Admin, Edda and Benny only.');
  expect(await calls(page, 'search')).toHaveLength(0);
});
