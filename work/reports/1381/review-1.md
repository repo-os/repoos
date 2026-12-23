---
task: "1381"
pass: 1
at: "2026-12-23T06:59:22.178Z"
agent: reviewer
cli: opencode
model: opencode-go/deepseek-v4.1-flash
branch: feat/secret-scan-fails-on-a-file-added-then-d
state: ok
tree_identity: "b96cb36556:"
---
## Verdict
good to go — `--full-history` fixes the merge-candidate add/delete lookup; regression tests cover clean pass and secret fail.

## Relevance
still relevant — `gitAddingCommitForPath` still lacks `--full-history` on main, and the preserved merge commit reproduces the default-simplification null lookup.

## Evidence
None — the only `src/ui-app` change is a test file; no user-visible UI was touched, so shots are not applicable.

## Bugs
None found

No further findings of this class were found after grepping: `readGitBlobBounded` callers (`readBranchIntroducedBlob`, `readStagedIndexBlob`, `readStagedPathBytes`, `scanBlobAllowlistAware`), both `git log --diff-filter=A` queries, `stepBranchArtifacts` wiring in `check.ts`/`check-plan.ts`, `repoos.toml`, and the sibling `cat-file blob` reader in `worktree-gc.ts`.

## Edge cases
- Confirmed on preserved merge commit `f477a3e6`: `git log --diff-filter=A` without `--full-history` returns no adding commit for the deleted path, while `--full-history` returns `690a619345`; the new tests exercise this shape.
- Submodule/gitlink entries are commit objects, so `cat-file blob` now fails closed as `scan-incomplete`, whereas `git show` printed a `Subproject commit` line. Fail-closed is consistent with the notes.
- Re-adding a deleted path after an earlier secret addition still selects only the newest adding commit (`-n 1`); pre-existing, not changed here.
- The landing checklist's only conflict is this task's own `work/1381-*.md`, resolved from main by close-out.

## Suggestions
- The new comment in `readGitBlobBounded` attributes the close-out failure to `git show`; the actual cause was default history simplification in `gitAddingCommitForPath`, fixed by `--full-history`. Correct the comment/report so future debugging does not chase the wrong layer.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

