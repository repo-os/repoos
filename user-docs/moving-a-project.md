# Move a RepoOS project to another host

This procedure keeps the source checkout intact until the destination has passed its health check. Use a quiet window: `repoos move prepare` refuses while task files are `active`, `review`, or closing out. Do not run it against the RepoOS project that hosts your live control plane; rehearse with a disposable project first.

## Prepare the destination

Install Bun, Git, rsync and the RepoOS CLI on the destination. Ensure the destination disk has room for the checkout and runtime cache, and choose an unused service port. Give the host a stable Tailscale MagicDNS name and confirm `ssh user@host` works. The command prints destination free disk space and checks the project's configured port where `ss` is available; verify disk capacity and port availability yourself on platforms without `ss`.

From the source project root:

```sh
repoos move prepare user@new-host:/srv/my-project
```

The helper requires a clean source checkout, a named branch pushed to `origin`, and no linked Git worktrees. It clones that branch on the destination, transfers `.env` with mode 0600, `.repoos` state (excluding transient locks), and `.attachments`, then installs dependencies, builds, installs the service and checks health. It refuses if the destination path already exists. The source is never deleted or stopped. Other ignored project data is not copied automatically; inspect your project's ignored files and transfer any required data separately.

The helper transfers `.env` over SSH and sets destination file permissions to 0600. Check project-specific secret files and any configured external secret provider separately; re-enter values through the supported RepoOS secret interface if they are not in `.env`. Never put secrets in task files or this guide.

The helper refuses while any task is active, in review, or has a RepoOS close-out lock. It also refuses if linked worktrees exist because their metadata and absolute paths cannot be safely copied across hosts. Finish or remove linked worktrees first, then recreate any needed worktrees from their branches on the destination after the move. Do not start the destination while any task is active, under review, or in close-out.

## Cut over

Confirm the destination service port with `repoos service status` and `repoos service health` from the destination checkout. Point the CLI's server selection, browser/app bookmark, and Remote Control connection at `http://<tailscale-name>:<port>` (or your configured TLS/tunnel URL). Check login, board counts, task details, attachments, and a harmless read-only page from a second device. Then stop the source service with `repoos service stop`; keep its checkout, `.env`, and runtime data until the rollback window expires.

## Roll back

From the source checkout, run `repoos move rollback user@new-host:/srv/my-project`. It stops the service at the specified destination path, then starts the source service. Restore the CLI, app and Remote Control endpoints to the source Tailscale name and port, then verify `repoos service health`. The helper never deletes either checkout. Keep writes paused during the switchback, since changes made on the destination after cutover will not automatically replicate to the source.

For the remote execution model and the distinction between RepoOS host, engineer and validation runner, see [Remote engineers](remote-engineers.md). The implementation decision is recorded in [ADR 0009](https://github.com/repo-os/repoos/blob/main/docs/adr/0009-remote-engineer-sessions.md).
