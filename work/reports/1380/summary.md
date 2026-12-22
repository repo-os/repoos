## TL;DR

The handoff race is fixed: a passing handoff no longer wakes the engineer, and queued messages remain parked while a task is in review. **Final verdict: good to go; merged and done.**

## Outcome

Passing handoffs now record success without queueing an engineer message. Automatic queued-message delivery also checks the task’s live status and leaves messages queued during review. Regression tests cover the idle engineer and reviewer start, and the review queue guard. Documentation records the cause and fix. Retrying an already completed handoff succeeds without the consumed draft.

## Process stats

- Development rounds: 2. Review passes: 4.
- Wall-clock from task creation to done: 14h 3m 50s, based on the recorded timestamps.
- Engineer: `gpt-6-luna`; 1 recorded session, 22,540s elapsed, 313,287,246 tokens. Cost: not recorded.
- Reviewer: `opencode-go/deepseek-v4.1-flash`; 4 recorded sessions, 818s total elapsed, 409,966 tokens, cost 0.114037692.
- Restarts or model swaps: not recorded.
- Final review verdict: `good to go`.

## What went wrong

- The initial review pass found the queue-guard test did not reach the spawn path because it lacked a persisted session. The test was revised to use a persisted session and assert that the fake process did not spawn.
- The next two passes found the integration test still did not prove the full scenario: it lacked a queued message, watched the wrong fake binary, and later seeded the message after server startup. The test setup and assertions were corrected across those passes.
- Earlier review rounds were marked `needs some work`; the fourth pass found no bugs.
- The activity log records delayed or undelivered queued messages, a `needs_input` event, and a 3,505-second close-out gate. Recorded facts do not identify a resolution for each event.
- Shots were skipped because the changed paths had no matching capture target; review found no user-visible UI change or evidence gap.

## Learnings

- Queue delivery can start an engineer process, so queued messages need lifecycle checks. Passing handoffs should not queue work for the engineer.
- Regression tests for recovery paths must include the persisted session and queued state that production uses, and assert the process that would actually spawn.
- The cause and fix are documented in `docs/handoff-pass-queued-message-race.md`. The durable queue and lifecycle rules are also reflected in the changed server code and regression tests.

## Follow-ups

none

<!-- repoos:generated-changes -->
## Changed files

- No changed files.
