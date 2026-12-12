---
task: "1357"
pass: 5
at: "2026-12-12T04:05:01.392Z"
agent: reviewer
cli: github copilot
model: default
branch: feat/shared-ios-simulator-reuse-one-per-host-
state: ok
tree_identity: "e2ed03531:e2ed035315"
---
## Relevance
still relevant — iOS simulators remain outside shared-device accounting.

## Evidence
Both captures show the docs homepage, not the new guide; neither is blank. The recorded console has no errors. The engineering report matches the reviewed implementation tree.

## Bugs
- **Class: screenshot lifecycle** — `docs/previews.md:311` and `user-docs/configuration.md:1308` launch an already-installed app without building or installing the current worktree, then capture immediately. Shots can show stale code or a launch screen; a clean device has no app to launch.
- **Class: capture prerequisite registration** — Both recipes invoke `ios-sim` but declare only `xcrun` in `requires`. If the wrapper is missing, capture fails instead of producing the documented missing-tool skip.

No further findings of this class were found after grepping: simulator guide, preview and capture recipes, shot-command prerequisite handling.

## Edge cases
The lock requires cooperation; no live simulator session was claimed. Prior instruction-registration and lock-deadlock findings were addressed.

## Suggestions (non-blocking)
Capture the new guide and navigation on phone and desktop.

## Verdict
needs some work — screenshot recipes can capture stale code or fail on a clean device.

## Automated verification

- Browser console-error check (handoff evidence): **passed** — No blocking browser console errors in handoff evidence (2026-12-12T04:03:48.580Z).
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

