---
id: "1331"
title: Make host-dependent tests independent of the machine they run on
type: bug
status: done
priority: p2
area: core
merged_commit: f8fff48c8024ebe6b7e26c37dd10880f94251ba3
assigned_to: ai
created_by: t@t
branch: feat/make-host-dependent-tests-independent-of
cli_override: cursor
model_override: grok-4.7-low
created_at: "2026-12-10T02:11:52Z"
updated_at: "2026-12-10T11:13:40Z"
last_close_out_gate_ms: 649482
last_close_out_gate_at: "2026-12-10T11:11:15.250Z"
review_passes: 3
review_rounds: 2
last_check_failure: "repoos check at 2026-12-10T09:05:54.711Z: repoos check failed: reused check inputs changed during handoff — run the check again"
handoff_signal_retry_count: 2
dev_error_count: 1
---
## Problem
Several tests pass or fail depending on the live state of the host, which makes close-outs flaky: `tests/servers-command.test.ts` > "groups running, inactive, and stale entries, deduplicates roots, and omits removed roots" failed on a host with real RepoOS servers registered; `tests/debugger-integration.test.ts` > "does not re-broadcast a turn the panel already drew optimistically (#0443)" failed under load; `src/ui-app/tests/local-resource-gates.test.ts` cases for the slot pool fail with slot timeouts when other checks hold real slots in `~/.repoos/local-check-slots`.

## Desired UX
These tests use temporary state (temp registry dir, temp slot root, deterministic waits) and give the same result on an idle and a busy machine.

## Acceptance criteria
- [ ] The three tests above pass repeatedly while another `repoos check` and a registered server run on the same host
- [ ] No test reads the real `~/.repoos` registry or slot directories; use the existing env overrides (`REPOOS_LOCAL_CHECK_SLOT_HOME`, registry dir override) and add one where missing
- [ ] Replace fixed sleeps with event waits where the failure was a timing assertion
- [ ] Run each fixed test 20 times in a loop and record the result in the report

## Notes for AI
Read docs/debugging-check-failures.md first. Remove races, do not widen timeouts. If a test cannot be isolated, say why in the report instead of skipping it.

## Activity

