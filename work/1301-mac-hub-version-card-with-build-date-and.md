---
id: "1301"
title: "Mac Hub: version card with build date and age, and a quick light/dark toggle"
type: feature
status: done
priority: p2
area: macos
merged_commit: 6cfde93b07e109ae921964eea1c49168b8a13d2d
assigned_to: ai
created_by: t@t
branch: feat/mac-hub-version-card-with-build-date-and
cli_override: codex
model_override: gpt-6-luna
created_at: "2026-11-29T07:53:04Z"
updated_at: "2026-11-29T08:29:00Z"
last_close_out_gate_ms: 1065759
last_close_out_gate_at: "2026-11-29T08:24:51.107Z"
review_passes: 1
---
## Problem

In the Mac Hub it is hard to tell how old the installed app is. Nick asked (2026-11-28) for a settings button, a light/dark toggle and a version card showing age, build time and whether a newer version exists, like the JaiNotes Mac app (third screenshot).

The first two screenshots come from an old installed Hub (0.5.55). Current source already has a **Settings** button in the sidebar footer under **Add server** (`HubSidebarSettingsButton`), and a settings window with a System / Light / Dark picker, version and build number, and **Check for Updates** (`HubSettingsView`). Build on these; do not add duplicates.

## Wanted

1. **Version card** in Hub Settings, replacing the repeated version text in "Updates" and "About" with one place:
- Version (and build number).
- Short commit.
- Build date and time, plus relative age (for example "3 days ago"), taken from the commit the app was built from.
- Update status with the existing **Check for Updates** and download actions.
2. **Quick light/dark toggle**: one icon button in the sidebar footer beside the existing Settings button that switches the Hub between light and dark. The System / Light / Dark picker stays in Settings and reflects the choice.

## Desired UX

Opening Settings, a person can read at a glance which version they run, how old it is and whether a newer one exists. One click in the sidebar switches light and dark. In the tab-strip layout the same toggle is reachable next to the existing Settings control.

## Acceptance criteria

- Commit and commit date are stamped into the app at build time, in both local builds and the release workflow. A build without them shows "Unknown" and does not fail.
- Opening Settings shows a recent update result, checking automatically if none is cached (the six-hour cache still applies); failures stay quiet and retryable. This changes today's on-demand-only behaviour, so update its comments, tests and docs.
- The Hub still never downloads or installs an update by itself.
- The toggle changes only the Hub shell, not any server's web theme, and persists across launches. From "System", the first click switches to the opposite of what is showing.
- Controls are keyboard accessible and labelled.
- Tests cover version/age formatting, missing build info and the toggle; `user-docs/macos-hub.md` is updated.

## Notes for AI

- Files: `macos/RepoOSHub/HubSettingsView.swift`, `HubUpdateCheck.swift`, `HubAppAppearance.swift`, `ServerSidebarView.swift`, `HubServerTabStrip.swift`; the macOS release workflow in `.github/workflows/`.
- macOS 13 compatible, no third-party dependencies. In-app auto-update is a separate existing task; do not add it here.
- Do not change `repoos.toml`.

## Screenshots

![hub-window](/api/tasks/1301/attachments/att_efaf914a-6615-4c50-8bfb-6e7b04ac2077.png)
![hub-settings-installed](/api/tasks/1301/attachments/att_de4ee1d3-534a-4e50-921b-5e87fcb931e5.png)
![jainotes-version-card](/api/tasks/1301/attachments/att_d5d228d0-7771-427f-b81f-7192a5ac5e0d.png)

## Activity

- 2026-11-29T07:53:04Z · created · t@t
- 2026-11-29T07:53:05Z · screenshots
- 2026-11-29T07:53:20Z · cli_override, model_override
- 2026-11-29T07:53:22Z · status inbox→ready
- 2026-11-29T07:53:24Z · status ready→active, branch
- 2026-11-29T07:59:42Z · body
- 2026-11-29T08:02:00Z · status active→review
- 2026-11-29T08:02:01Z · message_queued at 2026-11-29T08:02:01.073Z
- 2026-11-29T08:02:01Z · note: shots: skipped — Docs site skipped: no docs shot declared
- 2026-11-29T08:02:58Z · note: review pass 1: good to go
- 2026-11-29T08:24:51Z · close-out gate completed in 1066s
- 2026-11-29T08:24:55Z · status done→done, release:success
- 2026-11-29T08:29:00Z · message_dropped: 1 queued message(s) discarded — task is done
