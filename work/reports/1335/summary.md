## TL;DR

The phone Work page’s **Done** column drew cards on top of each other because #1309 made the windowed list keep a fixed 150px stride and compensate with `margin-bottom: 150 - height`. Any Done card taller than 150px — an Acknowledge strip, review progress, a long title — got a negative margin and painted under the next card. The fix uses each row’s measured height, bakes the inter-card gap into the row box (`padding-bottom: var(--board-col-card-gap)`), compensates `scrollTop` when a row above the viewport resizes, and disables native scroll anchoring on the scrollport. Browser tests at phone width now assert that consecutive Done card boxes never intersect while scrolling and after simulated height changes. Two engineering rounds and two review passes; both reviews returned `good to go` (evidence-gap-only). Merged as `8419bc71e76d84d7c3ccb2ecd3b446050ba97fa7` on 2026-12-10.

## Outcome

The Done column now lays out cards at their real measured heights instead of forcing every row into a fixed stride. Rows shorter than the old 150px estimate no longer receive a positive compensating margin (which had produced uneven gaps), and taller rows no longer receive a negative one (which had produced overlap). The gap between cards is part of each virtual row’s measured box, so the virtual offset table and the visible layout agree at any scroll position. To preserve #1309, height changes for rows above the viewport nudge `scrollTop` by the delta; `overflow-anchor: none` stops the browser from applying a second correction. The existing jump guard was changed to measure on-screen movement beyond the requested scroll step, with a ≤1px tolerance.

Coverage was added to `src/ui-app/tests/large-board-measure.ts` and `src/ui-app/tests/work-board-large-perf-browser.test.ts`: at 375px, consecutive `.task-card` bounding boxes must not intersect (`maxCardOverlapPx ≤ 0`), gap deviation from `--board-col-card-gap` must be ≤1px while scrolling, and the same must hold after injecting and removing extra height inside mounted cards (simulating Acknowledge/content changes). The reviewer found no code bugs in either pass and watched for the #1318 Parked-column scroll regression via the `overflow-anchor` change; no regression was reported.

**Final verdict:** review pass 2, `good to go`, classified `EVIDENCE-GAP-ONLY`. Close-out gate completed in 295s and the task recorded `release:success` when it moved to done at 2026-12-10T12:34:34Z.

## Process stats

| Item | Recorded value |
| --- | --- |
| Created | 2026-12-10T02:22:10Z |
| Done | 2026-12-10T12:34:34Z |
| Wall clock, start to done | 10h 12m 24s |
| Engineering rounds | 2 |
| Review passes | 2 (both `good to go`) |
| Close-out gate | 295s |

| Role | Agent | Model | Session facts |
| --- | --- | --- | --- |
| Engineer, round 1 | claude code | sonnet | started 2026-12-10T02:24:18.632Z, elapsed 6,776s, 22,585 tokens, cost 15.308225799999999 |
| Engineer, round 2 | cursor | composer-2.5 | started 2026-12-10T02:24:18.632Z, elapsed 14,749s, 23,585 tokens, cost 15.308225799999999 |
| Reviewer, pass 1 | reviewer | composer-2.5 | started 2026-12-10T09:08:26.837Z, elapsed 89s |
| Reviewer, pass 2 | reviewer | composer-2.5 | started 2026-12-10T12:18:21.048Z, elapsed 105s |
| Debugger | debugger | opencode-go/deepseek-v4.1-flash | started 2026-12-10T06:48:19.934Z, elapsed 17s |
| Routing | Model router (jev) | unknown | two runs, 1s and 0s |

Token total across the two engineer sessions was 46,170 (22,585 + 23,585). Cost is recorded as the same value, 15.308225799999999, in both engineer rows; summed that is 30.616451599999998, but the duplication means the per-task total should be treated cautiously. Reviewer, debugger and routing token and cost figures are not recorded. The two engineer rows share the same recorded start time, and their elapsed values do not span the full task wall-clock; they are the logged session values, not a clean timeline. A model/cli override was recorded at 09:28:23, immediately before the task moved review→active at 09:30:02, consistent with the sonnet→composer-2.5 swap.

## What went wrong

