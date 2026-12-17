---
task: "1375"
pass: 6
at: "2026-12-17T15:28:36.670Z"
agent: reviewer
cli: opencode
model: opencode-go/deepseek-v4.1-flash
branch: feat/mobile-hub-server-list-status-shown-by-t
state: ok
tree_identity: "2824e1c4d:"
---
Repeated review classes: earlier passes repeatedly flagged missing visual evidence for the changed Hub screens (now addressed by three labelled headless renders of the picker and Add server page), plus small class-level fixes for inert `.block` width scoping, missing `min-height: 0` pinning, dead `discover` wiring/listener, ambiguous "Unknown" label, and untested glyph/edit-mode boundaries — all verified fixed in the current tree. A human should weigh the recurring pattern of evidence arriving late rather than with the implementation.

## Verdict
`good to go` — code matches all four criteria; the picker and Add server renders now show the changed screens, with device QA tracked in held #1376.

## Relevance
`still relevant` — the three picker defects are still present on `main`; #1373 changed only launcher assets.

## Evidence
- `att_83fa3271…` (headless, 390x560, `?fixture=many`): three server rows, green check badge on each avatar, no third status line, rows unclipped, single bottom "Add server" button.
- `att_b1614eac…` (`?fixture=unreachable`): red X badge on the "offline" server icon, no status text, single Add server button.
- `att_4dc244b2…` (Add server page): "Find servers on my tailnet" button present inside the form, full width above Cancel/Save.
- Handoff recorded `shots: skipped`; the three renders above are attached in the task's Screenshots section and were inspected here.

## Bugs
None found
No further findings of this class were found after grepping: mobile/src/App.vue, mobile/src/components/ServerListView.vue, mobile/src/components/AddServerView.vue, mobile/src/components/TailnetDiscoveryView.vue, mobile/src/style.css, mobile/src/types.ts, mobile/src/fixture.ts, src/ui-app/tests/mobile-server-list.test.ts, src/ui-app/tests/mobile-hub-add-server-errors.test.ts, src/ui-app/tests/mobile-hub-picker-layout.test.ts, package.json, justfile.

## Edge cases
- Engineering report source commit `2824e1c4` matches the reviewed implementation tree (later commits are report/bookkeeping only).
- Device-only behavior (safe-area insets, Android/iOS WebView flex sizing, momentum scrolling) is unverified and tracked in held human task #1376.
- Merge with `main` warns only on this task's own `work/1375-*.md`, which close-out resolves from `main`.
- The `many` fixture has three servers, so the render fits without scrolling; the scroll contract is covered by the CSS test (`flex: 1`, `min-height: 0`, `overflow-y: auto`) rather than the capture.

## Suggestions (non-blocking)
- Remove the now-dead `.reachability`/`.reach-dot` CSS and its selector entry in `mobile-hub-picker-layout.test.ts`.
- Return from discovery to the Add server page (currently `backToPicker`) and preserve typed form values; this matches prior picker-origin behavior.
- Capture the list with more rows than fit, or note the scroll result in #1376, to make scroll/overlap visually evident.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

