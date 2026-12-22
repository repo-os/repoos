---
id: "1380"
title: "Handoff passes then bounces task review→active in the same second; reviewer never starts (Tiao #0214)"
type: bug
status: done
priority: p1
area: core
merged_commit: 2ee0b757bdacc1e3a4e04ea0aceb71c56ba7e207
assigned_to: ai
created_by: t@t
branch: feat/handoff-passes-then-bounces-task-review-
created_at: "2026-12-21T16:19:48Z"
updated_at: "2026-12-22T07:26:52Z"
last_close_out_gate_ms: 3505184
last_close_out_gate_at: "2026-12-22T06:20:56.539Z"
check_retry_count: 2
last_check_failure: "repoos check at 2026-12-22T04:48:08.456Z: repoos check failed: reused check inputs changed during handoff — run the check again"
review_passes: 4
review_rounds: 2
routing_switches: 1
routing_escalations: 1
---
## Problem
On Nick's bee server (Tiao project, task #0214) a handoff that PASSES moves the task `active→review` and, within the same second, `review→active` again. The reviewer never starts. It repeats for hours: pass → bounce → engineer restarted → new handoff (consumes the engineering-report draft) → next handoff fails with "Engineering report draft is missing" → engineer rewrites it → pass → bounce.

Evidence from the task activity log (every pass looks the same):
- `status active→review`, `message_queued`, `message_delivered: 2 message(s)`, `status review→active`, all at the same second.
- The agent prompt says RepoOS queues "handoff passed — task is now in review" for the engineer's next turn. Delivering that queued message appears to relaunch the engineer and flip the task back to active (compare the review-guard comment in server.js: "the task bounces back to active with a green check behind it").
- Related: the engineering-report draft is consumed by the first successful handoff, so any later handoff (watchdog-restarted engineer, my `repoos mv review`) fails until the engineer rewrites it.
- Separately the server was OOM-killed twice (21:20, 22:58 SGT) while a handoff check ran Android unit tests, which also produced "no live handoff process" supersedes.

## Desired UX
A passing handoff leaves the task in `review` and starts the reviewer. The "handoff passed" notice must not wake the engineer or change status. A queued message never moves a task out of `review`.

## Acceptance criteria
- Test: handoff passes with an idle (no live process) engineer and a queued message; the task stays `review` and the reviewer starts.
- Test: a second handoff request after a pass does not fail because the report draft was consumed (draft is kept or re-derived from the stored round).
- Document the cause and fix in docs/.

## Notes for AI
Look at the review guard in src/server/server.ts (setReviewGuard, isHandoffInFlight), prepareQueuedMessages and the watchdog "queued message waited 5m with no live process" restart in src/server/agents.ts, and the handoff-status pass notice. Do not touch any project's tasks.

## Activity

- 2026-12-21T16:19:48Z · created · t@t
- 2026-12-21T18:01:52Z · status inbox→ready
- 2026-12-21T18:01:57Z · status ready→active, branch
- 2026-12-21T18:18:18Z · body
- 2026-12-21T18:23:26Z · CTO nudge: held — handoff gate is running
- 2026-12-21T18:41:59Z · status active→review
- 2026-12-21T18:41:59Z · message_queued at 2026-12-21T18:41:59.991Z
- 2026-12-21T18:42:00Z · note: shots: skipped — visible change, no screenshots — the diff (8 changed paths) matches no capture target; configure a target or record a manual visual check
- 2026-12-21T18:44:22Z · note: review pass 1: needs some work
- 2026-12-21T18:44:23Z · message_delivered: 1 message(s)
- 2026-12-21T18:44:23Z · status review→active
- 2026-12-21T19:10:17Z · body
- 2026-12-21T19:13:27Z · CTO nudge: held — handoff gate is running
- 2026-12-21T19:14:15Z · message_queued at 2026-12-21T19:14:15.425Z
- 2026-12-21T19:14:18Z · message_delivered: 1 message(s)
- 2026-12-21T19:26:01Z · body
- 2026-12-21T19:45:12Z · body
- 2026-12-21T20:06:35Z · body
- 2026-12-21T21:13:12Z · status active→review
- 2026-12-21T21:13:13Z · message_queued at 2026-12-21T21:13:13.514Z
- 2026-12-21T21:13:14Z · note: shots: skipped — visible change, no screenshots — the diff (12 changed paths) matches no capture target; configure a target or record a manual visual check
- 2026-12-21T21:19:59Z · note: review pass 2: needs some work
- 2026-12-21T21:20:00Z · message_delivered: 1 message(s)
- 2026-12-21T21:20:01Z · status review→active
- 2026-12-21T21:34:01Z · message_queued at 2026-12-21T21:34:01.367Z
- 2026-12-21T21:34:02Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-21T21:37:12Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-21T21:37:14Z · message_delivered: 1 message(s)
- 2026-12-21T22:12:11Z · body
- 2026-12-21T22:16:53Z · status active→review
- 2026-12-21T22:16:56Z · note: shots: skipped — visible change, no screenshots — the diff (13 changed paths) matches no capture target; configure a target or record a manual visual check
- 2026-12-21T22:21:03Z · message_queued at 2026-12-21T22:21:03.767Z
- 2026-12-21T22:21:04Z · note: review pass 3: needs some work
- 2026-12-21T22:21:05Z · needs_input
- 2026-12-21T22:21:06Z · message_delivered: 1 message(s)
- 2026-12-21T22:35:01Z · body
- 2026-12-21T22:36:13Z · body
- 2026-12-21T22:42:08Z · message_queued at 2026-12-21T22:42:08.457Z
- 2026-12-22T02:31:27Z · status review→active
- 2026-12-22T02:41:26Z · message_overdue: still queued after 60m without being delivered
- 2026-12-22T02:41:27Z · message_delivered: 1 message(s)
- 2026-12-22T04:21:18Z · body
- 2026-12-22T04:38:32Z · body
- 2026-12-22T04:43:50Z · status active→review
- 2026-12-22T04:43:53Z · note: shots: skipped — Docs site skipped: no docs shot declared
- 2026-12-22T04:48:05Z · message_queued at 2026-12-22T04:48:05.054Z
- 2026-12-22T04:48:06Z · note: review pass 4: good to go
- 2026-12-22T04:48:06Z · needs_input
- 2026-12-22T04:48:08Z · message_delivered: 1 message(s)
- 2026-12-22T05:01:56Z · body
- 2026-12-22T05:05:53Z · message_queued at 2026-12-22T05:05:53.446Z
- 2026-12-22T06:20:56Z · close-out gate completed in 3505s
- 2026-12-22T06:23:38Z · status done→done, release:success
- 2026-12-22T07:26:52Z · message_dropped: 1 queued message(s) discarded — task is done
