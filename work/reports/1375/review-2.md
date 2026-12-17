---
task: "1375"
pass: 2
at: "2026-12-17T14:17:06.415Z"
agent: reviewer
cli: opencode
model: opencode-go/deepseek-v4.1-flash
branch: feat/mobile-hub-server-list-status-shown-by-t
state: ok
tree_identity: "bfe469d0d:"
---
## Verdict
`good to go` — EVIDENCE-GAP-ONLY: code matches spec; no mobile captures, device QA deferred to held #1376.

## Relevance
`still relevant` — the three picker defects remain unaddressed elsewhere; #1373 covered only launcher assets.

## Evidence
- Missing handoff capture of the Hub server picker (status mark on server avatar, scrollable rows, single Add server button); shots were skipped because no mobile target is configured.
- Missing handoff capture of the Add server page showing the moved "Find servers on my tailnet" button.
- No manual device/simulator visual check recorded; held human task #1376 exists (assigned_to: human, hold: true) with "Not yet performed", as the task spec requested.

## Bugs
None found
No further findings of this class were found after grepping: mobile/src/App.vue, mobile/src/components/AddServerView.vue, mobile/src/components/ServerListView.vue, mobile/src/style.css, mobile/src/components/TailnetDiscoveryView.vue, mobile/src/components/AddServerView.vue, mobile/src/types.ts, mobile/src/app-state.ts, src/ui-app/tests/mobile-server-list.test.ts, src/ui-app/tests/mobile-hub-add-server-errors.test.ts, src/ui-app/tests/mobile-hub-picker-layout.test.ts, mobile/src/design-tokens/

## Edge cases
- Engineering report is stale: it names source commit `0871f33`, while HEAD is `bfe469d` (later commits fixed the "Status unknown" label and added glyph/edit-mode tests). Its rationale was not treated as evidence; no fresh current-round report exists.
- Device-only behavior (safe-area insets, Android/iOS WebView flex sizing, momentum scroll) was not verifiable here; covered by held #1376.
- Scroll fix relies on `.server-list { min-height: 0 }` plus existing `flex: 1; overflow-y: auto`; the JS test only checks container structure, not the CSS rule.
- Discovery stays hidden in the `edit` mode branch, though App.vue only mounts AddServerView in `add` mode today.

## Suggestions
- The new Add-page button uses `btn-ghost block`, but `.block` only has scoped rules under `.picker-actions` and `.discovery-actions`; on AddServerView the class is inert, so the button renders content-width and left-aligned. Add a form-scroll rule or drop `block`.
- Extend `mobile-hub-picker-layout.test.ts` to pin `min-height: 0` on `.server-list`.
- Check the picker and Add page on a device under #1376 and attach screenshots.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

