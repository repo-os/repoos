---
task: "0665"
pass: 11
at: "2026-12-15T13:45:01.662Z"
agent: reviewer
cli: opencode
model: opencode-go/deepseek-v4.1-flash
branch: feat/lifecycle-deletion-retention-orphan-clea
state: ok
tree_identity: "fc270c603:"
---
Repeated review classes: earlier passes kept finding incomplete orphan cleanup, non-portable cloud object identity, destructive provider fallback, incomplete reference protection, and incomplete retention/recovery docs. The new sweep, stable repository ID, safe unavailable-cloud fallback, and reference-preserving deletion are now implemented and tested. However, stale/contradictory lifecycle documentation and a fallback bug in `neon.remove` remain; a human should look at this recurring pattern.

## Verdict
needs some work — stale contradictory lifecycle docs and `neon.remove` masking failed deletion.

## Relevance
still relevant — lifecycle behavior and docs remain incomplete on main.

## Evidence
None — no UI capture applies; `shots: skipped` is correct.

## Bugs
- **Class: stale/contradictory lifecycle documentation** — `user-docs/configuration.md` still says "There is no scheduled sweep or durable retry queue" and that Neon keys use the Git `origin` remote with a path-derived fallback, contradicting the new startup/six-hour sweep and required `REPOOS_NEON_STORAGE_REPOSITORY_ID`. `docs/attachment-lifecycle.md` similarly says the worktree resolver derives the key "from the shared Git origin" and calls the tests "same-origin" rather than repository-ID based. Also "Task references from other Markdown" overstates the implementation, which scans only task bodies.
- **Class: fallback masking deletion failure** — `src/core/storage/neon.ts` `remove()` catches a failed/non-2xx DELETE for the current key, then deletes legacy keys and sets `removed` from any 2xx. S3 DeleteObject returns 204 for absent keys, so the legacy delete reports success and `remove()` returns true even though the current object was not deleted, breaking the provider's false-on-failure contract.

No further findings of this class were found after grepping: Neon get/size/promoteLegacy/removeNamespace/list fallbacks, attachment deletion/cleanup callers, docs and user-docs claims, and lifecycle/Neon tests.

## Edge cases
`removeTaskAttachments` and `sweepRepositoryAttachmentOrphans` scan only other task bodies, not input or story Markdown, so a route reference there would still be corrupted. Migration's verified-record loop will report missing-legacy errors for verified records left by deleted tasks. The report source commit matches the implementation tree; its generated summary listing unrelated files does not match this branch diff.

## Suggestions (non-blocking)
Add an end-to-end resolver test from a real linked worktree; avoid spawning synchronous `git remote -v` for legacy discriminator lookup on every miss/sweep; clear the new sweep timer on server shutdown.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

