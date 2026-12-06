// Pure local renderer. No network, credential lookup, installation or activation.
import fs from 'node:fs';import path from 'node:path';import{fileURLToPath}from'node:url';import{createHash}from'node:crypto';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const proposal='supabase/proposals/cleanup-platform-auth/';
// Legacy identity source is read-only here; render its project reference explicitly.
const oldRef='ewtcepvcnmiyzzunaaxv';
const projectRefPlaceholder='__E2_CLEANUP_PROJECT_REF__',publishableKeyPlaceholder='__E2_CLEANUP_PUBLISHABLE_KEY__';
export function buildCleanupRelease(config){
 if(!config||Object.keys(config).sort().join()!=='operatorId,projectRef,publishableKey')throw Error('Explicit nonsecret binding required');
 const{projectRef,publishableKey,operatorId}=config;
 if(!/^[a-z0-9]{20}$/.test(projectRef)||!/^sb_publishable_[A-Za-z0-9_-]{16,100}$/.test(publishableKey)||!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(operatorId))throw Error('Invalid binding; never pass server keys');
 const read=name=>fs.readFileSync(path.join(root,name),'utf8');
 const render=s=>{const rendered=s.replaceAll(oldRef,projectRef).replaceAll(projectRefPlaceholder,projectRef).replaceAll(publishableKeyPlaceholder,publishableKey)
  .replace("u.email='e2-fixture-owner@example.test'","u.id='"+operatorId+"'::uuid")
  .replace("owner?.email!=='e2-fixture-owner@example.test'","owner?.id!=='"+operatorId+"'");
  if(rendered.includes('__E2_CLEANUP_'))throw Error('Unresolved cleanup template binding');
  return rendered;};
 const files={};
 files['sql/00-preflight.sql']=`do $guard$
 begin
  if exists(select 1 from pg_namespace where nspname='e2_cleanup_identity') then raise exception 'Existing identity installation: reviewed upgrade required';end if;
  if not exists(select 1 from public.assisted_cleanup_config where singleton and not enabled and endpoint is null) then raise exception 'Cleanup must be disabled before installation';end if;
  if exists(select 1 from cron.job where jobname in ('e2-test-cleanup-bounded','e2-test-auth-probe-bounded') or command ~ '(e2_dispatch_assisted_cleanup|e2_cleanup_identity)') then raise exception 'Existing cleanup job requires reconciliation';end if;
 end
 $guard$;
`;

 for(const[out,src]of [
  ['sql/10-identity.sql','identity/state.sql'],['sql/20-operation-lease.sql','identity/lease.sql'],
  ['sql/30-explicit-scope.sql','scheduler/cleanup-scope.sql'],['sql/40-auth-transport.sql','scheduler/probe.sql'],
  ['sql/50-cleanup-scheduler.sql','scheduler/cleanup.sql']
 ])files[out]=render(read(proposal+src));
 files['sql/60-runtime-binding.sql']=`begin;
-- Empty scope + disabled controls are preserved. No schedule or service user.
create table e2_cleanup_identity.release_binding(
 singleton boolean primary key default true check(singleton),
 project_ref text not null check(project_ref ~ '^[a-z0-9]{20}$')
);
insert into e2_cleanup_identity.release_binding(project_ref) values('${projectRef}');
alter table e2_cleanup_identity.release_binding enable row level security;
revoke all on e2_cleanup_identity.release_binding from public,anon,authenticated,service_role,supabase_auth_admin;
create function public.e2_cleanup_context() returns jsonb language sql stable security definer set search_path='' as $body$
 select public.e2_test_cleanup_context()||jsonb_build_object('project_ref',b.project_ref,'role','e2_cleanup_worker_test') from e2_cleanup_identity.release_binding b where singleton
$body$;
create function public.e2_cleanup_allowed(target uuid) returns boolean language sql stable security definer set search_path='' as $body$
 select public.e2_test_cleanup_allowed(target)
$body$;
revoke all on function public.e2_cleanup_context(),public.e2_cleanup_allowed(uuid) from public,anon,authenticated;
grant execute on function public.e2_cleanup_context(),public.e2_cleanup_allowed(uuid) to service_role;
-- Explicitly retire capability-only transport; never queue credentials in pg_net.
create or replace function public.e2_dispatch_assisted_cleanup() returns uuid language plpgsql security definer set search_path='' as $body$
begin raise exception 'Legacy dispatcher disabled; platform-authenticated scheduler required'; end
$body$;
revoke all on function public.e2_dispatch_assisted_cleanup() from public,anon,authenticated,service_role;
commit;
`;
 files['sql/70-recurring-controller.sql']=read(proposal+'scheduler/recurring.sql');
 for(const name of ['index.ts','runtime.mjs','platform-auth.mjs','handler.mjs'])files['functions/e2-assisted-intake-cleanup/'+name]=read('supabase/functions/e2-assisted-intake-cleanup/'+name);
 for(const name of ['core.mjs','index.ts'])files['functions/e2-cleanup-credentials/'+name]=render(read(proposal+'identity/'+name));
 files['functions/e2-cleanup-identity-test/index.ts']=render(read(proposal+'identity/probe.ts'));
 files['functions/e2-cleanup-identity-test/core.mjs']=files['functions/e2-cleanup-credentials/core.mjs'];
 files['config.toml']='[functions.e2-assisted-intake-cleanup]\nverify_jwt = true\n[functions.e2-cleanup-credentials]\nverify_jwt = true\n[functions.e2-cleanup-identity-test]\nverify_jwt = true\n';
 files['binding.example.env']='E2_CLEANUP_ENABLED=false\nE2_CLEANUP_PROJECT_REF='+projectRef+'\n';
 const manifest={version:1,projectRef,operatorId,defaultEnabled:false,recurringController:{defaultEnabled:false,minIntervalSeconds:3600,maxAuthorizationDays:31,scopeEnrollment:'explicit-only',onFailure:'latch-off; operator reconciliation'},scope:'explicit allowlist plus original source/retention guards',gatewayJWT:true,
  prerequisites:['Candidate base migrations including 202612040003_assisted_draft_cleanup.sql','Supported Vault/Auth and existing business tables','Available http and pg_cron extensions; no pg_net transport','Fresh e2_cleanup_identity schema only; existing installations need reviewed upgrade, not replay'],
  exclusions:['No credentials or server keys','No Auth user creation or hook activation','No cron.schedule or automatic re-arming','No allowlist seed or ordinary/AIRA deletion','No inventory/import jobs','No customer data or documents'],
  files:Object.entries(files).map(([name,content])=>({name,sha256:createHash('sha256').update(content).digest('hex')}))};
 return{files,manifest};
}
