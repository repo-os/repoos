---
task: "1380"
pass: 1
at: "2026-12-21T18:44:21.623Z"
agent: reviewer
cli: opencode
model: opencode-go/deepseek-v4.1-flash
branch: feat/handoff-passes-then-bounces-task-review-
state: ok
tree_identity: "8ef65fda0:"
---
## Verdict
needs some work — the fix logic is sound, but its regression test never exercises the spawn path and criterion 1 lacks end-to-end coverage.

## Relevance
still relevant — the bounce race is unfixed on `main` and nothing landed since supersedes it.

## Evidence
None — no user-visible UI changed (only tests under `src/ui-app/tests/`); no captures required.

## Bugs
- **Misleading-regression-test** — `src/ui-app/tests/message-queueing.test.ts:419` (`keeps an idle engineer's queued message parked while the task is in review`) never creates or persists a session. Without the new `if (live?.status === "review") return;` guard, `deliverQueuedMessages` reaches `if (!session) { this.recordQueuedUndelivered(...); return; }`, still leaving the message queued and the runner idle — so the test passes on the unfixed code and proves nothing about the guard. Give it a persisted session and a fakebin spawn log, and assert no spawn occurs and the task stays `review`. Likewise, acceptance criterion 1 ("handoff passes with an idle engineer and a queued message; task stays review and reviewer starts") has no test that combines pass + idle + queued message; the new `handoff-status.test.ts` case only asserts `deliverHandoffOutcome` returns false and `outcomeQueued` is set.
No further findings of this class were found after grepping: all `deliverQueuedMessages` callers (`agents.ts` turn-end, deferred-handoff resume, `releaseHandoffInFlight`), `deliverHandoffOutcome` callers (`server.ts` `onHandoff` and `finalizeReviewHandoff`, `agents.ts` deferred path), and sibling auto-resume paths (`recoverSilentEngineerWithQueuedMessage`, `active-without-engineer-recovery.ts`, `engineer-crash-recovery.ts`, phantom restart in `server.ts`, `task-watchdog.ts`) — all either iterate `active` only or are guarded by status/handoff checks.

## Edge cases
- `deliverQueuedMessages` reads `live?.status` from the live index, which can lag the canonical file while finalization writes status; `releaseHandoffInFlight` already runs after `index.applyFileChange`, so the ordering holds, but confirm no other turn-end microtask fires before the index apply.
- `markHandoffOutcomeQueued` is a no-op when `attemptKey` is `null` (legacy status file); harmless because pass outcomes never queue anyway.

## Suggestions
- Update the engineer prompt at `src/server/agents.ts:4405`: it still promises a queued "handoff passed — task is now in review" outcome that is no longer queued.
- `outcomeQueued`'s doc comment ("True once the outcome message was queued") and `formatHandoffOutcomeMessage`'s pass branch are now misleading/dead in production.
- `docs/handoff-pass-queued-message-race.md` says the retry "recognizes the stored report"; `handoff.ts:816` actually succeeds on both-copies-`review` status even without a report.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

