---
task: "0578"
pass: 4
at: "2026-11-30T13:06:42.278Z"
agent: reviewer
cli: cursor
model: composer-2.5
branch: feat/wire-developer-id-code-signing-into-the-
state: ok
tree_identity: "40e1caac2:"
---
## Verdict
`good to go` — pass‑3 `APPLE_TEAM_ID` propagation is fixed; optional signing, validation, cleanup, and docs match the acceptance criteria.

## Relevance
`still relevant` — Release CI still needs optional Developer ID signing before #1292 can exercise real credentials.

## Evidence
None

## Bugs
None found

No further findings of this class were found after grepping: `.github/workflows/macos-hub.yml`, `src/ui-app/tests/hub-workflows.test.ts`, `docs/macos-hub-release.md`, `user-docs/macos-hub.md`, `macos/RepoOSHub.xcodeproj/project.pbxproj`.

## Edge cases
Pass‑1 **fallback handling** and pass‑3 **config propagation** are fixed on HEAD (`471c3e0`): unconditional `APPLE_TEAM_ID=$TEAM_FROM_IDENTITY` → `$GITHUB_ENV`, SIGNED‑branched skip summary, and tests locking both. Unsigned and certificate‑only paths match the spec; half‑config and notary‑without‑cert fail before Apple submission. Live `codesign`/`spctl` on a real identity remains #1292. No new bare `node`/`npm`/`npx` in the task diff. Server landing: only this task’s `work/0578-*.md` conflicts with `main`; close‑out heals it.

## Suggestions
Add `spctl --assess --type exec` on the signed `.app` in CI once #1292 has secrets (today only `codesign --verify --deep --strict` on the app). Consider restoring the runner’s keychain search list after `always()` cleanup on non‑ephemeral macOS runners.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

