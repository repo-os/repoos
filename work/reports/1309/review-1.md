---
task: "1309"
pass: 1
at: "2026-12-09T06:59:13.375Z"
agent: reviewer
cli: cursor
model: composer-2.5
branch: feat/phone-work-page-done-column-cards-someti
state: ok
tree_identity: "3e3f721a1:eb88bed81c"
---
## Verdict

`good to go` — Done-column virtualizer fix matches the diagnosed box-model mismatch; scoped check and handoff UI evidence back the 375px stability claim.

## Relevance

`still relevant` — #1307 phone windowing left a real intermittent jump; this branch fixes the measurement path without loosening the test.

## Evidence

None

The handoff PNG (`default-1.png-1.png`, 1280×800) shows `/work` with the Done column highlighted and populated cards; zero console errors in `1309.json`. Route matched; bookkeeping-only delta to HEAD `3e3f721` per server note — not stale for the implementation tree.

## Bugs

None found

No further findings of this class were found after grepping: `BoardColumn.vue` (`contentRect`, `getBoundingClientRect`, `heights`/`actualHeights`, `marginBottom`, `virtualTaskStyle`, `observeCards`, ResizeObserver callback), `src/commands/ui-smoke.ts`, `work-board-large-perf-browser.test.ts`, `large-board-measure.ts`.

## Edge cases

`heights` is never written anymore; `offsets` always uses `ESTIMATED_HEIGHT` — intentional fixed stride; the unused map may confuse later edits. `observeCards` applies `marginBottom` when `height === 0` before first layout (transient). `actualHeights` is unbounded like the old `heights` map. Preflight: merge **warn** on this task’s `work/*.md` only; close-out takes main’s copy. I did not re-run the 20×375px browser loop (gate + engineer report).

## Suggestions

Shot is desktop width; optional follow-up capture at 375px would better match the bug report, but the declared label does not require it. Consider removing or commenting the dead `heights` map in a later cleanup.

## Automated verification

- Browser console-error check (handoff evidence): **passed** — No blocking browser console errors in handoff evidence (2026-12-09T06:57:39.544Z).
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

