---
id: "1382"
title: Repeated identical close-out failure must stop and alert the human
type: bug
status: active
priority: p1
area: [core, server]
assigned_to: ai
created_by: t@t
branch: feat/repeated-identical-close-out-failure-mus
created_at: "2026-12-22T15:27:41Z"
updated_at: "2026-12-22T16:49:38Z"
---
## Why
#1379 (2026-12-22, about 16:53 to 23:01 SGT) failed close-out ten times, mostly on the same deterministic secret-scan error. The engineer ended seven turns in a row saying it was blocked by a RepoOS bug it should not fix. The CTO nudged it every 5 minutes. The task was never flagged needs_input and nothing alerted the human or the driver. Logs: .repoos/logs/integration/1379-*.log and the task Activity section.

## Acceptance criteria
- The same close-out gate step failing twice with the same error stops automatic retries and flags the task needs_input with that error in plain words.
- An engineer that ends two turns in a row reporting the same blocker is not nudged again; the task is flagged needs_input.
- repoos watch --needs-driver reports both cases.
- Tests cover both.

## Notes for AI
Timeouts and other non-deterministic failures may still be retried, with a limit.

## Problem
#1379 failed close-out about ten times over six hours on 2026-12-22, mostly on one deterministic error. The engineer kept reporting it was blocked, and nobody was alerted.

## Activity

- 2026-12-22T15:27:41Z · created · t@t
- 2026-12-22T15:27:42Z · needs_input
- 2026-12-22T15:27:56Z · body: Problem (added)
- 2026-12-22T15:27:56Z · needs_input
- 2026-12-22T15:37:59Z · status inbox→ready
- 2026-12-22T15:38:16Z · status ready→active, branch
- 2026-12-22T16:46:25Z · message_queued at 2026-12-22T16:46:25.911Z
- 2026-12-22T16:46:26Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-22T16:49:38Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
