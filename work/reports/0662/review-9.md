---
task: "0662"
pass: 9
at: "2026-12-16T11:37:44.516Z"
agent: reviewer
cli: opencode
model: opencode-go/deepseek-v4.1-flash
branch: feat/authorized-serve-path
state: ok
tree_identity: "7a4b2e8c9:"
---
Repeated review classes: Earlier passes repeatedly flagged provider capability forwarding, fallback handling, instance isolation, and simulated expiry proof. Forwarding and fallback are fixed only in uncommitted worktree files, not on HEAD; instance isolation remains tied to optional config, and the expiry test still simulates provider rejection. A human should look at the recurring pattern of fixes landing in the working tree or as partial checks rather than in the committed branch.

## Verdict
needs some work — Fixes are uncommitted; instance isolation and real expiry-replay proof remain missing.

## Relevance
still relevant — Cloud attachment reads still require per-request authorization, short-lived URLs, and repository/instance isolation.

## Evidence
None — server-only behavior; the ui-app diff is tests only, so no UI capture applies.

## Bugs
- **Class: Landing state** — landing preflight reports worktree clean FAIL: `src/core/attachment-resilience.ts`, `src/core/attachment-resilience.test.ts`, `src/server/attachment-access.ts`, and `src/server/attachment-access.test.ts` are uncommitted. The branch as reviewed (HEAD `7a4b2e8c9`) does not include those fixes or tests.
- **Class: Provider capability forwarding** — on HEAD `createResilientAttachmentProvider` does not forward `temporaryUrl`, so `taskAttachmentTemporaryUrl`/`inputAttachmentTemporaryUrl` return `null` and task, story, and input routes never issue a 302 or presigned URL. The uncommitted wrapper fix and test must be committed. (Previously review-7/8.)
- **Class: Fallback handling** — on HEAD `authorizeAttachmentRequest` checks raw `config.storage?.provider !== "neon"`; when Neon is configured but has no credentials it falls back to local, yet auth-disabled servers return 401 for local attachments. The uncommitted effective-provider fix and test must be committed. (Previously review-7/8.)
- **Class: Instance isolation** — `neonObjectKey` still derives instance identity from the optional `prefix` plus a hash of the absolute base path. Two instances sharing bucket, credentials, absolute path, and default empty prefix map to identical keys. The cross-instance test only changes the prefix; no required instance identity exists. (Previously review-6/7/8.)
- **Class: Expiry verification** — `src/core/storage/neon.test.ts` still verifies replay with a local `replay()` timestamp check instead of provider rejection; it passes even if provider-side expiry were broken. (Previously review-5/6/7/8.)

No further findings of this class were found after grepping: task/story/input attachment routes, `attachment-reference.ts` and `input.ts` resolvers, `attachment-resilience.ts`, storage registry/fallback resolution, Neon key mapping/presign/private checks, `sigv4.ts`, auth store/session middleware, related tests, and `docs/neon-object-storage.md`.

## Edge cases
- Engineering report source commit `f82fdcce2` does not match reviewed HEAD `7a4b2e8c9`; its claims are not evidence for this diff.
- `signRequest`/`presignGet` call `decodeURIComponent` on pathnames; a key or prefix containing malformed `%` throws (caught by the provider, rejecting the operation).
- Uncommitted `attachment-access.ts` resolves availability against `work/` for input/story paths too; harmless today because provider availability is base-independent, but easy to mistarget later.

## Suggestions (non-blocking)
- Commit the four modified files, then rerun the scoped check.
- Add a committed route test asserting an authenticated cloud download returns 302 with a presigned `Location`.
- Update `docs/neon-object-storage.md` isolation wording once required instance identity exists.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

