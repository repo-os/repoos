---
id: "1346"
title: Agent questions show a literal \n instead of line breaks
type: bug
status: done
priority: p2
area: [core, web]
merged_commit: a12186aecde273370067177cf6c016d419a36d1d
assigned_to: ai
created_by: t@t
branch: feat/agent-questions-show-a-literal-n-instead
created_at: "2026-12-11T07:28:47Z"
updated_at: "2026-12-11T08:07:15Z"
last_close_out_gate_ms: 76998
last_close_out_gate_at: "2026-12-11T07:55:42.987Z"
review_passes: 1
---
## Problem

An agent asked four questions on a task and they rendered as one run-on item with literal `\n` between them, in both the drawer's "Questions for you" banner and the PM tab.

Cause: the CLI help suggests `--questions "Q1\nQ2"`, but inside shell double quotes `\n` stays a backslash and an `n`. `parseQuestions` in `src/commands/tasks.ts` only splits on real newlines.

## Desired UX

Each question shows as its own numbered item, and any line breaks inside a question are preserved.

## Acceptance criteria

- `--questions "Q1\nQ2"` (literal backslash-n) and a real newline both produce two questions, in `repoos new` and `repoos update`. Test both.
- A JSON array still works, and line breaks inside one of its entries are kept and rendered (banner and PM tab).
- Tasks that already stored a literal `\n` in `questions` display as separate lines without a manual edit.

## Notes for AI

Look at `parseQuestions` in `src/commands/tasks.ts`, the question lists in `TaskDrawer.vue` and `PmChatSurface.vue`, and their styles in `style.css`. Keep plain-text Q&A as is; no new UI.

## Shots
```json
[
{
"label": "Questions with separate items and preserved line breaks",
"target": "default",
"route": "/work?task=9999",
"highlight": ".questions-for-you-list",
"state": "drawer:questions"
},
{
"label": "Questions in the PM tab",
"target": "default",
"route": "/work?task=9999",
"highlight": ".pm-open-questions-list",
"steps": [
{
"click": ".questions-for-you-answer"
}
],
"state": "drawer:questions"
}
]
```

## Screenshots

![Four questions run together with literal \n in the banner and PM tab](/api/tasks/1346/attachments/att_f8c94bfc-0c14-4f2c-83dc-bc02aa5a5e8e.webp)

## Activity

- 2026-12-11T07:28:47Z · created · t@t
- 2026-12-11T07:28:48Z · screenshots
- 2026-12-11T07:28:54Z · status inbox→ready
- 2026-12-11T07:28:55Z · status ready→active, branch
- 2026-12-11T07:31:30Z · body
- 2026-12-11T07:45:24Z · body
- 2026-12-11T07:47:23Z · CTO nudge: held — handoff gate is running
- 2026-12-11T07:49:00Z · note: ui verification passed: 2 of 2 shots captured with clean console
- 2026-12-11T07:49:01Z · status active→review
- 2026-12-11T07:49:01Z · message_queued at 2026-12-11T07:49:01.918Z
- 2026-12-11T07:51:34Z · note: review pass 1: good to go
- 2026-12-11T07:55:42Z · close-out gate completed in 77s
- 2026-12-11T07:55:59Z · status done→done, release:success
- 2026-12-11T08:07:15Z · message_dropped: 1 queued message(s) discarded — task is done
