---
id: "1345"
title: "Allowlist groups: an expired project pause masks an active group pause"
type: bug
status: done
priority: p1
area: core
merged_commit: 22b07061737f745ab2ec861a4a24c64abe037c15
assigned_to: ai
created_by: t@t
branch: feat/allowlist-groups-an-expired-project-paus
created_at: "2026-12-11T03:38:16Z"
updated_at: "2026-12-11T07:28:58Z"
last_close_out_gate_ms: 1153390
last_close_out_gate_at: "2026-12-11T05:33:55.116Z"
review_passes: 1
---
## Problem

With `budget.allowlistGroup` set, a project `[[budget.allowlist]]` row that still carries an **expired** pause (`paused = true`, `pausedUntil` in the past) hides the group's **active** pause for the same CLI. The paused CLI stays selectable in that project.

Seen 2026-12-11: group `main` had `claude code` paused until 2026-12-15T03:00Z. `tuk-driver` (bee) had its own `claude code` row paused until 2026-11-17, and `repoos override --help` there listed Claude as available. `laisen` and `neung` (thinkpad) carried the same stale row. Removing the stale lines fixed it.

## Desired UX

A pause on either side stays a pause (docs/allowlist-groups.md). An expired pause never weakens an active one.

## Acceptance criteria

- Merging a group row and a project row ignores expired pauses before combining; the effective pause is the latest still-active one (an indefinite pause beats a dated one). Same for per-model pauses.
- A merge-table test in `src/ui-app/tests/allowlist-groups.test.ts` covers: project expired + group active, group expired + project active, both active with different deadlines.

## Notes for AI

Look at the merge in `src/core/allowlist-groups.ts`.

## Activity

- 2026-12-11T03:38:16Z · created · t@t
- 2026-12-11T04:45:17Z · status inbox→ready
- 2026-12-11T04:45:20Z · status ready→active, branch
- 2026-12-11T05:00:56Z · body
- 2026-12-11T05:04:43Z · status active→review
- 2026-12-11T05:04:43Z · message_queued at 2026-12-11T05:04:43.372Z
- 2026-12-11T05:04:43Z · note: shots: skipped — visible change, no screenshots — the diff (6 changed paths) matches no capture target; configure a target or record a manual visual check
- 2026-12-11T05:07:03Z · note: review pass 1: good to go
- 2026-12-11T05:33:55Z · close-out gate completed in 1153s
- 2026-12-11T05:36:12Z · status done→done, release:success
- 2026-12-11T07:28:58Z · message_dropped: 1 queued message(s) discarded — task is done
