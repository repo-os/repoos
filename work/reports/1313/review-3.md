---
task: "1313"
pass: 3
at: "2026-12-09T06:06:48.779Z"
agent: reviewer
cli: cursor
model: composer-2.5
branch: feat/cancel-stalled-check-does-nothing-during
state: ok
tree_identity: "6f3485b8a:"
---
## Verdict

`needs some work` — after a passing `runGatePass`, cancel with no in-flight process can record success while the gate still treats `checkRes` as green.

## Relevance

`still relevant` — main still lacked merge-gate cancel wiring; the `setCancel` / `rawCheck` / fallback-guard approach is correct once post-pass gate control flow respects `checkCancelRequested`.

## Evidence

None

## Bugs

- **Class: cancel predicate gap** — `integration-orchestrator.ts` ~3854–3913: after `runGatePass` returns, only `checkRes.cancelled` is checked (3854, 3904), not `checkCancelRequested`. Scoped full-suite retry (~3872–3876) keys off `isCancelled(job.taskId)` only, unlike fallback branches inside `runGatePass` (~3816–3838). When cancel arrives with no `activeCheck` (gap after the child exits but before `finishCheck`), `setCancel` sets the flag, calls `finishCheck(null)`, returns `true` (API records cancel), yet the gate can reach `finishCheck(checkRes.status)` (~3913) with `checkRes.status === 0` and continue validation — opposite of “stop the close-out check, leave task in review.”

- **Class: cancel-verification ordering** — same `setCancel` (~3650–3651): `finishCheck(null)` runs unconditionally before the boolean return. Combined with the missing post-pass predicate above, cancel can terminalize the visible merge-gate run while the orchestrator still consumes an uncancelled success result (pass 2’s `rawCheck` overlay fixed in-pass races only).

No further findings of this class were found after grepping: `integration-orchestrator.ts` (`setCancel`, `finishCheck`, `checkCancelRequested`, `runGatePass`, post-`withStageHeartbeat` gate paths ~3848–3915), `handoff.ts` `registerCancel`, `task-check.ts` `cancel`, `routes/tasks.ts` cancel-check, `task-check-cancel.test.ts`, diff for bare `node`/`npm`/`npx`.

## Edge cases

Pass 1/2 `rawCheck` overlay, recovery `isCancelled`, and fallback guards look addressed. Recovery `activeCheck` can still yield API “could not verify” while the gate aborts via `checkCancelRequested` (refusal is acceptable). Engineering report SHA `6f3485b` vs HEAD `0d1487d` is docs-only.

## Suggestions

Add `checkCancelRequested` to the post-`runGatePass` abort checks and scoped-retry entry (mirror ~3769). Extend coverage to assert the orchestrator `setCancel` path (not only `done` inside the test mock).

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

