---
task: "1359"
pass: 2
at: "2026-12-12T03:43:55.896Z"
agent: reviewer
cli: github copilot
model: default
branch: feat/release-email-no-mid-word-headline-cuts-
state: ok
tree_identity: "43351d5c3:"
---
## Relevance
still relevant — Main still has the old release-summary behavior; this change addresses an unsolved problem.

## Evidence
None

## Bugs
- **Class: duplicate highlight copy** — `src/server/release-email.ts` uses the full sentence as both `name` and `detail` for unlabelled bullets, then prints both in HTML and text. This repeats points in the v0.5.101 fixture (“Shared Android emulators…” and “Docs brought up to date.”) and v0.5.102’s `fix(1352)` bullets. The regression tests don’t catch identical name/detail output.
No further findings of this class were found after grepping: `src/server/release-email.ts` highlight generation and HTML/text rendering, `src/ui-app/tests/release-email.test.ts`, and both historical fixtures.

## Edge cases
The round-2 report’s implementation files match the reviewed tree. The server preflight reports only the task’s own work file conflicts with main; close-out resolves it using main’s copy. The earlier CLI preview used the old control plane, so it doesn’t verify this branch’s CLI path.

## Suggestions
Add a regression assertion for identical highlight names and details in both historical fixtures.

## Verdict
needs some work — Highlights still repeat identical headline and detail text for fixture entries.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

