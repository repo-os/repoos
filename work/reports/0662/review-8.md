---
task: "0662"
pass: 8
at: "2026-12-15T16:47:33.526Z"
agent: reviewer
cli: opencode
model: opencode-go/deepseek-v4.1-flash
branch: feat/authorized-serve-path
state: ok
tree_identity: "fcd923f7c:"
---
## Verdict
needs some work — Short-lived URLs never issued; instance isolation, expiry proof, and fallback gate remain missing.

## Relevance
still relevant — Cloud attachment reads still need per-request authz, short-lived URLs, and repository/instance isolation.

## Evidence
None — server-only change; ui-app diff is tests only, so no UI capture applies.

## Bugs
- **Class: Provider capability forwarding** — `src/core/attachment-resilience.ts` (`createResilientAttachmentProvider`) does not forward `temporaryUrl`, yet `src/core/attachment-reference.ts` and `src/core/input.ts` resolve through that wrapper. `taskAttachmentTemporaryUrl` and `inputAttachmentTemporaryUrl` therefore always return `null`; task, story, and input routes never issue a 302 or short-lived URL, and the provider's presign/private-bucket checks are dead in production. No route test exercises a redirect.
- **Class: Instance isolation** — `src/core/storage/neon.ts` (`neonObjectKey`) still relies on the optional `prefix` plus a hash of the absolute base directory. Two instances sharing bucket, credentials, and the default empty prefix at the same absolute path map to the same keys. The new cross-instance test only changes the prefix, leaving the default/empty case uncovered. (Prior review-6/7 finding, not fixed.)
- **Class: Expiry verification** — `src/core/storage/neon.test.ts` verifies replay with a local `replay()` timestamp check instead of provider rejection. The test passes even if provider-side expiry is broken, so it does not prove replay after expiry fails. (Prior review-6/7 finding, not fixed.)
- **Class: Fallback handling** — `src/server/attachment-access.ts` checks raw `config.storage?.provider !== "neon"` instead of the effective provider. When Neon is configured but unavailable (missing credentials), registry resolution falls back to local, yet auth-disabled servers return 401 for all local attachments, breaking the local-unchanged contract. (Prior review-7 finding, not fixed.)

No further findings of this class were found after grepping: task/story/input attachment routes, attachment-reference and input resolvers, resilience wrapper, registry/fallback resolution, Neon key mapping/presign/private checks, SigV4 signer, auth store/session middleware, and related tests.

## Edge cases
- Engineering report source commit `f82fdcce2` (tree `c0ceef6`) does not match reviewed HEAD `e3380d095`; no current-round report exists, so its claims are not evidence.
- `signRequest`/`presignGet` call `decodeURIComponent` on pathnames; malformed `%` in a key or prefix rejects the request (caught in provider).
- `docs/neon-object-storage.md` still says cross-repository/instance isolation is unimplemented slice 5 work despite this branch.

## Suggestions (non-blocking)
- Add a route test asserting an authenticated cloud download returns 302 with a presigned `Location`, and a wrapper test that `temporaryUrl` is forwarded.
- Update the isolation wording in `docs/neon-object-storage.md` once the key layout is final.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

