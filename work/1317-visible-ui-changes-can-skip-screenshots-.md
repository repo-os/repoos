---
id: "1317"
title: Visible UI changes can skip screenshots and still get a green review
type: feature
status: inbox
needs_input: true
needs_input_reason: underspecified
needs_input_detail: "empty sections: Acceptance criteria, Notes for AI"
priority: p2
area: general
assigned_to: ai
created_by: t@t
branch: ""
created_at: "2026-12-09T05:45:48Z"
updated_at: "2026-12-09T05:46:13Z"
---
## Problem
A project whose UI is not a web page (a native Android app here) has no matching capture target, so handoff records 'shots: skipped — the diff (N changed paths) touches no capture target's globs — no UI change to capture' even when the task adds a whole new screen. Observed twice on one project: an Android task that added a new page, and its engineers' own emulator capture attempts did not produce clean screenshots. The reviewer then passed the task from code and unit tests alone, so a new page shipped that no human or agent had looked at. The same applies to any project without a web preview, so this affects every non-web RepoOS user. The skip is silent about being a gap: it reads as 'nothing to check'. Source: the skip reason in src/server/shot-capture.ts (the branch where targets resolves empty).

## Desired UX
1) When a task's acceptance criteria or title describe user-visible UI but no capture target matched, handoff says so plainly ('UI change with no screenshot') instead of 'no UI change to capture', and the reviewer treats missing evidence as a gap it must flag, not a pass. 2) Projects can declare a non-web capture target (a command that produces screenshots, for example an emulator or simulator script) in repoos.toml, with globs, so native UI diffs resolve to it. 3) Screenshots an engineer produced during a check should land in an ignored report directory, not the worktree, so the check's drift guard does not fail (also seen in that project).

## Acceptance criteria

- [ ] ...

## Notes for AI

_Constraints, files to touch, things NOT to do._

## Activity

- 2026-12-09T05:45:48Z · created · t@t
- 2026-12-09T05:45:52Z · needs_input
- 2026-12-09T05:46:05Z · body: Problem (added 1, removed 1)
- 2026-12-09T05:46:13Z · body: Desired UX (added 1, removed 1)
