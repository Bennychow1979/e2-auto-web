// Read-only overview. Existing database RLS is authoritative for every row.
export const PAGE_SIZE=20;
const CASE_FIELDS='id,case_name,intake_id,loan_id,salesperson,coordinator,office_admin,handed_at,review_state,updated_at';
export function createOverviewApi(db){
 const checked=r=>{if(r.error)throw r.error;return r.data};
 return {
  auth:db.auth,
  async who(){
   const user=checked(await db.auth.getUser())?.user;
   if(!user)throw Error('Sign in with your staff account.');
   const member=checked(await db.from('staff_memberships').select('role,active').eq('user_id',user.id).single());
   if(!member?.active||!['super_admin','admin','office_admin','sales'].includes(member.role))throw Error('Active staff access required.');
   return {...user,role:member.role,is_dispatcher:checked(await db.rpc('e2_finance_is_dispatcher'))};
  },
  async list({filter='all',progress='all',search='',page=0}={}){
   if(!['all','unassigned','assigned'].includes(filter)||!['all','draft','ready','submitted','under_review','needs_information','approved','rejected','withdrawn'].includes(progress)||!Number.isSafeInteger(page)||page<0)throw Error('Invalid case filter.');
   // Explicit FK avoids the separate customer-selected-offer relationship.
   // Inner embedding filters parent cases before counting and pagination.
   const fields=CASE_FIELDS+(progress==='all'?'':',matching_applications:finance_applications!finance_applications_case_id_fkey!inner(id)');
   let query=db.from('finance_cases').select(fields,{count:'exact'}).not('handed_at','is',null);
   if(progress!=='all')query=query.eq('matching_applications.status',progress);
   if(filter==='unassigned')query=query.is('office_admin',null);
   if(filter==='assigned')query=query.not('office_admin','is',null);
   const term=String(search).trim().slice(0,100);
   if(term)query=query.ilike('case_name','%'+term.replace(/[\\%_]/g,'\\$&')+'%');
   const result=await query.order('handed_at',{ascending:false}).order('id').range(page*PAGE_SIZE,(page+1)*PAGE_SIZE-1);
   const cases=(checked(result)||[]).map(({matching_applications,...item})=>item);
   if(!cases.length)return {cases,applications:[],profiles:[],count:result.count,partial:false};
   const ids=cases.map(c=>c.id),people=[...new Set(cases.flatMap(c=>[c.salesperson,c.coordinator,c.office_admin]).filter(Boolean))];
   const [apps,profiles]=await Promise.all([
    db.from('finance_applications').select('id,case_id,institution_name,status,missing_documents,updated_at',{count:'exact'}).in('case_id',ids).order('updated_at',{ascending:false}).order('id').limit(1000),
    people.length?db.from('staff_profiles').select('user_id,display_name').in('user_id',people):Promise.resolve({data:[]})
   ]);
   const applications=checked(apps)||[];
   return {cases,applications,profiles:checked(profiles)||[],count:result.count,partial:apps.count==null||apps.count>applications.length};
  },
  async signOut(){checked(await db.auth.signOut({scope:'local'}))}
 };
}
