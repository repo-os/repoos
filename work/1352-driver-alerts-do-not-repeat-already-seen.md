---
id: "1352"
title: "Driver alerts: do not repeat already-seen items across runs, and say why"
type: feature
status: done
priority: p2
area: core
depends_on: ["1351"]
merged_commit: bf3549d18b2aa2f1e5ace48f4d797bca44e87c3c
assigned_to: ai
created_by: t@t
branch: feat/driver-alerts-do-not-repeat-already-seen
created_at: "2026-12-11T09:57:58Z"
updated_at: "2026-12-11T19:15:38Z"
last_close_out_gate_ms: 1112032
last_close_out_gate_at: "2026-12-11T19:04:02.741Z"
review_passes: 7
last_check_failure: "repoos check at 2026-12-11T14:48:59.223Z: repoos check failed: ui-smoke — UI smoke test failed: Timed out after 30000ms waiting for a visible fixture card .task-card[data-task-id=\"9001\"] after the board fetch settles (waitForFunction: Timeout 30000ms exceeded.)"
review_rounds: 2
routing_switches: 1
routing_escalations: 1
dev_error_count: 1
---
## Problem

Two gaps found using `repoos watch --needs-driver` (#1348) for real on 2026-12-11:

1. Every start reprints everything already waiting. With `--once`, a driver that restarts the command after handling an alert is woken again immediately by the same unresolved items, so it loops. The first driver had to write its own wrapper that remembers what it had seen.
2. The line says too little: a crashed engineer shows as `{"type":"handoff-failed","cause":"#1350 needs input"}`. The driver has to open the task to learn it was a CLI crash.

## Desired UX

A driver can run `repoos watch --needs-driver --once` in a loop and is woken only by something new, with a line that says what is wrong.

## Acceptance criteria

- Items already reported are remembered across runs (under `.repoos/`) and not printed again unless they resolve and recur. A flag (for example `--all`) prints everything currently waiting.
- A second failure of the same task after a retry counts as new.
- Needs-input items include the reason and a short detail (crash, question asked, handoff failed), and `type` matches what happened.
- Tests cover restart without repeats, recurrence, and the detail text.
- `user-docs/cli.md` and `docs/board-events-contract.md` are updated.

## Notes for AI

Start at `src/commands/watch.ts`. The task has `needs_input_reason` and `needs_input_detail`.

## False stuck alerts
On 2026-12-11 around 10:04Z the alerts reported "restart the stuck engineer" for #1354 and #1351 while both engineer processes were alive and working (one waiting on a remote check over ssh), a few minutes after their last output.

- Do not alert that an engineer is stuck while its process is alive with a running child command or remote check, or until the existing watchdog has had its chance to recover it.
- A test covers a quiet engineer that is running a long command.

## Scope note
Alert detail is carried for needs-input details, blocking questions, crash reasons and close-out failures. Detail for CTO escalations and repeated handoff failures lives only in the activity log; that is a separate change in the CTO and handoff-loop code, filed as a follow-up task, and is out of scope here. Alerts for those cases still report the machine reason and the task id.


## Activity

- 2026-12-11T09:57:58Z · created · t@t
- 2026-12-11T10:05:51Z · body: False stuck alerts (added)
- 2026-12-11T13:39:10Z · status inbox→ready
- 2026-12-11T13:39:11Z · status ready→active, branch
- 2026-12-11T13:49:00Z · body
- 2026-12-11T13:53:44Z · note: adopted orphaned engineer pid 86350
- 2026-12-11T13:58:30Z · body
- 2026-12-11T14:06:48Z · body
- 2026-12-11T14:08:29Z · status active→review
- 2026-12-11T14:08:30Z · message_queued at 2026-12-11T14:08:30.339Z
- 2026-12-11T14:08:30Z · note: shots: skipped — Docs site skipped: no docs shot declared
- 2026-12-11T14:09:53Z · note: review pass 1: needs some work
- 2026-12-11T14:09:53Z · message_delivered: 1 message(s)
- 2026-12-11T14:09:53Z · status review→active
- 2026-12-11T14:29:36Z · body
- 2026-12-11T14:31:08Z · status active→review
- 2026-12-11T14:31:08Z · message_queued at 2026-12-11T14:31:08.544Z
- 2026-12-11T14:31:08Z · note: shots: skipped — Docs site skipped: no docs shot declared
- 2026-12-11T14:32:37Z · note: review pass 2: needs some work
- 2026-12-11T14:32:38Z · message_delivered: 1 message(s)
- 2026-12-11T14:32:39Z · status review→active
- 2026-12-11T14:43:27Z · body
- 2026-12-11T14:48:43Z · CTO nudge: held — handoff gate is running
- 2026-12-11T14:48:55Z · message_queued at 2026-12-11T14:48:55.657Z
- 2026-12-11T14:48:58Z · message_delivered: 1 message(s)
- 2026-12-11T14:59:01Z · body
- 2026-12-11T15:00:31Z · status active→review
- 2026-12-11T15:00:31Z · message_queued at 2026-12-11T15:00:31.514Z
- 2026-12-11T15:00:31Z · note: shots: skipped — Docs site skipped: no docs shot declared
- 2026-12-11T15:03:08Z · note: review pass 3: needs some work
- 2026-12-11T15:03:08Z · needs_input
- 2026-12-11T15:03:50Z · status review→active
- 2026-12-11T15:16:03Z · note: handoff requested (cli)
- 2026-12-11T15:46:03Z · message_queued at 2026-12-11T15:46:03.632Z
- 2026-12-11T15:46:03Z · handoff failed · task-file handoff failed at check · server-side finalization timed out (deadline exceeded)
- 2026-12-11T15:46:03Z · message_delivered: 2 message(s)
- 2026-12-11T16:03:34Z · note: handoff requested (ui-review)
- 2026-12-11T16:33:34Z · message_queued at 2026-12-11T16:33:34.924Z
- 2026-12-11T16:33:35Z · handoff failed · ui-review handoff failed at check · server-side finalization timed out (deadline exceeded)
- 2026-12-11T16:33:35Z · message_delivered: 1 message(s)
- 2026-12-11T16:42:15Z · body
- 2026-12-11T17:02:23Z · message_queued at 2026-12-11T17:02:23.698Z
- 2026-12-11T17:02:23Z · handoff failed · handoff recovery attempted · finalization failed
- 2026-12-11T17:11:17Z · note: handoff requested (ui-review)
- 2026-12-11T17:36:01Z · status active→review
- 2026-12-11T17:36:01Z · message_queued at 2026-12-11T17:36:01.626Z
- 2026-12-11T17:36:01Z · note: shots: skipped — Docs site skipped: no docs shot declared
- 2026-12-11T17:37:59Z · note: review pass 4: needs some work
- 2026-12-11T17:37:59Z · needs_input
- 2026-12-11T17:37:59Z · needs_input
- 2026-12-11T17:42:52Z · status review→active
- 2026-12-11T17:42:58Z · note: handoff requested (ui-review)
- 2026-12-11T17:42:58Z · orphaned run process stopped · pid 58528 · /opt/homebrew/bin/bun /Users/nick/.bun/bin/repoos done 0477 · cpu 1s · age 13s
- 2026-12-11T18:02:09Z · message_queued at 2026-12-11T18:02:09.326Z
- 2026-12-11T18:02:09Z · handoff failed · ui-review handoff failed at review · Engineering report draft is missing: .repoos/engineering-report-drafts/1352.md
- 2026-12-11T18:02:09Z · message_delivered: 3 message(s)
- 2026-12-11T18:09:16Z · body
- 2026-12-11T18:10:03Z · status active→review
- 2026-12-11T18:10:04Z · note: shots: skipped — Docs site skipped: no docs shot declared
- 2026-12-11T18:10:56Z · message_queued at 2026-12-11T18:10:56.046Z
- 2026-12-11T18:11:43Z · note: review pass 5: needs some work
- 2026-12-11T18:11:43Z · needs_input
- 2026-12-11T18:11:43Z · needs_input
- 2026-12-11T18:13:36Z · status review→active
- 2026-12-11T18:13:38Z · note: handoff requested (ui-review)
- 2026-12-11T18:30:50Z · message_queued at 2026-12-11T18:30:50.181Z
- 2026-12-11T18:30:50Z · handoff failed · ui-review handoff failed at review · Engineering report draft is missing: .repoos/engineering-report-drafts/1352.md
- 2026-12-11T18:30:50Z · message_delivered: 2 message(s)
- 2026-12-11T18:37:51Z · body
- 2026-12-11T18:38:38Z · status active→review
- 2026-12-11T18:38:39Z · note: shots: skipped — Docs site skipped: no docs shot declared
- 2026-12-11T18:39:27Z · message_queued at 2026-12-11T18:39:27.167Z
- 2026-12-11T18:40:22Z · note: review pass 6: needs some work
- 2026-12-11T18:40:23Z · needs_input
- 2026-12-11T18:40:23Z · needs_input
- 2026-12-11T18:43:53Z · body: Scope note (added)
- 2026-12-11T18:43:53Z · needs_input (review-rounds-exhausted) cleared for review again by human
- 2026-12-11T18:45:17Z · note: review pass 7: good to go
- 2026-12-11T19:04:02Z · close-out gate completed in 1112s
- 2026-12-11T19:04:20Z · status done→done, release:success
- 2026-12-11T19:15:38Z · message_dropped: 1 queued message(s) discarded — task is done
