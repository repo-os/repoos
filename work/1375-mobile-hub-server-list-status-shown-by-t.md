---
id: "1375"
title: "Mobile Hub server list: status shown by the server icon, list scrolls, one Add server button"
type: bug
status: inbox
needs_input: true
needs_input_reason: needs-human-step
needs_input_detail: "Decision model unavailable; keyword result used. Acceptance criteria mention a real device, physical hardware, accounts, credentials, or third-party registration — split that verification into a separate human-only task. (matched: on-device verification — \"say in the report what you could and could not check on a device.\")"
priority: p1
area: mobile
assigned_to: ai
created_by: t@t
branch: ""
created_at: "2026-12-17T13:06:58Z"
updated_at: "2026-12-17T13:07:00Z"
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

## Activity

- 2026-12-17T13:06:58Z · created · t@t
- 2026-12-17T13:06:59Z · screenshots
- 2026-12-17T13:07:00Z · needs_input
