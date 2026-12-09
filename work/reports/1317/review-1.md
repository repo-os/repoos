---
task: "1317"
pass: 1
at: "2026-12-09T09:48:07.476Z"
agent: reviewer
cli: cursor
model: composer-2.5
branch: feat/visible-ui-changes-can-skip-screenshots-
state: ok
tree_identity: "8b2beace8:"
---
## Verdict
`needs some work` — `taskUiVerificationMode` can label reviewer missions `missing` when handoff already has captures, contradicting the recorded skip reason.

## Relevance
`still relevant` — The visible-change vs no-UI distinction and reviewer evidence guidance address a real non-web capture gap; only the mode selection needs tightening.

## Evidence
None

## Bugs
- **Class: plan-skip reason conflation** — `src/server/ui-handoff-gate.ts` (`taskUiVerificationMode`): any `planAutoCapture` `{ reason }` outcome combined with `isLikelyVisibleUiChange` yields `missing`, including `N shot(s) already captured — an engineer-made capture pre-empts…` (`shot-capture.ts`). The reviewer prompt then forbids `good to go` for missing screenshots while the drawer has shots — wrong for the main success path this task targets.

No further findings of this class were found after grepping: `taskUiVerificationMode`, `isLikelyVisibleUiChange`, `"reason" in plan` in `ui-handoff-gate.ts` and `shot-capture.ts`, `uiVerificationEvidenceSection` in `review.ts`, and `ui-handoff-verification.test.ts` (no `missing`/pre-empt regression).

## Edge cases
Narrow `missing` to the `visible change, no screenshots` reason (or equivalent helper), not every skip reason. Engineering report `sourceSha` (`31d118`) lags reviewed HEAD (`8b2beac`); rationale still matches the diff. Server landing WARN on this task file is close-out bookkeeping only.

## Suggestions
Add a `taskUiVerificationMode` test: visible native diff + stored shots → not `missing`. Extend the `UiVerificationMode` JSDoc with `missing`. No new bare `node`/`npm`/`npx` in the diff.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

