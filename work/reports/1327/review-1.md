---
task: "1327"
pass: 1
at: "2026-12-10T07:43:09.174Z"
agent: reviewer
cli: cursor
model: composer-2.5
branch: feat/remote-mac-runners-cannot-capture-runnin
state: ok
tree_identity: "ede2bc01c:"
---
## Verdict
`needs some work` — Docs cover setup and incident only; capability probe, headless review policy, engineer-facing capture errors, and JaiNotes proof are absent.

## Relevance
`still relevant` — Remote Mac evidence loops are real; this branch does not yet deliver the RepoOS behavior the spec requires.

## Evidence
None

## Bugs
- **Class: missing capability probe** — No `repoos runners`/`doctor` (or equivalent) in `src/`; `user-docs/mac-runner-evidence.md` lists shell clues and states they are not a complete check (acceptance criterion 1).
- **Class: headless evidence policy unwired** — No change to `src/core/review-evidence-gaps.ts`, `src/server/review.ts`, or `user-docs/review-and-close-out.md`; generic two-round evidence repair still applies (criterion 4).
- **Class: capture failure UX missing** — `src/core/shot-command.ts`, `src/commands/shot.ts`, and remote runner messaging unchanged; engineers still lack an in-product “capture impossible” path (criterion 5).
- **Class: unproven offscreen recipe** — Criterion 3 requires JaiNotes Mac view plus SwiftUI proof in-repo; branch has a recipe only, and `work/reports/1327/round-1.json` cites generic local `Text`, not JaiNotes or AppKit artifacts.

No further findings of this class were found after grepping: `src/commands/runners*.ts`, `src/cli`, `src/core/review-evidence-gaps.ts`, `src/server/review.ts`, `src/core/shot-command.ts`, `src/commands/shot.ts`, `user-docs/review-and-close-out.md`, `docs/review-evidence-gaps.md`, diff-only files.

## Edge cases
HEAD `ede2bc0` is docs plus bookkeeping atop feature commit `164efd51`; engineer report `sourceSha` matches that feature tree. Landing preflight: task-file merge conflict on `work/1327-*.md` only (close-out heals). No `node`/`npm`/`npx` in the diff.

## Suggestions
Land setup/incident docs if you want incremental value, then extend scope (or split) for probe, headless flag on runners, review prompt/gap policy, and JaiNotes-held proof. Add an AppKit offscreen snippet beside SwiftUI in the guide.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

