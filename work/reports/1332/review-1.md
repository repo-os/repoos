---
task: "1332"
pass: 1
at: "2026-12-10T17:02:54.907Z"
agent: reviewer
cli: cursor
model: composer-2.5
branch: feat/the-ui-smoke-test-times-out-under-load-m
state: ok
tree_identity: "66d977ef3:"
---
## Verdict

`needs some work` — `src/commands/ui-smoke.ts` conflicts with `main`; timeout errors snapshot `allErrs()` at wait start, so console errors during long waits are omitted.

## Relevance

`still relevant` — The Playwright `(fn, arg, options)` misuse explains anonymous 30s flakes; centralizing `waitForReady`/`clickWhenReady` is the right fix.

## Evidence

None

## Bugs

- **Class: stale diagnostic snapshot** — `waitForReady`/`clickWhenReady` take `pageErrors` as an array; every `ui-smoke.ts` call passes `allErrs()` evaluated at entry (17 sites in `waitForWorkBoard`, overflow/responsive checks, drawer/tooltip flows, recovery/checks pages, and all `clickWhenReady` calls). On timeout the message lists only pre-wait errors, not console/page/resource errors during 30–120s waits.

No further findings of this class were found after grepping: `src/commands/ui-harness.ts`, `src/commands/ui-contrast-audit.ts`, `src/ui-app/tests/offline-slow-network-browser.test.ts`, `src/ui-app/tests/releases-publish-failures-browser.test.ts`, `waitForFunction` two-arg-options pattern across `src/`.

## Edge cases

The “10 consecutive smokes while another `repoos check` runs” criterion is documented as partially validated (gate green once + dev iterations), not a recorded 10× concurrent stress run. Repeated `goto(/work)` in `waitForWorkBoard` may reset in-flight drawer state if a caller expected to stay on a dirty route.

## Suggestions

Merge `main` into the branch and resolve `ui-smoke.ts` before close-out. Refresh `pageErrors` in the `waitForReady`/`clickWhenReady` catch (getter or `allErrs()` at failure time). Optional follow-up: script or doc for the 10× load soak AC.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

