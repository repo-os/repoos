---
task: "1302"
pass: 2
at: "2026-11-29T08:45:30.648Z"
agent: reviewer
cli: cursor
model: composer-2.5
branch: feat/mac-hub-tell-me-when-a-new-version-is-av
state: ok
tree_identity: "411ac1921:"
---
## Verdict

`good to go` — Round-1 marker regression is fixed; diff matches the acceptance criteria.

## Relevance

`still relevant` — Background checks, markers, notifications, and docs close the gap left by Settings-only checks in #1301.

## Evidence

None

## Bugs

None found

No further findings of this class were found after grepping: `HubAppState.checkHubUpdates`, `HubSettingsView.checkForUpdates`, `HubUpdateScheduler.checkIfOverdue`, `HubNotificationDelegate.notifyUpdateAvailable` / `didReceive`, `ServerSidebarView`, `HubServerTabStrip`, `HubUpdateResult.retainingConfirmedUpdate`, branch diff for bare `node`/`npm`/`npx`.

## Edge cases

Pass-1 **transient-failure marker preservation** is fixed: `HubSettingsView` no longer writes `.checking` into shared `hubUpdateResult`; `retainingConfirmedUpdate` plus unit test guard `.available` through manual refresh failures. Notifications fire only from `HubUpdateScheduler`, not manual Settings discovery (marker still updates). Failed auto-checks stamp `lastAutomaticUpdateCheck` before the network call, so same-day wakes skip retry until the 24h window—consistent with `isOverdue` tests and the spec. `hubUpdateResult` is in-memory only, so markers reappear after the post-launch delay. Engineering report source `411ac192` predates HEAD `950f8bc` by bookkeeping-only commits; implementation matches the round-2 fix.

## Suggestions

None

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

