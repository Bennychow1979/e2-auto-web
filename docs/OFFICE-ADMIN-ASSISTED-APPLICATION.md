# Office Admin assisted applications

Based on main `032b820ae03c1a639be3372ff26377ab7bb5c285` (2026-12-07). The exact cloud handoff ZIP (SHA256 `0cf55016bc2043a4a234ca305257c06b76c3bd028db505eb27a6681b255d5a63`) and all 12 candidate files were recovered and independently verified on DESKTOP-HOME. This document distinguishes local checks from hosted acceptance.

An active Office Admin can enter the existing customer-upload page, record consent, create/resume their own draft, upload and submit an assisted application, then review and hand their own case to a configured coordinator. Ownership remains the existing salesperson field for this source. Other Office Admin and Sales accounts do not gain access. Existing explicit assigned-office, coordinator and Super Admin capabilities remain as before; this does not create branch-level ACLs or automatic coordinator/bank-processing privileges.

Public invitation creation/revocation, AIRA, registered loans and legacy adoption are unchanged. The shared `e2_intake_active_staff()` function is deliberately unchanged. New helpers live in a private schema, with direct access revoked; only the existing authenticated RPCs use them. Draft expiry, source fencing, cleanup locks, original submitted details and the authenticated no-cache document broker are preserved. No secret is added to client code.

## Candidate pieces

- `staff-assisted-intake.js`: Office Admin entry gate.
- `intake-workspace.js`: upload entry without granting public-invitation controls.
- `financing-case.js`: review/handover only for the creator's assisted source.
- `supabase/migrations/20261207074744_office_admin_assisted_intake.sql`: CLI-created release migration. The proposal retains the originally reviewed SQL; function bodies match the release migration.
- `supabase/proposals/office-admin-assisted-intake-rollback.sql`: exact prior functions, then removal of the private helpers. Records are retained; Office Admin originators lose draft/owner access after rollback, so retained work needs authorized recovery. Existing separately assigned-office access is retained.

## Verification

Run `npm run test:office-assisted` from this checkout. Its database suite uses synthetic in-memory PostgreSQL roles/storage, excludes the permanent-link migration, and never contacts a server. UI tests execute actual entry and financing modules with a synthetic DOM and Auth transport. These tests do not prove hosted GoTrue/Storage or real browser behavior.

Also run `node --test supabase/tests/document-download-worker.mjs supabase/tests/financing-data.mjs tests/financing-overview-data.mjs` for the unchanged document byte/no-cache and financing regressions.

## Observed local results — 2026-12-07

- `npm run test:office-assisted`: PASS, 174 database assertions + 29 entry/session checks + 24 financing UI checks = 227 checks. The fixture replay uses 22 dependencies and does not replay the denied permanent-link migration.
- Download worker/client, financing adapter and overview regression command above: 50 tests passed.
- `node supabase/tests/financing-release-gate.mjs`: 79 synthetic assertions passed.
- Changed JavaScript syntax checks and `git diff --check`: PASS.
- Independent review compared all 10 SQL replacements and rollback with the latest baseline definitions: no actionable findings; private helper ACLs, owner/source guards and cleanup locks retained.

These are historical cloud results, independently repeated on HOME: all 227 feature checks, 50 adapter/document checks and 79 release assertions passed. HOME fixed Windows path handling in the UI test mock, tested the release migration directly, and added desktop/mobile browser coverage for both Sales and Office origination and for Office review/handover/source restrictions. The 10 rollback function bodies match the current production baseline after CRLF normalization. Shared invitation eligibility and lifetimes are not modified by this patch.

## Remaining release steps

E2 AUTO TEST baseline matched all 10 prior functions and the migration was installed there. Fresh fictional Auth/Storage acceptance is pending approval to create disposable identities; automatic review rejected that seed before execution. Production SQL and website are unchanged at this checkpoint. Complete hosted login/upload/download/revocation/assignment checks and CI before production release. Never replay historical invitation migrations, enable cleanup, promote actual staff or access actual customer files for acceptance.

No paid resources or permission expansion outside the creator's assisted workflow is part of this release. Rollback restores the ten previous function bodies and removes only the two private helpers/schema, preserving all records. Restore matching frontend assets if rollback is needed.
