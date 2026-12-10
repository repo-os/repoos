---
id: "1336"
title: Allowlist edits are very slow in Agents > Budget Controls since the allowlist group feature
type: bug
status: done
priority: p2
area: [web, server]
merged_commit: 0997d481fbde860f2f4a2986859c9c2249aa1108
assigned_to: ai
created_by: t@t
branch: feat/allowlist-edits-are-very-slow-in-agents-
cli_override: cursor
model_override: composer-2.5
created_at: "2026-12-10T02:22:26Z"
updated_at: "2026-12-10T17:09:44Z"
review_passes: 2
last_close_out_gate_ms: 1367958
last_close_out_gate_at: "2026-12-10T17:02:19.372Z"
review_rounds: 1
last_check_failure: "repoos check at 2026-12-10T14:11:04.468Z: repoos check failed: ui verification failed (2 issue(s)): [route] auto: matched src/ui-app/** · phone 390x844: declared route / but the browser landed on /work (login or redirect?) (captured http://127.0.0.1:40727/work) (http://127.0.0.1:40727/work); [route] auto: matched src/ui-app/** · desktop 1280x800: declared route / but the browser landed on /work (login or redirect?) (captured http://127.0.0.1:40727/work) (http://127.0.0.1:40727/work)"
handoff_signal_retry_count: 2
dev_error_count: 1
---
## Problem
Adding or removing a row in the budget allowlist (Agents > Budget Controls, "Add to allowlist") takes a long time since the allowlist group feature landed. Reported by Nick 2026-12-10 when adding `claude code + sonnet`.

## Likely cause (verify, do not assume)
In `src/ui-app/src/components/BudgetControlsPanel.vue`, `save()` calls `config.setConfigValues({"budget.allowlist": next})` and then `refreshGroup()`; the add flow also posts to `/api/budget/allowlist-group/pause`. In `src/server/routes/budget-allowlist-groups.ts` an edit propagates to every group member over SSH (`propagateAllowlistGroup`, 10 s timeout per member). If members are contacted one after another, and a host is unreachable (bee timed out on SSH earlier today), the user waits for each timeout before the modal returns. The members list also rediscovers the tailnet.

## Desired UX
Adding or removing an allowlist row feels instant (under about a second). Propagation to other group members happens in the background; the UI shows each member's status (applied, pending, unreachable) when it arrives, and a retry for unreachable ones.

## Acceptance criteria
- [ ] Measure first: record the time of one add and one remove with and without group members, and where the time goes (log timings in the report)
- [ ] The local save returns without waiting for remote members; remote propagation is concurrent (not sequential) and non-blocking for the request that the UI awaits
- [ ] An unreachable member never delays the local change by more than a second and is reported clearly, with a retry action that already exists or is the smallest possible addition
- [ ] Tests: add with an unreachable fake member returns fast; propagation status is reported; allowlist group semantics (group rows never copied into repoos.toml) unchanged
- [ ] No change to who can edit the allowlist

## Notes for AI
Do not weaken the rule that group rows stay out of repoos.toml. Use fakes for SSH; never contact real hosts in tests.

## Shots
```json
[
{
"label": "Budget Controls allowlist panel",
"target": "default",
"route": "/agents?tab=budget-controls",
"highlight": "[data-testid=\"budget-add-open\"]",
"state": "budget:paused"
}
]
```

## Activity

