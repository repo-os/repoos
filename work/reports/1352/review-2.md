---
task: "1352"
pass: 2
at: "2026-12-11T14:32:36.553Z"
agent: reviewer
cli: github copilot
model: default
branch: feat/driver-alerts-do-not-repeat-already-seen
state: ok
tree_identity: "77d4b7081:"
---
## Verdict
needs some work — the initial driver-brief request can reject outside the command’s error handler.

## Relevance
still relevant — #1348 and #1351 address earlier alert issues, but cross-run deduplication and retry alerts remain this task’s scope.

## Evidence
None

## Bugs
- **Class: startup rejection handling** — `src/commands/watch.ts:285` fetches the driver brief before the `try` block. `requestOk` can reject on an HTTP error, including expired authentication; `src/cli/index.ts:450` attaches no rejection handler, so the CLI can fail with an unhandled rejection instead of reporting the error and exiting cleanly.
No further findings of this class were found after grepping: `src/commands/watch.ts`, `src/cli/index.ts`, `src/cli/repoos-api.ts`, `src/commands/driver.ts`.

## Edge cases
The prior recurrence-identity and persistence-error findings appear fixed: crash alerts use session IDs, and state-write failures propagate. Tests cover restart suppression, recurrence, detail text, standalone crash retries, and persistence failures. The quiet-live-engineer alert is also excluded. No new bare `node`, `npm`, or `npx` invocation found.

## Suggestions
Add `--all` to the watch command’s short flags list in `src/cli/help.ts`.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

