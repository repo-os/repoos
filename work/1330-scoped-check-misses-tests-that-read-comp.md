---
id: "1330"
title: "Scoped check misses tests that read component source (found by #1319)"
type: bug
status: done
priority: p1
area: [core, cli]
merged_commit: 9dc7361ba09cb8bb63d29e3b8afba09d9405fe2a
assigned_to: ai
created_by: t@t
branch: feat/scoped-check-misses-tests-that-read-comp
cli_override: claude code
model_override: sonnet
created_at: "2026-12-10T02:11:46Z"
updated_at: "2026-12-10T06:40:42Z"
last_close_out_gate_ms: 3057691
last_close_out_gate_at: "2026-12-10T06:30:03.328Z"
review_passes: 1
last_check_failure: "repoos check at 2026-12-10T05:03:00.316Z: repoos check failed: tests — ⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[4/4]⎯"
handoff_signal_retry_count: 2
---
## Problem
`repoos check --changed main` selects tests by changed paths. #1318 changed `src/ui-app/src/components/IntegrationStatusBar.vue`, but tests that read that file's text (for example `src/ui-app/tests/mobile-touch-affordances.test.ts`, which regex-matches the component's CSS) were not selected. The task landed, main went red, and every later close-out failed until #1319 repaired three tests.

## Desired UX
A scoped check also runs tests that read a changed file by path or by content, not only tests that import it.

## Acceptance criteria
- [ ] Reproduce: change a component's CSS that a source-reading test pins; `repoos check --changed main` selects that test
- [ ] Selection covers tests that `readFileSync` a changed path, or a cheap documented fallback (for example run all `src/ui-app/tests/*` that mention the changed file's basename)
- [ ] A test proves the selection; the always-run safety suites are unchanged
- [ ] `user-docs/check.md` states how scoped selection works and its limits

## Notes for AI
Look at how `--changed` computes the test set (src/commands/check.ts, scripts/run-tests.mjs). Do not widen to "run everything". Keep it fast.

## Activity

- 2026-12-10T02:11:46Z · created · t@t
- 2026-12-10T02:19:45Z · cli_override, model_override
- 2026-12-10T02:19:57Z · status inbox→ready
- 2026-12-10T02:20:04Z · status ready→active, branch
- 2026-12-10T02:25:25Z · message_queued at 2026-12-10T02:25:25.980Z
- 2026-12-10T02:26:42Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-10T02:31:53Z · message_queued at 2026-12-10T02:31:53.504Z
- 2026-12-10T02:33:46Z · watchdog: restarting engineer because a queued message waited 8m with no live process
- 2026-12-10T02:35:42Z · message_delivered: 2 message(s)
- 2026-12-10T02:44:47Z · CTO nudge: held — machine under pressure (swap in/out 17.2 MB/s over 15.118 s (limit 1.0 MB/s) — holding new work until paging eases. Check Activity Monitor (Memory tab), `vm_stat 1`, or `memory_pressure -Q` on macOS; `/proc/pressure/memory` and `vmstat 1` on Linux.; system load is high (3.3× per CPU, limit 3×) — waiting for headroom before starting more work)
- 2026-12-10T02:56:09Z · CTO nudge: held — machine under pressure (swap in/out 3.9 MB/s over 28.425 s (limit 1.0 MB/s) — holding new work until paging eases. Check Activity Monitor (Memory tab), `vm_stat 1`, or `memory_pressure -Q` on macOS; `/proc/pressure/memory` and `vmstat 1` on Linux.; CPU idle is 5% (below 5%) — holding new work until the machine has idle CPU; system load is high (4.0× per CPU, limit 3×) — waiting for headroom before starting more work)
- 2026-12-10T03:03:30Z · message_queued at 2026-12-10T03:03:30.483Z
- 2026-12-10T03:03:31Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-10T03:06:30Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-10T03:06:56Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: The scoped check is running again with a 30-minute limit. I'm waiting for it to finish before handing off. · stderr: (empty)
- 2026-12-10T03:08:36Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-10T03:13:47Z · watchdog: auto-surfaced stuck task · status active→review · agent exited without emitting the handoff signal · next step: the handoff signal may not have been detected — ask the agent to put `::repoos-handoff-ready::` at the start of a line (preferably alone) after checks pass
- 2026-12-10T03:13:50Z · note: handoff requested (cli)
- 2026-12-10T03:17:47Z · watchdog: check wait escalated · waiting: waiting for serialized local fallback (1 ahead, position 2); wait exceeds the handoff deadline for 30m · next step: investigate the abnormal wait; the flag clears when the check starts
- 2026-12-10T03:40:56Z · watchdog: check wait ended or recovered — cleared needs_input
- 2026-12-10T03:42:39Z · message_queued at 2026-12-10T03:42:39.998Z
- 2026-12-10T03:42:40Z · handoff failed · task-file handoff failed at check · repoos check failed: rendered contrast audit errored: evaluate: Target page, context or browser has been closed
- 2026-12-10T03:42:43Z · orphaned run process stopped · pid 16944 · bun run --bun test -- --changed 55be96d2c · cpu 0s · age 9s
- 2026-12-10T03:42:58Z · orphaned run process stopped · pid 16964 · /opt/homebrew/Cellar/bun/1.4.2/bin/bun /Users/nick/code/nick/repoos-worktrees/feat/scoped-check-miss · cpu 30s · age 23s
- 2026-12-10T03:43:39Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-10T04:03:57Z · message_overdue: still queued after 60m without being delivered
- 2026-12-10T04:18:45Z · watchdog: restarting engineer because a queued message waited 75m with no live process
- 2026-12-10T04:19:04Z · message_overdue: still queued after 60m without being delivered
- 2026-12-10T04:19:11Z · message_delivered: 2 message(s)
- 2026-12-10T04:40:57Z · orphaned run process stopped · pid 51245 · /opt/homebrew/bin/bun run --bun test -- --changed main · cpu 0s · age 37s
- 2026-12-10T04:43:04Z · CTO nudge: held — handoff gate is running
- 2026-12-10T04:53:43Z · watchdog: check wait escalated · waiting: waiting for a local check slot (2 ahead, position 3); waiting behind #1322 check (pid 59259, alive); slot holder 83382 is dead for 10s · next step: investigate the abnormal wait; the flag clears when the check starts
- 2026-12-10T04:55:33Z · watchdog: check wait ended or recovered — cleared needs_input
- 2026-12-10T05:02:57Z · message_queued at 2026-12-10T05:02:57.334Z
- 2026-12-10T05:03:00Z · message_delivered: 1 message(s)
- 2026-12-10T05:08:21Z · CTO nudge: held — handoff gate is running
- 2026-12-10T05:25:38Z · status active→review
- 2026-12-10T05:25:40Z · message_queued at 2026-12-10T05:25:40.648Z
- 2026-12-10T05:25:47Z · note: shots: skipped — Docs site skipped: no docs shot declared
- 2026-12-10T05:27:10Z · note: review pass 1: good to go
- 2026-12-10T06:30:03Z · close-out gate completed in 3058s
- 2026-12-10T06:34:14Z · status done→done, release:success
- 2026-12-10T06:40:42Z · message_dropped: 1 queued message(s) discarded — task is done
