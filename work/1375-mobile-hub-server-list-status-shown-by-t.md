---
id: "1375"
title: "Mobile Hub server list: status shown by the server icon, list scrolls, one Add server button"
type: bug
status: review
needs_input: true
needs_input_reason: evidence-gap-exhausted
needs_input_detail: "- Missing handoff capture of the Hub server picker showing status glyphs on avatars, scrollable rows, and the single Add server button (`shots: skipped`; no mobile capture target is configured, and no offscreen render is attached). - Missing handoff capture of the Add server page showing the moved \"Find servers on my tailnet\" button. - No concrete device/simulator visual check is recorded in the task or engineering report; engineer states no device was used. Held human task #1376 exists (\"Not yet performed\"), as the spec requested, but does not provide the evidence yet."
human_step_override: Cleared needs-human-step flag (sticky until acceptance criteria change)
human_step_override_key: aaaccf76
priority: p1
area: mobile
assigned_to: ai
created_by: t@t
branch: feat/mobile-hub-server-list-status-shown-by-t
cli_override: codex
model_override: gpt-6-luna
created_at: "2026-12-17T13:06:58Z"
updated_at: "2026-12-17T15:27:25Z"
review_passes: 5
last_check_failure: "repoos check at 2026-12-17T14:50:40.789Z: repoos check failed: reused check inputs changed during handoff — run the check again"
---
## Problem
In the RepoOS Hub mobile app (Android shown; check iOS too) the server list screen has three defects, seen in the attached screenshots (first image: list, second image: Add server page):
1. Each server row has a third line of text, "Reachable" (green) or "Unreachable" (red), which is also cut off at the bottom of the row.
2. With many servers the list does not scroll vertically and does not fit the screen; the bottom of the list runs under the buttons.
3. There are two buttons at the bottom of the list, "Find servers on my tailnet" and "Add server".

## What Nick wants
- [ ] Remove the third line of status text from every row. Show the status with the server icon instead: green = connected/reachable, red = not reachable, and a neutral/other state for checking or unknown (keep the existing states; just change how they are shown). The status must still be readable without colour alone (for example an icon variant or an accessible label), not colour only.
- [ ] The server list scrolls vertically when it has more rows than fit, and rows are not clipped. The bottom action stays visible and nothing overlaps.
- [ ] The list screen has ONE bottom button, "Add server".
- [ ] "Find servers on my tailnet" moves onto the Add server page as a button there (same behaviour as today).

## Notes for AI
Area `mobile` (Hub app, Capacitor; the Android icon and splash work landed in #1373, do not touch those). This is a requested layout change, so the new placement above is approved UI; build nothing else new. Use the existing styles and the shared components. Add or update tests that cover the row status icon states, the scroll container and the single bottom button. Android and iOS share the web UI; say in the report what you could and could not check on a device. A real-device look is a human step: open a held human task for it rather than touching any phone.

## Screenshots

![Server list today: red/green text line per item, list does not scroll or fit, two bottom buttons](/api/tasks/1375/attachments/att_a25d40e2-2a53-47eb-93d5-9d2b0cf95a46.png)
![Add server page (where the tailnet button should move)](/api/tasks/1375/attachments/att_49403e30-8d9d-4706-aedc-94a0b21e5830.png)
![Hub server list (3 servers): status badge on each server icon (green check = reachable), no status text line, single Add server button. Rendered headless, 390x560, ?fixture=many](/api/tasks/1375/attachments/att_83fa3271-9a2b-4489-9c7d-b67f2cfa2fa3.png)
![Unreachable server: red badge on the icon instead of red text. Headless, ?fixture=unreachable](/api/tasks/1375/attachments/att_b1614eac-3947-44c7-af04-e770eea1a997.png)
![Add server page with the Find servers on my tailnet button moved here. Headless, via Add server](/api/tasks/1375/attachments/att_4dc244b2-1ca7-4988-9cfc-3b18ad014e73.png)

## Activity

- 2026-12-17T13:06:58Z · created · t@t
- 2026-12-17T13:06:59Z · screenshots
- 2026-12-17T13:07:00Z · needs_input
- 2026-12-17T13:07:03Z · needs_input
- 2026-12-17T13:07:04Z · cli_override, model_override
- 2026-12-17T13:07:07Z · status inbox→ready
- 2026-12-17T13:07:10Z · status ready→active, branch
- 2026-12-17T13:19:29Z · body
- 2026-12-17T13:26:24Z · CTO nudge: held — handoff gate is running
- 2026-12-17T13:28:03Z · status active→review
- 2026-12-17T13:28:04Z · note: Task body is underspecified: missing sections: Acceptance criteria
- 2026-12-17T13:28:04Z · message_queued at 2026-12-17T13:28:04.407Z
- 2026-12-17T13:28:04Z · note: shots: skipped — visible change, no screenshots — the diff (8 changed paths) matches no capture target; configure a target or record a manual visual check
- 2026-12-17T13:29:53Z · note: review pass 1: needs some work
- 2026-12-17T13:52:10Z · status review→active
- 2026-12-17T13:52:12Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-17T13:52:21Z · message_delivered: 1 message(s)
- 2026-12-17T13:59:19Z · body
- 2026-12-17T14:13:34Z · status active→review
- 2026-12-17T14:13:36Z · note: shots: skipped — visible change, no screenshots — the diff (9 changed paths) matches no capture target; configure a target or record a manual visual check
- 2026-12-17T14:17:57Z · message_queued at 2026-12-17T14:17:57.215Z
- 2026-12-17T14:17:58Z · note: review pass 2: good to go
- 2026-12-17T14:18:00Z · message_delivered: 1 message(s)
- 2026-12-17T14:18:48Z · status review→active
- 2026-12-17T14:26:24Z · message_queued at 2026-12-17T14:26:24.771Z
- 2026-12-17T14:26:25Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-17T14:31:24Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-17T14:34:24Z · queued message undelivered for 8m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-17T14:34:25Z · message_delivered: 1 message(s)
- 2026-12-17T14:46:36Z · status active→review
- 2026-12-17T14:46:38Z · note: shots: skipped — visible change, no screenshots — the diff (11 changed paths) matches no capture target; configure a target or record a manual visual check
- 2026-12-17T14:50:37Z · message_queued at 2026-12-17T14:50:37.431Z
- 2026-12-17T14:50:38Z · note: review pass 3: good to go
- 2026-12-17T14:50:40Z · message_delivered: 1 message(s)
- 2026-12-17T14:51:32Z · status review→active
- 2026-12-17T15:02:16Z · engineer stopped by request
- 2026-12-17T15:02:35Z · note: handoff requested (ui-review)
- 2026-12-17T15:19:05Z · status active→review
- 2026-12-17T15:19:05Z · note: Task body is underspecified: missing sections: Acceptance criteria
- 2026-12-17T15:19:06Z · message_queued at 2026-12-17T15:19:06.045Z
- 2026-12-17T15:19:06Z · note: shots: skipped — visible change, no screenshots — the diff (13 changed paths) matches no capture target; configure a target or record a manual visual check
- 2026-12-17T15:20:18Z · note: review pass 4: needs some work
- 2026-12-17T15:24:06Z · note: review pass 5: needs some work
- 2026-12-17T15:24:07Z · needs_input
- 2026-12-17T15:26:42Z · orphaned run process stopped · pid 62150 · /Users/nick/.vite-plus/js_runtime/node/26.15.0/bin/node /Users/nick/code/nick/repoos-worktrees/feat/ · cpu 1s · age 10s
- 2026-12-17T15:27:25Z · screenshots
