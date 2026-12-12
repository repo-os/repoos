---
task: "1359"
pass: 3
at: "2026-12-12T03:58:03.180Z"
agent: reviewer
cli: github copilot
model: default
branch: feat/release-email-no-mid-word-headline-cuts-
state: ok
tree_identity: "8d47161f2:"
---
## Relevance
still relevant — Main still has the release-summary behavior this task fixes.

## Evidence
None

## Bugs
- **Class: subject headline selection** — `src/server/release-email.ts` truncates an overlong top headline for the subject instead of using it only when it fits whole and otherwise choosing a shorter subject. The regression test in `src/ui-app/tests/release-email.test.ts` expects the subject to end in an ellipsis, cementing behavior contrary to that acceptance criterion.
No further findings of this class were found after grepping: `src/server/release-email.ts` subject construction and preview/send callers, `src/server/routes/release.ts`, `src/commands/release.ts`, and `src/ui-app/tests/release-email.test.ts`.

## Edge cases
None found

## Suggestions
None

## Verdict
needs some work — The subject still truncates the top headline rather than selecting a shorter subject.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

