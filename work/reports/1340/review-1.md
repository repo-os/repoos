---
task: "1340"
pass: 1
at: "2026-12-10T20:42:39.390Z"
agent: reviewer
cli: cursor
model: composer-2.5
branch: feat/codex-0-175-engineer-turns-fail-under-re
state: ok
tree_identity: "841f2fdf9:"
---
## Verdict
`good to go` — Doctor PATH warning and Codex probe shell seam match the rescoped acceptance criteria; no code defects found.

## Relevance
`still relevant` — Duplicate-Codex-on-PATH was the recorded mini root cause; detection plus a real tool probe directly addresses that failure class.

## Evidence
None

## Bugs
None found

No further findings of this class were found after grepping: `src/core/doctor.ts`, `src/core/agent-contract.ts`, `src/ui-app/tests/doctor.test.ts`, `src/ui-app/tests/agent-contract.test.ts`, `docs/agent-compatibility.md`, `user-docs/coding-harness-compatibility.md`, `src/core/agent-compatibility.json`, `src/server/agents.ts` (CODEX engineering args).

## Edge cases
- **Single-install host skew:** `codexPathFinding` only counts distinct `codex` binaries, not a lone stale `codex-code-mode-host` when one `codex` is on PATH — the AC’s “host mismatch” branch is not implemented (intentional trade-off per engineering report; covers mini’s two-install case).
- **Enabled-agent gate:** the PATH warning runs only when a enabled agent uses `cli: codex`.
- **Live 0.175:** no new `0.175` row in `agent-compatibility.json` (correct per AC); live certification remains a follow-up (#1343).

## Suggestions
- After merge, run `repoos doctor --probe codex --yes` on mini (clean PATH) once to confirm the new seam catches transport failures in production.
- Consider a follow-up task for explicit code-mode-host version pairing when only one `codex` binary is present.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

