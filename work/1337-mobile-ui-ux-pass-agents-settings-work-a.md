---
id: "1337"
title: "Mobile UI/UX pass: Agents, Settings, Work and task drawer screens at phone width"
type: chore
status: done
priority: p2
area: [mobile, web]
merged_commit: 7a1c50e227ffcb15463c34da91119c8c80c4324a
assigned_to: ai
created_by: t@t
branch: feat/mobile-ui-ux-pass-agents-settings-work-a
cli_override: cursor
model_override: grok-4.7-low
created_at: "2026-12-10T02:22:39Z"
updated_at: "2026-12-11T03:00:32Z"
last_close_out_gate_ms: 659170
last_close_out_gate_at: "2026-12-10T22:20:04.667Z"
review_passes: 6
last_check_failure: "repoos check at 2026-12-10T19:15:48.150Z: repoos check failed: ui-smoke — UI smoke test failed: smoke fixture task card: waitForFunction: Timeout 40000ms exceeded."
handoff_signal_retry_count: 2
dev_error_count: 1
---
## Problem
Several RepoOS screens look desktop-shaped on a phone (Nick, 2026-12-10, Android Hub). In the attached Agents page: the three header links wrap loosely, the tab bar wraps into three rows of text-only tabs with big gaps, spacing between sections is uneven, and content is far from the edges in some places and flush in others. The same kind of issues were reported on the Work page (#1318).

## Desired UX
At 390px wide, each screen below has one consistent spacing rhythm, no wrapped tab bars (one horizontally scrollable row with the active tab visible), tap targets at least 44px, no clipped or overlapping text, and nothing hidden behind the bottom nav or the + button.

## Scope (fix these screens only)
Agents (all its tabs), Settings (top level and the two or three most used tabs), Work (Queue, Review, Done lists), the task drawer, the Search and filters sheet.

## Acceptance criteria
- [ ] For each screen in scope: a before and an after phone-width (390x844) screenshot attached to the report; call out what changed
- [ ] Tab bars: one row, horizontally scrollable, active tab scrolled into view; no multi-row wrapping
- [ ] Spacing uses the existing tokens/shared classes in `src/ui-app/src/style.css` (page padding, section gaps); no one-off pixel values
- [ ] Tap targets >= 44px on primary controls; bottom content never hidden behind the bottom nav or the + button (`--page-bottom-inset`)
- [ ] No new features, no new pages, no renamed labels: polish only. Desktop layout unchanged (assert at 1280px)
- [ ] Browser tests at phone width for the tab bar and the bottom inset

## Notes for AI
Follow AGENTS.md conventions (no native dialogs, styled dropdowns, Teleport for overlays, `data-overlay-layer`). Declare 1-3 `## Shots` for review. Do the Agents tab bar and the Work lists first; stop and report if a screen needs a redesign rather than polish.

## Shots
```json
[
{
"label": "Agents — 16px gutters, header link wrap, refresh row",
"target": "default",
"route": "/agents",
"highlight": ".agents-page .page-header-actions",
"state": "agents:lastRuns",
"viewportWidth": 390,
"viewportHeight": 844
},
{
"label": "Work — search and filters sheet at phone width",
"target": "default",
"route": "/work",
"highlight": ".mobile-filter-sheet",
"steps": [
{
"click": "[data-testid=mobile-filter-button]"
},
{
"waitFor": "[data-testid=mobile-filter-sheet]"
}
],
"state": "board:severalWorkingCards",
"viewportWidth": 390,
"viewportHeight": 844
},
{
"label": "Task drawer — merge status aligns with quickbar",
"target": "default",
"route": "/work?task=9999&tab=details",
"highlight": ".drawer-status-summary",
"steps": [
{
"waitFor": ".drawer-tabs"
},
{
"waitFor": ".drawer-status-summary"
},
{
"waitMs": 300
}
],
"state": "drawer:landableNarrow",
"viewportWidth": 390,
"viewportHeight": 844
}
]
```

## Screenshots

![Agents page on phone: header links wrap, the tab bar wraps into three rows, large dead gaps](/api/tasks/1337/attachments/att_bbb07df2-71ad-4b2e-96e8-b497030a81e0.png)

## Activity

- 2026-12-10T02:22:39Z · created · t@t
- 2026-12-10T02:22:44Z · screenshots
- 2026-12-10T02:26:15Z · cli_override, model_override
- 2026-12-10T02:26:37Z · status inbox→ready
- 2026-12-10T02:27:01Z · status ready→active, branch
- 2026-12-10T02:27:10Z · status active→ready
- 2026-12-10T02:27:33Z · status ready→active
- 2026-12-10T02:27:46Z · message_queued at 2026-12-10T02:27:46.852Z
- 2026-12-10T02:35:01Z · watchdog: restarting engineer because a queued message waited 7m with no live process
- 2026-12-10T02:38:33Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-10T02:44:31Z · message_queued at 2026-12-10T02:44:31.039Z
- 2026-12-10T02:49:49Z · message_queued at 2026-12-10T02:49:49.285Z
- 2026-12-10T02:56:04Z · watchdog: auto-surfaced stuck task · status active→ready · agent exited without emitting the handoff signal · next step: the handoff signal may not have been detected — ask the agent to put `::repoos-handoff-ready::` at the start of a line (preferably alone) after checks pass
- 2026-12-10T03:28:53Z · message_overdue: still queued after 60m without being delivered
- 2026-12-10T03:49:16Z · message_delivered: 1 message(s)
- 2026-12-10T03:54:32Z · message_overdue: still queued after 60m without being delivered
- 2026-12-10T04:18:35Z · note: stopped orphaned engineer pid 73569
- 2026-12-10T04:18:42Z · orphaned run process stopped · pid 84551 · /opt/homebrew/Cellar/bun/1.4.2/bin/bun --experimental-import-meta-resolve --require /Users/nick/code · cpu 24s · age 3m
- 2026-12-10T04:19:02Z · message_overdue: still queued after 60m without being delivered
- 2026-12-10T09:28:26Z · cli_override, model_override
- 2026-12-10T13:09:26Z · status ready→active
- 2026-12-10T13:09:42Z · watchdog: restarting engineer because a queued message waited 625m with no live process
- 2026-12-10T13:13:36Z · message_delivered: 2 message(s)
- 2026-12-10T13:20:08Z · message_queued at 2026-12-10T13:20:08.954Z
- 2026-12-10T13:20:09Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-10T13:25:08Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-10T13:25:24Z · queued message undelivered for 5m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-10T13:25:24Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Updating the layout guard test for #1337 and fixing the outdated TaskDrawer comment. · stderr: (empty)
- 2026-12-10T13:25:25Z · message_delivered: 1 message(s)
- 2026-12-10T13:30:09Z · message_queued at 2026-12-10T13:30:09.767Z
- 2026-12-10T13:30:10Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-10T13:31:10Z · body
- 2026-12-10T13:33:10Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-10T13:33:12Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Resuming verification and completing handoff after the interrupted check. · stderr: (empty)
- 2026-12-10T13:33:13Z · message_delivered: 1 message(s)
- 2026-12-10T13:33:53Z · body
- 2026-12-10T13:35:09Z · message_queued at 2026-12-10T13:35:09.534Z
- 2026-12-10T13:35:09Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-10T13:38:21Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-10T13:38:21Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Resuming verification and completing handoff after the interrupted check. · stderr: (empty)
- 2026-12-10T13:38:22Z · message_delivered: 1 message(s)
- 2026-12-10T13:40:09Z · message_queued at 2026-12-10T13:40:09.308Z
- 2026-12-10T13:40:09Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-10T13:43:10Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-10T13:43:11Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Background check was aborted mid-run. Running local verification, then a full scoped check. · stderr: (empty)
- 2026-12-10T13:43:11Z · message_delivered: 1 message(s)
- 2026-12-10T13:44:31Z · CTO nudge: held — handoff gate is running
- 2026-12-10T13:49:02Z · note: ui verification failed: ui verification failed (2 issue(s)): [missing-target] Work mobile queue — 44px filter chips (target "default"): highlight [data-testid=mobile-work-queue] .mobile-chip-row matched nothing on /work (http://127.0.0.1:37911/work?shotState=board%3AseveralWorkingCards); [missing-target] Task drawer — scrollable tab strip on phone (target "default"): highlight .drawer-tabs-scroll matched nothing on /work?task=1252&tab=changes (http://127.0.0.1:37911/work?task=1252&tab=changes&sh
- 2026-12-10T13:49:03Z · message_queued at 2026-12-10T13:49:03.199Z
- 2026-12-10T13:49:06Z · message_delivered: 1 message(s)
- 2026-12-10T13:50:04Z · body
- 2026-12-10T13:50:09Z · message_queued at 2026-12-10T13:50:09.403Z
- 2026-12-10T13:50:09Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-10T13:50:25Z · body
- 2026-12-10T13:54:12Z · queued message undelivered for 4m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-10T13:54:12Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-10T13:54:12Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Updating shot declarations: use fixture task `9999`, correct Work selectors, and `.drawer-tabs` for the highlight. · stderr: (empty)
- 2026-12-10T13:54:13Z · message_delivered: 1 message(s)
- 2026-12-10T13:54:20Z · message_queued at 2026-12-10T13:54:20.655Z
- 2026-12-10T13:54:20Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-10T13:55:10Z · CTO nudge: held — handoff gate is running
- 2026-12-10T14:01:26Z · note: ui verification failed: ui verification failed (1 issue(s)): [missing-target] Task drawer — scrollable tab strip on phone (target "default"): loading state detected: loading text "Loading full diff… this may take a momen" on /work?task=9999&tab=changes (http://127.0.0.1:35679/work?task=9999&tab=changes&shotState=drawer%3AlandableNarrow)
- 2026-12-10T14:01:27Z · message_queued at 2026-12-10T14:01:27.140Z
- 2026-12-10T14:01:30Z · message_delivered: 1 message(s)
- 2026-12-10T14:01:56Z · body
- 2026-12-10T14:06:17Z · note: ui verification passed: 3 of 3 shots captured with clean console
- 2026-12-10T14:06:23Z · status active→review
- 2026-12-10T14:06:24Z · message_queued at 2026-12-10T14:06:24.414Z
- 2026-12-10T14:07:48Z · note: review pass 1: good to go
- 2026-12-10T14:09:16Z · status review→active
- 2026-12-10T14:09:20Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-10T14:09:29Z · message_delivered: 1 message(s)
- 2026-12-10T14:10:12Z · CTO nudge: held — remote validation is running
- 2026-12-10T14:11:58Z · body
- 2026-12-10T14:12:27Z · status active→review
- 2026-12-10T14:24:13Z · status review→active
- 2026-12-10T14:24:15Z · message_queued at 2026-12-10T14:24:15.336Z
- 2026-12-10T14:24:16Z · CTO nudge: held — handoff gate is running
- 2026-12-10T14:37:05Z · handoff failed · remote validation failed: test failure: tests/mobile-touch-affordances.test.ts > mobile web polish (#1139) > fits landscape phones and 768px tablets without clipping on thinkpad — fix it in the feature branch and re-run the gate
- 2026-12-10T14:37:05Z · message_queued at 2026-12-10T14:37:05.732Z
- 2026-12-10T14:37:07Z · watchdog: restarting engineer because a queued message waited 13m with no live process
- 2026-12-10T14:37:07Z · note: review pass 2: good to go
- 2026-12-10T14:37:11Z · message_delivered: 2 message(s)
- 2026-12-10T14:47:34Z · body
- 2026-12-10T14:50:38Z · status active→review
- 2026-12-10T14:53:21Z · message_queued at 2026-12-10T14:53:21.944Z
- 2026-12-10T14:53:22Z · note: shots: failed — browser capture cancelled
- 2026-12-10T14:53:22Z · note: review pass 3: good to go
- 2026-12-10T14:53:25Z · message_delivered: 1 message(s)
- 2026-12-10T14:54:08Z · status review→active
- 2026-12-10T15:00:12Z · message_queued at 2026-12-10T15:00:12.782Z
- 2026-12-10T15:00:13Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-10T15:01:25Z · body
- 2026-12-10T15:03:25Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-10T15:03:46Z · orphaned run process stopped · pid 38728 · /opt/homebrew/bin/bun /Users/nick/.bun/bin/repoos check · cpu 7s · age 10m
- 2026-12-10T15:03:48Z · orphaned run process stopped · pid 38729 · tee /tmp/check-1337-rerun.log · cpu 0s · age 10m
- 2026-12-10T15:03:51Z · orphaned run process stopped · pid 38730 · rg -n reused check|validation (PASSED|FAILED)|gate exit|ui verification|Failed Tests|M-bM^\M^T check · cpu 0s · age 10m
- 2026-12-10T15:05:13Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-10T15:11:27Z · message_delivered: 1 message(s)
- 2026-12-10T15:19:28Z · agent exited with an error (cursor) · RetriableError: Connection stalled repeatedly. Open Raw CLI error for details. (CLI: RetriableError: Connection stalled repeatedly)
- 2026-12-10T16:09:35Z · needs_input
- 2026-12-10T16:17:05Z · body
- 2026-12-10T16:20:04Z · body
- 2026-12-10T16:24:06Z · engineer stopped by request
- 2026-12-10T16:24:07Z · model_override
- 2026-12-10T16:25:30Z · body
- 2026-12-10T16:31:32Z · body
- 2026-12-10T16:36:46Z · CTO nudge: held — handoff gate is running
- 2026-12-10T17:02:41Z · note: ui verification passed: 3 of 3 shots captured with clean console
- 2026-12-10T17:02:45Z · status active→review
- 2026-12-10T17:02:46Z · message_queued at 2026-12-10T17:02:46.404Z
- 2026-12-10T17:04:07Z · note: review pass 4: good to go
- 2026-12-10T17:54:08Z · status review→active
- 2026-12-10T17:54:11Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-10T17:54:12Z · message_delivered: 1 message(s)
- 2026-12-10T18:01:50Z · CTO nudge: held — handoff gate is running
- 2026-12-10T18:11:36Z · handoff failed · remote validation failed: test failure: tests/settings-agents-budget-qa-browser.test.ts > Settings General, Agents and Budget Controls QA (#1263) > Agents → Model routing at 375px: no overflow, named controls, visible focus, tests/settings-agents-budget-qa-browser.test.ts > Settings General, Agents and Budget Controls QA (#1263) > Agents → Budget Controls at 375px: no overflow, named controls, visible focus on bee — fix it in the feature branch and re-run the gate
- 2026-12-10T18:11:36Z · message_queued at 2026-12-10T18:11:36.652Z
- 2026-12-10T18:11:50Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-10T18:14:40Z · watchdog: restarting engineer because a queued message waited 3m with no live process
- 2026-12-10T18:14:45Z · message_delivered: 1 message(s)
- 2026-12-10T18:28:53Z · body
- 2026-12-10T18:41:29Z · body
- 2026-12-10T18:48:48Z · CTO nudge: held — handoff gate is running
- 2026-12-10T18:53:36Z · note: ui verification passed: 3 of 3 shots captured with clean console
- 2026-12-10T18:53:38Z · message_queued at 2026-12-10T18:53:38.290Z
- 2026-12-10T18:56:39Z · watchdog: restarting engineer because a queued message waited 3m with no live process
- 2026-12-10T18:56:45Z · message_delivered: 1 message(s)
- 2026-12-10T19:05:42Z · body
- 2026-12-10T19:11:49Z · CTO nudge: held — handoff gate is running
- 2026-12-10T19:15:44Z · message_queued at 2026-12-10T19:15:44.821Z
- 2026-12-10T19:15:47Z · message_delivered: 1 message(s)
- 2026-12-10T19:23:48Z · body
- 2026-12-10T19:31:50Z · CTO nudge: held — handoff gate is running
- 2026-12-10T19:33:49Z · note: ui verification passed: 3 of 3 shots captured with clean console
- 2026-12-10T19:33:52Z · status active→review
- 2026-12-10T19:33:53Z · message_queued at 2026-12-10T19:33:53.019Z
- 2026-12-10T19:34:56Z · note: review pass 5: good to go
- 2026-12-10T20:05:14Z · close-out gate completed in 566s
- 2026-12-10T20:36:39Z · message_overdue: still queued after 60m without being delivered
- 2026-12-10T20:39:03Z · status review→active
- 2026-12-10T20:39:05Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-10T20:54:12Z · note: handoff requested (cli)
- 2026-12-10T21:19:05Z · note: ui verification passed: 3 of 3 shots captured with clean console
- 2026-12-10T21:19:06Z · message_queued at 2026-12-10T21:19:06.893Z
- 2026-12-10T21:19:07Z · handoff failed · task-file handoff failed at review · Engineering report draft is missing: .repoos/engineering-report-drafts/1337.md
- 2026-12-10T21:19:07Z · message_delivered: 2 message(s)
- 2026-12-10T21:24:08Z · engineer stopped by request
- 2026-12-10T21:24:11Z · orphaned run process stopped · pid 29543 · sleep 40 · cpu 0s · age 10s
- 2026-12-10T21:24:14Z · note: handoff requested (cli)
- 2026-12-10T21:41:56Z · watchdog: auto-surfaced stuck task · status active→review · agent crashed or was interrupted mid-turn — remote validation failed: test failure: tests/mobile-touch-affordances.test.ts > mobile web polish (#1139) > fits landscape phones and 768px tablets without clipping on thinkpad — fix it in the feature branch and re-run the gate · next step: the agent turn was interrupted — open the task and resume the session in its worktree to finish and hand off
- 2026-12-10T21:41:58Z · note: handoff requested (cli)
- 2026-12-10T21:46:38Z · CTO nudge: held — handoff gate is running
- 2026-12-10T22:04:56Z · note: ui verification passed: 3 of 3 shots captured with clean console
- 2026-12-10T22:04:59Z · status active→review
- 2026-12-10T22:05:00Z · message_queued at 2026-12-10T22:05:00.954Z
- 2026-12-10T22:05:48Z · note: review pass 6: good to go
- 2026-12-10T22:20:04Z · close-out gate completed in 659s
- 2026-12-10T22:21:11Z · status done→done, release:success
- 2026-12-11T03:00:32Z · message_dropped: 1 queued message(s) discarded — task is done
