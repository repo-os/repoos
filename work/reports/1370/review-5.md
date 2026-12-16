---
task: "1370"
pass: 5
at: "2026-12-16T15:32:17.570Z"
agent: reviewer
cli: opencode
model: opencode-go/deepseek-v4.1-flash
branch: feat/move-a-repoos-project-to-another-host-do
state: ok
tree_identity: "fefcf3469:"
---
## Verdict
good to go — Pass-4 cleanup-exit defect is fixed; remaining items are pre-existing edge cases or hardening below the frozen bar.

## Relevance
still relevant — Moving a RepoOS project off an overloaded host still needs a scripted, reversible path and the guide covers it.

## Evidence
No UI capture applies (`shots: skipped` is correct for a CLI/docs diff). The round-3 report is stale (source `bd77dc8` vs reviewed HEAD `fefcf3469`), so its claims were not used; the pass-4 report matches the reviewed tree and its bug is fixed. Held human task #1372 exists on `main` with `hold: true`, `assigned_to: human`, `depends_on: ["1370"]` for the required two-host Tailscale rehearsal.

## Bugs
None found
No further findings of this class were found after grepping: `src/commands/move.ts`, `src/commands/service.ts`, `src/cli/index.ts`, `src/cli/help.ts`, `user-docs/moving-a-project.md`, `user-docs/cli.md`, `src/ui-app/tests/move-command.test.ts`.

## Edge cases
- Pass-4 fix verified: `buildIncompleteDestinationCleanupScript` now ignores stop/remove failures (`|| true`), always runs `rm -rf`, and the new test proves cleanup reaches removal when no service is installed.
- Earlier passes are fixed: configured state paths, `resolveServePort`, shell quoting with `--`, `REMOTE_PATH_PREFIX`, help usage, alias collision, `.env` 0600 via private dir, post-stop idle rechecks, truthful recovery reporting, destination preflight, rollback ordering.
- Pre-existing edge (not newly blocking): rollback still aborts if `repoos service stop` exits nonzero on a destination without an installed service, leaving the source stopped; rollback also fails if the destination path was removed.
- Pre-existing edge: a failed `git clone` has no cleanup branch; `.repoos-move-secret` can remain after rsync failure.
- Pinning `servePort` dirties destination `repoos.toml`; the guide tells the operator to commit it.
- The engineering report predates the final two commits; no current-round report describes the cleanup fix.

## Suggestions (non-blocking)
- Add a dispatcher-level test proving `repoos move prepare|rollback|check-idle` reach `cmdMove`.
- Link `moving-a-project.md` from the docs sidebar.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

