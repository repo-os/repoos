---
id: "1319"
title: "Fix main: #1318's narrower pipeline bar broke 3 mobile tests and blocks every close-out"
type: bug
status: done
priority: p0
area: web
merged_commit: d8b6d05462d7bff1f32598265281ad2b098fbc3f
assigned_to: ai
created_by: t@t
branch: feat/fix-main-1318-s-narrower-pipeline-bar-br
cli_override: codex
model_override: gpt-6-luna
created_at: "2026-12-09T10:08:03Z"
updated_at: "2026-12-09T12:05:22Z"
last_close_out_gate_ms: 1152980
last_close_out_gate_at: "2026-12-09T11:48:43.505Z"
review_passes: 1
---
## Problem

#1318 (phone Work page fixes) landed on main and moved the phone pipeline bar clear of the + button (`.ibar-wrap { right: 82px; max-width: calc(100vw - 100px) }` in `src/ui-app/src/components/IntegrationStatusBar.vue`). Its scoped gate did not run the tests that pin the old layout, so main is now red, and every close-out candidate fails the full suite. #1312 failed three times on exactly these:

- `src/ui-app/tests/mobile-touch-affordances.test.ts` > "lets the narrow content and integration bar use the viewport width" (expects `.ibar-wrap { right: 12px }` at max-width 719.98px)
- `tests/page-height-browser.test.ts` > "keeps pipeline controls in the viewport at 320px"
- `tests/page-height-browser.test.ts` > "keeps pipeline controls in the viewport at 390px"

Reproduce: `bunx vitest run src/ui-app/tests/mobile-touch-affordances.test.ts` on main fails now.

## Desired UX

Keep #1318's intended behaviour (the active pipeline chip must not cover the + button) and make the tests agree with it. If the browser tests show the bar really leaves the viewport at 320px or 390px, fix the layout, not the test.

## Acceptance criteria

- The three tests above pass on main; the full `repoos check` passes.
- At 320px and 390px the pipeline bar is fully inside the viewport and does not overlap the + button.
- Do not widen the scope: no other UI changes.

## Notes for AI

P0: this blocks all landing. Update the pinned test values only where the new design is intentional. Then check why #1318's scoped check missed them and note it in the report (suspect: changed-path test selection ignores tests that read component source).

## Activity

- 2026-12-09T10:08:03Z · created · t@t
- 2026-12-09T10:08:06Z · cli_override, model_override
- 2026-12-09T10:08:09Z · status inbox→ready
- 2026-12-09T10:08:12Z · status ready→active, branch
- 2026-12-09T10:47:03Z · CTO nudge: held — handoff gate is running
- 2026-12-09T10:49:16Z · status active→review
- 2026-12-09T10:49:19Z · message_queued at 2026-12-09T10:49:19.509Z
- 2026-12-09T10:49:21Z · note: shots: skipped — the diff (4 changed paths) touches no capture target's globs — no UI change to capture
- 2026-12-09T10:50:29Z · note: review pass 1: good to go
- 2026-12-09T11:48:43Z · close-out gate completed in 1153s
- 2026-12-09T11:50:09Z · status done→done, release:success
- 2026-12-09T12:05:22Z · message_dropped: 1 queued message(s) discarded — task is done
