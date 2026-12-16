---
task: "0665"
pass: 13
at: "2026-12-15T15:31:49.555Z"
agent: reviewer
cli: opencode
model: opencode-go/deepseek-v4.1-flash
branch: feat/lifecycle-deletion-retention-orphan-clea
state: ok
tree_identity: "6dec9946a:"
---
Repeated review classes: earlier passes kept finding incomplete orphan cleanup, non-portable cloud object identity, destructive provider fallback, incomplete reference protection, stale/contradictory lifecycle docs, and fallback masking a delete failure. All are now fixed at HEAD: the scheduled/`repoos attachments sweep` inventory plus tests, repository-ID keys with clone/fork tests, a no-op cleanup when cloud is unavailable, route-reference preservation, aligned docs, and `remove()` returning only the current-key result with a test. A human should look at the recurring "code fixed, companion docs/tests left stale" pattern, which recurred through pass 12.

## Verdict
`good to go` — pass 12's doc contradictions and remove() failure-masking are fixed; only non-blocking gaps remain.

## Relevance
still relevant — lifecycle behavior is documented and tested on this branch and not yet on main.

## Evidence
None — no UI capture applies; `shots: skipped` is correct.

## Bugs
None found

No further findings of this class were found after grepping: Neon get/list/size/promoteLegacy/remove/removeNamespace/listNamespaces fallbacks, lifecycle and migration callers, server startup/deletion wiring, task/input routes, credential env registration, docs, user-docs, and lifecycle/Neon tests.

## Edge cases
- The startup/six-hour sweep and deletion path feed `index.getTasks()`; a task present on disk but not yet in the live index could be treated as an orphan. No test covers this.
- Newly required `REPOSITORY_NEON_STORAGE_REPOSITORY_ID` makes an existing Neon deployment unavailable until set (documented; no migration path).
- `removeTaskAttachments`/the sweep scan task bodies only; references in input/story Markdown are unprotected.
- Migration reports legacy "missing" for verified records whose parent was deleted.
- Report source `6dec994` matches the reviewed implementation; HEAD `0b050b7` is bookkeeping only. No bare `node`/`npm`/`npx` added.

## Suggestions (non-blocking)
- `neon.remove`'s comment still says only transport failures return false; a non-2xx status also does.
- `docs/attachment-lifecycle.md` says "Task references from other Markdown" but only task bodies are scanned; `user-docs/configuration.md` omits the remote-set legacy key that is implemented and tested.
- Add tests for a missing repository ID, local-only task deletion, and resolution from a real linked worktree.
- Prefer disk tasks over the live index for the periodic sweep, clear the sweep timer on shutdown, and avoid a synchronous `git remote -v` on every cloud miss.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

