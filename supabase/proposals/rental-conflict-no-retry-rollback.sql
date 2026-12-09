-- Rollback for 20261209005628_rental_conflict_no_retry.sql: restores SQLSTATE
-- 40001. Warning: this brings back the PostgREST retry loop on stale saves.
do $$
declare f regprocedure; def text;
begin
  foreach f in array array[
    'public.rental_save(text,text,jsonb,bigint,boolean)'::regprocedure,
    'public.rental_move_plate(text,text,text,bigint,jsonb)'::regprocedure,
    'public.rental_set_access(uuid,boolean,bigint)'::regprocedure
  ] loop
    def := pg_get_functiondef(f);
    if (select count(*) from regexp_matches(def, $q$using errcode='PT409'$q$, 'g')) <> 1 then
      raise exception 'Expected exactly one PT409 conflict in %; no changes made', f;
    end if;
    execute replace(def, $q$using errcode='PT409'$q$, $q$using errcode='40001'$q$);
  end loop;
end $$;
