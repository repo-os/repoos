---
task: "1370"
pass: 4
at: "2026-12-16T14:34:39.435Z"
agent: reviewer
cli: opencode
model: opencode-go/deepseek-v4.1-flash
branch: feat/move-a-repoos-project-to-another-host-do
state: ok
tree_identity: "d3b9ec686:"
---
## Verdict
needs some work — incomplete-destination cleanup misreads `repoos service status` exit code, so partial copies (and their 0600 `.env`) remain on the destination.

## Relevance
still relevant — moving off the overloaded Mac still needs a safe scripted path and rollback; nothing on main supersedes this.

## Evidence
No UI capture applies (`shots: skipped` is correct for a CLI/docs diff). Real two-host Tailscale rehearsal is still pending under held human task #1372 (`hold: true`, `assigned_to: human`, `depends_on: ["1370"]`), which is acceptable per the spec's held-human allowance. The attached engineering report is stale (source `bd77dc8` vs reviewed HEAD `d3b9ec686`); no current-round report exists.

## Bugs
- **Class: service-install probe contract** — `src/commands/move.ts` `removeIncompleteDestination()` guards stop/remove with `if repoos service status >/dev/null 2>&1`, assuming a zero exit means a service is installed. `cmdService` `status` prints “No background service installed” and returns without setting `exitCode`, so it exits 0 when nothing is installed. The subsequent `repoos service stop ... || exit 1` then exits 1 and aborts the remote shell before `rm -rf -- <remotePath>`. The helper therefore fails and leaves the partial checkout (and possibly `.repoos-move-secret/.env`) behind on every pre-install failure path that calls it: secret `mkdir`/rsync failure, `chmod`/`mv` finalize failure, missing source service, source-stop failure, post-stop idle-guard refusal, runtime-state copy failure, and build failure before `service install`. This contradicts the success message “Incomplete destination removed” and the guide's promise that retry can reuse the same path — retry then fails `test ! -e`. Detect installation by `repoos service status` output (or simply attempt stop/remove and ignore “No service found”), and don't abort the cleanup before `rm -rf`. The test “removes a newly cloned destination when the private env transfer fails” hides this by mocking every `spawnSync` as status 0; it should simulate the real no-service exit codes.
No further findings of this class were found after grepping: `src/commands/move.ts`, `src/commands/service.ts`, `src/cli/index.ts`, `src/cli/help.ts`, `src/core/service-manager.ts`, `user-docs/moving-a-project.md`, `user-docs/cli.md`, `src/ui-app/tests/move-command.test.ts`.

## Edge cases
- Pass-3 alias collision is fixed: `case "move"` dispatches to `cmdMove`, `ALIASES` no longer maps `move`→`mv`, and help test updated.
- Rollback `cd <dest> && repoos service stop` also relies on stop exiting 0; a destination with no installed service (or removed path) aborts rollback without starting the source, leaving both hosts down.
- A failed `git clone` itself has no cleanup branch; a leftover directory blocks retry via `test ! -e`.
- Pinning `servePort` dirties the destination `repoos.toml`; the guide tells the operator to commit it.

## Suggestions
Add a dispatcher-level test proving `repoos move prepare|rollback|check-idle` reach `cmdMove`, and link `moving-a-project.md` from the docs sidebar.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

