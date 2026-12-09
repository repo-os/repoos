---
id: "1309"
title: "Phone Work page: Done column cards sometimes jump 36px while scrolling"
type: bug
status: done
priority: p2
area: web
merged_commit: 168bc1399df4ad463d7d5b6746baeee352573711
assigned_to: ai
created_by: t@t
branch: feat/phone-work-page-done-column-cards-someti
cli_override: codex
model_override: gpt-6-luna
created_at: "2026-12-03T23:28:57Z"
updated_at: "2026-12-09T07:39:56Z"
last_close_out_gate_ms: 187444
last_close_out_gate_at: "2026-12-09T07:10:10.535Z"
review_passes: 1
last_check_failure: "repoos check at 2026-12-09T06:32:46.693Z: repoos check failed: ui verification failed (2 issue(s)): [route] auto: matched src/ui-app/** · phone 390x844: declared route / but the browser landed on /work (login or redirect?) (captured http://127.0.0.1:38421/work) (http://127.0.0.1:38421/work); [route] auto: matched src/ui-app/** · desktop 1280x800: declared route / but the browser landed on /work (login or redirect?) (captured http://127.0.0.1:38421/work) (http://127.0.0.1:38421/work)"
handoff_signal_retry_count: 1
---
## Problem

Since #1307 the phone Work page uses the windowed desktop Done column. `src/ui-app/tests/work-board-large-perf-browser.test.ts` at 375px intermittently reports `maxCardJumpPx` 36.375 instead of 0 (about 1 run in 6 on Nick's Mac): a card that stays mounted moves while the window shifts. Desktop and tablet widths stay at 0. This can also fail the release gate.

## Desired UX

Scrolling the Done column on a phone never makes cards visibly jump.

## Acceptance criteria

