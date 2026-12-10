---
task: "1332"
pass: 2
at: "2026-12-10T19:05:32.016Z"
agent: reviewer
cli: cursor
model: composer-2.5
branch: feat/the-ui-smoke-test-times-out-under-load-m
state: ok
tree_identity: "15c4dbe6e:6d0a20e9f0"
---
## Verdict

`good to go` — Review pass 1 issues are fixed; smoke waits use timer polling, `data-board-settled`, and getter-based timeout diagnostics.

## Relevance

`still relevant` — The Playwright `(fn, arg, options)` misuse and idle WebKit rAF polling still explain real gate flakes; this branch addresses both on the smoke path.

## Evidence

Handoff capture shows a populated Work board (fixture cards visible, `.work-page` highlighted), route `/work` matched, zero console errors. Matches the `data-board-settled` hook on tree `6d0a20e9f0` (bookkeeping-only delta to `15c4dbe`).

## Bugs

None found

No further findings of this class were found after grepping: `src/commands/ui-smoke.ts`, `src/commands/ui-harness.ts`, `src/commands/ui-contrast-audit.ts`, `src/ui-app/src/views/WorkView.vue`, `src/ui-app/tests/ui-harness-teardown.test.ts`, `src/ui-app/tests/offline-slow-network-browser.test.ts`, `src/ui-app/tests/releases-publish-failures-browser.test.ts`, `polling: "raf"`, `waitForFunction(fn, { timeout })` across `src/`.

## Edge cases

AC “10× smoke while another `repoos check` runs” has no recorded soak in the engineering report (gate green + unit tests only). `data-board-settled` tracks initial `init()` (`loading`), not later SSE refreshs — correct for first paint. Close-out may resolve the task-file merge warning on `work/1332-*.md` only.

## Suggestions

Optional follow-up: document or script the 10× concurrent soak. `src/ui-app/tests/large-board-measure.ts` still uses `polling: "raf"` for card paint (manual perf harness, not the gate).

## Automated verification

- Browser console-error check (handoff evidence): **passed** — No blocking browser console errors in handoff evidence (2026-12-10T19:04:04.259Z).
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

