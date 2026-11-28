---
task: "1298"
pass: 1
at: "2026-11-28T05:37:48.213Z"
agent: reviewer
cli: cursor
model: composer-2.5
branch: feat/repoos-upgrade-must-not-delete-repoos-st
state: ok
tree_identity: "9c0b43c6b:"
---
## Verdict
`good to go` — Legacy migration and `swapInstall` match the spec; tests and docs cover the contract; no code defects found.

## Relevance
`still relevant` — The whole-directory swap still deletes shared `~/.repoos` state on legacy layouts; this branch fixes that real failure mode.

## Evidence
None

## Bugs
None found

No further findings of this class were found after grepping: `src/commands/upgrade.ts` (legacy vs `swapInstall`, `finally` cleanup, `regenerateLauncher`, download-before-swap), `src/ui-app/tests/upgrade.test.ts`, `install.sh` `PAYLOAD_NAMES`, `user-docs/getting-started.md`; no new bare `node`/`npm`/`npx` spawns in the diff.

## Edge cases
- Legacy test exercises payload pruning and `install.sh` parity, not `cmdUpgrade` end-to-end (no network/mock)—aligned with task notes but shy of a full simulated upgrade.
- `isLegacyStateInstall` uses string equality on `installRoot()` vs `join(home, ".repoos")` without `realpath`; unusual symlinked HOME could mis-detect.
- Interrupted legacy run after `renameSync(staged, root)` can leave duplicate program trees in `~/.repoos` until cleanup finishes or is retried; state should still remain.
- Pre-existing `~/.local/share/repoos` aborts migration by design.

## Suggestions
None

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

