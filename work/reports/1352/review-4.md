---
task: "1352"
pass: 4
at: "2026-12-11T17:37:59.375Z"
agent: reviewer
cli: github copilot
model: default
branch: feat/driver-alerts-do-not-repeat-already-seen
state: ok
tree_identity: "25273a979:"
---
## Verdict
needs some work — a landable condition can recur on the same commit and stay suppressed.

## Relevance
still relevant — #1348 and #1351 landed, but cross-run alert deduplication remains this task’s scope.

## Evidence
The engineering report’s source commit matches its reported tree; later changes are task/report bookkeeping. No UI captures apply.

## Bugs
- **Class: recurrence identity** — `src/commands/watch.ts` uses `lockSha` as a landable alert’s occurrence ID. If a task leaves review and later becomes landable again without a new commit, the same lock SHA suppresses the recurrence across runs, contrary to the resolve-and-recur requirement. The recurrence test only checks a changed SHA.
No further findings of this class were found after grepping: `src/commands/watch.ts`, `src/server/driver-brief.ts`, `src/core/driver-brief.ts`, `src/core/landable.ts`, `src/ui-app/tests/watch-driver.test.ts`, `src/ui-app/tests/driver-brief.test.ts`, `docs/board-events-contract.md`, `user-docs/cli.md`.

## Edge cases
Earlier findings appear fixed: crash retries use session identity, state-write failures surface, startup errors are caught, and driver notes no longer suggest restarting quiet live engineers. The server reports only the task’s own work file conflicts with base; close-out resolves it from main.

## Suggestions
None found

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

