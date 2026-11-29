---
task: "1301"
pass: 1
at: "2026-11-29T08:02:58.763Z"
agent: reviewer
cli: cursor
model: composer-2.5
branch: feat/mac-hub-version-card-with-build-date-and
state: ok
tree_identity: "3c4cbd167:"
---
## Verdict

`good to go` — Meets the acceptance criteria: version card, build metadata, quiet settings-open update check, sidebar/tab appearance toggle, tests, and docs; no native shot target (`shots: skipped`).

## Relevance

`still relevant` — Current Hub settings still scatter version/update copy and lack a one-click theme control; this consolidates that UX.

## Evidence

None

## Bugs

None found

No further findings of this class were found after grepping: `HubSettingsView.swift`, `HubUpdateCheck.swift`, `HubServerTabStrip.swift`, `ServerSidebarView.swift`, `HubAppAppearance.swift`, `Info.plist`, `project.pbxproj`, `.github/workflows/macos-hub.yml`, `HubUpdateCheckTests.swift`, `HubAppAppearanceTests.swift`, `user-docs/macos-hub.md`, branch diff for bare `node`/`npm`/`npx`.

## Edge cases

- In-memory update cache resets on relaunch; first Settings open may hit the network (by design). Failures stay on screen until retry because the reused settings window does not reset `@State` on reopen.
- `ISO8601DateFormatter` in `HubAppVersionInfo` uses default options (unlike `HealthCheckService`); CI/git `%cI` strings should still parse; exotic stamps fall back to “Unknown”.
- Server preflight: only `work/1301-*.md` conflicts with main (close-out takes main); HEAD is two docs-only commits past the engineering report SHA with unchanged macOS code.

## Suggestions

- Consider a small shared `HubAppearanceToggleButton` to dedupe the sidebar and tab-strip controls (cosmetic only).

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

