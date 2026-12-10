---
id: "1341"
title: Server exits on unhandled 'git worker git-command timed out after 9000ms' rejection
type: bug
status: done
priority: p1
area: core
merged_commit: facaf6ce9c0583fe15d9502fe7ace8246a8877bc
assigned_to: ai
created_by: t@t
branch: feat/server-exits-on-unhandled-git-worker-git
cli_override: codex
model_override: gpt-6.1-terra
created_at: "2026-12-10T16:33:01Z"
updated_at: "2026-12-10T22:05:00Z"
last_close_out_gate_ms: 979299
last_close_out_gate_at: "2026-12-10T21:40:26.833Z"
review_passes: 1
last_check_failure: "repoos check at 2026-12-10T20:36:42.106Z: repoos check failed: ui-smoke — UI smoke test failed: smoke fixture task card: waitForFunction: Timeout 40000ms exceeded."
---
## Problem

The squire control plane (nick@mini, macOS, RepoOS 0.5.100, Bun 1.4.4) exited at 2026-12-10T16:32:23Z, about 4 minutes after a restart, with:

`level: fatal · Unhandled promise rejection · Error: git worker git-command timed out after 9000ms · at timeout (server/git-worker.js:426:31)`

No caller caught the git worker's timeout rejection, so the whole server died. The host was under memory pressure (pressureGuard at "warning", Gradle and Xcode builds running), which made one git command slow. A hand-run server has no supervisor, so the project stayed down until someone noticed.

## Acceptance criteria

- [ ] Every caller of the git worker handles its timeout rejection; a slow git command fails that operation (with a logged warning), never the process.
- [ ] A regression test: a git-worker call that times out with no `.catch` at the call site does not trigger the unhandledRejection fatal path.
- [ ] Consider whether `unhandledRejection` should be fatal at all for the control plane, or log and continue.

## Notes for AI

Start at `src/server/git-worker*.ts` (timeout at the compiled line git-worker.js:426) and find which call sites fire-and-forget a git-worker promise. Check the unhandledRejection handler in the server entry.

## Activity

- 2026-12-10T16:33:01Z · created · t@t
- 2026-12-10T19:54:07Z · status inbox→ready
- 2026-12-10T19:54:09Z · cli_override, model_override
- 2026-12-10T19:54:11Z · status ready→active, branch
- 2026-12-10T20:28:11Z · body
- 2026-12-10T20:34:58Z · CTO nudge: held — handoff gate is running
- 2026-12-10T20:36:39Z · message_queued at 2026-12-10T20:36:39.343Z
- 2026-12-10T20:36:41Z · message_delivered: 1 message(s)
- 2026-12-10T21:01:39Z · body
- 2026-12-10T21:06:50Z · CTO nudge: held — handoff gate is running
- 2026-12-10T21:08:46Z · status active→review
- 2026-12-10T21:08:46Z · message_queued at 2026-12-10T21:08:46.541Z
- 2026-12-10T21:08:47Z · note: shots: skipped — the diff (5 changed paths) touches no capture target's globs — no UI change to capture
- 2026-12-10T21:10:58Z · note: review pass 1: good to go
- 2026-12-10T21:40:26Z · close-out gate completed in 979s
- 2026-12-10T21:41:35Z · status done→done, release:success
- 2026-12-10T22:05:00Z · message_dropped: 1 queued message(s) discarded — task is done
