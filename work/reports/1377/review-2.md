---
task: "1377"
pass: 2
at: "2026-12-18T14:11:22.229Z"
agent: reviewer
cli: opencode
model: opencode-go/deepseek-v4.1-flash
branch: feat/native-android-hub-redesign-compact-serv
state: ok
tree_identity: "6a26a66e8:"
---
## Verdict
`needs some work` — Premature "no servers" hint during discovery loading and wrong paste message when Clipboard API is missing.

## Relevance
`still relevant` — The shared Hub redesign matches the current `mobile/src/` structure and remains unlanded.

## Evidence
Current 19:02 (+08) captures cover all three screens across eight themes in light/dark; sampled Classic, Hypercolor, Solarized and Gen Z captures render correctly with theme tokens. Older 17:50 captures are stale pre-fix images (e.g. broken discovery body). Current `discover` captures show only the completed-results state, so the busy radar state has no visual capture.

## Bugs
- **Class: loading-state gating** — `mobile/src/components/TailnetDiscoveryView.vue`: the empty-tailnet hint (`No RepoOS servers answered from this server's tailnet.`) lacks a `!busy` guard, so while initial discovery runs (`busy`, `servers=[]`, empty message/error) it renders directly under the radar and "Looking for RepoOS servers…". The sibling `.discovery-footnote` ("Nothing left to add…") similarly lacks `!busy` and can show while refreshing an all-saved list. Gate both terminal-state messages on `!busy` and add a busy-state assertion.
- **Class: clipboard-availability fallback** — `mobile/src/components/AddServerView.vue`: `await navigator.clipboard?.readText()` maps an absent Clipboard API (`undefined`) into the falsy branch and tells the user "Clipboard is empty. Copy a server URL and try again." instead of "Clipboard access is unavailable." Check `navigator.clipboard?.readText` availability explicitly (and test the undefined-API path).

No further findings of this class were found after grepping: `mobile/src/components/*.vue`, `mobile/src/App.vue`, `mobile/src/app-state.ts`, `mobile/src/style.css`, `mobile/src/fixture.ts`, `mobile/src/tailnet.ts`, `src/ui-app/tests/mobile-*.test.ts`, including sibling loading-state branches and both clipboard fallback sides.

## Edge cases
- Engineering report is stale: source commit `5a83ac71e` / tree `e9ed41a`, while reviewed HEAD is `6a26a66e8` / tree `1ce0d9f`; no current-round report exists for the fixed tree.
- `?fixture=discover` now settles directly to `results`; there is no fixture state to render the busy radar for visual checks.
- Theme fixture requires both `?theme=` and `?appearance=`; it is DEV-only.
- Physical-device appearance, clipboard permission and reduced-motion behavior remain covered by held human task #1378.

## Suggestions
- Update `mobile-hub-picker-layout.test.ts` assertions for obsolete `.form-scroll .btn-ghost.block` / `.chevron` selectors to the new `.discovery-entry` / status selectors.
- Broaden the hard-coded-colour test beyond hex/rgb/hsl (it misses named colours and `stroke`/`fill`/`box-shadow`).
- Add a busy-state capture (`discovery=loading`) and reduce-motion capture for the radar; older 17:50 captures should not be read as current evidence.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

