// Read-only overview. Existing database RLS is authoritative for every row.
export const PAGE_SIZE=20;
const CASE_FIELDS='id,case_name,intake_id,loan_id,salesperson,coordinator,office_admin,handed_at,review_state,missing_items,updated_at';
const TASKS=['all','unassigned','new','supplement','needs_information','awaiting_lender','today','overdue'];
export function createOverviewApi(db){
 const checked=r=>{if(r.error)throw r.error;return r.data};
 // Reuse the same parent-case predicates for queue totals and paginated rows.
 const caseQuery=({task='all',filter='all',progress='all',search=''}={},head=false)=>{
  if(!TASKS.includes(task)||!['all','unassigned','assigned'].includes(filter)||!['all','draft','ready','submitted','under_review','needs_information','approved','rejected','withdrawn'].includes(progress))throw Error('Invalid case filter.');
  const taskBank=['needs_information','awaiting_lender','today','overdue'].includes(task);
  const fields=(head?'id':CASE_FIELDS)+(progress==='all'?'':',matching_applications:finance_applications!finance_applications_case_id_fkey!inner(id)')+(taskBank?',task_applications:finance_applications!finance_applications_case_id_fkey()':'')+(task==='new'?',new_applications:finance_applications!finance_applications_case_id_fkey()':'');
  let query=db.from('finance_cases').select(fields,head?{count:'exact',head:true}:{count:'exact'}).not('handed_at','is',null);
  if(progress!=='all')query=query.eq('matching_applications.status',progress);
  if(task==='unassigned')query=query.is('office_admin',null);
  // New for the Admin: assigned, no bank application started yet.
  if(task==='new')query=query.not('office_admin','is',null).is('new_applications',null);
  // Salesman asked the Office to reopen the case for more documents.
  if(task==='supplement')query=query.not('supplement_requested_at','is',null);
  // Left embedding plus OR retains Salesman-only missing cases with no bank rows.
  if(task==='needs_information')query=query.eq('task_applications.status','needs_information').or('review_state.eq.needs_information,task_applications.not.is.null');
  if(task==='awaiting_lender')query=query.in('task_applications.status',['submitted','under_review']).not('task_applications','is',null);
  if(['today','overdue'].includes(task))query=query.eq('task_applications.e2_finance_followup_state',task).not('task_applications','is',null);
  if(filter==='unassigned')query=query.is('office_admin',null);
  if(filter==='assigned')query=query.not('office_admin','is',null);
  const term=String(search).trim().slice(0,100);
  if(term)query=query.ilike('case_name','%'+term.replace(/[\\%_]/g,'\\$&')+'%');
  return query;
 };
 return {
  auth:db.auth,
  async who(){
   const user=checked(await db.auth.getUser())?.user;
   if(!user)throw Error('Sign in with your staff account.');
   const member=checked(await db.from('staff_memberships').select('role,active').eq('user_id',user.id).single());
   if(!member?.active||!['super_admin','admin','office_admin','sales'].includes(member.role))throw Error('Active staff access required.');
   return {...user,role:member.role,is_dispatcher:checked(await db.rpc('e2_finance_is_dispatcher'))};
  },
  async totals(){
   return Object.fromEntries(await Promise.all(TASKS.map(async task=>{
    const result=await caseQuery({task},true);checked(result);
    if(!Number.isSafeInteger(result.count)||result.count<0)throw Error('Could not count current cases.');
    return [task,result.count];
   })));
  },
  async list({task='all',filter='all',progress='all',search='',page=0}={}){
   if(!Number.isSafeInteger(page)||page<0)throw Error('Invalid case filter.');
   const query=caseQuery({task,filter,progress,search});
   if(['today','overdue'].includes(task))query.order('e2_finance_followup_next',{ascending:true,nullsFirst:false});
   const result=await query.order('handed_at',{ascending:false}).order('id').range(page*PAGE_SIZE,(page+1)*PAGE_SIZE-1);
   const cases=(checked(result)||[]).map(({matching_applications,task_applications,new_applications,...item})=>item);
   if(!cases.length)return {cases,applications:[],profiles:[],count:result.count,partial:false};
   const ids=cases.map(c=>c.id),people=[...new Set(cases.flatMap(c=>[c.salesperson,c.coordinator,c.office_admin]).filter(Boolean))];
   const [apps,profiles]=await Promise.all([
    db.from('finance_applications').select('id,case_id,institution_name,status,missing_documents,updated_at,next_followup_on,followup_note,followup_state:e2_finance_followup_state',{count:'exact'}).in('case_id',ids).order('updated_at',{ascending:false}).order('id').limit(1000),
    people.length?db.from('staff_profiles').select('user_id,display_name').in('user_id',people):Promise.resolve({data:[]})
   ]);
   const applications=checked(apps)||[];
   return {cases,applications,profiles:checked(profiles)||[],count:result.count,partial:apps.count==null||apps.count>applications.length};
  },
  async signOut(){checked(await db.auth.signOut({scope:'local'}))}
 };
}
