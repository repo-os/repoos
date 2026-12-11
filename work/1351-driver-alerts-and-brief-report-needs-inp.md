---
id: "1351"
title: "Driver alerts and brief report \"needs input\" for tasks that are already done"
type: bug
status: done
priority: p2
area: core
merged_commit: 49a7656fec4603eb4a8cb3476ef5d4aa1f249822
assigned_to: ai
created_by: t@t
branch: feat/driver-alerts-and-brief-report-needs-inp
cli_override: codex
model_override: gpt-6.1-terra
created_at: "2026-12-11T09:56:24Z"
updated_at: "2026-12-11T14:08:30Z"
last_close_out_gate_ms: 588874
last_close_out_gate_at: "2026-12-11T13:38:32.155Z"
review_passes: 2
review_rounds: 1
handoff_signal_retry_count: 1
last_check_failure: "repoos check at 2026-12-11T11:15:36.909Z: repoos check failed: server-side finalization timed out (deadline exceeded)"
dev_error_count: 3
engineer_failover: "{\"cli\":\"opencode\",\"model\":\"opencode-go/deepseek-v4.1-flash\"}"
---
## Problem

Right after #1348 landed, `repoos watch --needs-driver` printed "needs input" for tasks that finished long ago (#0151, #0155, #0253, #0594, #0961, #0962 are all `done`). It also lists human-assigned and underspecified inbox tasks that no driver can act on. On a first run this was 16 of 17 lines.

## Desired UX

A driver is only alerted to things it can still act on.

## Acceptance criteria

- No needs-input item for a task that is done or archived, in both `repoos watch --needs-driver` and `repoos driver brief`.
- `watch --needs-driver` does not alert for human-assigned or held tasks, or inbox tasks nobody has started.
- A task whose engineer is waiting on input during active or review work is still reported.
- Tests cover each case.

## Notes for AI

See the "needs input" loop in `src/core/driver-brief.ts` (it only skips archived tasks) and `src/commands/watch.ts`.

## Activity

