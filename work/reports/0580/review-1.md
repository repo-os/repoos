---
task: "0580"
pass: 1
at: "2026-12-12T20:06:35.439Z"
agent: reviewer
cli: codex
model: gpt-6.1-terra
branch: feat/integrate-sparkle-2-for-in-app-auto-upda
state: ok
tree_identity: "752c781f7:"
---
## Relevance

**still relevant** — Existing Hub releases do not provide in-app installation through Sparkle.

## Evidence

No handoff screenshot or concrete manual visual check records the new app-menu item. The engineering report matches the implementation tree; production signing and real-Mac update verification remain in held task #1365.

## Bugs

- **Class: version ordering** — [.github/workflows/macos-hub.yml](/Users/nick/code/nick/repoos-worktrees/feat/integrate-sparkle-2-for-in-app-auto-upda/.github/workflows/macos-hub.yml:170) strips the prerelease suffix from `CURRENT_PROJECT_VERSION`. Thus `v1.2.3-rc.1` and `v1.2.3` both have build version `1.2.3`. A prerelease Hub uses the stable feed but Sparkle cannot recognize the corresponding stable release as newer, so that user is stranded until a later version.

No further findings of this class were found after grepping: release version assignment, channel selection, appcast generation, release documentation, and workflow tests.

## Edge cases

Key provisioning, notarization, publication, and installation require the held human follow-up. The server reports only the task’s own bookkeeping file conflicts with main.

## Suggestions

Capture the native **Check for Updates** menu item or record a manual visual check; handoff has no visual evidence.

## Verdict

needs some work — Prerelease builds can miss the corresponding stable update.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

