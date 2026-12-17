---
id: "1373"
title: "Android Hub: fix the launcher icon (real adaptive icon) and add the animated Trace splash screen"
type: feature
status: done
priority: p2
area: mobile
merged_commit: f2c4cb3250798199b9c02e0b26f9ca776f176d75
assigned_to: ai
created_by: t@t
branch: feat/android-hub-fix-the-launcher-icon-real-a
cli_override: codex
model_override: gpt-6-luna
created_at: "2026-12-17T05:53:25Z"
updated_at: "2026-12-17T08:22:26Z"
last_close_out_gate_ms: 1376281
last_close_out_gate_at: "2026-12-17T08:10:17.746Z"
review_passes: 1
---
## Problem
On Android the Hub launcher icon is cut through by launcher masks (circle, squircle), showing light slivers, and the system splash shows the same clipped circle. The old icon uses `mipmap/ic_launcher_foreground.png`, which is the whole square icon, as the adaptive foreground. Nick supplied a designed fix: a real vector adaptive icon, a themed monochrome icon, and a short animated "Trace" splash.

## What was supplied
Drop-in files and a full explanation live OUTSIDE the repo at `/Users/nick/code/nick/repoos-handoffs/hub-splash/` (read `HANDOFF.md` there first; read these files by absolute path, they are not in your worktree). Paths under `mobile/` in that folder mirror the repo, so copy them over the worktree's `mobile/`:
- `mobile/android/app/src/main/res/drawable/ic_hub_launcher_background.xml`, `ic_hub_launcher_foreground.xml`, `ic_hub_launcher_monochrome.xml`, `ic_hub_splash.xml`, `avd_hub_splash.xml`
- `res/animator/hub_splash_*.xml` (9 files), `res/mipmap-anydpi-v26/ic_launcher.xml` and `ic_launcher_round.xml`, `res/values/styles.xml` (replaces the repo file), `java/org/repoos/mobile/MainActivity.java` (replaces the repo file)
- `mobile/scripts/generate-app-icons.swift` (stops writing the Android launcher PNGs; iOS icon output unchanged)
- `src/` has the Python generators (`anim.py`, `gen_android.py`, `geom.py`, `check_android.py`) that produce the vectors; copy them somewhere sensible only if it fits the repo, otherwise leave them out and say so.

## Acceptance criteria
- [ ] The adaptive icon, monochrome icon and Trace splash files are in `mobile/android`, wired as described in `HANDOFF.md` (styles.xml, MainActivity splash install, 1100 ms).
- [ ] Unreferenced leftovers are removed only after grepping to confirm they are unused: `mipmap-*/ic_launcher_foreground.png`, and the unused `mipmap-*/ic_launcher*.png` (minSdk is 26), the Capacitor template leftovers and unreferenced `splash.png` files listed in `HANDOFF.md`.
- [ ] `androidx.core:core-splashscreen` is already a dependency; confirm the Gradle build or the repo's Android checks still pass.
- [ ] Do not set `windowSplashScreenIconBackgroundColor` (see `HANDOFF.md`).
- [ ] The two preview icons attached to this task are the intended look.

## Notes for AI
Area `mobile`. The XML parses and was rendered offline but has NOT run on a phone, so say so in the report and open a held human task (assigned human) for one on-device look at: the icon under a launcher mask, the themed icon on Android 13+, and a cold start from the launcher. Never run anything on the user's phone; JaiNotes-style phone installs are out of scope here. Keep this one focused: no other UI changes.

## Screenshots

![Hub icon, square](/api/tasks/1373/attachments/att_e566dd31-bc16-419e-a5e3-c281150b11e5.png)
![Hub icon, circle mask](/api/tasks/1373/attachments/att_6cdbba6a-2fde-4abe-a091-d76b81a80fba.png)

## Activity

- 2026-12-17T05:53:25Z · created · t@t
- 2026-12-17T05:53:26Z · screenshots
- 2026-12-17T05:53:30Z · cli_override, model_override
- 2026-12-17T05:53:37Z · status inbox→ready
- 2026-12-17T05:53:52Z · status ready→active, branch
- 2026-12-17T06:31:19Z · CTO nudge: held — handoff gate is running
- 2026-12-17T06:38:12Z · status active→review
- 2026-12-17T06:38:13Z · message_queued at 2026-12-17T06:38:13.256Z
- 2026-12-17T06:38:14Z · note: shots: skipped — visible change, no screenshots — the diff (50 changed paths) matches no capture target; configure a target or record a manual visual check
- 2026-12-17T06:39:54Z · note: review pass 1: good to go
- 2026-12-17T08:10:17Z · close-out gate completed in 1376s
- 2026-12-17T08:10:50Z · status done→done, release:success
- 2026-12-17T08:22:26Z · message_dropped: 1 queued message(s) discarded — task is done
