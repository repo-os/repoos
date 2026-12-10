---
id: "1338"
title: Review task card shows stale/contradictory state until the page is refreshed (reviewing vs stale evidence)
type: bug
status: done
priority: p1
area: web
merged_commit: 85fa239bd7c5fe11ba7b5272e6ffaa0c17bd28f8
assigned_to: ai
created_by: t@t
branch: feat/review-task-card-shows-stale-contradicto
cli_override: claude code
model_override: sonnet
created_at: "2026-12-10T04:07:32Z"
updated_at: "2026-12-10T07:38:08Z"
last_close_out_gate_ms: 1164643
last_close_out_gate_at: "2026-12-10T07:35:44.092Z"
review_passes: 1
last_check_failure: "repoos check at 2026-12-10T06:01:23.329Z: repoos check failed: ui verification failed (2 issue(s)): [route] auto: matched src/ui-app/** · phone 390x844: declared route / but the browser landed on /work (login or redirect?) (captured http://127.0.0.1:46117/work) (http://127.0.0.1:46117/work); [route] auto: matched src/ui-app/** · desktop 1280x800: declared route / but the browser landed on /work (login or redirect?) (captured http://127.0.0.1:46117/work) (http://127.0.0.1:46117/work)"
---
Nick reports a recurring bug (seen on #1322, and on many other RepoOS projects, not just this one): a task card in Review keeps showing old state until the page is manually refreshed.

## What happened (#1322, 2026-12-10)
- First look: card said REVIEWING, "Checks · step 8 of 14 · 4m 31s · stale", Move to done greyed out.
- After a browser refresh: card said "Checks · check · 15m 39s", "waiting for a browser slot #2", a "Stale evidence" label with a Refresh evidence button, file count went 41 -> 42, and Move to done was enabled.
- Meanwhile the server said handoff `superseded` ("a newer review pass completed") and `repoos landable` said green. So the live card did not follow the server state; the refresh did.

## Expected
The card follows live server state without a manual refresh (SSE updates for review/check/handoff/evidence state), and never shows contradictory signals at once (Reviewing + stale; enabled Move to done + Stale evidence + a running check).

## Notes for AI
Start by finding which task fields the card renders (review state, handoff/check progress, evidence staleness, Move to done enabled) and which SSE events update each. Likely one is missed or cached. Add a test that a pushed update changes the card without reload. Also decide what Move to done should do when evidence is stale and a check is still running.

## Shots
```json
[
{
"label": "Review card with checks running shows no stale-evidence prompt",
"target": "default",
"route": "/work",
"state": "card:reviewChecksRunning"
}
]
```

## Screenshots

![Before refresh: Review card shows Reviewing and 'Checks step 8 of 14 ... stale', Move to done disabled](/api/tasks/1338/attachments/att_5387051d-00ae-4fb3-a740-1ccb42fa2b36.png)
![After refresh: same task shows 'Stale evidence' + Refresh evidence and an enabled Move to done](/api/tasks/1338/attachments/att_a9eae088-7312-4090-9d80-a2706c6f23a4.png)

## Activity

- 2026-12-10T04:07:32Z · created · t@t
- 2026-12-10T04:07:37Z · screenshots
- 2026-12-10T04:07:45Z · needs_input
- 2026-12-10T04:08:21Z · cli_override, model_override
- 2026-12-10T04:09:00Z · status inbox→ready
- 2026-12-10T04:12:32Z · status ready→active, needs_input, branch
- 2026-12-10T04:19:47Z · watchdog: auto-surfaced stuck task · status active→ready · agent never started — no session exists for this task · next step: resume the session manually from the task's worktree and check for uncommitted work
- 2026-12-10T05:39:06Z · status ready→active
- 2026-12-10T05:53:29Z · message_queued at 2026-12-10T05:53:29.849Z
- 2026-12-10T05:53:30Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-10T05:55:52Z · body
- 2026-12-10T05:55:52Z · body
- 2026-12-10T05:58:29Z · CTO nudge: held — handoff gate is running
- 2026-12-10T06:01:19Z · note: ui verification failed: ui verification failed (2 issue(s)): [route] auto: matched src/ui-app/** · phone 390x844: declared route / but the browser landed on /work (login or redirect?) (captured http://127.0.0.1:46117/work) (http://127.0.0.1:46117/work); [route] auto: matched src/ui-app/** · desktop 1280x800: declared route / but the browser landed on /work (login or redirect?) (captured http://127.0.0.1:46117/work) (http://127.0.0.1:46117/work)
- 2026-12-10T06:01:19Z · message_queued at 2026-12-10T06:01:19.982Z
- 2026-12-10T06:01:23Z · message_delivered: 1 message(s)
- 2026-12-10T06:01:35Z · body
- 2026-12-10T06:05:33Z · note: ui verification passed: 1 of 1 shot captured with clean console
- 2026-12-10T06:05:37Z · status active→review
- 2026-12-10T06:05:37Z · note: Task body is underspecified: missing sections: Problem, Desired UX, Acceptance criteria
- 2026-12-10T06:05:37Z · message_queued at 2026-12-10T06:05:37.770Z
- 2026-12-10T06:06:51Z · note: review pass 1: good to go
- 2026-12-10T06:43:56Z · close-out gate completed in 1428s
- 2026-12-10T07:06:14Z · message_overdue: still queued after 60m without being delivered
- 2026-12-10T07:35:44Z · close-out gate completed in 1165s
- 2026-12-10T07:37:50Z · status done→done, release:success
- 2026-12-10T07:38:08Z · message_dropped: 1 queued message(s) discarded — task is done
