---
task: "1338"
pass: 1
at: "2026-12-10T06:06:50.676Z"
agent: reviewer
cli: cursor
model: composer-2.5
branch: feat/review-task-card-shows-stale-contradicto
state: ok
tree_identity: "00a68c5aa:763a265f02"
---
## Verdict
`good to go` — Handoff status is re-fetched on the SSE paths that left a stale `running` snapshot, and the card suppresses stale-evidence UI while checks run; evidence matches.

## Relevance
`still relevant` — The board still hydrated handoff from a cache that terminal events did not invalidate; nothing else on `main` replaces this fix.

## Evidence
None

## Bugs
None found

No further findings of this class were found after grepping: `src/ui-app/src/stores/repo.ts` (`task.progress` handoff branch, `task.updated` status transitions, `task-check.done`), `TaskCard.vue` (`staleEvidenceOnly`, `reviewChecksRunning`, handoff polling), `handoff-status-live-refresh.test.ts`, `shot-preview-fixtures.ts` (`card:reviewChecksRunning`).

## Edge cases
`task.updated` into/out of `review` now triggers `refreshHandoffStatus`, but the new test only covers terminal `handoff:*` stages and `task-check.done`, not that status transition. Review report / landability still depend on existing `review` SSE and landable polling; this change does not widen those paths.

## Suggestions
Extend the test with `handoff:review` (included in the refresh list) and a `task.updated` status flip. Close-out’s task-file merge warn on `work/1338-*.md` is bookkeeping-only per the landing checklist.

## Automated verification

- Browser console-error check (handoff evidence): **passed** — No blocking browser console errors in handoff evidence (2026-12-10T06:05:23.818Z).
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

