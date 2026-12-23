---
task: "1383"
pass: 3
at: "2026-12-23T06:28:17.213Z"
agent: reviewer
cli: opencode
model: opencode-go/deepseek-v4.1-flash
branch: feat/hub-android-about-show-how-old-the-build
state: ok
tree_identity: "f03aac50c0:"
---
## Verdict
good to go — stamped build metadata is wired correctly, About age/details meet the spec, and emulator screenshots for the reviewed commit look sound.

## Relevance
still relevant — main still shows only Version 0.1.0 in Hub Settings → About, and no duplicate or superseding work exists.

## Evidence
- Manual emulator screenshots for commit `95118598abcf` (matches worktree HEAD): collapsed light (Build · “29 seconds ago”), expanded light and expanded dark (Commit `95118598abcf`, Built local “Dec 23, 2026, 2:24:37 PM”). All render correctly, readable contrast in both schemes; no blank or broken captures.
- Report source tree `8c8a2d3f` matches the reviewed code (post-report commits are report/review bookkeeping only).
- Round-1 findings re-verified fixed: About uses dedicated immutable `buildCommit` independently of runtime `installedCommit`; `__HUB_BUILD_TIME__`/`__HUB_BUILD_COMMIT__` are defined in both `mobile/vite.config.ts` and `mobile/vitest.config.ts`.

## Bugs
None found
No further findings of this class were found after grepping: `mobile/src/App.vue`, `mobile/src/about-build.ts`, `mobile/src/components/SettingsView.vue`, `mobile/vite.config.ts`, `mobile/vitest.config.ts`, `mobile/src/env.d.ts`, `mobile/src/style.css`, `mobile/src/platform.ts`, `mobile/android/app/build.gradle`, `mobile/tests/about-build.test.ts`, `justfile` mobile recipes, other Vite configs (`verify`/`platform`), and git-unavailable fallback path.

## Edge cases
- `buildAge` uses 30-day months / 365-day years: 360–364 days reads “12 months ago” rather than “1 year ago”; acceptable approximation.
- Future timestamps clamp to “0 seconds ago”; not spec-defined.
- Age is computed once when Settings mounts (`computed` on `buildTime`); matches “correct when Settings is opened”, and the route remounts Settings.
- Escape listener is added only while expanded and removed on collapse and unmount; `aria-controls` points at an absent id while collapsed (harmless pattern).
- Git-less builds fall back to `Unknown` for commit and keep a stamped build time, so About shows Unknown without failing.

## Suggestions
- Optional: add a collapsed dark screenshot or a 364-day boundary case to tests; neither blocks sign-off.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

