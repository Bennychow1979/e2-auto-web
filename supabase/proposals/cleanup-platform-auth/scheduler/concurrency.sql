begin;
-- One synthetic fixture, one real authenticated submit, and a bounded lock barrier.
-- Not a production feature, generic expiry editor, or user-impersonation path.
create function public.e2_test_submit_barrier(payload jsonb) returns jsonb
language plpgsql security definer set search_path='' set statement_timeout='35s' as $$
declare target constant uuid:='64bc6c19-0790-4b67-8369-d2b558b3e838';a public.intake_submissions;
begin
 if auth.uid() is distinct from 'bdac16ab-6bc8-4496-8375-702196b775db'::uuid or not public.e2_intake_active_staff() or not exists(select 1 from e2_cleanup_identity.cleanup_control where enabled and expires_at>now()) then raise exception 'Test barrier unavailable';end if;
 select * into a from public.intake_submissions where id=target for update;
 if a.source<>'sales_assisted' or a.salesperson is distinct from auth.uid() or a.details->>'name'<>'FICTIONAL DEC6 race' or a.submitted_at is not null or a.assisted_cleanup_started_at is not null then raise exception 'Synthetic fixture changed';end if;
 perform pg_advisory_xact_lock(61206002);
 -- Synthetic clock setup in the owning transaction; submit uses the real RPC
 -- with the original GoTrue JWT and its current role, never a fabricated user.
 update public.intake_submissions set expires_at=now()+interval '1 day' where id=target;
 perform pg_sleep(20);
 return public.e2_staff_intake_action(target,'submit',payload);
end $$;
revoke all on function public.e2_test_submit_barrier(jsonb) from public,anon,service_role;
grant execute on function public.e2_test_submit_barrier(jsonb) to authenticated;
commit;
