---
task: "1368"
pass: 2
at: "2026-12-16T13:05:17.816Z"
agent: reviewer
cli: opencode
model: opencode-go/deepseek-v4.1-flash
branch: feat/playwright-slot-leaks-when-webkit-launch
state: ok
tree_identity: "8817a0ed2:"
---
## Verdict
`good to go` — both prior findings (close-throw release, serialize/local-check marker cleanup) are fixed and tested, and all acceptance criteria hold.

## Relevance
`still relevant` — `launchWebkit()` still needed failure-path slot release and stale marker cleanup, both now implemented.

## Evidence
None — no user-visible UI changed; the UI-path heuristic fired on `src/ui-app/tests/` only and the task declares no shots.

## Bugs
None found

No further findings of this class were found after grepping: `launchWebkit` callers (`shot.ts`, `shot-capture.ts`, `ui-handoff-gate.ts`, `ui-smoke.ts`, `ui-contrast-audit.ts`), `acquirePlaywrightSlot`, `acquireLocalCheckSlot`, `acquireLocalFallbackSerializeSlot`, `waitForPressureRelief`, `markQueue`/`unmarkQueue` call sites, and teardown `browser.close()` paths.

## Edge cases
- Engineering report source commit `2bd187d` is stale vs reviewed HEAD `8817a0e`; verified the current diff directly: `launchWebkit` now wraps `webkit.launch` in try/catch releasing the slot, wraps `browser.close` in `try/finally` releasing on close rejection, and `acquirePlaywrightSlot`/`acquireLocalCheckSlot` clear markers in `finally`. Both prior review-1 findings are fixed; tests cover launch rejection, slot reuse, close rejection, Playwright timeout marker, and serialize-wait marker.
- If `acquireCrossProcessSlot` rejects after the serialize wait succeeded, `releaseSerialize` is now released in the catch — a pre-existing leak also fixed.
- `waitForPressureRelief` could leave a `pressure` marker if it ever rejected, but neither caller passes `deadlineAt`, so it cannot reject in these paths.
- Slot release returns are idempotent; repeated `close()` is safe.

## Suggestions
- Optionally move the pressure marker cleanup into `try/finally` as well for symmetry if `waitForPressureRelief` ever gains a deadline at these call sites.
- Individual queue-marker tests use spied module functions (not wall-clock waits), which is sound.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

