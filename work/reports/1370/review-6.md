---
task: "1370"
pass: 6
at: "2026-12-16T15:50:55.761Z"
agent: reviewer
cli: opencode
model: opencode-go/deepseek-v4.1-flash
branch: feat/move-a-repoos-project-to-another-host-do
state: ok
tree_identity: "fefcf3469:"
---
Repeated review classes: Earlier passes kept finding defects in the move command's failure/cleanup paths (service-install probe contract, incomplete-destination teardown, recovery error reporting), platform/remote execution (macOS rsync mode, non-interactive SSH PATH, shell quoting), state/port snapshotting, task-idle guard ordering, rollback ordering, and CLI dispatcher alias collisions. All are fixed in the reviewed tree: `buildIncompleteDestinationCleanupScript` ignores stop/remove failures and always removes the destination, rollback checks the source service before stopping the destination, state paths/port pinning/quoting/PATH are fixed, the alias collision is removed, and tests cover each fix. The recurring pattern — cleanup and failure ordering in a cross-host destructive-ish workflow — is worth a human look, though code is unchanged since pass 5 and this round only adds reports.

## Verdict
good to go — Pass-4 cleanup defect is fixed, tree matches pass-5 code, and remaining items are non-blocking edge cases.

## Relevance
still relevant — Moving a RepoOS project off an overloaded host still needs this scripted, reversible path and guide; nothing on main supersedes it.

## Evidence
No UI capture applies (`shots: skipped` is correct for a CLI/docs diff). Engineering report source tree `9857ffdc` differs from HEAD only in `work/reports/1370/round-4.json`, so its claims match the reviewed code. Required two-host Tailscale rehearsal is covered by held human task #1372 per earlier passes.

## Bugs
None found
No further findings of this class were found after grepping: `src/commands/move.ts`, `src/commands/service.ts`, `src/cli/index.ts`, `src/cli/help.ts`, `src/core/config.ts`, `src/core/service-manager.ts`, `src/core/tailnet-servers.ts`, `user-docs/moving-a-project.md`, `user-docs/cli.md`, `src/ui-app/tests/move-command.test.ts`, `src/ui-app/tests/cli-help-doctor.test.ts`.

## Edge cases
- Pass-4 fix verified: cleanup runs `rm -rf` even when no service is installed and stop/remove fail; new test proves it.
- Rollback still aborts without starting the source if `repoos service stop` exits nonzero on a destination with no installed service or removed path (pre-existing edge, source service existence is now checked first).
- Pinning `servePort` dirties destination `repoos.toml`; guide tells the operator to commit it.
- A failed `git clone` has no cleanup branch, so a partial directory can block retry via `test ! -e` (pre-existing edge).
- Destructive preparation guards were re-checked: source checkout is never deleted, and cleanup targets only the destination path confirmed absent in preflight.

## Suggestions (non-blocking)
- Add a dispatcher-level test proving `repoos move prepare|rollback|check-idle` reach `cmdMove`, not just `commandUsage`.
- Link `moving-a-project.md` from the docs sidebar.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

