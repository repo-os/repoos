---
id: "1313"
title: Cancel stalled check does nothing during close-out
type: bug
status: inbox
priority: p2
area: server
assigned_to: ""
created_by: t@t
branch: ""
created_at: "2026-12-07T01:43:15Z"
updated_at: "2026-12-07T01:43:15Z"
---
## Problem

On 2026-12-07 Nick clicked "cancel stalled check" on #1308 while its close-out checks ran. Nothing happened (`POST /api/tasks/1308/cancel-check` answered in 3ms). Only the handoff check registers a cancel handle (`src/server/handoff.ts`); the close-out's `merge-gate` check in `src/server/integration-orchestrator.ts` never calls `setCancel`, so `TaskCheckStore.cancel` can only refuse.

## Desired UX

Clicking the button stops the running close-out check, records it as cancelled and leaves the task in review. It does not move on to another retry.

## Acceptance criteria

- Cancel works for a local close-out check and does not start the next fallback attempt.
- A refusal is shown to the user in plain words.
- A test covers cancelling a merge-gate check.

## Notes for AI

- No new UI; make the existing button work.

## Activity

- 2026-12-07T01:43:15Z · created · t@t
