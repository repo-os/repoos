---
id: "1354"
title: "Codex usage limit is reported as a generic crash (\"Reading additional input from stdin\")"
type: bug
status: done
priority: p2
area: core
merged_commit: 2023a9731e48cdb4c816db7fa73fc55afd428d2e
assigned_to: ai
created_by: t@t
branch: feat/codex-usage-limit-is-reported-as-a-gener
cli_override: codex
model_override: gpt-6.1-terra
created_at: "2026-12-11T09:58:06Z"
updated_at: "2026-12-11T14:08:30Z"
last_close_out_gate_ms: 745785
last_close_out_gate_at: "2026-12-11T13:53:26.256Z"
review_passes: 4
review_rounds: 2
---
## Problem

On 2026-12-11 around 09:57Z Codex hit its usage limit. Engineers on #1350 and #1351 failed with needs-input `dev-error`, detail `Reading additional input from stdin...` (#1351) or `failed to record rollout items: thread ... not found` (#1350). Crash recovery kept resuming the same model, and nothing paused it. Running `codex exec` by hand showed the real error: `ERROR: You've hit your usage limit ... try again at 6:53 PM.`

## Desired UX

A usage limit is named as such, the CLI + model is paused until the reset time, and work is not retried on it.

## Acceptance criteria

- When a Codex run fails because of a usage limit, it is classified as a usage limit even if the visible message is the stdin line or the rollout error. Check both stdout JSON events and stderr.
- The existing usage-limit pause applies, using the reset time when Codex gives one.
- Tests use captured, sanitised output.

## Notes for AI

Logs: `.repoos/agent-logs/1351.out.log` and `.err.log`. See `src/core/provider-usage-limit.ts` and `src/core/agent-failure.ts`. codex-cli 0.160.0.

## Visual evidence
Driver note (2026-12-11), not a visual check: this branch changes no file under src/ui-app/src (only two tests there), so there is no new or restyled screen. The task drawer detail and the Agents page pause notice are existing components showing a different text string, which the new tests in provider-usage-limit.test.ts and engineer-crash-recovery.test.ts cover. A handoff capture cannot produce this state without a real provider quota error.


## Activity

