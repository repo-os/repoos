---
id: "1309"
title: "Phone Work page: Done column cards sometimes jump 36px while scrolling"
type: bug
status: review
priority: p2
area: web
assigned_to: ai
created_by: t@t
branch: feat/phone-work-page-done-column-cards-someti
cli_override: codex
model_override: gpt-6-luna
created_at: "2026-12-03T23:28:57Z"
updated_at: "2026-12-09T06:57:49Z"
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

## Activity

- 2026-12-03T23:28:57Z · created · t@t
- 2026-12-09T04:03:52Z · cli_override, model_override
- 2026-12-09T04:03:56Z · status inbox→ready
- 2026-12-09T04:04:00Z · status ready→active, branch
- 2026-12-09T06:57:49Z · status active→review
