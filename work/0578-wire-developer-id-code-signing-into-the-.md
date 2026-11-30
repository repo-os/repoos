---
id: "0578"
title: Wire Developer ID code-signing into the Xcode build and GitHub Actions CI
type: feature
status: done
priority: p1
area: macos
story: MacOS Native App
depends_on: ["0577"]
merged_commit: 44611a6a5b4bc86fa71a217fc1d156d2e378a048
assigned_to: ai
created_by: ""
branch: feat/wire-developer-id-code-signing-into-the-
cli_override: codex
model_override: gpt-6-luna
created_at: "2026-09-28T18:43:30Z"
updated_at: "2026-11-30T20:10:19Z"
last_close_out_gate_ms: 164380
last_close_out_gate_at: "2026-11-30T13:13:19.624Z"
review_passes: 4
review_rounds: 2
last_check_failure: "repoos check at 2026-11-30T11:38:45.323Z: repoos check failed: reused check inputs changed during handoff — run the check again"
---
Replace the current ad-hoc signing in the RepoOS Hub Xcode project and release CI with Developer ID signing using the certificate provisioned in #0576.

## What to do

### Xcode project
1. In the Hub target's Release build settings, set signing to **Developer ID Application** (the team and certificate from #0576).
2. Set `CODE_SIGN_STYLE = Manual` (or `Automatic` if the CI keychain approach handles it) — manual is more predictable in CI.
3. Ensure `DEVELOPMENT_TEAM` is set to the team ID.
4. Remove any ad-hoc signing overrides.

### CI workflow (`.github/workflows/macos-hub.yml`)
Add a signing step before the DMG packaging step:
1. Import the `MACOS_CERTIFICATE` secret into a temporary Keychain.
2. Build in Release with `CODE_SIGN_IDENTITY="Developer ID Application"` and `CODE_SIGN_STYLE=Manual`.
3. Sign the `.app` bundle with `codesign --deep --force --options runtime --entitlements macos/RepoOSHub/RepoOSHub.entitlements`.
4. Sign the DMG itself with `codesign --sign "Developer ID Application: ..."`.
5. Clean up the temporary Keychain in an `always()` post step.

### Verification
- `codesign --verify --deep --strict RepoOS\ Hub.app` must exit 0.
- `spctl --assess --type exec RepoOS\ Hub.app` must exit 0 (Gatekeeper acceptance).
- Run on a CI dry-run (push to a feature branch, not a tag) to confirm signing without triggering a release.

## Dependencies

- Requires #0576 (secrets) and #0577 (hardened runtime + entitlements).

## Notes

- The temporary Keychain pattern avoids polluting the runner's login keychain: `security create-keychain -p "" build.keychain`, import, set as default, then `security delete-keychain build.keychain` on cleanup.
- Update `docs/macos-hub-release.md` to describe the new signing step.

