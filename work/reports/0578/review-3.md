---
task: "0578"
pass: 3
at: "2026-11-30T12:21:45.931Z"
agent: reviewer
cli: cursor
model: composer-2.5
branch: feat/wire-developer-id-code-signing-into-the-
state: ok
tree_identity: "8d4668d45:"
---
## Verdict
`needs some work` — configured `APPLE_TEAM_ID` secret is not visible to the notarization step after signing setup, regressing `main`.

## Relevance
`still relevant` — Optional Developer ID signing in release CI is still required; only secret propagation to notarization is wrong.

## Evidence
None

## Bugs
- **Class: config propagation** — `.github/workflows/macos-hub.yml`: the Notarize step no longer binds `APPLE_TEAM_ID` from secrets (removed vs `main`). The signing step writes `APPLE_TEAM_ID` to `$GITHUB_ENV` only when that secret is absent (`if [[ -z "${APPLE_TEAM_ID:-}" ]]`). When the repo has `MACOS_CERTIFICATE`, a matching `APPLE_TEAM_ID`, and Apple ID notarization credentials, configure validates the team but later steps never receive it, so notarization can fail as “incomplete credential set” despite a valid configuration.

No further findings of this class were found after grepping: `.github/workflows/macos-hub.yml`, `src/ui-app/tests/hub-workflows.test.ts`, `docs/macos-hub-release.md`.

## Edge cases
Pass‑1 **fallback handling** remains fixed (SIGNED‑branched summary; tests assert ad‑hoc vs signed copy). HEAD since pass‑2 (`8d4668d45`) adds only `work/reports/0578/review-2.md` — implementation unchanged. Certificate‑only and unsigned paths match acceptance criteria. Live `codesign`/`spctl` on a real identity is #1292. No new bare `node`/`npm`/`npx` in the diff. Landing checklist: task‑file‑only merge conflict; review lock absent (server fact).

## Suggestions
After a successful import, always export `APPLE_TEAM_ID` to `$GITHUB_ENV` (or restore the Notarize step `env` binding). Add a workflow assertion that the notarization step still receives `APPLE_TEAM_ID` when the signing step validates it.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

