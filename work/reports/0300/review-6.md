---
task: "0300"
pass: 6
at: "2026-12-12T23:19:29.672Z"
agent: reviewer
cli: codex
model: gpt-6-luna
branch: feat/set-up-mobile-testing-for-the-native-rep
state: ok
tree_identity: "25338c76a:"
---
## Verdict
needs some work — Required native scenarios and XCTest coverage are missing.

## Relevance
still relevant — Native session, isolation, navigation, and biometric behavior still need validation.

## Evidence
None. The engineering report is stale relative to the reviewed HEAD. Mergeability could not be verified: `git merge-tree --write-tree main HEAD` failed because the sandbox denied temporary-file creation.

## Bugs
- **Class: Native scenario coverage omissions** — `mobile/tests/native/picker.spec.ts` covers local entry management and URL rejection, but not authentication retained after relaunch, isolation between two fixture servers, meaningful Android Back within server navigation, hostile-origin bridge denial, or offline reporting. Its Android Back check only leaves Settings. These are required scenarios.
- **Class: Native-code test coverage omission** — No XCTest coverage was added for native code, including the trusted WebView boundary and biometric integration; the Espresso test only checks the WebView title. The README acknowledges that the in-app browser isolation boundary remains untested.
- **Class: Misleading test-tier documentation** — `mobile/README.md` says iOS nightly/release tests cover biometric success and failure, but the workflow does not run simulator enrollment controls and the test’s lock success/failure behavior is unverified. No emulator or simulator results are recorded for this review.

No further findings of this class were found after grepping: `mobile/tests/native/`, `mobile/wdio.conf.ts`, `.github/workflows/android-hub.yml`, `mobile/README.md`, `mobile/android/app/src/androidTest/`, `mobile/ios/`, and the test scripts and native app configuration under `mobile/`.

## Edge cases
The branch’s task-specific engineering report predates the current implementation; its claims do not establish current native test results. No new bare `node`, `npm`, or `npx` invocation was found in the diff.

## Suggestions
Record actual emulator and simulator outcomes when available, and align the iOS biometric tier description with what CI runs.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

