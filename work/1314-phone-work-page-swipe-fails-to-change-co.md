---
id: "1314"
title: "Phone Work page: swipe fails to change columns and the task list stops short of the bottom"
type: bug
status: done
priority: p1
area: web
merged_commit: 92fd57f4ac027b569937de131454334f5008595b
assigned_to: ai
created_by: t@t
branch: feat/phone-work-page-swipe-fails-to-change-co
cli_override: codex
model_override: gpt-6-luna
created_at: "2026-12-07T15:29:10Z"
updated_at: "2026-12-07T19:58:55Z"
last_close_out_gate_ms: 114647
last_close_out_gate_at: "2026-12-07T16:52:18.286Z"
review_passes: 1
last_check_failure: "repoos check at 2026-12-07T16:12:37.637Z: repoos check failed: ui verification failed (1 issue(s)): [missing-target] Phone Work list fills the space above bottom navigation (target \"default\"): highlight [data-testid=\"mobile-board-track\"] matched nothing on /work (http://127.0.0.1:33539/work)"
---
## Problem

Follow-up to #1307, seen by Nick on an Android phone (RepoOS Hub app):

- Swiping left or right often does nothing, so the arrow buttons are needed to change column.
- The task list stops well above the bottom navigation. The arrow row and a large empty band below it waste the space.

## Desired UX

The column's task list fills the screen from the header down to the bottom navigation, and swiping left or right anywhere on the list reliably moves to the next or previous column.

## Acceptance criteria

- The task list reaches the bottom navigation at common phone heights, with no empty band. Cards can scroll clear of the floating + button.
- The left/right arrow row below the list is removed; the position dots stay.
- A horizontal swipe starting on a card, its action button or empty list space changes column, including a quick short flick and a slightly diagonal one.
- Vertical scrolling of the list still works and does not change column; a swipe does not also open a card or press its button.
- Tested in a headless browser with touch input at 360x800 and 412x915.

## Notes for AI

- Code: `src/ui-app/src/views/WorkView.vue` (phone swipe track) and `BoardColumn.vue`.
- Find the real cause of the missed swipes (for example `touch-action`, nested scrollers or pointer cancel) in the Android WebView as well as desktop emulation.
- No other new UI. Desktop board unchanged.
- Run the large-board perf test (`src/ui-app/tests/work-board-large-perf-browser.test.ts`).

## Shots
```json
[
{
"label": "Phone Work list fills the space above bottom navigation",
"target": "default",
"route": "/work"
}
]
```

## Screenshots

![f3989a9f-image](/api/tasks/1314/attachments/att_79f50a18-fb35-4089-a978-dc54bf245de9.png)
![8474b46b-image](/api/tasks/1314/attachments/att_345e2733-6785-4e5f-bec5-5453d85404fb.png)
![da75df94-image](/api/tasks/1314/attachments/att_64429ce5-6aa9-4fad-b32e-c2abce5e4029.png)

## Activity

- 2026-12-07T15:29:10Z · created · t@t
- 2026-12-07T15:29:11Z · screenshots
- 2026-12-07T15:29:14Z · cli_override, model_override
- 2026-12-07T15:29:38Z · status inbox→ready
- 2026-12-07T15:29:41Z · status ready→active, branch
- 2026-12-07T15:42:16Z · body
- 2026-12-07T15:55:57Z · body
- 2026-12-07T16:01:34Z · body
- 2026-12-07T16:10:29Z · CTO nudge: held — handoff gate is running
- 2026-12-07T16:12:33Z · note: ui verification failed: ui verification failed (1 issue(s)): [missing-target] Phone Work list fills the space above bottom navigation (target "default"): highlight [data-testid="mobile-board-track"] matched nothing on /work (http://127.0.0.1:33539/work)
- 2026-12-07T16:12:34Z · message_queued at 2026-12-07T16:12:34.284Z
- 2026-12-07T16:12:37Z · message_delivered: 1 message(s)
- 2026-12-07T16:13:40Z · body
- 2026-12-07T16:18:32Z · body
- 2026-12-07T16:25:29Z · CTO nudge: held — handoff gate is running
- 2026-12-07T16:28:39Z · note: ui verification passed: 1 of 1 shot captured with clean console
- 2026-12-07T16:28:41Z · status active→review
- 2026-12-07T16:28:42Z · message_queued at 2026-12-07T16:28:42.294Z
- 2026-12-07T16:29:58Z · note: review pass 1: good to go
- 2026-12-07T16:52:18Z · close-out gate completed in 115s
- 2026-12-07T19:58:55Z · message_dropped: 1 queued message(s) discarded — task is done
