---
id: "1304"
title: "macOS Hub: show registered RepoOS projects on the tailnet, not only local running servers"
type: feature
status: done
priority: p2
area: macos
story: MacOS Native App
merged_commit: eca774b6049e1acd11862297a1c22d2804f61f2e
assigned_to: ai
created_by: hello@repoos.org
branch: feat/macos-hub-show-registered-repoos-project
model_override: gpt-6.1-terra
pm_cli_override: cursor
pm_model_override: grok-4.7-low
created_at: "2026-11-30T19:38:14Z"
updated_at: "2026-12-02T13:36:00Z"
last_close_out_gate_ms: 1208510
last_close_out_gate_at: "2026-12-01T00:25:16.746Z"
review_passes: 1
handoff_signal_retry_count: 2
engineer_stall_resume_log: "[{\"at\":\"2026-11-30T20:47:51.451Z\",\"reason\":\"clean-exit-without-handoff\"},{\"at\":\"2026-11-30T20:54:21.525Z\",\"reason\":\"clean-exit-without-handoff\"},{\"at\":\"2026-11-30T21:19:24.158Z\",\"reason\":\"clean-exit-without-handoff\"}]"
---
on repooshub native android app we're able to show all repoos projects on tailscale servers as well (when logged in to a tailscale network), so can we do the same on the macos native repoohub app too? currently we only have the ability in the mac app to show local repoos running projects I think. ideally we could show all registered repoos projects on all tailscale servers (actively running or not).

## Problem
RepoOS Hub on Android can list RepoOS projects that live on other machines in the signed-in Tailscale tailnet. The macOS Hub cannot. Its Add server sheet only runs local discovery (`macos/RepoOSHub/LocalServerDiscovery.swift`, wired from `ServerEditorSheet.swift`) and shows servers listening on this Mac. A project registered on another tailnet machine (bee, thinkpad, mini, and so on) never appears, so each HTTPS MagicDNS URL has to be typed by hand.

The phone does not scan the network itself. After #1127 and #1153 it asks one server it already trusts (`GET /api/servers/tailnet`, shared implementation in `src/core/tailnet-servers.ts`, same data as `repoos servers --tailscale`). That path is what the Mac app is missing. The request (task #1304, created 2026-11-30T19:38:14Z, screenshot `att_6eaaef69-a71f-42e7-b8d6-0ae984ffb021`) also asks for every registered project on those machines, including ones that are not actively serving, not only processes that answer a health check right now.

## Desired UX
In the macOS Hub Add server sheet, next to the existing local list, a Find servers on my tailnet action asks one already-saved server for the tailnet list. Results show project name, host, and URL, mark ones already saved, and distinguish running from registered-but-not-running. The user picks which to add; nothing is saved automatically. If Tailscale is off, discovery is disabled, or the trusted server cannot see peers, the sheet says so in one sentence and manual URL entry still works.

## Acceptance criteria
- The macOS Add server sheet still lists locally running RepoOS servers as it does today, and adds a tailnet section fed by `GET /api/servers/tailnet` on one saved server (the same endpoint Android uses). The app does not shell out to `tailscale` or SSH, and it does not scan the LAN.
- Each row shows project name, host, and an HTTPS URL the WebView can open. Rows already in the Hub registry are marked saved and are not added twice. The user chooses which new rows to add; each add still goes through the existing reachability check.
- Registered projects that are not currently listening still appear, marked not running, when the peer's server registry reports them. A peer that cannot be checked is grouped separately with the reason the shared discovery already returns (the #1153 shape), not as a fake project row. Phones and other non-server peers stay hidden.
- If no saved server exists, Tailscale is unavailable, or the endpoint is disabled, the sheet shows a short explanation and leaves manual add working.
- Unit tests in `macos/RepoOSHubTests` cover merge and de-dupe against the saved list, the not-running marker, and the empty and error cases, using a fake tailnet response. No live tailnet, device, or account is required for the gate.
- User-facing Hub docs that describe macOS server add (the Hub architecture doc or the macOS Hub user doc that already mentions local discovery) mention the tailnet import and that the Mac asks a trusted server rather than scanning.

## Notes for AI
Start from `macos/RepoOSHub/ServerEditorSheet.swift` and `LocalServerDiscovery.swift`. Mirror the Android flow in `mobile/src/tailnet.ts` (call the trusted server, multi-select, skip duplicates) but keep the Swift UI and the existing local-discovery section. Reuse `GET /api/servers/tailnet` and `src/core/tailnet-servers.ts`; do not add a second discovery implementation. If that endpoint today only returns listeners that answered a probe, extend the shared collector so a peer's registered-but-stopped projects from `repoos servers --json` are included and flagged not running, and update the Android client only if its row model would otherwise drop them. #1127 and #1153 are done; this task does not depend on them. Build with the Hub scheme and run `RepoOSHubTests`. Do not claim a live tailnet session. Do not touch `repoos.toml`. Area is macos; story is MacOS Native App.

## Original prompt

