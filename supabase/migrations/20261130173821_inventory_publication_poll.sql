begin;
-- Read-only, non-secret publication ticket. The same ticket is later public in
-- the deployed manifest. It grants no ability to acknowledge or mutate stock.
create function public.e2_inventory_publication_request() returns jsonb
language sql stable security definer set search_path='' as $$
 select coalesce((select jsonb_build_object('pending',true,'revision',dispatch_revision::text,
 'dispatch',dispatch_id,'started_at',dispatched_at)
 from public.e2_inventory_refresh where singleton and enabled
 and dispatch_id is not null and dispatch_revision>deployed_revision
 and dispatched_at>now()-interval '30 minutes'),jsonb_build_object('pending',false));
$$;
revoke all on function public.e2_inventory_publication_request() from public,anon,authenticated;
grant execute on function public.e2_inventory_publication_request() to service_role;
commit;
