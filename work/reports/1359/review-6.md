---
task: "1359"
pass: 6
at: "2026-12-12T06:25:47.577Z"
agent: reviewer
cli: github copilot
model: default
branch: feat/release-email-no-mid-word-headline-cuts-
state: ok
tree_identity: "529929d51:"
---
Repeated review classes: zero-length subject truncation, duplicate note headings, duplicate highlight copy, subject headline selection, and subject fallback quality are fixed; conventional-commit classification is not. A human should look at this recurring pattern.

## Relevance
still relevant — Main still hard-cuts release headlines at 64 characters; this branch addresses that behavior.

## Evidence
None — no app UI changed, so screenshots do not apply.

## Bugs
- **Class: conventional-commit classification** — `src/server/release-email.ts:230,261-262` does not recognize valid breaking types such as `feat!: …` or `fix(scope)!: …`. They can miss fix/feat ranking and retain commit metadata in the headline. The regression test at `src/ui-app/tests/release-email.test.ts:286` covers only non-breaking forms.
No further findings of this class were found after grepping: `src/server/release-email.ts` headline parsing, ranking, subject-prefix handling and preview/send paths; `src/ui-app/tests/release-email.test.ts` and both release-note fixtures.

## Edge cases
`git merge-tree --write-tree main HEAD` reports a conflict only in the task’s own `work/1359-…md`; close-out takes main’s copy. The supplied engineering report is stale (`7f1bf8e` vs reviewed `481b044`), so its claims do not verify this tree.

## Suggestions
None

## Verdict
needs some work — Breaking conventional commits can be misranked and produce headlines with commit metadata.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

