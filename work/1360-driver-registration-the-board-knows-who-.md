---
id: "1360"
title: "Driver registration: the board knows who is driving, warns when nobody is listening"
type: feature
status: done
priority: p2
area: [core, server]
merged_commit: 5c26617a8a0494bc380cc8a79df5eb0fab8fc791
assigned_to: ai
created_by: t@t
branch: feat/driver-registration-the-board-knows-who-
cli_override: cursor
model_override: composer-2.5
created_at: "2026-12-12T04:07:02Z"
updated_at: "2026-12-12T07:51:21Z"
last_close_out_gate_ms: 629160
last_close_out_gate_at: "2026-12-12T07:42:02.816Z"
review_passes: 2
review_rounds: 1
last_check_failure: "repoos check at 2026-12-12T05:20:52.021Z: repoos check failed: ui-smoke — UI smoke test failed: Timed out after 30000ms waiting for a visible fixture card .task-card[data-task-id=\"9001\"] after the board fetch settles (waitForFunction: Timeout 30000ms exceeded.)"
handoff_signal_retry_count: 2
engineer_stall_resume_log: "[{\"at\":\"2026-12-12T04:27:41.011Z\",\"reason\":\"clean-exit-without-handoff\"},{\"at\":\"2026-12-12T04:35:57.463Z\",\"reason\":\"clean-exit-without-handoff\"},{\"at\":\"2026-12-12T04:43:27.912Z\",\"reason\":\"clean-exit-without-handoff\"}]"
dev_error_count: 1
engineer_failover: "{\"cli\":\"opencode\",\"model\":\"opencode-go/deepseek-v4.1-flash\"}"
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
Scope narrowed (the warning, Settings control and UI display moved to a follow-up task). This task is done when:
- [ ] `repoos watch --needs-driver --as <name>` and `repoos driver register/unregister` record the driver (a lease); a new registration replaces the old one; the lease expires after missed heartbeats.
- [ ] `repoos driver brief` shows the registered driver and last seen (or "no driver" with no warning), and carries one short tip line: "Run `repoos watch --needs-driver` in the background instead of polling; use `--as <name>` so the board knows you are driving."
- [ ] Docs (`user-docs/cli.md`, `docs/driver-notes.md`, `docs/board-events-contract.md`) describe registration; any new API route has a CLI command or a reasoned parity exemption.
- [ ] Tests cover register, replace, expiry, and the no-driver case.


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
- 2026-12-12T04:53:23Z · body: Acceptance criteria (added 5, removed 7)
- 2026-12-12T04:53:32Z · needs_input
- 2026-12-12T04:53:36Z · message_queued at 2026-12-12T04:53:36.207Z
- 2026-12-12T04:54:38Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-12T05:13:45Z · body
- 2026-12-12T05:18:56Z · handoff_deferred: 1 queued message(s) must be read before review
- 2026-12-12T05:18:56Z · message_queued at 2026-12-12T05:18:56.407Z
- 2026-12-12T05:18:56Z · ↻ resuming engineer to read queued message
- 2026-12-12T05:18:56Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: no assistant message · stderr: (empty)
- 2026-12-12T05:18:56Z · message_delivered: 2 message(s)
- 2026-12-12T05:19:38Z · CTO nudge: held — handoff gate is running
- 2026-12-12T05:20:48Z · message_queued at 2026-12-12T05:20:48.396Z
- 2026-12-12T05:20:51Z · message_delivered: 1 message(s)
- 2026-12-12T05:52:38Z · agent exited with an error (codex) · Codex hit a provider quota or rate limit. Wait for the provider limit to reset, then retry. (CLI: You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at 5:07 PM.)
- 2026-12-12T05:52:38Z · engineer crash recovery: switched codex + gpt-6.1-terra → opencode + opencode-go/deepseek-v4.1-flash after 1/3 crashes in 30m · Codex hit a provider quota or rate limit. Wait for the provider limit to reset, then retry. (CLI: You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/codex/settings/usage to purchase m…
- 2026-12-12T05:52:41Z · needs_input
- 2026-12-12T05:53:10Z · message_queued at 2026-12-12T05:53:10.830Z
- 2026-12-12T05:54:41Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-12T05:58:11Z · cli_override, model_override
- 2026-12-12T06:06:27Z · body
- 2026-12-12T06:08:50Z · queued message undelivered for 16m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-12T06:08:53Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: no assistant message · stderr: (empty)
- 2026-12-12T06:08:53Z · message_delivered: 1 message(s)
- 2026-12-12T06:34:41Z · CTO nudge: held — handoff gate is running
- 2026-12-12T06:49:03Z · status active→review
- 2026-12-12T06:49:03Z · message_queued at 2026-12-12T06:49:03.840Z
- 2026-12-12T06:49:04Z · note: shots: skipped — Docs site skipped: no docs shot declared
- 2026-12-12T06:50:18Z · note: review pass 1: needs some work
- 2026-12-12T06:50:18Z · message_delivered: 1 message(s)
- 2026-12-12T06:50:19Z · status review→active
- 2026-12-12T06:58:46Z · body
- 2026-12-12T07:04:41Z · message_queued at 2026-12-12T07:04:41.639Z
- 2026-12-12T07:04:41Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-12T07:07:54Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-12T07:07:54Z · message_delivered: 1 message(s)
- 2026-12-12T07:16:09Z · body
- 2026-12-12T07:19:02Z · status active→review
- 2026-12-12T07:19:06Z · note: shots: skipped — Docs site skipped: no docs shot declared
- 2026-12-12T07:20:04Z · message_queued at 2026-12-12T07:20:04.230Z
- 2026-12-12T07:20:19Z · note: review pass 2: good to go
- 2026-12-12T07:31:29Z · close-out gate completed in 651s
- 2026-12-12T07:42:02Z · close-out gate completed in 629s
- 2026-12-12T07:42:31Z · status done→done, release:success
- 2026-12-12T07:51:21Z · message_dropped: 1 queued message(s) discarded — task is done
