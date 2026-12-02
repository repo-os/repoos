---
task: "1305"
pass: 1
at: "2026-12-02T13:47:18.658Z"
agent: reviewer
cli: cursor
model: composer-2.5
branch: feat/fix-just-macos-build-macos-run-and-macos
state: ok
tree_identity: "0459eeed1:"
---
## Verdict

`good to go` — Shebang fix, CI-aligned build metadata, and regression tests match the spec; no code defects found.

## Relevance

`still relevant` — The broken multiline `just` recipes remain the root cause until this lands, and main has not fixed them elsewhere.

## Evidence

None

## Bugs

None found

No further findings of this class were found after grepping: `justfile` (all `set -euo pipefail` / shell-assignment recipes), `src/core/justfile-macos-recipes.test.ts`, `.github/workflows/macos-hub.yml`, diff for `node`/`npm`/`npx`.

## Edge cases

Xcode/`just macos-*` exit 0 was not executed in this review environment (check gate passed; platform work belongs on macOS). Shallow or non-git trees would make `git rev-parse` fail under `set -e` (same as CI). `macos-test` still does not depend on `macos-build` (pre-existing). Close-out merge warn is only `work/1305-*.md` bookkeeping on main.

## Suggestions

Consider extending the structural test to flag any multiline recipe using shell assignments without a `#!/usr/bin/env bash` shebang, not only the three Hub recipe names — tighter match to the acceptance wording, not required for this fix.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

