## TL;DR

Task #1361 shipped optional driver expectations, a configurable no-driver warning, and driver registration details in `repoos status` and Mission Control. **Final verdict: good to go; merged successfully.**

## Outcome

When `driver.expected` is enabled, RepoOS now raises one advisory attention item and notification if driver-needed work waits past the configured threshold with no live driver, and clears the warning when a driver registers. The default remains off. The Settings controls, status output, dashboard display, docs, and tests shipped. The close-out completed with release success.

## Process stats

- Engineering rounds: 2.
- Review rounds: 2; final review verdict was **good to go**.
- Wall-clock from activation to done: 8 hours, 15 minutes, 37 seconds (2026-12-12 07:51:07–16:06:44 UTC).
- Engineer: Cursor `composer-2.5`; one recorded session, 8,890 seconds elapsed, 7,000 tokens. Cost: not recorded. The session ended with a finalization error.
- Reviewer: `gpt-6-luna` for both passes; recorded session durations were 51 seconds and 46 seconds. Tokens were 237,076 and 277,841. Costs: not recorded.
- Restarts or swaps: watchdog restart events were recorded; a separate restart/swap total is not recorded.
- Close-out gate: 1,143 seconds.

## What went wrong

- The first UI shot verification failed because a dotted setting key was not escaped in its selector and the dashboard shot used `/`, which redirected to Work instead of Mission Control. The shots were corrected to escape the dot and use `/control` with the driver warning fixture; later captures passed.
- Scoped checks and remote validation stalled or timed out, including a stale UI build smoke failure. The team rebuilt and retried validation. Handoff also timed out while checks were running.
- The first review found a race where registration during asynchronous reconciliation could allow a stale warning to be re-added, plus incomplete timer cleanup. The engineer added live-driver checks after awaited work, timer teardown on shutdown paths, and tests; the second review found no remaining issues.
- A handoff attempt failed because the engineering report draft was missing. It was supplied before the later handoff.
- One browser capture attempt was cancelled and timed out; a later verification captured both shots successfully.

## Learnings

- Re-check live registration immediately before recording an advisory warning when reconciliation includes awaited work. Keep race coverage for each slow phase in the reconciler tests.
- Escape dots in CSS selectors for dotted config keys and target the actual dashboard route in UI shots. These capture conventions belong in `docs/agent-ui-and-preview-conventions.md`.
- Keep driver-expectation policy opt-in and advisory; document its configuration in `user-docs/configuration.md`.

## Follow-ups

none

<!-- repoos:generated-changes -->
## Changed files

- No changed files.
