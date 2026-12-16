---
task: "0662"
pass: 12
at: "2026-12-16T13:07:51.395Z"
agent: reviewer
cli: opencode
model: opencode-go/deepseek-v4.1-flash
branch: feat/authorized-serve-path
state: ok
tree_identity: "800763542:"
---
Repeated review classes: Earlier passes repeatedly flagged provider capability forwarding, effective-provider fallback, private-bucket checks, instance isolation, and expiry proof. Forwarding, fallback, live authz, private-bucket checks, and repository-ID keying are now fixed on committed HEAD; default/empty-prefix instance isolation and real expiry proof remain unresolved. A human should look at the recurring pattern of security acceptance evidence being deferred while test additions are labeled as fixes.

## Verdict
needs some work — Default-instance isolation is still unenforced, and expiry replay proof remains self-simulated.

## Relevance
still relevant — Cloud attachment reads still need live per-request authz, short-lived URLs, and enforced repository/instance isolation.

## Evidence
None — server-only behavior; the `src/ui-app` diff only changes auth tests, so no UI capture applies.

## Bugs
- **Class: Instance isolation** — `src/core/storage/neon.ts` (`neonObjectKey`/`baseDiscriminator`) still derives instance identity only from the optional `REPOOS_NEON_STORAGE_PREFIX`. With the default empty prefix, two instances sharing bucket, credentials, `REPOSITORY_ID`, and base path map to identical keys. The new `neon.test.ts` case titled "keeps instances apart by repository ID" varies `repositoryId`, which tests repository isolation, not two instances of the same repository; the existing cross-instance test only changes `prefix`, leaving the default case uncovered. (Previously review-6/7/8/9/10/11; engineer report confirms unresolved.)
- **Class: Expiry verification** — `src/core/storage/neon.test.ts` verifies replay with a local `replay()` timestamp check and recomputes the signature through the same `presignGet`. The test returns 403 from its own `if`, not from provider rejection, so it passes even if `X-Amz-Expires` were ignored or expired signatures were accepted. Human task #1369 remains inbox and is not task evidence. (Previously review-5/6/7/8/9/10/11; engineer report confirms unresolved.)

No further findings of this class were found after grepping: task/story/input attachment routes, `attachment-access.ts`, `attachment-reference.ts`/`input.ts` resolvers, `attachment-resilience.ts`, storage registry/fallback resolution, Neon key mapping/presign/private-bucket checks, `sigv4.ts`, auth store/session middleware, server auth middleware, docs, and tests.

## Edge cases
- Engineering report source commit `b227d9fa3` does not match reviewed HEAD `800763542`: HEAD adds test-only commit `e923c3882` and review bookkeeping, so the stale report's rationale is not evidence for this test.
- `docs/neon-object-storage.md` still describes `prefix` as instance isolation without saying the default empty prefix provides none.
- `getStoryScreenshot` does not decode `params.param2` before `temporaryAttachmentUrl`; local reads still decode, so cloud redirects are skipped for percent-encoded names.

## Suggestions (non-blocking)
- Add a committed route-level test asserting an authenticated cloud download returns 302 with a signed `Location`.
- Cover the empty-prefix same-repository-id instance case with a required instance discriminator, or document a mandatory prefix.
- Update the stale isolation sentence in `docs/neon-object-storage.md`.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

