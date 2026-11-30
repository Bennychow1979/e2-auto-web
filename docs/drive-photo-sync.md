# Event-driven Drive photo repair

Replacing photos in an existing Drive folder changes file IDs or checksums. The importer skips existing inventory and immutable links intentionally reject different bytes.

On 2026-12-01 Benny authorized automatic repair of the affected folder whenever this failure recurs. Hourly polling was cancelled. No all-folder scan or AI heartbeat is active. The old dispatcher is a no-op. Public cover GET/HEAD (including stock publication checks) and signed photo requests queue repair only after validating an existing published Drive photo and observing a Drive metadata/byte failure. Invalid queries, forged tickets, draft/preview and uploaded photos cannot trigger repair.

The service-only RPC rechecks current photo ownership, published/active vehicle state, a complete single-folder Drive album and the existing import administrator's active membership. Folder IDs come from saved associations. A short advisory transaction lock enforces one attempt per vehicle per rolling hour, at most ten vehicles per rolling hour and three outstanding five-minute leases. Duplicate events do not launch another Drive job. A later actual failure after the cooldown can retry; there is no timer-based retry.

The queue sends an expiring one-use capability through pg_net and persists only its hash. This is not a project API key. The worker has no browser CORS and authenticates before reading Drive. Browser roles cannot read configuration/snapshots or call control RPCs. Active Admin/Super Admin membership is checked at claim and commit. Completion disarms the job. Set vehicle_photo_sync.paused=true to stop a vehicle, including an in-flight commit.

Each job reads folder metadata and the complete direct file list twice. Unchanged albums do not download photos, alter photo IDs or trigger a rebuild. Changed photos are checksum/type checked through the read-only Drive adapter. No AI requests or tokens; Google API requests and Supabase execution remain bounded by the queue limits.

JPEG/PNG/WebP photos are sorted naturally by filename and file ID, deduplicated by checksum. 01.jpeg becomes cover. Empty folders, inaccessible images, over 30 photos or 100 MiB, wrong plate/root, mixed uploads, concurrent edits, revoked admin access and expired leases cannot replace the saved album. Drive originals are never modified.

Successful repair uses existing draft-only validation inside one transaction, replaces associations, restores publication and logs SYNC_DRIVE. Price, sale status and specifications remain unchanged. Readers see the old or committed album, never the intermediate draft. Existing inventory triggers rebuild the static site. An open page may need refreshing. The request detecting the error still fails closed, never serving unverified replacement bytes.

Failures retain saved associations. Inspect vehicle_photo_sync.last_result, failures, requested_at, last_checked_at and last_synced_at. Existing stock publication failure notifications continue to identify blocked images. Empty or inaccessible replacement folders cannot be repaired until source photos/access recover.

JSS5588's 15-photo replacement was verified live on 2026-12-01; its price, stock status and publication were preserved. Its former hourly cron and weekly cost heartbeat were stopped.

Validation: node supabase/tests/drive-photo-sync.mjs; drive-photos.mjs; drive-handler.mjs; node --test supabase/tests/public-vehicle-images.mjs. Mock Drive and isolated PGlite tests do not mutate live photos.

