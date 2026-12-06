# Document download rollout

## Current release state

Prepared on 2026-12-06. The production release operator has verified that the
download resolver is installed. The restrictive Storage SELECT policy and CDN
purge are still pending; this note does not record them as completed.

The operator's read-only production inventory found four existing loan documents
and no intake documents. No real document contents, credentials, or historical
URL tokens were read for this review.

## Evidence and limits

At deployed source baseline `dc1e2cf4b0e55023a2375e3b6899f444908f27db`:

- `documents.js:13` obtains loan documents through `storage().download(path)`.
- `intake-staff-data.js:15` and `financing-data.js:36` also use authenticated
  Storage downloads.
- `document-preview.js:77` creates a local Blob URL from downloaded bytes.
- The relevant document, intake, financing, preview, and guest-intake files have
  no signed-URL API or raw signed-endpoint calls in their reachable Git history.
  The clone is not shallow. Signed URLs elsewhere in the old app serve vehicle
  or staff photos, with 300-second lifetimes.

This supports the conclusion that the reviewed app did not issue signed loan or
intake document URLs. It cannot establish that the Dashboard or another client
never issued one.

Supabase checks RLS when creating a signed URL, but skips that check when the
issued URL is later used. An unexpired signed URL can therefore refill CDN cache
after a purge despite the new restrictive policy. Purging cache is not revoking
that URL. [Storage access control](https://supabase.com/docs/guides/storage/security/access-control),
[Purge CDN cache](https://supabase.com/docs/guides/storage/cdn/purge-cdn-cache).

For the app's authenticated download path, installing the origin restriction and
then purging CDN cache makes subsequent network requests reach the current access
rules. Purges can take up to 60 seconds to propagate. Browser cache and already
saved bytes are outside that network revocation guarantee.
[Smart CDN](https://supabase.com/docs/guides/storage/cdn/smart-cdn).

No project-wide URL signing-key change is part of this release. Such revocation
affects signed URLs across the project, including unrelated photo URLs; rotating
an Auth JWT key does not revoke Storage signed URLs. The possibility of an
out-of-app signed link to the four legacy loan documents is a pre-existing,
unverified limitation, not evidence of an app-issued link or a requirement to
make an unrelated global key change.
[URL signing keys](https://supabase.com/docs/guides/storage/security/signing-keys).

## Cutover order

1. Keep new assisted intake disabled while preparing the broker. Confirm the
   installed resolver, ordinary caller JWT authorization, current Auth session
   check, exact production origin allowlist, and broker response `no-store`.
   Prepare the frontend that uses the broker for customer and staff previews.
2. Deploy and validate the broker before cutting existing clients over. During
   the controlled download transition, install the reviewed restrictive policy
   from `supabase/proposals/document-download-boundary.sql`. Preserve upload and
   removal permissions and unrelated object access. Old clients may need a page
   reload; do not add a direct Storage or signed-URL fallback.
3. After the origin restriction is installed, purge the existing `loan-documents`
   bucket's cached reads using the official Pro capability. Record the purge
   acknowledgement and allow propagation. Existing Pro access is sufficient;
   no upgrade or new paid resource is required. Do not purge vehicle/staff-photo
   buckets or delete document objects. The empty intake bucket has no historical
   file cache to retire.
4. Validate the current broker/client path and direct-download/sign-creation
   denial with explicitly synthetic controls. Check legitimate upload/removal,
   revoked access, logout, PDF/image bytes, and refreshed previews. This does not
   require opening the four real loan files or recovering old credentials or
   tokens. Record the checks actually performed; synthetic controls cannot prove
   revocation of an unknown historical signed URL.
5. Enable new Salesman intake only after its Storage boundary is in place and the
   broker/frontend checks pass. Because there were no existing intake files and
   the boundary precedes new uploads, this path has no legacy intake-document
   URLs to retire. New downloads remain subject to the broker's live checks.

If download validation fails, keep the affected feature closed and preserve
files and audit records. Do not restore a direct-download fallback. Update the
release record separately when policy installation, purge, and validation have
actually completed.

The release claim is limited to the new broker and the app's authenticated
network download path. It is not a claim that all historical signed URLs or
locally cached/saved copies have been revoked. Retrieving or erasing bytes already
saved by a user is not a rollout acceptance requirement.
