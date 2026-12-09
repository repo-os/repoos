---
task: "1325"
pass: 2
at: "2026-12-09T19:27:29.217Z"
agent: reviewer
cli: claude code
model: haiku
branch: feat/failed-close-out-state-is-confusing-stra
state: ok
tree_identity: "b692f5df3:6ae741e257"
---
## Verdict
`needs some work` — The fix logic looks correct, but the spec requires tests for the drawer and server states, and those are missing.

## Relevance
`still relevant` — On main the stray pill sits in the drawer action row and the card offers only Fix, and this branch changes both.

## Evidence
None. Shot evidence is stale (see Edge cases), which is not an evidence-only blocker here.

## Bugs
- **Class: acceptance-test coverage gap** — No test covers the drawer Retry (`TaskDrawer.vue` `:can-retry` / `@retry="moveToDone()"`), the gate pill moved below the action row, or the drawer's main-changed hint. No server test covers `failureMainSha` capture and readback (`integration-orchestrator.ts:1631`, `integration-job.ts:417`) or `mainChangedSinceFailure` in `getIntegrationJobs` (`routes/tasks.ts:4860`). Retry is tested only in `done-error-card.test.ts` and `task-card-review-verdict.test.ts`; `task-drawer-status-summary.test.ts` checks the badge text alone.

No further findings of this class were found after grepping: `src/ui-app/tests/*.test.ts` for `Retry Move to done`, `close-out-gate-hint`, `mainChangedSinceFailure`; `src/server` and `src/ui-app/src` for `failureMainSha`, `mainChangedSinceFailure`, `getIntegrationJobs`; the other `phase: "failed"` writers (`post-handoff-checkpoint-recovery.ts`, `attachment-migration.ts`), which do not write integration jobs.

## Edge cases
- `updateJob` (`integration-job.ts:617-618`) clears `failedAt` when a job leaves `failed`, but not `failureMainSha`. Latent: the client reads the flag only for failed-phase jobs and every failure rewrites it, so no wrong hint shows today.
- `failedAt` keeps the first failure time (`??=`), while `failureMainSha` takes the latest write. Only matters for repeated failed writes.
- Any main commit, including RepoOS bookkeeping, makes "main changed" true. That matches the spec's wording but will show often.
- Drawer Retry checks `landable`; the card checks `reviewReady` (which includes landable and a green verdict). Equivalent in practice, since landable requires a green verdict.
- Stale evidence: the shots are for tree `6ae741e257`, but HEAD is `be626d52d`. Round 2 changed `DoneErrorCard` markup and deleted the `.done-error-fix` CSS after capture, so the current card styling is unseen. No phone-width capture exists.
- Could not verify (environment): rendered layout at phone and desktop widths. I did not run the UI, per instructions. The server preflight reports no source-file merge conflict, which I relied on.
- No bare `node`, `npm` or `npx` in the added lines.

## Suggestions
- Declare a 375px drawer shot to show the action row wrapping.
- `getIntegrationJobs` now runs `git rev-parse` on every poll. Resolve main only when a failed job exists.

## Verdict
`needs some work` — Add the missing drawer and server tests the spec requires; the code itself looks sound.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

