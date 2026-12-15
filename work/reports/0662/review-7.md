---
task: "0662"
pass: 7
at: "2026-12-15T15:04:53.455Z"
agent: reviewer
cli: opencode
model: opencode-go/deepseek-v4.1-flash
branch: feat/authorized-serve-path
state: ok
tree_identity: "fcd923f7c:"
---
## Verdict
needs some work — Provider wrapper drops temporaryUrl; instance isolation and expiry-replay proof still missing.

## Relevance
still relevant — Cloud attachment reads still need per-request authz, short-lived URLs, and isolation.

## Evidence
None — server-only change; ui-app diff is tests only, so no UI capture applies.

## Bugs
- **Class: Provider capability forwarding** — `src/core/attachment-resilience.ts` (`createResilientAttachmentProvider`) wraps the Neon provider but never forwards optional `temporaryUrl`. `taskAttachmentStore()` and `attachments()` both use this wrapper, so `taskAttachmentTemporaryUrl` and `inputAttachmentTemporaryUrl` always return `null`; task, story and input cloud downloads fall back to direct bytes and no short-lived URL is ever issued. No route test exercises a 302 redirect.
- **Class: Instance isolation** — `src/core/storage/neon.ts` (`neonObjectKey`) still makes instance identity the optional `prefix` plus a hash of the absolute base directory. Two instances sharing bucket, credentials, prefix and base path collide; the new cross-instance test only changes the prefix, so it does not cover the default/empty-prefix case. (Prior review-6 finding, not fixed.)
- **Class: Expiry verification** — `src/core/storage/neon.test.ts` still tests replay with a local `replay()` timestamp check instead of provider rejection; it remains a simulation of expiry, not proof that replay fails. (Prior review-6 finding, not fixed; human task #1369 remains inbox.)
- **Class: Fallback handling** — `src/server/attachment-access.ts` checks raw `config.storage?.provider === "neon"` instead of the effective provider. When Neon is configured but unavailable (missing credentials), registry resolution falls back to local per #0659, yet auth-disabled servers return 401 for all local attachments, breaking the local-unchanged contract.
No further findings of this class were found after grepping: task/story/input attachment routes, attachment-reference and input resolvers, storage registry/resilience wrapper, Neon provider key mapping/presign/private checks, SigV4 signer, auth store/session middleware, and related tests.

## Edge cases
- Engineering report source commit `f82fdcce2` does not match reviewed HEAD `914212137`; its rationale is not evidence for this diff.
- `signRequest`/`presignGet` now call `decodeURIComponent` on pathnames; malformed `%` in a key or prefix can throw (caught in provider, but rejects the request).
- Cross-repo negative test uses local roots only; Neon references at the same absolute path on two machines still collide without a required prefix/repo identity.

## Suggestions
- Add a route test asserting an authenticated cloud download returns 302 with a presigned `Location`, plus a wrapper test that `temporaryUrl` is forwarded.
- Update `docs/neon-object-storage.md` isolation wording once instance/repo identity is enforced.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

