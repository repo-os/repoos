---
task: "0665"
pass: 12
at: "2026-12-15T13:48:27.917Z"
agent: reviewer
cli: opencode
model: opencode-go/deepseek-v4.1-flash
branch: feat/lifecycle-deletion-retention-orphan-clea
state: ok
tree_identity: "fc270c603:"
---
Repeated review classes: earlier passes kept finding incomplete orphan cleanup, non-portable cloud identity, destructive provider fallback, incomplete reference protection, and stale lifecycle documentation. Orphan sweep, stable repository ID, safe fallback, and reference preservation are implemented, but pass 11's two findings — contradictory lifecycle docs and `neon.remove` masking failed deletion — are unchanged at HEAD (`3c4db61` only adds the pass-11 report). A human should look at this recurring "fix code, leave docs/fallback tests stale" pattern.

## Verdict
needs some work — pass 11's contradictory lifecycle docs and `neon.remove` failure-masking are still unfixed.

## Relevance
still relevant — deletion, retention, portability, and orphan recovery remain incomplete on main.

## Evidence
None — no UI capture applies; `shots: skipped` is correct.

## Bugs
- **Class: stale/contradictory lifecycle documentation** — `user-docs/configuration.md` still states "There is no scheduled sweep or durable retry queue" and describes Neon keys as derived from the Git `origin` remote with a path fallback ("Repositories without an origin use a path-derived fallback and are not portable"), contradicting the startup/six-hour sweep and required `REPOOS_NEON_STORAGE_REPOSITORY_ID`. `docs/attachment-lifecycle.md` says "Neon derives the same key from the shared Git origin and logical base" and its Evidence section calls the test "same-origin clone/worktree key stability", both contradicting the repository-ID key implementation in the same doc.
- **Class: fallback masking deletion failure** — `src/core/storage/neon.ts` `remove()` catches/ignores a failed or non-2xx DELETE for the current key, then loops legacy keys and sets `removed ||= res.status >= 200 && res.status < 300`. S3 DeleteObject answers 204 for absent keys, so a legacy delete reports success and `remove()` returns `true` even when the current object's deletion failed, violating the provider's false-on-failure contract.

No further findings of this class were found after grepping: Neon get/size/promoteLegacy/removeNamespace/list fallbacks, attachment cleanup callers, docs and user-docs lifecycle claims, and lifecycle/Neon tests.

## Edge cases
The report source commit `419ffd1` matches the reviewed tree apart from bookkeeping, but its generated summary lists unrelated files not in `main...HEAD`. `removeTaskAttachments` scans only task bodies, not input/story Markdown. Upgrade path: existing Neon deployments now require `REPOOS_NEON_STORAGE_REPOSITORY_ID` or the provider becomes unavailable; documented, but worth noting.

## Suggestions (non-blocking)
Add a Neon test asserting `remove()` returns false when both current and legacy DELETEs fail; clear the sweep timer on server shutdown; scan input/story Markdown for protecting references.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

