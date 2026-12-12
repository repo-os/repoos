---
id: "1360"
title: "Driver registration: the board knows who is driving, warns when nobody is listening"
type: feature
status: active
needs_input: true
needs_input_reason: watchdog-stuck
needs_input_detail: "3 automatic resume(s) in this active episode did not produce a handoff — the engineer keeps ending its turn without one. Review the transcript and resume it manually; if the conversation is poisoned, reset it with `repoos start 1360 --fresh`."
debug_tldr: "The engineer kept exiting without a handoff after three automatic resumes — review its transcript and resume it manually, or reset the conversation with `repoos start 1360 --fresh`."
debug_tldr_at: "2026-12-12T04:52:07Z"
debug_tldr_key: "watchdog-stuck|3 automatic resume(s) in this active episode did not produce a handoff — the engineer keeps ending its turn without one. Review the transcript and resume it manually; if the conversation is poisoned, reset it with `repoos start 1360 --fresh`."
priority: p2
area: [core, server]
assigned_to: ai
created_by: t@t
branch: feat/driver-registration-the-board-knows-who-
created_at: "2026-12-12T04:07:02Z"
updated_at: "2026-12-12T04:52:07Z"
handoff_signal_retry_count: 2
engineer_stall_resume_log: "[{\"at\":\"2026-12-12T04:27:41.011Z\",\"reason\":\"clean-exit-without-handoff\"},{\"at\":\"2026-12-12T04:35:57.463Z\",\"reason\":\"clean-exit-without-handoff\"},{\"at\":\"2026-12-12T04:43:27.912Z\",\"reason\":\"clean-exit-without-handoff\"}]"
---
## Problem
RepoOS does not know whether a driver (an AI agent or a person) is driving a project. On squire (2026-12-12) three green reviews sat at the sign-off gate with nothing prompting anyone, and nothing on the board said "no driver is listening". Existing drivers also do not learn about new driver features such as `repoos watch --needs-driver`, because nothing in the product tells them.

## Desired UX
- The alert subscription is the registration: running `repoos watch --needs-driver [--as "<name>"]` records "driver listening since T, last seen T" (name optional, e.g. "claude on nick's laptop"). A heartbeat keeps last-seen current while the subscription is open.
- A driver can also register explicitly (`repoos driver register --as "<name>"`) and unregister. A new registration replaces the old one, so a changed AI driver just registers again.
- A driver is OPTIONAL. Many projects have an AI driver, but some have none (a human only). With no driver registered the board must not nag by default and nothing breaks. The warning below only appears when `driver.expected = true` in `repoos.toml` or the user turns it on in Settings.
- When a driver is expected and work needs one (a green review, a needs-input task, a failed close-out) and nobody has been listening for N minutes (default 30, configurable), show "no driver is listening" in the attention feed, the dashboard and the driver brief, and send the usual notification once.
- The driver brief and the dashboard show who is registered and when they were last seen. The brief also carries one short tip line for drivers: "Run `repoos watch --needs-driver` in the background instead of polling; use `--as <name>` so the board knows you are driving."

## Acceptance criteria
- [ ] `repoos watch --needs-driver --as <name>` and `repoos driver register/unregister` record the driver; a new registration replaces the old one; the record expires after missed heartbeats.
- [ ] The brief, `repoos status` and the dashboard show the registered driver and last seen, or "no driver" without any warning when `driver.expected` is false.
- [ ] With `driver.expected = true`, a green review or other driver-needed item that waits longer than the threshold with no live driver raises one "no driver is listening" attention item and one notification, and clears when a driver registers.
- [ ] The brief includes the watch tip line.
- [ ] A Settings control for `driver.expected` and the threshold (user-facing `repoos.toml` settings need one), with a test.
- [ ] Docs: `user-docs/cli.md`, `docs/driver-notes.md` and `docs/board-events-contract.md` describe registration; a new API route has a CLI command or a reasoned parity exemption.
- [ ] Tests cover register, replace, expiry, the optional (no driver) case and the warning.

## Notes for AI
Builds on the existing `repoos watch --needs-driver` (src/commands/watch.ts, driver brief in src/core/driver-brief.ts and src/server/driver-brief.ts). Keep it small: no auth changes, and registration is advisory (it never blocks a command). State lives server-side under `.repoos/`, gitignored. Do not edit existing projects' AGENTS.md; the brief tip is how existing drivers learn about it.

## Activity

- 2026-12-12T04:07:02Z · created · t@t
- 2026-12-12T04:07:08Z · status inbox→ready
- 2026-12-12T04:07:11Z · status ready→active, branch
- 2026-12-12T04:08:29Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: Task #1360 is **not implemented**. I traced the existing watch, driver brief, and attention-feed paths, but did not complete the registration, warning, notification, Settings, or dashboard changes. No files were left changed, and I did not… · stderr: Reading additional input from stdin...
- 2026-12-12T04:15:39Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: Task #1360 is still incomplete, so I have not requested handoff. The worktree now contains a driver lease store, registration API routes, CLI registration commands, and watch heartbeats. The focused lease-store test and TypeScript check pa… · stderr: Reading additional input from stdin...
- 2026-12-12T04:22:35Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: Task #1360 remains incomplete, so I cannot request handoff. The worktree now includes the advisory lease store, registration routes and CLI commands, watch heartbeats, brief output, and documentation for those pieces. The focused lease-sto… · stderr: Reading additional input from stdin...
- 2026-12-12T04:27:41Z · watchdog: auto-resumed engineer after a clean exit without a handoff · resume 1/3
- 2026-12-12T04:30:53Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: Task #1360 is **not complete**, so I have not requested handoff. The existing changes implement driver leases, registration endpoints, and watch heartbeats. I updated the CLI help and tightened `--as` argument validation. The registration … · stderr: Reading additional input from stdin... 2026-12-12T04:30:50.967816Z ERROR codex_core::session: failed to record rollout items: thread 01a26881-c79f-71c1-bd48-8a993f451f04 not found
- 2026-12-12T04:35:57Z · watchdog: auto-resumed engineer after a clean exit without a handoff · resume 2/3
- 2026-12-12T04:38:17Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: Task #1360 remains active and is **not ready for handoff**. The existing changes cover driver leases, CLI registration and watch heartbeats, but the warning and notification lifecycle, settings controls, dashboard and `repoos status` displ… · stderr: Reading additional input from stdin...
- 2026-12-12T04:43:27Z · watchdog: auto-resumed engineer after a clean exit without a handoff · resume 3/3
- 2026-12-12T04:46:41Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: Task #1360 remains incomplete and active. The existing changes implement driver registration, replacement, heartbeat expiry, CLI commands, and the brief’s driver line and tip. The delayed warning and notification, status and dashboard disp… · stderr: Reading additional input from stdin...
- 2026-12-12T04:52:00Z · watchdog: escalated to needs_input · 3 automatic resume(s) in this active episode produced no handoff
