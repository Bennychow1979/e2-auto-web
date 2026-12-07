# Bank follow-up dates

The assigned case Office Admin (or Super Admin) can schedule a date for each submitted, under-review or missing-information bank application. Dates use the Malaysia calendar, not the browser clock. A note of 10–2000 characters is required. New dates may be today through 366 days ahead. Existing cases remain unscheduled until an Admin sets a date.

In **Follow-up date / 跟进安排**, choose schedule/reschedule, completed, or cancel. Completion with a new date records both actions atomically; a blank next date ends that reminder. Completion records staff contact without inventing a bank response. Use the existing outcome form to record a bank status. Approval, rejection or withdrawal clears the reminder and records why. Reopening a bank does not revive an old date.

The overview adds **Follow up today / 今天要跟进** and **Overdue follow-up / 已逾期**. A case matches if any visible bank matches; multiple banks count once, and a case can match both queues. Both queues order by the case's earliest active date, then handover time and case ID before pagination. Existing assignment/name/bank-state filters still intersect. All bank records and the current case Office Admin remain visible.

## Data and security

Migration `20261207033438_finance_followup_dates.sql` adds optional `next_followup_on`, `followup_note`, a partial index and four functions. The mutation uses the existing parent/child lock, active assigned-staff authorization and expected application revision. Anonymous execute and direct staff table updates remain denied. Date changes are appended to `finance_events`. Reassignment transfers responsibility through existing case permissions. No messages, calendar jobs, lender calls, role grants or paid resources are created.

Read computed fields are SECURITY INVOKER and preserve application RLS. Supabase's generic authenticated SECURITY DEFINER advisor flags the write RPC, as it does the existing RPC pattern; its explicit auth check plus existing lock authorization is intentional and covered by cross-role tests. No other advisor finding is introduced.

## Release order and recovery

1. Pass synthetic SQL/RLS, API adapter, desktop/mobile browser and repository CI checks.
2. Apply the exact reviewed migration to the existing test project, then verify functions and grants. Apply to production only after CI succeeds; record its migration version and verify before frontend deployment.
3. Deploy versioned case/data/overview assets and compare public bytes with the candidate. Verify authenticated overview reads without modifying real customer records.

If frontend rollback is needed, restore the previous frontend commit and retain the additive columns/history. Old outcome calls remain compatible. Do not drop populated columns or delete follow-up audit history as rollback.

Counts and rows use separate reads; concurrent edits or a midnight boundary may briefly differ until Refresh. No automatic background alarm or WhatsApp notification is provided.

References: [Supabase functions](https://supabase.com/docs/guides/database/functions), [PostgREST computed fields](https://docs.postgrest.org/en/stable/references/api/computed_fields.html).
