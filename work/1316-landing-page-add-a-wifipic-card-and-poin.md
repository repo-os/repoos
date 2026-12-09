---
id: "1316"
title: "Landing page: add a WifiPic card and point divot and JaiNotes at their sites"
type: feature
status: done
priority: p2
area: landing
merged_commit: 254496e357568a9aa70aba460d300bf97f821c2b
assigned_to: ai
created_by: t@t
branch: feat/landing-page-add-a-wifipic-card-and-poin
cli_override: codex
model_override: gpt-6-luna
created_at: "2026-12-09T03:29:02Z"
updated_at: "2026-12-09T04:28:44Z"
last_close_out_gate_ms: 186642
last_close_out_gate_at: "2026-12-09T04:05:17.608Z"
review_passes: 1
---
## Problem

The "Built with RepoOS" section (`builtProjects` in `landing/src/App.vue`) has five cards, which leaves a gap in the three-column grid. divot links to GitHub instead of its own site and JaiNotes has no link.

## Desired UX

Six cards filling a 3x2 grid, each with a "Visit" link to the project's own landing page.

## Acceptance criteria
- A sixth card, after JaiNotes: name "WifiPic", description "An Android app: photograph a Wi-Fi sign, check the details, and connect.", url `https://wifipic.jachowski.fyi`.
- JaiNotes has url `https://jainotes.jachowski.fyi`.
- The "divot" card is renamed "DivotBar" and its url is `https://divotbar.app` (not the GitHub page).
- Every one of the six cards shows its app's icon next to the name, all at the same size (about 44px) with the same rounded corners, in light and dark themes, at phone and desktop widths.
- Icons are the real app icons attached to this task (see Icons below), committed under `landing/public/projects/`. Do not redraw or substitute them.
- No other change to descriptions, order or layout. Update tests that assert the project list.


## Notes for AI

Nick asked for these addresses on 9 Dec and is putting the sites up himself. `wifipic.jachowski.fyi`, `jainotes.jachowski.fyi` and `divotbar.app` not resolving yet is expected: do not treat it as a defect or remove the links.

## Icons
Real icons copied from each project's repo. The PNGs are attached to this task and also readable at `/private/tmp/claude-501/s/913024971110/scratchpad/icons/`: `tiao.png`, `neung.png`, `laisen.png`, `jainotes.png`, `wifipic.png`. Copy the bytes; do not re-create them.

DivotBar's icon is this SVG (`/private/tmp/claude-501/s/913024971110/scratchpad/icons/divotbar.svg`):

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><rect width="40" height="40" rx="12" fill="#f4f3ec"/><path d="M9 13h7v5a4 4 0 0 0 8 0v-5h7v15H9z" fill="#183d43"/></svg>
```

## Shots
```json
[
{
"label": "Built with RepoOS project cards",
"target": "Landing page",
"route": "/",
"highlight": "#built-with-repoos"
}
]
```

## Screenshots

![tiao app icon](/api/tasks/1316/attachments/att_d96d5843-508b-4e42-b8af-aba350e99fb6.png)
![neung app icon](/api/tasks/1316/attachments/att_ca44041b-e8d7-48a2-82c1-3fb94e4df5b7.png)
![laisen app icon](/api/tasks/1316/attachments/att_9c4614d1-4301-4bc7-ab41-219c88f2c5dd.png)
![jainotes app icon](/api/tasks/1316/attachments/att_461d6cb4-f0b3-4885-a82b-72cdf05c307a.png)
![wifipic app icon](/api/tasks/1316/attachments/att_90d57a65-2c98-42d2-b29e-619c5dd9800c.png)

## Activity

- 2026-12-09T03:29:02Z · created · t@t
- 2026-12-09T03:29:04Z · cli_override, model_override
- 2026-12-09T03:29:07Z · status inbox→ready
- 2026-12-09T03:29:09Z · status ready→active, branch
- 2026-12-09T03:30:14Z · body: Acceptance criteria (added 3, removed 1)
- 2026-12-09T03:30:14Z · message_queued at 2026-12-09T03:30:14.210Z
- 2026-12-09T03:30:15Z · body: Icons (added)
- 2026-12-09T03:30:15Z · message_queued at 2026-12-09T03:30:15.372Z
- 2026-12-09T03:30:16Z · screenshots
- 2026-12-09T03:30:17Z · screenshots
- 2026-12-09T03:30:18Z · screenshots
- 2026-12-09T03:30:19Z · screenshots
- 2026-12-09T03:30:20Z · screenshots
- 2026-12-09T03:30:21Z · message_queued at 2026-12-09T03:30:21.442Z
- 2026-12-09T03:30:29Z · body
- 2026-12-09T03:31:37Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-09T03:33:25Z · body
- 2026-12-09T03:34:08Z · handoff_deferred: 3 queued message(s) must be read before review
- 2026-12-09T03:34:08Z · message_queued at 2026-12-09T03:34:08.884Z
- 2026-12-09T03:34:09Z · ↻ resuming engineer to read queued message
- 2026-12-09T03:34:10Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: The check is running on the remote validation host. The first host failed its link-quality probe, and RepoOS retried on another host; that host has installed dependencies and is now building the checked tree. · stderr: Reading additional input from stdin... 2026-12-09T03:29:24.822548Z ERROR codex_models_manager::manager: failed to refresh available models: request timed out 2026-12-09T03:29:25.128418Z ERROR codex_models_manager::manager: failed to refresh available models: request timed out 2026-12-09T03:33:35.707427Z ERROR codex_co…
- 2026-12-09T03:34:11Z · message_delivered: 4 message(s)
- 2026-12-09T03:46:37Z · CTO nudge: held — handoff gate is running
- 2026-12-09T03:50:01Z · note: ui verification passed: 1 of 1 shot captured with clean console
- 2026-12-09T03:50:04Z · status active→review
- 2026-12-09T03:50:04Z · message_queued at 2026-12-09T03:50:04.620Z
- 2026-12-09T03:51:00Z · note: review pass 1: good to go
- 2026-12-09T03:52:36Z · note: shots: skipped — 1 handoff shot already captured for this exact plan (254496e35) during finalization (#0734)
- 2026-12-09T04:05:17Z · close-out gate completed in 187s
- 2026-12-09T04:07:00Z · status done→done, release:success
- 2026-12-09T04:28:44Z · message_dropped: 1 queued message(s) discarded — task is done
