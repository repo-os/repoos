---
id: "1347"
title: "Check timeout kills give cleanup traps only 1.5s, leaking things like iOS simulators"
type: bug
status: done
priority: p2
area: core
merged_commit: ef975e299c1d1ca3ce9cfc2e40499f1459734140
assigned_to: ai
created_by: t@t
branch: feat/check-timeout-kills-give-cleanup-traps-o
created_at: "2026-12-11T07:46:10Z"
updated_at: "2026-12-11T09:54:25Z"
last_close_out_gate_ms: 997228
last_close_out_gate_at: "2026-12-11T09:30:12.316Z"
review_passes: 1
---
## Problem

When a check or shot command times out, RepoOS sends SIGTERM to its process group and follows with SIGKILL after a 1.5 s grace period (`terminateProcessGroupAndWait`, `src/core/process-group.ts`). A script's cleanup trap often needs longer (shutting down and deleting an iOS simulator takes many seconds on a loaded host), so it is killed half way. The simulator belongs to CoreSimulator, not the process group, so nothing else reaps it.

Seen 2026-12-11 on the mini: simulators for two finished squire tasks were still booted, with load average over 200. The kill grace is the likely cause, not a proven one; the squire script also sets its trap only after the simulator has booted (squire #0023).

## Desired UX

A timed-out command gets a realistic chance to clean up before it is force-killed.

## Acceptance criteria

- Check, shot and preview command timeouts allow a longer grace (default around 30 s, ending as soon as the group exits) before SIGKILL.
- A test proves a SIGTERM trap taking a few seconds completes, and a command ignoring SIGTERM is still killed.

## Notes for AI

Check each caller of `terminateProcessGroupAndWait`; interactive cancel paths may want to keep a short grace.

## Activity

- 2026-12-11T07:46:10Z · created · t@t
- 2026-12-11T08:07:11Z · status inbox→ready
- 2026-12-11T08:07:12Z · status ready→active, branch
- 2026-12-11T08:48:16Z · body
- 2026-12-11T08:49:49Z · status active→review
- 2026-12-11T08:49:49Z · message_queued at 2026-12-11T08:49:49.903Z
- 2026-12-11T08:49:50Z · note: shots: skipped — Docs site skipped: no docs shot declared
- 2026-12-11T08:50:52Z · note: review pass 1: good to go
- 2026-12-11T09:13:29Z · close-out gate completed in 1137s
- 2026-12-11T09:30:12Z · close-out gate completed in 997s
- 2026-12-11T09:30:35Z · status done→done, release:success
- 2026-12-11T09:54:25Z · message_dropped: 1 queued message(s) discarded — task is done