- 2026-12-11T09:58:06Z · created · t@t
- 2026-12-11T09:58:17Z · status inbox→ready
- 2026-12-11T09:58:18Z · cli_override, model_override
- 2026-12-11T09:58:21Z · status ready→active, branch
- 2026-12-11T10:11:36Z · message_queued at 2026-12-11T10:11:36.814Z
- 2026-12-11T10:11:37Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-11T10:12:20Z · body
- 2026-12-11T10:15:00Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-11T10:15:01Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: no assistant message · stderr: (empty)
- 2026-12-11T10:15:01Z · message_delivered: 1 message(s)
- 2026-12-11T10:16:36Z · message_queued at 2026-12-11T10:16:36.801Z
- 2026-12-11T10:16:36Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-11T10:19:46Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-11T10:19:46Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Checking worktree state and running verification to hand off. · stderr: (empty)
- 2026-12-11T10:19:46Z · message_delivered: 1 message(s)
- 2026-12-11T10:21:36Z · message_queued at 2026-12-11T10:21:36.766Z
- 2026-12-11T10:21:36Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-11T10:24:46Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-11T10:24:46Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Checking worktree state and running verification to hand off. · stderr: (empty)
- 2026-12-11T10:24:46Z · message_delivered: 1 message(s)
- 2026-12-11T10:26:36Z · message_queued at 2026-12-11T10:26:36.755Z
- 2026-12-11T10:26:36Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-11T10:29:46Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-11T10:29:46Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Previous check was interrupted mid-run. Re-running the scoped check to completion. · stderr: (empty)
- 2026-12-11T10:29:46Z · message_delivered: 1 message(s)
- 2026-12-11T10:31:36Z · message_queued at 2026-12-11T10:31:36.730Z
- 2026-12-11T10:31:36Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-11T10:34:45Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-11T10:34:46Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Remote validation is still running on thinkpad. Starting a fresh scoped check and monitoring it to completion. · stderr: (empty)
- 2026-12-11T10:34:46Z · message_delivered: 1 message(s)
- 2026-12-11T10:36:36Z · message_queued at 2026-12-11T10:36:36.636Z
- 2026-12-11T10:36:36Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-11T10:39:42Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-11T10:39:44Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Remote validation is still running on thinkpad. Starting a fresh scoped check and monitoring it to completion. · stderr: (empty)
- 2026-12-11T10:39:47Z · message_delivered: 1 message(s)
- 2026-12-11T10:41:36Z · message_queued at 2026-12-11T10:41:36.894Z
- 2026-12-11T10:41:37Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-11T10:46:36Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-11T10:51:23Z · queued message undelivered for 10m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-11T10:51:24Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Remote validation is still running on thinkpad. Starting a fresh scoped check and monitoring it to completion. · stderr: (empty)
- 2026-12-11T10:51:25Z · message_delivered: 1 message(s)
- 2026-12-11T10:51:36Z · message_queued at 2026-12-11T10:51:36.531Z
- 2026-12-11T10:51:36Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-11T10:56:36Z · CTO nudge: held — handoff gate is running
- 2026-12-11T11:17:39Z · status active→review
- 2026-12-11T11:17:40Z · message_queued at 2026-12-11T11:17:40.554Z
- 2026-12-11T11:17:44Z · note: shots: skipped — the diff (7 changed paths) touches no capture target's globs — no UI change to capture
- 2026-12-11T11:19:20Z · note: review pass 1: needs some work
- 2026-12-11T11:19:23Z · message_delivered: 1 message(s)
- 2026-12-11T11:19:25Z · status review→active
- 2026-12-11T11:46:38Z · CTO nudge: held — handoff gate is running
- 2026-12-11T12:13:10Z · message_queued at 2026-12-11T12:13:10.702Z
- 2026-12-11T12:16:20Z · watchdog: restarting engineer because a queued message waited 3m with no live process
- 2026-12-11T12:16:28Z · message_delivered: 1 message(s)
- 2026-12-11T12:26:41Z · CTO nudge: held — machine under pressure (CPU idle is 0% (below 5%) — holding new work until the machine has idle CPU)
- 2026-12-11T12:31:58Z · body
- 2026-12-11T12:32:39Z · status active→review
- 2026-12-11T12:32:40Z · note: shots: skipped — visible change, no screenshots — the diff (8 changed paths) matches no capture target; configure a target or record a manual visual check
- 2026-12-11T12:33:24Z · message_queued at 2026-12-11T12:33:24.301Z
- 2026-12-11T12:34:05Z · note: review pass 2: needs some work
- 2026-12-11T12:34:05Z · message_delivered: 1 message(s)
- 2026-12-11T12:34:05Z · status review→active
- 2026-12-11T12:36:38Z · CTO nudge: held — handoff gate is running
- 2026-12-11T12:58:30Z · message_queued at 2026-12-11T12:58:30.804Z
- 2026-12-11T13:01:38Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-11T13:01:39Z · watchdog: restarting engineer because a queued message waited 3m with no live process
- 2026-12-11T13:01:41Z · message_delivered: 1 message(s)
- 2026-12-11T13:07:59Z · cli_override, model_override
- 2026-12-11T13:08:00Z · engineer stopped by request
- 2026-12-11T13:08:01Z · note: handoff requested (cli)
- 2026-12-11T13:08:07Z · message_queued at 2026-12-11T13:08:07.988Z
- 2026-12-11T13:29:53Z · status active→review
- 2026-12-11T13:29:53Z · message_queued at 2026-12-11T13:29:53.783Z
- 2026-12-11T13:29:53Z · note: shots: skipped — visible change, no screenshots — the diff (11 changed paths) matches no capture target; configure a target or record a manual visual check
- 2026-12-11T13:31:32Z · note: review pass 3: needs some work
- 2026-12-11T13:38:50Z · needs_input
- 2026-12-11T13:39:31Z · body: Visual evidence (added)
- 2026-12-11T13:39:31Z · needs_input (review-rounds-exhausted) cleared for review again by human
- 2026-12-11T13:40:44Z · note: review pass 4: good to go
- 2026-12-11T13:53:26Z · close-out gate completed in 746s
- 2026-12-11T13:53:42Z · status done→done, release:success
- 2026-12-11T14:08:30Z · message_dropped: 2 queued message(s) discarded — task is done
