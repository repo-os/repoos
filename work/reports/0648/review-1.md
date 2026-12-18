---
task: "0648"
pass: 1
at: "2026-12-18T10:51:06.837Z"
agent: reviewer
cli: cursor
model: composer-2.5
branch: feat/pin-cheap-models-on-the-certify-flow-to-
state: ok
tree_identity: "e41602250:"
---
## Verdict
`good to go` — Pins, CLI output, manifest text, docs, and fixture-matrix tests match the acceptance criteria; no code defects found.

## Relevance
`still relevant` — Probes still make live calls on harness defaults today; this branch adds the cheap pins and wiring the spec asked for.

## Evidence
None (tests/docs-only; `shots: skipped` is appropriate). Engineering report `sourceSha` `347b468` is one bookkeeping commit behind reviewed HEAD `e416022`; diff matches the report’s described behavior.

## Bugs
None found

No further findings of this class were found after grepping: `src/core/agent-contract.ts` (`DEFAULT_PROBE_MODELS`, `resolveProbeModel`, `modelArgs` / `modelAfterSubcommand`, `withProbeModelArgs`, run/resume/cancel spawn paths), `src/commands/certify.ts` and `doctor.ts` (`--model` / JSON), `src/ui-app/tests/agent-contract.test.ts` (`PROBE_MODEL_CASES`, `makeModelFixture`), `docs/agent-compatibility.md`, `user-docs/coding-harness-compatibility.md`, diff hunks for bare `node`/`npm`/`npx` (only test-fixture shebangs/comments).

## Edge cases
- Account-specific pins (Copilot Auto, Kiro `auto`, provider-qualified OpenCode/pi ids) may fail on some installs; docs cover `--model` / `--model default`.
- Crush correctly stays unpinned (documented harness default).
- Live probe cost/token use was not re-run here (engineer did not claim live certification).

## Suggestions
- Optional fixture case for `--model default` asserting empty `modelArgs` while `result.model` is null.
- `ANTIGRAVITY_CONTRACT.modelArgs` could mirror the `model !== "default"` guard other harnesses use (behavior already correct via `resolveProbeModel`).

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

