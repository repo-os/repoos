---
task: "1325"
pass: 1
at: "2026-12-09T18:28:38.037Z"
agent: reviewer
cli: cursor
model: composer-2.5
branch: feat/failed-close-out-state-is-confusing-stra
state: ok
tree_identity: "04c1ed96e:6ae741e257"
---
## Verdict
`good to go` — Matches the failed close-out UX spec; handoff shots show retry, wording, and drawer layout on desktop.

## Relevance
`still relevant` — The confusing failure/retry state on landable review tasks is unchanged on main and this branch fixes it directly.

## Evidence
Card shot: #9999 shows Check gate failed, main-changed hint, Fix vs Retry copy, Retry Move to done and Fix. Drawer shot: CLOSE-OUT FAILED chip, Move to done beside Stop work in the top action row, same retry panel. UI verification JSON: two captures, routes matched, zero console errors; tree 6ae741e with only bookkeeping after — still valid for 04c1ed9.

## Bugs
None found

No further findings of this class were found after grepping: `DoneErrorCard.vue`, `TaskCard.vue`, `TaskDrawer.vue`, `repo.ts` (`refreshDoneErrors`, SSE failure path), `integration-orchestrator.ts` / `routes/tasks.ts` (`failureMainSha`, `mainChangedSinceFailure`), `shot-preview-fixtures.ts`, new UI tests, branch diff for bare `node`/`npm`/`npx`.

## Edge cases
- Failures recorded before this branch have no `failureMainSha`, so the main-changed hint stays off (intended).
- Shots are desktop 1280×800 only; phone-width action-row layout is structural (gate hint below the button row) but not captured.

## Suggestions
Add a narrow-viewport handoff shot if you want explicit proof of the drawer action row at 375px. Optional API/unit test for `mainChangedSinceFailure` when `failureMainSha` differs from current main.

## Automated verification

- Browser console-error check (handoff evidence): **passed** — No blocking browser console errors in handoff evidence (2026-12-09T18:26:56.149Z).
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

