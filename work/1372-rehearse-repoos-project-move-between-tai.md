---
id: "1372"
title: Rehearse RepoOS project move between Tailscale hosts
type: feature
status: inbox
hold: true
hold_reason: Waiting for a human to run and record the required two-host Tailscale migration and rollback rehearsal.
hold_at: "2026-12-16T13:36:47.611Z"
priority: p1
area: [cli, infra]
depends_on: ["1370"]
assigned_to: human
created_by: t@t
branch: ""
created_at: "2026-12-16T13:35:51Z"
updated_at: "2026-12-16T13:36:47Z"
---
## Human task

This held task supplies the real two-host Tailscale rehearsal required by task #1370. Do not run against the live RepoOS project or the protected projects named in its notes.

## Step-by-step guide

1. Choose a disposable RepoOS test project with no valuable data, on a source host and a separate destination host already connected to the same Tailscale network. Confirm SSH works to the destination MagicDNS name.
2. On the source, make sure the test branch is pushed, the checkout is clean, the project has a managed RepoOS service, and no task is active, in review, or closing out. Record the source health and port.
3. Run repoos move prepare user@destination:/absolute/scratch/path from the test project root. Do not add credentials to task notes. Keep an eye on the reported destination disk preflight and the service health result.
4. From a second device on Tailscale, verify the destination service health, sign-in, board counts, task details, and a harmless read-only page. Confirm the CLI, app, and Remote Control can reach the destination MagicDNS name and port.
5. Test rollback on the disposable project with repoos move rollback user@destination:/absolute/scratch/path. Verify the source service is healthy and reachable again, and confirm the destination service is stopped.
6. Report the OS versions, RepoOS versions, source and destination Tailscale hostnames (no IPs or secrets), command outcomes, health results, and any failures in this task. Do not mark complete until both cutover and rollback have been verified.

## Activity

- 2026-12-16T13:35:51Z · created · t@t
- 2026-12-16T13:36:47Z · held-reason, held-at
