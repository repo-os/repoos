---
task: "1352"
pass: 3
at: "2026-12-11T15:03:07.913Z"
agent: reviewer
cli: github copilot
model: default
branch: feat/driver-alerts-do-not-repeat-already-seen
state: ok
tree_identity: "c46f6e302:"
---
## Verdict
needs some work — repeated same-reason failures can still be suppressed, and driver notes describe alerts the watch no longer emits.

## Relevance
still relevant — #1351 landed, but cross-run deduplication and accurate driver alerts remain unsolved.

## Evidence
None

## Bugs
- **Class: recurrence identity** — `src/commands/watch.ts` falls back to `cause` for `close-out-failed`, `landable`, and `start` identities. A retried close-out that fails with the same reason is suppressed; same-cause conditions that resolve and recur while the watcher is stopped are also indistinguishable. `BriefCloseOutJob.failedAt` is available but discarded when building the alert.
- **Class: driver documentation drift** — `docs/driver-notes.md` says the watch reports stalled engineers, but the implementation now deliberately leaves live silent engineers to the watchdog. Drivers following this guidance may repeat the false restart alerts this task aims to prevent.
No further findings of this class were found after grepping: `src/commands/watch.ts`, `src/core/driver-brief.ts`, `src/server/driver-brief.ts`, `src/ui-app/tests/watch-driver.test.ts`, `docs/driver-notes.md`, `docs/board-events-contract.md`, `user-docs/cli.md`, `src/cli/help.ts`.

## Edge cases
Earlier findings for standalone crash retries, persistence errors, and startup rejection appear fixed. No UI captures apply; no new bare `node`, `npm`, or `npx` invocation found.

## Suggestions
None found

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

