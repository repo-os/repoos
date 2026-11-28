---
task: "1299"
pass: 7
at: "2026-11-28T22:03:17.366Z"
agent: reviewer
cli: cursor
model: composer-2.5
branch: feat/repoos-servers-show-running-inactive-and
state: ok
tree_identity: "633b06f03:"
---
## Verdict

`good to go` — Pass-1 test gap is fixed; grouping, JSON contract, registry isolation, and docs match the acceptance criteria.

## Relevance

`still relevant` — Local `repoos servers` still omits stopped installs and overweight stale rows; nothing on `main` replaces this behavior.

## Evidence

None

## Bugs

None found

No further findings of this class were found after grepping: `src/commands/servers.ts`, `src/ui-app/tests/servers-command.test.ts`, `src/ui-app/tests/server-owned-preview.test.ts`, `src/core/server-registry.ts`, `src/core/service-manager.ts`, `src/core/tailnet-servers.ts`, `user-docs/cli.md`, branch diff for bare `node`/`npm`/`npx`.

## Edge cases

- Pass-1 **missing acceptance test coverage** is fixed: `servers-command.test.ts` exercises Running/Inactive/stale summary, root dedup, vanished root, and `--json` omitting inactive rows.
- Same root with a stale registry file and an installed stopped service: named output is Inactive only; stale line is a count (may include that file) — consistent with treating stale as registry cleanup.
- Live `getServiceStatus` = `running` but no valid registry row: omitted from Inactive (by design); only appears under Running if registered.
- `canonicalRegistryRoot` mismatch between `services.json` and registry paths could duplicate or mis-group (pre-existing symlink risk).
- `--prune` text path still uses the legacy per-row list for stale entries (out of scope).
- Reviewed HEAD `527fb3e` vs round-1 engineering report `05628e09` — later commits add tests and report bookkeeping.

## Suggestions

Optional dedicated test that `getServiceStatus` returning `running` skips Inactive even without a registry row. Landing task-file-only merge conflict per server preflight.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

