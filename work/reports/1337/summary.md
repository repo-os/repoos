## TL;DR

Task #1337 landed a phone-width (≤720px) polish pass for Agents, the Work queue/review/done lists and search/filters sheet, the task drawer, and Settings via its existing mobile nav. Tab strips are now one horizontally scrollable row with the active tab revealed, primary controls meet the 44px touch floor, gutters and section spacing are consistent, and scrollports clear the bottom nav via `--page-bottom-inset`. Desktop Agents still wraps at 1280px. Four engineering rounds and six review passes — all `good to go` — preceded merge as `7a1c50e`. The run took 19h 58m 32s; most friction came from stalled turns, queued-message handling, remote-runner test failures and stale screenshot evidence.

## Outcome

Shipped phone-width polish without new pages, renamed labels or desktop layout changes:

- **Agents (all tabs):** the eight-tab strip no longer wraps into three sparse rows. At phone widths it is `nowrap`, horizontally scrollable with hidden scrollbars, and the active tab is scrolled into view on mount, on tab change, and after layout/font changes. Header links wrap as a left-aligned group, panel gutters align with the page title, and the refresh row stacks full-width on narrow screens.
- **Work:** filter chips, the status chip, section “more” links and the search clear control reach 44px minimum height. The mobile search/filters sheet uses full-width controls with comfortable tap targets.
- **Task drawer:** the phone tab strip is one scrolling row again, reversing the earlier wrapped behaviour; `drawer-pre-tabs` aligns the quickbar and merge-status summary on a shared 16px inset.
- **Settings:** no code diff is recorded. Reviewers confirmed the existing `.settings-mobile-nav` scrolling rail and section jump already covered the top-level and common tabs.
- **Tests:** a new WebKit suite, `mobile-tabs-bottom-inset-browser.test.ts`, covers one-row strips at 390px, desktop Agents wrapping at 1280px, drawer strip parity, title/panel inset alignment and `--page-bottom-inset`. Existing mobile touch and drawer geometry tests were updated so horizontally scrollable tab labels are not treated as clipping failures.
- **Desktop:** unchanged at 1280px; desktop Agents keeps its intentional wrap from #1263.

Final verdict: review pass 6 `good to go`; close-out completed and the task is `done` with `release:success`.

One acceptance gap: the per-screen before/after 390×844 pair set was never fully attached. Reviews repeatedly noted only the task’s original “before” image plus three declared after shots (Agents, Work filters sheet, task drawer). This was accepted as non-blocking.

## Process stats

- **Engineering rounds:** 4, recorded at 2026-12-10T14:06:22Z, 17:02:44Z, 19:33:51Z and 22:04:59Z.
- **Review passes:** 6, recorded at 14:07:47Z, 14:14:09Z, 14:52:01Z, 17:04:06Z, 19:34:56Z and 22:05:48Z. All returned `good to go`; passes 2 and 3 carried `STALE-EVIDENCE-ONLY`.
- **Wall clock:** created 2026-12-10T02:22:39Z, done 2026-12-10T22:21:11Z — 19h 58m 32s.
- **Engineer models:** round 1 used `composer-2.5`; rounds 2–4 used `grok-4.7-low`. Model/CLI overrides are logged at 02:26:15Z, 09:28:26Z and 16:24:07Z.
- **Reviewer:** `composer-2.5` for all six passes; individual session elapsed times were 76s, 73s, 65s, 67s, 44s and 43s.
- **Router:** “Model router (jev)”, model unknown, six sessions with elapsed times of 0–1s.
- **Debugger:** `opencode-go/deepseek-v4.1-flash`, three sessions: 174s (errored with `getaddrinfo ENOTFOUND opencode.ai`), 9s and 8s.
- **Engineer session record:** the sessions table contains one engineer row — `grok-4.7-low`, started 02:27:30Z, elapsed 9886s, 6000 tokens — ending errored because `.repoos/engineering-report-drafts/1337.md` was missing. Tokens for the other sessions are not recorded.
- **Cost:** the Cost column is `—` for every session; no cost total is recorded.
- **Restarts/swaps:** five watchdog engineer restarts (02:35:01Z, 13:09:42Z, 14:37:07Z, 18:14:40Z, 18:56:39Z) and two “engineer stopped by request” events (16:24:06Z, 21:24:08Z).
- **Close-out gates:** one completed in 566s at 20:05:14Z; the final one completed in 659s at 22:20:04Z.

## What went wrong