## Problem
The release workflow only ad-hoc signs the Mac Hub, so it cannot be notarized and macOS blocks the first launch of a download (see #1292).

## Acceptance criteria
These replace the "Verification" list above, which needs a real certificate and is checked in #1292.

- With `MACOS_CERTIFICATE` and `MACOS_CERTIFICATE_PASSWORD` set, the workflow imports them into a temporary keychain, signs the app (hardened runtime, #0577 entitlements) and the DMG with the Developer ID Application identity, verifies the signature, and always removes the keychain.
- With neither set, releases build and publish exactly as today.
- With only the certificate secrets set (no `APPLE_TEAM_ID`, no notarization secrets), a release publishes a signed DMG that is clearly labelled not notarized. The team ID comes from the imported identity; if `APPLE_TEAM_ID` is set it must match.
- A half-configured certificate pair, or notarization secrets without a certificate, fails with a clear message before submitting anything to Apple.
- No secret value is printed or left on disk.
- Tests cover these cases; local builds need no certificate.
- `docs/macos-hub-release.md` is updated, including that `APPLE_TEAM_ID` and notarization secrets must not be added before this has shipped.

## Notes for AI
- Files: `.github/workflows/macos-hub.yml`, the Xcode project under `macos/`, `docs/macos-hub-release.md`, `user-docs/macos-hub.md`.
- You have no certificate or secrets and must not need them. Do not trigger workflows, tags or releases.
- Do not require Developer ID signing in the project's default build settings; pass it from CI only when the certificate exists. Prefer signing nested code inside-out over `codesign --deep`.
- Do not change `repoos.toml`.

## Activity

- 2026-09-28T18:43:30Z · created · unknown
- 2026-09-28T18:45:04Z · story
- 2026-10-05T11:15:28Z · needs_input
- 2026-11-29T13:40:28Z · body: Problem (added)
- 2026-11-29T13:40:29Z · body: Acceptance criteria (added)
- 2026-11-29T13:40:30Z · body: Notes for AI (added)
- 2026-11-29T13:40:30Z · needs_input
- 2026-11-29T13:40:31Z · depends_on
- 2026-11-30T10:32:07Z · cli_override, model_override
- 2026-11-30T10:32:10Z · status inbox→ready
- 2026-11-30T10:32:12Z · status ready→active, branch
- 2026-11-30T10:40:02Z · body
- 2026-11-30T10:45:07Z · body
- 2026-11-30T10:55:08Z · body
- 2026-11-30T11:01:11Z · CTO nudge: held — handoff gate is running
- 2026-11-30T11:02:16Z · status active→review
- 2026-11-30T11:02:17Z · message_queued at 2026-11-30T11:02:17.885Z
- 2026-11-30T11:02:18Z · note: shots: skipped — Docs site skipped: no docs shot declared
- 2026-11-30T11:03:19Z · note: review pass 1: needs some work
- 2026-11-30T11:03:20Z · message_delivered: 1 message(s)
- 2026-11-30T11:03:20Z · status review→active
- 2026-11-30T11:08:44Z · body
- 2026-11-30T11:13:14Z · message_queued at 2026-11-30T11:13:14.741Z
- 2026-11-30T11:16:11Z · CTO nudge: held — an undelivered message is already queued
- 2026-11-30T11:16:18Z · watchdog: restarting engineer because a queued message waited 3m with no live process
- 2026-11-30T11:16:25Z · message_delivered: 1 message(s)
- 2026-11-30T11:28:27Z · body
- 2026-11-30T11:33:32Z · status active→review
- 2026-11-30T11:33:52Z · note: shots: skipped — Docs site skipped: no docs shot declared
- 2026-11-30T11:38:41Z · message_queued at 2026-11-30T11:38:41.330Z
- 2026-11-30T11:38:43Z · note: review pass 2: good to go
- 2026-11-30T11:38:44Z · message_delivered: 1 message(s)
- 2026-11-30T11:39:30Z · status review→active
- 2026-11-30T11:51:12Z · message_queued at 2026-11-30T11:51:12.016Z
- 2026-11-30T11:51:12Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-11-30T11:55:35Z · queued message undelivered for 4m and the engineer produced no output — ending the turn so it is delivered
- 2026-11-30T11:55:36Z · message_delivered: 1 message(s)
- 2026-11-30T12:15:27Z · body
- 2026-11-30T12:20:19Z · status active→review
- 2026-11-30T12:20:47Z · note: shots: skipped — Docs site skipped: no docs shot declared
- 2026-11-30T12:20:51Z · message_queued at 2026-11-30T12:20:51.322Z
- 2026-11-30T12:21:45Z · note: review pass 3: needs some work
- 2026-11-30T12:21:46Z · message_delivered: 1 message(s)
- 2026-11-30T12:21:47Z · status review→active
- 2026-11-30T12:41:02Z · body
- 2026-11-30T12:51:12Z · CTO nudge: held — handoff gate is running
- 2026-11-30T13:05:57Z · status active→review
- 2026-11-30T13:05:57Z · message_queued at 2026-11-30T13:05:57.633Z
- 2026-11-30T13:05:58Z · note: shots: skipped — Docs site skipped: no docs shot declared
- 2026-11-30T13:06:42Z · note: review pass 4: good to go
- 2026-11-30T13:13:19Z · close-out gate completed in 164s
- 2026-11-30T13:15:10Z · status done→done, release:success
- 2026-11-30T19:52:20Z · message_dropped: 1 queued message(s) discarded — task is done
- 2026-11-30T20:10:19Z · message_dropped: 1 queued message(s) discarded — task is done
