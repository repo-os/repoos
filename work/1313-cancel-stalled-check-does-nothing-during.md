---
id: "1313"
title: Cancel stalled check does nothing during close-out
type: bug
status: done
priority: p2
area: server
merged_commit: 796774704a1c132cb589ac27436d0ffb0cb6e630
assigned_to: ai
created_by: t@t
branch: feat/cancel-stalled-check-does-nothing-during
cli_override: codex
model_override: gpt-6-luna
created_at: "2026-12-07T01:43:15Z"
updated_at: "2026-12-09T08:51:55Z"
last_close_out_gate_ms: 671946
last_close_out_gate_at: "2026-12-09T08:44:32.009Z"
review_passes: 4
review_rounds: 2
---
## Problem

On 2026-12-07 Nick clicked "cancel stalled check" on #1308 while its close-out checks ran. Nothing happened (`POST /api/tasks/1308/cancel-check` answered in 3ms). Only the handoff check registers a cancel handle (`src/server/handoff.ts`); the close-out's `merge-gate` check in `src/server/integration-orchestrator.ts` never calls `setCancel`, so `TaskCheckStore.cancel` can only refuse.

## Desired UX

Clicking the button stops the running close-out check, records it as cancelled and leaves the task in review. It does not move on to another retry.

## Acceptance criteria

- Cancel works for a local close-out check and does not start the next fallback attempt.
- A refusal is shown to the user in plain words.
- A test covers cancelling a merge-gate check.

## Notes for AI

- No new UI; make the existing button work.

## Activity

- 2026-12-07T01:43:15Z · created · t@t
- 2026-12-09T04:03:38Z · cli_override, model_override
- 2026-12-09T04:03:41Z · status inbox→ready
- 2026-12-09T04:03:44Z · status ready→active, branch
- 2026-12-09T04:24:36Z · body
- 2026-12-09T04:28:43Z · status active→review
- 2026-12-09T04:28:44Z · message_queued at 2026-12-09T04:28:44.742Z
- 2026-12-09T04:28:45Z · note: shots: skipped — the diff (4 changed paths) touches no capture target's globs — no UI change to capture
- 2026-12-09T04:30:02Z · note: review pass 1: needs some work
- 2026-12-09T04:30:03Z · message_delivered: 1 message(s)
- 2026-12-09T04:30:03Z · status review→active
- 2026-12-09T05:21:37Z · message_queued at 2026-12-09T05:21:37.842Z
- 2026-12-09T05:21:39Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-09T05:24:44Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-09T05:24:48Z · message_delivered: 1 message(s)
- 2026-12-09T05:37:08Z · watchdog: check wait escalated · waiting: waiting for serialized local fallback (1 ahead, position 2); wait exceeds the handoff deadline for 30m · next step: investigate the abnormal wait; the flag clears when the check starts
- 2026-12-09T05:48:26Z · body
- 2026-12-09T05:48:37Z · watchdog: check wait ended or recovered — cleared needs_input
- 2026-12-09T05:50:09Z · status active→review
- 2026-12-09T05:50:13Z · note: shots: skipped — the diff (5 changed paths) touches no capture target's globs — no UI change to capture
- 2026-12-09T05:51:19Z · message_queued at 2026-12-09T05:51:19.393Z
- 2026-12-09T05:51:41Z · note: review pass 2: needs some work
- 2026-12-09T05:51:42Z · message_delivered: 1 message(s)
- 2026-12-09T05:51:43Z · status review→active
- 2026-12-09T06:02:28Z · body
- 2026-12-09T06:04:44Z · status active→review
- 2026-12-09T06:04:44Z · message_queued at 2026-12-09T06:04:44.920Z
- 2026-12-09T06:04:45Z · note: shots: skipped — the diff (7 changed paths) touches no capture target's globs — no UI change to capture
- 2026-12-09T06:06:49Z · note: review pass 3: needs some work
- 2026-12-09T06:06:49Z · needs_input
- 2026-12-09T07:13:12Z · orphaned run process stopped · pid 6884 · bash /Users/nick/.local/bin/muse --version · cpu 0s · age 10s
- 2026-12-09T07:13:27Z · orphaned run process stopped · pid 7110 · bash /Users/nick/.local/bin/muse --version · cpu 0s · age 23s
- 2026-12-09T07:13:42Z · orphaned run process stopped · pid 7411 · bash /Users/nick/.local/bin/muse --version · cpu 0s · age 37s
- 2026-12-09T07:13:56Z · orphaned run process stopped · pid 7414 · curl --silent --show-error --location --max-redirs 3 --proto =https --proto-redir =https --tlsv1.2 - · cpu 2s · age 52s
- 2026-12-09T07:33:50Z · status review→active
- 2026-12-09T07:33:53Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-09T07:33:56Z · note: handoff requested (cli)
- 2026-12-09T07:36:55Z · CTO nudge: held — handoff gate is running
- 2026-12-09T07:39:56Z · message_overdue: still queued after 60m without being delivered
- 2026-12-09T07:53:24Z · message_queued at 2026-12-09T07:53:24.988Z
- 2026-12-09T07:53:25Z · handoff failed · task-file handoff failed at review · Engineering report draft is missing: .repoos/engineering-report-drafts/1313.md
- 2026-12-09T07:53:25Z · message_delivered: 2 message(s)
- 2026-12-09T08:02:26Z · body
- 2026-12-09T08:04:08Z · status active→review
- 2026-12-09T08:04:17Z · note: shots: skipped — the diff (8 changed paths) touches no capture target's globs — no UI change to capture
- 2026-12-09T08:05:20Z · message_queued at 2026-12-09T08:05:20.970Z
- 2026-12-09T08:05:28Z · note: review pass 4: good to go
- 2026-12-09T08:05:28Z · needs_input
- 2026-12-09T08:44:32Z · close-out gate completed in 672s
- 2026-12-09T08:45:39Z · status done→done, release:success
- 2026-12-09T08:51:55Z · message_dropped: 1 queued message(s) discarded — task is done
