---
task: "1352"
pass: 5
at: "2026-12-11T18:11:42.964Z"
agent: reviewer
cli: github copilot
model: default
branch: feat/driver-alerts-do-not-repeat-already-seen
state: ok
tree_identity: "f56d57ad3:"
---
## Relevance
still relevant — the base has the earlier driver-watch work, but not cross-run alert deduplication.

## Evidence
None; this CLI/docs change has no applicable UI captures.

## Bugs
- **Class: needs-input detail propagation** — `src/server/driver-brief.ts` and `src/core/driver-brief.ts` omit `Task.questions` from the brief, while `src/commands/watch.ts` builds the alert only from `needsInputReason` and `needsInputDetail`. An actionable task with a blocking question but no detail therefore prints no question, contrary to the acceptance criterion.
No further findings of this class were found after grepping: `src/server/driver-brief.ts`, `src/core/driver-brief.ts`, `src/commands/watch.ts`, `src/core/types.ts`, `src/core/task.ts`, `src/server/built-in-agents.ts`, `src/server/task-underspecified-flag.ts`, `src/server/write.ts`, `src/ui-app/tests/watch-driver.test.ts`, `user-docs/cli.md`, `docs/board-events-contract.md`.

## Edge cases
Restart suppression, recurrence identities, crash retries, state-write failures, quiet live engineers, `--all`, and startup error handling were checked. The engineering report is stale (source commit `2467854` does not match reviewed HEAD `f56d57a`); no current-round report was present. `git merge-tree` found a conflict only in this task’s own work file; no source-file conflicts.

## Suggestions
None found

## Verdict
needs some work — question-based needs-input alerts omit the blocking question detail.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

