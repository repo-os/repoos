---
id: "1362"
title: "Close-out: a dirty repoos.toml on main is a warning at enqueue, not a refusal"
type: bug
status: done
priority: p2
area: [core, server]
merged_commit: 5366d1002089297cae2be7c8e0ecd0dc191117ac
assigned_to: ai
created_by: t@t
branch: feat/close-out-a-dirty-repoos-toml-on-main-is
cli_override: cursor
model_override: composer-2.5
created_at: "2026-12-12T09:00:36Z"
updated_at: "2026-12-12T12:15:16Z"
last_close_out_gate_ms: 567337
last_close_out_gate_at: "2026-12-12T12:07:06.684Z"
review_passes: 2
last_check_failure: "repoos check at 2026-12-12T10:36:47.602Z: repoos check failed: server-side finalization timed out (deadline exceeded)"
review_rounds: 1
---
## Problem
`repoos done <id>` and `repoos landable` refuse with "Main clean: main has 1 uncommitted file: repoos.toml. Commit or stash them on main, then retry". Squire was blocked for an hour on this (2026-12-12). But the close-out publish step already checkpoint-commits a dirty `repoos.toml` as routine churn (`docs/close-out-pipeline.md`, the dirty-main guard near line 950; same mechanism as live task files, #1020). The enqueue guard (`POST /api/tasks/:id/done`, `repoos done`, the approval policy) and the `main-clean` landing check in `src/core/landable.ts` fail it earlier, so publish never gets the chance.

## Desired UX
A dirty `repoos.toml` on main no longer blocks Move to done. `repoos landable` shows a warning ("repoos.toml has uncommitted changes; close-out will checkpoint-commit it") and the close-out proceeds; the publish step commits it as it already does.

## Acceptance criteria
- [ ] `main-clean` in `src/core/landable.ts` and the enqueue guard treat a dirty `repoos.toml` as a warning, matching what publish checkpoints. No new commit mechanism: reuse the existing publish checkpoint.
- [ ] Still blocks when: the branch diff itself touches `repoos.toml`; any other path (source file, report, reminder/schedule/input, a task file the branch changes) is dirty; there is a merge conflict; or `repoos.toml` fails to parse.
- [ ] The task activity log records that `repoos.toml` was checkpoint-committed during close-out.
- [ ] The checkpoint commit is attributed to RepoOS; hooks run, no `--no-verify`.
- [ ] The existing quota-pause-only exemption and the docs table (`docs/close-out-pipeline.md` `main-clean` row, `user-docs/review-and-close-out.md` if it mentions it) are updated; `AGENTS.md` rule about the driver committing `repoos.toml` is reworded to say RepoOS does it.
- [ ] Tests cover each block and allow case above, including the `repoos landable` warning.

## Notes for AI
No Settings toggle: publish already does this, so this only removes the early refusal. Keep the change small. Do not touch `repoos.toml` itself. The AGENTS.md edit is a one-line wording change inside the existing exception bullet.

## Activity

- 2026-12-12T09:00:36Z · created · t@t
- 2026-12-12T09:00:45Z · status inbox→ready
- 2026-12-12T09:00:49Z · status ready→active, branch
- 2026-12-12T09:00:57Z · cli_override, model_override
- 2026-12-12T09:14:42Z · message_queued at 2026-12-12T09:14:42.502Z
- 2026-12-12T09:14:42Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-12T09:19:42Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-12T09:22:09Z · queued message undelivered for 7m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-12T09:22:09Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Implementing core logic: updating `blockingMainDirtyPaths`, `evaluateMainCleanCheck`, preflight gathering, and publish-path handling. · stderr: (empty)
- 2026-12-12T09:22:09Z · message_delivered: 1 message(s)
- 2026-12-12T09:24:43Z · message_queued at 2026-12-12T09:24:43.251Z
- 2026-12-12T09:24:44Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-12T09:27:54Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-12T09:27:54Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: The prior check was aborted without output. Running the scoped check again and waiting for it to finish. · stderr: (empty)
- 2026-12-12T09:27:54Z · message_delivered: 1 message(s)
- 2026-12-12T09:29:42Z · message_queued at 2026-12-12T09:29:42.597Z
- 2026-12-12T09:29:42Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-12T09:32:54Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-12T09:32:54Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: The prior check was aborted without output. Running the scoped check again and waiting for it to finish. · stderr: (empty)
- 2026-12-12T09:32:54Z · message_delivered: 1 message(s)
- 2026-12-12T09:34:42Z · message_queued at 2026-12-12T09:34:42.557Z
- 2026-12-12T09:34:42Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-12T09:37:54Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-12T09:37:54Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: The prior check was aborted without output. Running the scoped check again and waiting for it to finish. · stderr: (empty)
- 2026-12-12T09:37:55Z · message_delivered: 1 message(s)
- 2026-12-12T09:39:42Z · CTO nudge: held — handoff gate is running
- 2026-12-12T10:02:23Z · status active→review
- 2026-12-12T10:02:25Z · message_queued at 2026-12-12T10:02:25.470Z
- 2026-12-12T10:02:26Z · note: shots: skipped — Docs site skipped: no docs shot declared
- 2026-12-12T10:04:13Z · note: review pass 1: needs some work
- 2026-12-12T10:04:14Z · status review→active
- 2026-12-12T10:04:17Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-12T10:05:07Z · message_delivered: 1 message(s)
- 2026-12-12T10:09:43Z · CTO nudge: held — handoff gate is running
- 2026-12-12T10:36:44Z · message_queued at 2026-12-12T10:36:44.444Z
- 2026-12-12T10:36:47Z · message_delivered: 1 message(s)
- 2026-12-12T10:39:43Z · CTO nudge: held — remote validation is running
- 2026-12-12T10:56:03Z · note: handoff requested (ui-review)
- 2026-12-12T10:59:43Z · CTO nudge: held — handoff gate is running
- 2026-12-12T11:25:11Z · message_queued at 2026-12-12T11:25:11.609Z
- 2026-12-12T11:25:14Z · handoff failed · ui-review handoff failed at commit · timed out after waiting for the running check to finish; the check still holds the task worktree. Request handoff again once it has finished
- 2026-12-12T11:28:12Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-12T11:28:12Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Confirming the worktree is clean; full `repoos check` is at ~92/621. Running focused branch tests and monitoring the full check. · stderr: (empty)
- 2026-12-12T11:28:15Z · orphaned run process stopped · pid 89076 · sleep 120 · cpu 0s · age 2m
- 2026-12-12T11:29:38Z · message_delivered: 1 message(s)
- 2026-12-12T11:29:47Z · message_queued at 2026-12-12T11:29:47.462Z
- 2026-12-12T11:29:48Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-12T11:30:27Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-12T11:33:00Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-12T11:33:02Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Worktree is clear (no active check or gate lock). Running a full scoped `repoos check` to completion, then requesting handoff. · stderr: (empty)
- 2026-12-12T11:33:05Z · note: handoff requested (cli)
- 2026-12-12T11:33:18Z · orphaned run process stopped · pid 2031 · ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=15 -o ServerAliveInterval · cpu 0s · age 24s
- 2026-12-12T11:33:43Z · message_delivered: 1 message(s)
- 2026-12-12T11:34:47Z · CTO nudge: held — handoff gate is running
- 2026-12-12T11:54:25Z · status active→review
- 2026-12-12T11:54:26Z · message_queued at 2026-12-12T11:54:26.302Z
- 2026-12-12T11:54:27Z · note: shots: skipped — Docs site skipped: no docs shot declared
- 2026-12-12T11:55:06Z · note: review pass 2: good to go
- 2026-12-12T12:07:06Z · close-out gate completed in 567s
- 2026-12-12T12:07:43Z · status done→done, release:success
- 2026-12-12T12:15:16Z · message_dropped: 1 queued message(s) discarded — task is done
