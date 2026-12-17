---
task: "0662"
pass: 11
at: "2026-12-16T12:37:51.603Z"
agent: reviewer
cli: opencode
model: opencode-go/deepseek-v4.1-flash
branch: feat/authorized-serve-path
state: ok
tree_identity: "b227d9fa3:"
---
Repeated review classes: Earlier passes repeatedly flagged provider capability forwarding, effective-provider fallback, private-bucket checks, instance isolation, and expiry verification. Forwarding, fallback, and private-bucket checks are fixed on committed HEAD; instance isolation and expiry proof remain unresolved, matching the engineer report. A human should look at the recurring pattern of fixes landing partially while acceptance evidence is deferred to follow-up tasks.

## Verdict
needs some work — Expiry replay proof is only simulated, and default instance isolation remains optional.

## Relevance
still relevant — Cloud attachment reads still need per-request authorization, short-lived URLs, and enforced repository/instance isolation.

## Evidence
None applicable — server-only behavior change; the `src/ui-app` diff contains only auth tests. Handoff recorded `shots: skipped — visible change, no screenshots`, but no UI source changed.

## Bugs
- **Class: Instance isolation** — `src/core/storage/neon.ts` (`neonObjectKey`/`baseDiscriminator`) still derives instance identity from the optional `REPOOS_NEON_STORAGE_PREFIX`. With the default empty prefix, two instances sharing bucket, credentials, `REPOSITORY_ID`, and logical base path map to identical keys. The new cross-instance test only changes the prefix, leaving the default/empty case uncovered. (Previously review-6/7/8; engineer report confirms unresolved.)
- **Class: Expiry verification** — `src/core/storage/neon.test.ts` verifies replay with a local `replay()` timestamp check and recomputes the signature through the same `presignGet`. The test returns 403 from its own `if`, never from provider rejection, so it passes even if `X-Amz-Expires` is ignored or expired signatures are accepted. Human task #1369 remains inbox, not evidence. (Previously review-5/6/7/8/9; engineer report confirms unresolved.)

No further findings of this class were found after grepping: task/story/input attachment routes, `attachment-access.ts`, `attachment-reference.ts`/`input.ts` resolvers, `attachment-resilience.ts`, storage registry/fallback resolution, Neon key mapping/presign/private-bucket checks, `sigv4.ts`, auth store/session middleware, server auth middleware, docs, and tests.

## Edge cases
- Engineering report source commit `b227d9fa3` matches HEAD’s code tree (HEAD adds only review bookkeeping), but its generated summary lists unrelated base-tree files; its code claims above still hold.
- `docs/neon-object-storage.md` still says cross-repository/instance isolation is future slice 5 work.
- Malformed percent escapes in keys/prefixes throw in `signRequest`/`presignGet` decoding (caught by provider, rejecting the operation).

## Suggestions (non-blocking)
- Update the stale isolation sentence in `docs/neon-object-storage.md`.
- Add a route-level test asserting an authenticated cloud download returns 302 with a signed `Location`.
- Cover the empty-prefix instance case and consider redirects for legacy-key objects.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

