---
task: "1303"
pass: 1
at: "2026-11-29T13:47:49.209Z"
agent: reviewer
cli: cursor
model: composer-2.5
branch: feat/server-cleanup-must-not-stop-other-proje
state: ok
tree_identity: "805dac60f:"
---
## Verdict

`good to go` — cwd-based classification, registry PID shielding, and unknown-root fail-safe match the spec; regression tests cover the linked-CLI case.

## Relevance

`still relevant` — the bug (shared `dist/cli` path collapsing every serve onto one root) is real and not fixed elsewhere on `main`.

## Evidence

None

## Bugs

None found

No further findings of this class were found after grepping: `scanServeProcesses`, `parseServeScan`, `reapStrayServeProcesses`, `serve-reaper.ts` `processCwdAsync`, `listServerRegistryEntries`, `system-resources.test.ts`, `src/commands/restart.ts`

## Edge cases

- Live census always inserts `actualRoots` entries, so a detached **own-root** orphan whose cwd lookup fails is `foreign` (not `stray`) until `serve-reaper` or another path clears it—matches “cannot determine → leave alone.”
- `scanServeProcesses` strips Linux ` (deleted)` cwd suffixes but macOS `lsof` does not (unlike `serve-reaper.ts`); usually biases toward `stray`/reap when the dir is gone, not toward killing foreign live servers.
- Engineering report `sourceSha` `3b9ba693` predates doc commits; implementation code matches reviewed `805dac6`.
- Merge preflight: only `work/1303-*.md` conflicts with `main` (close-out resolves).

## Suggestions

- Optional follow-up: align macOS deleted-cwd normalization in `scanServeProcesses` with `serve-reaper.ts` for parity.
- `repoos restart --when-idle` health/PID wait unchanged (already sufficient per engineer; not re-verified in this pass).

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