- 2026-12-11T09:56:24Z · created · t@t
- 2026-12-11T09:56:29Z · status inbox→ready
- 2026-12-11T09:56:31Z · status ready→active, branch
- 2026-12-11T09:56:57Z · agent exited with an error (codex) · Reading additional input from stdin... Open Raw CLI error for details. (CLI: Reading additional input from stdin...)
- 2026-12-11T09:56:57Z · engineer crash recovery: resuming codex + gpt-6.1-terra (1/3 crashes in 30m) · Reading additional input from stdin... Open Raw CLI error for details. (CLI: Reading additional input from stdin...)
- 2026-12-11T09:57:07Z · needs_input
- 2026-12-11T09:57:11Z · agent exited with an error (codex) · Reading additional input from stdin... Open Raw CLI error for details. (CLI: Reading additional input from stdin...)
- 2026-12-11T09:57:11Z · engineer crash recovery: resuming codex + gpt-6.1-terra (2/3 crashes in 30m) · Reading additional input from stdin... Open Raw CLI error for details. (CLI: Reading additional input from stdin...)
- 2026-12-11T09:57:13Z · needs_input
- 2026-12-11T09:57:18Z · agent exited with an error (codex) · Reading additional input from stdin... Open Raw CLI error for details. (CLI: Reading additional input from stdin...)
- 2026-12-11T09:57:18Z · engineer crash recovery: switched codex + gpt-6.1-terra → opencode + opencode-go/deepseek-v4.1-flash after 3/3 crashes in 30m · Reading additional input from stdin... Open Raw CLI error for details. (CLI: Reading additional input from stdin...)
- 2026-12-11T09:57:33Z · cli_override, model_override
- 2026-12-11T09:57:34Z · needs_input
- 2026-12-11T10:16:36Z · message_queued at 2026-12-11T10:16:36.455Z
- 2026-12-11T10:16:36Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-11T10:19:45Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-11T10:19:45Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 130) · last assistant: Focused tests pass. Now running the scoped check. · stderr: Reading additional input from stdin... Reading additional input from stdin... Reading additional input from stdin...
- 2026-12-11T10:19:46Z · message_delivered: 1 message(s)
- 2026-12-11T10:21:36Z · message_queued at 2026-12-11T10:21:36.510Z
- 2026-12-11T10:21:36Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-11T10:24:45Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-11T10:24:46Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Running verification and reviewing the implementation for completeness. · stderr: Reading additional input from stdin... Reading additional input from stdin... Reading additional input from stdin...
- 2026-12-11T10:24:46Z · message_delivered: 1 message(s)
- 2026-12-11T10:26:36Z · message_queued at 2026-12-11T10:26:36.483Z
- 2026-12-11T10:26:36Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-11T10:29:45Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-11T10:29:46Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Running verification and reviewing the implementation for completeness. · stderr: Reading additional input from stdin... Reading additional input from stdin... Reading additional input from stdin...
- 2026-12-11T10:29:46Z · message_delivered: 1 message(s)
- 2026-12-11T10:31:36Z · CTO nudge: held — handoff gate is running
- 2026-12-11T11:04:55Z · orphaned run process stopped · pid 49651 · /opt/homebrew/Cellar/bun/1.4.2/bin/bun /Users/nick/code/nick/repoos/dist/core/heavy-wrap.js run smok · cpu 0s · age 14s
- 2026-12-11T11:05:10Z · orphaned run process stopped · pid 49658 · /opt/homebrew/bin/bun run smoke · cpu 0s · age 29s
- 2026-12-11T11:15:33Z · message_queued at 2026-12-11T11:15:33.055Z
- 2026-12-11T11:15:36Z · message_delivered: 1 message(s)
- 2026-12-11T11:16:39Z · message_queued at 2026-12-11T11:16:39.160Z
- 2026-12-11T11:16:39Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-11T11:17:47Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-11T11:23:44Z · queued message undelivered for 7m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-11T11:23:46Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Investigating handoff failure and running verification. · stderr: Reading additional input from stdin... Reading additional input from stdin... Reading additional input from stdin... RetriableError: Connection stalled
- 2026-12-11T11:24:21Z · message_delivered: 1 message(s)
- 2026-12-11T11:26:41Z · message_queued at 2026-12-11T11:26:41.957Z
- 2026-12-11T11:26:42Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-11T11:29:50Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-11T11:29:51Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Running verification in smaller steps, then requesting handoff — full `repoos check` has been timing out on the server. · stderr: Reading additional input from stdin... Reading additional input from stdin... Reading additional input from stdin... RetriableError: Connection stalled
- 2026-12-11T11:29:57Z · orphaned run process stopped · pid 13332 · /Applications/Xcode.app/Contents/Developer/usr/libexec/git-core/git pack-objects --stdout --thin --d · cpu 37s · age 2m
- 2026-12-11T11:29:57Z · orphaned run process stopped · pid 18785 · sleep 60 · cpu 0s · age 25s
- 2026-12-11T11:31:38Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-11T11:36:54Z · message_queued at 2026-12-11T11:36:54.679Z
- 2026-12-11T11:54:39Z · message_delivered: 1 message(s)
- 2026-12-11T11:56:49Z · queued message undelivered for 20m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-11T11:56:49Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Running verification in smaller steps, then requesting handoff — full `repoos check` has been timing out on the server. · stderr: Reading additional input from stdin... Reading additional input from stdin... Reading additional input from stdin... RetriableError: Connection stalled
- 2026-12-11T11:56:49Z · message_delivered: 1 message(s)
- 2026-12-11T12:01:38Z · message_queued at 2026-12-11T12:01:38.890Z
- 2026-12-11T12:01:39Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-11T12:04:49Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-11T12:04:49Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Running verification in smaller steps, then requesting handoff — full `repoos check` has been timing out on the server. · stderr: Reading additional input from stdin... Reading additional input from stdin... Reading additional input from stdin... RetriableError: Connection stalled
- 2026-12-11T12:04:49Z · message_delivered: 1 message(s)
- 2026-12-11T12:06:38Z · message_queued at 2026-12-11T12:06:38.666Z
- 2026-12-11T12:06:38Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-11T12:11:04Z · queued message undelivered for 4m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-11T12:11:04Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Running verification in smaller steps, then requesting handoff — full `repoos check` has been timing out on the server. · stderr: Reading additional input from stdin... Reading additional input from stdin... Reading additional input from stdin... RetriableError: Connection stalled
- 2026-12-11T12:11:05Z · message_delivered: 1 message(s)
- 2026-12-11T12:11:40Z · message_queued at 2026-12-11T12:11:40.881Z
- 2026-12-11T12:11:41Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-11T12:14:50Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-11T12:14:51Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Running the check locally with `--local-tests` to avoid remote validation queueing and finish verification. · stderr: Reading additional input from stdin... Reading additional input from stdin... Reading additional input from stdin... RetriableError: Connection stalled
- 2026-12-11T12:14:51Z · message_delivered: 1 message(s)
- 2026-12-11T12:16:38Z · message_queued at 2026-12-11T12:16:38.997Z
- 2026-12-11T12:16:39Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-11T12:19:50Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-11T12:19:51Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Running the check locally with `--local-tests` to avoid remote validation queueing and finish verification. · stderr: Reading additional input from stdin... Reading additional input from stdin... Reading additional input from stdin... RetriableError: Connection stalled
- 2026-12-11T12:19:51Z · message_delivered: 1 message(s)
- 2026-12-11T12:21:39Z · message_queued at 2026-12-11T12:21:39.886Z
- 2026-12-11T12:21:40Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-11T12:24:51Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-11T12:24:52Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Running the check locally with `--local-tests` to avoid remote validation queueing and finish verification. · stderr: Reading additional input from stdin... Reading additional input from stdin... Reading additional input from stdin... RetriableError: Connection stalled
- 2026-12-11T12:24:56Z · message_delivered: 1 message(s)
- 2026-12-11T12:26:40Z · message_queued at 2026-12-11T12:26:40.045Z
- 2026-12-11T12:26:40Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-11T12:29:54Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-11T12:29:54Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Running the check locally with `--local-tests` to avoid remote validation queueing and finish verification. · stderr: Reading additional input from stdin... Reading additional input from stdin... RetriableError: Connection stalled
- 2026-12-11T12:29:57Z · message_delivered: 1 message(s)
- 2026-12-11T12:31:38Z · CTO nudge: held — handoff gate is running
- 2026-12-11T12:47:25Z · status active→review
- 2026-12-11T12:47:25Z · message_queued at 2026-12-11T12:47:25.227Z
- 2026-12-11T12:47:25Z · note: shots: skipped — Docs site skipped: no docs shot declared
- 2026-12-11T12:48:28Z · note: review pass 1: needs some work
- 2026-12-11T12:48:28Z · message_delivered: 1 message(s)
- 2026-12-11T12:48:28Z · status review→active
- 2026-12-11T12:51:39Z · CTO nudge: held — handoff gate is running
- 2026-12-11T13:06:15Z · message_queued at 2026-12-11T13:06:15.111Z
- 2026-12-11T13:06:38Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-11T13:07:52Z · cli_override, model_override
- 2026-12-11T13:07:57Z · message_delivered: 1 message(s)
- 2026-12-11T13:07:58Z · message_queued at 2026-12-11T13:07:58.543Z
- 2026-12-11T13:17:09Z · body
- 2026-12-11T13:17:52Z · handoff_deferred: 1 queued message(s) must be read before review
- 2026-12-11T13:17:52Z · message_queued at 2026-12-11T13:17:52.988Z
- 2026-12-11T13:17:53Z · ↻ resuming engineer to read queued message
- 2026-12-11T13:17:53Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: no assistant message · stderr: Reading additional input from stdin...
- 2026-12-11T13:17:53Z · status active→review
- 2026-12-11T13:17:53Z · message_delivered: 2 message(s)
- 2026-12-11T13:17:54Z · note: handoff requested (cli)
- 2026-12-11T13:18:12Z · status active→review
- 2026-12-11T13:18:13Z · note: shots: skipped — Docs site skipped: no docs shot declared
- 2026-12-11T13:18:39Z · message_queued at 2026-12-11T13:18:39.797Z
- 2026-12-11T13:19:29Z · note: review pass 2: good to go
- 2026-12-11T13:28:39Z · close-out gate completed in 534s
- 2026-12-11T13:38:32Z · close-out gate completed in 589s
- 2026-12-11T13:38:47Z · status done→done, release:success
- 2026-12-11T13:39:14Z · message_dropped: 1 queued message(s) discarded — task is done
- 2026-12-11T14:08:30Z · message_dropped: 1 queued message(s) discarded — task is done
