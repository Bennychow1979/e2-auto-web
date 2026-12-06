-- LOCAL REVIEW PROPOSAL ONLY: deliberately outside automatic migration replay.
-- Requires candidate migrations 01-18,20-22 (never permanent-link step 19).
-- Install the origin guard during a controlled pause of affected downloads,
-- after preparing the broker and checking legitimate controls. Block old-path
-- refill before targeted cache retirement; resume affected traffic only after
-- original-URL/token checks and all release gates pass. Failure stays closed.
begin;
create schema e2_document_private;
revoke all on schema e2_document_private from public, anon;
grant usage on schema e2_document_private to authenticated;

-- Definer is necessary to check the live Auth session and existing role helpers.
-- No user-id argument and no user_metadata authorization. Not an exposed schema.
create function e2_document_private.resolve_document_download(source_kind text, file_id uuid)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare result jsonb; claims jsonb := auth.jwt();
begin
 if auth.uid() is null or claims->>'role' is distinct from 'authenticated'
    or coalesce(claims->>'is_anonymous','false') <> 'false'
    or not exists(select 1 from auth.sessions s where s.user_id=auth.uid()
      and s.id::text=claims->>'session_id' and (s.not_after is null or s.not_after>now()))
 then return null;end if;
 if source_kind='intake' then
  select jsonb_build_object('id',f.id,'parent_id',s.id,'bucket','intake-documents',
    'path',f.path,'mime_type',f.mime_type,'byte_size',f.byte_size) into result
  from public.intake_files f join public.intake_submissions s on s.id=f.submission_id
  where f.id=file_id and f.state='ready' and s.assisted_cleanup_started_at is null
   and (public.e2_intake_access(s.id) or
     (s.source='sales_assisted' and public.e2_staff_intake_object(f.path,'ready')));
 elsif source_kind='loan' then
  select jsonb_build_object('id',f.id,'parent_id',f.application_id,'bucket','loan-documents',
    'path',f.path,'mime_type',f.mime_type,'byte_size',f.byte_size) into result
  from public.loan_documents f where f.id=file_id and f.state='ready'
   and f.removed_at is null and public.e2_doc_access(f.application_id,false);
 end if;
 return result;
end $$;
revoke all on function e2_document_private.resolve_document_download(text,uuid) from public,anon,authenticated,service_role;
grant execute on function e2_document_private.resolve_document_download(text,uuid) to authenticated;
create function public.e2_resolve_document_download(source_kind text,file_id uuid)
returns jsonb language sql volatile security invoker set search_path='' as $$
 select e2_document_private.resolve_document_download(source_kind,file_id)
$$;
revoke all on function public.e2_resolve_document_download(text,uuid) from public,anon,authenticated,service_role;
grant execute on function public.e2_resolve_document_download(text,uuid) to authenticated;

-- Restrictive AND guard cannot be defeated by another permissive SELECT policy.
-- Protect exact known manifests only; unrelated same-bucket objects keep old rules.
create function e2_document_private.is_managed_document(bucket text,object_path text)
returns boolean language sql stable security definer set search_path='' as $$
 select (bucket='intake-documents' and exists(select 1 from public.intake_files where path=object_path))
 or (bucket='loan-documents' and exists(select 1 from public.loan_documents where path=object_path))
$$;
revoke all on function e2_document_private.is_managed_document(text,text) from public,anon,authenticated,service_role;
grant usage on schema e2_document_private to anon;
grant execute on function e2_document_private.is_managed_document(text,text) to anon,authenticated;
create policy document_download_boundary on storage.objects as restrictive for select to anon,authenticated
 using(not e2_document_private.is_managed_document(bucket_id,name) or
   (storage.allow_any_operation(array['storage.object.delete','storage.object.delete_many']) and
     ((bucket_id='intake-documents' and public.e2_staff_intake_object(name,'removing')) or
      (bucket_id='loan-documents' and public.e2_doc_storage(name,'delete')))));
-- Existing permissive policies remain required. No upload/delete grant is added.
-- Service-only guest/AIRA upload/cleanup continues under its existing authority.
commit;
