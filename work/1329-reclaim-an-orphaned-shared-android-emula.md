---
id: "1329"
title: Reclaim an orphaned shared Android emulator when the project that started it has crashed
type: feature
status: done
priority: p3
area: infra
merged_commit: 7a22f1dd177d19c78e50ee75c7fa06d6aeae515b
assigned_to: ai
created_by: t@t
branch: feat/reclaim-an-orphaned-shared-android-emula
cli_override: opencode
model_override: opencode-go/glm-5.3-flash
created_at: "2026-12-10T01:15:19Z"
updated_at: "2026-12-10T20:36:38Z"
last_close_out_gate_ms: 1676248
last_close_out_gate_at: "2026-12-10T20:31:00.881Z"
review_passes: 1
last_check_failure: "repoos check at 2026-12-10T18:34:21.818Z: repoos check failed: ui-smoke — UI smoke test failed: smoke fixture task card: waitForFunction: Timeout 40000ms exceeded."
---
## Problem
#1324 counts the host's shared emulator once in the heavy-job budget by observing `~/bin/emu status`. If the project that started it crashes, the emulator keeps running and counting (it is real memory load) until an operator runs `emu stop`; at a one-slot limit every unmarked heavy check then waits or times out. `emu status` records no starter, so RepoOS cannot tell the emulator is orphaned.

## Desired UX
The `emu` wrapper records its starter (pid + start token + project) when it starts the emulator; RepoOS treats the emulator as orphaned when that starter is dead and no marked check is running, and stops it (or reports it clearly) instead of blocking the host.

## Acceptance criteria
- [ ] Wrapper change documented in user-docs/shared-android-host.md and the reference script on bee (human-applied; agents must not edit ~/bin/emu on bee)
- [ ] RepoOS reclaim/report rule with tests: dead starter => orphaned; live starter => untouched
- [ ] Does not change pressureGuard thresholds

## Notes for AI
Depends on #1324 landing. See docs/shared-android-accounting.md.

