---
task: "0300"
pass: 9
at: "2026-12-16T12:13:18.193Z"
agent: reviewer
cli: opencode
model: opencode-go/deepseek-v4.1-flash
branch: feat/set-up-mobile-testing-for-the-native-rep
state: ok
tree_identity: "64cfb7166:"
---
Repeated review classes: earlier passes repeatedly flagged (1) required XCTest/Espresso bridge and biometric cases shipped as skipped placeholders, (2) native scenario omissions, (3) native app-identity/CI artifact mismatches, and (4) missing visual evidence for the changed screens. The app-identity fixes (fully qualified Android activity and iOS `.app` lookup depth) and offline/test-CA robustness fixes are now present and correct; the coverage-omission class and the missing-UI-evidence class persist unchanged, so a human should look at why the recurring native-coverage gap keeps surviving rounds.

## Verdict
needs some work — Required XCTest/Espresso bridge and biometric cases are still skipped placeholders, and changed screens have no visual evidence.

## Relevance
still relevant — The native Hub still needs executable native-boundary and biometric coverage plus a controlled fixture harness; sibling tasks and the story depend on it.

## Evidence
The engineering report's source tree matches the reviewed HEAD (only `work/reports/0300/round-4.json` differs). No emulator or simulator scenarios ran, and no screenshots or concrete manual visual check are recorded for the changed `AddServerView.vue` / `LockOverlay.vue` screens (`shots: skipped`). Report source commit `64cfb7166` matches the reviewed code tree.

## Bugs
- **Class: Native-code test coverage omission** — persists from pass 8: `mobile/ios/App/App/HubNativeScenarios.swift` throws `XCTSkip` for the hostile-origin and biometric cases, and `mobile/android/app/src/androidTest/java/com/getcapacitor/myapp/ExampleInstrumentedTest.java` keeps both cases `@Ignore` with `fail()` bodies. The spec explicitly requires XCTest and Espresso coverage for the trusted WebView bridge and biometric lock integration; these entries provide only the launch/smoke check and are marked skipped, not coverage. Appium scenarios do not replace the required XCTest/Espresso targets.

No further findings of this class were found after grepping: `mobile/ios/App/App/HubNativeScenarios.swift`, `mobile/android/app/src/androidTest/`, `mobile/tests/native/picker.spec.ts`, `mobile/wdio.conf.ts`, `.github/workflows/android-hub.yml`, `mobile/scripts/trust-test-fixture-ca.sh`, `mobile/tests/fixture/server.ts`, `mobile/README.md`, `mobile/tests/native/README.md`, and `mobile/package.json` scripts. No bare `node`, `npm`, or `npx` invocation was introduced.

## Edge cases
- Android Appium biometric scenario remains skipped in PR CI unless `HUB_ANDROID_BIOMETRICS_ENROLLED=1` with an enrolled fingerprint; documented, but the required biometric scenario never executes on the Android CI path.
- Browser fixture test "fixture supports meaningful history and return-to-Hub navigation" never clicks `fixture-return`; the fixture's return link also loses its token on subpath pages such as `/app/task/0300`.
- Pass 8 fixes verified in source: `wdio.conf.ts` uses `org.repoos.mobile.MainActivity`; iOS workflow finds `Debug-iphonesimulator/*.app`; CA script requires writable/rootable emulator and waits for boot; offline return route is exempt and reset runs in `finally`; screenshot failure is caught.
- Merge state per supplied checklist: only this task's own `work/0300-*.md` conflicts, resolved from main.

## Suggestions (non-blocking)
- Replace the skipped XCTest/Espresso entries with real assertions or explicitly narrow the task before sign-off.
- Make the browser fixture test click `fixture-return` and verify the return route.
- Add a screenshot or recorded manual visual check for the test-ID-touched picker/lock screens.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

