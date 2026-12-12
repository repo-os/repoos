---
task: "1357"
pass: 3
at: "2026-12-12T02:52:37.358Z"
agent: reviewer
cli: github copilot
model: default
branch: feat/shared-ios-simulator-reuse-one-per-host-
state: ok
tree_identity: "fc106188a:fc106188a"
---
## Relevance
still relevant — shared Android accounting does not cover iOS simulators.

## Evidence
Both captures show the docs homepage, not the new guide; neither is blank. The recorded console has no errors. The evidence matches the implementation tree.

## Bugs
- **Class: simulator lock bypass** — The preview recipe in `docs/previews.md:77–78` uses the shared device without holding the wrapper lock for the preview’s lifetime, allowing a test to modify it concurrently. Screenshot recipes in `docs/previews.md:307`, `user-docs/configuration.md:1308`, and `user-docs/mac-runner-evidence.md:17` also bypass the lock.

No further findings of this class were found after grepping: simulator guide, preview and screenshot recipes, init instructions, scaffold tests and docs navigation.

## Edge cases
Earlier instruction-registration and explicit-UDID findings were fixed. No live simulator session was claimed.

## Suggestions
Capture the new guide and sidebar on phone and desktop.

## Verdict
needs some work — shared-device recipes bypass the exclusive-use lock.

## Automated verification

- Browser console-error check (handoff evidence): **passed** — No blocking browser console errors in handoff evidence (2026-12-12T02:51:33.097Z).
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