on repooshub native android app we're able to show all repoos projects on tailscale servers as well (when logged in to a tailscale network), so can we do the same on the macos native repoohub app too? currently we only have the ability in the mac app to show local repoos running projects I think. ideally we could show all registered repoos projects on all tailscale servers (actively running or not).

## Screenshots

![Screenshot-2026-12-01-at-04.34.54](/api/tasks/1304/attachments/att_6eaaef69-a71f-42e7-b8d6-0ae984ffb021.png)

## Activity

- 2026-11-30T19:38:14Z · created · hello@repoos.org
- 2026-11-30T19:38:18Z · screenshots
- 2026-11-30T19:41:17Z · note: Freeform PM run failed: the opencode agent timed out after 180s
- 2026-11-30T19:41:18Z · needs_input
- 2026-11-30T19:46:12Z · pm_cli_override
- 2026-11-30T19:47:16Z · pm_model_override
- 2026-11-30T19:47:29Z · model_override
- 2026-11-30T19:47:43Z · status draft→inbox
- 2026-11-30T19:47:48Z · needs_input
- 2026-11-30T19:50:20Z · title, area, story, body: Problem (added)
- 2026-11-30T19:50:21Z · needs_input
- 2026-11-30T19:50:33Z · body: Desired UX (added)
- 2026-11-30T19:50:37Z · body: Acceptance criteria (added)
- 2026-11-30T19:50:41Z · body: Notes for AI (added)
- 2026-11-30T19:50:41Z · needs_input
- 2026-11-30T19:51:46Z · status inbox→ready
- 2026-11-30T19:51:58Z · status ready→active, branch
- 2026-11-30T20:01:27Z · body
- 2026-11-30T20:05:15Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: The implementation is **not ready for handoff**. The Add server sheet now queries a saved server for tailnet results, marks saved and stale entries, and uses the existing reachability check when adding a server. The peer endpoint also incl… · stderr: Reading additional input from stdin...
- 2026-11-30T20:19:32Z · body
- 2026-11-30T20:23:46Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: The revised implementation passes `RepoOSHubTests` and the scoped `repoos check`, but it is **not ready for handoff**. Projects without an HTTPS mapping now remain visible. Path-prefixed Tailscale Serve URLs still cannot be added: the Mac … · stderr: (empty)
- 2026-11-30T20:34:29Z · body
- 2026-11-30T20:37:16Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: The Mac Hub now has a tailnet discovery section that asks a saved server for projects, marks saved and stopped entries, and shows peer failures separately. The macOS Hub test suite passed, and remote validation passed. The task remains **a… · stderr: Reading additional input from stdin...
- 2026-11-30T20:42:45Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: The worktree is clean and the latest scoped check passed, but the task is still incomplete, so I cannot request a clean handoff. Path-prefixed Tailscale Serve URLs remain unsupported by the Mac Hub, and the web app itself builds with `/` a… · stderr: Reading additional input from stdin...
- 2026-11-30T20:47:51Z · watchdog: auto-resumed engineer after a clean exit without a handoff · resume 1/3
- 2026-11-30T20:49:10Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: The existing implementation adds tailnet discovery to the macOS Add server sheet, and the RepoOSHubTests suite passed in this run. No live tailnet session was tested. The task remains incomplete for two cases: - A normal server shutdown re… · stderr: Reading additional input from stdin...
- 2026-11-30T20:54:21Z · watchdog: auto-resumed engineer after a clean exit without a handoff · resume 2/3
- 2026-11-30T20:55:22Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: The implementation is **not ready for handoff**. The checkpointed changes add tailnet discovery and expose stale registry entries, but they do not satisfy the full request. The Mac Hub currently rejects path-prefixed server URLs, while Tai… · stderr: Reading additional input from stdin...
- 2026-11-30T21:00:39Z · CTO action: restart-stalled-agent (fresh) · agent exited without emitting the handoff signal
- 2026-11-30T21:10:15Z · body
- 2026-11-30T21:14:11Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: Implemented tailnet discovery in the macOS Hub, including stopped installed services reported by peers. The Hub scheme and tests passed in Xcode, and `REPOOS_CHECK_CHANGED=main repoos check` passed. The task is **not ready for handoff**: t… · stderr: Reading additional input from stdin...
- 2026-11-30T21:19:24Z · watchdog: auto-resumed engineer after a clean exit without a handoff · resume 3/3
- 2026-11-30T21:27:36Z · body
- 2026-11-30T21:35:30Z · CTO nudge: held — handoff gate is running
- 2026-11-30T21:35:45Z · status active→review
- 2026-11-30T21:35:45Z · message_queued at 2026-11-30T21:35:45.498Z
- 2026-11-30T21:35:45Z · note: shots: skipped — Docs site skipped: no docs shot declared
- 2026-11-30T21:38:02Z · note: review pass 1: good to go
- 2026-12-01T00:25:16Z · close-out gate completed in 1209s
- 2026-12-01T00:27:01Z · status done→done, release:success
- 2026-12-02T13:36:00Z · message_dropped: 1 queued message(s) discarded — task is done
