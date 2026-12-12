---
task: "1359"
pass: 7
at: "2026-12-12T06:48:06.641Z"
agent: reviewer
cli: github copilot
model: default
branch: feat/release-email-no-mid-word-headline-cuts-
state: ok
tree_identity: "22f969b0f:"
---
Repeated review classes: zero-length subject truncation, duplicate note headings, duplicate highlight copy, subject headline selection, subject fallback quality, and conventional-commit classification are fixed; a human should look at this recurring pattern.

## Relevance
still relevant — The base retains the old release-summary behavior this change addresses.

## Evidence
None — this changes generated email content, not an app screen.

## Bugs
- **Class: overlong-token summary fallback** — `src/server/release-email.ts:187,240,297`: a title longer than 63 characters with no whitespace is shortened to an empty name and dropped, so a release with that user-facing note is falsely summarized as “No user-facing changes.”
No further findings of this class were found after grepping: `src/server/release-email.ts` shortening call sites and summary/preview/send paths; `src/ui-app/tests/release-email.test.ts`; both release-note fixtures.

## Edge cases
The engineering report’s source commit matches the implementation. The supplied landing preflight reports only the task’s own work file conflicts; main’s uncommitted `repoos.toml` remains an external landing prerequisite.

## Suggestions (non-blocking)
Fixture tests do not directly assert word-boundary endings for the subject and TL;DR; add those assertions alongside a regression case for the overlong single-token title.

## Verdict
needs some work — An overlong single-token title can be lost and reported as no user-facing changes.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

