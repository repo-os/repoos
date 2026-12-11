---
task: "1352"
pass: 1
at: "2026-12-11T14:09:53.520Z"
agent: reviewer
cli: github copilot
model: default
branch: feat/driver-alerts-do-not-repeat-already-seen
state: ok
tree_identity: "d9189fd74:"
---
## Relevance
still relevant — #1348 and #1351 landed, but cross-run deduplication and retry alerts remain this task’s scope.

## Evidence
The engineering report’s source commit (`f660e36`) matches the implementation; later commits are task/report bookkeeping. UI captures were correctly skipped for this CLI/docs change.

## Bugs
- **Class: recurrence identity** — `src/commands/watch.ts` identifies standalone `crashedEngineers` alerts by `task.at` (task update time), not the engineer-session occurrence. Retrying an already-active task need not update that time, so a second crash can be suppressed across runs. The needs-input path uses session timestamps, but this crash path bypasses them; the retry test only covers a needs-input task.
- **Class: persistence error handling** — In `src/commands/watch.ts`, state-write/rename errors are caught as transient stream errors after the alert has already printed. If persistence keeps failing, the loop can print the same alert repeatedly and `--once` may never exit, without surfacing the write failure.
No further findings of this class were found after grepping: `src/commands/watch.ts`, `src/server/driver-brief.ts`, `src/core/driver-brief.ts`, `src/core/db.ts`, `src/ui-app/tests/watch-driver.test.ts`, `src/cli/help.ts`, `user-docs/cli.md`, `docs/board-events-contract.md`.

## Edge cases
Restart suppression, `--all`, resolution and recurrence, needs-input details/types, and quiet-engineer recommendation handling are covered or directly reflected in the code. No new bare `node`, `npm`, or `npx` invocation found.

## Suggestions
None found

## Verdict
needs some work — standalone crash retries can be suppressed, and failed state writes can cause repeated alerts.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

