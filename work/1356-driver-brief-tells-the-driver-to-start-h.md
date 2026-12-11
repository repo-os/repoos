---
id: "1356"
title: Driver brief tells the driver to start human-only tasks
type: bug
status: done
priority: p2
area: core
depends_on: ["1352"]
merged_commit: 7968534efd74e28075e83d37b1c042e2361a6d92
assigned_to: ai
created_by: t@t
branch: feat/driver-brief-tells-the-driver-to-start-h
created_at: "2026-12-11T13:41:07Z"
updated_at: "2026-12-11T20:47:02Z"
last_close_out_gate_ms: 940828
last_close_out_gate_at: "2026-12-11T19:59:41.185Z"
review_passes: 1
---
## Problem

`repoos driver brief` on 2026-12-11 listed "CTO Start #0794 / #0852 / #0887 / #1095 — Ready and not running" under Next actions, while the same brief shows them as "Assigned to you" and three as Held. A driving agent following it would try to start human-only work.

## Acceptance criteria

- Next actions never suggests starting a task that is `assigned_to: human`, held, or has unmet dependencies.
- `repoos watch --needs-driver` follows the same rule.
- Tests cover each case.

## Notes for AI

See `src/core/driver-brief.ts`.

## Activity

- 2026-12-11T13:41:07Z · created · t@t
- 2026-12-11T19:19:39Z · status inbox→ready
- 2026-12-11T19:19:42Z · status ready→active, branch
- 2026-12-11T19:40:21Z · body
- 2026-12-11T19:41:53Z · status active→review
- 2026-12-11T19:41:53Z · message_queued at 2026-12-11T19:41:53.183Z
- 2026-12-11T19:41:53Z · note: shots: skipped — the diff (6 changed paths) touches no capture target's globs — no UI change to capture
- 2026-12-11T19:42:49Z · note: review pass 1: good to go
- 2026-12-11T19:59:41Z · close-out gate completed in 941s
- 2026-12-11T19:59:59Z · status done→done, release:success
- 2026-12-11T20:47:02Z · message_dropped: 1 queued message(s) discarded — task is done
