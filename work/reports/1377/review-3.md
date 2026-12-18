---
task: "1377"
pass: 3
at: "2026-12-18T15:00:14.296Z"
agent: reviewer
cli: opencode
model: opencode-go/deepseek-v4.1-flash
branch: feat/native-android-hub-redesign-compact-serv
state: ok
tree_identity: "6a26a66e8:"
---
## Verdict
`needs some work` — Both open findings from review pass 2 (loading-state gating, clipboard availability fallback) remain unfixed at HEAD.

## Relevance
`still relevant` — The shared mobile Hub redesign is still needed and fits the current `mobile/src/` structure.

## Evidence
Current 19:02 capture set covers all three screens across themes and appearances; sampled captures render correctly (compact list with summary, status icons + labels, radar view). Older 15:01/17:49 duplicates remain attached and are stale/pre-fix (e.g. "Find servers · Classic light" shows the old "Refreshing results…" empty body). Round-2 report source tree `1ce0d9f` matches the implementation tree at `6a26a66e8`; HEAD adds only review/bookkeeping files.

## Bugs
- **Class: loading-state gating** — `mobile/src/components/TailnetDiscoveryView.vue` (lines ~137–140, ~162): the empty-tailnet hint and `.discovery-footnote` still lack `!busy` guards. During initial `busy` discovery with no results, "No RepoOS servers answered from this server's tailnet." renders beside "Looking for RepoOS servers…"; while refreshing an all-saved list, "Nothing left to add…" renders beside the radar. Both are the review-2 instances, unfixed.
- **Class: clipboard-availability fallback** — `mobile/src/components/AddServerView.vue` (line 29): `await navigator.clipboard?.readText()` maps an absent Clipboard API to `undefined`, so the falsy branch reports "Clipboard is empty." instead of "Clipboard access is unavailable." The `catch` covers rejection but not API absence; no test covers the undefined-API side (review-2 instance, unfixed).

No further findings of this class were found after grepping: `mobile/src/components/*.vue`, `mobile/src/App.vue`, `mobile/src/app-state.ts`, `mobile/src/style.css`, `src/ui-app/tests/mobile-*.test.ts`, both clipboard fallback sides, and sibling loading/empty branches.

## Edge cases
- `addSelectedDiscovered` sets `status: "loading"` while retaining any previous `message`, which the view renders beside the busy radar; low impact but same ungated-message pattern.
- Reduced-motion and device clipboard/motion behavior are left to held human task #1378.
- `readHubThemeFixture` requires both `?theme=` and `?appearance=`.

## Suggestions
- Broaden the hard-coded-colour test beyond hex/rgb/hsl: it misses named colours and `stroke`/`fill`/`box-shadow` (e.g. `background: red` would pass).
- Add tests asserting the busy-state hints/footnote are absent and the undefined-clipboard message.
- Capture a busy-radar state (`discovery=loading` is not currently selectable) and remove the stale 15:01/17:49 duplicates.
- Update obsolete selector assertions in `mobile-hub-picker-layout.test.ts` if not already done.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

