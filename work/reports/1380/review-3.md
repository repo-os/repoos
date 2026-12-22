---
task: "1380"
pass: 3
at: "2026-12-21T22:19:05.254Z"
agent: reviewer
cli: opencode
model: opencode-go/deepseek-v4.1-flash
branch: feat/handoff-passes-then-bounces-task-review-
state: ok
tree_identity: "71f5ca72d:"
---
## Verdict
needs some work — the code fix is sound, but the acceptance-criterion-1 integration test never exercises the queued message and its no-spawn assertion is vacuous.

## Relevance
still relevant — `main` has neither the review-status queue guard nor pass-outcome suppression, and nothing landed supersedes this task.

## Evidence
None — the diff changes no user-visible UI source (only tests under `src/ui-app/tests/`), so the `shots: skipped` note is not an evidence gap.

## Bugs
- **Misleading-regression-test** — `src/ui-app/tests/agent-review.test.ts:399-430` writes `.repoos/queued-messages.json` after `startServer` has already constructed `AgentRunner`. `loadQueuedMessages` runs only at boot (`src/server/agents.ts:5887, 7350`), so the seeded message never enters `runner.queuedMessages`, `deliverQueuedMessages` returns on its empty-queue check, and the later assertion only reads back the seed. Both old and new code pass this check without exercising the review guard. Seed the file before server boot, or queue the message through the API while the handoff is in flight.
- **Misleading-regression-test** — `src/ui-app/tests/agent-review.test.ts:441`: `spawns(fx).filter((s) => !s.args.includes("--auto"))` is vacuously empty because an `opencode` engineer resume (`resumeCommand`, `src/server/agents.ts:4099`) also passes `--auto`, exactly like the reviewer. The `qwen` fake and `REPOOS_FAKEBIN_ENGINEER_LOG` added to `makeFixture` are never asserted, and the prior engineer-log check was removed. Assert total `opencode` spawns are the reviewer only (e.g. every spawn carries the review mission, count 1), or restore an engineer-spawn assertion tied to the seeded session's CLI.

No further findings of this class were found after grepping: `message-queueing.test.ts` (its persisted-session no-spawn test is valid), `handoff-status.test.ts`, `handoff.test.ts`, `deliverHandoffOutcome` callers (`server.ts`, `agents.ts`), `releaseHandoffInFlight`, turn-end queue microtasks, and watchdog recovery paths (scan `active` only).

## Edge cases
- STALE REPORT: engineering report source commit `3a6eae76b` predates two checkpoints (`58238db3b`, `71f5ca72d`); the current-round report is missing.
- `deliverQueuedMessages` relies on the live index; `applyFileChange` runs before `releaseHandoffInFlight`, so ordering holds.
- Messages parked through `review` stay durable; `checkExpiredMessages` will still mark them overdue while held.

## Suggestions
- Update `user-docs/agents.md:283`, which still says RepoOS queues the pass outcome for the engineer's next turn.
- Remove the unused fake `qwen`/engineer-log setup in `makeFixture`, or use it for the spawn assertion.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

