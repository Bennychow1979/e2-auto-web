> Latest: the normal candidate now imports the shared platform gate/runtime, and its exact four-file bundle passed bounded hosted cleanup. All controls are OFF again. See ../../../docs/CLEANUP-RELEASE-INTEGRATION-DEC6.md. The remaining text records earlier phases.

# Current acceptance update — 2026-12-06

Real bounded cron, platform-authenticated cleanup, synthetic Storage deletion and concurrent submit passed in E2 AUTO TEST. All jobs are stopped and the identity is revoked. See ../../../docs/CLEANUP-ACCEPTANCE-DEC6.md for current evidence and remaining release gates. The older sections below are historical, not current deployment status. Formal release remains NO-GO.

# Default-off cleanup authentication prototype

**2026-12-05 update:** The gate remains local/default-off, but the additive `identity/` acceptance components have now been deployed only to E2 AUTO TEST. Actual five-minute service JWT, rotation, revocation and Data API denial passed. The service identity is now revoked; cron is still absent/off. See `docs/CLEANUP-SERVICE-IDENTITY-DEC5.md` for current evidence and remaining integration. The sections below record the earlier prototype baseline, not the current hosted component inventory.

## Earlier baseline

Exact test target: ewtcepvcnmiyzzunaaxv. This directory is outside deployment entry points and migration replay. No hosted function/configuration, credential, cron/extension or paid resource has been changed. Existing cleanup remains disabled, endpoint null, verify_jwt=true.

`gate.mjs` preserves two independent checks: a verified short-lived platform JWT in Authorization, and the existing hashed one-use dispatch capability in X-E2-Cleanup-Dispatch. It rejects API keys as identity, the legacy capability-only call, browser origins, other projects, wrong subject/issuer/audience/role, business staff, disabled principal/session, expired or long-lived JWT, and missing verification dependencies. The handler is default-off. It rechecks identity before dispatch consumption, claim, manifest read and physical deletion; a five-second verification deadline fails closed. Existing bounded manifest/retry/receipt logic is reused unchanged. No credential is logged or returned.

31 synthetic gate tests and the existing 25 cleanup worker tests pass. These tests inject verified-identity results; they do NOT establish a deployed JWT verifier, a real credential issuer, pg_cron execution or actual Storage deletion. No deployable entry point is included deliberately.

## Concrete remaining integration contract

1. Choose a supported credential issuance route for a dedicated test-only Auth principal with no staff membership, coordinator capability, customer files, Partner role or privileged JWT role. Do not reuse Benny's or a fixture staff member's refresh token/password in a scheduler. A principal UUID is server configuration, not browser/user_metadata input.
2. Establish server-only credential storage, rotation, revocation, bounded renewal and session cleanup. Require at most five-minute tokens for this prototype, without changing global JWT lifetime. If a supported per-principal issuance mechanism is unavailable, do not weaken this limit just to make a test pass.
3. Implement authenticate using supported cryptographic verification (project Auth API/JWKS), then a protected live-session/principal registry check. The callback must not trust decoded claims or user_metadata. Its result must include verified sub/iss/aud/role/iat/exp/session_id, live sessionActive and workerEnabled, and authoritative hasBusinessRole=false. Fail closed on lookup or network failure.
4. Change the dispatcher only in a new reviewed test patch: retain capability in the dedicated header, obtain an approved ephemeral JWT server-side, and keep both out of cron command text/logs and browser assets. The current dispatcher is incompatible and remains untouched. An API-key compatibility acceptance is not a substitute for the intended platform JWT check.
5. Review/install missing pg_cron/pg_net only in the test project after the credential path is actually proven. Create one new dedicated bounded test job, never activate an existing unrelated job. Observe request/response and job receipts, physical deletion and real concurrency with only fresh synthetic fixtures. Disable/unschedule that exact test job and revoke the test identity afterward; reconcile partially deleted manifests rather than rolling metadata back.

Current supported-product limitation: Supabase OAuth-server supports authorization-code/refresh grants, not client_credentials (official docs checked 2026-12-05). The documented secret-key scheduling recipe asks for verify_jwt=false; that conflicts with the retained gateway requirement and previous denial, so it was not attempted. A dedicated Auth service-account flow or trusted external issuer would need a separately reviewed provisioning/secret-management design. None was created, and the callback stub is not a claim that such a facility already exists.

## Cost decision: defer payment

Connector readback identifies organization rdmnbgjubluldobxqswk as E2 AUTO TEST, plan free. Official Pro starts at US$25/month; billing is organization-level, with possible extra project/compute/usage charges. This is a published starting price, not a personalized invoice or approved spending cap. No confirm_cost, upgrade, resource purchase, billing write or project transfer was performed.

Per-object CDN purge needs Pro+ and a server secret. A paid rehearsal would validate provider invalidation using a new synthetic-only cache fixture, exact-path purge receipts, unchanged warmed URLs/tokens, propagation waits, origin denial and positive broker controls. It must not use production documents or widen current Storage access. Free/local simulations can validate the plan but cannot stand in for provider purge. Do not upgrade merely to unblock scheduling: Pro does not supply the missing unattended identity contract.

Recommended order: finish the credential architecture review first; then present the exact isolated paid test scope and actual checkout estimate for approval if provider purge still needs a Pro rehearsal. Preserve E2AUTO.MY, current 14-day invitation policy, existing roles, and all outstanding acceptance gates.

Sources checked:
- https://supabase.com/docs/guides/auth/oauth-server/oauth-flows
- https://supabase.com/docs/guides/functions/schedule-functions
- https://supabase.com/docs/guides/functions/auth-headers
- https://supabase.com/docs/guides/storage/cdn/purge-cdn-cache
- https://supabase.com/pricing
- https://supabase.com/docs/guides/platform/billing-on-supabase

Run locally: `node --test supabase/proposals/cleanup-platform-auth/gate.test.mjs`.
Formal release and unattended cleanup remain NO-GO.
