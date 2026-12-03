---
id: "1305"
title: "Fix just macos-build, macos-run and macos-test (unbound variable)"
type: bug
status: done
priority: p2
area: general
merged_commit: eda4211e7bc002ff9f0e636c1e7771b2590bb9c1
assigned_to: ai
created_by: t@t
branch: feat/fix-just-macos-build-macos-run-and-macos
cli_override: codex
model_override: gpt-6-luna
created_at: "2026-12-02T13:12:38Z"
updated_at: "2026-12-03T07:20:22Z"
last_close_out_gate_ms: 1161708
last_close_out_gate_at: "2026-12-02T14:31:53.819Z"
review_passes: 1
---
## Problem

`just macos-build` fails immediately on this Mac with `sh: derived: unbound variable` (exit 127), so `just macos-run` and `just macos-test` can't be used either. The recipes in `justfile` (around lines 498-520) have no `#!/usr/bin/env bash` shebang, so just runs each line in its own shell. `set -euo pipefail` and the `derived=...` assignment never reach the later lines, and the first use of `$derived` fails.

It was found when trying to test a local Mac Hub build; the build had to be run with `xcodebuild` directly instead. These recipes were last changed in #1096 (moving DerivedData out of the repo).

## Acceptance criteria

- `just macos-build` builds the Hub on macOS and exits 0.
- `just macos-run` builds and then opens `RepoOS Hub.app` from the derived-data folder.
- `just macos-test` runs the unit tests with the same fix.
- The build passes the current git commit and commit date (`REPOOS_BUILD_COMMIT`, `REPOOS_BUILD_COMMIT_DATE`) the way the macOS Hub CI workflow does, so the Hub's version card shows the build commit for local builds.
- `REPOOS_MACOS_DERIVED_DATA` and `REPOOS_MACOS_XCRESULT_DIR` overrides still work.
- A test or check catches a recipe that uses shell variables across lines without a shebang.

## Notes for AI

- Fix by giving each of the three recipes a `#!/usr/bin/env bash` shebang (as `user-docs-build` and `publish-hub-apk` already do), or put each recipe on one shell line.
- Do not change `.github/workflows/macos-hub.yml` or `repoos.toml`.
- This is a build-script fix only; do not add UI.

## Activity

- 2026-12-02T13:12:38Z · created · t@t
- 2026-12-02T13:35:45Z · cli_override, model_override
- 2026-12-02T13:35:48Z · status inbox→ready
- 2026-12-02T13:35:50Z · status ready→active, branch
- 2026-12-02T13:38:13Z · body
- 2026-12-02T13:42:17Z · body
- 2026-12-02T13:45:44Z · CTO nudge: held — handoff gate is running
- 2026-12-02T13:46:00Z · status active→review
- 2026-12-02T13:46:01Z · message_queued at 2026-12-02T13:46:01.031Z
- 2026-12-02T13:46:01Z · note: shots: skipped — the diff (4 changed paths) touches no capture target's globs — no UI change to capture
- 2026-12-02T13:47:19Z · note: review pass 1: good to go
- 2026-12-02T14:31:53Z · close-out gate completed in 1162s
- 2026-12-02T14:34:12Z · status done→done, release:success
- 2026-12-03T07:20:22Z · message_dropped: 1 queued message(s) discarded — task is done
