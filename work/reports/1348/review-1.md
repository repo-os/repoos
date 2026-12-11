---
task: "1348"
pass: 1
at: "2026-12-11T08:27:55.087Z"
agent: reviewer
cli: github copilot
model: default
branch: feat/repoos-watch-needs-driver-wake-a-driving
state: ok
tree_identity: "e0afc455b:"
---
## Relevance
still relevant — The base branch does not contain this watch mode; nearby tasks #1349 and #1350 do not solve it.

## Evidence
Engineering report source matches the reviewed implementation tree. No UI capture applies. `None`

## Bugs
- **Class: crashed-engineer detection** — `src/commands/watch.ts` only emits stalled and needs-input recommendations. A crash that leaves a task active without `needsInput` produces no wake-up, even though `agent.exited` triggers a refresh. The tests omit this trigger, and the docs omit it too.
- **Class: stale failed-close-out filtering** — `driverItems` emits every `brief.failedCloseOuts` entry. `src/server/driver-brief.ts` derives these from all jobs without excluding done/archived tasks or failures superseded by a later successful close-out, so resolved failures can keep waking the driver.
- **Class: snapshot-refresh recovery** — `runDriverWatchLoop` does not catch errors from `driverItems` (`/api/driver/brief` or landability requests). A transient API failure therefore exits the watch instead of reconnecting, leaving the background driver unwatched.
- **Class: CLI help metadata** — `src/cli/help.ts` lists `--needs-driver` and `--once` in usage but omits both from the `flags:` summary.

No further findings of this class were found after grepping: `src/server/driver-brief.ts`, `src/core/driver-brief.ts`, `src/server/integration-job.ts`, `src/core/engineer-crash-recovery.ts`, `src/server/agents.ts`, `src/server/board-events.ts`, `src/core/task-selection.ts`, `src/ui-app/tests/watch-driver.test.ts`, `src/cli/help.ts`, and the touched docs.

## Edge cases
None found

## Suggestions
None found

## Verdict
needs some work — Crashes can go unreported, stale failures can repeat, and transient refresh errors stop the watcher.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

