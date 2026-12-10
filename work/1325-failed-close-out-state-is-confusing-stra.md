---
id: "1325"
title: "Failed close-out state is confusing: stray yellow gate pill pushes Move to done down, and the card offers only Fix"
type: bug
status: done
priority: p2
area: web
merged_commit: 95046930cc12e2374b45a70edd4a72666155bcbb
assigned_to: ai
created_by: t@t
branch: feat/failed-close-out-state-is-confusing-stra
cli_override: cursor
model_override: composer-2.5
review_cli_override: claude code
review_model_override: haiku
created_at: "2026-12-09T16:52:45Z"
updated_at: "2026-12-09T23:09:38Z"
last_close_out_gate_ms: 1453679
last_close_out_gate_at: "2026-12-09T23:03:35.082Z"
review_passes: 4
review_rounds: 2
dev_error_count: 11
---
## Problem

Seen on #1312 (2026-12-10), which was reviewed "good to go" and ready to merge, but whose last close-out had failed earlier for reasons already fixed on main (#1319). Nick could not tell what state it was in:

1. **Yellow pill in the drawer header.** "Last successful close-out gate: 19 min" sits beside Stop work and pushes the Move to done button onto its own row. Nick can't interpret it and expects Move to done in that top row.
2. **The board card shows only a red "Fix" action** (with the failure summary) and no Move to done / retry. A normal user would click Fix, which sends an engineer after a failure that may no longer apply (here it was stale; the right action was simply to retry Move to done).
3. **A "HANDOFF FAILED" badge** in the drawer title row, on a task whose review passed and which `repoos landable` says is ready. The wording blames the handoff when the failure was in a close-out.
4. The failure record stays after main has changed in the meantime, with nothing saying it may be out of date.

## Desired UX

- The yellow pill is either removed or moved to its own line below the action row; Move to done stays in the first action row.
- When a close-out failed but the task is otherwise landable, the card and the drawer offer **Retry Move to done** (clearly worded) next to Fix, and a short line explains the difference: Fix sends an engineer to change the branch; Retry re-runs the gate.
- The badge says what failed ("Close-out failed"), not "Handoff failed", when the handoff passed.
- If main has moved since the failure was recorded, say so on the failure ("main changed since this failed — retry may pass").

## Acceptance criteria

- [ ] Drawer: Move to done is in the first action row with Stop work, at phone and desktop widths; the yellow pill no longer displaces it
- [ ] Board card with a failed close-out on a landable task shows a retry/Move to done action as well as Fix
- [ ] Badge text matches the failing stage
- [ ] The "main moved since failure" hint appears only when it is true
- [ ] Tests cover the card/drawer states above

## Notes for AI

Reproduce with a review-state task whose last close-out failed. The failed state comes from the close-out failure record, not from `repoos landable`. No other new UI beyond what is described.

## Shots
```json
[
{
"label": "Failed close-out card with retry",
"target": "default",
"route": "/work",
"highlight": "[data-task-id=\"9999\"] .tc-done-error",
"state": "card:closeOutFailedLandable"
},
{
"label": "Failed close-out drawer actions",
"target": "default",
"route": "/work?task=9999",
"highlight": ".drawer-done-error",
"state": "card:closeOutFailedLandable"
},
{
"label": "Failed close-out drawer at phone width",
"target": "default",
"route": "/work?task=9999",
"highlight": ".quickbar-row",
"state": "drawer:closeOutFailedLandableNarrow",
"viewportWidth": 375,
"viewportHeight": 844
}
]
```

## Screenshots

