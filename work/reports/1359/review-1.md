---
task: "1359"
pass: 1
at: "2026-12-12T03:32:05.732Z"
agent: reviewer
cli: github copilot
model: default
branch: feat/release-email-no-mid-word-headline-cuts-
state: ok
tree_identity: "96656025b:"
---
## Verdict
needs some work — zero-budget subject truncation can cut mid-word, and duplicate headings remain in full notes.

## Relevance
still relevant — the base branch still has the release-email behavior this task addresses.

## Evidence
No handoff shots apply. The live CLI preview used the older control plane, so branch-specific CLI output was not verified; the tests exercise fixture rendering.

## Bugs
- **Class: zero-length subject truncation** — `src/server/release-email.ts`: when the subject base leaves a zero-character headline budget, `shortenPhrase(..., 0)` uses `slice(0, -1)`, which can emit a mid-word fragment instead of omitting the headline.
- **Class: note deduplication scope** — `src/server/release-email.ts`: `deduplicateNoteLines` always preserves headings, so identical heading lines can still appear multiple times in the full notes.
No further findings of this class were found after grepping: `src/server/release-email.ts` helper call sites and render/preview/send callers, `src/ui-app/tests/release-email.test.ts`, and both historical fixtures.

## Edge cases
The server’s landing preflight reports only the task’s own work file conflicts with main; close-out resolves that using main’s copy. No code-file conflict was reported.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

