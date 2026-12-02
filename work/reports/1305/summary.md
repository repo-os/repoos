## TL;DR

Fixed `just macos-build`, `just macos-run`, and `just macos-test` so each multiline recipe runs in one Bash process, eliminating the `sh: derived: unbound variable` failure (exit 127). The build and test recipes now pass the current short commit and committer date into Xcode, matching the macOS Hub CI workflow, and a regression test guards the recipe shape. Review pass 1 returned `good to go`; the task landed as `eda4211e7bc002ff9f0e636c1e7771b2590bb9c1` with `release:success`. The actual macOS/Xcode commands were not executed in the check or review environments.

## Outcome

Shipped a build-script fix for the macOS Hub recipes. The root problem was that `just` ran each recipe line in a separate shell because the recipes had no shebang; `set -euo pipefail` and the `derived=...` assignment never reached the lines that used `$derived`. Adding `#!/usr/bin/env bash` to `macos-build`, `macos-run`, and `macos-test` makes the whole recipe one shell, so shell state persists and failures stop the recipe as intended.

`macos-build` now derives `REPOOS_BUILD_COMMIT` from `git rev-parse --short HEAD` and `REPOOS_BUILD_COMMIT_DATE` from `git show -s --format=%cI HEAD`, then passes them as Xcode build settings. That matches the provenance the macOS Hub CI workflow supplies, so local Hub builds can show the commit being built. `macos-run` still depends on `macos-build` and opens `RepoOS Hub.app` from the selected DerivedData folder. The existing `REPOOS_MACOS_DERIVED_DATA` and `REPOOS_MACOS_XCRESULT_DIR` overrides remain supported.

The change adds `src/core/justfile-macos-recipes.test.ts`, which checks that the three recipe bodies declare Bash, that build and test pass both Git metadata values, and that both directory override names are still represented. The test covers the three named Hub recipes, not every multiline recipe in the justfile.

Final verdict: review pass 1, `good to go`; task status `done`; close-out release `success`.

## Process stats

All times are 2026-12-02 UTC.

| Role | Agent | Model | Started | Elapsed | Tokens | Cost | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Engineer | `engineer` (round labeled `codex`) | `gpt-6-luna` | 13:36:00.972Z | 533s | 1,367,903 | not recorded | finished |
| Reviewer | `reviewer` (pass labeled `cursor`) | `composer-2.5` | 13:46:07.705Z | 71s | not recorded | not recorded | finished |
| Routing | Model router (`jev`) | unknown | 13:46:02.076Z | 0s | not recorded | not recorded | finished |

- Engineering rounds: 1, reported at 13:45:59.549Z.
- Review passes: 1, reported at 13:47:18.658Z with verdict `good to go`.
- Wall-clock, created to done: 13:12:38Z to 14:34:12Z, or 1h 21m 34s.
- Wall-clock, active to done: 13:35:50Z to 14:34:12Z, or 58m 22s.
- Close-out gate: 1162s, or 19m 22s.
- Known token total: 1,367,903 engineer tokens. Reviewer and routing token counts were not recorded.
- Cost: not recorded for any role.
- Restarts or swaps: none recorded. A `cli_override, model_override` event is logged at 13:35:45Z before the task went active, but the log does not name the CLI or model values.
- Shots: skipped automatically; no UI change to capture.

## What went wrong

- **The original recipe failure.** The three macOS recipes relied on shell variables and `set -euo pipefail` without declaring an interpreter. `just` ran the lines separately, so `$derived` was unbound and `just macos-build` exited 127. Resolved by adding `#!/usr/bin/env bash` to each recipe.

- **Local builds lacked CI build metadata.** The CI workflow supplied `REPOOS_BUILD_COMMIT` and `REPOOS_BUILD_COMMIT_DATE` to Xcode, but the local recipe did not. Resolved by deriving both values from Git and passing them as build settings.

- **First scoped check failed formatting.** The first required check reached remote build and test validation successfully, but the local formatting guard reported that the new test needed formatting. The engineer ran the repository formatter and reran the check; the subsequent run passed remote validation and all applicable local guards.

- **Handoff waited on the gate.** A CTO nudge at 13:45:44Z found the task held because the handoff gate was still running. The gate completed and the task moved to review at 13:46:00Z; no intervention was needed.

- **macOS/Xcode execution was not verified in the check or review environments.** The check ran repository build and test validation, and the reviewer confirmed the check gate passed, but neither environment ran `just macos-build`, `just macos-run`, `just macos-test`, or Xcode. The engineer explicitly left platform-specific acceptance to a macOS runner or reviewer, and the reviewer noted that Xcode/`just macos-*` exit 0 was not executed. This remained a verification gap at close-out, not a code defect found in review.

- **The regression test is narrower than the acceptance wording.** It checks the three Hub recipes by name instead of scanning all multiline recipes for shell assignments without a shebang. The reviewer called the broader detector an optional suggestion, not a requirement for this fix.

- **Residual edge cases noted by review.** A shallow or non-Git tree would make `git rev-parse` fail under `set -e`, the same as CI. `macos-test` still does not depend on `macos-build`, which is pre-existing. Neither blocked the fix.

- **No crashes, stalls, failed handoffs, failed gates after the formatting rerun, restarts, or flaky checks were recorded.**

## Learnings

- **A multiline `just` recipe that depends on shell state needs a recipe-level shebang.** `set -euo pipefail` alone does not establish a persistent shell. This belongs as a comment or convention in the `justfile`, and in build-tooling docs if the project documents recipe conventions.

- **Build metadata should be passed explicitly when local and CI builds must show the same provenance.** The justfile now derives the short commit and committer date and passes them to Xcode; the CI workflow remains unchanged. That pattern is worth keeping next to the recipe.

- **Structural tests can protect build scripts without requiring the platform.** The new test guards the shebang, metadata propagation, and override names on any machine. If the project wants the broader rule, extend it to flag any multiline recipe that uses shell assignments without a shebang; that convention belongs in the `justfile` and build docs, not only in this report.

- **A green repository check is not proof that `just macos-*` works.** Platform-specific acceptance needs a macOS/Xcode runner. That distinction belongs in build or verification docs so future tasks do not treat repo checks as macOS evidence.

- **No new ADR was recorded.** These are build-tooling lessons; the durable home is the `justfile`, build docs, and the existing justfile test, not an architecture decision record.

## Follow-ups

None recorded. Linked tasks: none. No new tasks were filed because of this work.

The reviewer’s suggestion to generalize the structural test was left as an optional suggestion. The unexecuted macOS/Xcode acceptance remains a verification gap for a macOS runner or reviewer, but no follow-up task id is recorded.

<!-- repoos:generated-changes -->
## Changed files

- No changed files.
