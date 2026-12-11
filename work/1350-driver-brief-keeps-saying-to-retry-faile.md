---
id: "1350"
title: Driver brief keeps saying to retry failed close-outs on tasks that are already done
type: bug
status: done
priority: p2
area: core
merged_commit: 34cdc2a2cb0f12999eef23d034e218868bb6620f
assigned_to: ai
created_by: t@t
branch: feat/driver-brief-keeps-saying-to-retry-faile
cli_override: cursor
model_override: composer-2.5
created_at: "2026-12-11T08:10:12Z"
updated_at: "2026-12-11T13:29:53Z"
last_close_out_gate_ms: 510413
last_close_out_gate_at: "2026-12-11T13:21:58.275Z"
review_passes: 4
review_rounds: 2
last_check_failure: "repoos check at 2026-12-11T10:41:35.994Z: repoos check failed: server-side finalization timed out (deadline exceeded)"
handoff_signal_retry_count: 2
dev_error_count: 3
---
## Problem

`repoos driver brief` lists "Retry the failed close-out on #NNNN" for tasks that finished long ago (for example #0210, #0195 and #0960, all `done`). These fill the top of "Next actions" and hide real work.

## Desired UX

Next actions only contains things that can still be acted on.

## Acceptance criteria

- A failed close-out job is not listed when its task is done or archived, or a later close-out of that task succeeded.
- A failed close-out on a task still in review is still listed.
- Tests cover both.

## Notes for AI

See the `input.closeOutJobs` loop in `src/core/driver-brief.ts`.

## Activity

- 2026-12-11T08:10:12Z · created · t@t
- 2026-12-11T08:10:33Z · status inbox→ready
- 2026-12-11T08:10:35Z · status ready→active, branch
- 2026-12-11T08:15:40Z · message_queued at 2026-12-11T08:15:40.638Z
- 2026-12-11T08:16:00Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-11T08:21:10Z · message_queued at 2026-12-11T08:21:10.770Z
- 2026-12-11T08:36:36Z · body
- 2026-12-11T08:37:36Z · handoff_deferred: 2 queued message(s) must be read before review
- 2026-12-11T08:37:36Z · message_queued at 2026-12-11T08:37:36.946Z
- 2026-12-11T08:37:37Z · ↻ resuming engineer to read queued message
- 2026-12-11T08:37:37Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: no assistant message · stderr: Reading additional input from stdin...
- 2026-12-11T08:42:38Z · watchdog: auto-surfaced stuck task · status active→review · agent exited without emitting the handoff signal · next step: the handoff signal may not have been detected — ask the agent to put `::repoos-handoff-ready::` at the start of a line (preferably alone) after checks pass
- 2026-12-11T08:42:38Z · note: handoff requested (cli)
- 2026-12-11T08:43:11Z · message_delivered: 3 message(s)
- 2026-12-11T08:43:24Z · status active→review
- 2026-12-11T08:43:25Z · message_queued at 2026-12-11T08:43:25.644Z
- 2026-12-11T08:43:25Z · note: shots: skipped — the diff (5 changed paths) touches no capture target's globs — no UI change to capture
- 2026-12-11T08:44:29Z · note: review pass 1: good to go
- 2026-12-11T09:54:22Z · status review→active
- 2026-12-11T09:54:22Z · note: send-back — returned to active for engineer follow-up
- 2026-12-11T09:54:25Z · message_overdue: still queued after 60m without being delivered
- 2026-12-11T09:54:25Z · message_delivered: 1 message(s)
- 2026-12-11T09:54:26Z · message_queued at 2026-12-11T09:54:26.109Z
- 2026-12-11T09:56:35Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-11T09:57:03Z · agent exited with an error (codex) · Codex exited with an error. Open Raw CLI error for details. (CLI: 2026-12-11T09:57:02.745598Z ERROR codex_core::session: failed to record rollout items: thread 01a26486-7f4e-7140-a370-e28aae7523ce not found)
- 2026-12-11T09:57:26Z · cli_override, model_override
- 2026-12-11T09:57:27Z · needs_input
- 2026-12-11T09:57:39Z · message_queued at 2026-12-11T09:57:39.986Z
- 2026-12-11T09:59:41Z · message_delivered: 1 message(s)
- 2026-12-11T10:01:46Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-11T10:02:46Z · queued message undelivered for 5m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-11T10:02:47Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Merging #1348's helper with #1350's stricter review-only filter and resolving conflicts. · stderr: Reading additional input from stdin... 2026-12-11T09:57:02.745598Z ERROR codex_core::session: failed to record rollout items: thread 01a26486-7f4e-7140-a370-e28aae7523ce not found
- 2026-12-11T10:02:49Z · message_delivered: 1 message(s)
- 2026-12-11T10:11:36Z · CTO nudge: held — handoff gate is running
- 2026-12-11T10:41:32Z · message_queued at 2026-12-11T10:41:32.973Z
- 2026-12-11T10:41:36Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-11T10:42:42Z · message_delivered: 1 message(s)
- 2026-12-11T10:47:35Z · agent exited with an error (cursor) · RetriableError: Connection stalled repeatedly. Open Raw CLI error for details. (CLI: RetriableError: Connection stalled repeatedly)
- 2026-12-11T10:48:05Z · engineer crash recovery: resuming cursor + composer-2.5 (1/12 crashes in 30m) · RetriableError: Connection stalled repeatedly. Open Raw CLI error for details. (CLI: RetriableError: Connection stalled repeatedly)
- 2026-12-11T10:48:07Z · needs_input
- 2026-12-11T10:48:34Z · agent exited with an error (cursor) · Cursor cannot reach its service. Check this computer's network connection, then retry. (CLI: Error: [unavailable] read ETIMEDOUT)
- 2026-12-11T10:49:34Z · engineer crash recovery: resuming cursor + composer-2.5 (2/12 crashes in 30m) · Cursor cannot reach its service. Check this computer's network connection, then retry. (CLI: Error: [unavailable] read ETIMEDOUT)
- 2026-12-11T10:49:40Z · needs_input
- 2026-12-11T11:02:33Z · body
- 2026-12-11T11:16:36Z · message_queued at 2026-12-11T11:16:36.512Z
- 2026-12-11T11:16:37Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-11T11:17:45Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-11T11:19:43Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-11T11:19:46Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Killing the redundant long-running check and re-running the full scoped check; UI smoke passed on the second attempt (known flake). · stderr: (empty)
- 2026-12-11T11:20:31Z · message_delivered: 1 message(s)
- 2026-12-11T11:21:36Z · message_queued at 2026-12-11T11:21:36.847Z
- 2026-12-11T11:21:37Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-11T11:24:45Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-11T11:24:49Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Handoff failed due to a check timeout. Re-running verification and requesting handoff again. · stderr: (empty)
- 2026-12-11T11:25:05Z · orphaned run process stopped · pid 7027 · /Applications/Xcode.app/Contents/Developer/usr/bin/git bundle create /Users/nick/.repoos/agent-run-t · cpu 0s · age 1m
- 2026-12-11T11:25:20Z · orphaned run process stopped · pid 7047 · /Applications/Xcode.app/Contents/Developer/usr/libexec/git-core/git pack-objects --stdout --thin --d · cpu 28s · age 2m
- 2026-12-11T11:26:38Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-11T11:31:58Z · watchdog: auto-surfaced stuck task · status active→review · agent exited without emitting the handoff signal · next step: the handoff signal may not have been detected — ask the agent to put `::repoos-handoff-ready::` at the start of a line (preferably alone) after checks pass
- 2026-12-11T11:32:02Z · note: handoff requested (cli)
- 2026-12-11T11:36:38Z · CTO nudge: held — handoff gate is running
- 2026-12-11T11:52:14Z · status active→review
- 2026-12-11T11:52:15Z · message_queued at 2026-12-11T11:52:15.013Z
- 2026-12-11T11:52:15Z · note: shots: skipped — visible change, no screenshots — the diff (6 changed paths) matches no capture target; configure a target or record a manual visual check
- 2026-12-11T11:53:33Z · note: review pass 2: needs some work
- 2026-12-11T11:53:33Z · message_queued at 2026-12-11T11:53:33.556Z
- 2026-12-11T11:53:33Z · status review→active
- 2026-12-11T11:53:35Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-11T11:54:39Z · message_delivered: 1 message(s)
- 2026-12-11T11:54:58Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: No further work is needed on your side. The earlier handoff failure was a server-side check timeout; a later finalization **passed** at 11:52 UTC (`repoos handoff-status 1350` shows `step: done`). **#1350 is already in review** with the me… · stderr: (empty)
- 2026-12-11T11:54:59Z · status active→review
- 2026-12-11T11:54:59Z · message_delivered: 2 message(s)
- 2026-12-11T11:54:59Z · engineer stopped by request
- 2026-12-11T11:55:00Z · note: shots: skipped — visible change, no screenshots — the diff (7 changed paths) matches no capture target; configure a target or record a manual visual check
- 2026-12-11T11:55:01Z · status review→active
- 2026-12-11T12:04:14Z · body
- 2026-12-11T12:12:05Z · body
- 2026-12-11T12:16:38Z · CTO nudge: held — handoff gate is running
- 2026-12-11T12:38:04Z · status active→review
- 2026-12-11T12:38:04Z · message_queued at 2026-12-11T12:38:04.881Z
- 2026-12-11T12:38:05Z · note: shots: skipped — visible change, no screenshots — the diff (8 changed paths) matches no capture target; configure a target or record a manual visual check
- 2026-12-11T12:39:07Z · note: review pass 3: needs some work
- 2026-12-11T12:39:07Z · message_delivered: 1 message(s)
- 2026-12-11T12:39:08Z · status review→active
- 2026-12-11T12:46:39Z · message_queued at 2026-12-11T12:46:39.006Z
- 2026-12-11T12:46:39Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-11T12:47:27Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-11T12:49:39Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-11T12:49:39Z · message_delivered: 1 message(s)
- 2026-12-11T12:49:56Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: Already set. **Handoff passed** at 12:38 UTC (`repoos handoff-status 1350` → `step: done`). The worktree is clean. The round 3 fix is on the branch: `closeOutFailureAnchorMs` uses `failedAt` when parseable, otherwise **`enqueuedAt`**, so o… · stderr: (empty)
- 2026-12-11T12:49:56Z · note: handoff requested (cli)
- 2026-12-11T12:50:02Z · orphaned run process stopped · pid 37311 · ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=15 -o ServerAliveInterval · cpu 0s · age 9m
- 2026-12-11T12:51:38Z · CTO nudge: held — handoff gate is running
- 2026-12-11T13:12:24Z · status active→review
- 2026-12-11T13:12:24Z · message_queued at 2026-12-11T13:12:24.586Z
- 2026-12-11T13:12:24Z · note: shots: skipped — visible change, no screenshots — the diff (10 changed paths) matches no capture target; configure a target or record a manual visual check
- 2026-12-11T13:13:10Z · note: review pass 4: good to go
- 2026-12-11T13:21:58Z · close-out gate completed in 510s
- 2026-12-11T13:22:16Z · status done→done, release:success
- 2026-12-11T13:29:53Z · message_dropped: 1 queued message(s) discarded — task is done
