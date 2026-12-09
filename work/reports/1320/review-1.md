---
task: "1320"
pass: 1
at: "2026-12-09T13:13:34.259Z"
agent: reviewer
cli: cursor
model: composer-2.5
branch: feat/board-card-keeps-showing-a-stale-checks-
state: ok
tree_identity: "98a443e6f:6ba00c2265"
---
## Verdict

`good to go` — Hides stale handoff/slot snapshots on the card when nothing live is running; matches the reported review-column case.

## Relevance

`still relevant` — Review cards can still carry durable handoff progress snapshots that outlive real activity; this change targets that directly.

## Evidence

None

## Bugs

None found

No further findings of this class were found after grepping: `TaskCard.vue` (`showCardCheckProgress`, `cardChecksDisplay.stale`, `handoffInFlight` callers), `checks-card-status.ts` (`activeTaskChecksBusy`), `TaskDrawer.vue` / `PipelineView.vue` progress gates, diff for bare `node`/`npm`/`npx`.

## Edge cases

- Suppression needs `handoffStatuses.stale` or a slot past `CHECK_WAIT_STALLED_MS`; a fresh local slot with `stale` handoff still shows the block until the slot ages out or is released.
- New test uses `state: "passed"` + `stale`; bar was likely already off via `handoffInFlight` — it does not mount a stalled slot (the busier #1317 path).
- AC about a leftover issue badge on review→done is untouched; task notes scoped this to checks progress only.
- After `handoff:done` SSE, durable `handoffStatuses` may lag until the 3s review poll clears `running` — pre-existing, usually brief.

## Suggestions

- Add a regression with `state: "running"`, `stale: true`, and a stalled `localCheckSlot` on a review card if this regresses again.
- Handoff PNG matches `/work`; #1317 in Review shows “Move to done” with no checks bar (consistent with the fix). Highlighted #1320 is PAUSED in Active, not the stale-handoff fixture.

## Automated verification

- Browser console-error check (handoff evidence): **passed** — No blocking browser console errors in handoff evidence (2026-12-09T13:10:25.976Z).
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

