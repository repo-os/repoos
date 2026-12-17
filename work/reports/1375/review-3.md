---
task: "1375"
pass: 3
at: "2026-12-17T14:47:44.702Z"
agent: reviewer
cli: opencode
model: opencode-go/deepseek-v4.1-flash
branch: feat/mobile-hub-server-list-status-shown-by-t
state: ok
tree_identity: "a459af9d8:"
---
## Verdict
`good to go` — EVIDENCE-GAP-ONLY: code matches all four criteria; no mobile captures or device visual check exist.

## Relevance
`still relevant` — the three picker defects remain unaddressed elsewhere; #1373 touched only launcher assets.

## Evidence
- Missing handoff capture of the Hub server picker showing status icons on avatars, scrollable rows, and the single Add server button (shots skipped; no mobile capture target configured).
- Missing handoff capture of the Add server page showing the moved "Find servers on my tailnet" button.
- No concrete device/simulator visual check recorded; held human task for device QA is not in this worktree and was not performed by the engineer.

## Bugs
None found
No further findings of this class were found after grepping: mobile/src/App.vue, mobile/src/components/ServerListView.vue, mobile/src/components/AddServerView.vue, mobile/src/components/TailnetDiscoveryView.vue, mobile/src/style.css, mobile/src/app-state.ts, mobile/src/types.ts, src/ui-app/tests/mobile-server-list.test.ts, src/ui-app/tests/mobile-hub-add-server-errors.test.ts, src/ui-app/tests/mobile-hub-picker-layout.test.ts, package.json, justfile.

## Edge cases
- Engineering report is stale: it names source commit `0871f33`, while HEAD is `a459af9`; later commits fixed the "Status unknown" label, added `min-height: 0`, the `.form-scroll .btn-ghost.block` width rule, and layout/glyph tests. The report stale claim is noted; prior review-2 findings and suggestions are verified fixed.
- Device-only behavior (safe-area insets, Android/iOS WebView flex sizing, momentum scrolling) remains unverified here.
- Pressing Back from discovery still returns to the picker rather than the Add server page; this matches the prior picker-origin behavior ("same behaviour as today").
- `statusLabel` returns "Unknown" when reachability has no entry (e.g. before refresh); neutral glyph and label render sensibly.

## Suggestions
- Remove the now-dead `discover` emit declaration in `ServerListView.vue` and its `@discover="startDiscovery"` listener in `App.vue`.
- Attach picker and Add-page captures from the held human device task before sign-off, or update the evidence note.
- Consider whether Back from discovery should return to the Add server page in a follow-up.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

