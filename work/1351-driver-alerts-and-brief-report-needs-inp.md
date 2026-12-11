---
id: "1351"
title: "Driver alerts and brief report \"needs input\" for tasks that are already done"
type: bug
status: review
priority: p2
area: core
assigned_to: ai
created_by: t@t
branch: feat/driver-alerts-and-brief-report-needs-inp
created_at: "2026-12-11T09:56:24Z"
updated_at: "2026-12-11T12:47:24Z"
---
## Problem

Right after #1348 landed, `repoos watch --needs-driver` printed "needs input" for tasks that finished long ago (#0151, #0155, #0253, #0594, #0961, #0962 are all `done`). It also lists human-assigned and underspecified inbox tasks that no driver can act on. On a first run this was 16 of 17 lines.

## Desired UX

A driver is only alerted to things it can still act on.

## Acceptance criteria

- No needs-input item for a task that is done or archived, in both `repoos watch --needs-driver` and `repoos driver brief`.
- `watch --needs-driver` does not alert for human-assigned or held tasks, or inbox tasks nobody has started.
- A task whose engineer is waiting on input during active or review work is still reported.
- Tests cover each case.

## Notes for AI

See the "needs input" loop in `src/core/driver-brief.ts` (it only skips archived tasks) and `src/commands/watch.ts`.

## Activity

- 2026-12-11T09:56:24Z · created · t@t
- 2026-12-11T09:56:29Z · status inbox→ready
- 2026-12-11T09:56:31Z · status ready→active, branch
- 2026-12-11T12:47:24Z · status active→review
