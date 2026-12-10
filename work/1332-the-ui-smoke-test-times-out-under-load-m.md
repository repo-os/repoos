---
id: "1332"
title: "The UI smoke test times out under load: make waits event-based"
type: bug
status: done
priority: p2
area: [core, web]
merged_commit: 62d915d9755c6e5a41efe1c7d617cc25a81f2532
assigned_to: ai
created_by: t@t
branch: feat/the-ui-smoke-test-times-out-under-load-m
cli_override: cursor
model_override: grok-4.7-low
created_at: "2026-12-10T02:11:58Z"
updated_at: "2026-12-10T20:21:16Z"
last_close_out_gate_ms: 396323
last_close_out_gate_at: "2026-12-10T20:01:25.024Z"
review_passes: 2
last_check_failure: "repoos check at 2026-12-10T18:43:54.923Z: repoos check failed: ui verification failed (2 issue(s)): [route] auto: matched src/ui-app/** · phone 390x844: declared route / but the browser landed on /work (login or redirect?) (captured http://127.0.0.1:37853/work) (http://127.0.0.1:37853/work); [route] auto: matched src/ui-app/** · desktop 1280x800: declared route / but the browser landed on /work (login or redirect?) (captured http://127.0.0.1:37853/work) (http://127.0.0.1:37853/work)"
review_rounds: 1
handoff_signal_retry_count: 2
---
## Problem
`scripts/ui-smoke.mjs` failed with "waitForFunction: Timeout 30000ms exceeded" while the machine ran several checks at once (seen 2026-12-10 on a #1324 scoped check). A smoke test that depends on how busy the machine is makes close-outs flaky.

## Desired UX
The smoke test waits for a concrete readiness signal (a rendered element or a ready event) and tolerates a loaded machine without a blind 30 s ceiling.

## Acceptance criteria
- [ ] Identify which `waitForFunction` timed out and why (log it in the report)
- [ ] Replace the wait with an explicit readiness condition; on timeout the error names what was missing and prints the page console errors
- [ ] Passes 10 times in a row while another repoos check runs
- [ ] No change to the page under test unless a readiness hook is needed (then keep it tiny)

## Notes for AI
Respect the headless-browser rule in AGENTS.md (no headed browser, no user Chrome profile). src/commands/ui-smoke.ts and scripts/ui-smoke.mjs.

## Shots
```json
[
{
"label": "Work board after the board fetch settles",
"target": "default",
"route": "/work",
"highlight": ".work-page"
}
]
```

## Activity

- 2026-12-10T02:11:58Z · created · t@t
- 2026-12-10T02:20:55Z · cli_override, model_override
- 2026-12-10T02:21:09Z · status inbox→ready
- 2026-12-10T02:21:18Z · status ready→active, branch
- 2026-12-10T02:33:36Z · note: adopted orphaned engineer pid 20888
- 2026-12-10T02:33:38Z · orphaned run process stopped · pid 20888 · claude -p Working directory: /Users/nick/code/nick/repoos-worktrees/feat/the-ui-smoke-test-times-out · cpu 33s · age 12m
- 2026-12-10T02:33:38Z · orphaned run process stopped · pid 32476 · /opt/homebrew/Cellar/bun/1.4.2/bin/bun /Users/nick/code/nick/repoos/dist/core/heavy-wrap.js /Users/n · cpu 1s · age 6m
- 2026-12-10T02:33:39Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code unknown · last assistant: The browser tests have the same mis-ordered argument. I'll list every occurrence. · stderr: (empty)
- 2026-12-10T02:33:54Z · orphaned run process stopped · pid 32603 · /opt/homebrew/bin/bun /Users/nick/.bun/bin/repoos check · cpu 5s · age 6m
- 2026-12-10T02:39:32Z · message_queued at 2026-12-10T02:39:32.802Z
- 2026-12-10T02:43:30Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-10T02:49:05Z · watchdog: auto-surfaced stuck task · status active→ready · agent exited without emitting the handoff signal · next step: the handoff signal may not have been detected — ask the agent to put `::repoos-handoff-ready::` at the start of a line (preferably alone) after checks pass
- 2026-12-10T03:42:39Z · message_overdue: still queued after 60m without being delivered
- 2026-12-10T04:18:41Z · orphaned run process stopped · pid 73710 · claude -p --resume bc6c2131-ea7a-428c-80a7-074995c0714c Automatic recovery (attempt 1 of 2): your pr · cpu 1m · age 29m
- 2026-12-10T04:18:43Z · note: stopped orphaned engineer pid 73710
- 2026-12-10T04:19:03Z · message_overdue: still queued after 60m without being delivered
- 2026-12-10T09:28:28Z · cli_override, model_override
- 2026-12-10T13:54:03Z · status ready→active
- 2026-12-10T13:54:06Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-10T13:54:10Z · message_delivered: 1 message(s)
- 2026-12-10T14:05:08Z · message_queued at 2026-12-10T14:05:08.051Z
- 2026-12-10T14:05:08Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-10T14:05:10Z · body
- 2026-12-10T14:06:26Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-10T14:10:41Z · queued message undelivered for 6m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-10T14:10:43Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Restoring the loading-skeleton readiness gate and direct `/work` navigation — the 10s fixture-card wait was too aggressive under load. · stderr: (empty)
- 2026-12-10T14:10:43Z · message_delivered: 1 message(s)
- 2026-12-10T14:12:35Z · message_queued at 2026-12-10T14:12:35.555Z
- 2026-12-10T14:12:37Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-10T14:15:14Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-10T14:15:49Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-10T14:15:50Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Checking worktree state and finishing verification and handoff. · stderr: (empty)
- 2026-12-10T14:15:50Z · message_delivered: 1 message(s)
- 2026-12-10T14:20:11Z · message_queued at 2026-12-10T14:20:11.812Z
- 2026-12-10T14:20:12Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-10T14:23:22Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-10T14:23:22Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Checking worktree state and finishing verification and handoff. · stderr: (empty)
- 2026-12-10T14:23:23Z · message_delivered: 1 message(s)
- 2026-12-10T14:24:16Z · message_queued at 2026-12-10T14:24:16.041Z
- 2026-12-10T14:24:16Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-10T14:25:11Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-10T14:27:22Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-10T14:27:22Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Checking worktree state and finishing verification and handoff. · stderr: (empty)
- 2026-12-10T14:27:23Z · message_delivered: 1 message(s)
- 2026-12-10T14:30:11Z · message_queued at 2026-12-10T14:30:11.794Z
- 2026-12-10T14:30:12Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-10T14:33:22Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-10T14:33:22Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Prior check was interrupted mid-run. Re-running verification to completion. · stderr: (empty)
- 2026-12-10T14:33:23Z · message_delivered: 1 message(s)
- 2026-12-10T14:34:54Z · orphaned run process stopped · pid 1698 · ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=15 -o ServerAliveInterval · cpu 0s · age 5m
- 2026-12-10T14:35:11Z · CTO nudge: held — handoff gate is running
- 2026-12-10T15:04:46Z · message_queued at 2026-12-10T15:04:46.920Z
- 2026-12-10T15:05:11Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-10T15:13:02Z · watchdog: auto-surfaced stuck task · status active→review · agent exited without emitting the handoff signal · next step: the handoff signal may not have been detected — ask the agent to put `::repoos-handoff-ready::` at the start of a line (preferably alone) after checks pass
- 2026-12-10T15:13:05Z · note: handoff requested (cli)
- 2026-12-10T15:16:38Z · CTO nudge: held — handoff gate is running
- 2026-12-10T15:19:34Z · message_delivered: 1 message(s)
- 2026-12-10T15:19:53Z · message_queued at 2026-12-10T15:19:53.873Z
- 2026-12-10T15:19:54Z · handoff failed · task-file handoff failed at commit · git commit failed: fatal: Unable to create '/Users/nick/code/nick/repoos/.git/worktrees/the-ui-smoke-test-times-out-under-load-m/index.lock': File exists. · Another git process seems to be running in this repository, or the lock file may be stale
- 2026-12-10T15:19:56Z · note: handoff requested (cli)
- 2026-12-10T15:19:57Z · note: shots: skipped — visible change, no screenshots — the diff (8 changed paths) matches no capture target; configure a target or record a manual visual check
- 2026-12-10T15:45:46Z · message_queued at 2026-12-10T15:45:46.695Z
- 2026-12-10T15:45:47Z · handoff failed · task-file handoff failed at check · repoos check failed: · 20 step(s) · declared in repoos.toml (v1) · profile "default" · changed-path mode vs 405bf17e9
- 2026-12-10T15:45:47Z · message_delivered: 2 message(s)
- 2026-12-10T15:51:40Z · message_queued at 2026-12-10T15:51:40.105Z
- 2026-12-10T15:51:40Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-10T15:53:42Z · body
- 2026-12-10T15:54:54Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-10T15:54:54Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Investigating the lock file and the failing check. · stderr: (empty)
- 2026-12-10T15:54:55Z · status active→review
- 2026-12-10T15:54:55Z · message_delivered: 1 message(s)
- 2026-12-10T15:56:40Z · message_queued at 2026-12-10T15:56:40.473Z
- 2026-12-10T15:56:40Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-10T16:00:10Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-10T16:00:11Z · status active→review
- 2026-12-10T16:00:11Z · message_delivered: 1 message(s)
- 2026-12-10T16:08:44Z · body
- 2026-12-10T16:09:10Z · engineer stopped by request
- 2026-12-10T16:22:28Z · body
- 2026-12-10T16:39:09Z · engineer stopped by request
- 2026-12-10T16:39:12Z · note: handoff requested (cli)
- 2026-12-10T16:39:13Z · cli_override, model_override
- 2026-12-10T17:01:36Z · status active→review
- 2026-12-10T17:01:37Z · message_queued at 2026-12-10T17:01:37.605Z
- 2026-12-10T17:01:38Z · note: shots: skipped — visible change, no screenshots — the diff (9 changed paths) matches no capture target; configure a target or record a manual visual check
- 2026-12-10T17:02:55Z · note: review pass 1: needs some work
- 2026-12-10T17:02:57Z · message_delivered: 1 message(s)
- 2026-12-10T17:02:58Z · status review→active
- 2026-12-10T17:09:22Z · engineer stopped by request
- 2026-12-10T17:09:23Z · cli_override, model_override
- 2026-12-10T17:16:24Z · body
- 2026-12-10T17:31:49Z · CTO nudge: held — handoff gate is running
- 2026-12-10T17:59:05Z · handoff failed · remote validation failed: test failure: gate exit 1 on thinkpad — fix it in the feature branch and re-run the gate
- 2026-12-10T17:59:05Z · message_queued at 2026-12-10T17:59:05.691Z
- 2026-12-10T18:01:49Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-10T18:02:13Z · watchdog: restarting engineer because a queued message waited 3m with no live process
- 2026-12-10T18:02:18Z · message_delivered: 1 message(s)
- 2026-12-10T18:11:50Z · message_queued at 2026-12-10T18:11:50.056Z
- 2026-12-10T18:11:50Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-10T18:14:55Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-10T18:14:55Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: The card wait used `requestAnimationFrame` polling. After the board went idle, WebKit stopped firing frames, so the fixture card could be on the page and the wait still ran out the full 120s. I'll wait on a board-settled signal and poll on… · stderr: (empty)
- 2026-12-10T18:14:55Z · message_delivered: 1 message(s)
- 2026-12-10T18:16:49Z · message_queued at 2026-12-10T18:16:49.987Z
- 2026-12-10T18:16:50Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-10T18:17:11Z · orphaned run process stopped · pid 85355 · ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=15 -o ServerAliveInterval · cpu 0s · age 9m
- 2026-12-10T18:21:49Z · CTO nudge: held — handoff gate is running
- 2026-12-10T18:43:50Z · note: ui verification failed: ui verification failed (2 issue(s)): [route] auto: matched src/ui-app/** · phone 390x844: declared route / but the browser landed on /work (login or redirect?) (captured http://127.0.0.1:37853/work) (http://127.0.0.1:37853/work); [route] auto: matched src/ui-app/** · desktop 1280x800: declared route / but the browser landed on /work (login or redirect?) (captured http://127.0.0.1:37853/work) (http://127.0.0.1:37853/work)
- 2026-12-10T18:43:51Z · message_queued at 2026-12-10T18:43:51.629Z
- 2026-12-10T18:43:54Z · message_delivered: 1 message(s)
- 2026-12-10T18:44:43Z · body
- 2026-12-10T18:53:22Z · body
- 2026-12-10T19:01:49Z · CTO nudge: held — handoff gate is running
- 2026-12-10T19:04:13Z · note: ui verification passed: 1 of 1 shot captured with clean console
- 2026-12-10T19:04:16Z · status active→review
- 2026-12-10T19:04:16Z · message_queued at 2026-12-10T19:04:16.642Z
- 2026-12-10T19:05:32Z · note: review pass 2: good to go
- 2026-12-10T20:01:25Z · close-out gate completed in 396s
- 2026-12-10T20:02:37Z · status done→done, release:success
- 2026-12-10T20:21:16Z · message_dropped: 1 queued message(s) discarded — task is done
