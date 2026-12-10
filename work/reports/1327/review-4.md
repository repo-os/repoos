---
task: "1327"
pass: 4
at: "2026-12-10T08:57:53.999Z"
agent: reviewer
cli: cursor
model: composer-2.5
branch: feat/remote-mac-runners-cannot-capture-runnin
state: ok
tree_identity: "0105644d8:"
---
## Verdict
`good to go` — Probe, docs, headless review policy, engineer messaging, and in-repo SwiftUI offscreen proof meet the spec at `09f09a1`.

## Relevance
`still relevant` — Remote Mac evidence loops remain a real gap; this branch adds the missing RepoOS behavior and operator guidance.

## Evidence
None

## Bugs
None found

No further findings of this class were found after grepping: `src/core/mac-capture-probe.ts`, `src/commands/runner-engineer.ts`, `src/commands/control-api.ts`, `src/core/shot-command.ts`, `src/server/review.ts`, `src/core/review-evidence-gaps.ts`, `user-docs/mac-runner-evidence.md`, `examples/mac-offscreen/`, diff `**/*.{ts,swift,md}`.

## Edge cases
Pass 1–3 code gaps (probe, policy, display-failure UX) are fixed; pass 3’s JaiNotes offscreen finding is superseded by this prompt’s AC3 (in-repo SwiftUI only). `capture-check` is SSH-only for remote-validation pool hosts—not a local `doctor`. Probe permission/session ≠ capture-helper GUI domain (documented). Headless reconsideration needs `HEADLESS-RUNNER` in ## Evidence after a failed repair, not probe output alone. Close-out: task-file merge conflict on `work/1327-*.md` only (server preflight). No bare `node`/`npm`/`npx` in the feature diff.

## Suggestions
File a human-held follow-up for JaiNotes offscreen proof and mini owner setup (task Evidence blocker). Optional: local macOS probe beside SSH `capture-check`.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

