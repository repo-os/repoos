---
task: "1357"
pass: 4
at: "2026-12-12T03:23:16.977Z"
agent: reviewer
cli: github copilot
model: default
branch: feat/shared-ios-simulator-reuse-one-per-host-
state: ok
tree_identity: "152ee4c6b:152ee4c6b5"
---
## Relevance
still relevant — iOS simulators remain outside the shared Android accounting.

## Evidence
Both current captures show the docs homepage, not the new guide; neither is blank. The recorded console has no errors.

## Bugs
- **Class: simulator lock bypass** — `docs/previews.md:79` terminates the app without the lock. A preview waiting for another user’s lock is reported running after 150 ms; stopping it can terminate that user’s app. `user-docs/configuration.md:1243–1246` also recommends an unlocked iOS preview lifecycle.
- **Class: simulator lock deadlock** — The screenshot commands in `docs/previews.md:309` and `user-docs/configuration.md:1308` wait for the lock already held by the foreground preview, so they cannot capture it and time out. `user-docs/mac-runner-evidence.md:17` has the same conflict.

No further findings of this class were found after grepping: simulator guide, preview lifecycle, screenshot recipes, init instructions, scaffold tests and docs navigation.

## Edge cases
The current-round engineering report is missing; the supplied report predates HEAD. No live simulator session was claimed.

## Suggestions
Capture the new guide and sidebar on phone and desktop.

## Verdict
needs some work — preview teardown bypasses the lock and screenshots deadlock against the preview.

## Automated verification

- Browser console-error check (handoff evidence): **passed** — No blocking browser console errors in handoff evidence (2026-12-12T03:09:41.490Z).
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

