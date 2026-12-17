---
task: "0300"
pass: 8
at: "2026-12-15T06:46:04.119Z"
agent: reviewer
cli: opencode
model: opencode-go/deepseek-v4.1-flash
branch: feat/set-up-mobile-testing-for-the-native-rep
state: ok
tree_identity: "db8a34f47:"
---
## Verdict
needs some work — iOS Appium job cannot find the built `.app`, Android Appium targets the wrong activity, and required XCTest/Espresso bridge/biometric coverage is still skipped.

## Relevance
still relevant — the native Hub still needs a runnable native test harness and fixture server; sibling tasks depend on it.

## Evidence
No screenshots or concrete manual visual check recorded for the changed `AddServerView.vue` / `LockOverlay.vue` (test-ID-only) UI; handoff logged `shots: skipped`. Report source tree matches the code tree apart from task bookkeeping. No emulator/simulator run exists, as the engineer states.

## Bugs
- **Class: Native app identity mismatch** — `mobile/wdio.conf.ts` sets `appium:appPackage: "org.repoos.mobile.dev"` with `appium:appActivity: ".MainActivity"`. The manifest resolves `.MainActivity` against the `org.repoos.mobile` namespace, so UiAutomator2 tries to start `org.repoos.mobile.dev/.MainActivity` → `org.repoos.mobile.dev.MainActivity`, which does not exist. Use the fully qualified `org.repoos.mobile.MainActivity`.
- **Class: CI native artifact lookup** — `.github/workflows/android-hub.yml` iOS job runs `find ios/build/Build/Products -maxdepth 1 -name "*.app"`. Xcode writes `Debug-iphonesimulator/App.app` at depth 2, so `HUB_APP_PATH` is empty and `wdio.conf.ts` throws before any test; the nightly/release iOS job cannot run. Android's APK path is correct.
- **Class: Native-code test coverage omission** — persists from pass 7: `HubNativeScenarios.swift` uses `XCTSkip` and `ExampleInstrumentedTest` uses `@Ignore` for the hostile-origin bridge and biometric cases. Only launch/smoke tests execute, so the required XCTest/Espresso coverage of the trusted WebView boundary and biometric lock integration is still absent.
No further findings of this class were found after grepping: `mobile/wdio.conf.ts`, `mobile/tests/native/picker.spec.ts`, both native test files, `.github/workflows/android-hub.yml`, `mobile/scripts/trust-test-fixture-ca.sh`, `mobile/tests/fixture/server.ts`, `mobile/README.md`, `mobile/android/app/build.gradle`, `AndroidManifest.xml`, `project.pbxproj`, and package scripts.

## Edge cases
- `trust-test-fixture-ca.sh` Android uses `adb root`/`adb remount` without ensuring a writable system image; after `adb reboot` it waits only for `wait-for-device`, not boot completion. Unverified on CI.
- Fixture offline mode returns 503 before the return-to-picker route; return depends on the WebView firing completed-navigation for a 503. Offline host state also persists across subsequent Appium tests.
- No new bare `node`, `npm`, or `npx` invocation was found.

## Suggestions (non-blocking)
- Fixture binds `0.0.0.0` while README says "loopback-only"; bind `127.0.0.1` by default with explicit opt-in for device runs (Android already uses `adb reverse`).
- Wrap `afterTest` screenshot capture in `try/catch` so a dead context does not mask the original failure; capture logs too.
- Align README tier wording with skipped Android biometric checks and unverified iOS biometric flow.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

