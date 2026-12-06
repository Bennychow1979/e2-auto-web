# Financing assignment and progress overview

Entry: Customer intake → Financing overview / 案件进度总览.

The overview lists handed-over tracked cases visible through the existing finance RLS policies, including guest/staff-assisted intake and registered applications. It does not include private drafts, applications without a finance case, or cases awaiting Salesman handover.

- Filter all, waiting for Admin, or assigned cases; search the case name. Queries filter and paginate on the server (20 cases per page, newest handover first, stable ID tie-break).
- Show Salesman, coordinator and assigned Office Admin. Display the authorized profile name plus account ID; when a profile is not visible, show the account ID without guessing its identity.
- Show each lender application separately, including missing-document requests. Approval never means disbursement or delivery. A capped or uncounted lender response is visibly marked incomplete; the case workspace remains authoritative.
- Coordinators and Super Admin can open the existing assignment section directly. Saving still requires the existing case form, reason, access confirmation and revision-checked RPC. No new assignment mutation is introduced.
- Other staff can open only cases already available to them through RLS. No roles, dispatchers, institutions, SQL functions or policies are changed.

The page rechecks active membership on refresh, clears rows when hidden, and refreshes when visible. Sign-out and account changes invalidate pending responses. No case data is persisted in browser storage. The financing boolean feature gate stops before staff backend initialization when disabled.

Validation: `node --test tests/financing-overview-data.mjs`, `node supabase/tests/financing-release-gate.mjs`, `npm run check`, and Playwright overview/case/release-gate tests. Browser fixtures contain fictional data and block external network access; fixture results are not a hosted database or real-user acceptance claim.

Deployment is a frontend release with no database migration. Existing publication checks must pass. After publication, verify the new entry, legitimate staff access, empty/filter states and final source assets. Do not submit or reassign real customer cases solely for testing.
