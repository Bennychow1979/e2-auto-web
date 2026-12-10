# Geran library (车卡库) and "vehicle decided at bank submission"

Status: Draft, NOT deployed. Built 2026-12-09 on top of #123 (assisted intake with
vehicle not decided). Decisions are Benny's (see summary report
`E2-车贷申请流程-问题总结-20261208.md`, section 车卡库).

## What changes for staff

| Who | Before | After |
|---|---|---|
| Salesman | Must choose a car before review / handover | Car optional. Sees only "已附车卡 / geran attached" on the case. |
| Submission Admin (office_admin) | — | At bank submission: picks the geran from the library (or uploads it), optionally links the stock car with the same plate (在库 / 已订 / 已售), records price and who confirmed (Salesman or Edda). |
| Submission Admin / Edda / Benny | Gerans only in Drive "2. RC GERAN COPY" | Geran library page `geran-library.html`: search by plate or model/year, open, verify, reject, upload (TS for test loan), "立即同步 Sync now", Test loan approved list. |

Rules enforced in the database:
- Submission review (`e2_review_finance_application`) and recording (`e2_record_finance_submission`)
  require a **verified** geran on the case, who confirmed the car, and a plate match with the linked stock car.
- Recording requires the **same geran version** that was reviewed (Drive file changed → verify + review again).
- Changing the vehicle resets prepared (ready) applications to draft.
- Changing the vehicle after a bank submission sets `vehicle_notice_pending`
  ("车辆已更换，需通知银行") until an Admin records how the bank was told.
- `e2_finance_required_missing` no longer contains "Choose a vehicle" (handover without a car is allowed).

## Privacy
- Bucket `vehicle-gerans` is private. There is **no Storage select policy**: files are
  served only through the existing `e2-document-download` broker (new source `geran`,
  Super Admin / active Office Admin only). Uploads: insert policy for the uploader's pending row only.
- Tables `vehicle_geran*` have RLS on and no grants; access is through SECURITY DEFINER RPCs.
- AI reading stores only 13 vehicle fields (plate, chassis, engine no., brand, model, variant,
  cc, manufacture year, first registration, body, colour, fuel, seats). Unknown keys are
  rejected by `e2_geran_clean`; IC-like numbers are dropped in the worker. Owner name, IC and
  address are never requested or stored. OpenAI call uses `store:false`.
- The geran worker uses its own Google service account (`E2_GERAN_DRIVE_SERVICE_ACCOUNT_JSON`,
  drive.readonly). The vehicle-photo account and functions are untouched and cannot see gerans
  (photo sync only takes JPEG/PNG/WebP from plate folders under the photo root).

## AI reading and cost
- Model `gpt-4.1-mini-2025-04-14`, PDF sent as `input_file`, images as `input_image`.
- Each read reserves 3 sen; cap RM20 per month and 300 reads per day (`e2_geran_claim_read`).
- Only new or changed files are read. Unclear copies → "不清楚，需要清楚版本" in the attention list;
  verifying an unclear/unread geran needs a note from the Admin.
- Key: `E2_GERAN_OPENAI_API_KEY`, falls back to `E2_MILEAGE_OPENAI_API_KEY`.

## Files
- Migration: `supabase/migrations/20261209120000_geran_library.sql`
- Rollback: `supabase/proposals/geran-library-rollback.sql` (keeps stored files)
- Daily schedule (separate approval): `supabase/proposals/geran-library-schedule.sql`
- Edge Function: `supabase/functions/e2-geran-library/` (default off: `E2_GERAN_LIBRARY_ENABLED=true` to enable)
- Broker: `supabase/functions/e2-document-download/handler.mjs` (source `geran`)
- UI: `geran-library.html/.js`, `geran-data.js`, case section in `financing-case.js`, helpers in `financing-data.js`
- Tests: `supabase/tests/geran-library.cjs` (PGlite, 100 checks incl. rollback),
  `supabase/tests/geran-library-sync.mjs`, `supabase/tests/document-download-worker.mjs`,
  `tests/geran-case.spec.mjs`, `tests/geran-library.spec.mjs`

## Go-live order (needs Benny's approval)
1. Benny: service account + secrets `E2_GERAN_DRIVE_SERVICE_ACCOUNT_JSON`, `E2_GERAN_DRIVE_FOLDER_ID`
   (see `E2-车卡库-专用账号设定步骤.md`), share the folder as Viewer.
2. Apply the migration (it checks the existing functions and stops without changes if they differ).
3. Deploy `e2-document-download` (geran source) and `e2-geran-library`; set `E2_GERAN_LIBRARY_ENABLED=true`.
4. Publish the pages; press "Sync now" until the first copy finishes; spot-check gerans.
5. Optional: apply the daily schedule proposal.
Note: unsubmitted bank applications already prepared in production will need a verified
geran before they can be reviewed/recorded.

## Not in this change
- Auto-filling bank forms from verified geran data (next phase).
- WhatsApp/email notification for unclear gerans (shown in the library attention list instead).
