---
task: "1359"
pass: 4
at: "2026-12-12T04:30:54.509Z"
agent: reviewer
cli: github copilot
model: default
branch: feat/release-email-no-mid-word-headline-cuts-
state: ok
tree_identity: "7f1bf8eb0:"
---
## Relevance
still relevant — Main still has the old release-summary behavior this change addresses.

## Evidence
None (no in-app screen capture applies; handoff recorded no matching capture target).

## Bugs
- **Class: subject fallback quality** — `src/server/release-email.ts`: when v0.5.102’s `fix(1352): needs-input alerts carry blocking questions` headline exceeds the subject budget, the colon fallback produces `fix(1352)`, not a useful summary. Prefer the descriptive phrase after the commit prefix or omit the headline. The fixture tests check only that the subject excludes merge/WIP noise, not that this fallback is meaningful.
No further findings of this class were found after grepping: subject construction, send/preview callers, `src/server/routes/release.ts`, `src/commands/release.ts`, and release-email tests and fixtures.

## Edge cases
The supplied engineering report is stale: its source is `8d47161f`, while reviewed HEAD is `7f1bf8e`; it does not cover the current change. Landing preflight reports only the task-file conflict, resolved from main at close-out.

## Suggestions
None

## Verdict
needs some work — The v0.5.102 subject fallback exposes commit metadata instead of summarizing the change.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

