---
task: "1313"
pass: 1
at: "2026-12-09T04:30:02.128Z"
agent: reviewer
cli: cursor
model: composer-2.5
branch: feat/cancel-stalled-check-does-nothing-during
state: ok
tree_identity: "f4b7fbb2f:"
---
## Verdict

`needs some work` — merge-gate `setCancel` can return success before `checkHandle.done` clears `run.running`, so the API often answers with a verification refusal after the child already stopped.

## Relevance

`still relevant` — close-out merge-gate still lacked a cancel handle on main; wiring `setCancel`/`rawCheck` is the right fix once the manager contract is satisfied.

## Evidence

None

## Bugs

- **Class: cancel-verification ordering** — `integration-orchestrator.ts` `checkHandle.setCancel` (~3637): it awaits `activeCheck` and returns `result.cancelled === true` without calling `checkHandle.done(null)`. `TaskCheckManager.cancel` (`task-check.ts` ~290) requires `run.running === false` before returning `ok: true` (see `task-check-history.test.ts` ~118 and `task-check-cancel.test.ts`, which call `done(null)` inside the callback). The cancel HTTP handler therefore often returns 409 “could not verify” even when the process group was killed — the original “nothing happened” symptom can persist as a refusal.

- **Class: cancel-verification ordering** — same `setCancel` branch `if (!running) return true` (~3640): with `checkCancelRequested` set but no in-flight `rawCheck` promise (gap between fallback/spawn attempts or during staleness recovery), the callback returns `true` while the merge-gate run is still `running`, producing the same refusal without waiting for terminal `done`.

- **Class: cancel predicate gap** — staleness recovery `runProcess("bun", ["run", "build"], …)` (~3771) uses `isCancelled: () => this.isCancelled(job.taskId)` only, not `checkCancelRequested`, so cancel-check during that build does not stop the child; combined with the early `return true` above, the API can refuse while work continues until the next `rawCheck` guard.

No further findings of this class were found after grepping: `integration-orchestrator.ts` (all `checkHandle?.done`, `rawCheck`, `runGatePass`, `runProcess` in validateCandidate), `task-check.ts` `cancel`, `handoff.ts` `registerCancel`, `routes/tasks.ts` cancel-check, `task-check-cancel.test.ts`, `task-check-history.test.ts`.

## Edge cases

Microtask ordering between `setCancel` and `rawCheck` resuming can make cancellation appear flaky. Scoped full-suite retry uses `rawCheck` and inherits the pre-spawn guard once the flag is set.

## Suggestions

Have `setCancel` call `checkHandle.done(null)` when shutdown is verified (or when cancelling with no active process after setting the flag). Extend the staleness `bun run build` `isCancelled` predicate. Prefer a test that mirrors production `setCancel` without calling `done` inside the mock unless asserting the orchestrator does.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

