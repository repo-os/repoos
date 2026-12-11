---
task: "1351"
pass: 1
at: "2026-12-11T12:48:28.056Z"
agent: reviewer
cli: github copilot
model: default
branch: feat/driver-alerts-and-brief-report-needs-inp
state: ok
tree_identity: "97e6d01c3:"
---
## Relevance
still relevant — #1348 is landed, and the base branch still has the needs-input alert logic this change addresses.

## Evidence
None

## Bugs
- **Class: stale needs-input projection** — `src/core/driver-brief.ts` clears a done task’s `cause`, but still copies its `needsInputReason` into `tasksByStatus`. Since `repoos driver brief --json` serializes the full brief, completed tasks still expose a needs-input reason. Omit the reason for done tasks and cover the built brief’s serialized task entry in a test.
No further findings of this class were found after grepping: `src/core/driver-brief.ts`, `src/commands/driver.ts`, `src/commands/watch.ts`, both touched driver/watch test files, and the touched docs.

## Edge cases
The engineering report’s source commit matches the implementation commit; later commits are task/report bookkeeping. Expired holds remain actionable, while active holds are excluded.

## Suggestions
None found

## Verdict
needs some work — `repoos driver brief --json` still exposes stale needs-input data for done tasks.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

