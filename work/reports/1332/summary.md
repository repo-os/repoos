## TL;DR

Task 1332 made the UI smoke gate's waits event-based. The original failure was an anonymous `waitForFunction: Timeout 30000ms exceeded` under load: several call sites passed Playwright's options object as the second argument, so `page.waitForFunction(fn, arg, options)` treated `{ timeout }` as the predicate argument and every wait used the default 30s. After that was fixed, a second cause surfaced on the remote thinkpad gate: the fixture-card wait polled with `requestAnimationFrame`, which stops firing on an idle headless WebKit page, so a painted card was never observed. The branch centralizes readiness waits, names the missing condition in timeout errors, attaches console/page errors and a page-state snapshot, switches to 100ms timer polling, and has the work page expose `data-board-settled` and `data-board-error`.

Review pass 2 returned `good to go`; the close-out gate completed in 396s and the branch merged as `62d915d9755c6e5a41efe1c7d617cc25a81f2532`. The task reached `done` at 2026-12-10T20:02:37Z with `release:success`. The explicit “10 times in a row while another `repoos check` runs” acceptance criterion has no recorded soak run; validation was a scoped `repoos check` including `ui-smoke` plus unit tests.

## Outcome

Shipped in `src/commands/ui-harness.ts` and `src/commands/ui-smoke.ts`:

- `waitForReady` and `clickWhenReady` now encode Playwright's real `(fn, arg, options)` contract, pass `undefined` for `arg` and `{ timeout }` third, and use 100ms timer polling rather than `requestAnimationFrame`.
- Timeout errors name the step and missing condition, include console/page errors collected during the wait, and append a page-state snapshot (URL, `data-board-settled`, `data-board-error`, work-load-error text, `.task-card` count, loading-shell state).
- The Work board path waits for the fetch-settled signal, fails immediately on a board fetch error, then waits for the painted fixture card `data-task-id="9001"`.
- `src/ui-app/src/views/WorkView.vue` exposes `data-board-settled="true"` when `repo.loading` clears and `data-board-error` when the board fetch fails. These are the only page changes: small readiness hooks, no redesign.
- The same `waitForFunction` argument-order bug was fixed in `src/commands/ui-contrast-audit.ts`, `src/ui-app/tests/offline-slow-network-browser.test.ts`, and `src/ui-app/tests/releases-publish-failures-browser.test.ts`.
- `src/ui-app/tests/ui-harness-teardown.test.ts` now locks the third-argument contract, timer polling, getter-at-timeout diagnostics, and timeout error formatting.

The final verdict was review pass 2 `good to go` at 2026-12-10T19:05:32.016Z. Pass 1 at 2026-12-10T17:02:54.907Z had returned `needs some work`. Close-out completed in 396s, and the task was marked done and released successfully.

One acceptance criterion remains unevidenced: there is no recorded 10× concurrent smoke soak. The engineering rounds describe a scoped gate plus iterative smoke runs and unit tests, not the full 10-run proof.

## Process stats

- Created: 2026-12-10T02:11:58Z. Done: 2026-12-10T20:02:37Z. Wall-clock start to done: 17h 50m 39s.
- Engineering rounds: 3, timestamped 2026-12-10T15:19:53.239Z, 2026-12-10T17:01:35.659Z, and 2026-12-10T19:04:15.497Z.
- Review passes: 2, at 2026-12-10T17:02:54.907Z (`needs some work`) and 2026-12-10T19:05:32.016Z (`good to go`).
- Close-out gate: 396s.

| Role | Agent | Model | Recorded session | Tokens | Cost | Status |
| --- | --- | --- | --- | --- | --- | --- |
| Engineer | engineer | sonnet | 3s | not recorded | not recorded | finished |
| Engineer | engineer | composer-2.5 | 5,645s | 2,000 | not recorded | errored |
| Engineer | engineer | opencode-go/deepseek-v4.1-flash | 6,031s | 52,509 | $0.014491506 | errored |
| Engineer | engineer | grok-4.7-low | 8,899s | 54,509 | $0.014491506 | finished |
| Reviewer | reviewer | composer-2.5 | 69s (pass 1), 70s (pass 2) | not recorded | not recorded | finished |
| Routing | Model router (jev) | unknown | 0s (pass 1), 0s (pass 2) | not recorded | not recorded | finished |

The session table lists all four engineer rows with the same start timestamp, 2026-12-10T02:21:32.351Z; the engineering-round headers are the later timestamps above. Recorded engineer tokens total 109,018 (2,000 + 52,509 + 54,509). Recorded engineer cost totals $0.028983012 from the two rows that carry a cost; the composer-2.5 and sonnet rows have no recorded cost, and reviewer/routing costs and tokens are not recorded.

## What went wrong

