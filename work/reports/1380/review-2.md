---
task: "1380"
pass: 2
at: "2026-12-21T21:19:59.396Z"
agent: reviewer
cli: opencode
model: opencode-go/deepseek-v4.1-flash
branch: feat/handoff-passes-then-bounces-task-review-
state: ok
tree_identity: "3a6eae76b:"
---
## Verdict
needs some work — acceptance criterion 1 is still untested end-to-end: the server test seeds no queued message and watches the wrong fake engineer binary.

## Relevance
still relevant — the pass-then-bounce race is unfixed on `main` and nothing landed since supersedes it.

## Evidence
None — no user-visible UI changed (only tests under `src/ui-app/tests/`); the handoff "visible change" note is a false positive, not an evidence gap.

## Bugs
- **Misleading-regression-test** — `src/ui-app/tests/agent-review.test.ts:381-418` does not satisfy acceptance criterion 1 and its new engineer assertion is vacuous. It seeds no queued message (only a persisted session), and it seeds the session as `qwen`/`qwen code` while the resolved default engineer agent is `cli: "opencode"`, so a resumed engineer would spawn the existing fake `opencode` (logging to `fx.log`) and never touch `REPOOS_FAKEBIN_ENGINEER_LOG`/the fake `qwen`. A pass notice that was queued and then delivered would also be removed from `queued-messages.json`, so the conditional absence check could still pass. Seed a queued message for the task, make the engineer agent actually resolve to the fake binary being asserted (or assert no non-reviewer spawn in `fx.log`), and assert the task stays `review` with the reviewer running.
No further findings of this class were found after grepping: `message-queueing.test.ts` (new review-guard test is valid with the persisted session), `handoff-status.test.ts`, `handoff.test.ts`, `deliverHandoffOutcome`/`formatHandoffOutcomeMessage` callers in `server.ts` and `agents.ts`, and the other auto-delivery paths (`releaseHandoffInFlight`, turn-end microtasks, watchdog recovery, CTO nudge, requirements notice).

## Edge cases
- `deliverQueuedMessages` checks the live index; `applyFileChange({guarded:true})` sets `byId` synchronously before `releaseHandoffInFlight`, so the ordering holds.
- Already-finalized retry returns success without a report or draft; a new engineering round still requires a draft.
- Explicit `start` on a review task still delivers parked messages (#0821), intentionally.
- `markHandoffOutcomeQueued` no-ops when `attemptKey` is null; harmless because passes queue nothing.

## Suggestions
- `src/server/handoff-status.ts:44-45`: remove the stale duplicate doc comment (`True once the outcome message was queued...`) left above the new `outcomeQueued` comment.
- `docs/handoff-pass-queued-message-race.md` is accurate and matches the implemented idempotent-retry behavior.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

