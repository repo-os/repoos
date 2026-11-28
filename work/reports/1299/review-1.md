---
task: "1299"
pass: 1
at: "2026-11-28T17:43:51.700Z"
agent: reviewer
cli: cursor
model: composer-2.5
branch: feat/repoos-servers-show-running-inactive-and
state: ok
tree_identity: "751530f3f:"
---
## Verdict

`needs some work` — CLI grouping and registry isolation look right, but there are no automated tests for Running/Inactive/Stale despite the acceptance criteria.

## Relevance

`still relevant` — The three-group presentation and registry test isolation address the reported `repoos servers` / `repoos-sop-*` leak problem and nothing on `main` supersedes it.

## Evidence

None

## Bugs

- **Class: missing acceptance test coverage** — `src/ui-app/tests/servers-command.test.ts` never exercises the new local text path (`Running` / `Inactive` / stale summary), root dedup, missing-root filter, or `--json` staying registry-only. `ServersCommandDeps` adds `listServices` / `getServiceStatus` seams but no test uses them; the task spec requires tests for each group.

No further findings of this class were found after grepping: `src/commands/servers.ts`, `src/ui-app/tests/servers-command.test.ts`, `src/ui-app/tests/server-registry.test.ts`, `user-docs/cli.md`, `package.json` scripts, diff for bare `node`/`npm`/`npx`.

## Edge cases

- `runningRoots` and `service.root` must match exactly; symlink vs canonical paths could duplicate or mis-group (unchanged risk).
- `repoos servers --prune` still uses the legacy list that prints invalid registry rows at full weight (not in spec; pre-existing).
- Reviewed HEAD `751530f` vs engineering report source `05628e09` — bookkeeping only.

## Suggestions

Add focused `cmdServers` tests via injected deps: one case per group, overlap root → inactive only once, absent root omitted, `--json` output unchanged. Optional: `None.` under empty Running. Landing task-file conflict is WARN-only; close-out takes `main`'s copy.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

