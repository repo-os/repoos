---
task: "1345"
pass: 1
at: "2026-12-11T05:07:02.456Z"
agent: reviewer
cli: cursor
model: grok-4.7-low
branch: feat/allowlist-groups-an-expired-project-paus
state: ok
tree_identity: "09c51f90b:"
---
## Verdict
`good to go` — The merge keeps the latest still-active pause, and an expired pause can no longer hide it. EVIDENCE-GAP-ONLY

## Relevance
`still relevant` — Main still prefers a project's `pausedUntil` even when that deadline has passed, which is the reported mask.

## Evidence
- Handoff recorded no screenshots. The diff does not change a view, and the task declares no `## Shots`. The visible effect is which pause Budget Controls and override selection show after a group/project merge.

## Bugs
None found
No further findings of this class were found after grepping: `choosePause`, both `mergePausedModels` functions, `normalizeAllowlistRows` pause combine, `pairPauseInfo`, `docs/allowlist-groups.md`

## Edge cases
- A CLI that exists on only one side still keeps an expired `paused` flag. `pairPauseInfo` checks `pausedUntil` again, so that flag does not select as active.
- Equal deadlines, including two indefinite pauses, keep the project pause and its reason.
- When both deadlines are expired, the merged row is not paused. The report source `d9e6c950` matches the implementation. Later commits only touch this task's bookkeeping.

## Suggestions
`normalizeAllowlistRows` still keeps the first `pausedUntil` when one file lists the same CLI twice (`prior?.pausedUntil ?? pause.pausedUntil` in `src/core/budget-allowlist.ts`). That path is outside the group/project merge, and an expired first deadline can still hide a later active one there.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

