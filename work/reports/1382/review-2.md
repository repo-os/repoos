---
task: "1382"
pass: 2
at: "2026-12-23T05:50:57.960Z"
agent: reviewer
cli: opencode
model: opencode-go/deepseek-v4.1-flash
branch: feat/repeated-identical-close-out-failure-mus
state: ok
tree_identity: "a02758c329:a02758c329"
---
## Verdict
`needs some work` — Repeated-blocker escalation re-fires from stale reports, bypasses hold/human/running guards, has no wiring tests, and can abort the CTO loop.

## Relevance
`still relevant` — The #1379 deterministic gate loop and repeated-blocker loop are still possible; the premise holds.

## Evidence
Auto shots `default-1.png` / `default-2.png` are non-blank and the JSON reports no blank shots or console issues, but both record a route mismatch (declared `/`, landed `/work`) and show only the board — not either new needs-input label. No visual proof of the new UI copy.

## Bugs
- **Class: repeated-blocker episode scoping** — `cto-monitor.ts:268-279` and `task-watchdog.ts:201-220`: `repeatedEngineerBlocker` only inspects the last two turn-end reports since the last `→active`; after dismissal or engineer recovery those reports remain, so the next CTO tick re-flags the task forever (the note does not mark the report pair surfaced).
- **Class: escalation guard ordering** — `cto-monitor.ts:264-280` checks the repeated blocker before `isHoldActive`, `assignee === "human"`, paused and running guards; held/human tasks are not inert (#0960) and a resumed engineer mid-turn can be flagged.
- **Class: unhandled escalation write errors** — `cto-monitor.ts:270-278` calls `patchTaskFile`/`applyFileChange` without try/catch (unlike watchdog `escalateToNeedsInput`); one stale/missing task file rejects `nudgeIdleActiveTasks` and aborts `checkNow` for every task.
- **Class: blocker classification** — `repeatedEngineerBlocker` gates only on ≥3 shared 4+ char words and 0.6 ratio, with no blocker language; two ordinary "checks still running on host" summaries flag needs_input.
- **Class: acceptance-criteria test coverage** — The only new tests cover the two pure helpers; nothing tests `failOrReconcile` setting needs_input and suppressing handback, CTO/watchdog actually flagging without nudging, or `repoos watch --needs-driver` reporting either reason (AC3/AC4).

No further findings of this class were found after grepping: `close-out-repair.ts`, `handoff.ts`/`server.ts` handback callers, `close-out-task-status.ts`, `commands/watch.ts`, `driver-brief.ts`, `driver-no-listener.ts`, `notifications/dispatch.ts`/`reasons.ts`, `needs-input-ui.ts`, `core/needs-input.ts`, `task-watchdog.ts` sibling scanners and `cto-monitor.ts` guards.

## Edge cases
- `repeatedGateFailureSignature` compares Results prose, while the in-run retry compares failed-check names (`checkFailureSignature`); the same check with a differing detail line still hands back instead of escalating.
- New reasons are absent from `NEEDS_INPUT_REASONS`; `needsInputClearsOnNewEngineerRun` never clears `repeated-engineer-blocker`, and `needsInputPrimaryAction` returns null for both (no primary button).

## Suggestions
Add wiring tests for both escalation paths and `driverItems`; capture the drawer with either new reason once flagged.

## Automated verification

- Browser console-error check (handoff evidence): **failed** — Handoff browser verification recorded 2 blocking issue(s): [route] auto: matched src/ui-app/** · phone 390x844: declared route / but the browser landed on /work (login or redirect?) (captured http://127.0.0.1:36997/work); [route] auto: matched src/ui-app/** · desktop 1280x800: declared route / but the browser landed on /work (login or redirect?) (captured http://127.0.0.1:36997/work)
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