![Task drawer for #1312: yellow 'Last successful close-out gate: 19 min' pill beside Stop work pushes Move to done onto its own row; HANDOFF FAILED badge shown on a task that is ready to merge](/api/tasks/1325/attachments/att_833a03b6-90ea-437b-ae19-98e32d6655ed.png)
![Board card for the same task: the only action is Fix, no Move to done / retry](/api/tasks/1325/attachments/att_5200cd7d-74b1-47f6-8cc1-8b1392c1c69d.png)

## Activity

- 2026-12-09T16:52:45Z · created · t@t
- 2026-12-09T16:52:46Z · screenshots
- 2026-12-09T16:52:50Z · cli_override, model_override
- 2026-12-09T16:52:57Z · status inbox→ready
- 2026-12-09T16:53:02Z · status ready→active, branch
- 2026-12-09T16:56:52Z · body
- 2026-12-09T17:20:29Z · body
- 2026-12-09T17:27:19Z · CTO nudge: held — handoff gate is running
- 2026-12-09T17:44:22Z · handoff failed · remote validation failed: test failure: tests/ui-verification-config.test.ts > stale-only review stays in review (#0766) > stale-only with auto-refresh enabled refreshes once and never bounces (#0772), tests/work-board-large-perf-browser.test.ts > Work board with 1200 tasks (WebKit, generated fixture) > opens, filters, and scrolls at 375px within budget, tests/agent-review.test.ts > agent review before human sign-off (#0101) > gates follow-up creation before the freeze and rejects Land anyway without an eligible review on mini — fix it in the feature branch and re-run the gate
- 2026-12-09T17:44:23Z · message_queued at 2026-12-09T17:44:23.347Z
- 2026-12-09T17:47:18Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-09T17:47:31Z · watchdog: restarting engineer because a queued message waited 3m with no live process
- 2026-12-09T17:47:35Z · message_delivered: 1 message(s)
- 2026-12-09T17:51:41Z · body
- 2026-12-09T18:01:51Z · body
- 2026-12-09T18:07:18Z · CTO nudge: held — handoff gate is running
- 2026-12-09T18:27:08Z · note: ui verification passed: 2 of 2 shots captured with clean console
- 2026-12-09T18:27:10Z · status active→review
- 2026-12-09T18:27:11Z · message_queued at 2026-12-09T18:27:11.248Z
- 2026-12-09T18:28:38Z · note: review pass 1: good to go
- 2026-12-09T18:30:36Z · review_cli_override, review_model_override
- 2026-12-09T18:30:37Z · review_model_override
- 2026-12-09T18:32:12Z · status review→active
- 2026-12-09T18:32:12Z · note: follow-up message — moved from review to active so work can be committed and re-handoffed
- 2026-12-09T18:32:12Z · message_delivered: 1 message(s)
- 2026-12-09T18:33:11Z · CTO nudge: held — remote validation is running
- 2026-12-09T18:42:19Z · CTO nudge: held — remote validation is running
- 2026-12-09T19:11:12Z · body
- 2026-12-09T19:21:09Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: The styling changes are implemented, and both final shots were captured. I haven’t requested handoff because I couldn’t inspect them: RepoOS saved the PNGs in the main checkout, which you marked off-limits. May I read only the two generate… · stderr: (empty)
- 2026-12-09T19:21:11Z · note: handoff requested (cli)
- 2026-12-09T19:22:19Z · CTO nudge: held — handoff gate is running
- 2026-12-09T19:24:59Z · status active→review
- 2026-12-09T19:24:59Z · note: shots: skipped — 6 shots already captured — an engineer-made capture pre-empts the automatic one
- 2026-12-09T19:24:59Z · message_queued at 2026-12-09T19:24:59.833Z
- 2026-12-09T19:25:00Z · note: shots: skipped — 6 shots already captured — an engineer-made capture pre-empts the automatic one
- 2026-12-09T19:27:29Z · note: review pass 2: needs some work
- 2026-12-09T19:27:30Z · status review→active
- 2026-12-09T19:27:33Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-09T19:28:19Z · message_delivered: 1 message(s)
- 2026-12-09T19:30:43Z · body
- 2026-12-09T19:32:19Z · CTO nudge: held — remote validation is running
- 2026-12-09T19:42:32Z · agent exited with an error (codex) · Codex exited with an error. Open Raw CLI error for details. (CLI: 2026-12-09T19:42:31.901649Z ERROR codex_core::session: failed to record rollout items: thread 01a25bb9-43b8-7372-9ca9-bdbefa6e7eeb not found)
- 2026-12-09T19:42:32Z · engineer crash recovery: resuming codex + gpt-6.1-terra (1/3 crashes in 30m) · Codex exited with an error. Open Raw CLI error for details. (CLI: 2026-12-09T19:42:31.901649Z ERROR codex_core::session: failed to record rollout items: thread 01a25bb9-43b8-7372-9ca9-bdbefa6e7eeb not found)
- 2026-12-09T19:42:36Z · needs_input
- 2026-12-09T19:42:41Z · agent exited with an error (codex) · Reading additional input from stdin... Open Raw CLI error for details. (CLI: Reading additional input from stdin...)
- 2026-12-09T19:52:56Z · watchdog: restarting engineer after 10m with no live process
- 2026-12-09T19:53:04Z · agent exited with an error (codex) · Reading additional input from stdin... Open Raw CLI error for details. (CLI: Reading additional input from stdin...)
- 2026-12-09T20:03:11Z · watchdog: restarting engineer after 10m with no live process
- 2026-12-09T20:03:20Z · agent exited with an error (codex) · Reading additional input from stdin... Open Raw CLI error for details. (CLI: Reading additional input from stdin...)
- 2026-12-09T20:13:27Z · watchdog: restarting engineer after 10m with no live process
- 2026-12-09T20:13:36Z · agent exited with an error (codex) · Reading additional input from stdin... Open Raw CLI error for details. (CLI: Reading additional input from stdin...)
- 2026-12-09T20:23:42Z · watchdog: restarting engineer after 10m with no live process
- 2026-12-09T20:23:58Z · agent exited with an error (codex) · Reading additional input from stdin... Open Raw CLI error for details. (CLI: Reading additional input from stdin...)
- 2026-12-09T20:33:58Z · watchdog: restarting engineer after 10m with no live process
- 2026-12-09T20:34:07Z · agent exited with an error (codex) · Reading additional input from stdin... Open Raw CLI error for details. (CLI: Reading additional input from stdin...)
- 2026-12-09T20:44:14Z · watchdog: restarting engineer after 10m with no live process
- 2026-12-09T20:44:22Z · agent exited with an error (codex) · Reading additional input from stdin... Open Raw CLI error for details. (CLI: Reading additional input from stdin...)
- 2026-12-09T20:54:29Z · watchdog: restarting engineer after 10m with no live process
- 2026-12-09T20:54:32Z · engineer stopped by request
- 2026-12-09T20:54:47Z · agent exited with an error (codex) · Reading additional input from stdin... Open Raw CLI error for details. (CLI: Reading additional input from stdin...)
- 2026-12-09T21:04:59Z · watchdog: restarting engineer after 10m with no live process
- 2026-12-09T21:05:36Z · agent exited with an error (codex) · Reading additional input from stdin... Open Raw CLI error for details. (CLI: Reading additional input from stdin...)
- 2026-12-09T21:09:03Z · needs_input
- 2026-12-09T21:09:14Z · cli_override, model_override
- 2026-12-09T21:10:35Z · agent exited with an error (codex) · Reading additional input from stdin... Open Raw CLI error for details. (CLI: Reading additional input from stdin...)
- 2026-12-09T21:20:44Z · watchdog: restarting engineer after 10m with no live process
- 2026-12-09T21:26:12Z · body
- 2026-12-09T21:26:44Z · body
- 2026-12-09T21:32:22Z · message_queued at 2026-12-09T21:32:22.826Z
- 2026-12-09T21:32:23Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-09T21:35:31Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-09T21:35:34Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Copying the shots section into the branch task file — `repoos update` wrote only to the main checkout. · stderr: Reading additional input from stdin... Reading additional input from stdin... Reading additional input from stdin... Reading additional input from stdin... Reading additional input from stdin... Reading additional input from stdin... Reading additional input from stdin... Reading additional input from stdin...
- 2026-12-09T21:36:07Z · message_delivered: 1 message(s)
- 2026-12-09T21:37:22Z · message_queued at 2026-12-09T21:37:22.533Z
- 2026-12-09T21:37:22Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-09T21:40:22Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-09T21:40:23Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Copying the shots section into the branch task file — `repoos update` wrote only to the main checkout. · stderr: Reading additional input from stdin... Reading additional input from stdin... Reading additional input from stdin... Reading additional input from stdin... Reading additional input from stdin... Reading additional input from stdin... Reading additional input from stdin... Reading additional input from stdin...
- 2026-12-09T21:40:24Z · message_delivered: 1 message(s)
- 2026-12-09T21:42:21Z · message_queued at 2026-12-09T21:42:21.382Z
- 2026-12-09T21:42:22Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-09T21:46:37Z · queued message undelivered for 4m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-09T21:46:38Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Copying the shots section into the branch task file — `repoos update` wrote only to the main checkout. · stderr: Reading additional input from stdin... Reading additional input from stdin... Reading additional input from stdin... Reading additional input from stdin... Reading additional input from stdin... Reading additional input from stdin... Reading additional input from stdin... Reading additional input from stdin...
- 2026-12-09T21:46:38Z · message_delivered: 1 message(s)
- 2026-12-09T21:47:21Z · message_queued at 2026-12-09T21:47:21.097Z
- 2026-12-09T21:47:21Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-09T21:50:29Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-09T21:50:31Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Previous check was aborted during remote validation. Restarting verification and monitoring to completion. · stderr: Reading additional input from stdin... Reading additional input from stdin... Reading additional input from stdin... Reading additional input from stdin... Reading additional input from stdin... Reading additional input from stdin... Reading additional input from stdin... Reading additional input from stdin...
- 2026-12-09T21:50:31Z · message_delivered: 1 message(s)
- 2026-12-09T21:51:15Z · orphaned run process stopped · pid 29857 · ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=15 -o ServerAliveInterval · cpu 0s · age 13m
- 2026-12-09T21:52:20Z · CTO nudge: held — handoff gate is running
- 2026-12-09T22:12:32Z · status active→review
- 2026-12-09T22:12:33Z · note: shots: skipped — 9 shots already captured — an engineer-made capture pre-empts the automatic one
- 2026-12-09T22:12:35Z · note: shots: skipped — 9 shots already captured — an engineer-made capture pre-empts the automatic one
- 2026-12-09T22:12:40Z · message_queued at 2026-12-09T22:12:40.780Z
- 2026-12-09T22:14:45Z · note: review pass 3: needs some work
- 2026-12-09T22:14:47Z · message_delivered: 1 message(s)
- 2026-12-09T22:14:49Z · status review→active
- 2026-12-09T22:17:31Z · CTO nudge: held — handoff gate is running
- 2026-12-09T22:32:41Z · status active→review
- 2026-12-09T22:32:41Z · note: shots: skipped — 9 shots already captured — an engineer-made capture pre-empts the automatic one
- 2026-12-09T22:32:42Z · note: shots: skipped — 9 shots already captured — an engineer-made capture pre-empts the automatic one
- 2026-12-09T22:32:42Z · message_queued at 2026-12-09T22:32:42.557Z
- 2026-12-09T22:34:54Z · note: review pass 4: good to go
- 2026-12-09T23:03:35Z · close-out gate completed in 1454s
- 2026-12-09T23:04:43Z · status done→done, release:success
- 2026-12-09T23:09:38Z · message_dropped: 1 queued message(s) discarded — task is done
