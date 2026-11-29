---
id: "1302"
title: "Mac Hub: tell me when a new version is available"
type: feature
status: done
priority: p2
area: macos
depends_on: ["1301"]
merged_commit: 8cbb695f08293706fa319f631a43a31c0babfb1e
assigned_to: ai
created_by: t@t
branch: feat/mac-hub-tell-me-when-a-new-version-is-av
cli_override: codex
model_override: gpt-6-luna
created_at: "2026-11-29T07:55:53Z"
updated_at: "2026-11-29T13:34:20Z"
last_close_out_gate_ms: 1070221
last_close_out_gate_at: "2026-11-29T09:04:47.650Z"
review_passes: 2
review_rounds: 1
---
## Problem

The Mac Hub never checks for updates on its own. On 2026-11-28 Nick found the installed Hub was 0.5.55 while 0.5.95 was released, and nothing had said so. #1301 adds a check when Settings opens, which still needs the person to go looking.

## Desired UX

When a newer stable Hub is released, the person finds out without opening anything: one macOS notification, and a visible marker on the sidebar's Settings control (and the matching control in the tab-strip layout). Clicking either leads to the update in Settings, with the existing download action.

## Acceptance criteria

- The Hub checks shortly after launch and then about once a day while running, including after the Mac wakes from sleep when a check is overdue. Checks never delay launch.
- One notification per new version, remembered across launches. It respects the Hub's "Native notifications" setting and macOS notification permission; the marker shows either way.
- The marker stays until the installed version is current.
- Failed checks (offline, rate limited, bad response) are silent, retried later, and never reported as an update. Only stable releases are offered; the existing result caching and `HubUpdateCheck` evaluation are reused.
- The Hub does not download or install anything by itself.
- The marker is announced to VoiceOver.
- Tests cover scheduling, once-per-version notification and failure handling; `user-docs/macos-hub.md` and code comments that say checks are on demand only are updated.

## Notes for AI

- Files: `macos/RepoOSHub/HubUpdateCheck.swift`, `HubSettingsView.swift`, `ServerSidebarView.swift`, `HubServerTabStrip.swift`, `HubNotificationDelegate.swift`, `RepoOSHubApp.swift`.
- Build on what #1301 added. macOS 13 compatible, no third-party dependencies.
- Automatic installation (Sparkle, #0580) is out of scope.
- Do not change `repoos.toml`.

## Activity

- 2026-11-29T07:55:53Z · created · t@t
- 2026-11-29T08:28:54Z · cli_override, model_override
- 2026-11-29T08:28:56Z · status inbox→ready
- 2026-11-29T08:28:58Z · status ready→active, branch
- 2026-11-29T08:33:27Z · body
- 2026-11-29T08:36:34Z · body
- 2026-11-29T08:38:53Z · status active→review
- 2026-11-29T08:38:53Z · message_queued at 2026-11-29T08:38:53.491Z
- 2026-11-29T08:38:53Z · note: shots: skipped — Docs site skipped: no docs shot declared
- 2026-11-29T08:39:32Z · note: review pass 1: needs some work
- 2026-11-29T08:39:32Z · message_delivered: 1 message(s)
- 2026-11-29T08:39:32Z · status review→active
- 2026-11-29T08:43:13Z · body
- 2026-11-29T08:44:31Z · CTO nudge: held — handoff gate is running
- 2026-11-29T08:44:48Z · status active→review
- 2026-11-29T08:44:48Z · message_queued at 2026-11-29T08:44:48.867Z
- 2026-11-29T08:44:48Z · note: shots: skipped — Docs site skipped: no docs shot declared
- 2026-11-29T08:45:30Z · note: review pass 2: good to go
- 2026-11-29T09:04:47Z · close-out gate completed in 1070s
- 2026-11-29T09:04:52Z · status done→done, release:success
- 2026-11-29T13:34:20Z · message_dropped: 1 queued message(s) discarded — task is done
