# Native scenario map

`picker.spec.ts` is the Appium/WebdriverIO suite. It uses the actual Capacitor
container and a locally controlled HTTPS fixture. The native fixture tests are
skipped when `HUB_FIXTURE_ORIGIN` is unset; browser tests do not establish
native behavior.

| Required scenario | Native scenario |
| --- | --- |
| Add/name/persist/edit/reorder/select/remove | `persists, edits, reorders, selects, and removes local server entries` |
| Keep authentication after app relaunch | `retains a fixture authentication session after terminating and relaunching Hub` |
| Isolate two server origins | `keeps cookies isolated while switching between two fixture origins` |
| Android Back in-server then server root | `Android Back follows fixture navigation, then returns from the root to the picker` |
| Biometric failure and success | `keeps the device lock closed after failed biometrics and unlocks after success` |
| Reject malformed and unsafe URLs | `rejects unsafe URLs before saving` |
| Deny hostile-origin native bridge access | `a hostile fixture origin has no privileged Capacitor bridge` |
| Picker and selected-server offline state | `keeps the picker usable and marks a saved server unreachable when it goes offline` |

The Appium run requires a simulator/emulator, the corresponding Appium driver,
the fixture process, and its temporary CA installed as a test trust anchor.
Android biometric testing additionally requires an enrolled emulator
fingerprint (`HUB_ANDROID_BIOMETRICS_ENROLLED=1`). CI does not enroll Android
biometrics. Do not mark those scenarios as passed unless the device run
actually completed.

`ios/App/App/HubNativeScenarios.swift` is built by the `AppNativeTests` XCTest
target. The app-delegate lifecycle test runs; the hostile-origin and biometric
unit-test entries are explicitly skipped because the app has no custom Swift
bridge and these behaviors require the packaged InAppBrowser plus simulator
biometric controls. Appium owns those integration checks.

`android/app/src/androidTest/.../ExampleInstrumentedTest.java` runs the
packaged WebView smoke. Its named bridge and biometric cases are explicitly
ignored for the same reason; the WebDriver suite exercises the packaged
isolated WebView. These ignored entries are markers, not passing coverage.

No emulator or simulator execution was performed in this change. The held
human follow-up task owns first device validation, result artifacts, and any
repair required by those results.
