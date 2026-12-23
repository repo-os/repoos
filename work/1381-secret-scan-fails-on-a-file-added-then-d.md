---
id: "1381"
title: Secret scan fails on a file added then deleted on the same branch
type: bug
status: done
priority: p1
area: core
merged_commit: ce47e60a7a053e7fbf830f4754cac155dc3b3cfe
assigned_to: ai
created_by: t@t
branch: feat/secret-scan-fails-on-a-file-added-then-d
created_at: "2026-12-22T15:27:39Z"
updated_at: "2026-12-23T07:52:16Z"
last_close_out_gate_ms: 1049447
last_close_out_gate_at: "2026-12-23T07:21:13.273Z"
review_passes: 1
handoff_signal_retry_count: 1
last_check_failure: "repoos check at 2026-12-22T18:37:25.763Z: repoos check failed: server-side finalization timed out (deadline exceeded)"
---
## Why
#1379 failed close-out ten times on 2026-12-22. The branch added a test file in one commit and deleted it in the next. The branch-artifacts step then reported: Secret scan did not finish (fail-closed): src/ui-app/tests/mobile-hub-add-server-stale.test.ts: could not read blob at adding commit (.repoos/logs/integration/1379-1.log). See gitAddingCommitForPath / readBranchIntroducedBlob in src/core/branch-artifact-guard.ts. The pre-squash branch is kept at refs/backup/1379-before-squash.

The handoff and review also passed, so the failure only appeared at close-out.

## Acceptance criteria
- A branch that adds a file and later deletes it passes the scan when the content is clean, including in the close-out merge candidate.
- The added-then-deleted content is still scanned: a secret in it still fails.
- The same check runs before review sign-off (handoff or repoos landable), so it cannot first appear at close-out.
- A regression test covers each of the above.

## Notes for AI
Stay fail-closed for blobs that are really unreadable. Find the actual reason the blob read fails before changing it.

## Problem
#1379 failed close-out repeatedly on 2026-12-22. The branch added a test file in one commit and deleted it in the next, and the branch-artifacts secret scan failed closed: could not read blob at adding commit. Review had already passed.

## Activity

