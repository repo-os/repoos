---
task: "1375"
pass: 4
at: "2026-12-17T15:20:18.102Z"
agent: reviewer
cli: opencode
model: opencode-go/deepseek-v4.1-flash
branch: feat/mobile-hub-server-list-status-shown-by-t
state: ok
tree_identity: "2824e1c4d:"
---
## Verdict
`needs some work` — EVIDENCE-GAP-ONLY: code matches spec, but no handoff capture or concrete manual visual check of the changed screens exists.

## Relevance
`still relevant` — the three picker defects are still present on `main`; #1373 touched only launcher assets.

## Evidence
- Missing handoff capture of the Hub server picker (status glyph on each avatar, scrollable rows, single Add server button). `shots: skipped`; no mobile capture target is configured.
- Missing handoff capture of the Add server page showing the moved "Find servers on my tailnet" button.
- No manual device/simulator visual check is recorded in the task or engineering report; the report explicitly states no Android/iOS device or simulator was used.

## Bugs
None found
No further findings of this class were found after grepping: mobile/src/App.vue, mobile/src/components/ServerListView.vue, mobile/src/components/AddServerView.vue, mobile/src/components/TailnetDiscoveryView.vue, mobile/src/style.css, mobile/src/app-state.ts, mobile/src/types.ts, mobile/src/fixture.ts, mobile/src/design-tokens/, src/ui-app/tests/mobile-server-list.test.ts, src/ui-app/tests/mobile-hub-add-server-errors.test.ts, src/ui-app/tests/mobile-hub-picker-layout.test.ts, package.json, justfile.

## Edge cases
- Prior findings verified fixed: unknown label is "Unknown", dead `discover` emit/listener removed, `.form-scroll .btn-ghost.block` width rule added, `min-height: 0` pinned, glyph/edit-mode tests added.
- Report source commit `2824e1c4` matches HEAD minus the report commit.
- Device-only behavior (safe-area insets, WebView flex sizing, momentum scrolling) remains unverified; browser fixtures (`?fixture=many|unreachable|add`) exist and could be captured.
- Tapping "Find servers on my tailnet" after typing in the Add form and then Back returns to the picker, discarding typed values; prior picker-origin behaviour was the same.
- Back from discovery returns to the picker rather than the Add page.
- Status icon colour (`--green`/`--shell-danger`) sits on `--btn-primary-bg`, a gradient in several themes; contrast was not visually checked.

## Suggestions
- Configure a `[[shot.targets]]` capture for the Hub app (or run it in a simulator) and attach picker + Add page captures, or record the concrete device visual check under held #1376 before sign-off.
- Consider returning from discovery to the Add page when launched there, and preserving typed form input.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

