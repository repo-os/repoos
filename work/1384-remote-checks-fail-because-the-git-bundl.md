---
id: "1384"
title: Remote checks fail because the git bundle times out after 120s
type: bug
status: done
priority: p0
area: [server, core]
merged_commit: e0fafae13fa6807ba8621949e96c7428fd744fbe
assigned_to: ai
created_by: t@t
branch: feat/remote-checks-fail-because-the-git-bundl
created_at: "2026-12-23T03:39:06Z"
updated_at: "2026-12-23T08:20:24Z"
last_close_out_gate_ms: 746074
last_close_out_gate_at: "2026-12-23T08:16:22.263Z"
review_passes: 3
review_rounds: 1
routing_switches: 1
handoff_signal_retry_count: 2
---
## Problem
Most remote validation runs since 2026-12-21 ended as infra with: git bundle failed: no output (48 on thinkpad, 36 on bee). Each one falls back to a local check on the laptop, which runs one at a time and takes 3 to 30 minutes, so tasks wait for hours. On 2026-12-23 a full git bundle of HEAD took 95s and 247MB on a loaded machine; the limit in bundleRepo (src/server/remote-validation.ts) is 120s. The repo had 131,126 loose objects (2.19 GiB).

## Acceptance criteria
- Bundling does not fail just because the machine is busy: the time limit fits the repo size or grows with progress.
- Find why a full-history bundle is built for hosts that keep a mirror, and send only new commits when the mirror has the base.
- A timeout says so in plain words instead of: no output.
- Loose objects are packed automatically, or the reason git auto maintenance is not running is fixed.
- Tests cover the timeout message and the incremental path.

## Notes for AI
Data is in the check_runs table of .repoos/checks.db. Do not delete history or prune unreachable objects.

## Manual check
Driver, 2026-12-23: called the message functions on the reviewed commit and read the text. There is no new UI element; these strings appear as plain check detail text. Not viewed in the running UI.
- git bundle timed out after 300 seconds
- git bundle failed with exit code 128 and no output
- git automatic packing timed out after 300 seconds

## Activity

- 2026-12-23T03:39:06Z · created · t@t
- 2026-12-23T03:39:48Z · status inbox→ready
- 2026-12-23T03:39:54Z · status ready→active, branch
- 2026-12-23T03:45:06Z · message_queued at 2026-12-23T03:45:06.846Z
- 2026-12-23T03:48:05Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-23T03:54:10Z · message_queued at 2026-12-23T03:54:10.153Z
- 2026-12-23T03:59:30Z · watchdog: auto-surfaced stuck task · status active→ready · agent exited without emitting the handoff signal · next step: the handoff signal may not have been detected — ask the agent to put `::repoos-handoff-ready::` at the start of a line (preferably alone) after checks pass
- 2026-12-23T04:58:58Z · body
- 2026-12-23T04:59:42Z · message_overdue: still queued after 60m without being delivered
- 2026-12-23T05:13:41Z · body
- 2026-12-23T05:17:48Z · handoff_deferred: 2 queued message(s) must be read before review
- 2026-12-23T05:17:48Z · message_queued at 2026-12-23T05:17:48.657Z
- 2026-12-23T05:17:49Z · ↻ resuming engineer to read queued message
- 2026-12-23T05:17:49Z · message_delivered: 3 message(s)
- 2026-12-23T05:18:20Z · message_queued at 2026-12-23T05:18:20.846Z
- 2026-12-23T06:24:00Z · status ready→active
- 2026-12-23T06:24:03Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-23T06:24:08Z · message_overdue: still queued after 60m without being delivered
- 2026-12-23T06:24:08Z · message_delivered: 1 message(s)
- 2026-12-23T06:38:13Z · message_queued at 2026-12-23T06:38:13.675Z
- 2026-12-23T06:38:13Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-23T06:41:25Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-23T06:41:26Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code unknown) · last assistant: The changed-path run is still progressing through the test set; the remote build passed and the bundle-related tests have passed so far. I’m letting the full scoped suite and remaining check steps finish. · stderr: Reading additional input from stdin... 2026-12-23T06:24:14.277856Z ERROR codex_models_manager::manager: failed to refresh available models: request timed out
- 2026-12-23T06:41:26Z · message_delivered: 1 message(s)
- 2026-12-23T06:43:13Z · CTO nudge: held — handoff gate is running
- 2026-12-23T06:58:09Z · status active→review
- 2026-12-23T06:58:10Z · message_queued at 2026-12-23T06:58:10.600Z
- 2026-12-23T06:58:11Z · note: shots: skipped — the diff (4 changed paths) touches no capture target's globs — no UI change to capture
- 2026-12-23T07:03:28Z · note: review pass 1: needs some work
- 2026-12-23T07:03:30Z · message_delivered: 1 message(s)
- 2026-12-23T07:03:30Z · status review→active
- 2026-12-23T07:22:48Z · body
- 2026-12-23T07:28:13Z · CTO nudge: held — handoff gate is running
- 2026-12-23T07:52:15Z · status active→review
- 2026-12-23T07:52:17Z · message_queued at 2026-12-23T07:52:17.217Z
- 2026-12-23T07:52:17Z · note: shots: skipped — visible change, no screenshots — the diff (6 changed paths) matches no capture target; configure a target or record a manual visual check
- 2026-12-23T07:56:27Z · note: review pass 2: needs some work
- 2026-12-23T08:00:41Z · body: Manual check (added)
- 2026-12-23T08:03:09Z · note: review pass 3: good to go
- 2026-12-23T08:16:22Z · close-out gate completed in 746s
- 2026-12-23T08:18:58Z · status done→done, release:success
- 2026-12-23T08:20:24Z · message_dropped: 1 queued message(s) discarded — task is done
