## TL;DR

The mobile RepoOS Hub now ships the same three-hexagon cluster icon as the macOS Hub from #1306. A new checked-in Swift generator (`mobile/scripts/generate-app-icons.swift`) produces every Android launcher asset (five densities × legacy, round and adaptive foreground), the opaque iPhone AppIcon and the shared mobile dev icon, using the Mac Hub's light palette and gradient ring. Three engineering rounds and three review passes were needed: the reviewer caught one real bug (the "opaque" iOS icons were still RGBA PNGs), a headless WebKit perf test failed the handoff gate once, and the task then sat in review for over three days before a close-out repair. Final verdict `good to go`; it merged as `18077e11adc61b1f7d27c3c5516beaf7cacc2828` and the close-out gate passed in 979s.

## Outcome

Shipped on the mobile Hub app icons only — no web favicon, PWA icons or `shared/logo.ts` changes:

- **Generator**: `mobile/scripts/generate-app-icons.swift` (+138 lines, later +32/−4) follows the drawing parameters and SVG mark geometry of `macos/scripts/generate-app-icons.swift`, using the macOS Hub AppIcon's light palette: tile `#EEF0F6`, cyan `#0678B3`, violet `#6B3FC0`.
- **Android**: `ic_launcher.png`, `ic_launcher_round.png` and `ic_launcher_foreground.png` in `mipmap-mdpi` through `mipmap-xxxhdpi`, with an 18% inset on the adaptive foreground so circle/squircle masks don't clip the ring or cluster; `values/ic_launcher_background.xml` set to the tile color so transparent corners reveal matching color. Debug and release share these resources, so the dev build gets the new icon.
- **iOS**: `AppIcon-512@2x.png` and `mobile/resources/icon.png` regenerated as true RGB PNGs with no alpha channel (verified with `file` and `sips -g hasAlpha` → `hasAlpha: no`).
- **Docs**: a short `mobile/README.md` section on regenerating the assets and why the Android inset and iOS opacity matter.

Known and disclosed limit: at launcher size the three hexagon outlines stay legible, but the inner bars are not reliably readable, especially at mdpi. This matches the reference geometry rather than redesigning the mark, and it was stated in the handoffs.

Review verdicts: pass 1 `needs some work`, passes 2 and 3 `good to go`.

## Process stats

- **Engineering rounds**: 3, all `codex` on `gpt-6-luna` (reports at 2026-12-03T23:59:44Z, 2026-12-04T02:18:30Z, 2026-12-07T09:48:00Z). Round 3 reported "no changed files" — it re-verified the existing tree.
- **Review passes**: 3, all `cursor` on `composer-2.5` — 84s (pass 1), 310s (pass 2), 68s (pass 3); 462s total.
- **Routing**: 3 sessions of "Model router (jev)", model `unknown`, 0s each.
- **Debugger**: 4 sessions on `opencode-go/deepseek-v4.1-flash` — 149s (2026-12-03), 0s errored/timed out after 180s (2026-12-04), 9s and 14s (both 2026-12-07). What each was asked is not recorded.
- **Engineer sessions**: two recorded rows, both starting 2026-12-03T21:13:34.149Z — one 237s / 15,073,453 tokens ending in a Codex error, one 1231s / 19,116,843 tokens. Sum of the two rows: 34,190,296 tokens. The duplicate start time is as recorded; per-session attribution is ambiguous.
- **Costs**: not recorded for any role. Reviewer and router token counts: not recorded.
- **Wall clock**: created 2026-12-03T20:53:49Z, done 2026-12-07T10:22:51Z — 3 days 13h 29m 2s. Close-out gate: 979s. The branch sat in `review` with a `good to go` verdict from 2026-12-04T02:23:48Z to 2026-12-07T08:51:16Z.
- **Restarts/swaps**: 3 Codex crash recoveries plus one watchdog restart (2026-12-03), one CTO `restart-stalled-agent (fresh)` and one forced turn end to deliver a queued message (2026-12-07). No model or agent swap — a human-pinned `codex + gpt-6-luna` override held for the whole task.

## What went wrong

