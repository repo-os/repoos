---
id: "1368"
title: "Playwright slot leaks when WebKit launch fails: every later screenshot waits forever"
type: bug
status: inbox
needs_input: true
needs_input_reason: underspecified
needs_input_detail: "missing sections: Notes for AI"
priority: p2
area: server
assigned_to: ai
created_by: t@t
branch: ""
created_at: "2026-12-14T18:37:17Z"
updated_at: "2026-12-14T18:37:33Z"
---
## Problem
`launchWebkit()` in `src/commands/ui-harness.ts` acquires a cross-process Playwright slot (`acquirePlaywrightSlot`, #0836) and only releases it (a) when `@playwright/test` cannot be required, or (b) from the wrapped `browser.close()`. If `playwright.webkit.launch({ headless: true })` itself throws (WebKit installed but host libraries missing, corrupt browser cache, launch timeout), the slot is never released. The holder pid is the long-lived `repoos serve` process, so the heartbeat stays fresh and the slot is never reclaimed as dead. Every later shot capture, UI handoff gate and ui-smoke run queues forever behind it.

## Observed
calendar-catt on thinkpad (RepoOS v0.5.103, Arch Linux): WebKit 2405 could not start (missing libicu*.so.74 and libxml2.so.2), the server held playwright-slots/0 from its own pid from startup, and tasks #0004 and #0005 sat at "waiting for a Playwright slot — position 2 (1 ahead); wait exceeds the handoff deadline" for over an hour. Restarting the serve unit cleared the slot until the next failed launch took it again. Fixing the host libraries fixed the symptom only; the leak remains for any launch failure.

## Source
- `src/commands/ui-harness.ts`, `launchWebkit()`: the `await playwright.webkit.launch(...)` call is not inside try/catch, so `releaseSlot` is skipped on throw.
- Callers that skip on "WebKit unavailable" (`src/server/shot-capture.ts`, `src/server/ui-handoff-gate.ts`) never see a slot to release.

## Repro
1. Make WebKit unlaunchable (for example remove a lib it needs, or rename the browser cache's webkit-* directory contents).
2. Trigger a shot capture or UI handoff gate on two tasks in a repo whose `playwrightMaxConcurrent` is 1.
3. First launch fails with "Host system is missing dependencies". `<repo>/repoos/.repoos/playwright-slots/0/.holder` still names the server pid. The second task queues indefinitely.

## Fix
- Wrap the `webkit.launch` call in try/catch, call `releaseSlot?.()` before rethrowing.
- Add a regression test: a mocked `webkit.launch` that throws must leave the slot free.
- Also clear the task's `queue-markers/<id>-playwright.json` when the slot wait ends. After the fix the stale marker still made the watchdog report "waiting for a Playwright slot" for a long time.
- Consider a real engine setting (for example Chromium fallback) so one missing browser does not block every UI task.

## Acceptance criteria
- [ ] A failed WebKit launch releases the Playwright slot.
- [ ] Regression test covers launch failure and slot reuse.
- [ ] Stale playwright queue markers are removed once the wait ends.

## Notes for AI
- Keep the fix small and local to `launchWebkit()`; do not change slot semantics or limits (#0836).
- Run `repoos check` and add the regression test next to the existing ui-harness tests.
- Do not push or tag; this is a bug fix for the next patch release.

## Activity

- 2026-12-14T18:37:17Z · created · t@t
- 2026-12-14T18:37:18Z · needs_input
- 2026-12-14T18:37:33Z · body: Notes for AI (added)
