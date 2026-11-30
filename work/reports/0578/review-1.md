---
task: "0578"
pass: 1
at: "2026-11-30T11:03:19.287Z"
agent: reviewer
cli: cursor
model: composer-2.5
branch: feat/wire-developer-id-code-signing-into-the-
state: ok
tree_identity: "aedd41221:"
---
## Verdict
`needs some work` — the no-notarization job summary mislabels ad-hoc releases as Developer ID–signed.

## Relevance
`still relevant` — Developer ID signing in CI is still required; this branch implements the right shape.

## Evidence
None

## Bugs
- **Class: fallback handling** — `.github/workflows/macos-hub.yml` (Notarize step): when every notarization secret is absent it always writes “The DMG was signed with Developer ID when a certificate was available…”, including the ad-hoc path (`signed=false`). That contradicts “publish exactly as today” and misstates the artifact; `src/ui-app/tests/hub-workflows.test.ts` asserts the same static string, so the wrong copy is locked in.

No further findings of this class were found after grepping: `.github/workflows/macos-hub.yml`, `src/ui-app/tests/hub-workflows.test.ts`, `docs/macos-hub-release.md`, `user-docs/macos-hub.md`.

## Edge cases
No live `codesign`/`spctl` run here (#1292). `docs/macos-hub-release.md` checklist still says **Not notarized** while the workflow uses **Notarized:** no.

## Suggestions
Branch the skip summary on `steps.signing.outputs.signed` (ad-hoc vs signed-but-not-notarized) and update the test plus release checklist wording accordingly.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

