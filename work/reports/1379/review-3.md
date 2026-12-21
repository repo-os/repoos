---
task: "1379"
pass: 3
at: "2026-12-21T21:15:41.018Z"
agent: reviewer
cli: opencode
model: opencode-go/deepseek-v4.1-flash
branch: feat/hub-android-polish-clearer-tailnet-messa
state: ok
tree_identity: "14a75ce4d:"
---
## Verdict
needs some work — offline/certificate Save anyway missing, paste button breaks 48dp target, emulator evidence missing.

## Relevance
still relevant — the first-run dead end, ambiguous placeholders, fault-like tailnet wording and plain theme picker are still present on main.

## Evidence
No handoff captures (`shots: skipped`). Round 3 explicitly records no fresh APK/emulator check after the round-two fixes; the earlier emulator pass covered only the empty state and Settings. Add-server failure/Save anyway, disabled Find, discovery messages and swatches/switch in light and dark lack a concrete visual check. Report source `14a75ce` (tree `fb8ead4`) matches the reviewed implementation; HEAD adds only round-3 report bookkeeping.

## Bugs
- **Class: reachability failure classification** — `mobile/src/reachability.ts`: generic fetch rejection (WebView `TypeError: Failed to fetch`, which covers an offline server, DNS/connection failure and TLS certificate failure) returns `saveAnywayAvailable: false` and the same "Check the address and your connection" copy. A temporarily offline server still gets no Save anyway option, and certificate failures get no certificate-specific reason — both explicit acceptance criteria. Also `res.status === 502 || res.status === 503` excludes 504 Gateway Timeout, and the fallback labels HTTP 500 "isn't a RepoOS server" rather than a server error; neither offers Save anyway. Offer Save anyway for unclassified reachability failures with honest "couldn't verify" wording (or native SSL error detail), and classify 504 as temporary and 500 as a server error. `mobile/src/tailnet.ts` repeats the 502/503-only check for its temporary-unavailable copy (message-only).
- **Class: touch-target sizing** — `mobile/src/style.css` `.paste-url` gets appended `min-height: 48px` while keeping `width: 40px; height: 40px; top: 5px`: computed height becomes 48px inside a ~47px input (overflows bottom) and the target is still only 40dp wide. Size it 48×48 and adjust input/top spacing.
No further findings of this class were found after grepping: all `validateServer` return branches, `maySaveServerForCheck`/`addServer`/`submitAdd` callers, `tailnet.ts` message branches, `TailnetDiscoveryView` fallbacks, `style.css` button/switch/swatch rules and mobile tests.

## Edge cases
`fetchTailnetServers`'s early `!serverBase` message still lacks the server name and next step (carried from pass 2). Back stays enabled during `submitAdd`; navigating to Settings while a check runs lets its completion jump the route back to picker. Empty picker still renders `.picker-actions` padding/border with no button.

## Suggestions
Remove the unused `discover` emit/`@discover` on `ServerListView.vue`; add a component test for the Save anyway button; capture the changed screens on the emulator in light and dark.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

