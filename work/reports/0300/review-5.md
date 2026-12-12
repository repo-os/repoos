---
task: "0300"
pass: 5
at: "2026-12-12T21:53:33.327Z"
agent: reviewer
cli: codex
model: gpt-6-luna
branch: feat/set-up-mobile-testing-for-the-native-rep
state: ok
tree_identity: "bb50d6cce:"
---
## Verdict

needs some work — Native coverage remains incomplete, and the iOS biometric test targets the wrong app ID.

## Relevance

still relevant — Native session, isolation, navigation, and biometric behavior still need validation.

## Evidence

None. Handoff reports no screenshots or concrete visual check for the changed native screens.

## Bugs

- **Class: Native scenario and tier omissions** — `mobile/tests/native/picker.spec.ts` covers settings navigation, unsafe URLs, and lock attempts, but omits required native server persistence/edit/reorder/select/remove, fixture session retention across relaunch, two-server session isolation, meaningful in-server Android Back, hostile-origin bridge denial, and offline reporting. No XCTest coverage is present. `mobile/README.md` acknowledges several gaps, but these remain explicit task requirements.
- **Class: Native app identity mismatch** — `mobile/tests/native/picker.spec.ts` defaults `HUB_APP_ID` to `org.repoos.mobile.dev` for terminate/activate on iOS, while the iOS bundle ID is `org.repoos.mobile`; the iOS lock scenario therefore targets the wrong app. Also, Android CI does not enroll a fingerprint before expecting fingerprint ID 1 to unlock, so the biometric success assertion is not set up deterministically.

No further findings of this class were found after grepping: `mobile/tests/native/`, `mobile/wdio.conf.ts`, `.github/workflows/android-hub.yml`, `mobile/README.md`, native app ID configuration under `mobile/android/` and `mobile/ios/`, and the biometric implementation under `mobile/src/`.

## Edge cases

The previous omission finding is only partly addressed: Appium, Android Espresso, and CI jobs were added, but the listed scenarios remain uncovered. The engineering report source SHA is stale relative to this branch. The supplied landing checklist says only the task’s own work file conflicts with main and will be resolved from main. No new bare `node`, `npm`, or `npx` invocation was introduced in the diff.

## Suggestions

Add the missing native scenarios and make biometric enrollment plus platform app IDs deterministic in CI.

## Verdict

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

