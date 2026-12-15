---
id: "1366"
title: "Human: validate native RepoOS Hub mobile scenarios for #0300"
type: chore
status: inbox
needs_input: true
hold: true
priority: p2
area: mobile
depends_on: ["0300"]
assigned_to: human
created_by: t@t
branch: ""
created_at: "2026-12-13T06:37:22Z"
updated_at: "2026-12-13T06:37:22Z"
---
## Step-by-step guide

1. Use a controlled Android emulator and iOS simulator. Do not stop shared emulators; follow `user-docs/shared-ios-host.md` before using the shared iOS host.
2. Build and sync the Hub, start the local HTTPS fixture, and install its temporary certificate with `mobile/scripts/trust-test-fixture-ca.sh`. Do not use real user accounts or inboxes.
3. Run the Android Espresso smoke and `HUB_PLATFORM=android HUB_FIXTURE_ORIGIN=https://localhost:9443 HUB_APP_PATH=... bun run test:native` on the emulator. Exercise server persistence/edit/reorder/select/remove, auth retention after relaunch, two-origin storage isolation, in-server Android Back, hostile-origin bridge denial, and offline reporting.
4. Run the AppNativeTests XCTest target and iOS Appium suite on an iOS simulator. Enroll simulator biometrics, then verify failed and successful lock attempts.
5. If available, enroll a fingerprint in the Android emulator and rerun the biometric scenario with `HUB_ANDROID_BIOMETRICS_ENROLLED=1`.
6. Record each scenario as pass, fail, or not supported; attach logs, screenshots, and XCTest result bundles. File follow-up fixes for failures and state any scenarios that could not run without claiming them as passed.

The current branch adds the scenario harness and CI wiring but has not run any native scenario on an emulator or simulator. Physical-device release checks remain in human task #1364.

## Human task

_Assigned to a human, not an AI agent. No `## Notes for AI` is required here; the acceptance criteria are the human's checklist._

## Activity

- 2026-12-13T06:37:22Z · created · t@t
