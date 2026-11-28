---
id: "1298"
title: repoos upgrade must not delete ~/.repoos state on a legacy install layout
type: bug
status: done
priority: p1
area: cli
merged_commit: e1002d912599f03c56c06188ba8dc08bf7d389df
assigned_to: ai
created_by: t@t
branch: feat/repoos-upgrade-must-not-delete-repoos-st
cli_override: codex
model_override: gpt-6-luna
created_at: "2026-11-28T04:59:44Z"
updated_at: "2026-11-28T17:32:32Z"
last_close_out_gate_ms: 1333562
last_close_out_gate_at: "2026-11-28T06:22:44.960Z"
review_passes: 1
---
## Problem

Older curl installs unpacked the program straight into `~/.repoos`, which is also the machine state directory (`servers/`, `services.json`, `local-check-slots/`, `agent-run-tmp/`). `repoos upgrade` swaps the whole install root: `cmdUpgrade` in `src/commands/upgrade.ts` renames `installRoot()` aside, renames the new build into its place and then removes the old directory recursively. On a legacy layout the install root is `~/.repoos`, so by this code path all machine state, and anything else stored there, would be deleted.

Found by reading the code on 2026-11-28, not reproduced. `thinkpad` had this layout on 0.5.93; it was updated with `install.sh` instead, which removes only the old program files and keeps the state.

## Desired UX

`repoos upgrade` on a legacy install moves the program to the current location (`~/.local/share/repoos`), as `install.sh` does, keeps every state file, rewrites the launcher, and says what it did.

## Acceptance criteria

- [ ] A test reproduces the legacy layout in a temporary HOME and shows state files and unknown files in `~/.repoos` survive an upgrade.
- [ ] After the upgrade the launcher points at the new install location, and running servers are told to restart.
- [ ] A normal standalone install upgrades as before.
- [ ] A custom install directory that also holds non-program files never has those files removed.
- [ ] A failed download or swap leaves the previous install working.
- [ ] User docs mention the migration if they describe upgrading.

## Notes for AI

- `install.sh` already handles this (`PAYLOAD_NAMES`, legacy move out of the state directory); keep the two consistent, with a test comparing the lists.
- Tests must never touch the real home directory or download from the network.
- Running service units may call the launcher path; keep it stable.
- Keep zero runtime dependencies. Never edit `repoos.toml`.

## Activity

- 2026-11-28T04:59:44Z · created · t@t
- 2026-11-28T05:15:46Z · cli_override, model_override
- 2026-11-28T05:15:49Z · status inbox→ready
- 2026-11-28T05:15:50Z · status ready→active, branch
- 2026-11-28T05:25:20Z · body
- 2026-11-28T05:35:52Z · body
- 2026-11-28T05:37:11Z · status active→review
- 2026-11-28T05:37:11Z · message_queued at 2026-11-28T05:37:11.800Z
- 2026-11-28T05:37:11Z · note: shots: skipped — Docs site skipped: no docs shot declared
- 2026-11-28T05:37:48Z · note: review pass 1: good to go
- 2026-11-28T06:22:44Z · close-out gate completed in 1334s
- 2026-11-28T06:23:00Z · status done→done, release:success
- 2026-11-28T17:32:32Z · message_dropped: 1 queued message(s) discarded — task is done
