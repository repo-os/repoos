---
id: "1335"
title: "Phone Work page: Done list cards overlap each other (one list only)"
type: bug
status: done
priority: p1
area: [mobile, web]
merged_commit: 8419bc71e76d84d7c3ccb2ecd3b446050ba97fa7
assigned_to: ai
created_by: t@t
branch: feat/phone-work-page-done-list-cards-overlap-
cli_override: cursor
model_override: composer-2.5
created_at: "2026-12-10T02:22:10Z"
updated_at: "2026-12-10T12:37:21Z"
last_close_out_gate_ms: 295308
last_close_out_gate_at: "2026-12-10T12:29:19.799Z"
review_passes: 2
last_check_failure: "repoos check at 2026-12-10T08:54:49.223Z: repoos check failed: ui-smoke — UI smoke test failed: waitForFunction: Timeout 30000ms exceeded."
handoff_signal_retry_count: 2
dev_error_count: 1
---
## Problem
On the phone Work page, the **Done** list shows cards drawn on top of each other: #1321's card is overlapped by #1312's top row (its "Acknowledge" label shows through the #1312 header), and the card edges collide. Only the Done list does this; the other lists are fine. Seen 2026-12-10 09:38 on the Android Hub after #1309 (Done cards jumping) and #1318 landed.

## Desired UX
Done cards stack with a consistent gap, never overlap, at any scroll position, including right after new tasks land or an Acknowledge changes a card's height.

## Acceptance criteria
- [ ] Reproduce at ~390px width with a long Done list (the live board has 1229 done tasks) and fix the cause (likely a virtualized list with stale or estimated card heights, or an absolutely positioned card whose measured height changed when its Acknowledge row appeared)
- [ ] No two cards overlap while scrolling, after Acknowledge, and after a card list update
- [ ] A browser test at phone width asserts consecutive card boxes do not intersect for the Done list
- [ ] Do not regress #1309 (Done cards must not jump) or #1318 (Parked column scroll)

## Notes for AI
Look at how the Done column renders on phone (src/ui-app/src/views/WorkView.vue and the card list component) and what changed in #1309/#1318 (git log -p on those files). Fix defects only; no new UI.

## Shots
```json
[
{
"label": "Phone Done column card spacing",
"target": "default",
"route": "/work",
"highlight": "[data-mobile-column=\"done\"] .col-body",
"steps": [
{
"click": ".mobile-column-position button[aria-label^=\"Done,\"]"
}
],
"viewportWidth": 390,
"viewportHeight": 844,
"viewport": "phone"
}
]
```

## Screenshots

