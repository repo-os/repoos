---
task: "1383"
pass: 1
at: "2026-12-23T05:13:24.488Z"
agent: reviewer
cli: opencode
model: opencode-go/deepseek-v4.1-flash
branch: feat/hub-android-about-show-how-old-the-build
state: ok
tree_identity: "439bb8c36a:"
---
## Verdict
needs some work — About's expanded Commit shows `unknown`, not the stamped commit; no UI screenshot or visual check either.

## Relevance
still relevant — the Android Hub About section still shows only Version 0.1.0 on main; nothing else has landed for it.

## Evidence
- No handoff screenshots (`visible change, no screenshots`) and the report explicitly states no device/emulator or manual visual check was run, so light/dark appearance, touch target and disclosure behaviour are unverified. The app has a `settings` fixture route that could render this without a device.

## Bugs
- **Class: stamped-value overwritten by runtime load** — `mobile/src/App.vue:130` sets `installedCommit.value = updateConfig.installedCommit` after `init()`, discarding the Vite-stamped `__HUB_BUILD_COMMIT__` on every platform. `loadHubDevUpdateConfig()` (`mobile/src/platform.ts`) returns `installedCommit: "unknown"` on web/iOS, in the catch path, and whenever dev updates are disabled; `mobile/android/app/build.gradle` defaults `HUB_BUILD_COMMIT` to `"unknown"` too. `mobile/src/components/SettingsView.vue:194` renders that same `installedCommit` in the About details, so tapping the row shows Commit `unknown` instead of the commit id (violates the spec). About should render the stamped build commit (a dedicated prop or `__HUB_BUILD_COMMIT__`) independently of the dev-update's installed commit; only the Dev updates section should keep `installedCommit`.
- **Class: config-key registration** — `__HUB_BUILD_TIME__`/`__HUB_BUILD_COMMIT__` are defined only in `mobile/vite.config.ts`; `mobile/vitest.config.ts` has no `define` for them, so any component test that mounts `App.vue` or `SettingsView.vue` under jsdom throws `ReferenceError`. Add the defines (or guard reads with `typeof`) before the next test import is added.

No further findings of this class were found after grepping: `App.vue` prop wiring, `platform.ts` fallbacks, `build.gradle` `HUB_BUILD_COMMIT`, `SettingsView.vue` commit/time bindings, `env.d.ts`, `vitest.config.ts`, `vite.config.ts`.

## Edge cases
- `buildAgeLabel` is a cached `computed`: correct on each Settings open (route is `v-else-if`, so it remounts), but it will not tick while the screen stays open.
- Spec says "tapping again or dismissing hides it"; only tap-again toggles — no Escape/outside-tap dismissal (navigating away resets it).
- Fully collapsed state leaves `aria-controls` pointing at an absent id (harmless, accepted pattern).
- Tests cover seconds/minutes/hours/days/months and invalid input, but not `1 year ago` / plural hours or minutes.
- `execFileSync("git", …)` uses bare `git` without an explicit `encoding`-safe fallback path test; source archive path is handled by the catch.

## Suggestions
- Add a screenshot or fixture capture of `?fixture=settings` expanded in light and dark once the commit source is fixed.
- Add a `buildAge` year case and a test asserting the About detail renders the stamped commit.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

