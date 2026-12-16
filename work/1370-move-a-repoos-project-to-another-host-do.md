---
id: "1370"
title: "Move a RepoOS project to another host: documented, scripted, with rollback"
type: feature
status: active
priority: p1
area: [cli, infra]
assigned_to: ai
created_by: t@t
branch: feat/move-a-repoos-project-to-another-host-do
cli_override: codex
model_override: gpt-6-luna
created_at: "2026-12-15T16:33:32Z"
updated_at: "2026-12-16T12:15:46Z"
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