![Done list on phone: #1321 card overlaps #1312's header, cards drawn on top of each other](/api/tasks/1335/attachments/att_38e87a5b-7c29-46c4-b96b-58df55e37ebb.png)
![Phone Done list before refresh: #1322 card still shows its old Review progress (Checks step 12 of 14) so card heights are wrong and #1325 overlaps it](/api/tasks/1335/attachments/att_5cc11db4-1ee5-4028-9e49-b9502a793f07.png)
![After refresh: Acknowledge strips overlap the next card's top edge; #1321 has no strip so a gap appears below it](/api/tasks/1335/attachments/att_355d6947-cf33-4f1d-8c51-f7cc8c7cc91a.png)

## Activity

- 2026-12-10T02:22:10Z · created · t@t
- 2026-12-10T02:22:15Z · screenshots
- 2026-12-10T02:22:57Z · cli_override, model_override
- 2026-12-10T02:23:14Z · status inbox→ready
- 2026-12-10T02:23:34Z · status ready→active, branch
- 2026-12-10T02:28:53Z · message_queued at 2026-12-10T02:28:53.976Z
- 2026-12-10T02:32:48Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-10T02:34:15Z · watchdog: restarting engineer because a queued message waited 5m with no live process
- 2026-12-10T02:38:31Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-10T02:43:50Z · message_queued at 2026-12-10T02:43:50.317Z
- 2026-12-10T02:47:35Z · message_delivered: 1 message(s)
- 2026-12-10T03:16:02Z · queued message undelivered for 32m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-10T03:16:04Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Formatting is fixed and the scoped check is running again. I'm waiting on its result. · stderr: (empty)
- 2026-12-10T03:16:08Z · orphaned run process stopped · pid 73230 · /opt/homebrew/Cellar/bun/1.4.2/bin/bun /Users/nick/code/nick/repoos/dist/core/heavy-wrap.js /Users/n · cpu 1s · age 5m
- 2026-12-10T03:21:39Z · watchdog: auto-surfaced stuck task · status active→review · agent exited without emitting the handoff signal · next step: the handoff signal may not have been detected — ask the agent to put `::repoos-handoff-ready::` at the start of a line (preferably alone) after checks pass
- 2026-12-10T03:21:44Z · note: handoff requested (cli)
- 2026-12-10T03:23:22Z · message_queued at 2026-12-10T03:23:22.809Z
- 2026-12-10T03:23:23Z · handoff failed · task-file handoff failed at commit · could not snapshot the worktree before the gate (could not determine the dirty state of the checkout: git status exceeded its time budget)
- 2026-12-10T03:46:11Z · watchdog: check wait escalated · waiting: swap in/out 15.9 MB/s over 28.403 s (limit 1.0 MB/s) — holding new work until paging eases. Check Activity Monitor (Memory tab), `vm_stat 1`, or `memory_pressure -Q` on macOS; `/proc/pressure/memory` and `vmstat 1` on Linux.; additional signals: macOS memory_pressure reports warn (advisory); memory compressor is holding 44% of RAM (10.7 GB of RAM) — not holding on occupancy alone; wait exceeds the handoff deadline for 30m · next step: investigate the abnormal wait; the flag clears when the check starts
- 2026-12-10T03:49:03Z · message_overdue: still queued after 60m without being delivered
- 2026-12-10T04:19:02Z · message_overdue: still queued after 60m without being delivered
- 2026-12-10T05:52:38Z · screenshots
- 2026-12-10T05:52:40Z · needs_input
- 2026-12-10T05:52:40Z · message_delivered: 2 message(s)
- 2026-12-10T05:52:46Z · watchdog: check wait escalated · waiting: swap in/out 15.9 MB/s over 28.403 s (limit 1.0 MB/s) — holding new work until paging eases. Check Activity Monitor (Memory tab), `vm_stat 1`, or `memory_pressure -Q` on macOS; `/proc/pressure/memory` and `vmstat 1` on Linux.; additional signals: macOS memory_pressure reports warn (advisory); memory compressor is holding 44% of RAM (10.7 GB of RAM) — not holding on occupancy alone; wait exceeds the handoff deadline for 2h 36m · next step: investigate the abnormal wait; the flag clears when the check starts
- 2026-12-10T05:53:48Z · watchdog: check wait ended or recovered — cleared needs_input
- 2026-12-10T06:03:29Z · message_queued at 2026-12-10T06:03:29.681Z
- 2026-12-10T06:03:30Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-10T06:05:40Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-10T06:06:03Z · body
- 2026-12-10T06:06:43Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-10T06:06:45Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: The scoped `repoos check` is running. I'll hand off once it passes. · stderr: (empty)
- 2026-12-10T06:06:45Z · message_delivered: 1 message(s)
- 2026-12-10T06:07:09Z · orphaned run process stopped · pid 93015 · /opt/homebrew/bin/bun /Users/nick/.bun/bin/repoos check · cpu 5s · age 10m
- 2026-12-10T06:07:26Z · orphaned run process stopped · pid 25592 · /opt/homebrew/Cellar/bun/1.4.2/bin/bun /Users/nick/code/nick/repoos/dist/core/heavy-wrap.js run smok · cpu 0s · age 17s
- 2026-12-10T06:07:38Z · orphaned run process stopped · pid 25599 · /opt/homebrew/bin/bun run smoke · cpu 0s · age 31s
- 2026-12-10T06:08:29Z · CTO nudge: held — handoff gate is running
- 2026-12-10T06:10:06Z · message_queued at 2026-12-10T06:10:06.055Z
- 2026-12-10T06:10:15Z · message_delivered: 1 message(s)
- 2026-12-10T06:13:29Z · message_queued at 2026-12-10T06:13:29.769Z
- 2026-12-10T06:13:30Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-10T06:16:40Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-10T06:16:42Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: I'm re-running the full scoped check to see whether the ui-smoke timeout reproduces. It passed in my earlier run, so I think it was a load-related flake. I'm not claiming that until this run finishes. · stderr: (empty)
- 2026-12-10T06:16:43Z · message_delivered: 1 message(s)
- 2026-12-10T06:18:00Z · watchdog: check wait escalated · waiting: waiting for a local check slot (2 ahead, position 3); waiting behind #1331 check (pid 50205, alive); slot holder 83382 is dead for 13s · next step: investigate the abnormal wait; the flag clears when the check starts
- 2026-12-10T06:21:38Z · watchdog: check wait ended or recovered — cleared needs_input
- 2026-12-10T06:23:30Z · message_queued at 2026-12-10T06:23:30.366Z
- 2026-12-10T06:23:30Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-10T06:26:33Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-10T06:26:38Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: The scoped check is running in the background and I'll be notified when it finishes. I'm not handing off yet because the last finalization run failed on ui-smoke. I want a green local result first. · stderr: (empty)
- 2026-12-10T06:26:40Z · message_delivered: 1 message(s)
- 2026-12-10T06:28:30Z · CTO nudge: held — handoff gate is running
- 2026-12-10T06:40:45Z · message_queued at 2026-12-10T06:40:45.635Z
- 2026-12-10T06:40:56Z · message_delivered: 1 message(s)
- 2026-12-10T06:43:49Z · message_queued at 2026-12-10T06:43:49.293Z
- 2026-12-10T06:43:50Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-10T06:48:19Z · agent exited with an error (claude) · Claude exited with an error. Open Raw CLI error for details. (CLI: ✗ Server finalization stopped at check: repoos check failed: ui-smoke — timed out — timed out after 300s. The same worktree can be resumed and retried.)
- 2026-12-10T06:48:20Z · engineer crash recovery: resuming claude code + sonnet (1/3 crashes in 30m) · Claude exited with an error. Open Raw CLI error for details. (CLI: ✗ Server finalization stopped at check: repoos check failed: ui-smoke — timed out — timed out after 300s. The same worktree can be resumed and retried.)
- 2026-12-10T06:48:35Z · needs_input
- 2026-12-10T06:48:35Z · message_delivered: 1 message(s)
- 2026-12-10T06:53:59Z · body
- 2026-12-10T07:07:56Z · body
- 2026-12-10T07:15:27Z · body
- 2026-12-10T07:21:59Z · body
- 2026-12-10T07:23:44Z · CTO nudge: held — handoff gate is running
- 2026-12-10T07:47:43Z · note: ui verification failed: ui verification failed (2 issue(s)): [route] auto: matched src/ui-app/** · phone 390x844: declared route / but the browser landed on /work (login or redirect?) (captured http://127.0.0.1:39221/work) (http://127.0.0.1:39221/work); [route] auto: matched src/ui-app/** · desktop 1280x800: declared route / but the browser landed on /work (login or redirect?) (captured http://127.0.0.1:39221/work) (http://127.0.0.1:39221/work)
- 2026-12-10T07:47:44Z · handoff failed · check failed after 2 automatic retries · ui verification failed (2 issue(s)): [route] auto: matched src/ui-app/** · phone 390x844: declared route / but the browser landed on /work (login or redirect?) (captured http://127.0.0.1:39221/work) (http://127.0.0.1:39221/work); [route] auto: matched src/ui-app/** · desktop 1280x800: declared route / but the browser landed on /work (login or redirect?) (captured http://127.0.0.1:39221/work) (http://127.0.0.1:39221/work)
- 2026-12-10T07:47:44Z · message_queued at 2026-12-10T07:47:44.816Z
- 2026-12-10T07:48:46Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-10T07:50:47Z · watchdog: restarting engineer because a queued message waited 3m with no live process
- 2026-12-10T07:51:48Z · message_delivered: 1 message(s)
- 2026-12-10T07:52:07Z · body
- 2026-12-10T07:58:24Z · body
- 2026-12-10T08:09:08Z · body
- 2026-12-10T08:13:08Z · CTO nudge: held — handoff gate is running
- 2026-12-10T08:15:42Z · message_queued at 2026-12-10T08:15:42.986Z
- 2026-12-10T08:15:46Z · message_delivered: 1 message(s)
- 2026-12-10T08:21:40Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: I'm not emitting the handoff signal, because I can't get a passing `repoos check` right now. The task stays `active`. **What happened:** The ui-smoke step fails with `waitForFunction: Timeout 30000ms exceeded`, but the cause is the machine… · stderr: (empty)
- 2026-12-10T08:23:45Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-10T08:47:57Z · body
- 2026-12-10T08:53:45Z · CTO nudge: held — handoff gate is running
- 2026-12-10T08:54:46Z · message_queued at 2026-12-10T08:54:46.104Z
- 2026-12-10T08:54:55Z · message_delivered: 1 message(s)
- 2026-12-10T08:55:17Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: I'm not emitting the handoff signal. This is a blocker outside my change, and I've used up what I can do from this worktree. - **What fails:** The ui-smoke step times out in `waitForWorkBoard`, waiting for the Work board's fixture card. Se… · stderr: (empty)
- 2026-12-10T08:58:46Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-10T09:01:26Z · CTO nudge: held — handoff gate is running
- 2026-12-10T09:07:21Z · note: ui verification passed: 1 of 1 shot captured with clean console
- 2026-12-10T09:07:28Z · status active→review
- 2026-12-10T09:07:30Z · message_queued at 2026-12-10T09:07:30.213Z
- 2026-12-10T09:09:59Z · note: review pass 1: good to go
- 2026-12-10T09:28:23Z · cli_override, model_override
- 2026-12-10T09:30:02Z · status review→active
- 2026-12-10T09:30:04Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-10T09:30:06Z · message_delivered: 1 message(s)
- 2026-12-10T10:08:34Z · body
- 2026-12-10T10:11:56Z · body
- 2026-12-10T10:12:36Z · CTO nudge: held — handoff gate is running
- 2026-12-10T10:19:27Z · note: handoff requested (ui-review)
- 2026-12-10T10:38:58Z · message_queued at 2026-12-10T10:38:58.266Z
- 2026-12-10T10:38:59Z · handoff failed · ui-review handoff failed at check · remote validation failed: test failure: gate exit 1 on bee — fix it in the feature branch and re-run the gate
- 2026-12-10T11:00:10Z · handoff_deferred: 1 queued message(s) must be read before review
- 2026-12-10T11:00:10Z · message_queued at 2026-12-10T11:00:10.853Z
- 2026-12-10T11:00:11Z · ↻ resuming engineer to read queued message
- 2026-12-10T11:00:12Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: **#1335 — Done column spacing** The overlap fix is extended so Done cards keep the same inter-card gap as the other columns (`--board-col-card-gap`, including 12px on clear theme): spacing is baked into each virtual row via `padding-bottom… · stderr: (empty)
- 2026-12-10T11:00:12Z · message_delivered: 2 message(s)
- 2026-12-10T11:04:31Z · message_queued at 2026-12-10T11:04:31.233Z
- 2026-12-10T11:04:31Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-10T11:07:40Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-10T11:07:40Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Investigating the remote gate failure on bee and fixing it on the feature branch. · stderr: (empty)
- 2026-12-10T11:07:41Z · message_delivered: 1 message(s)
- 2026-12-10T11:09:30Z · message_queued at 2026-12-10T11:09:30.639Z
- 2026-12-10T11:09:31Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-10T11:11:22Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-10T11:12:40Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-10T11:12:41Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Investigating the remote gate failure on bee and fixing it on the feature branch. · stderr: (empty)
- 2026-12-10T11:12:43Z · message_delivered: 1 message(s)
- 2026-12-10T11:14:30Z · message_queued at 2026-12-10T11:14:30.874Z
- 2026-12-10T11:14:31Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-10T11:17:44Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-10T11:17:45Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Investigating the remote gate failure on bee and fixing it on the feature branch. · stderr: (empty)
- 2026-12-10T11:17:45Z · message_delivered: 1 message(s)
- 2026-12-10T11:19:30Z · message_queued at 2026-12-10T11:19:30.921Z
- 2026-12-10T11:19:31Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-10T11:23:34Z · queued message undelivered for 4m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-10T11:23:35Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Investigating the remote gate failure on bee and fixing it on the feature branch. · stderr: (empty)
- 2026-12-10T11:23:36Z · message_delivered: 1 message(s)
- 2026-12-10T11:24:31Z · CTO nudge: held — handoff gate is running
- 2026-12-10T11:44:47Z · handoff failed · remote validation failed: test failure: tests/handoff.test.ts > trusted server-side handoff > remote pre-review gate (#0520) > sends the runner the COMMITTED tree, including edits that were uncommitted at handoff, tests/work-board-moves-qa-browser.test.ts > Work board move failures at 375/768/1280 (WebKit, fixtures) > a rejected status write leaves a toast, not a half-moved board, at 375px on bee — fix it in the feature branch and re-run the gate
- 2026-12-10T11:44:49Z · message_queued at 2026-12-10T11:44:49.384Z
- 2026-12-10T11:44:52Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-10T11:48:00Z · watchdog: restarting engineer because a queued message waited 3m with no live process
- 2026-12-10T11:48:21Z · message_delivered: 1 message(s)
- 2026-12-10T11:59:51Z · body
- 2026-12-10T12:10:06Z · CTO nudge: held — handoff gate is running
- 2026-12-10T12:18:02Z · note: ui verification passed: 1 of 1 shot captured with clean console
- 2026-12-10T12:18:10Z · status active→review
- 2026-12-10T12:18:11Z · message_queued at 2026-12-10T12:18:11.817Z
- 2026-12-10T12:20:06Z · note: review pass 2: good to go
- 2026-12-10T12:29:19Z · close-out gate completed in 295s
- 2026-12-10T12:34:34Z · status done→done, release:success
- 2026-12-10T12:37:21Z · message_dropped: 1 queued message(s) discarded — task is done