- **Original flake:** `scripts/ui-smoke.mjs` failed with `waitForFunction: Timeout 30000ms exceeded` during a #1324 scoped check on 2026-12-10. The options object was in the `arg` slot, so per-step timeouts were ignored and failures were anonymous.
- **First approach was insufficient:** an earlier branch only lengthened smoke timeouts (25–40s) through a local helper. It reduced flakes sometimes but left the miswired Playwright options and the anonymous 30s wall.
- **Agent lifecycle churn dominated the day.** At 2026-12-10T02:33:36Z an orphaned engineer process (pid 20888) was adopted and then stopped at 02:33:38Z, along with orphaned helper/check processes. At 02:33:39Z the engineer turn ended without a handoff. A watchdog auto-surfaced the task from `active` to `ready` at 02:49:05Z because no handoff signal was emitted.
- **Queued messages went undelivered for long periods.** A message queued at 02:39:32Z was still overdue after 60m at 03:42:39Z and again at 04:19:03Z. An automatic recovery attempt (pid 73710) was stopped at 04:18:41Z. The task then sat `ready` until 13:54:03Z.
- **Forced turn endings to deliver messages.** Eight turns ended with exit code 143 explicitly to deliver a queued message: 14:10:43Z, 14:15:50Z, 14:23:22Z, 14:27:22Z, 14:33:22Z, 15:54:55Z, 16:00:11Z, and 18:14:55Z. The engineer was also stopped by request at 16:09:10Z, 16:39:09Z, and 17:09:22Z.
- **Handoff commit lock failure:** at 2026-12-10T15:19:54Z handoff failed at commit because `.git/worktrees/the-ui-smoke-test-times-out-under-load-m/index.lock` existed. The handoff was retried.
- **Handoff check failure:** at 2026-12-10T15:45:47Z handoff failed at check with a 20-step `repoos check` failure.
- **Review pass 1 found two issues:** `src/commands/ui-smoke.ts` conflicted with `main`, and timeout errors snapshotted `allErrs()` at wait start, so errors arriving during a long wait were omitted. The branch merged `main` and changed the helpers to read the error getter at timeout.
- **Remote gate failure:** at 2026-12-10T17:59:05Z remote validation failed with `test failure: gate exit 1 on thinkpad`. The remote log showed `ui-smoke` timing out after 120s waiting for the fixture card, with no page console errors, because the card predicate used `polling: "raf"` on an idle headless WebKit page. The fix was timer polling, the `data-board-settled` signal, immediate board-error failure, and a timeout snapshot.
- **UI verification route mismatch:** at 2026-12-10T18:43:50Z UI verification failed with two issues: a declared route `/` but the browser landed on `/work` (login or redirect), on both phone 390x844 and desktop 1280x800. It passed at 19:04:13Z with 1 of 1 shot captured and a clean console.
- **Acceptance soak not recorded:** the “passes 10 times in a row while another `repoos check` runs” criterion has no recorded run. The reviewer noted this in both passes.

## Learnings

- **Encode Playwright's signature at the type level.** When wrapping `page.waitForFunction`, require the `arg` slot before `options` so a misplaced options object is a compile error rather than a 30s flake. This belongs in the helper contract in `src/commands/ui-harness.ts` and as a worked example in `docs/debugging-check-failures.md`.
- **A named timeout is not an event-based wait if the poll clock stops.** `requestAnimationFrame` is the wrong clock for a headless page that goes idle; use a timer poll. This is the core lesson from the thinkpad failure and belongs in `docs/debugging-check-failures.md`.
- **Capture diagnostics at failure time, not call time.** A getter read inside the catch is the difference between reporting pre-wait errors and reporting what actually happened. Keep this covered in `ui-harness-teardown.test.ts`.
- **Separate “fetch still running”, “fetch failed”, and “fetch succeeded, card not painted”.** The `data-board-settled` / `data-board-error` split turned a misleading missing-card timeout into an actionable state. The same pattern is useful for other async board/page waits.
- **The remote log is where the real failure lives.** The task API stored only `test failure: gate exit 1 on thinkpad`; the useful line was in `.repoos/logs/remote-validation/1332.log`. Document that lookup path in `docs/remote-validation.md`.
- **Operational churn, not code difficulty, consumed most of the 17h 50m.** Repeated queued-message interruptions, missing handoff signals, orphan cleanup, and the commit lock were the critical path. The durable fix belongs in the RepoOS agent-lifecycle docs (`docs/agent-workflow-rules.md`) rather than only in this task record.
- **Script the load soak.** The 10× concurrent criterion needs a reproducible command or helper, not an ad-hoc judgement. That belongs in the check/QA documentation if the gate is expected to prove it.

## Follow-ups

None recorded.

The reviewer's optional suggestions were not filed as tasks: script or document the 10× concurrent smoke soak, and note that `src/ui-app/tests/large-board-measure.ts` still uses `polling: "raf"` for card paint in a manual performance harness, not the gate. The prior #0782 QA-script pattern and #1324 incident were referenced as context, not filed as follow-ups here.

<!-- repoos:generated-changes -->
## Changed files

- No changed files.
