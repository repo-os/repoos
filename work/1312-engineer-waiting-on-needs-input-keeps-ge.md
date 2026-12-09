---
id: "1312"
title: Engineer waiting on needs-input keeps getting restarted by the watchdog and CTO monitor
type: bug
status: done
priority: p1
area: server
merged_commit: fb5400d8b60a49e63e9bfae317678f9bf24b7b02
assigned_to: ai
created_by: t@t
branch: feat/engineer-waiting-on-needs-input-keeps-ge
cli_override: codex
model_override: gpt-6-luna
created_at: "2026-12-07T01:26:56Z"
updated_at: "2026-12-09T17:57:22Z"
last_close_out_gate_ms: 2296413
last_close_out_gate_at: "2026-12-09T17:52:34.625Z"
review_passes: 1
last_check_failure: "repoos check at 2026-12-09T04:51:57.065Z: repoos check failed: · 20 step(s) · declared in repoos.toml (v1) · profile \"default\" · changed-path mode vs f58424002"
---
## Problem

#1311's engineer correctly asked for missing facts and stopped. The watchdog ("restarting engineer after 10m with no live process") and the CTO monitor ("restart-stalled-agent") kept restarting it, about 20 times between 2026-12-06 14:44Z and 17:47Z and still running the next morning, even after "escalated to needs_input". Each restart spends model quota and changes nothing.

Also seen on the same task: the stored `questions` value was split on commas, so one question about five apps became several fragments.

## Desired UX

A task waiting for the human's answer stays stopped, shows its question whole, and starts again only when the human replies or starts it.

## Acceptance criteria

- No automatic restart (watchdog, CTO monitor, crash or stall recovery) while a task is waiting on a human answer.
- A question containing commas is stored and shown as one question.
- Tests cover both.

## Notes for AI
- Evidence: the Activity section of work/1311-*.md.
- Server-side change only; no new UI.

## Activity

- 2026-12-07T01:26:56Z · created · t@t
- 2026-12-07T01:26:57Z · needs_input
- 2026-12-07T01:27:01Z · body: Notes for AI (added)
- 2026-12-07T01:27:01Z · needs_input
- 2026-12-09T04:03:22Z · cli_override, model_override
- 2026-12-09T04:03:26Z · status inbox→ready
- 2026-12-09T04:03:28Z · status ready→active, branch
- 2026-12-09T04:27:45Z · body
- 2026-12-09T04:28:46Z · CTO nudge: held — handoff gate is running
- 2026-12-09T04:36:51Z · orphaned run process stopped · pid 54092 · sleep 60 · cpu 0s · age 17s
- 2026-12-09T04:36:51Z · orphaned run process stopped · pid 54249 · sleep 60 · cpu 0s · age 11s
- 2026-12-09T04:36:52Z · orphaned run process stopped · pid 54311 · sleep 60 · cpu 0s · age 10s
- 2026-12-09T04:37:21Z · orphaned run process stopped · pid 54548 · sleep 60 · cpu 0s · age 34s
- 2026-12-09T04:46:51Z · orphaned run process stopped · pid 96712 · bash /Users/nick/.local/bin/muse --version · cpu 0s · age 14s
- 2026-12-09T04:47:06Z · orphaned run process stopped · pid 96859 · bash /Users/nick/.local/bin/muse --version · cpu 0s · age 27s
- 2026-12-09T04:47:21Z · orphaned run process stopped · pid 97120 · bash /Users/nick/.local/bin/muse --version · cpu 0s · age 41s
- 2026-12-09T04:47:37Z · orphaned run process stopped · pid 97123 · curl --silent --show-error --location --max-redirs 3 --proto =https --proto-redir =https --tlsv1.2 - · cpu 0s · age 56s
- 2026-12-09T04:51:54Z · message_queued at 2026-12-09T04:51:54.014Z
- 2026-12-09T04:52:09Z · message_delivered: 1 message(s)
- 2026-12-09T06:19:51Z · body
- 2026-12-09T06:26:52Z · CTO nudge: held — handoff gate is running
- 2026-12-09T06:28:53Z · status active→review
- 2026-12-09T06:28:54Z · message_queued at 2026-12-09T06:28:54.030Z
- 2026-12-09T06:28:54Z · note: shots: skipped — the diff (8 changed paths) touches no capture target's globs — no UI change to capture
- 2026-12-09T06:29:53Z · note: review pass 1: good to go
- 2026-12-09T07:32:29Z · close-out gate completed in 1517s
- 2026-12-09T07:39:56Z · message_overdue: still queued after 60m without being delivered
- 2026-12-09T07:50:02Z · close-out gate completed in 1044s
- 2026-12-09T08:56:16Z · close-out gate completed in 1163s
- 2026-12-09T17:09:25Z · close-out gate completed in 1122s
- 2026-12-09T17:52:34Z · close-out gate completed in 2296s
- 2026-12-09T17:54:47Z · status done→done, release:success
- 2026-12-09T17:57:22Z · message_dropped: 1 queued message(s) discarded — task is done