- The cause is identified (likely height measurement timing in `BoardColumn.vue`'s windowing).
- The 375px case passes 20 runs in a row with the zero-jump assertion unchanged.
- Desktop behaviour is unchanged.

## Notes for AI

- Do not loosen the assertion. No new UI.

## Shots
```json
[
{
"label": "Work board Done column",
"target": "default",
"route": "/work",
"highlight": "[data-board-column=\"done\"]"
}
]
```

## Activity

- 2026-12-03T23:28:57Z · created · t@t
- 2026-12-09T04:03:52Z · cli_override, model_override
- 2026-12-09T04:03:56Z · status inbox→ready
- 2026-12-09T04:04:00Z · status ready→active, branch
- 2026-12-09T04:24:12Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: **Task #1309 remains unresolved and active.** I did not request handoff. The height-cache changes in [BoardColumn.vue](/Users/nick/code/nick/repoos-worktrees/feat/phone-work-page-done-column-cards-someti/src/ui-app/src/components/BoardColu… · stderr: Reading additional input from stdin... 2026-12-09T04:04:52.735735Z ERROR codex_models_manager::manager: failed to refresh available models: request timed out 2026-12-09T04:09:27.745880Z ERROR codex_models_manager::manager: failed to refresh available models: request timed out 2026-12-09T04:14:02.773630Z ERROR codex_mo…
- 2026-12-09T05:51:40Z · message_queued at 2026-12-09T05:51:40.645Z
- 2026-12-09T05:51:40Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-09T05:51:45Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-09T05:52:08Z · body
- 2026-12-09T05:54:54Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-09T05:54:54Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code unknown) · last assistant: The smoke failure was a race in its helper: the board shell was visible before the fixture task had loaded. Waiting for card `9001` makes the smoke pass. I’ve also independently rerun the timed-out Inbox case successfully. I’m rerunning th… · stderr: 2026-12-09T04:29:34.054271Z ERROR codex_models_manager::manager: failed to refresh available models: request timed out 2026-12-09T04:29:34.193010Z ERROR codex_models_manager::manager: failed to refresh available models: request timed out 2026-12-09T04:29:57.331180Z ERROR codex_models_manager::manager: failed to refres…
- 2026-12-09T05:54:55Z · message_delivered: 1 message(s)
- 2026-12-09T05:56:40Z · message_queued at 2026-12-09T05:56:40.413Z
- 2026-12-09T05:56:40Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-09T05:59:49Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-09T05:59:50Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code unknown) · last assistant: The long scoped check is still running: remote validation passed, and RepoOS is finishing its local rendered-contrast guard. The 20-run phone test and browser suite are green; I’ll wait for the check’s final exit before handoff. · stderr: 2026-12-09T05:55:03.696084Z ERROR codex_core::tools::router: error=write_stdin failed: Unknown process id 21331
- 2026-12-09T05:59:50Z · message_delivered: 1 message(s)
- 2026-12-09T06:01:40Z · message_queued at 2026-12-09T06:01:40.030Z
- 2026-12-09T06:01:40Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-09T06:04:46Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-09T06:04:49Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-09T06:04:50Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code unknown) · last assistant: The scoped check has started its remote validation on the unchanged checkpoint. It is still progressing through the required gate; I’m letting it finish so the handoff is backed by a complete result. · stderr: 2026-12-09T05:59:55.037097Z ERROR codex_core::util: Custom tool call output is missing for call id: call_ad95cc73620147f1994ca26016b64d8c 2026-12-09T06:00:04.654331Z ERROR codex_core::util: Custom tool call output is missing for call id: call_ad95cc73620147f1994ca26016b64d8c
- 2026-12-09T06:04:50Z · message_delivered: 1 message(s)
- 2026-12-09T06:06:40Z · message_queued at 2026-12-09T06:06:40.039Z
- 2026-12-09T06:06:40Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-09T06:10:35Z · queued message undelivered for 4m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-09T06:10:35Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code unknown) · last assistant: Remote build has passed and the changed-path suite is now running on the task checkpoint. The earlier interruption occurred before the gate could print its final summary, so I’m watching this run through the remaining tests and local guard… · stderr: 2026-12-09T06:04:59.143140Z ERROR codex_core::tools::router: error=write_stdin failed: Unknown process id 53572
- 2026-12-09T06:10:35Z · message_delivered: 1 message(s)
- 2026-12-09T06:11:26Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: The fix is implemented, and the unchanged 375px jump assertion passed 20 consecutive runs with `maxCardJumpPx: 0`. Desktop and tablet cases passed in the target browser suite, and the UI smoke test passed after fixing its fixture-load wait… · stderr: 2026-12-09T06:10:39.547474Z ERROR codex_core::util: Custom tool call output is missing for call id: call_6e40754dd3994eaca8f4afb21afbaf8d 2026-12-09T06:10:51.124197Z ERROR codex_core::util: Custom tool call output is missing for call id: call_6e40754dd3994eaca8f4afb21afbaf8d 2026-12-09T06:11:18.072948Z ERROR codex_cor…
- 2026-12-09T06:11:52Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-09T06:20:27Z · body
- 2026-12-09T06:26:52Z · CTO nudge: held — handoff gate is running
- 2026-12-09T06:32:42Z · note: ui verification failed: ui verification failed (2 issue(s)): [route] auto: matched src/ui-app/** · phone 390x844: declared route / but the browser landed on /work (login or redirect?) (captured http://127.0.0.1:38421/work) (http://127.0.0.1:38421/work); [route] auto: matched src/ui-app/** · desktop 1280x800: declared route / but the browser landed on /work (login or redirect?) (captured http://127.0.0.1:38421/work) (http://127.0.0.1:38421/work)
- 2026-12-09T06:32:43Z · message_queued at 2026-12-09T06:32:43.379Z
- 2026-12-09T06:32:46Z · message_delivered: 1 message(s)
- 2026-12-09T06:33:14Z · body
- 2026-12-09T06:39:17Z · body
- 2026-12-09T06:48:21Z · body
- 2026-12-09T06:51:52Z · CTO nudge: held — handoff gate is running
- 2026-12-09T06:57:46Z · note: ui verification passed: 1 of 1 shot captured with clean console
- 2026-12-09T06:57:49Z · status active→review
- 2026-12-09T06:57:49Z · message_queued at 2026-12-09T06:57:49.675Z
- 2026-12-09T06:59:13Z · note: review pass 1: good to go
- 2026-12-09T07:10:10Z · close-out gate completed in 187s
- 2026-12-09T07:11:24Z · status done→done, release:success
- 2026-12-09T07:39:56Z · message_dropped: 1 queued message(s) discarded — task is done
