---
task: "1357"
pass: 2
at: "2026-12-12T02:40:19.672Z"
agent: reviewer
cli: github copilot
model: default
branch: feat/shared-ios-simulator-reuse-one-per-host-
state: ok
tree_identity: "41811ca27:41811ca277"
---
## Relevance
still relevant — existing iOS projects can still create simulators per run.

## Evidence
Both captures show the docs homepage, not the new guide or sidebar. Neither is blank; no console errors were recorded.

## Bugs
- **Class: instruction registration** — `src/commands/init.ts:427` skips projects that already have RepoOS instructions, so previously initialized iOS projects never receive the guide, even on re-init. The new test covers only an unmarked existing file.
- **Class: unsafe simulator targeting** — `docs/previews.md:76–77,304`, `user-docs/configuration.md:1305`, and `user-docs/mac-runner-evidence.md:17` still recommend `booted`. On a shared host this can operate on or capture another project's simulator, contrary to the new guide.

No further findings of this class were found after grepping: init templates, appendix callers, scaffold tests, simulator documentation and navigation.

## Edge cases
The wrapper requires every participant to honor the same lock. No live simulator session was performed.

## Suggestions
Capture the new guide and sidebar on phone and desktop.

## Verdict
needs some work — existing projects miss the guidance and simulator examples remain unsafe.

## Automated verification

- Browser console-error check (handoff evidence): **passed** — No blocking browser console errors in handoff evidence (2026-12-12T02:39:07.327Z).
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

