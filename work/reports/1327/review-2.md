---
task: "1327"
pass: 2
at: "2026-12-10T08:14:29.615Z"
agent: reviewer
cli: cursor
model: composer-2.5
branch: feat/remote-mac-runners-cannot-capture-runnin
state: ok
tree_identity: "f7c2ca7fd:"
---
Repeated review classes: pass 1’s missing probe, unwired headless policy, and capture-failure UX are fixed in `src/core/mac-capture-probe.ts`, `src/commands/runner-engineer.ts`, `src/server/review.ts`, and `src/core/shot-command.ts`. The **unproven offscreen recipe** class remains: no in-repo JaiNotes or SwiftUI proof artifacts.

## Verdict
`needs some work` — Acceptance criterion 3 (JaiNotes Mac view plus proven SwiftUI offscreen render) is still unmet.

## Relevance
`still relevant` — Remote Mac evidence loops are real; this branch now adds probe, docs, review policy, and engineer messaging but not the required offscreen proof.

## Evidence
None

## Bugs
- **Class: unproven offscreen recipe** — `user-docs/mac-runner-evidence.md` documents SwiftUI/AppKit recipes only; the diff has no JaiNotes Mac view render, no committed SwiftUI test artifact, and `work/reports/1327/round-1.json` cites a local generic `Text` run outside the repo (acceptance 3).

No further findings of this class were found after grepping: `user-docs/mac-runner-evidence.md`, `docs/mac-runner-evidence-incident.md`, `work/reports/1327/`, diff `src/**`, `inputs/`, attachments paths.

## Edge cases
Pass-1 implementation gaps are addressed at HEAD `f7c2ca7` (engineer report at `164efd51` is stale). `capture-check` only targets remote-validation pool hosts; SSH preflight ≠ capture-helper permission (documented). Headless auto-rereview still needs `HEADLESS-RUNNER` in ## Evidence, not probe output. Review lock missing per landing checklist (environment). Task-file-only merge conflict on close-out.

## Suggestions
Split JaiNotes on-device proof into a human-held task, or add a minimal in-repo SwiftUI render test plus PNG fixture here. Optional: local macOS `doctor` probe beside SSH `capture-check`.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

