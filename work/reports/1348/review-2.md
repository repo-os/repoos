---
task: "1348"
pass: 2
at: "2026-12-11T08:57:32.461Z"
agent: reviewer
cli: github copilot
model: default
branch: feat/repoos-watch-needs-driver-wake-a-driving
state: ok
tree_identity: "428cf8064:"
---
## Verdict
needs some work — driver watch can hang on termination and exits on a recoverable snapshot 401.

## Relevance
still relevant — Main has no watch-mode implementation; this branch also addresses the stale close-out issue tracked by #1350.

## Evidence
None (no UI capture applies).

## Bugs
- **Class: watch-loop signal cancellation** — `src/commands/watch.ts`: SIGINT/SIGTERM only set `running = false`; both watch loops can remain blocked in `reader.read()` and reach `reader.cancel()` only after it returns. A background watcher may not stop cleanly.
- **Class: snapshot 401 reauthentication** — `src/commands/watch.ts`: a 401 during snapshot refresh is thrown instead of calling `api.reauthenticate()`. If authentication expires while the SSE connection remains open, the watcher exits; the SSE setup path already reauthenticates on 401.

No further findings of this class were found after grepping: `src/commands/watch.ts`, `src/cli/sse-client.ts`, `src/cli/repoos-api.ts`, `src/server/driver-brief.ts`, `src/core/driver-brief.ts`, `src/ui-app/tests/watch-driver.test.ts`, `src/ui-app/tests/driver-brief.test.ts`, `docs/board-events-contract.md`, `docs/driver-notes.md`, `user-docs/cli.md`.

## Edge cases
The round-1 engineering report predates reviewed HEAD `428cf8064`; I reviewed the current diff directly. The prior review’s four findings appear fixed.

## Suggestions
None found.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

