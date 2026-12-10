---
id: "1333"
title: "Docs staleness sweep: AGENTS.md, docs/ and user-docs/ vs current CLI and behaviour"
type: chore
status: done
priority: p3
area: docs
merged_commit: 2e5fe7ec21f0937a4f48a4a235383404e363b2cd
assigned_to: ai
created_by: t@t
branch: feat/docs-staleness-sweep-agents-md-docs-and-
cli_override: opencode
model_override: opencode-go/deepseek-v4.1-flash
created_at: "2026-12-10T02:12:05Z"
updated_at: "2026-12-10T13:19:19Z"
last_close_out_gate_ms: 232009
last_close_out_gate_at: "2026-12-10T13:18:57.930Z"
review_passes: 1
last_check_failure: "repoos check at 2026-12-10T10:58:01.441Z: repoos check failed: tests — Test Files 1 failed | 3 passed (4)"
---
## Problem
`repoos check` does not catch docs that drifted from the code. Recent changes (close-out failure retry, `repoos hold`, shared Android host, built-in deploy runner, hand-fix rule) make drift likely. AGENTS.md says broad staleness sweeps are a periodic job whose findings become tasks.

## Desired UX
A short report of confirmed stale statements, each fixed or filed.

## Acceptance criteria
- [ ] Compare `user-docs/cli.md` with `repoos --help` and each subcommand's `--help`; fix any missing, renamed or removed command/flag
- [ ] Compare `AGENTS.md` rules that cite paths, commands or task numbers with the repo; fix moved paths and dead references (AGENTS.md must stay under 30 KB, see src/core/agents-md-size.test.ts)
- [ ] Spot-check 10 pages in `docs/` that name functions or files and fix wrong ones
- [ ] Write the findings to docs/ as a dated note (what was checked, what was fixed, what was left); file a task for anything too big

