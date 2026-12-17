---
task: "1375"
pass: 1
at: "2026-12-17T13:29:51.912Z"
agent: reviewer
cli: opencode
model: opencode-go/deepseek-v4.1-flash
branch: feat/mobile-hub-server-list-status-shown-by-t
state: ok
tree_identity: "36fcf70c0:"
---
## Verdict
`needs some work` — EVIDENCE-GAP-ONLY: no screenshot or manual visual check of the changed mobile screens exists.

## Relevance
`still relevant` — the three reported picker defects remain unaddressed elsewhere; #1373 covered only launcher assets.

## Evidence
- Missing handoff capture of the Hub server picker on Android/iOS showing status marks, scrollable rows, and the single Add server action.
- Missing handoff capture of the Add server page showing the moved "Find servers on my tailnet" button.
- No concrete device/simulator visual check recorded. Held human task #1376 records device QA as not yet performed.

## Bugs
None found
No further findings of this class were found after grepping: mobile/src/App.vue, mobile/src/components/AddServerView.vue, mobile/src/components/ServerListView.vue, mobile/src/style.css, mobile/src/components/TailnetDiscoveryView.vue, src/ui-app/tests/mobile-server-list.test.ts, src/ui-app/tests/mobile-hub-add-server-errors.test.ts

## Edge cases
- Real-device safe-area insets, WebView flex sizing and momentum scrolling were not visually checked; CSS has `flex: 1`, `min-height: 0` and `overflow-y: auto` on the list.
- Edit mode hides the discovery action as intended, but no test covers edit mode.
- Unknown status exposes "Server status: Status unknown"; awkward, not functionally wrong.

## Suggestions
Add a visual capture on a real device or simulator before sign-off, or rely on #1376 and update the verdict evidence. Extend tests to assert the four distinct status glyphs and that discovery is absent in edit mode.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

