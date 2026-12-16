# Move a RepoOS project to another host

This procedure keeps the source checkout intact until the destination has passed its health check. Use a quiet window: `repoos move prepare` refuses while task files are `active`, `review`, or closing out. Do not run it against the RepoOS project that hosts your live control plane; rehearse with a disposable project first.

## Prepare the destination

Install Bun, Git, SSH access and rsync on the destination. Ensure the destination disk has room for the checkout and runtime cache, and choose an unused service port. Give the host a stable Tailscale MagicDNS name and confirm `ssh user@host` works. The command checks Bun, Git, rsync and destination writability; verify available disk space and the port yourself before cutover.

From the source project root:

```sh
repoos move prepare user@new-host:/srv/my-project
```

The command copies the checkout excluding `.git`, `node_modules`, generated `dist`, and transient RepoOS locks, then transfers `.repoos` runtime state. The service install and health check run on the destination. The source is never deleted or stopped. Git history and branches must be available on the destination: use a normal clone there when the source has unpushed commits, and preserve its `.git` directory rather than treating this copy as a replacement for Git history. Reinstall dependencies and build from source if required.

Copy `.env` separately using a secure channel and restrictive permissions (for example `scp`, then `chmod 600`). Never put secrets in shell arguments, task files, or this guide. Check project secret files and any configured external secret provider; re-enter values through the supported RepoOS secret interface if they are not in `.env`.

Inspect `.repoos` for project-specific state and verify the destination's worktree layout. Linked worktrees cannot be copied as ordinary directories: preserve the source Git repository and worktree metadata, or recreate linked worktrees from their branches after the clone. Do not start the destination while any task is active, under review, or in close-out.

## Cut over

Confirm the destination service port with `repoos service status` and `repoos service health` from the destination checkout. Point the CLI's server selection, browser/app bookmark, and Remote Control connection at `http://<tailscale-name>:<port>` (or your configured TLS/tunnel URL). Check login, board counts, task details, attachments, and a harmless read-only page from a second device. Then stop the source service with `repoos service stop`; keep its checkout, `.env`, and runtime data until the rollback window expires.

## Roll back

If destination checks fail, stop the destination service first. On the source host, run `repoos service start` (or `repoos service install` then `repoos service start` if it was not previously managed). Restore the CLI, app and Remote Control endpoints to the source Tailscale name and port, then verify `repoos service health`. The helper deliberately does not perform remote rollback or delete either host; this avoids stopping the wrong project's service. Keep writes paused during the switchback, since changes made on the destination after cutover will not automatically replicate to the source.

For the remote execution model and the distinction between RepoOS host, engineer and validation runner, see [Remote engineers](remote-engineers.md). The implementation decision is recorded in [ADR 0009](https://github.com/repo-os/repoos/blob/main/docs/adr/0009-remote-engineer-sessions.md).
