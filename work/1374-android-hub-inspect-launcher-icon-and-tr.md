---
id: "1374"
title: "Android Hub: inspect launcher icon and Trace splash on device"
type: chore
status: inbox
hold: true
priority: p2
area: mobile
depends_on: ["1373"]
assigned_to: human
created_by: t@t
branch: ""
created_at: "2026-12-17T05:59:20Z"
updated_at: "2026-12-17T05:59:20Z"
---
## Step-by-step guide\n\n1. Install the reviewed Android build on a test device that runs Android 13 or later. Do not use a developer's personal device without their usual approval.\n2. Add the Hub app to the launcher and inspect the icon under the device's active launcher mask (for example circle or squircle). Confirm the gradient ring remains even and no light slivers appear.\n3. Enable themed icons and inspect the Hub icon. Confirm Android uses the monochrome Trace mark and that it remains legible against the launcher's chosen surface.\n4. Force-stop Hub, then cold-start it by tapping its launcher icon. Confirm the Trace animation plays smoothly, lasts about 1100 ms, and transitions into Hub without a flash or clipped artwork.\n5. Record device model, Android version, launcher, and pass/fail observations for each check in this task. Attach screenshots or a short recording if available.\n\n## Expected result\n\nThe adaptive icon is clean under the launcher mask, themed icons use the monochrome mark, and cold launch shows the complete Trace animation before Hub opens.

## Human task

_Assigned to a human, not an AI agent. No `## Notes for AI` is required here; the acceptance criteria are the human's checklist._

## Activity

- 2026-12-17T05:59:20Z · created · t@t