## Notes for AI
Only fix statements you can prove wrong against the code. Do not rewrite style. Do not edit work/*.md.

## Activity

- 2026-12-10T02:12:05Z · created · t@t
- 2026-12-10T09:09:08Z · cli_override, model_override
- 2026-12-10T09:09:26Z · status inbox→ready
- 2026-12-10T09:09:50Z · status ready→active, branch
- 2026-12-10T09:18:57Z · CTO nudge: held — handoff gate is running
- 2026-12-10T09:27:24Z · cli_override, model_override
- 2026-12-10T09:28:13Z · message_queued at 2026-12-10T09:28:13.827Z
- 2026-12-10T09:28:21Z · cli_override, model_override
- 2026-12-10T09:28:22Z · message_delivered: 1 message(s)
- 2026-12-10T09:28:58Z · engineer stopped by request
- 2026-12-10T09:54:12Z · CTO nudge: held — handoff gate is running
- 2026-12-10T09:55:46Z · message_queued at 2026-12-10T09:55:46.732Z
- 2026-12-10T09:59:27Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-10T10:04:33Z · watchdog: auto-surfaced stuck task · status active→review · agent exited without emitting the handoff signal · next step: the handoff signal may not have been detected — ask the agent to put `::repoos-handoff-ready::` at the start of a line (preferably alone) after checks pass
- 2026-12-10T10:04:34Z · note: handoff requested (cli)
- 2026-12-10T10:08:06Z · message_queued at 2026-12-10T10:08:06.682Z
- 2026-12-10T10:08:07Z · handoff failed · task-file handoff failed at check · repoos check failed: ui-smoke — UI smoke test failed: smoke fixture task card: waitForFunction: Timeout 40000ms exceeded.
- 2026-12-10T10:12:11Z · message_delivered: 2 message(s)
- 2026-12-10T10:19:04Z · message_queued at 2026-12-10T10:19:04.302Z
- 2026-12-10T10:19:04Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-10T10:22:08Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-10T10:22:10Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 130) · last assistant: The failure is the known UI-smoke-under-load flake (#1332) while the pressure guard reports critical. Let me reproduce the step in isolation to see whether it's load-only. · stderr: (empty)
- 2026-12-10T10:22:26Z · message_delivered: 1 message(s)
- 2026-12-10T10:24:28Z · message_queued at 2026-12-10T10:24:28.616Z
- 2026-12-10T10:24:35Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-10T10:27:32Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-10T10:27:38Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 130) · last assistant: The failure is the known UI-smoke-under-load flake (#1332) while the pressure guard reports critical. Let me reproduce the step in isolation to see whether it's load-only. · stderr: (empty)
- 2026-12-10T10:29:29Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-10T10:46:15Z · message_delivered: 1 message(s)
- 2026-12-10T10:49:36Z · CTO nudge: held — handoff gate is running
- 2026-12-10T10:57:58Z · message_queued at 2026-12-10T10:57:58.007Z
- 2026-12-10T10:58:01Z · message_delivered: 1 message(s)
- 2026-12-10T10:59:30Z · message_queued at 2026-12-10T10:59:30.522Z
- 2026-12-10T10:59:30Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-10T11:02:36Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-10T11:02:38Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 130) · last assistant: The failed run shows six `handoff.test.ts` cases failed while the rest of the suite passed. I'll run that file in isolation to determine whether this is the same load flake or a real break. · stderr: (empty)
- 2026-12-10T11:02:39Z · message_delivered: 1 message(s)
- 2026-12-10T11:04:32Z · message_queued at 2026-12-10T11:04:32.279Z
- 2026-12-10T11:04:32Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-10T11:09:31Z · CTO nudge: held — handoff gate is running
- 2026-12-10T11:12:23Z · handoff failed · check failed after 2 automatic retries · repoos check failed: ui-smoke — UI smoke test failed: smoke fixture task card: waitForFunction: Timeout 40000ms exceeded.
- 2026-12-10T11:12:24Z · message_queued at 2026-12-10T11:12:24.593Z
- 2026-12-10T11:14:31Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-10T11:15:29Z · watchdog: restarting engineer because a queued message waited 3m with no live process
- 2026-12-10T11:15:34Z · message_delivered: 1 message(s)
- 2026-12-10T11:57:09Z · watchdog: check wait escalated · waiting: waiting for serialized local fallback (1 ahead, position 2); wait exceeds the handoff deadline for 30m · next step: investigate the abnormal wait; the flag clears when the check starts
- 2026-12-10T11:59:50Z · watchdog: check wait ended or recovered — cleared needs_input
- 2026-12-10T11:59:53Z · CTO nudge: held — handoff gate is running
- 2026-12-10T12:09:03Z · message_queued at 2026-12-10T12:09:03.442Z
- 2026-12-10T12:10:07Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-10T12:12:05Z · watchdog: restarting engineer because a queued message waited 3m with no live process
- 2026-12-10T12:12:13Z · message_delivered: 1 message(s)
- 2026-12-10T12:20:04Z · CTO nudge: held — handoff gate is running
- 2026-12-10T12:23:13Z · message_queued at 2026-12-10T12:23:13.652Z
- 2026-12-10T12:25:04Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-10T12:26:23Z · watchdog: restarting engineer because a queued message waited 3m with no live process
- 2026-12-10T12:27:46Z · message_delivered: 1 message(s)
- 2026-12-10T12:35:06Z · CTO nudge: held — handoff gate is running
- 2026-12-10T12:37:19Z · status active→review
- 2026-12-10T12:37:21Z · message_queued at 2026-12-10T12:37:21.834Z
- 2026-12-10T12:37:23Z · note: shots: skipped — Docs site skipped: no docs shot declared
- 2026-12-10T12:39:24Z · note: review pass 1: good to go
- 2026-12-10T13:18:57Z · close-out gate completed in 232s
- 2026-12-10T13:19:15Z · message_dropped: 1 queued message(s) discarded — task is done
- 2026-12-10T13:19:19Z · status done→done, release:success
