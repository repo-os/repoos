---
id: "1361"
title: "Driver registration: warn when no driver is listening, Settings control and dashboard display"
type: feature
status: done
priority: p2
area: [core, server, web]
depends_on: ["1360"]
merged_commit: 47bdec49ab0b7fa3b1054e41ea1c6abea375a27e
assigned_to: ai
created_by: t@t
branch: feat/driver-registration-warn-when-no-driver-
cli_override: cursor
model_override: composer-2.5
created_at: "2026-12-12T04:53:11Z"
updated_at: "2026-12-12T16:07:56Z"
last_close_out_gate_ms: 1142611
last_close_out_gate_at: "2026-12-12T16:06:09.737Z"
review_passes: 2
review_rounds: 1
last_check_failure: "repoos check at 2026-12-12T11:23:28.392Z: repoos check failed: server-side finalization timed out (deadline exceeded)"
---
## Problem
Follow-up to #1360 (driver registration, leases and the brief tip). The remaining part of the original plan: warn when a driver is expected but nobody is listening, and show the registered driver in the UI.

## Desired UX
- `driver.expected` (default false) and a threshold in minutes (default 30) in `repoos.toml`, with a Settings control for each.
- With `driver.expected = true`, driver-needed work (green review, needs-input task, failed close-out) that waits longer than the threshold with no live driver raises one "no driver is listening" attention item and one notification; it clears when a driver registers.
- `repoos status` and the dashboard show the registered driver and last seen, or "no driver" with no warning when `driver.expected` is false.

## Acceptance criteria
- [ ] `driver.expected` and the threshold exist in `repoos.toml` and in Settings, with a test.
- [ ] The warning raises once, notifies once and clears on registration; nothing is raised when `driver.expected` is false.
- [ ] `repoos status` and the dashboard show the driver and last seen.
- [ ] Docs and tests cover the above.

## Notes for AI
Builds on the lease store and routes from #1360. Keep the warning advisory; it never blocks a command.

## Shots
```json
[
{
"label": "Driver expected board settings",
"target": "default",
"route": "/settings?tab=general&section=automation",
"highlight": "[id=\"setting-driver.expected\"]",
"steps": [
{
"waitFor": "[id=\"setting-driver.expected\"]"
},
{
"waitMs": 300
}
]
},
{
"label": "Dashboard driver row with no-driver warning",
"target": "default",
"route": "/control",
"highlight": ".driver-status",
"steps": [
{
"waitFor": ".driver-status"
},
{
"waitMs": 300
}
],
"state": "system:driverNoListener"
}
]
```

## Activity