- 2026-12-22T15:27:39Z · created · t@t
- 2026-12-22T15:27:40Z · needs_input
- 2026-12-22T15:27:55Z · body: Problem (added)
- 2026-12-22T15:27:55Z · needs_input
- 2026-12-22T15:37:56Z · status inbox→ready
- 2026-12-22T15:38:02Z · status ready→active, branch
- 2026-12-22T15:50:21Z · body
- 2026-12-22T16:31:24Z · message_queued at 2026-12-22T16:31:24.929Z
- 2026-12-22T16:31:25Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-22T16:36:10Z · queued message undelivered for 5m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-22T16:36:11Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code unknown) · last assistant: Tests continue to pass in the emitted results, including the branch-artifact test file. The check is still working through the broad changed-path suite; I’ll wait for its summary and the smoke step. · stderr: Reading additional input from stdin...
- 2026-12-22T16:36:12Z · message_delivered: 1 message(s)
- 2026-12-22T16:36:22Z · message_queued at 2026-12-22T16:36:22.301Z
- 2026-12-22T16:36:23Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-22T16:40:41Z · queued message undelivered for 4m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-22T16:40:41Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code unknown) · last assistant: The required scoped check has started and selected the two changed paths. It is currently in RepoOS’s remote validation phase; I’m keeping the check running until it reports a final result. · stderr: 2026-12-22T16:36:27.598373Z ERROR codex_core::tools::router: error=write_stdin failed: Unknown process id 1788
- 2026-12-22T16:40:42Z · message_delivered: 1 message(s)
- 2026-12-22T16:41:21Z · message_queued at 2026-12-22T16:41:21.942Z
- 2026-12-22T16:41:22Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-22T16:46:05Z · queued message undelivered for 5m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-22T16:46:06Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code unknown) · last assistant: The second attempt is retrying on the alternate remote runner after the first host failed. It has not produced a check verdict yet, so I’m waiting for the retry rather than handing off an unverified tree. · stderr: 2026-12-22T16:40:52.013574Z ERROR codex_core::tools::router: error=write_stdin failed: Unknown process id 18536
- 2026-12-22T16:46:07Z · message_delivered: 1 message(s)
- 2026-12-22T16:46:23Z · message_queued at 2026-12-22T16:46:23.712Z
- 2026-12-22T16:46:24Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-22T16:46:38Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: The implementation and regression tests are in place, and the report draft is at [1381.md](/Users/nick/code/nick/repoos-worktrees/feat/secret-scan-fails-on-a-file-added-then-d/.repoos/engineering-report-drafts/1381.md). I can’t confirm the… · stderr: 2026-12-22T16:46:25.204119Z ERROR codex_core::util: Custom tool call output is missing for call id: call_0b2d39d5c5014ebbb46f0dffd0ea0035
- 2026-12-22T16:46:39Z · message_delivered: 1 message(s)
- 2026-12-22T16:49:53Z · watchdog: check wait escalated · waiting: waiting for serialized local fallback (1 ahead, position 2); slot holder 23327 is dead for 4m · next step: investigate the abnormal wait; the flag clears when the check starts
- 2026-12-22T16:51:38Z · watchdog: check wait ended or recovered — cleared needs_input
- 2026-12-22T16:54:29Z · message_queued at 2026-12-22T16:54:29.727Z
- 2026-12-22T16:54:30Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-22T16:56:36Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-22T17:10:09Z · CTO nudge: held — handoff gate is running
- 2026-12-22T17:34:45Z · message_queued at 2026-12-22T17:34:45.995Z
- 2026-12-22T17:34:48Z · message_delivered: 1 message(s)
- 2026-12-22T18:01:27Z · CTO nudge: held — handoff gate is running
- 2026-12-22T18:37:20Z · message_queued at 2026-12-22T18:37:20.310Z
- 2026-12-22T19:09:47Z · watchdog: check wait escalated · waiting: system load is high (5.5× per CPU, limit 3×) — waiting for headroom before starting more work; wait exceeds the handoff deadline for 32m · next step: investigate the abnormal wait; the flag clears when the check starts
- 2026-12-23T01:16:22Z · watchdog: check wait ended or recovered — cleared needs_input
- 2026-12-23T01:16:22Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-23T02:15:40Z · message_overdue: still queued after 60m without being delivered
- 2026-12-23T02:15:44Z · message_queued at 2026-12-23T02:15:44.932Z
- 2026-12-23T02:16:54Z · message_delivered: 1 message(s)
- 2026-12-23T03:02:00Z · handoff_deferred: 1 queued message(s) must be read before review
- 2026-12-23T03:02:01Z · message_queued at 2026-12-23T03:02:01.198Z
- 2026-12-23T03:02:01Z · ↻ resuming engineer to read queued message
- 2026-12-23T03:02:02Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: no assistant message · stderr: 2026-12-23T02:17:00.173367Z ERROR codex_models_manager::manager: failed to refresh available models: request timed out 2026-12-23T02:17:06.978318Z ERROR codex_core::util: Custom tool call output is missing for call id: call_0b2d39d5c5014ebbb46f0dffd0ea0035 2026-12-23T02:18:17.140394Z ERROR codex_core::util: Custom too…
- 2026-12-23T03:02:02Z · message_delivered: 2 message(s)
- 2026-12-23T03:02:59Z · CTO nudge: held — handoff gate is running
- 2026-12-23T03:27:12Z · handoff failed · check failed after 2 automatic retries · repoos check failed: tests (1001.2s)
- 2026-12-23T03:27:13Z · message_queued at 2026-12-23T03:27:13.003Z
- 2026-12-23T03:27:20Z · orphaned run process stopped · pid 79492 · bun run smoke · cpu 0s · age 14s
- 2026-12-23T03:28:00Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-23T03:30:14Z · watchdog: restarting engineer because a queued message waited 3m with no live process
- 2026-12-23T03:30:20Z · message_delivered: 1 message(s)
- 2026-12-23T04:07:56Z · watchdog: check wait escalated · waiting: waiting for serialized local fallback (1 ahead, position 2); wait exceeds the handoff deadline for 30m · next step: investigate the abnormal wait; the flag clears when the check starts
- 2026-12-23T04:09:40Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: The code change and regression tests are in place, and the focused `branch-artifact-guard` test file passed. The required scoped `repoos check` has been waiting 30 minutes for the serialized local fallback, still at position 2 behind one c… · stderr: Reading additional input from stdin... 2026-12-23T03:30:26.376571Z ERROR codex_models_manager::manager: failed to refresh available models: request timed out 2026-12-23T03:30:41.422258Z ERROR rmcp::transport::worker: worker quit with fatal: Transport channel closed, when Client(HttpRequest(HttpRequest("http/request fa…
- 2026-12-23T06:24:09Z · needs_input
- 2026-12-23T06:24:24Z · watchdog: check wait escalated · waiting: waiting for serialized local fallback (1 ahead, position 2); wait exceeds the handoff deadline for 2h 46m · next step: investigate the abnormal wait; the flag clears when the check starts
- 2026-12-23T06:43:11Z · body
- 2026-12-23T06:43:26Z · watchdog: check wait ended or recovered — cleared needs_input
- 2026-12-23T06:48:13Z · message_queued at 2026-12-23T06:48:13.528Z
- 2026-12-23T06:48:13Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-23T06:53:02Z · status active→review
- 2026-12-23T06:53:03Z · message_queued at 2026-12-23T06:53:03.594Z
- 2026-12-23T06:53:03Z · note: shots: skipped — visible change, no screenshots — the diff (4 changed paths) matches no capture target; configure a target or record a manual visual check
- 2026-12-23T06:59:23Z · note: review pass 1: good to go
- 2026-12-23T07:21:13Z · close-out gate completed in 1049s
- 2026-12-23T07:23:07Z · status done→done, release:success
- 2026-12-23T07:52:16Z · message_dropped: 1 queued message(s) discarded — task is done
