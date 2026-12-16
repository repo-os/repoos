---
id: "1370"
title: "Move a RepoOS project to another host: documented, scripted, with rollback"
type: feature
status: done
priority: p1
area: [cli, infra]
merged_commit: 5e9745eb72b2a6f53892f22e5286f768da630533
assigned_to: ai
created_by: t@t
branch: feat/move-a-repoos-project-to-another-host-do
cli_override: codex
model_override: gpt-6-luna
created_at: "2026-12-15T16:33:32Z"
updated_at: "2026-12-16T16:12:27Z"
last_close_out_gate_ms: 430564
last_close_out_gate_at: "2026-12-16T16:01:26.898Z"
review_passes: 6
last_check_failure: "repoos check at 2026-12-16T15:34:53.953Z: repoos check failed: reused check inputs changed during handoff — run the check again"
review_rounds: 2
handoff_signal_retry_count: 1
---
## Problem
There is no supported way to move a self-hosted RepoOS project from one machine to another. The pieces exist (`repoos service install`, remote engineers and runners, shared-host guides) but the move is a manual recipe. The repoos project itself is overloading the Mac it runs on (load average 300-600, handoffs and close-outs timing out for days), and a new machine is coming onto the tailscale network, so the move needs to be easy and safe.

## Acceptance criteria
- [ ] A tested user guide (user-docs/) covers moving a project to another host end to end: clone, `.env` and secrets, worktrees and gitignored state that must travel, service install, port, tailscale name, and re-pointing the CLI, app and Remote Control.
- [ ] A `repoos move` command or script automates the safe parts: preflight on the destination (bun, git, disk, ports), copying the non-git state, installing the service, and a health check; it never deletes the source.
- [ ] It refuses to run while tasks are active, in review or closing out, and says why.
- [ ] A rollback section and command restore the source host as the server.
- [ ] Verified by moving a small test project between two hosts on this tailscale network; anything that needs a human or a new machine is a held human task.

## Notes for AI
Read docs/adr/0009-remote-engineer-sessions.md, user-docs/remote-engineers.md and the service commands first. Never run this against the live repoos project; use a scratch project. Do not touch other projects' servers (tiao, jainotes, laisen, neung, squire). No Claude model for any RepoOS role.

## Activity

- 2026-12-15T16:33:32Z · created · t@t
- 2026-12-15T17:07:47Z · status inbox→ready
- 2026-12-16T11:55:38Z · cli_override, model_override
- 2026-12-16T11:55:41Z · status ready→active, branch
- 2026-12-16T12:08:39Z · body
- 2026-12-16T12:15:46Z · body
- 2026-12-16T12:18:50Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: The scoped check passes on the latest tree, including build, lint, tests, UI smoke, and user-docs link checks. I’m stopping without requesting handoff because the migration command is not safe enough to call complete. It doesn’t clone Git … · stderr: Reading additional input from stdin... 2026-12-16T12:02:21.562612Z ERROR codex_core::tools::router: error=apply_patch verification failed: Failed to find expected lines in /Users/nick/code/nick/repoos-worktrees/feat/move-a-repoos-project-to-another-host-do/user-docs/cli.md: ## Running it ### `repoos service` / `repoos…
- 2026-12-16T12:32:44Z · body
- 2026-12-16T12:40:32Z · body
- 2026-12-16T12:45:18Z · body
- 2026-12-16T12:48:40Z · CTO nudge: held — handoff gate is running
- 2026-12-16T12:48:56Z · status active→review
- 2026-12-16T12:48:56Z · message_queued at 2026-12-16T12:48:56.696Z
- 2026-12-16T12:48:57Z · note: shots: skipped — Docs site skipped: no docs shot declared
- 2026-12-16T12:53:32Z · note: review pass 1: needs some work
- 2026-12-16T12:53:33Z · message_delivered: 1 message(s)
- 2026-12-16T12:53:34Z · status review→active
- 2026-12-16T13:13:13Z · body
- 2026-12-16T13:18:41Z · CTO nudge: held — handoff gate is running
- 2026-12-16T13:22:44Z · status active→review
- 2026-12-16T13:22:44Z · message_queued at 2026-12-16T13:22:44.629Z
- 2026-12-16T13:22:44Z · note: shots: skipped — Docs site skipped: no docs shot declared
- 2026-12-16T13:31:18Z · note: review pass 2: needs some work
- 2026-12-16T13:31:19Z · message_delivered: 1 message(s)
- 2026-12-16T13:31:19Z · status review→active
- 2026-12-16T13:41:18Z · body
- 2026-12-16T13:48:41Z · CTO nudge: held — handoff gate is running
- 2026-12-16T13:50:49Z · status active→review
- 2026-12-16T13:50:50Z · message_queued at 2026-12-16T13:50:50.261Z
- 2026-12-16T13:50:50Z · note: shots: skipped — Docs site skipped: no docs shot declared
- 2026-12-16T13:54:14Z · note: review pass 3: needs some work
- 2026-12-16T13:54:15Z · needs_input
- 2026-12-16T14:12:15Z · status review→active
- 2026-12-16T14:12:26Z · message_delivered: 1 message(s)
- 2026-12-16T14:20:39Z · body
- 2026-12-16T14:27:21Z · body
- 2026-12-16T14:31:41Z · status active→review
- 2026-12-16T14:31:42Z · note: shots: skipped — Docs site skipped: no docs shot declared
- 2026-12-16T14:35:36Z · message_queued at 2026-12-16T14:35:36.486Z
- 2026-12-16T14:35:37Z · note: review pass 4: needs some work
- 2026-12-16T14:35:37Z · needs_input
- 2026-12-16T14:35:37Z · needs_input
- 2026-12-16T14:35:39Z · message_delivered: 1 message(s)
- 2026-12-16T14:52:28Z · needs_input
- 2026-12-16T14:52:44Z · body
- 2026-12-16T14:57:27Z · message_queued at 2026-12-16T14:57:27.408Z
- 2026-12-16T15:12:12Z · note: message interrupts in-flight review — delivering to engineer first
- 2026-12-16T15:12:12Z · status review→active
- 2026-12-16T15:12:12Z · note: follow-up message — moved from review to active so work can be committed and re-handoffed
- 2026-12-16T15:12:13Z · message_delivered: 1 message(s)
- 2026-12-16T15:26:34Z · body
- 2026-12-16T15:30:56Z · status active→review
- 2026-12-16T15:30:58Z · note: shots: skipped — Docs site skipped: no docs shot declared
- 2026-12-16T15:34:50Z · message_queued at 2026-12-16T15:34:50.495Z
- 2026-12-16T15:34:51Z · note: review pass 5: good to go
- 2026-12-16T15:34:53Z · message_delivered: 1 message(s)
- 2026-12-16T15:36:10Z · status review→active
- 2026-12-16T15:41:20Z · body
- 2026-12-16T15:43:01Z · note: handoff requested (ui-review)
- 2026-12-16T15:43:43Z · CTO nudge: held — handoff gate is running
- 2026-12-16T15:49:47Z · status active→review
- 2026-12-16T15:49:48Z · message_queued at 2026-12-16T15:49:48.206Z
- 2026-12-16T15:49:48Z · note: shots: skipped — Docs site skipped: no docs shot declared
- 2026-12-16T15:50:56Z · note: review pass 6: good to go
- 2026-12-16T16:01:26Z · close-out gate completed in 431s
- 2026-12-16T16:03:05Z · status done→done, release:success
- 2026-12-16T16:12:27Z · message_dropped: 1 queued message(s) discarded — task is done
