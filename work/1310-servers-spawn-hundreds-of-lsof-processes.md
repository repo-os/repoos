---
id: "1310"
title: Servers spawn hundreds of lsof processes and overload the Mac (load above 110)
type: bug
status: done
priority: p0
area: server
merged_commit: 4af8f299818ab66aef7cf5d833e6827d41b430dd
assigned_to: ai
created_by: t@t
branch: feat/servers-spawn-hundreds-of-lsof-processes
cli_override: codex
model_override: gpt-6-luna
created_at: "2026-12-06T14:09:23Z"
updated_at: "2026-12-07T01:45:30Z"
last_close_out_gate_ms: 1132957
last_close_out_gate_at: "2026-12-06T15:41:23.414Z"
review_rounds: 1
review_passes: 1
---
## Problem

On Nick's Mac (7 RepoOS servers registered and running, up 1 day) the load average is about 113 and the repoos server takes 11 s to answer `/api/health`. `ps` shows 235 `lsof` processes at once (plus 98 defunct processes and 16 `git-worker-entry` processes, some more than a day old), almost all with a repoos server as the parent. They look like per-process `lsof -a -p <pid> -d cwd -Fn` calls and a wide `lsof -a -p <many pids>` call, which is the stray-serve scan from #1303 (`src/server/system.ts`, `reapStrayServeProcesses` / `parseServeScan`).

Because lsof is slow when the machine is busy and each server runs the scan on its own timer, scans pile up on each other and make the machine slower, so more pile up. This is probably why the v0.5.98 release run timed out twice in its check phase, and it makes the app feel stuck.

## Desired UX

Idle servers cost almost nothing. Running seven servers on one Mac keeps the Mac responsive.

## Acceptance criteria

- A server never runs more than one process scan at a time; if a scan is still running when the next is due, the next is skipped.
- The scan uses one bounded `lsof`/`ps` call per run (or an equivalent cheaper method), not one process per PID, and has a timeout that kills it.
- The scan interval backs off when the machine is under pressure (use the existing `pressureGuard` verdict, not new thresholds).
- Multiple servers on one Mac share or stagger the work so they do not all scan at the same moment.
- Old `git-worker-entry` processes are cleaned up when their server stops or restarts; a test covers no leak across a restart.
- A test shows scan process count stays bounded when the scan itself is slow.
- The #1303 behaviour is kept: a linked checkout's server never stops another project's server.

## Notes for AI

- Start with `src/server/system.ts` and where the 30 s reaper timer is created.
- Measure before and after with `ps -Ao args | awk '{n=split($1,a,"/"); print a[n]}' | sort | uniq -c | sort -rn | head` on a Mac with several servers.
- Do not change `repoos.toml`. No new UI.

## Activity

- 2026-12-06T14:09:23Z · created · t@t
- 2026-12-06T14:42:27Z · cli_override, model_override
- 2026-12-06T14:42:30Z · status inbox→ready
- 2026-12-06T14:42:38Z · status ready→active, branch
- 2026-12-06T14:54:46Z · body
- 2026-12-06T14:58:50Z · status active→review
- 2026-12-06T14:58:50Z · message_queued at 2026-12-06T14:58:50.963Z
- 2026-12-06T14:58:51Z · note: shots: skipped — the diff (4 changed paths) touches no capture target's globs — no UI change to capture
- 2026-12-06T14:59:43Z · note: review pass 1: needs some work
- 2026-12-06T14:59:43Z · message_delivered: 1 message(s)
- 2026-12-06T14:59:44Z · status review→active
- 2026-12-06T15:11:42Z · body
- 2026-12-06T15:20:53Z · status active→review
- 2026-12-06T15:20:53Z · message_queued at 2026-12-06T15:20:53.590Z
- 2026-12-06T15:20:53Z · note: shots: skipped — the diff (7 changed paths) touches no capture target's globs — no UI change to capture
- 2026-12-06T15:22:00Z · note: review pass 2: good to go
- 2026-12-06T15:41:23Z · close-out gate completed in 1133s
- 2026-12-06T15:43:35Z · status done→done, release:success
- 2026-12-06T15:48:23Z · message_dropped: 1 queued message(s) discarded — task is done
- 2026-12-06T16:05:20Z · message_dropped: 1 queued message(s) discarded — task is done
- 2026-12-07T01:16:15Z · message_dropped: 1 queued message(s) discarded — task is done
- 2026-12-07T01:45:30Z · message_dropped: 1 queued message(s) discarded — task is done
