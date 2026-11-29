---
task: "1302"
pass: 1
at: "2026-11-29T08:39:32.305Z"
agent: reviewer
cli: cursor
model: composer-2.5
branch: feat/mac-hub-tell-me-when-a-new-version-is-av
state: ok
tree_identity: "4516779b8:"
---
## Verdict

`needs some work` — manual “Check for Updates” can clear the Settings marker after a transient failure even when an update was already confirmed.

## Relevance

`still relevant` — background checks, wake catch-up, and notification routing address the stated gap on top of #1301.

## Evidence

None

## Bugs

- **Class: transient-failure marker preservation** — `HubSettingsView.checkForUpdates` calls `setHubUpdateChecking()` before `HubAppState.checkHubUpdates`, so during a failed refresh `hubUpdateResult` is `.checking`, not `.available`, and the `couldNotCheck` branch does not restore the prior outcome (`HubAppState.swift` ~84–88, `HubSettingsView.swift` ~209–215). Sidebar/tab markers and VoiceOver labels drop until a later successful check.

No further findings of this class were found after grepping: `HubAppState.checkHubUpdates`, `HubSettingsView.checkForUpdates`, `HubUpdateScheduler.checkIfOverdue`, `ServerSidebarView` / `HubServerTabStrip` marker bindings, `HubNotificationDelegate.notifyUpdateAvailable`.

## Edge cases

Automatic checks preserve `.available` through `couldNotCheck`; only the Settings button path regresses. Notifications are enqueued only from the scheduler, so a rare manual-only discovery before the next overdue automatic check may delay notification up to ~24h while the marker still appears. Failed automatic checks back off via persisted `lastAutomaticUpdateCheck` (no immediate relaunch retry).

## Suggestions

None

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

