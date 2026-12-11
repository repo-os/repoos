---
id: "1349"
title: "repoos done reports \"Timed out\" while the close-out is still running and later succeeds"
type: bug
status: done
priority: p2
area: core
merged_commit: 423bcae7e956d7f18168db92c3fd7923a1683b39
assigned_to: ai
created_by: t@t
branch: feat/repoos-done-reports-timed-out-while-the-
created_at: "2026-12-11T08:10:10Z"
updated_at: "2026-12-11T09:12:43Z"
last_close_out_gate_ms: 1024967
last_close_out_gate_at: "2026-12-11T09:11:36.543Z"
review_passes: 1
handoff_signal_retry_count: 2
---
## Problem

`repoos done <id>` prints `✗ Timed out: close-out for #<id>` and fails after 15 minutes while the server-side close-out keeps going and lands the task (seen on #1344 and #1345 on 2026-12-11). Drivers read this as a failed merge.

## Desired UX

The command never reports failure for a close-out that is still running.

## Acceptance criteria

- While the server reports the close-out job as running and progressing, `repoos done` keeps waiting.
- If the command does stop waiting, it says the close-out is still running on the server and how to check it, and is clearly distinct from a failed close-out.
- A real failure still exits non-zero with its reason.
- A test covers a close-out that outlasts the old limit.

## Notes for AI

The limit is the `pollUntil` call with `timeoutMs: 900_000` in `src/commands/control-api.ts`.

## Activity

- 2026-12-11T08:10:10Z · created · t@t
- 2026-12-11T08:10:26Z · status inbox→ready
- 2026-12-11T08:10:27Z · status ready→active, branch
- 2026-12-11T08:15:40Z · message_queued at 2026-12-11T08:15:40.395Z
- 2026-12-11T08:16:00Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-11T08:21:10Z · message_queued at 2026-12-11T08:21:10.466Z
- 2026-12-11T08:30:44Z · body
- 2026-12-11T08:31:41Z · handoff_deferred: 2 queued message(s) must be read before review
- 2026-12-11T08:31:41Z · message_queued at 2026-12-11T08:31:41.243Z
- 2026-12-11T08:31:41Z · ↻ resuming engineer to read queued message
- 2026-12-11T08:31:41Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: The remote build has passed, and the first test pass is green. The remaining scoped validation is still running. · stderr: Reading additional input from stdin...
- 2026-12-11T08:34:33Z · message_queued at 2026-12-11T08:34:33.733Z
- 2026-12-11T08:39:38Z · watchdog: auto-surfaced stuck task · status active→review · agent exited without emitting the handoff signal · next step: the handoff signal may not have been detected — ask the agent to put `::repoos-handoff-ready::` at the start of a line (preferably alone) after checks pass
- 2026-12-11T08:39:38Z · note: handoff requested (cli)
- 2026-12-11T08:40:19Z · status active→review
- 2026-12-11T08:40:19Z · message_queued at 2026-12-11T08:40:19.623Z
- 2026-12-11T08:40:19Z · note: shots: skipped — the diff (4 changed paths) touches no capture target's globs — no UI change to capture
- 2026-12-11T08:41:00Z · note: review pass 1: good to go
- 2026-12-11T08:42:56Z · message_delivered: 3 message(s)
- 2026-12-11T08:43:12Z · handoff_deferred: 2 queued message(s) must be read before review
- 2026-12-11T08:43:12Z · message_queued at 2026-12-11T08:43:12.196Z
- 2026-12-11T08:43:12Z · ↻ resuming engineer to read queued message
- 2026-12-11T08:43:24Z · message_delivered: 3 message(s)
- 2026-12-11T08:43:42Z · message_queued at 2026-12-11T08:43:42.684Z
- 2026-12-11T09:11:36Z · close-out gate completed in 1025s
- 2026-12-11T09:12:04Z · status done→done, release:success
- 2026-12-11T09:12:43Z · message_dropped: 1 queued message(s) discarded — task is done
