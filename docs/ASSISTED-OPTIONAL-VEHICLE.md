# Staff-assisted application: vehicle optional, reserved/sold cars allowed

Requested by the owner on 2026-12-07.

## Behaviour
- **Start for a customer**: Vehicle defaults to **Not decided yet / 尚未决定**. Available, Reserved and Sold published cars are listed in separate groups. Unpublished, recycled or archived cars are still excluded.
- **Draft page**: shows the current vehicle, with **Save vehicle** to choose or change it while drafting. Unsaved customer details stay on screen.
- **After recording**: an undecided application can still be recorded. The originating Salesman or Office Admin chooses the car in Customer intake (**Select the customer’s vehicle**) before handover. The financing case shows a **Choose vehicle →** link while it is missing. A recorded vehicle cannot be replaced after submission.
- **Unchanged**: the finance completeness check still requires a vehicle, so review and coordinator handover wait for it. Guest/AIRA invitations and `e2_intake_assign_vehicle` stay Available-only. Permissions, expiry, cleanup and document access are unchanged.

## Release
1. Apply `supabase/migrations/20261210110214_assisted_optional_vehicle.sql` (replaces `e2_staff_intake_begin`, adds `e2_staff_intake_set_vehicle`).
2. Publish `staff-assisted-intake.html/.js`, `intake-workspace.html/.js`, `intake-staff-data.js`, `financing-case.html/.js` (`assisted-vehicle-1`).
Order matters: the database first. Old pages keep working against the new database, but new pages cannot start undecided drafts without it.

Rollback: `supabase/proposals/assisted-optional-vehicle-rollback.sql`, then restore the previous pages. Records are kept.

## Tests
`node supabase/tests/assisted-optional-vehicle.cjs` (part of `npm run test:office-assisted`) and `node tests/staff-assisted-intake-browser.mjs`.
