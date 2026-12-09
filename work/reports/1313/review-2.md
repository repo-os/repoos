---
task: "1313"
pass: 2
at: "2026-12-09T05:51:41.658Z"
agent: reviewer
cli: cursor
model: composer-2.5
branch: feat/cancel-stalled-check-does-nothing-during
state: ok
tree_identity: "119f5a3d0:"
---
## Verdict

`needs some work` — merge-gate `setCancel` always calls `finishCheck(null)` even when shutdown is unverified, so close-out can keep going after a failed cancel.

## Relevance

`still relevant` — main still lacked merge-gate cancel wiring; the flag/`rawCheck`/`setCancel` approach matches handoff once verification and `finishCheck` gating are correct.

## Evidence

None

## Bugs

- **Class: cancel-verification ordering** — `integration-orchestrator.ts` `checkHandle.setCancel` (~3643–3651): after awaiting `activeCheck` it always calls `finishCheck(null)` then returns `result === null || result.cancelled === true`. If the child exits `0` with `cancelled !== true` while cancel is requested (tail of a long step), the callback returns `false` (API: “could not verify”) but `finishCheck` already ran with `code === null` and set `checkHandleFinished`. The gate still sees a passing `checkRes`, later `finishCheck(checkRes.status)` is skipped (~3908), and validation can continue — opposite of “stop the close-out check”. Handoff’s `registerCancel` only finalizes after verified termination (~260–273).

No further findings of this class were found after grepping: `integration-orchestrator.ts` (`setCancel`, `finishCheck`, `checkHandleFinished`, `rawCheck`, `runGatePass`), `handoff.ts` `registerCancel`, `task-check.ts` `cancel`/`done`, `task-check-cancel.test.ts`, `routes/tasks.ts` cancel-check.

## Edge cases

Pass-1 issues (gap `finishCheck`, staleness `isCancelled`, fallback guards) look addressed. Scoped full-suite retry (~3867) still keys off `isCancelled(job.taskId)` only; `rawCheck` aborts quickly if `checkCancelRequested` is set. Engineering report targets `04abffb6`; HEAD is `119f5a3` — no fresh round-2 report.

## Suggestions

Call `finishCheck(null)` only when verification succeeds; on failure leave the run open for the gate path. Add an orchestrator-level cancel test (or exercise real `setCancel` without `done` inside the mock). No new bare `node`/`npm`/`npx` in the diff.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

