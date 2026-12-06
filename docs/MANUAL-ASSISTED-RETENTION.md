# Manual assisted-draft retention

This release uses **manual operator cleanup, not automatic retention**. An authorized
Supabase database operator (`postgres`/function owner) and authorized Storage UI
operator perform each batch. A website owner or staff login is insufficient. No new
Auth identity, forged JWT, actor claim, cleanup Edge function, scheduler, or cron is
required. Do not activate the old dispatcher or install the optional scheduler
package for this procedure.

This runbook uses the functions in `202612040003_assisted_draft_cleanup.sql`.
They check database state and leases, not `auth.uid()` or a supplied actor ID.
Anonymous and authenticated users, including website super admins, cannot execute
these functions. Reassess this runbook if later migrations replace their contracts.

## Eligibility and batch limits

Only `sales_assisted` drafts in `Preparing`, with no submission, handover, assigned
office admin, linked financing case, or completed cleanup qualify. The strict cutoff
is `max(expires_at, created_at + 7 days) < now() - 24 hours`. Ordinary/AIRA files and
submitted/handed/assigned cases are outside this cleanup.

Claim selects the earliest eligible available case; it does not accept an arbitrary
target ID. Claim permanently fences that draft against further writes. Each lease
lasts **two minutes** and is not renewed by reads. Process only the original manifest
of **at most five files** per claim. The manual operator enforces that batch cap;
repeated SQL reads are not a total deletion counter.

## Before starting

Confirm the correct project, administrator role, no other cleanup operator, and the
default-off state. Do not expose lease values, object paths, or customer data in chat,
public logs, or source control. Keep operational results inside the authorized admin
session.

```sql
select current_user, session_user;
select enabled, endpoint from public.assisted_cleanup_config where singleton;
```

Require `enabled=false` and `endpoint IS NULL`. If different, stop and reconcile the
existing operation. Do not override an active process.

## Short DB operation window: always commit OFF

Run this **entire block in one submission on one connection**, replacing the marked
line with exactly one operation below. Never keep a DB transaction open across a
Storage UI action. The guard locks the control row; the change to ON is uncommitted
and the final persisted state is OFF. An error rolls back to OFF. The idle timeout
also closes an abandoned transaction. There is no separate automatic dead-man job
or TTL on the control flag: never commit `enabled=true`.

```sql
begin;
set local statement_timeout = '15s';
set local idle_in_transaction_session_timeout = '15s';
do $guard$ begin
  if not exists (
    select 1 from public.assisted_cleanup_config
    where singleton and not enabled and endpoint is null for update
  ) then raise exception 'Manual cleanup requires OFF and NULL endpoint'; end if;
end $guard$;
update public.assisted_cleanup_config set enabled=true where singleton;

-- Replace this line with exactly ONE operation SELECT from the sequence below.

update public.assisted_cleanup_config set enabled=false, endpoint=null where singleton;
commit;
```

If an operation errors, issue `ROLLBACK` on that same connection if still open, then
verify OFF before continuing. Never run only part of the block.

## Operation sequence

1. **Claim:** `select public.e2_claim_assisted_cleanup();`
   Null means no available work. Otherwise retain the returned `id` and `lease` in
   the private admin session. Read `lease_until` from the receipt query below.
2. **Manifest / recheck:**
   `select public.e2_assisted_cleanup_files('DRAFT_UUID'::uuid,'LEASE_UUID'::uuid);`
   Save this initial batch. Immediately before each deletion, run this recheck in a
   fresh short window; require that exact file ID/path still appears and the lease
   has enough time remaining. Do not add replacement entries to this batch.
3. **Storage UI only:** outside any DB transaction, open the official Supabase
   Storage UI, bucket `intake-documents`, and delete only that exact manifest object.
   Do not delete a folder or unknown object. **Never execute production
   `DELETE storage.objects`**, and never directly delete application file rows.
   The SQL lease cannot prevent an administrator's stale UI action: stop UI deletion
   at expiry, on uncertainty, or when the project/path cannot be confirmed.
4. **Acknowledge one file:**
   `select public.e2_finish_assisted_cleanup_file('DRAFT_UUID'::uuid,'LEASE_UUID'::uuid,'FILE_UUID'::uuid);`
   Use only an ID from this manifest. `false` means its Storage object remains;
   stop and reconcile. `true` removes only this draft's manifest entry once its
   object is absent; repeating a completed acknowledgement is idempotent.
5. **Finish the batch:**
   `select public.e2_finish_assisted_cleanup('DRAFT_UUID'::uuid,'LEASE_UUID'::uuid,'ok');`
   `complete` requires no remaining manifest entries **and** no objects under this
   draft prefix, then clears details and records completion. `remaining` releases
   the lease and schedules a later retry. End after five files even when more remain.

Replace all uppercase UUID placeholders with the values from this claim; they are
intentionally non-working examples. Each listed SQL operation uses the complete
short-window block. No Auth login, `set role service_role`, or JWT setting is needed.

## Failure, interruption, and recovery

- With a valid lease, use the finish operation with `storage_failed` when Storage
  failed, or `verification_failed` when confirmation is uncertain. This records the
  failure, releases the lease, and preserves retry state. Do not claim completion.
- On expired/wrong lease or interrupted execution, discard the old manifest for
  action purposes. Leave OFF, wait for persisted lease/retry times, then claim again
  and use the newly returned ID and lease. Never extend/reset lease, retry, fence,
  eligibility, or completion fields manually.
- A deleted object with a lost acknowledgement retains its file record. A later
  valid claim can recheck and acknowledge the already absent object. A repeated
  Storage delete is unnecessary when the UI confirms absence.
- An unknown object with no manifest entry blocks completion as
  `verification_failed`. Do not guess/delete it or bypass the check; reconcile it
  separately. Persistent fencing remains during failures and expiry.

Read-only receipt and final OFF check (no operation window needed):

```sql
select submission_id, lease_until, next_attempt_at, last_result, completed_at
from public.assisted_cleanup_jobs where submission_id='DRAFT_UUID'::uuid;
select enabled, endpoint from public.assisted_cleanup_config where singleton;
```

Confirm OFF/NULL after every operation and before leaving. Record counts/outcome and
any unresolved receipt privately. Do not promise deletion at the expiry instant or
automatic processing of new drafts; an operator must return for eligible work.

## Local evidence

`node --test tests/manual-assisted-cleanup.mjs` passes 102 assertions against actual
migrations in PGlite: operator execution with no JWT identity; staff/owner denial;
ten preserved ineligible control groups; exact manifests; object-presence rejection;
leases, OFF state, failure/backoff, lost acknowledgements, and transaction rollback.
Storage is an explicitly synthetic in-memory adapter, not a hosted UI test. The test
does not install a service identity, Vault, HTTP, scheduler, or cron. No production
deletion was performed by this verification.
