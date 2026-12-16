---
task: "1370"
pass: 3
at: "2026-12-16T13:54:14.116Z"
agent: reviewer
cli: opencode
model: opencode-go/deepseek-v4.1-flash
branch: feat/move-a-repoos-project-to-another-host-do
state: ok
tree_identity: "bd77dc8d7:"
---
## Verdict
needs some work — `repoos move` is shadowed by the existing `move`→`mv` alias, so the CLI never runs `cmdMove`.

## Relevance
still relevant — moving off the overloaded Mac still needs a safe scripted path and rollback.

## Evidence
None

## Bugs
- **Class: CLI dispatcher alias collision** — `src/cli/index.ts` still has `case "mv": case "move":` (~line 234) before the new `case "move": void cmdMove(rest)` (~line 318), so the second case is unreachable. Every real `repoos move prepare|rollback <dest>` call is routed to `cmdMv` (`prepare` treated as a task id), and the remote `repoos move check-idle` guard used by rollback prints `repoos mv` usage and exits 1. `src/cli/help.ts` `ALIASES` still maps `move: "mv"` (~line 525), so `repoos move --help` / `commandUsage("move")` resolve to `mv` while `GROUPS` advertises the new `move` command. The tests import `cmdMove` directly and never exercise the dispatcher, which is why the gate stayed green. Fix the collision (dispatch `prepare`/`rollback`/`check-idle` to `cmdMove` and retire the stale alias, or rename), update `ALIASES`, and add a dispatcher-level or `canonicalCommand("move")` test.

No further findings of this class were found after grepping: `src/cli/index.ts`, `src/cli/help.ts`, `src/commands/tasks.ts`, `src/commands/move.ts`, `user-docs/cli.md`, `src/ui-app/tests/move-command.test.ts`.

## Edge cases
- Round-2 findings are fixed (rsync mode via private dir + chmod, recovery reporting, post-stop idle recheck and rollback ordering, `repoos`/disk preflight, docs). Held human task #1372 exists with `hold: true`, `assigned_to: human`, `depends_on: ["1370"]`, and a rehearsal guide.
- Prepare leaves the destination clone/`.env` behind on any post-clone failure (including post-stop guard refusal); retry then fails `test ! -e`, requiring manual cleanup.
- Rollback stops the destination before confirming the source service exists; pinning `servePort` leaves destination `repoos.toml` dirty without telling the operator to commit it.
- A failed `.env` rsync leaves the private `.repoos-move-secret` directory on the destination uncleaned.

## Suggestions
- Add a dispatcher-level test proving `repoos move prepare`, `rollback` and `check-idle` reach `cmdMove`.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