- **Stalled or missing handoffs early on.** At 02:56:04Z the watchdog auto-surfaced the task after the agent exited without the handoff signal. Queued messages waited 60m+ at 03:28, 03:54 and 04:19; orphaned engineer and run processes were stopped at 04:18. A later watchdog restarted the engineer after a queued message waited 625m, at 13:09:42Z. Recovery was watchdog restarts, status auto-surfacing and orphan cleanup; no code rollback was recorded.
- **Queued messages cutting turns short.** From 13:25Z through 14:54Z several turns were ended deliberately to deliver queued messages, each logged as exit code 143 with no handoff. CTO completion reminders and overdue-message notices followed. Work resumed each time; the round reports show steady progress despite the interruptions.
- **Agent/runtime failures.** At 15:19:28Z an agent exited with a Cursor `RetriableError: Connection stalled repeatedly`; the debugger session starting at the same time errored after 174s with `ENOTFOUND opencode.ai`. The task went to `needs_input` at 16:09:35Z. It was stopped by request at 16:24:06Z, a model override was applied, and work resumed.
- **UI verification failures.** At 13:49:02Z two shot highlights matched nothing: the Work mobile queue selector and `.drawer-tabs-scroll` on task 1252. At 14:01:26Z the drawer Changes shot detected the “Loading full diff…” state. At 14:53:22Z a shot capture was cancelled. These were fixed by correcting selectors, switching to fixture task `9999`, and waiting for loaded content; later runs captured 3 of 3 shots with clean consoles at 14:06, 17:02, 18:53, 19:33, 21:19 and 22:04.
- **Remote validation failures.** Three handoffs failed remote tests: at 14:37:05Z `mobile-touch-affordances.test.ts` failed for landscape phones and 768px tablets on `thinkpad`; at 18:11:36Z `settings-agents-budget-qa-browser.test.ts` failed Model routing and Budget Controls at 375px on `bee`; at 21:41:56Z the `mobile-touch-affordances` failure recurred after an interrupted turn. Each was followed by another engineering round and a fresh gate. Round 3 removed inline panel padding, allowed long role chips to wrap and added a real phone `:focus` outline; round 4 added `ResizeObserver` plus `document.fonts.ready` so the active Agents tab is revealed after layout settles. The failure did not reproduce on the development machine and had to be reproduced in the runner image.
- **Missing engineering report draft.** At 21:19:07Z handoff failed at review because `.repoos/engineering-report-drafts/1337.md` was missing. Handoffs were re-requested at 21:24:14Z and 21:41:58Z, and the final round completed the process.
- **Stale evidence.** Review passes 2 and 3 were `STALE-EVIDENCE-ONLY` because handoff PNGs predated later gutter and drawer-alignment commits. Re-capturing the declared shots on the current tree cleared this by pass 4.
- **Close-out did not finish first time.** A 566s close-out gate completed at 20:05:14Z, but the task returned to `active` at 20:39:03Z and was handed off again; the reason is not recorded. The final 659s gate at 22:20:04Z led to `done`.

## Learnings

- **Phone and desktop tab strips need different overflow strategies even on the same classes.** Cite which ticket supersedes which: #1337 reverses #1147 for the phone drawer strip, while desktop Agents keeps the #1263 wrap. This belongs in `docs/agent-ui-and-preview-conventions.md`.
- **Reveal the active tab on every layout change, not only mount.** Measured text width changes after fonts load and after resize; a mount-only `scrollTo` passed locally but failed in the Linux runner. `ResizeObserver` plus `document.fonts.ready` is the durable pattern; document it alongside the tab-strip conventions.
- **One padding owner beats nested overrides.** Inline panel padding silently beat the phone media query; moving spacing into shared classes and a single `drawer-pre-tabs` wrapper aligned chrome and content. Worth a short rule in the UI conventions.
- **Geometry tests must exclude horizontally scrollable labels.** Asserting every drawer control fits the clip rect false-fails once tabs legitimately extend past the strip. The updated tests encode this; keep the pattern.
- **Focus audits drive `element.focus()`, not `:focus-visible`.** A phone rule that sets a real `:focus` outline on buttons, links and inputs keeps the computed-style audit stable across WebKit builds. This should be noted in the UI conventions and QA docs.
- **Remote-runner font metrics differ.** A layout that passes locally can still overflow on the runner; reproduce in the runner image before dismissing a remote failure. This belongs in `docs/agent-debugging-and-incidents.md`.
- **Handoff evidence must be captured on the final tree.** Stale PNGs caused two `STALE-EVIDENCE-ONLY` passes. Re-capture declared shots after the last layout commit; the existing shots guidance in AGENTS.md is the right home for a one-line reminder.
- **The engineering report draft is a handoff prerequisite.** A long run can do the work and still fail finalisation if the draft is absent; keep it in `docs/agent-workflow-rules.md` as part of the handoff checklist.
- **Long-running tasks accumulate process noise.** The first recorded engineering round appeared at 14:06Z, nearly 12 hours after creation, while the early log is dominated by stalls and queue handling. Shortening queued-message waits or reducing turn-ending interruptions would make long UI passes cheaper.

## Follow-ups

None recorded in Linked tasks.

<!-- repoos:generated-changes -->
## Changed files

- No changed files.
