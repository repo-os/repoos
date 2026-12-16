# Move a RepoOS project to another host

This procedure keeps the source checkout intact until the destination has passed its health check. Use a quiet window: `repoos move prepare` refuses while task files are `active`, `review`, or closing out. Do not run it against the RepoOS project that hosts your live control plane; rehearse with a disposable project first.

## Prepare the destination

Install Bun, Git, rsync and the RepoOS CLI on the destination. Ensure the destination disk has room for the checkout and runtime cache, and choose an unused service port. Give the host a stable Tailscale MagicDNS name and confirm `ssh user@host` works. The command prints destination free disk space and requires at least 125% of the source checkout's measured size. It checks the project's configured port with `ss` or `lsof`; if neither tool is available, preflight fails and asks you to install one before retrying.

From the source project root:

```sh
repoos move prepare user@new-host:/srv/my-project
```

The helper requires a clean source checkout, a named branch pushed to `origin`, a managed source service, and no linked Git worktrees. It clones that branch on the destination, transfers `.env` with mode 0600, then stops the source service and rechecks task idleness before snapshotting configured cache/runtime and attachment directories. It installs dependencies, pins the original service port if needed, builds, installs the destination service and checks health. If destination setup fails, it attempts to restart the source service and reports explicitly if that recovery fails. It refuses if the destination path already exists. The source checkout is never deleted; on success its service is stopped to prevent concurrent writes. Other ignored project data is not copied automatically; inspect your project's ignored files and transfer any required data separately.

The helper transfers `.env` over SSH and sets destination file permissions to 0600. If a later prepare step fails, it attempts to stop/remove the partial destination service and remove the newly created destination checkout so a retry can use the same path. Check project-specific secret files and any configured external secret provider separately; re-enter values through the supported RepoOS secret interface if they are not in `.env`. Never put secrets in task files or this guide.

The helper refuses while any task is active, in review, or has a RepoOS close-out lock. It checks once before cloning and again after stopping the source service; the second check closes the race while clone and `.env` transfer are running. It also refuses if linked worktrees exist because their metadata and absolute paths cannot be safely copied across hosts. Finish or remove linked worktrees first, then recreate any needed worktrees from their branches on the destination after the move. Rollback first confirms that the source service is installed, then stops the destination and checks its board; it restarts the destination if the idle check refuses. Do not start either host's service while any task is active, under review, or in close-out.

## Cut over

Confirm the destination service port with `repoos service status` and `repoos service health` from the destination checkout. When no explicit `servePort` was configured, prepare pins the source port in the destination `repoos.toml`; commit that config change on the destination before future upgrades. The helper stops the source service before copying mutable runtime state and leaves it stopped after a successful cutover. Point the CLI's server selection, browser/app bookmark, and Remote Control connection at `http://<tailscale-name>:<port>` (or your configured TLS/tunnel URL). Check login, board counts, task details, attachments, and a harmless read-only page from a second device. Keep the source checkout, `.env`, and runtime data until the rollback window expires.

## Roll back

From the source checkout, run `repoos move rollback user@new-host:/srv/my-project`. It stops the service at the specified destination path, then starts the source service. Restore the CLI, app and Remote Control endpoints to the source Tailscale name and port, then verify `repoos service health`. The helper never deletes either checkout. Keep writes paused during the switchback, since changes made on the destination after cutover will not automatically replicate to the source.

For the remote execution model and the distinction between RepoOS host, engineer and validation runner, see [Remote engineers](remote-engineers.md). The implementation decision is recorded in [ADR 0009](https://github.com/repo-os/repoos/blob/main/docs/adr/0009-remote-engineer-sessions.md).
