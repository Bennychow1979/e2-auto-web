# Opt-in Drive photo synchronization

Replacing photos in an existing Drive folder changes file IDs or checksums. The original importer skips existing inventory, and approved image links intentionally do not substitute different bytes. This worker refreshes opted-in, published, active, single-folder Drive albums.

Only JSS5588 was authorized for enrollment on 2026-12-01. Its folder is 1nvIltML_zkeBPTf_dVNg2BYC3jLmgIyv. No other vehicle is enrolled by the migration. The requested frequency is hourly. The migration does not create a cron job; activation follows deployment and live verification.

The dispatcher creates an expiring, one-use capability. Its token is sent only to the worker through pg_net, never returned to clients; only its hash is persisted. It is not a project API key. The handler has no browser CORS and verifies the capability before reading Drive. Configuration, snapshots and control RPCs are unavailable to browser roles. An active Admin/Super Admin is required at claim and commit.

Each check reads folder metadata and the complete direct file list twice. Unchanged albums do not download photos, alter photo IDs or trigger a site rebuild. Changed photos are checksum/type checked with the existing read-only Drive adapter. No AI requests or token usage. Google API requests and Supabase execution still apply.

Supported JPEG/PNG/WebP photos are sorted naturally by filename, then file ID, and deduplicated by checksum. 01.jpeg becomes cover. Empty folders, inaccessible images, more than 30 photos, over 100 MiB per album, wrong plate/root, mixed uploaded photos, concurrent folder edits, concurrent vehicle/album edits, revoked admin access and expired leases cannot replace the saved album. Original Drive files are never altered.

A successful update temporarily uses the existing draft-only validation inside one database transaction, replaces links, restores publication, and logs SYNC_DRIVE. Price, status (including Sold), specifications and other vehicle data remain unchanged. Readers see the old or the committed new album, never the intermediate draft. Existing inventory publication triggers rebuild static pages. An already-open page may need refresh; deleted Drive originals cannot be recovered by this mechanism.

Failure retains the saved associations and retries at the next hourly check; if the originals have already been deleted, those old links may remain broken until a successful sync. Inspect vehicle_photo_sync.last_result, failures and last_checked_at. Disable enabled for a vehicle to stop future work; an outstanding worker cannot commit after opt-out.

Validation: node supabase/tests/drive-photo-sync.mjs; existing drive-photos.mjs and drive-handler.mjs. Tests use mock Drive and an isolated PGlite database, not live vehicle mutations.

