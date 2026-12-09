// Geran (车卡) library data access. Files are opened only through the
// authenticated download broker (no Storage URL, no signed URL).
import {downloadDocument} from './document-download.mjs?v=geran-1';
import {db, check} from './e2-data.js?v=assisted-20261206-1';
export {db};
const rpc = (name, args) => db.rpc(name, args).then(check);
const types = new Set(['application/pdf','image/jpeg','image/png']);
export async function who() {
  const user = check(await db.auth.getUser()).user;
  if (!user) throw Error('Sign in with your staff account.');
  const member = check(await db.from('staff_memberships').select('role,active').eq('user_id', user.id).single());
  if (!member.active || !['super_admin','office_admin'].includes(member.role)) throw Error('The geran library is for Submission Admin, Edda and Benny only.');
  return {...user, role: member.role};
}
export const search = (query, filter = 'all') => rpc('e2_geran_search', {query, filter});
export const get = id => rpc('e2_geran_get', {target: id});
export const status = () => rpc('e2_geran_status', {});
export const approvedTestLoans = () => rpc('e2_geran_test_loan_approved', {});
export async function open(id) {
  const file = await rpc('e2_geran_open', {target: id});
  return downloadDocument(db, 'geran', file.path);
}
export const verify = (g, details, test_loan, note) => rpc('e2_geran_verify', {target: g.id, expected_revision: g.revision, details, test_loan, note});
export const reject = (g, reason) => rpc('e2_geran_reject', {target: g.id, expected_revision: g.revision, reason});
export async function upload({plate, file, testLoan, details, replaces = null}) {
  if (!(file instanceof File) || !types.has(file.type)) throw Error('Choose a PDF, JPEG or PNG geran.');
  if (!file.size || file.size > 10485760) throw Error('Geran file must be 10 MB or smaller.');
  const slot = await rpc('e2_geran_reserve_upload', {plate, file_name: file.name.slice(0, 160), file_mime: file.type, file_bytes: file.size,
    test_loan: !!testLoan, details, replaces: replaces?.id || null, expected_revision: replaces?.revision || null});
  check(await db.storage.from('vehicle-gerans').upload(slot.path, file, {contentType: file.type, upsert: false}));
  const row = await rpc('e2_geran_finish_upload', {target: slot.id});
  runWorker('read').catch(() => {});
  return row;
}
// "Sync now" / read new uploads. The worker re-checks staff access itself.
export async function runWorker(action = 'sync') {
  const result = await db.functions.invoke('e2-geran-library', {body: {action}});
  if (result.error) {
    let message = 'Geran sync could not finish. Try again later.';
    try {message = (await result.error.context?.json())?.error || message;} catch {}
    throw Error(message);
  }
  return result.data;
}
export {stockLabel, geranState, describeGeran as describe} from './financing-data.js?v=geran-1';
