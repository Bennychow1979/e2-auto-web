-- Stop PostgREST retry loops on rental revision conflicts.
--
-- rental_save, rental_move_plate and rental_set_access raised their
-- stale-revision errors with SQLSTATE 40001 (serialization_failure).
-- PostgREST's transaction layer retries 40001 automatically, and a stale
-- revision never becomes valid, so one stale save looped forever inside
-- PostgREST (observed 2026-12-09: two requests looping since 2026-12-07 at
-- ~1,150 attempts/second, keeping database CPU high).
--
-- PT409 is a PostgREST status code: the client receives HTTP 409 Conflict
-- with the same message, and PostgREST does not retry it. Only the error code
-- changes; messages, checks, locks, owner and grants are unchanged.
-- Rollback: supabase/proposals/rental-conflict-no-retry-rollback.sql
do $$
declare
  f regprocedure;
  def text;
  next_def text;
begin
  foreach f in array array[
    'public.rental_save(text,text,jsonb,bigint,boolean)'::regprocedure,
    'public.rental_move_plate(text,text,text,bigint,jsonb)'::regprocedure,
    'public.rental_set_access(uuid,boolean,bigint)'::regprocedure
  ] loop
    def := pg_get_functiondef(f);
    if (select count(*) from regexp_matches(def, $q$using errcode='40001'$q$, 'g')) <> 1 then
      raise exception 'Expected exactly one 40001 conflict in %; no changes made', f;
    end if;
    next_def := replace(def, $q$using errcode='40001'$q$, $q$using errcode='PT409'$q$);
    execute next_def;
  end loop;
end $$;
