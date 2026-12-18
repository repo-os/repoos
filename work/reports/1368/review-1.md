---
task: "1368"
pass: 1
at: "2026-12-16T12:19:38.976Z"
agent: reviewer
cli: opencode
model: opencode-go/deepseek-v4.1-flash
branch: feat/playwright-slot-leaks-when-webkit-launch
state: ok
tree_identity: "dfdb5ba4d:"
---
## Verdict
`needs some work` — launch failure is fixed, but slot release still skips when `browser.close()` throws, and a sibling queue marker still leaks.

## Relevance
`still relevant` — main still lacks the launch-failure release, and the live-server slot leak is real and reproducible.

## Evidence
None (no UI change; diff is core/harness code plus tests only).

## Bugs
- **Class: slot release skipped on throw** — `src/commands/ui-harness.ts`: the wrapped `browser.close` runs `await origClose()` before `releaseSlot!()`. If `close()` rejects (crashed/hung browser), the slot is never released; every caller does `.catch(() => {})`, and the still-live server's heartbeat keeps the slot held forever — the same permanent leak as the launch bug. Use `try { await origClose(); } finally { releaseSlot!(); }`.
- **Class: stale queue marker when slot wait rejects** — `src/core/local-gates.ts`: the Playwright path now clears its marker in `finally`, but `acquireLocalCheckSlot` still clears `local-check` only on success or through `onWaiterCleared`. `acquireLocalFallbackSerializeSlot` (`src/core/cross-process-slots.ts`) passes no `onWaiterCleared`, so a serialize-wait timeout leaves `queue-markers/<id>-local-check.json`; any non-timeout rejection after `onQueued` in the main wait does too. Clear it in `finally` like the Playwright path.

No further findings of this class were found after grepping: `launchWebkit`, `acquirePlaywrightSlot`, `acquireLocalCheckSlot`, `acquireLocalFallbackSerializeSlot`, `acquireCrossProcessSlot`, `waitForPressureRelief`, and all `launchWebkit` callers (`shot-capture.ts`, `ui-handoff-gate.ts`, `shot.ts`, `ui-smoke.ts`, `ui-contrast-audit.ts`).

## Edge cases
- Report source commit `2bd187d` matches reviewed src; later commits are bookkeeping only.
- Release is idempotent, so repeated `close()` is safe.
- `@playwright/test` require failure still releases the slot.
- `newContext()` failure after launch is covered by callers' `finally` browser close, provided the close wrapper itself releases.

## Suggestions
- Add regression coverage for a rejecting `browser.close()` and for the serialize-fallback marker cleanup once fixed.
- Deferring an engine fallback setting is reasonable; file separately if desired.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

