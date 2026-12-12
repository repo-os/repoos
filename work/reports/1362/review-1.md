---
task: "1362"
pass: 1
at: "2026-12-12T10:04:12.602Z"
agent: reviewer
cli: github copilot
model: default
branch: feat/close-out-a-dirty-repoos-toml-on-main-is
state: ok
tree_identity: "167ebaf2d:"
---
## Verdict
needs some work — parseability detection rejects supported multiline TOML and can miss mid-publish changes.

## Relevance
still relevant — the base branch has not already resolved the dirty-config close-out refusal.

## Evidence
None

## Bugs
- **Class: TOML parse classification** — `repoosTomlHasUnparsedContent` applies line-based `looseLines` checks without accounting for supported triple-quoted strings. Their valid continuation lines are labeled unparsed, so enqueue, preflight, and landability block parseable configs; publish’s new-path check shares the same false positive.
- **Class: Publish-time parse recheck** — `settlePublishDirty` checks parseability only for newly dirty paths. If `repoos.toml` is already dirty and becomes unparseable during publish, the path is not new, so it can still be checkpoint-committed.
No further findings of this class were found after grepping: `src/core/repoos-toml-runtime-diff.ts`, `src/core/git.ts`, `src/core/landable.ts`, `src/server/request-close-out.ts`, `src/server/routes/tasks.ts`, `src/server/landable.ts`, `src/server/integration-orchestrator.ts`, and the touched guard and landable tests.

## Edge cases
Branch changes to `repoos.toml` remain out of scope; dirty source, report, reminder, schedule, input, and branch-changed task paths remain blockers. Server preflight reports only this task’s own task-file conflict, resolved from main.

## Suggestions
None found

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

