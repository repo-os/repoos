---
id: "0577"
title: Enable hardened runtime and configure entitlements for RepoOS Hub
type: feature
status: done
priority: p1
area: macos
story: MacOS Native App
merged_commit: f4b759d3d18cc81940e8ffe69c547516bf567203
assigned_to: ai
created_by: ""
branch: feat/enable-hardened-runtime-and-configure-en
cli_override: codex
model_override: gpt-6-luna
created_at: "2026-09-28T18:43:15Z"
updated_at: "2026-11-30T10:32:25Z"
last_close_out_gate_ms: 1102612
last_close_out_gate_at: "2026-11-30T10:30:12.357Z"
review_passes: 2
review_rounds: 1
handoff_signal_retry_count: 1
dev_error_count: 1
---
Notarization requires the app to opt into Apple's hardened runtime. Configure the Xcode project and add an entitlements file that accurately declares what the app uses.

## What to do

1. In the RepoOS Hub Xcode target (Release configuration), enable **Hardened Runtime** (`ENABLE_HARDENED_RUNTIME = YES`).
2. Create `macos/RepoOSHub/RepoOSHub.entitlements` with the entitlements the app actually uses:
- `com.apple.security.network.client` — WKWebView makes outbound HTTPS requests to RepoOS servers
- `com.apple.security.cs.allow-jit` — only if any WebView content runs JIT-compiled JavaScript (evaluate whether this is needed; WKWebView's in-process JavaScript typically does not require this, but test)
- Do NOT add entitlements the app does not use — Apple rejects unnecessarily broad entitlements
3. Wire the entitlements file into the Xcode build settings (`CODE_SIGN_ENTITLEMENTS`).
4. Build locally in Release mode and confirm no entitlement errors.
5. Run `repoos check` to verify the build still passes.

## Dependencies

- Depends on #0576 (secrets) being provisioned before CI can test signing end-to-end, but local entitlement validation can be done independently.

## Notes

- The hardened runtime restricts certain APIs by default. If a WKWebView feature breaks after enabling it, check Apple's entitlement list for the relevant exception (e.g. `com.apple.security.cs.disable-library-validation` is sometimes needed for plugins, but RepoOS Hub should not need it).
- Document the entitlement rationale inline in the `.entitlements` file comments.

## Problem
Apple notarization requires the hardened runtime, and the Mac Hub Release build does not enable it, so a downloaded app cannot be notarized and macOS blocks its first launch (see #1292).

## Acceptance criteria
- Release builds have the hardened runtime enabled and use a checked-in entitlements file that declares only what the app uses, with the reason for each.
- A local Release build without any Apple certificate (ad-hoc signed) still succeeds, passes `codesign --verify --deep --strict`, and launches and loads a server page.
- The existing release workflow still builds and publishes the DMG with no Apple secrets configured.
- Tests and `repoos check` pass; `docs/macos-hub-release.md` is updated.

## Notes for AI
- Files: `macos/` Xcode project and `RepoOSHub/`, `.github/workflows/macos-hub.yml`.
- #0576 is done as documentation only: no certificate or secrets are available to you. Real-certificate verification belongs to the human task #1292.
- The Hub reads local server state and controls local services; check those still work under the hardened runtime.
- Do not trigger workflows or releases. Do not change `repoos.toml`.

## Validation notes
The local Release build and strict ad-hoc codesign verification passed. I could not verify the app loading a real RepoOS server page or local service controls: this session has no server endpoint to use, and the task instructions prohibit starting a RepoOS server directly. Please add this launch-and-load smoke check to a held human task (for example, #1292) and record the result before closing the acceptance criterion.

## Activity

- 2026-09-28T18:43:15Z · created · unknown
- 2026-09-28T18:44:58Z · story
- 2026-10-05T11:15:28Z · needs_input
- 2026-11-29T13:40:24Z · body: Problem (added)
- 2026-11-29T13:40:25Z · body: Acceptance criteria (added)
- 2026-11-29T13:40:26Z · body: Notes for AI (added)
- 2026-11-29T13:40:26Z · needs_input
- 2026-11-29T13:40:37Z · cli_override, model_override
- 2026-11-29T13:40:39Z · status inbox→ready
- 2026-11-29T13:40:41Z · status ready→active, branch
- 2026-11-29T13:45:02Z · body
- 2026-11-29T13:47:10Z · body: Validation notes (added)
- 2026-11-29T13:47:11Z · message_queued at 2026-11-29T13:47:11.057Z
- 2026-11-29T13:47:16Z · CTO nudge: held — an undelivered message is already queued
- 2026-11-29T13:47:35Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: Implemented the Release hardened runtime and entitlements in this worktree. The ad-hoc Release build succeeded, `codesign --verify --deep --strict` passed, and the embedded signature includes the network entitlement. The scoped `repoos che… · stderr: Reading additional input from stdin...
- 2026-11-29T13:47:47Z · message_delivered: 1 message(s)
- 2026-11-29T13:48:38Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: I reread #0577 from the RepoOS board. Its implementation and acceptance criteria are unchanged; the board now includes the validation note about the missing live server smoke test. The code and documentation changes are in the task worktre… · stderr: 2026-11-29T13:48:29.155236Z ERROR codex_core::tools::router: error=failed to parse function arguments: unknown field `question`, expected `title` or `options` at line 1 column 119
- 2026-11-29T13:56:40Z · body
- 2026-11-29T13:57:37Z · status active→review
- 2026-11-29T13:57:38Z · message_queued at 2026-11-29T13:57:38.018Z
- 2026-11-29T13:57:38Z · note: shots: skipped — the diff (5 changed paths) touches no capture target's globs — no UI change to capture
- 2026-11-29T13:58:09Z · note: review pass 1: needs some work
- 2026-11-29T13:58:09Z · message_delivered: 1 message(s)
- 2026-11-29T13:58:09Z · status review→active
- 2026-11-29T14:23:42Z · CTO nudge: held — machine under pressure (system load is high (5.5× per CPU, limit 3×) — waiting for headroom before starting more work)
- 2026-11-29T14:39:14Z · CTO nudge: held — machine under pressure (CPU idle is 2% (below 5%) — holding new work until the machine has idle CPU; system load is high (6.3× per CPU, limit 3×) — waiting for headroom before starting more work)
- 2026-11-29T14:55:34Z · CTO nudge: held — machine under pressure (system load is high (5.7× per CPU, limit 3×) — waiting for headroom before starting more work)
- 2026-11-29T15:10:37Z · watchdog: check wait escalated · waiting: system load is high (5.8× per CPU, limit 3×) — waiting for headroom before starting more work; additional signals: memory compressor use is high (33%, limit 35%); wait exceeds the handoff deadline for 31m · next step: investigate the abnormal wait; the flag clears when the check starts
- 2026-11-29T15:46:37Z · CTO nudge: held — machine under pressure (system load is high (5.4× per CPU, limit 3×) — waiting for headroom before starting more work)
- 2026-11-29T16:04:03Z · CTO nudge: held — machine under pressure (system load is high (5.1× per CPU, limit 3×) — waiting for headroom before starting more work)
- 2026-11-29T16:14:44Z · CTO nudge: held — machine under pressure (system load is high (5.2× per CPU, limit 3×) — waiting for headroom before starting more work)
- 2026-11-29T16:32:31Z · CTO nudge: held — machine under pressure (system load is high (5.4× per CPU, limit 3×) — waiting for headroom before starting more work)
- 2026-11-29T17:04:58Z · CTO nudge: held — machine under pressure (system load is high (4.7× per CPU, limit 3×) — waiting for headroom before starting more work)
- 2026-11-29T17:15:44Z · CTO nudge: held — machine under pressure (system load is high (5.1× per CPU, limit 3×) — waiting for headroom before starting more work)
- 2026-11-29T17:32:46Z · CTO nudge: held — machine under pressure (system load is high (5.6× per CPU, limit 3×) — waiting for headroom before starting more work)
- 2026-11-29T17:48:27Z · CTO nudge: held — machine under pressure (system load is high (5.2× per CPU, limit 3×) — waiting for headroom before starting more work)
- 2026-11-29T18:06:02Z · CTO nudge: held — machine under pressure (system load is high (4.8× per CPU, limit 3×) — waiting for headroom before starting more work)
- 2026-11-29T18:16:44Z · CTO nudge: held — machine under pressure (system load is high (4.6× per CPU, limit 3×) — waiting for headroom before starting more work)
- 2026-11-29T18:32:48Z · CTO nudge: held — machine under pressure (system load is high (6.9× per CPU, limit 3×) — waiting for headroom before starting more work)
- 2026-11-29T18:50:40Z · CTO nudge: held — machine under pressure (system load is high (6.4× per CPU, limit 3×) — waiting for headroom before starting more work)
- 2026-11-29T19:08:36Z · CTO nudge: held — machine under pressure (system load is high (6.8× per CPU, limit 3×) — waiting for headroom before starting more work)
- 2026-11-29T19:33:10Z · CTO nudge: held — machine under pressure (system load is high (6.3× per CPU, limit 3×) — waiting for headroom before starting more work)
- 2026-11-29T19:48:23Z · CTO nudge: held — machine under pressure (system load is high (5.7× per CPU, limit 3×) — waiting for headroom before starting more work)
- 2026-11-29T20:05:41Z · CTO nudge: held — machine under pressure (system load is high (5.5× per CPU, limit 3×) — waiting for headroom before starting more work)
- 2026-11-29T20:12:01Z · engineer crash recovery: resuming codex + gpt-6-luna (1/3 crashes in 30m) · Codex exited with an error. Open Raw CLI error for details. (CLI: 2026-11-29T20:10:52.325050Z ERROR rmcp::transport::worker: worker quit with fatal: Transport channel closed, when Client(HttpRequest(HttpRequest("http/request failed: erro…
- 2026-11-29T20:12:04Z · needs_input
- 2026-11-29T20:12:10Z · watchdog: check wait escalated · waiting: system load is high (5.8× per CPU, limit 3×) — waiting for headroom before starting more work; additional signals: memory compressor use is high (33%, limit 35%); wait exceeds the handoff deadline for 5h 32m · next step: investigate the abnormal wait; the flag clears when the check starts
- 2026-11-29T20:17:11Z · watchdog: check wait ended or recovered — cleared needs_input
- 2026-11-29T20:18:57Z · status active→review
- 2026-11-29T20:18:59Z · note: shots: skipped — the diff (6 changed paths) touches no capture target's globs — no UI change to capture
- 2026-11-29T20:19:31Z · message_queued at 2026-11-29T20:19:31.146Z
- 2026-11-29T20:20:21Z · note: review pass 2: good to go
- 2026-11-30T10:30:12Z · close-out gate completed in 1103s
- 2026-11-30T10:30:16Z · status done→done, release:success
- 2026-11-30T10:32:25Z · message_dropped: 1 queued message(s) discarded — task is done
