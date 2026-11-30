---
id: "1303"
title: Server cleanup must not stop other projects' servers that run from a linked dev checkout
type: bug
status: done
priority: p1
area: [server, core]
merged_commit: 147996cbea78ae63c7ddd4a4a81dd4bc6d842873
assigned_to: ai
created_by: t@t
branch: feat/server-cleanup-must-not-stop-other-proje
cli_override: codex
model_override: gpt-6-luna
created_at: "2026-11-29T13:34:10Z"
updated_at: "2026-11-30T10:32:24Z"
last_close_out_gate_ms: 1285221
last_close_out_gate_at: "2026-11-30T10:10:36.958Z"
review_passes: 1
---
## Problem

On a machine where `repoos` is `bun link`ed to a checkout, a server for that checkout stops every other project's background server within 30 seconds.

Reproduced on macOS with v0.5.96 on 2026-11-29: the RepoOS server (pid 3289, port 7171) sent SIGTERM to the launchd-managed `divot` (7405) and `pn` (7845) servers on its 30-second sweep, repeatedly (log: `shutting down after SIGTERM (pid 7709, port 7405)`).

Cause: `parseServeRoot` in `src/server/system.ts` takes the project root from the CLI script path. Every project's server shows as `repoos-<name> /Users/.../repoos/dist/cli/index.js serve --port N`, so `parseServeScan` sees our own root, with parent pid 1, and classifies it `stray`. `reapStrayServeProcesses` then kills it. Run of `parseServeScan` against the live process list:

7709 port=7405 root=/Users/nick/code/nick/repoos kind=stray

Because launchd's `KeepAlive` only restarts crashes, a clean SIGTERM leaves the service stopped, after `repoos restart --when-idle` has already reported success.

## Desired UX

Starting or restarting another project's server leaves it running, whatever is installed or linked on the machine. Real abandoned servers are still cleaned up.

## Acceptance criteria

- A server's project is determined from what it actually serves (for example its working directory, the registry in `~/.repoos/servers/`, or the installed service list), not from where the CLI script lives.
- A detached server whose project cannot be determined is left alone unless its root is confirmed gone.
- Managed services (launchd / systemd) and registered servers of other roots are never classified as strays, including when they share one CLI script path, with and without the `repoos-<name>` process title.
- Abandoned fixture, preview and deleted-root servers are still reaped; existing reaper tests pass.
- The server logs which process it stops and why (pid, port, root).
- Tests cover the shared-script-path case above.
- Check whether `repoos restart --when-idle` should confirm the new server stays up before reporting success; fix if small, otherwise say so in the summary.

## Notes for AI

- Files: `src/server/system.ts` (`SERVE_CMD_RE`, `parseServeRoot`, `parseServeScan`, `reapStrayServeProcesses`), `src/server/server.ts` (reap timer), `src/server/serve-reaper.ts` (`processCwdAsync`), `src/core/server-registry.ts`, `src/core/service-manager.ts`.
- Tests must never signal real processes on the machine.
- Do not change `repoos.toml`.

## Activity

- 2026-11-29T13:34:10Z · created · t@t
- 2026-11-29T13:34:14Z · cli_override, model_override
- 2026-11-29T13:34:16Z · status inbox→ready
- 2026-11-29T13:34:17Z · status ready→active, branch
- 2026-11-29T13:45:10Z · body
- 2026-11-29T13:47:14Z · status active→review
- 2026-11-29T13:47:14Z · message_queued at 2026-11-29T13:47:14.818Z
- 2026-11-29T13:47:14Z · note: shots: skipped — the diff (4 changed paths) touches no capture target's globs — no UI change to capture
- 2026-11-29T13:47:49Z · note: review pass 1: good to go
- 2026-11-29T17:04:57Z · watchdog: check wait escalated · waiting: waiting for serialized local fallback (1 ahead, position 2); wait exceeds the handoff deadline for 2h 51m · next step: investigate the abnormal wait; the flag clears when the check starts
- 2026-11-29T20:12:03Z · message_overdue: still queued after 60m without being delivered
- 2026-11-30T03:01:14Z · watchdog: check wait ended or recovered — cleared needs_input
- 2026-11-30T10:10:36Z · close-out gate completed in 1285s
- 2026-11-30T10:11:31Z · status done→done, release:success
- 2026-11-30T10:32:24Z · message_dropped: 1 queued message(s) discarded — task is done
