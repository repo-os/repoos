---
task: "1359"
pass: 5
at: "2026-12-12T05:33:46.200Z"
agent: reviewer
cli: github copilot
model: default
branch: feat/release-email-no-mid-word-headline-cuts-
state: ok
tree_identity: "529929d51:"
---
## Relevance
still relevant — Main still has the old release-summary logic; the problem remains unsolved there.

## Evidence
No handoff screenshots are available. This changes generated email content, not an app screen.

## Bugs
- **Class: conventional-commit classification** — `src/server/release-email.ts:230,261-262` omits the optional `!` in valid breaking types such as `feat!: …` and `fix(scope)!: …`. These commits are not prioritized as fixes/features, and headline extraction can yield `feat!` or `fix(scope)!` instead of the description. The regression assertion at `src/ui-app/tests/release-email.test.ts:286` also covers only non-breaking forms.
No further findings of this class were found after grepping: `src/server/release-email.ts` classification, ranking and subject-prefix handling; `src/ui-app/tests/release-email.test.ts` and both release-note fixtures.

## Edge cases
Earlier findings were fixed: zero-budget cuts, duplicate headings/notes, repeated highlight copy and the subject fallback. The round-4 engineering report cites source `7f1bf8e`, not reviewed HEAD `529929d`, so there is no matching current-tree report. `git merge-tree` reports only a conflict in `work/1359-release-email-no-mid-word-headline-cuts-.md`; no source files conflict, and the provided landing preflight says close-out resolves that task-file conflict.

## Suggestions
None

## Verdict
needs some work — Breaking conventional-commit types can be misranked and produce a poor headline.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

