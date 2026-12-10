# Basic launch: vehicle decided at bank submission (without geran library)

Agreed with Benny 2026-12-10: launch the Salesman and Submission Admin flow first;
the geran library (#128) waits. Gerans keep coming from Drive "2. RC GERAN COPY".

Includes #123 (assisted draft may start with no car; Reserved/Sold cars allowed)
and #124 (system notices no longer prefilled into the Salesman's missing items).

## Flow
1. Customer / Salesman submits; car optional. Salesman reviews and hands over to the coordinator (Edda).
   "Choose a vehicle" is no longer a handover requirement.
2. Coordinator assigns a Submission Admin (existing). Overview has a new queue
   **New — not started / 新案件未开始**: assigned cases with no bank application yet.
3. Submission Admin opens the case → **Vehicle for bank submission**: stock car
   (Available / Reserved / Sold, searched by plate or model+year; the Salesman's car is preselected)
   or "not in stock" (model + year text, plate optional, e.g. test loan), optional price, and who
   confirmed it (Salesman or Edda).
4. Submission review and recording require the decided, confirmed car and the same vehicle
   version that was reviewed. Changing the car resets prepared applications to draft.
   Changing it after a bank submission shows "车辆已更换，需通知银行" until the Admin records the notice.
5. Follow-up (existing): next follow-up date per bank, queues Today / Overdue / Awaiting lender / Missing documents.

"Items to follow up" now lists only what is really missing (Salesman items plus live document
checks). A "details or documents changed" notice alone shows one line asking for a new review.

## Files
- Migrations: `20261207110000_assisted_optional_vehicle.sql` (#123), `20261210120000_finance_vehicle_at_submission.sql`
- Rollbacks: `supabase/proposals/assisted-optional-vehicle-rollback.sql`, `supabase/proposals/finance-vehicle-at-submission-rollback.sql`
- UI: `financing-case.js`, `financing-data.js`, `financing-core.mjs`, `financing-overview(.js|-data.mjs)`, `intake-workspace.js`, `staff-assisted-intake.js`
- Tests: `supabase/tests/finance-vehicle-at-submission.cjs` (41), `supabase/tests/assisted-optional-vehicle.cjs` (36),
  `tests/finance-vehicle-case.spec.mjs`, `tests/review-missing-loop.spec.mjs`, `tests/financing-overview-data.mjs`

## Go-live order
1. Apply #123 migration, then the vehicle-at-submission migration (each checks the existing
   functions and stops without changes if they differ). Rename repo files to the applied versions.
2. Merge → GitHub Pages deploy. Verify live asset versions `finance-basic-1`.
Production check 2026-12-10: 7 cases, 0 prepared-but-unsubmitted bank applications.