- **First turn ended without a handoff** (2026-12-03T23:31:56Z): the engineer's `apply_patch` failed to match expected lines in `mobile/README.md`, and the turn exited without requesting review.
- **Three Codex crashes in 30 minutes** (23:37:24, 23:37:57, 23:38:24): `rmcp` worker died on `Transport channel closed` while posting to `https://chatgpt.com/backend-api/ps/mcp`. RepoOS resumed twice; the third surfaced instead of switching, because a human-set `codex + gpt-6-luna` override is pinned. A watchdog restarted the engineer at 23:48:34 after 10 minutes with no live process.
- **Round 1 check flake**: the first `repoos check` remote validation exited 255 with no failing case; the next run passed (remote build, 5 scoped/always-run files, 98 tests = 96 scoped + 2 timing, browser gate, local format/lint/build/UI smoke).
- **The review bug that mattered**: `writePNG` always encoded 4 channels, so the "opaque" iOS icons were RGBA even though the canvas was fully painted — main had RGB. Fixed by drawing through AppKit as before, then wrapping the CGImage with `CGImageAlphaInfo.noneSkipLast` and encoding via ImageIO; a three-channel `NSBitmapImageRep` attempt failed because AppKit refused to make an `NSGraphicsContext` for it.
- **Round 2 local UI smoke timed out twice** (app root load), then passed on the full rerun across desktop/phone/narrow in light and dark. Remote runners were unreachable (link probes below required throughput), so RepoOS fell back to the full local gate. No production code was involved.
- **Android SDK, off and on**: round 1 found an SDK at `/opt/homebrew/share/android-commandlinetools`, exported `ANDROID_HOME`/`ANDROID_SDK_ROOT` for the command, and `assembleDebug` succeeded. Rounds 2 and 3 had no SDK (`ANDROID_HOME`, `ANDROID_SDK_ROOT`, `local.properties` all absent), so the "debug APK builds" criterion was **not** re-proven on the final tree. Reviewers accepted this because the diff is PNG/XML only.
- **Three days stuck in review**: four `message_overdue` events (2026-12-06T14:43, 16:05; 2026-12-07T01:16, 01:45) for a queued message that was never delivered.
- **Close-out repair (2026-12-07)**: moved back to `active` with `close-out repair: gate-failure`. The engineer could not merge main — the shared Git index was locked — and `repoos sync 1308` refused while an agent turn was in progress; that turn ended at 08:55 without a handoff. After the CTO restart at 09:00, a queued message went undelivered for 3 minutes with no engineer output, so the turn was ended to deliver it (handoff at 09:03:50).
- **Handoff gate failure at 09:21:10**: remote validation failed on `tests/work-board-large-perf-browser.test.ts > Work board with 1200 tasks (WebKit, generated fixture) > opens, filters, and scrolls at 375px within budget on bee`. Fixed in the branch and re-run; pass 3 came back `good to go` at 09:49:16.

## Learnings

- **A visually opaque canvas is not an opaque PNG.** The bitmap's alpha metadata decides the PNG color type. Carry this where mobile/icon generation is documented — a line in `docs/` (or the icon section of the mobile README, already done) rather than a comment only in the generator.
- **Adaptive Android foregrounds need intentional inset** (18% here) even when legacy icons use the full canvas; iOS opaque outputs need an explicit opaque encode path while Android keeps alpha for masking. Belongs in the same doc.
- **A green `repoos check` is not a native build.** When a task's acceptance criteria name `assembleDebug`, only a host with an Android SDK can prove it. Worth a short note in `docs/` on mobile verification limits so a future runner states the gap instead of inferring success from CI.
- **Pinned overrides block crash recovery.** With a human-pinned `codex + gpt-6-luna`, three consecutive crashes surfaced instead of swapping agents; that is correct policy but means an unstable provider costs a whole task. If this recurs, it is a Settings/allowlist conversation, not an agent workaround.
- **Long review dwells hide message-delivery problems.** Three days of `message_overdue` produced no useful signal to the board until a close-out repair ran. That is a server-level observation, not this task's; if it recurs, file it against message delivery.
- **Check flakes should be judged by reproduction.** The 255 exit and the two UI-smoke timeouts both failed to reproduce in isolation; the 09:21 WebKit perf failure did reproduce in the gate and was real work.

## Follow-ups

None recorded — no follow-up tasks were filed from this work.

Two review suggestions were left unfiled and still stand for whoever picks them up: an explicit `assembleDebug` run on a host with an Android SDK for final APK proof, and an optional post-regeneration opaque-PNG guard for the two iOS PNGs, shaped like macOS's `verify-dock-icon-transparency`.

<!-- repoos:generated-changes -->
## Changed files

- No changed files.
