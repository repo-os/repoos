---
task: "1373"
pass: 1
at: "2026-12-17T06:39:53.125Z"
agent: reviewer
cli: opencode
model: opencode-go/deepseek-v4.1-flash
branch: feat/android-hub-fix-the-launcher-icon-real-a
state: ok
tree_identity: "b9d2f30ed:"
---
## Verdict
`good to go` — Diff matches Nick's handoff byte-for-byte, all leftovers are unreferenced and removed, and the device-only check is tracked in held human task #1374.

## Relevance
still relevant — The shipped Android launcher still used the whole-square PNG foreground that launcher masks cut through; the new adaptive vector layers and Trace splash fix that directly.

## Evidence
No UI captures were recorded (`repoos shot` has no Android target); this is expected. The task's Notes for AI explicitly defer on-phone verification to a held human task, and #1374 exists (`assigned_to: human`, `hold: true`, depends_on 1373) covering the masked icon, Android 13+ themed icon, and cold-start splash. The two screenshots attached to the task are the intended-look previews, not captures of the build.

## Bugs
No further findings of this class were found after grepping: `mobile/android/app/src/main/**` (manifest, values, layout, drawable, mipmap, animator, Java sources), `mobile/scripts/generate-app-icons.swift`, `mobile/android/build.gradle`, `variables.gradle`, `app/build.gradle`, `justfile`, `mobile/README.md`.

## Edge cases
- **Environment:** Android Gradle build and aapt2 resource compilation could not be run here (no Android SDK); confirmed by static reference check that `@mipmap/ic_launcher`, `@mipmap/ic_launcher_round`, `@color/hub_window_background`, `@drawable/avd_hub_splash` and all animator targets resolve, and `coreSplashScreenVersion = '1.2.0'` is defined in `variables.gradle`. Android 12+ still shows the animated splash; the keep-on-screen timer starts at `onCreate`, slightly extending the hold rather than truncating the animation.
- Both adaptive icon XMLs include the `<monochrome>` layer; no `windowSplashScreenIconBackgroundColor` is set.
- `generate-app-icons.swift` only stops writing Android launcher PNGs; iOS AppIcon and `resources/icon.png` output is unchanged.
- All changed files under `mobile/android` and `mobile/scripts` match `/Users/nick/code/nick/repoos-handoffs/hub-splash/` (verified via recursive diff), and no new bare `node`/`npm`/`npx` invocations were introduced.
- `PlayPy` generator scripts were intentionally left out of the repo, as allowed by the spec; README/docs don't reference removed PNGs.

## Suggestions
Removed PNG density folders (`mipmap-hdpi…`, `drawable-land-*`, `drawable-port-*`) now exist as empty directories in the worktree; harmless to aapt2, but they can be pruned when convenient. Human task #1374 is the remaining step before sign-off.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