- **A stalled first turn and repeated restarts.** A queued message waited 5m with no live process and the watchdog restarted the engineer at 02:34:15. A later message sat undelivered for 32m while the engineer produced no output; the turn was ended to deliver it at 03:16:04 (exit 143) and an orphaned run process was stopped at 03:16:08. Over the task, eight turns ended with exit 143 to deliver queued messages (03:16, 06:06, 06:16, 06:26, and four between 11:07 and 11:23), and three turns exited code 0 without a handoff (08:21:40, 08:55:17, 11:00:12). Watchdogs restarted the engineer at 02:34:15, 07:50:47 and 11:48:00; crash recovery resumed claude code + sonnet at 06:48:20 after one crash (logged as 1/3 crashes in 30m).
- **Handoff failed at the commit snapshot.** At 03:23:23 the task-file handoff could not snapshot the worktree because `git status` exceeded its time budget. The task was auto-surfaced from active→review at 03:21:39 first, with the note that the handoff signal may not have been detected.
- **Machine pressure blocked checks.** Check waits escalated at 03:46:11 and again at 05:52:46 on swap in/out of 15.9 MB/s over 28.403s against a 1.0 MB/s limit, with `memory_pressure` reporting warn and the compressor holding 44% of RAM (10.7 GB); the second wait was reported as exceeding the handoff deadline by 2h 36m. At 06:18:00 the wait was instead for a local check slot — position 3, two ahead, behind #1331 — with the slot holder dead for 13s. The waits cleared at 05:53:48 and 06:21:38. `needs_input` was raised at 05:52:40 and again at 06:48:35.
- **ui-smoke timeouts were the long blocker.** The finalization check failed with `ui-smoke — timed out after 300s`, and later attempts failed on `waitForFunction: Timeout 30000ms exceeded` in `waitForWorkBoard`, waiting for the Work board fixture card. The engineer twice declined to hand off while this was red (08:21:40 and 08:55:17), correctly refusing to call a load-related timeout green without evidence. A 768px large-board perf case also exceeded its 15s open-time budget at 44.9s on a loaded machine during round 1; the 375px phone case passed.
- **ui verification route mismatch.** At 07:47:43 the handoff check failed after two automatic retries because the declared route `/` landed on `/work` at both phone 390×844 and desktop 1280×800. The task’s shot declaration was subsequently corrected to `/work` with a tap on the Done column control.
- **Remote gate failures on bee.** The first ui-review handoff failed at 10:38:59 with `remote validation failed: test failure: gate exit 1 on bee`. The second, at 11:44:47, named `tests/handoff.test.ts > trusted server-side handoff > remote pre-review gate (#0520)` and `tests/work-board-moves-qa-browser.test.ts > … > a rejected status write leaves a toast, not a half-moved board, at 375px on bee`. Round 1 describes these as a slow link to thinkpad/bee and then a flaky 375px viewport audit unrelated to the Done layout; a fresh `bun run build:ui` plus `REPOOS_CHECK_CHANGED=main repoos check` passed on mini.
- **Review evidence was thin in both passes.** Pass 1’s declared shot was a full desktop board, not the ~390px Done scroller. Pass 2’s shot matched the route and had a clean console, but the highlighted `.col-body` looked empty despite a Done count of 1,235, so it did not visibly demonstrate spacing against Acknowledge strips. Both were classified `EVIDENCE-GAP-ONLY`; neither produced a code finding.
- **Round 2’s generated change summary is unreliable.** It lists a large set of unrelated files (deploy runner, docs, other tasks’ reports and work files), so it cannot be read as this task’s diff. The round narrative is the authoritative scope.

A separate issue visible in the screenshots — a card that moved Review→Done keeping its old height until refresh — is live store/SSE staleness, tracked as #1338 and explicitly out of scope here.

## Learnings

- **Never “lock” a virtualized list with a fixed stride plus negative margins.** A constant stride is only correct for rows shorter than the estimate; taller heterogeneous rows silently overlap. The durable pattern is measured per-row heights, an explicit gap included in each row’s box, manual `scrollTop` compensation for resizes above the viewport, and `overflow-anchor: none` on the same scrollport. This belongs in `docs/agent-ui-and-preview-conventions.md` (or a short doc on windowed lists) so the next virtualized view inherits it.
- **Test overlap directly.** Jump/frame-gap metrics can pass while cards are visibly stacked. Assert bounding-box intersection between consecutive cards, not just scroll performance, and run it while scrolling and after injecting height changes. Add this to the browser-test guidance.
- **Read the gap from CSS, not a JS constant.** `refreshColGap()` reads `--board-col-card-gap`, so virtual math follows the 10px default and 12px clear-theme value. Hard-coding 10px would desynchronise layout and visuals. Worth a line in the UI conventions.
- **Declared shots must show the thing being fixed.** A desktop-wide board or an empty Done scroller is not evidence for a phone overlap bug. Shot declarations should name the phone viewport, the exact column, and a scrolled mid-list state with Acknowledge-heavy cards. This is already close to the AGENTS.md shot rules; make the “state must exercise the defect” expectation explicit.
- **A red ui-smoke under load is a real gate blocker, not noise.** Refusing to hand off until it was green was the right call; retrying a 300s/30s timeout on a loaded machine did not resolve it. The load and timeout class belongs in the check-failure debugging doc, not in per-task workarounds.
- **Long-running turns are fragile when queued messages are the only delivery path.** Several turns were killed solely to deliver a message (exit 143), and handoffs slipped past review while work continued. Prefer short turns with an explicit checkpoint, and treat “queued message undelivered” as a signal to end the turn cleanly rather than let the watchdog do it.

## Follow-ups

None recorded. The Linked tasks section is empty. The stale Review→Done card-height issue shown in the screenshots is tracked separately as #1338 and was out of scope for this task.

<!-- repoos:generated-changes -->
## Changed files

- No changed files.
