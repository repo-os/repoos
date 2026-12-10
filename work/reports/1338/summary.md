## TL;DR

The Review task card could sit on a stale `running` handoff snapshot until the page was refreshed, and it could show "Stale evidence" beside a check that was still running. Both are fixed in the UI store and `TaskCard.vue`, with a new SSE-driven test. One engineering round, one review pass (`good to go`), landed as `85fa239`.

## Outcome

The card's handoff state came from a store snapshot (`handoffStatuses`) that was re-read only on `handoff:superseded` and while polling a `running` state. Every other terminal handoff stage, and a finished check, left the old `running` record on screen — which is why #1322 showed "reviewing / step 8 of 14 / stale" live while the server had already reported the handoff `superseded` and `repoos landable` was green.

Shipped:

- `src/ui-app/src/stores/repo.ts` — `refreshHandoffStatus` now fires on `handoff:done|failed|superseded|deferred|review`, on `task-check.done`, and on a status change into or out of `review` (the last was previously the missing invalidation).
- `src/ui-app/src/components/TaskCard.vue` — `staleEvidenceOnly` is false while `reviewChecksRunning`, so the card can no longer show a running check next to "Stale evidence" and a Refresh evidence button. Move to done already reports "Checks are still running." in that case, so the two signals now agree.
- `src/ui-app/tests/handoff-status-live-refresh.test.ts` — pushes SSE events into the store and asserts handoff state changes with no reload.

The question in the 1338 brief — what Move to done should do when evidence is stale and a check is running — was answered by leaving the existing server-side refusal ("Checks are still running.") as the single authority and only removing the contradictory prompt from the card. The server-side push of a full handoff record on every change was considered and rejected as larger than needed; re-reading the existing endpoint reuses the same path the drawer uses.

Final verdict: review pass 1, `good to go`, relevance `still relevant`. Release `success`. Merged as `85fa239bd7c5fe11ba7b5272e6ffaa0c17bd28f8`.

## Process stats

- Engineering rounds: 1. Review passes: 1 (`good to go`).
- Wall clock, created to done: 2026-12-10T04:07:32Z → 2026-12-10T07:37:50Z, **3h 30m 18s**. Time from first agent session starting (05:39:17.576Z) to done: 1h 58m 32s.
- Engineer: `engineer` / claude code, model `sonnet`, session started 2026-12-10T05:39:17.576Z, elapsed 992s, 907 tokens, cost 1.2153783999999999 (units not stated in the record).
- Reviewer: `reviewer` / cursor, model `composer-2.5`, session started 2026-12-10T06:05:46.322Z, elapsed 64s. Tokens and cost: not recorded.
- Routing: `Model router (jev)`, model `unknown`, started 2026-12-10T06:05:38.867Z, elapsed 0s. Tokens and cost: not recorded.
- Restarts/swaps: one watchdog restart — the first start at 04:12:32Z never produced a session and was auto-surfaced as stuck at 04:19:47Z; the task was restarted at 05:39:06Z. Reviewer model was set by `cli_override` / `model_override` at 04:08:21Z.
- Total token and cost figures across all roles: not recorded (only the engineer's figures exist).
- Close-out gate ran twice: 1428s, then 1165s.

## What went wrong

**First start never ran.** The task went `ready → active` at 04:12:32Z, but at 04:19:47Z the watchdog auto-surfaced it: "agent never started — no session exists for this task." Resolved by restarting (`ready → active` at 05:39:06Z), which is where the engineer session that did the work began.

**CTO nudges.** At 05:53:30Z, 5m without worktree activity triggered a completion reminder; at 05:58:29Z a further nudge was held because the handoff gate was already running. Neither required action from the engineer.

**UI verification failed on the auto shot.** At 06:01:19Z verification reported 2 issues: at both phone 390x844 and desktop 1280x800 the auto-captured shot declared route `/` but the browser landed on `/work` (captured `http://127.0.0.1:46117/work`). Passed on the retry at 06:05:33Z: 1 of 1 shot captured with a clean console. This was the redeclared route in the handoff, not a code defect.

**Underspecified body.** At handoff the gate noted the task body was missing `Problem`, `Desired UX` and `Acceptance criteria` sections. This did not block the pass; the body was edited twice at 05:55:52Z during the run.

**Slow, repeated close-out.** The first close-out gate completed in 1428s at 06:43:56Z but the task was not done; a second gate completed in 1165s at 07:35:44Z and the task landed at 07:37:50Z. The record does not say what the first run hit. A queued message went overdue at 07:06:14Z after 60m undelivered. Total gate time (2593s) exceeded the engineer's own 992s session.

**Inference, not reproduction.** The engineer could not reproduce the live #1322 sequence, so the root cause was inferred from code paths. The review pass accepted the reasoning and the new test, and noted the gap explicitly: the test covers terminal `handoff:*` stages and `task-check.done`, but not the new `task.updated` into/out-of-`review` trigger — the very transition the fix added.

## Learnings

- Card state hydrated from an endpoint needs a re-read on *every* event that can change it, not just the first one someone noticed. The failure mode was a single un-invalidated event class (`status → review`) holding a `running` record alive. Worth a line in `docs/agent-ui-and-preview-conventions.md`: if a component reads a derived snapshot, enumerate its invalidation triggers in the test.
- Contradictory UI is usually two sources disagreeing about authority. The fix that held was to keep the server as the only authority on "can this land" and delete the client-side duplicate prompt, rather than make the client smarter.
- Inference without reproduction passes review here, but leaves the covered-paths gap the reviewer flagged. A follow-up test for the `task.updated` transition belongs in the suite before this pattern is copied elsewhere.
- The shot route failure is a re-declaration hazard: a review shot declaring `/` while the fixture lives at `/work` costs a verification cycle. `docs/agent-ui-and-preview-conventions.md` already documents `?tab=` / `/work?task=<id>` forms; the auto-shot path is the one that drifted.
- Two full close-out gates (2593s) for a 3-file, ~85-line diff is a scheduling cost worth watching; the record is silent on the cause, so nothing durable can be concluded yet.

## Follow-ups

None recorded. The review pass's suggestion — extend `handoff-status-live-refresh.test.ts` with `handoff:review` and a `task.updated` status flip — was left as a suggestion and no task was filed for it.

<!-- repoos:generated-changes -->
## Changed files

- No changed files.