- 2026-12-10T02:11:52Z · created · t@t
- 2026-12-10T02:20:19Z · cli_override, model_override
- 2026-12-10T02:20:33Z · status inbox→ready
- 2026-12-10T02:20:40Z · status ready→active, branch
- 2026-12-10T02:26:09Z · message_queued at 2026-12-10T02:26:09.961Z
- 2026-12-10T02:26:45Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-10T02:31:54Z · message_queued at 2026-12-10T02:31:54.696Z
- 2026-12-10T02:34:34Z · watchdog: restarting engineer because a queued message waited 8m with no live process
- 2026-12-10T02:38:32Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-10T02:44:00Z · watchdog: auto-surfaced stuck task · status active→ready · agent exited without emitting the handoff signal · next step: the handoff signal may not have been detected — ask the agent to put `::repoos-handoff-ready::` at the start of a line (preferably alone) after checks pass
- 2026-12-10T03:12:03Z · message_delivered: 2 message(s)
- 2026-12-10T03:47:09Z · agent exited with an error (claude) · the agent process exited with an error — open the task to see the full output
- 2026-12-10T05:39:22Z · status ready→active, needs_input
- 2026-12-10T06:16:55Z · watchdog: check wait escalated · waiting: waiting for a local check slot (1 ahead, position 2); waiting behind #1324 check (pid 46851, alive); slot holder 83382 is dead for 5s · next step: investigate the abnormal wait; the flag clears when the check starts
- 2026-12-10T06:17:10Z · watchdog: check wait ended or recovered — cleared needs_input
- 2026-12-10T06:38:43Z · CTO nudge: held — handoff gate is running
- 2026-12-10T07:06:14Z · message_queued at 2026-12-10T07:06:14.955Z
- 2026-12-10T07:06:17Z · message_delivered: 1 message(s)
- 2026-12-10T07:06:18Z · orphaned run process stopped · pid 54987 · bun run smoke · cpu 0s · age 8s
- 2026-12-10T07:17:40Z · body
- 2026-12-10T07:23:45Z · CTO nudge: held — handoff gate is running
- 2026-12-10T07:43:01Z · status active→review
- 2026-12-10T07:43:02Z · message_queued at 2026-12-10T07:43:02.236Z
- 2026-12-10T07:43:02Z · note: shots: skipped — visible change, no screenshots — the diff (7 changed paths) matches no capture target; configure a target or record a manual visual check
- 2026-12-10T07:43:51Z · note: review pass 1: needs some work
- 2026-12-10T07:43:51Z · message_delivered: 1 message(s)
- 2026-12-10T07:43:52Z · status review→active
- 2026-12-10T07:56:49Z · body
- 2026-12-10T08:29:23Z · body
- 2026-12-10T08:47:08Z · body
- 2026-12-10T08:53:45Z · CTO nudge: held — handoff gate is running
- 2026-12-10T08:57:07Z · message_queued at 2026-12-10T08:57:07.790Z
- 2026-12-10T08:58:49Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-10T09:00:21Z · watchdog: restarting engineer because a queued message waited 3m with no live process
- 2026-12-10T09:00:40Z · message_delivered: 1 message(s)
- 2026-12-10T09:01:17Z · status active→review
- 2026-12-10T09:01:40Z · note: shots: skipped — visible change, no screenshots — the diff (8 changed paths) matches no capture target; configure a target or record a manual visual check
- 2026-12-10T09:05:51Z · message_queued at 2026-12-10T09:05:51.329Z
- 2026-12-10T09:05:52Z · note: review pass 2: needs some work
- 2026-12-10T09:05:53Z · message_delivered: 1 message(s)
- 2026-12-10T09:05:54Z · message_queued at 2026-12-10T09:05:54.345Z
- 2026-12-10T09:05:55Z · status review→active
- 2026-12-10T09:05:59Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-10T09:26:58Z · engineer stopped by request
- 2026-12-10T09:27:02Z · cli_override, model_override
- 2026-12-10T09:27:09Z · orphaned run process stopped · pid 83794 · /opt/homebrew/Cellar/bun/1.4.2/bin/bun /Users/nick/code/nick/repoos/dist/core/heavy-wrap.js vitest r · cpu 0s · age 1m
- 2026-12-10T09:28:20Z · model_override
- 2026-12-10T09:28:22Z · message_delivered: 1 message(s)
- 2026-12-10T09:38:52Z · message_queued at 2026-12-10T09:38:52.104Z
- 2026-12-10T09:38:52Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-10T09:41:53Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-10T09:41:56Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Continuing task #1331: assessing worktree state, merge conflicts, and test fixes. · stderr: (empty)
- 2026-12-10T09:43:50Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-10T09:49:23Z · watchdog: auto-surfaced stuck task · status active→review · agent exited without emitting the handoff signal · next step: the handoff signal may not have been detected — ask the agent to put `::repoos-handoff-ready::` at the start of a line (preferably alone) after checks pass
- 2026-12-10T09:49:34Z · note: handoff requested (cli)
- 2026-12-10T09:54:10Z · CTO nudge: held — handoff gate is running
- 2026-12-10T09:55:43Z · message_delivered: 1 message(s)
- 2026-12-10T10:12:31Z · status active→review
- 2026-12-10T10:12:33Z · message_queued at 2026-12-10T10:12:33.368Z
- 2026-12-10T10:12:34Z · note: shots: skipped — visible change, no screenshots — the diff (10 changed paths) matches no capture target; configure a target or record a manual visual check
- 2026-12-10T10:14:08Z · note: review pass 3: good to go
- 2026-12-10T11:11:15Z · close-out gate completed in 649s
- 2026-12-10T11:12:24Z · message_dropped: 1 queued message(s) discarded — task is done
- 2026-12-10T11:13:40Z · status done→done, release:success
