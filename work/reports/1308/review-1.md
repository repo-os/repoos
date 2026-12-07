---
task: "1308"
pass: 1
at: "2026-12-04T00:01:16.832Z"
agent: reviewer
cli: cursor
model: composer-2.5
branch: feat/android-and-iphone-hub-use-the-three-hex
state: ok
tree_identity: "ff1d28659:"
---
## Verdict
`needs some work` — iPhone AppIcon and dev `icon.png` ship as RGBA PNGs; acceptance requires no transparency and main had opaque RGB.

## Relevance
`still relevant` — Android and iOS Hub launchers still need the #1306 three-hex cluster; this branch is the right scoped fix.

## Evidence
None

## Bugs
- **Class: opaque PNG encoding** — `mobile/scripts/generate-app-icons.swift` `writePNG` always uses `hasAlpha: true` / 4 channels, so regenerated `AppIcon-512@2x.png` and `mobile/resources/icon.png` are RGBA (`file`/`sips`) even though `icon(opaque: true)` fills the canvas; `main`’s AppIcon was RGB with `hasAlpha: no`, violating “iPhone icons have no transparency.”
No further findings of this class were found after grepping: `mobile/scripts/generate-app-icons.swift` (all `writePNG` call sites), committed `AppIcon-512@2x.png`, `mobile/resources/icon.png`, `macos/scripts/generate-app-icons.swift` (reference encoder).

## Edge cases
Reviewed at HEAD `ff1d286` (engineering report `36c319a`, docs-only delta). Scope holds: five Android densities + adaptive XML + round/legacy PNGs, palette `#EEF0F6`/`#0678B3`/`#6B3FC0`, 18% adaptive inset, SVG geometry matches macOS. Inner bars not readable at launcher/mdpi — disclosed, acceptable. `repoos check` does not run Gradle; debug APK claim is engineer-local only. Shots skipped — fine for asset-only work. Landing: task-file merge conflict on `work/1308-*.md` only (close-out per checklist).

## Suggestions
Thread an `opaque`/`hasAlpha` flag through `writePNG`, regenerate iOS assets, and spot-check output is RGB. Optionally add a small transparency check for mobile iOS icons (macOS already has `verify-dock-icon-transparency`).

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

