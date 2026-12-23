---
id: "1383"
title: "Hub Android About: show how old the build is, with details on tap"
type: feature
status: done
priority: p2
area: mobile
merged_commit: 8488fc3ec54771050aedb1f6bde8bf2c43932657
assigned_to: ai
created_by: t@t
branch: feat/hub-android-about-show-how-old-the-build
created_at: "2026-12-23T03:37:42Z"
updated_at: "2026-12-23T07:03:29Z"
last_close_out_gate_ms: 2001289
last_close_out_gate_at: "2026-12-23T07:02:29.622Z"
review_passes: 3
review_rounds: 1
routing_switches: 1
last_check_failure: "repoos check at 2026-12-23T04:59:52.162Z: repoos check failed: · 20 step(s) · declared in repoos.toml (v1) · profile \"default\" · changed-path mode vs 355afab4fd"
---
## Problem
The About section in the Hub Android app (Settings) shows only Version 0.1.0, so there is no way to tell how old the installed build is.

## Desired UX
- About shows the age of the build in relative words, such as 3 seconds ago, 5 days ago or 1 month ago.
- Tapping it shows more: the commit id and the exact build timestamp.

## Acceptance criteria
- The build time and commit id are stamped into the app at build time.
- The age is correct when Settings is opened and uses singular and plural correctly.
- Tapping the row shows the commit id and exact local date and time, and tapping again or dismissing hides it. The row has at least a 48dp touch target and works with a screen reader.
- A build without git information says Unknown instead of failing.
- Looks right in every colour scheme, light and dark.
- Tests cover the age wording.

## Notes for AI
Settings UI is mobile/src/components/SettingsView.vue. Stamp values through the mobile Vite config.

## Screenshots

![About section today](/api/tasks/1383/attachments/att_bba8979a-8b69-4896-8387-14f8557f2243.png)
![Manual emulator check, commit 95118598a: About collapsed, light](/api/tasks/1383/attachments/att_58c6074a-38a8-49bc-8acf-0c6efc6cdbc8.png)
![About expanded, light](/api/tasks/1383/attachments/att_d9e2dc24-1165-4434-bddc-67873add665f.png)
![About expanded, dark](/api/tasks/1383/attachments/att_cb2c2f80-0a24-4f0b-afc8-bd16dd16086a.png)

## Activity

- 2026-12-23T03:37:42Z · created · t@t
- 2026-12-23T03:37:45Z · screenshots
- 2026-12-23T03:38:05Z · status inbox→ready
- 2026-12-23T03:38:14Z · status ready→active, branch
- 2026-12-23T04:38:09Z · CTO nudge: held — handoff gate is running
- 2026-12-23T04:59:44Z · message_queued at 2026-12-23T04:59:44.301Z
- 2026-12-23T04:59:50Z · message_delivered: 1 message(s)
- 2026-12-23T05:08:01Z · body
- 2026-12-23T05:11:31Z · status active→review
- 2026-12-23T05:11:32Z · message_queued at 2026-12-23T05:11:32.370Z
- 2026-12-23T05:11:32Z · note: shots: skipped — visible change, no screenshots — the diff (9 changed paths) matches no capture target; configure a target or record a manual visual check
- 2026-12-23T05:13:24Z · note: review pass 1: needs some work
- 2026-12-23T05:13:25Z · status review→active
- 2026-12-23T05:13:28Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-23T05:14:52Z · message_delivered: 1 message(s)
- 2026-12-23T05:23:36Z · body
- 2026-12-23T05:25:52Z · status active→review
- 2026-12-23T05:25:53Z · message_queued at 2026-12-23T05:25:53.139Z
- 2026-12-23T05:25:53Z · note: shots: skipped — visible change, no screenshots — the diff (12 changed paths) matches no capture target; configure a target or record a manual visual check
- 2026-12-23T05:28:41Z · note: review pass 2: needs some work
- 2026-12-23T06:25:41Z · screenshots
- 2026-12-23T06:28:17Z · note: review pass 3: good to go
- 2026-12-23T06:38:13Z · message_overdue: still queued after 60m without being delivered
- 2026-12-23T07:02:29Z · close-out gate completed in 2001s
- 2026-12-23T07:02:52Z · status done→done, release:success
- 2026-12-23T07:03:29Z · message_dropped: 1 queued message(s) discarded — task is done
