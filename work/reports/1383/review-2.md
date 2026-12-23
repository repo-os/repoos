---
task: "1383"
pass: 2
at: "2026-12-23T05:28:41.047Z"
agent: reviewer
cli: opencode
model: opencode-go/deepseek-v4.1-flash
branch: feat/hub-android-about-show-how-old-the-build
state: ok
tree_identity: "f03aac50c0:"
---
## Verdict
needs some work — EVIDENCE-GAP-ONLY — seed code looks sound, but the new About row/details have no screenshots or recorded manual visual check.

## Relevance
still relevant — main still shows only Version 0.1.0 in Hub Settings → About; no duplicate or superseding work exists.

## Evidence
- Missing handoff screenshots for Settings → About (collapsed and expanded build details, light and dark). Handoff recorded `shots: skipped — visible change, no screenshots`; no `## Shots` declared.
- No manual visual/device check recorded: the round-2 report explicitly states no Android device or emulator session was run. The only attachment is the pre-change `About section today` screenshot, not evidence of this implementation.

## Bugs
None found
No further findings of this class were found after grepping: `mobile/src/App.vue`, `mobile/src/platform.ts`, `mobile/src/about-build.ts`, `mobile/src/components/SettingsView.vue`, `mobile/vite.config.ts`, `mobile/vitest.config.ts`, `mobile/src/env.d.ts`, `mobile/src/style.css`, `mobile/android/app/build.gradle`, `mobile/tests/about-build.test.ts`.

Earlier round-1 findings verified fixed:
- Stamped commit is now passed separately as `buildCommit`; `installedCommit` stays confined to Dev updates.
- `__HUB_BUILD_TIME__`/`__HUB_BUILD_COMMIT__` are defined in `mobile/vitest.config.ts` as well as `mobile/vite.config.ts`.

## Edge cases
- Tests cover singular/plural wording through years, invalid timestamps, toggle, Escape, and separate build vs runtime commits.
- `buildAge` uses 30-day months/365-day years, so 360–364 days reads as “12 months ago” rather than a year; approximation is reasonable but worth knowing.
- Age is evaluated once when Settings mounts; the spec only requires correctness on open, and navigating away remounts Settings.
- Escaping only works while expanded; the listener is removed on collapse and unmount.

## Suggestions
- Add a dev/device capture of `?fixture=settings&platform=android` (collapsed and expanded) plus a dark-theme capture, or declare a `[[shot.targets]]` entry for `mobile/**`, so reviewers can verify layout, touch target, and contrast.
- Optionally add a component test asserting the rendered button exposes `aria-expanded` and a 48px minimum target class, and a 364-day wording case if the month boundary matters.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