The human-applied wrapper part (deploying the starter-file writer on bee's `~/bin/emu`) is split into #1342 (human task, depends on this one); agents must not edit ~/bin/emu on bee.

Server-side finalization check failed twice with ui-smoke "smoke fixture task card: waitForFunction: Timeout 40000ms exceeded" — this is the known smoke-under-load flake tracked as #1332 (same waitForFunction signature, triggered by concurrent checks on the host). Local verification passes: scoped `repoos check --changed main` green twice, isolated `repoos check --step ui-smoke` green, all 35 local-resource-gates tests pass. The branch touches no UI code; not fixable on this task without scope creep.

## Activity

- 2026-12-10T01:15:19Z · created · t@t
- 2026-12-10T17:09:48Z · cli_override, model_override
- 2026-12-10T17:09:55Z · status inbox→ready
- 2026-12-10T17:10:17Z · status ready→active, branch
- 2026-12-10T17:10:47Z · message_queued at 2026-12-10T17:10:47.577Z
- 2026-12-10T17:11:49Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-10T17:18:04Z · queued message undelivered for 7m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-10T17:18:05Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Implementing starter JSON reclaim logic and updating docs and tests. · stderr: (empty)
- 2026-12-10T17:18:07Z · message_delivered: 1 message(s)
- 2026-12-10T17:26:51Z · message_queued at 2026-12-10T17:26:51.635Z
- 2026-12-10T17:26:52Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-10T17:29:52Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-10T17:29:54Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Continuing RepoOS-only implementation with fake wrappers in tests—no changes on bee. · stderr: (empty)
- 2026-12-10T17:29:56Z · message_delivered: 1 message(s)
- 2026-12-10T17:31:51Z · message_queued at 2026-12-10T17:31:51.297Z
- 2026-12-10T17:31:51Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-10T17:34:54Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-10T17:34:54Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Continuing RepoOS-only implementation with fake wrappers in tests—no changes on bee. · stderr: (empty)
- 2026-12-10T17:34:55Z · message_delivered: 1 message(s)
- 2026-12-10T17:36:50Z · message_queued at 2026-12-10T17:36:50.023Z
- 2026-12-10T17:36:50Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-10T17:39:08Z · engineer stopped by request
- 2026-12-10T17:39:11Z · cli_override, model_override
- 2026-12-10T17:39:12Z · orphaned run process stopped · pid 49355 · /opt/homebrew/bin/bun /Users/nick/.bun/bin/repoos check · cpu 2s · age 3m
- 2026-12-10T17:39:22Z · message_delivered: 1 message(s)
- 2026-12-10T17:52:42Z · body: Notes for AI (added 1)
- 2026-12-10T17:52:43Z · message_queued at 2026-12-10T17:52:43.089Z
- 2026-12-10T17:53:33Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: All remaining work is done pending the check: - **Code** (from the prior session's WIP checkpoint, reviewed and verified this session): `src/core/cross-process-slots.ts` implements the starter-file contract — `readSharedAndroidStarter` par… · stderr: (empty)
- 2026-12-10T17:53:34Z · message_delivered: 1 message(s)
- 2026-12-10T17:54:01Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: My `repoos check` is still running: it passed the local install/build stage and is now queued for a validation slot on the shared check host (my self-check at priority 30 is waiting alongside task #1332's pre-review validation). The proces… · stderr: (empty)
- 2026-12-10T17:54:11Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-10T17:54:23Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: The scoped check is still running — it's mid-UI-build (4497 modules transformed, rendering chunks). This is the normal slow part of `repoos check` after the slot wait; no blocker, just progress. The process is alive and will finish on its … · stderr: (empty)
- 2026-12-10T17:56:49Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-10T17:56:59Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: Still in progress — the check has moved into the test suite (22/290 test files done, all passing so far). Nothing to do but let it finish; the local-resource-gates tests containing my new #1329 tests are later in the run. I'll hand off as … · stderr: (empty)
- 2026-12-10T18:01:50Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-10T18:02:01Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: Nearly done — 273/290 test files complete, zero failures so far. The remaining ~17 files include the local-resource-gates suite with the new #1329 reclaim tests. Waiting for the final verdict, then handing off. · stderr: (empty)
- 2026-12-10T18:03:07Z · body
- 2026-12-10T18:06:50Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-10T18:07:00Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: Still running — build phase (typecheck + UI build). The long steps are progressing normally; nothing is stuck. Waiting for the green result, then I'll hand off. · stderr: (empty)
- 2026-12-10T18:11:51Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-10T18:12:00Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: Test suite in progress — 89/290 test files done, all green so far. Waiting for completion, then handing off. · stderr: (empty)
- 2026-12-10T18:16:50Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-10T18:16:59Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: Tests finished — the check is now on the final steps (rendered-contrast audit running, UI smoke likely done). Almost there; waiting for the final verdict. · stderr: (empty)
- 2026-12-10T18:17:53Z · body
- 2026-12-10T18:21:50Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-10T18:22:08Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: On step 8 of 13 (rendered-contrast audit). Tests passed; only the final audit and smoke steps remain. Waiting for completion. · stderr: (empty)
- 2026-12-10T18:26:50Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-10T18:31:49Z · CTO nudge: held — handoff gate is running
- 2026-12-10T18:34:18Z · message_queued at 2026-12-10T18:34:18.499Z
- 2026-12-10T18:34:21Z · message_delivered: 1 message(s)
- 2026-12-10T18:35:13Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: The `ui-smoke` step is re-running in isolation now. Context: my full scoped check passed twice locally this session (including ui-smoke), the branch's diff touches only `src/core/cross-process-slots.ts`, tests, and docs — no UI app code — … · stderr: (empty)
- 2026-12-10T18:36:49Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-10T18:37:02Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: The isolated `ui-smoke` re-run is still going — it escalated to remote validation via Tailscale (the local check host had a problem, retrying on another host). That's the gate working as designed; I'll wait for its verdict and re-emit the … · stderr: (empty)
- 2026-12-10T18:41:50Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-10T18:42:48Z · body: Notes for AI (added 1)
- 2026-12-10T18:42:48Z · message_queued at 2026-12-10T18:42:48.861Z
- 2026-12-10T18:43:04Z · handoff_deferred: 1 queued message(s) must be read before review
- 2026-12-10T18:43:05Z · message_queued at 2026-12-10T18:43:05.333Z
- 2026-12-10T18:43:06Z · ↻ resuming engineer to read queued message
- 2026-12-10T18:43:06Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: This is exactly the known #1332 bug: "scripts/ui-smoke.mjs failed with 'waitForFunction: Timeout … exceeded' while the machine ran several checks at once" — a p2 bug another engineer is actively fixing. My branch has no UI code, and my iso… · stderr: (empty)
- 2026-12-10T18:43:07Z · message_delivered: 2 message(s)
- 2026-12-10T18:46:50Z · CTO nudge: held — handoff gate is running
- 2026-12-10T18:48:45Z · status active→review
- 2026-12-10T18:48:45Z · message_queued at 2026-12-10T18:48:45.942Z
- 2026-12-10T18:48:46Z · note: shots: skipped — Docs site skipped: no docs shot declared
- 2026-12-10T18:49:38Z · note: review pass 1: good to go
- 2026-12-10T19:54:21Z · message_overdue: still queued after 60m without being delivered
- 2026-12-10T20:31:00Z · close-out gate completed in 1676s
- 2026-12-10T20:36:13Z · status done→done, release:success
- 2026-12-10T20:36:38Z · message_dropped: 1 queued message(s) discarded — task is done
