---
id: "1320"
title: Board card keeps showing a stale checks progress bar after review passed
type: feature
status: done
priority: p2
area: web
merged_commit: ec2763bf3a8376cf78e1273b72669b40d12958ad
assigned_to: ai
created_by: t@t
branch: feat/board-card-keeps-showing-a-stale-checks-
cli_override: codex
model_override: gpt-6-luna
created_at: "2026-12-09T10:35:58Z"
updated_at: "2026-12-09T17:02:32Z"
last_close_out_gate_ms: 1189103
last_close_out_gate_at: "2026-12-09T16:59:13.444Z"
review_passes: 1
last_check_failure: "repoos check at 2026-12-09T12:23:30.497Z: repoos check failed: ui verification failed (1 issue(s)): [missing-target] Stale handoff progress hidden on task card (target \"default\"): state \"card:handoffStaleActive\" did not render on target \"default\" — the page at /work did not apply the fixture (is this the app target?) (http://127.0.0.1:42409/work?shotState=card%3AhandoffStaleActive)"
---
## Problem
A task card in the Review column shows "REVIEW PASSED · READY TO FINISH" and a "Move to done" button, but still shows an activity progress bar reading "Checks · step 9 of 9 · 8m 45s". The task is not running anything: `repoos handoff-status` says passed/step done, `repoos agents` shows no agents, and `repoos landable` is green. The bar is stale. Seen on Tiao #0201 (and Nick saw a similar stale "issues" display on #0200, which cleared on refresh and showed as a normal done card).

## Desired UX
- Once the handoff has passed and no check or agent is running, the card shows no progress bar and no running timer.
- The card state updates without a manual refresh when a handoff or close-out finishes.
- A card never shows a problem or activity indicator that contradicts the task's actual state.

## Acceptance criteria
- Reproduce: a task whose last check step (9 of 9) completes and whose handoff passes; the card clears the bar live, without reload.
- Same for the card shown while a task moves from review to done (no leftover issue badge until refresh).
- Test covering the card's state when the final check step finishes (the SSE or poll update clears the progress state).

## Notes for AI
Found on a Tiao board but the bug is in the RepoOS web UI board card. Look at how the card derives its progress/activity state from check steps and handoff status, and why the final "step N of N" event is not treated as terminal. Do not add new UI; fix the stale state only.

- Second instance, on the RepoOS board itself (second screenshot): #1317 in Review shows REVIEW PASSED · READY TO FINISH and a Move to done button, but also a green progress bar reading "Checks · step 11 of 14 · 18m 44s · stale". The card already labels the bar "stale" and still draws it, so the stale marker should hide the bar and timer, not decorate them.
- Here the step is not the last one (11 of 14), so the cause is not only a missing final-step event: a finished handoff check leaves its last progress snapshot on the card.
- Check both the live path (SSE/poll update) and first paint (a reload must not show the bar), and a check re-run after review passed.

## Shots
```json
[
{
"label": "Task board checks progress state",
"target": "default",
"route": "/work"
}
]
```

## Screenshots

![Tiao #0201: review passed, card still shows Checks step 9 of 9 with a progress bar](/api/tasks/1320/attachments/att_cbc6f302-8e71-462b-9e06-645d3fb0ca5b.png)
![RepoOS board, #1317: 'Review passed · ready to finish' yet still 'Checks · step 11 of 14 · 18m 44s · stale' with a progress bar](/api/tasks/1320/attachments/att_4d975e5e-b586-4b28-aa24-ad736007b3c2.png)

## Activity

- 2026-12-09T10:35:58Z · created · t@t
- 2026-12-09T10:36:01Z · screenshots
- 2026-12-09T12:05:00Z · screenshots
- 2026-12-09T12:05:03Z · body: Notes for AI (added 3, removed 1)
- 2026-12-09T12:05:09Z · body: Notes for AI (added 4, removed 3)
- 2026-12-09T12:05:10Z · cli_override, model_override
- 2026-12-09T12:05:13Z · status inbox→ready
- 2026-12-09T12:05:15Z · status ready→active, branch
- 2026-12-09T12:08:40Z · body
- 2026-12-09T12:11:52Z · body
- 2026-12-09T12:17:14Z · CTO nudge: held — handoff gate is running
- 2026-12-09T12:23:26Z · note: ui verification failed: ui verification failed (1 issue(s)): [missing-target] Stale handoff progress hidden on task card (target "default"): state "card:handoffStaleActive" did not render on target "default" — the page at /work did not apply the fixture (is this the app target?) (http://127.0.0.1:42409/work?shotState=card%3AhandoffStaleActive)
- 2026-12-09T12:23:26Z · message_queued at 2026-12-09T12:23:26.875Z
- 2026-12-09T12:23:30Z · message_delivered: 1 message(s)
- 2026-12-09T12:24:38Z · body
- 2026-12-09T12:43:26Z · body
- 2026-12-09T12:52:14Z · CTO nudge: held — handoff gate is running
- 2026-12-09T13:10:33Z · note: ui verification passed: 1 of 1 shot captured with clean console
- 2026-12-09T13:10:35Z · status active→review
- 2026-12-09T13:10:36Z · message_queued at 2026-12-09T13:10:36.477Z
- 2026-12-09T13:13:34Z · note: review pass 1: good to go
- 2026-12-09T15:46:49Z · message_overdue: still queued after 60m without being delivered
- 2026-12-09T16:59:13Z · close-out gate completed in 1189s
- 2026-12-09T17:00:59Z · status done→done, release:success
- 2026-12-09T17:02:32Z · message_dropped: 1 queued message(s) discarded — task is done