- 2026-12-10T02:22:26Z · created · t@t
- 2026-12-10T02:24:26Z · cli_override, model_override
- 2026-12-10T02:24:48Z · status inbox→ready
- 2026-12-10T02:25:08Z · status ready→active, branch
- 2026-12-10T02:30:23Z · message_queued at 2026-12-10T02:30:23.053Z
- 2026-12-10T02:34:50Z · watchdog: restarting engineer because a queued message waited 4m with no live process
- 2026-12-10T02:38:33Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-10T02:44:06Z · message_queued at 2026-12-10T02:44:06.825Z
- 2026-12-10T02:49:29Z · watchdog: auto-surfaced stuck task · status active→ready · agent exited without emitting the handoff signal · next step: the handoff signal may not have been detected — ask the agent to put `::repoos-handoff-ready::` at the start of a line (preferably alone) after checks pass
- 2026-12-10T03:26:28Z · message_delivered: 1 message(s)
- 2026-12-10T03:49:04Z · message_overdue: still queued after 60m without being delivered
- 2026-12-10T04:19:03Z · message_overdue: still queued after 60m without being delivered
- 2026-12-10T04:29:45Z · handoff_deferred: 1 queued message(s) must be read before review
- 2026-12-10T04:29:46Z · message_queued at 2026-12-10T04:29:46.300Z
- 2026-12-10T04:29:47Z · ↻ resuming engineer to read queued message
- 2026-12-10T04:30:01Z · message_delivered: 2 message(s)
- 2026-12-10T04:30:14Z · message_queued at 2026-12-10T04:30:14.874Z
- 2026-12-10T05:39:17Z · message_overdue: still queued after 60m without being delivered
- 2026-12-10T09:28:25Z · cli_override, model_override
- 2026-12-10T13:09:10Z · status ready→active
- 2026-12-10T13:09:16Z · message_delivered: 1 message(s)
- 2026-12-10T13:19:15Z · message_queued at 2026-12-10T13:19:15.783Z
- 2026-12-10T13:19:16Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-10T13:20:08Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-10T13:22:33Z · body
- 2026-12-10T13:27:39Z · queued message undelivered for 8m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-10T13:27:39Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: no assistant message · stderr: (empty)
- 2026-12-10T13:27:40Z · message_delivered: 1 message(s)
- 2026-12-10T13:30:08Z · message_queued at 2026-12-10T13:30:08.839Z
- 2026-12-10T13:30:09Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-10T13:33:09Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-10T13:33:10Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Retrying verification after the ui-smoke timeout and completing handoff. · stderr: (empty)
- 2026-12-10T13:33:11Z · message_delivered: 1 message(s)
- 2026-12-10T13:35:08Z · message_queued at 2026-12-10T13:35:08.356Z
- 2026-12-10T13:35:08Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-10T13:38:20Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-10T13:38:20Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Retrying verification after the ui-smoke timeout and completing handoff. · stderr: (empty)
- 2026-12-10T13:38:20Z · message_delivered: 1 message(s)
- 2026-12-10T13:40:08Z · message_queued at 2026-12-10T13:40:08.483Z
- 2026-12-10T13:40:08Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-10T13:44:30Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-10T13:45:41Z · queued message undelivered for 6m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-10T13:45:41Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 0) · last assistant: Retrying verification after the ui-smoke timeout and completing handoff. · stderr: (empty)
- 2026-12-10T13:45:42Z · message_delivered: 1 message(s)
- 2026-12-10T13:50:08Z · CTO nudge: held — handoff gate is running
- 2026-12-10T14:11:00Z · note: ui verification failed: ui verification failed (2 issue(s)): [route] auto: matched src/ui-app/** · phone 390x844: declared route / but the browser landed on /work (login or redirect?) (captured http://127.0.0.1:40727/work) (http://127.0.0.1:40727/work); [route] auto: matched src/ui-app/** · desktop 1280x800: declared route / but the browser landed on /work (login or redirect?) (captured http://127.0.0.1:40727/work) (http://127.0.0.1:40727/work)
- 2026-12-10T14:11:01Z · message_queued at 2026-12-10T14:11:01.445Z
- 2026-12-10T14:11:31Z · message_delivered: 1 message(s)
- 2026-12-10T14:12:15Z · body
- 2026-12-10T14:12:45Z · body
- 2026-12-10T14:12:47Z · message_queued at 2026-12-10T14:12:47.729Z
- 2026-12-10T14:12:48Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-10T14:15:16Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-10T14:20:12Z · CTO nudge: held — handoff gate is running
- 2026-12-10T14:23:02Z · body
- 2026-12-10T14:44:25Z · note: ui verification passed: 1 of 1 shot captured with clean console
- 2026-12-10T14:44:28Z · status active→review
- 2026-12-10T14:44:29Z · message_queued at 2026-12-10T14:44:29.142Z
- 2026-12-10T14:46:11Z · note: review pass 1: needs some work
- 2026-12-10T14:46:12Z · message_delivered: 1 message(s)
- 2026-12-10T14:46:12Z · status review→active
- 2026-12-10T14:50:12Z · CTO nudge: held — handoff gate is running
- 2026-12-10T14:55:35Z · handoff failed · remote validation failed: test failure: gate exit 2 on bee — fix it in the feature branch and re-run the gate
- 2026-12-10T14:55:36Z · message_queued at 2026-12-10T14:55:36.271Z
- 2026-12-10T14:56:48Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-10T14:58:49Z · watchdog: restarting engineer because a queued message waited 3m with no live process
- 2026-12-10T14:58:54Z · message_delivered: 1 message(s)
- 2026-12-10T15:17:31Z · agent exited with an error (cursor) · RetriableError: Connection stalled repeatedly. Open Raw CLI error for details. (CLI: RetriableError: Connection stalled repeatedly)
- 2026-12-10T16:09:21Z · needs_input
- 2026-12-10T16:16:46Z · message_queued at 2026-12-10T16:16:46.385Z
- 2026-12-10T16:16:46Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-10T16:19:47Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-10T16:19:48Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Fixing conservative propagation toasts and aborting superseded SSH. Implementing now. · stderr: RetriableError: Connection stalled repeatedly
- 2026-12-10T16:19:48Z · status active→review
- 2026-12-10T16:19:49Z · message_delivered: 1 message(s)
- 2026-12-10T16:19:50Z · note: handoff requested (cli)
- 2026-12-10T16:20:24Z · status active→review
- 2026-12-10T16:21:34Z · orphaned run process stopped · pid 50242 · ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=15 -o ServerAliveInterval · cpu 0s · age 6m
- 2026-12-10T16:46:32Z · note: ui verification passed: 1 of 1 shot captured with clean console
- 2026-12-10T16:48:51Z · message_queued at 2026-12-10T16:48:51.297Z
- 2026-12-10T16:48:51Z · handoff failed · task-file handoff failed at review · could not commit finalized engineering report: A check is running; wait for it to finish.
- 2026-12-10T17:02:19Z · close-out gate completed in 1368s
- 2026-12-10T17:02:21Z · note: review pass 2: good to go
- 2026-12-10T17:02:21Z · status done→review
- 2026-12-10T17:04:03Z · status review→done, release:success
- 2026-12-10T17:09:44Z · message_dropped: 1 queued message(s) discarded — task is done
