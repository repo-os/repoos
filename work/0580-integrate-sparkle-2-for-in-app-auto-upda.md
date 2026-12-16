---
id: "0580"
title: Integrate Sparkle 2 for in-app auto-update in RepoOS Hub
type: feature
status: done
needs_input: true
needs_input_reason: review-failed
debug_tldr: "Close-out already published #0580 to main, so this review failed only because no worktree remained — move the task to done."
debug_tldr_at: "2026-12-13T00:40:42Z"
debug_tldr_key: review-failed|
priority: p1
area: macos
story: MacOS Native App
merged_commit: 782d0ba7631ec31e05684ece394a9195d81aedeb
assigned_to: ai
created_by: ""
branch: feat/integrate-sparkle-2-for-in-app-auto-upda
cli_override: codex
model_override: gpt-6-luna
created_at: "2026-09-28T18:44:08Z"
updated_at: "2026-12-13T02:57:45Z"
review_passes: 5
last_close_out_gate_ms: 283681
last_close_out_gate_at: "2026-12-13T00:28:35.138Z"
last_handoff_failure_fingerprint: check|server-side finalization timed out (deadline exceeded)
last_handoff_failure_sha: 782d0ba7631ec31e05684ece394a9195d81aedeb
last_check_failure: "repoos check at 2026-12-12T21:18:18.299Z: repoos check failed: reused check inputs changed during handoff — run the check again"
review_rounds: 2
routing_switches: 1
handoff_signal_retry_count: 2
dev_error_count: 5
engineer_failover: "{\"cli\":\"opencode\",\"model\":\"opencode-go/deepseek-v4.1-flash\"}"
---
Add Sparkle 2 to RepoOS Hub so users receive in-app update prompts automatically when a new version is released, without needing to re-download from GitHub or re-run Homebrew.

## What to do

### Add Sparkle to the Xcode project
1. Add Sparkle 2 as a Swift Package dependency: `https://github.com/sparkle-project/Sparkle`, version `~> 2.0`.
2. Add the `Sparkle` framework to the Hub target's "Frameworks, Libraries, and Embedded Content" — embed and sign it.
3. Add the required Info.plist keys:
- `SUFeedURL` — the URL where `appcast.xml` will be served (e.g. `https://github.com/repo-os/repoos/releases/latest/download/appcast.xml` or a dedicated CDN path — decide on hosting before wiring this in)
- `SUPublicEDKey` — the EdDSA public key for update signature verification (generated below)
4. Instantiate `SPUStandardUpdaterController` in `AppDelegate` (or `@main` struct) and wire a **Check for Updates** menu item under the app menu.

### Generate EdDSA signing keys
1. Run `generate_keys` from the Sparkle distribution to create a key pair.
2. Store the **private key** in the CI secrets as `SPARKLE_PRIVATE_KEY` (used by `generate_appcast` in the release pipeline — see next section).
3. Embed the **public key** in `Info.plist` as `SUPublicEDKey`.
4. Document the key rotation procedure in `docs/macos-hub-release.md`.

