---
id: "1307"
title: "Mobile Work page: swipeable desktop columns, filters behind a button, floating + for new task"
type: feature
status: done
priority: p1
area: web
merged_commit: 9a85b414ca828052dbabaa9c236d5a8017bf3c6e
assigned_to: ai
created_by: t@t
branch: feat/mobile-work-page-swipeable-desktop-colum
cli_override: codex
model_override: gpt-6-luna
created_at: "2026-12-03T09:38:16Z"
updated_at: "2026-12-03T23:37:04Z"
last_close_out_gate_ms: 200241
last_close_out_gate_at: "2026-12-03T15:04:54.072Z"
review_passes: 2
review_rounds: 1
---
## Problem

On a phone the Work page is not usable. Search, Show, sort, priority, area, story and toggle filters plus a large New task button fill the top of the screen, so only about two task cards are visible below (see screenshot). It also shows a single "Needs attention" list instead of the board columns people know from desktop.

This replaces the single-column mobile queue design from #1113 and #1138.

## Acceptance criteria

- On phone widths the Work page shows the same columns as the desktop board, in the same order, one column at a time; the user swipes left and right to move between columns.
- The current column's name and task count stay visible, and it is clear that more columns exist on either side.
- Each column scrolls vertically on its own and uses most of the screen height between the app header and the bottom tabs.
- Search, sort and all current filters are hidden behind one filter button and take no vertical space when closed. The button shows when any filter is active, and Reset still works.
- New task is a floating round + button at the bottom right, above the bottom tabs, like the one in the Tiao app. It never hides the last card permanently (the column has enough bottom clearance).
- Nothing reachable today becomes unreachable on a phone, including held and human tasks and tasks that need the user.
- Swiping between columns does not conflict with vertical scrolling or opening a task, and returning from a task keeps the same column and scroll position.
- Desktop layout is unchanged.
- Works at 375 px width in light and dark themes.

## Notes for AI

- Relevant code: `src/ui-app/src/views/WorkView.vue`, `src/ui-app/src/components/MobileWorkQueue.vue`, `BoardColumn.vue`, `BoardQueueFilters.vue`, `BoardQueueSearch.vue`. Prefer reusing the desktop column component over a second implementation.
- Related: #0303 (ready) describes a touch-first mobile Work queue; check it for overlap and say in the handoff if it is now obsolete. Do not change its status.
- Default column on open: the first column with something that needs the user, otherwise Active. Remember the last column the user chose.
- Follow the overlay rules in AGENTS.md (Teleport to body, `data-overlay-layer`) for the filter sheet; no native selects.
- Only the UI named above; no other new UI.
- Declare mobile-width `## Shots` for the columns, the open filter sheet and the + button.

## Desired UX
Open Work on a phone: the screen is almost entirely one board column of task cards. Swipe left or right to move to the neighbouring column; its name and count show which one you are on. A filter button opens search, sort and filters, then closes out of the way. A floating + button at the bottom right creates a new task.

## Shots
```json
[
{
"label": "Swipeable board columns on mobile",
"target": "default",
"route": "/work",
"highlight": "[data-testid=mobile-board-track]",
"viewport": "phone",
"viewportWidth": 390,
"viewportHeight": 844
},
{
"label": "Mobile filter sheet",
"target": "default",
"route": "/work",
"highlight": "[data-testid=mobile-filter-sheet]",
"steps": [
{
"click": "[data-testid=mobile-filter-button]"
}
],
"viewport": "phone",
"viewportWidth": 390,
"viewportHeight": 844
},
{
"label": "Floating new task button",
"target": "default",
"route": "/work",
"highlight": "[data-testid=mobile-new-task]",
"viewport": "phone",
"viewportWidth": 390,
"viewportHeight": 844
}
]
```

## Screenshots

![c1e7af12-image](/api/tasks/1307/attachments/att_03124c1c-dd28-4514-88f3-c40639e91ac0.png)

## Activity

- 2026-12-03T09:38:16Z · created · t@t
- 2026-12-03T09:38:16Z · screenshots
- 2026-12-03T09:38:17Z · needs_input
- 2026-12-03T09:38:24Z · body: Desired UX (added)
- 2026-12-03T09:38:25Z · needs_input
- 2026-12-03T11:00:26Z · cli_override, model_override
- 2026-12-03T11:00:30Z · status inbox→ready
- 2026-12-03T11:00:34Z · status ready→active, branch
- 2026-12-03T11:06:29Z · body
- 2026-12-03T11:06:58Z · body
- 2026-12-03T11:14:18Z · body
- 2026-12-03T11:37:48Z · body
- 2026-12-03T11:52:41Z · body
- 2026-12-03T12:01:15Z · body
- 2026-12-03T12:03:40Z · CTO nudge: held — handoff gate is running
- 2026-12-03T12:08:49Z · note: ui verification passed: 2 of 3 shots captured with clean console
- 2026-12-03T12:08:54Z · status active→review
- 2026-12-03T12:08:55Z · message_queued at 2026-12-03T12:08:55.458Z
- 2026-12-03T12:10:33Z · note: review pass 1: needs some work
- 2026-12-03T12:10:34Z · message_delivered: 1 message(s)
- 2026-12-03T12:10:34Z · status review→active
- 2026-12-03T12:10:37Z · CTO nudge: held — remote validation is running
- 2026-12-03T12:25:20Z · body
- 2026-12-03T12:31:45Z · body
- 2026-12-03T12:43:42Z · CTO nudge: held — handoff gate is running
- 2026-12-03T12:50:53Z · note: ui verification passed: 2 of 3 shots captured with clean console
- 2026-12-03T12:51:01Z · status active→review
- 2026-12-03T12:51:01Z · message_queued at 2026-12-03T12:51:01.839Z
- 2026-12-03T12:52:09Z · note: review pass 2: good to go
- 2026-12-03T13:58:43Z · message_overdue: still queued after 60m without being delivered
- 2026-12-03T15:04:54Z · close-out gate completed in 200s
- 2026-12-03T15:07:21Z · status done→done, release:success
- 2026-12-03T21:13:33Z · message_dropped: 1 queued message(s) discarded — task is done
- 2026-12-03T23:37:04Z · message_dropped: 1 queued message(s) discarded — task is done