- 2026-12-12T04:53:11Z · created · t@t
- 2026-12-12T07:50:58Z · status inbox→ready
- 2026-12-12T07:51:07Z · status ready→active, branch
- 2026-12-12T07:51:24Z · cli_override, model_override
- 2026-12-12T07:59:29Z · body
- 2026-12-12T08:04:42Z · message_queued at 2026-12-12T08:04:42.562Z
- 2026-12-12T08:04:42Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-12T08:07:54Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-12T08:07:55Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Implementing config, attention logic, server reconciliation, and UI display. · stderr: (empty)
- 2026-12-12T08:07:55Z · message_delivered: 1 message(s)
- 2026-12-12T08:09:42Z · message_queued at 2026-12-12T08:09:42.627Z
- 2026-12-12T08:09:42Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-12T08:12:54Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-12T08:12:56Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Resuming verification and handoff: checking worktree state and running the scoped check. · stderr: (empty)
- 2026-12-12T08:12:57Z · message_delivered: 1 message(s)
- 2026-12-12T08:14:43Z · message_queued at 2026-12-12T08:14:43.461Z
- 2026-12-12T08:14:44Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-12T08:17:44Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-12T08:17:44Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Resuming verification and handoff: checking worktree state and running the scoped check. · stderr: (empty)
- 2026-12-12T08:17:44Z · message_delivered: 1 message(s)
- 2026-12-12T08:19:42Z · message_queued at 2026-12-12T08:19:42.572Z
- 2026-12-12T08:19:42Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-12T08:22:44Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-12T08:22:44Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Resuming verification and handoff: checking worktree state and running the scoped check. · stderr: (empty)
- 2026-12-12T08:22:45Z · message_delivered: 1 message(s)
- 2026-12-12T08:24:42Z · message_queued at 2026-12-12T08:24:42.587Z
- 2026-12-12T08:24:42Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-12T08:27:51Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-12T08:27:52Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Remote validation for this task is still running on the runner; waiting for it to finish, then verifying the result. · stderr: (empty)
- 2026-12-12T08:27:53Z · message_delivered: 1 message(s)
- 2026-12-12T08:29:42Z · CTO nudge: held — handoff gate is running
- 2026-12-12T09:01:18Z · body
- 2026-12-12T09:23:40Z · body
- 2026-12-12T09:49:28Z · body
- 2026-12-12T09:53:36Z · message_queued at 2026-12-12T09:53:36.086Z
- 2026-12-12T09:53:39Z · message_delivered: 1 message(s)
- 2026-12-12T09:54:42Z · message_queued at 2026-12-12T09:54:42.738Z
- 2026-12-12T09:54:43Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-12T09:59:43Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-12T10:03:46Z · queued message undelivered for 9m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-12T10:03:49Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Stale UI build caused the smoke failure; verifying with `repoos check`. · stderr: (empty)
- 2026-12-12T10:04:04Z · orphaned run process stopped · pid 34097 · /Applications/Xcode.app/Contents/Developer/usr/bin/git bundle create /Users/nick/.repoos/agent-run-t · cpu 0s · age 2m
- 2026-12-12T10:04:20Z · orphaned run process stopped · pid 34133 · /Applications/Xcode.app/Contents/Developer/usr/libexec/git-core/git pack-objects --stdout --thin --d · cpu 45s · age 2m
- 2026-12-12T10:04:28Z · message_delivered: 1 message(s)
- 2026-12-12T10:04:43Z · message_queued at 2026-12-12T10:04:43.525Z
- 2026-12-12T10:04:44Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-12T10:07:47Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-12T10:07:48Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Stale UI build caused the smoke failure; verifying with `repoos check`. · stderr: (empty)
- 2026-12-12T10:07:49Z · message_delivered: 1 message(s)
- 2026-12-12T10:09:43Z · message_queued at 2026-12-12T10:09:43.165Z
- 2026-12-12T10:09:43Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-12T10:12:48Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-12T10:12:48Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Remote validation still in progress; polling for completion while UI smoke stays green. · stderr: (empty)
- 2026-12-12T10:12:48Z · message_delivered: 1 message(s)
- 2026-12-12T10:14:43Z · message_queued at 2026-12-12T10:14:43.319Z
- 2026-12-12T10:14:43Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-12T10:19:37Z · queued message undelivered for 5m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-12T10:19:37Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Forcing a full rebuild — smoke failures look like a stale `dist/` build. · stderr: (empty)
- 2026-12-12T10:19:38Z · orphaned run process stopped · pid 75322 · /opt/homebrew/bin/bun /Users/nick/.bun/bin/repoos check --step ui-smoke · cpu 1s · age 2m
- 2026-12-12T10:19:39Z · orphaned run process stopped · pid 75323 · rg ui-smoke|All checks|failed · cpu 0s · age 2m
- 2026-12-12T10:19:43Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-12T10:19:52Z · message_delivered: 1 message(s)
- 2026-12-12T10:24:43Z · message_queued at 2026-12-12T10:24:43.335Z
- 2026-12-12T10:24:43Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-12T10:29:43Z · CTO nudge: held — handoff gate is running
- 2026-12-12T10:46:22Z · body
- 2026-12-12T11:23:23Z · message_queued at 2026-12-12T11:23:23.556Z
- 2026-12-12T11:23:27Z · message_delivered: 1 message(s)
- 2026-12-12T11:44:46Z · message_queued at 2026-12-12T11:44:46.555Z
- 2026-12-12T11:44:46Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-12T11:47:50Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-12T11:47:50Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Adding a single retry for the flaky board fixture wait and reducing the per-attempt timeout so handoff checks don't hit the 30-minute deadline. · stderr: (empty)
- 2026-12-12T11:47:50Z · message_delivered: 1 message(s)
- 2026-12-12T11:49:46Z · message_queued at 2026-12-12T11:49:46.703Z
- 2026-12-12T11:49:46Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-12T11:52:50Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-12T11:52:50Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Remote validation is in progress (~102/633 tests). Waiting for it to finish. · stderr: (empty)
- 2026-12-12T11:52:50Z · message_delivered: 1 message(s)
- 2026-12-12T11:54:28Z · CTO nudge: held — handoff gate is running
- 2026-12-12T12:15:15Z · note: ui verification failed: ui verification failed (3 issue(s)): [missing-target] Driver expected board settings (target "default"): highlight #setting-driver.expected matched nothing on /settings?tab=general&section=automation (http://127.0.0.1:36579/settings?tab=general&section=automation); [missing-target] Dashboard driver row with no-driver warning (target "default"): highlight .driver-status matched nothing on / (http://127.0.0.1:36579/work?shotState=system:driverNoListener); [route] Dashboard
- 2026-12-12T12:15:15Z · handoff failed · check failed after 2 automatic retries · ui verification failed (3 issue(s)): [missing-target] Driver expected board settings (target "default"): highlight #setting-driver.expected matched nothing on /settings?tab=general&section=automation (http://127.0.0.1:36579/settings?tab=general&section=automation); [missing-target] Dashboard driver row with no-driver warning (target "default"): highlight .driver-status matched nothing on / (http://127.0.0.1:36579/work?shotState=system:driverNoListener); [route] Dashboard driver row with no-driver warning: declared route / but the browser landed on /work?shotState=system:driverNoListener (login or redirect?) (captured http://127.0.0.1:36579/work?shotState=system:driverNoListener) (http://127.0.0.1:36579/work?shotState=system:driverNoListener)
- 2026-12-12T12:15:16Z · message_queued at 2026-12-12T12:15:16.122Z
- 2026-12-12T12:18:23Z · watchdog: restarting engineer because a queued message waited 3m with no live process
- 2026-12-12T12:18:25Z · message_delivered: 1 message(s)
- 2026-12-12T12:18:59Z · body
- 2026-12-12T12:26:40Z · note: adopted orphaned engineer pid 16532
- 2026-12-12T12:37:31Z · body
- 2026-12-12T12:51:39Z · message_queued at 2026-12-12T12:51:39.170Z
- 2026-12-12T12:51:39Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-12T12:54:24Z · body
- 2026-12-12T12:55:43Z · queued message undelivered for 4m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-12T12:55:58Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code unknown) · last assistant: no assistant message · stderr: (empty)
- 2026-12-12T12:55:58Z · message_delivered: 1 message(s)
- 2026-12-12T12:56:38Z · message_queued at 2026-12-12T12:56:38.786Z
- 2026-12-12T12:56:38Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-12T12:56:48Z · body
- 2026-12-12T13:00:30Z · note: ui verification passed: 2 of 2 shots captured with clean console (1 shot warning)
- 2026-12-12T13:00:32Z · status active→review
- 2026-12-12T13:00:32Z · message_queued at 2026-12-12T13:00:32.686Z
- 2026-12-12T13:01:25Z · note: review pass 1: needs some work
- 2026-12-12T13:01:25Z · message_delivered: 1 message(s)
- 2026-12-12T13:01:25Z · status review→active
- 2026-12-12T13:01:27Z · CTO nudge: held — remote validation is running
- 2026-12-12T13:16:38Z · CTO nudge: held — handoff gate is running
- 2026-12-12T13:37:59Z · note: ui verification passed: 2 of 2 shots captured with clean console (1 shot warning)
- 2026-12-12T13:38:00Z · message_queued at 2026-12-12T13:38:00.200Z
- 2026-12-12T13:41:14Z · watchdog: restarting engineer because a queued message waited 3m with no live process
- 2026-12-12T13:41:15Z · message_delivered: 1 message(s)
- 2026-12-12T13:53:50Z · note: handoff requested (ui-review)
- 2026-12-12T14:04:24Z · CTO nudge: held — handoff gate is running
- 2026-12-12T14:18:10Z · body
- 2026-12-12T14:22:51Z · message_queued at 2026-12-12T14:22:51.141Z
- 2026-12-12T14:22:51Z · handoff failed · ui-review handoff failed at commit · timed out after waiting for the running check to finish; the check still holds the task worktree. Request handoff again once it has finished
- 2026-12-12T14:23:04Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-12T14:24:29Z · note: handoff requested (ui-review)
- 2026-12-12T14:28:04Z · CTO nudge: held — handoff gate is running
- 2026-12-12T14:54:29Z · message_queued at 2026-12-12T14:54:29.417Z
- 2026-12-12T14:54:29Z · handoff failed · ui-review handoff failed at check · server-side finalization timed out (deadline exceeded)
- 2026-12-12T14:58:04Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-12T15:04:18Z · queued message undelivered for 41m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-12T15:04:19Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: no assistant message · stderr: (empty)
- 2026-12-12T15:04:19Z · status active→review
- 2026-12-12T15:04:19Z · message_delivered: 2 message(s)
- 2026-12-12T15:05:38Z · note: ui verification passed: 2 of 2 shots captured with clean console (1 shot warning)
- 2026-12-12T15:05:40Z · note: handoff requested (cli)
- 2026-12-12T15:08:04Z · CTO nudge: held — handoff gate is running
- 2026-12-12T15:26:36Z · note: ui verification passed: 2 of 2 shots captured with clean console (1 shot warning)
- 2026-12-12T15:26:37Z · message_queued at 2026-12-12T15:26:37.035Z
- 2026-12-12T15:26:37Z · handoff failed · task-file handoff failed at review · Engineering report draft is missing: .repoos/engineering-report-drafts/1361.md
- 2026-12-12T15:26:37Z · message_delivered: 1 message(s)
- 2026-12-12T15:28:36Z · note: handoff requested (ui-review)
- 2026-12-12T15:33:04Z · CTO nudge: held — handoff gate is running
- 2026-12-12T15:43:25Z · body
- 2026-12-12T15:43:46Z · status active→review
- 2026-12-12T15:46:18Z · note: shots: failed — browser capture cancelled
- 2026-12-12T15:46:18Z · handoff failed · ui-review handoff failed at verify · ui verification failed: timed out waiting for the task's browser capture
- 2026-12-12T15:46:18Z · note: review pass 2: good to go
- 2026-12-12T16:06:02Z · note: ui verification passed: 2 of 2 shots captured with clean console (1 shot warning)
- 2026-12-12T16:06:09Z · close-out gate completed in 1143s
- 2026-12-12T16:06:12Z · message_queued at 2026-12-12T16:06:12.320Z
- 2026-12-12T16:06:44Z · status done→done, release:success
- 2026-12-12T16:07:56Z · message_dropped: 1 queued message(s) discarded — task is done