### Wire appcast generation into the release CI
In `.github/workflows/macos-hub.yml`, after notarization and stapling (#0579):
1. Run `generate_appcast` (bundled with Sparkle) pointing at the stapled DMG and the `SPARKLE_PRIVATE_KEY` secret to produce a signed `appcast.xml`.
2. Upload `appcast.xml` as a release asset alongside `RepoOSHub.dmg`.
3. Confirm `SUFeedURL` in Info.plist points to the same GitHub Release asset URL pattern (or update it if hosting elsewhere).

### Update privacy / entitlements
- Sparkle requires network client access — covered by #0577's `com.apple.security.network.client` entitlement.

### Test locally
- Build and run the app. The **Check for Updates** menu item should appear under the app menu.
- Point `SUFeedURL` temporarily at a local test appcast to verify the update flow before the first real release.

## Dependencies

- Requires #0577 (entitlements), #0578 (signing), and #0579 (notarization) to be in place before the release CI step can produce a valid signed appcast.

## Notes

- Sparkle 2 uses EdDSA (Ed25519) signatures, not DSA. Do not follow older Sparkle 1 guides that reference DSA keys or `sparkle:dsaSignature`.
- `SUFeedURL` must be HTTPS.
- The standard Sparkle update UI (alert dialog) is acceptable for v1; custom update UI is a follow-on.
- Sparkle's sandboxing support: if the Hub is ever moved into the App Store sandbox, additional XPC service setup is required — not needed now.

## Problem
RepoOS Hub users must re-download from GitHub or re-run Homebrew to update. Sparkle 2 gives in-app update prompts.

## Acceptance criteria
- [ ] Sparkle 2 is added to the Hub target, embedded and signed, with SUFeedURL and SUPublicEDKey in Info.plist and a Check for Updates menu item.
- [ ] The appcast is hosted as a GitHub Release asset (decision made: use https://github.com/repo-os/repoos/releases/latest/download/appcast.xml); the release workflow generates and uploads it with generate_appcast.
- [ ] Key generation and rotation are documented in docs/macos-hub-release.md; the private key is only read from the SPARKLE_PRIVATE_KEY CI secret and never committed.
- [ ] Anything that needs the real signing secrets or a notarized build is split into a held human task instead of claimed as working.

## Notes for AI
Sparkle is MIT licensed, so no cost. Hosting on GitHub Releases is decided. The Apple signing and notarization secrets are a human task (#1292), so build and test what you can locally without them and be explicit about what is unverified. Do not generate or commit real keys.

## Human follow-up
Held human task #1365 covers production Sparkle key provisioning, Apple credential-dependent release validation, and real-Mac update-flow evidence. No real key was generated in this engineer session.

## Activity

- 2026-09-28T18:44:08Z · created · unknown
- 2026-09-28T18:44:35Z · body
- 2026-09-28T18:45:05Z · story
- 2026-10-05T11:15:28Z · needs_input
- 2026-12-12T19:37:33Z · body: Problem (added)
- 2026-12-12T19:37:38Z · body: Acceptance criteria (added)
- 2026-12-12T19:37:42Z · body: Notes for AI (added)
- 2026-12-12T19:37:42Z · needs_input
- 2026-12-12T19:38:09Z · status inbox→ready
- 2026-12-12T19:38:17Z · status ready→active, branch
- 2026-12-12T19:42:19Z · body: Human follow-up (added)
- 2026-12-12T19:42:19Z · message_queued at 2026-12-12T19:42:19.413Z
- 2026-12-12T19:42:46Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: The Sparkle integration is **incomplete**, so I have not requested handoff. The Hub now resolves Sparkle 2, builds with its framework embedded, and has a Check for Updates menu command. The updater stays disabled until a valid public key i… · stderr: Reading additional input from stdin...
- 2026-12-12T19:46:15Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-12T19:50:10Z · message_delivered: 1 message(s)
- 2026-12-12T19:59:37Z · body
- 2026-12-12T20:03:40Z · body
- 2026-12-12T20:06:05Z · status active→review
- 2026-12-12T20:06:05Z · message_queued at 2026-12-12T20:06:05.894Z
- 2026-12-12T20:06:06Z · note: shots: skipped — visible change, no screenshots — the diff (11 changed paths) matches no capture target; configure a target or record a manual visual check
- 2026-12-12T20:06:35Z · note: review pass 1: needs some work
- 2026-12-12T20:06:36Z · status review→active
- 2026-12-12T20:06:39Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-12T20:11:47Z · message_queued at 2026-12-12T20:11:47.484Z
- 2026-12-12T20:12:20Z · message_delivered: 1 message(s)
- 2026-12-12T20:18:24Z · body
- 2026-12-12T20:19:41Z · handoff_deferred: 1 queued message(s) must be read before review
- 2026-12-12T20:19:41Z · message_queued at 2026-12-12T20:19:41.724Z
- 2026-12-12T20:19:42Z · ↻ resuming engineer to read queued message
- 2026-12-12T20:19:42Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: Remote validation passed, including the browser gate. The local formatting, lint, and build guards have passed; the contrast and smoke checks are still running. · stderr: (empty)
- 2026-12-12T20:20:15Z · message_delivered: 2 message(s)
- 2026-12-12T20:20:19Z · agent exited with an error (codex) · Codex hit a provider quota or rate limit. Wait for the provider limit to reset, then retry. (CLI: You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at 8:34 AM.)
- 2026-12-12T20:20:20Z · engineer crash recovery: switched codex + gpt-6.1-terra → opencode + opencode-go/deepseek-v4.1-flash after 1/3 crashes in 30m · Codex hit a provider quota or rate limit. Wait for the provider limit to reset, then retry. (CLI: You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/codex/settings/usage to purchase m…
- 2026-12-12T20:20:24Z · needs_input
- 2026-12-12T20:20:28Z · agent exited with an error (codex) · Codex hit a provider quota or rate limit. Wait for the provider limit to reset, then retry. (CLI: You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at 8:34 AM.)
- 2026-12-12T20:20:41Z · cli_override, model_override
- 2026-12-12T20:20:43Z · needs_input
- 2026-12-12T20:25:50Z · message_queued at 2026-12-12T20:25:50.923Z
- 2026-12-12T20:26:15Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-12T20:31:23Z · watchdog: auto-surfaced stuck task · status active→review · agent exited without emitting the handoff signal · next step: the handoff signal may not have been detected — ask the agent to put `::repoos-handoff-ready::` at the start of a line (preferably alone) after checks pass
- 2026-12-12T20:31:23Z · note: handoff requested (cli)
- 2026-12-12T20:33:39Z · message_queued at 2026-12-12T20:33:39.042Z
- 2026-12-12T20:33:39Z · handoff failed · task-file handoff failed at check · repoos check failed: ui-smoke — UI smoke test failed: Timed out after 45000ms waiting for a visible fixture card .task-card[data-task-id="9001"] after the board fetch settles (waitForFunction: Timeout 45000ms exceeded.)
- 2026-12-12T20:41:07Z · queued message undelivered for 15m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-12T20:41:07Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: Remote validation passed, including the browser gate. The local formatting, lint, and build guards have passed; the contrast and smoke checks are still running. · stderr: Reading additional input from stdin...
- 2026-12-12T20:51:15Z · message_delivered: 2 message(s)
- 2026-12-12T20:53:08Z · agent exited with an error (copilot) · • If the problem persists, retry later or contact support. Open Raw CLI error for details. (CLI: • If the problem persists, retry later or contact support)
- 2026-12-12T20:53:08Z · engineer crash recovery: resuming github copilot + gpt-6-luna (1/3 crashes in 30m) · • If the problem persists, retry later or contact support. Open Raw CLI error for details. (CLI: • If the problem persists, retry later or contact support)
- 2026-12-12T20:53:09Z · needs_input
- 2026-12-12T20:59:25Z · body
- 2026-12-12T21:04:47Z · body
- 2026-12-12T21:06:10Z · status active→review
- 2026-12-12T21:06:12Z · note: shots: skipped — visible change, no screenshots — the diff (14 changed paths) matches no capture target; configure a target or record a manual visual check
- 2026-12-12T21:07:17Z · message_queued at 2026-12-12T21:07:17.868Z
- 2026-12-12T21:07:18Z · note: review pass 2: needs some work
- 2026-12-12T21:07:18Z · message_delivered: 1 message(s)
- 2026-12-12T21:07:19Z · status review→active
- 2026-12-12T21:07:26Z · message_queued at 2026-12-12T21:07:26.195Z
- 2026-12-12T21:07:26Z · agent exited with an error (copilot) · To start a new session with ID:   copilot --session-id=<valid-uuid>. Open Raw CLI error for details. (CLI: To start a new session with ID:   copilot --session-id=<valid-uuid>)
- 2026-12-12T21:07:26Z · engineer crash recovery: resuming github copilot + gpt-6-luna (1/3 crashes in 30m) · To start a new session with ID: copilot --session-id=<valid-uuid>. Open Raw CLI error for details. (CLI: To start a new session with ID: copilot --session-id=<valid-uuid>)
- 2026-12-12T21:07:27Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-12T21:07:29Z · needs_input
- 2026-12-12T21:07:29Z · message_delivered: 1 message(s)
- 2026-12-12T21:10:30Z · body
- 2026-12-12T21:16:25Z · body
- 2026-12-12T21:17:28Z · status active→review
- 2026-12-12T21:17:29Z · note: shots: skipped — visible change, no screenshots — the diff (16 changed paths) matches no capture target; configure a target or record a manual visual check
- 2026-12-12T21:18:15Z · message_queued at 2026-12-12T21:18:15.152Z
- 2026-12-12T21:18:15Z · note: review pass 3: needs some work
- 2026-12-12T21:18:18Z · message_delivered: 1 message(s)
- 2026-12-12T21:18:24Z · agent exited with an error (copilot) · To start a new session with ID:   copilot --session-id=<valid-uuid>. Open Raw CLI error for details. (CLI: To start a new session with ID:   copilot --session-id=<valid-uuid>)
- 2026-12-12T21:18:39Z · cli_override
- 2026-12-12T21:19:13Z · status review→active
- 2026-12-12T21:19:15Z · needs_input
- 2026-12-12T21:24:18Z · watchdog: auto-surfaced stuck task · status active→review · agent crashed or was interrupted mid-turn — task-file handoff failed at check · repoos check failed: ui-smoke — UI smoke test failed: Timed out after 45000ms waiting for a visible fixture card .task-card[data-task-id="9001"] after the board fetch settles (waitForFunction: Timeout 45000ms exceeded.) · next step: the handoff signal may not have been detected — ask the agent to put `::repoos-handoff-ready::` at the start of a line (preferably alone) after checks pass
- 2026-12-12T21:24:18Z · note: handoff requested (cli)
- 2026-12-12T21:26:16Z · CTO nudge: held — handoff gate is running
- 2026-12-12T21:54:18Z · message_queued at 2026-12-12T21:54:18.572Z
- 2026-12-12T21:54:18Z · handoff failed · task-file handoff failed at check · server-side finalization timed out (deadline exceeded)
- 2026-12-12T21:56:16Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-12T21:56:26Z · body
- 2026-12-12T21:57:31Z · handoff_deferred: 1 queued message(s) must be read before review
- 2026-12-12T21:57:31Z · message_queued at 2026-12-12T21:57:31.319Z
- 2026-12-12T21:57:31Z · ↻ resuming engineer to read queued message
- 2026-12-12T21:57:31Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: The existing engineering report draft is present. `repoos check --changed main` passed, and `repoos mv 0580 review` requested handoff. RepoOS will run its finalization gate and move the task to review. · stderr: Error: No session, task, or name matched '748e2afb-4d16-476e-8bb0-b2b62529f6f7'. To resume by session or task ID: copilot --resume=<id> To resume by name: copilot --resume=<name> To name a new session: copilot --name=<name> To pick from existing sessions: copilot --resume To start a new session with ID: copilot --sess…
- 2026-12-12T21:59:37Z · note: shots: skipped — visible change, no screenshots — the diff (18 changed paths) matches no capture target; configure a target or record a manual visual check
- 2026-12-12T21:59:37Z · note: handoff requested (cli)
- 2026-12-12T22:01:16Z · CTO nudge: held — handoff gate is running
- 2026-12-12T22:05:10Z · message_delivered: 2 message(s)
- 2026-12-12T22:29:37Z · message_queued at 2026-12-12T22:29:37.745Z
- 2026-12-12T22:29:38Z · handoff failed · task-file handoff failed at check · server-side finalization timed out (deadline exceeded)
- 2026-12-12T22:31:16Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-12T22:46:57Z · queued message undelivered for 17m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-12T22:46:57Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code unknown) · last assistant: The retry host is still progressing through the full suite with no reported failures; it has passed 187 of 842 test files. The earlier timeout was caused by the handoff’s server-side deadline, and this direct check is taking longer, so I’m… · stderr: Error: No session, task, or name matched '748e2afb-4d16-476e-8bb0-b2b62529f6f7'. To resume by session or task ID: copilot --resume=<id> To resume by name: copilot --resume=<name> To name a new session: copilot --name=<name> To pick from existing sessions: copilot --resume To start a new session with ID: copilot --sess…
- 2026-12-12T22:59:27Z · message_delivered: 1 message(s)
- 2026-12-12T23:15:30Z · body
- 2026-12-12T23:21:19Z · body
- 2026-12-12T23:22:25Z · status active→review
- 2026-12-12T23:22:28Z · note: shots: skipped — visible change, no screenshots — the diff (18 changed paths) matches no capture target; configure a target or record a manual visual check
- 2026-12-12T23:22:29Z · needs_input
- 2026-12-12T23:22:52Z · needs_input (review-rounds-exhausted) cleared for review again by human
- 2026-12-12T23:23:23Z · message_queued at 2026-12-12T23:23:23.587Z
- 2026-12-12T23:23:31Z · note: review pass 4: needs some work
- 2026-12-12T23:23:31Z · needs_input
- 2026-12-12T23:23:56Z · status review→active
- 2026-12-12T23:24:03Z · note: handoff requested (cli)
- 2026-12-12T23:43:07Z · message_queued at 2026-12-12T23:43:07.879Z
- 2026-12-12T23:43:08Z · handoff failed · task-file handoff failed at review · Engineering report draft is missing: .repoos/engineering-report-drafts/0580.md
- 2026-12-12T23:43:08Z · message_delivered: 2 message(s)
- 2026-12-12T23:44:45Z · note: handoff requested (cli)
- 2026-12-12T23:51:14Z · body
- 2026-12-12T23:52:30Z · status active→review
- 2026-12-12T23:52:33Z · note: shots: skipped — visible change, no screenshots — the diff (18 changed paths) matches no capture target; configure a target or record a manual visual check
- 2026-12-13T00:14:46Z · handoff failed · task-file handoff failed at check · server-side finalization timed out (deadline exceeded)
- 2026-12-13T00:21:31Z · message_queued at 2026-12-13T00:21:31.201Z
- 2026-12-13T00:28:35Z · close-out gate completed in 284s
- 2026-12-13T00:28:37Z · note: RepoOS checkpoint-committed repoos.toml on main during close-out
- 2026-12-13T00:29:22Z · status done→done, release:success
- 2026-12-13T00:30:23Z · note: review pass 5: good to go
- 2026-12-13T00:30:23Z · status done→review
- 2026-12-13T00:30:23Z · note: shots: skipped — visible change, no screenshots — the diff (0 changed paths) matches no capture target; configure a target or record a manual visual check
- 2026-12-13T00:35:34Z · watchdog: auto-retried dead reviewer session · the reviewer agent produced no report and its session ended — starting a fresh review
- 2026-12-13T00:40:35Z · watchdog: escalated to needs_input · reviewer session died and the automatic retry did not recover it — the review agent may be misconfigured · next step: resume the session manually from the task's worktree and check for uncommitted work
- 2026-12-13T02:00:44Z · message_overdue: still queued after 60m without being delivered
- 2026-12-13T02:57:10Z · status review→done
- 2026-12-13T02:57:45Z · message_dropped: 1 queued message(s) discarded — task is done
