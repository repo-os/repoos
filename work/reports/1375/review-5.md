---
task: "1375"
pass: 5
at: "2026-12-17T15:24:05.973Z"
agent: reviewer
cli: opencode
model: opencode-go/deepseek-v4.1-flash
branch: feat/mobile-hub-server-list-status-shown-by-t
state: ok
tree_identity: "2824e1c4d:"
---
## Verdict
`needs some work` — EVIDENCE-GAP-ONLY: code matches the spec, but no capture or concrete manual visual check of the changed Hub screens exists.

## Relevance
`still relevant` — the three picker defects are still present on `main`; #1373 touched only launcher assets.

## Evidence
- Missing handoff capture of the Hub server picker showing status glyphs on avatars, scrollable rows, and the single Add server button (`shots: skipped`; no mobile capture target is configured, and no offscreen render is attached).
- Missing handoff capture of the Add server page showing the moved "Find servers on my tailnet" button.
- No concrete device/simulator visual check is recorded in the task or engineering report; engineer states no device was used. Held human task #1376 exists ("Not yet performed"), as the spec requested, but does not provide the evidence yet.

## Bugs
None found
No further findings of this class were found after grepping: mobile/src/App.vue, mobile/src/components/ServerListView.vue, mobile/src/components/AddServerView.vue, mobile/src/components/TailnetDiscoveryView.vue, mobile/src/style.css, mobile/src/types.ts, mobile/src/reachability.ts, mobile/src/fixture.ts, src/ui-app/tests/mobile-server-list.test.ts, src/ui-app/tests/mobile-hub-add-server-errors.test.ts, src/ui-app/tests/mobile-hub-picker-layout.test.ts, package.json, justfile.

## Edge cases
- Prior findings verified fixed: `statusLabel` returns "Unknown"; dead `discover` emit/listener removed from picker/App wiring; `.form-scroll .btn-ghost.block` width rule added; `.server-list` pins `min-height: 0`/`overflow-y: auto`/`flex: 1`; tests cover all four glyph states, accessible labels, and discovery hidden in edit mode.
- Engineering report source commit `2824e1c4` matches the reviewed implementation tree (later commits are reports/bookkeeping only).
- Code review confirms: list is a `flex: 1; min-height: 0; overflow-y: auto` child of `.server-list-view`/`.main-pane` with `.picker-actions` as sibling; single `hub-add-server` button; discovery emits `discover` → `startDiscovery` (same flow as before). Status mark extends 4px outside the 44px avatar within row padding, so `.server-card { overflow: hidden }` does not clip it.
- Device-only behavior (safe-area insets, WebView flex sizing, momentum scrolling) is unverified here and covered by held #1376.
- Status mark colour sits over `--panel-solid` border and coloured background; contrast of the 11px glyph was not visually checked.

## Suggestions (non-blocking)
- Add a `[[shot.targets]]` capture for the Hub app (fixtures `?fixture=many|add` exist) and attach picker/Add-page captures, or record the concrete device check under #1376 before sign-off.
- Remove now-dead `.reachability` CSS and its selector entry in `mobile-hub-picker-layout.test.ts`, since the third-line status text is gone.
- Consider returning from discovery to the Add server page (currently `backToPicker`) and preserving typed form values; this matches prior behavior.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

