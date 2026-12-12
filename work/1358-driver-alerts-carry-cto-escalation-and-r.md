---
id: "1358"
title: "Driver alerts: carry CTO-escalation and repeated-handoff-failure detail"
type: feature
status: done
priority: p3
area: core
depends_on: ["1352"]
merged_commit: 018f53407674bb16a11d76f15fa114e700553869
assigned_to: ai
created_by: t@t
branch: feat/driver-alerts-carry-cto-escalation-and-r
created_at: "2026-12-11T18:43:51Z"
updated_at: "2026-12-12T02:26:30Z"
last_close_out_gate_ms: 963085
last_close_out_gate_at: "2026-12-11T21:12:40.285Z"
review_passes: 1
---
## Summary
Needs-input alerts from `repoos watch --needs-driver` show only the machine reason for `cto-escalation` and `identical-handoff-failures`. The detail exists only in the activity log (`src/server/cto.ts`, `src/server/handoff-failure-loop.ts`). Record it where the driver brief can carry it (e.g. set `needsInputDetail`) so alerts say what is wrong.

## Acceptance criteria
- A cto-escalation alert and an identical-handoff-failures alert include the escalation reason / failure detail.
- Tests cover both.

## Problem
Drivers see only a machine reason for these two alerts and must dig through the activity log to learn what is wrong.

## Notes for AI
Follow-up from #1352 review. Keep it small: set the detail where the needs-input flag is raised in cto.ts and handoff-failure-loop.ts; the brief and watch code already print `needsInputDetail`.

## Activity

- 2026-12-11T18:43:51Z · created · t@t
- 2026-12-11T18:43:51Z · needs_input
- 2026-12-11T18:43:57Z · body: Problem (added)
- 2026-12-11T18:43:59Z · body: Notes for AI (added)
- 2026-12-11T18:43:59Z · needs_input
- 2026-12-11T20:46:57Z · status inbox→ready
- 2026-12-11T20:46:59Z · status ready→active, branch
- 2026-12-11T20:53:56Z · body
- 2026-12-11T20:55:31Z · status active→review
- 2026-12-11T20:55:31Z · message_queued at 2026-12-11T20:55:31.779Z
- 2026-12-11T20:55:32Z · note: shots: skipped — the diff (6 changed paths) touches no capture target's globs — no UI change to capture
- 2026-12-11T20:56:23Z · note: review pass 1: good to go
- 2026-12-11T21:12:40Z · close-out gate completed in 963s
- 2026-12-11T21:12:57Z · status done→done, release:success
- 2026-12-12T02:26:30Z · message_dropped: 1 queued message(s) discarded — task is done
