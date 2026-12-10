---
task: "1327"
pass: 3
at: "2026-12-10T08:46:09.082Z"
agent: reviewer
cli: cursor
model: composer-2.5
branch: feat/remote-mac-runners-cannot-capture-runnin
state: ok
tree_identity: "0105644d8:"
---
## Verdict
`needs some work` — Acceptance criterion 3 still lacks the JaiNotes Mac offscreen proof; SwiftUI in-repo proof was added after pass 2.

## Relevance
`still relevant` — Remote Mac evidence loops are a real product gap; this branch adds probe, docs, headless review policy, and engineer messaging.

## Evidence
None

## Bugs
- **Class: unproven offscreen recipe** — `examples/mac-offscreen/` and `user-docs/mac-runner-evidence.md` prove SwiftUI only (`swiftui.png`); the spec still requires one JaiNotes Mac view render, and the guide states the example is not JaiNotes (AC 3; pass 2 partial fix).

No further findings of this class were found after grepping: `user-docs/mac-runner-evidence.md`, `examples/mac-offscreen/`, `docs/mac-runner-evidence-incident.md`, `work/reports/1327/`, diff `src/**`.

## Edge cases
Pass-1 probe/policy/UX gaps and pass-2’s missing SwiftUI artifact are fixed at `aae9d8a`. `capture-check` is SSH remote-validation hosts only (no local doctor). Probe permission/session ≠ capture-helper GUI domain (documented). Headless reconsideration needs `HEADLESS-RUNNER` in ## Evidence, not probe output. Task-file-only merge conflict on close-out per server checklist. Engineering report `0105644` predates the SwiftUI example commit.

## Suggestions
File a human-held task for JaiNotes offscreen proof on the mini (per the task Evidence blocker). Optional: local macOS probe via `repoos doctor`.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

