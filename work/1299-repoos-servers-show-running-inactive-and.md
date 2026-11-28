---
id: "1299"
title: "repoos servers: show running, inactive and stale servers as three groups"
type: feature
status: done
priority: p2
area: core
merged_commit: bb56c499d723eb8d0073fb01a7d3712e5565bc64
assigned_to: ai
created_by: t@t
branch: feat/repoos-servers-show-running-inactive-and
cli_override: codex
model_override: gpt-6-luna
created_at: "2026-11-28T17:31:37Z"
updated_at: "2026-11-28T22:31:44Z"
last_close_out_gate_ms: 1195112
last_close_out_gate_at: "2026-11-28T22:31:26.961Z"
review_passes: 2
review_failed_report_retries: 0
review_timeout_retries: 0
check_retry_count: 1
last_check_failure: "repoos check at 2026-11-28T18:31:38.528Z: repoos check failed: ui-smoke — UI smoke test failed: Console errors (18): Failed to preconnect to https://fonts.googleapis.com/. Error: The Internet connection appears to be offline.; Failed to preconnect to https://fonts.gstatic.com/. Error: The Internet connection appears to be offline.; Failed to preconnect to https://fonts.googleapis.com/. Error: The Internet connection appears to be offline.; Failed to preconnect to https://fonts.gstatic.com/. Error: The Internet connection appears to be o… (truncated)"
review_rounds: 1
dev_error_count: 1
---
## Problem

`repoos servers` only lists entries in `~/.repoos/servers/<port>.json`, written by servers when they start. Installed projects that are stopped don't appear, although `~/.repoos/services.json` (shown by `repoos service list`) knows about them. Dead entries left by test runs are printed with the same weight as real servers.

Observed on 2026-11-28:

- Running: repoos, divot.
- Installed but stopped, not shown: pn, lightingai, squishy, opex, tuk-private. `services.json` still says `status: "running"` for pn although nothing listens on its port.
- Stale: two `repoos-sop-*` entries rooted under `/private/tmp/repoos-vitest-*`.

## Wanted

`repoos servers` (command line, local machine) shows three groups:

1. **Running** — as today.
2. **Inactive** — installed services with no running server for that root. Show name, port and path. Decide this from a live check (registry validation / port probe), never from the saved `status` field.
3. **Stale** — dead or invalid registry entries, folded into one summary line with the count and the `repoos servers --prune` hint.

## Acceptance criteria

- A project appears in one group only; match registry entries and services by root. A server started outside its service (e.g. by hand) counts as Running.
- A service whose root no longer exists is not shown as a normal Inactive project.
- `--json` stays backward compatible for existing consumers (tailnet discovery falls back to `repoos servers --json` over SSH, including older and newer versions on each side). Inactive projects must not be reported as running servers there.
- Tests no longer write into the real `~/.repoos/servers/`; find the test path that leaks `repoos-sop-*` entries and isolate it.
- Tests cover each group, and `user-docs/cli.md` is updated.

## Out of scope

- The phone app, web UI and `--tailscale` output.
- Projects with a `repoos.toml` but no installed service (no filesystem scanning).

## Notes for AI
- Start at `src/commands/servers.ts` (`cmdServers`, `printLocalRow`); registry logic is in `src/core/server-registry.ts`, installed services in `src/core/service-manager.ts` (`~/.repoos/services.json`), tailnet collection and the SSH fallback in `src/core/tailnet-servers.ts`.
- `repoos service list` already reports live process state; reuse that check rather than writing a second one.
- Zero runtime dependencies. Do not change `repoos.toml`.

## Activity

- 2026-11-28T17:31:37Z · created · t@t
- 2026-11-28T17:31:38Z · needs_input
- 2026-11-28T17:31:44Z · body: Notes for AI (added)
- 2026-11-28T17:31:44Z · needs_input
- 2026-11-28T17:32:26Z · cli_override, model_override
- 2026-11-28T17:32:28Z · status inbox→ready
- 2026-11-28T17:32:29Z · status ready→active, branch
- 2026-11-28T17:35:02Z · body
- 2026-11-28T17:37:46Z · body
- 2026-11-28T17:41:41Z · body
- 2026-11-28T17:43:16Z · status active→review
- 2026-11-28T17:43:16Z · message_queued at 2026-11-28T17:43:16.404Z
- 2026-11-28T17:43:16Z · note: shots: skipped — Docs site skipped: no docs shot declared
- 2026-11-28T17:43:51Z · note: review pass 1: needs some work
- 2026-11-28T17:43:52Z · message_delivered: 1 message(s)
- 2026-11-28T17:43:52Z · status review→active
- 2026-11-28T17:48:28Z · body
- 2026-11-28T17:50:10Z · message_queued at 2026-11-28T17:50:10.081Z
- 2026-11-28T17:50:22Z · CTO nudge: held — an undelivered message is already queued
- 2026-11-28T17:53:19Z · watchdog: restarting engineer because a queued message waited 3m with no live process
- 2026-11-28T17:53:20Z · message_delivered: 1 message(s)
- 2026-11-28T18:24:54Z · body
- 2026-11-28T18:25:46Z · status active→review
- 2026-11-28T18:25:48Z · note: shots: skipped — Docs site skipped: no docs shot declared
- 2026-11-28T18:31:35Z · message_queued at 2026-11-28T18:31:35.374Z
- 2026-11-28T18:31:35Z · note: review pass 2: failed — no usable report
- 2026-11-28T18:31:38Z · message_delivered: 1 message(s)
- 2026-11-28T18:31:41Z · note: review pass 3: failed — no usable report
- 2026-11-28T18:31:46Z · note: review pass 4: failed — no usable report
- 2026-11-28T18:31:47Z · needs_input
- 2026-11-28T20:43:05Z · needs_input (review-failed) cleared for review again by hello@repoos.org
- 2026-11-28T20:58:54Z · note: review pass 5: timed out after 15 minutes — no report (retrying once automatically)
- 2026-11-28T21:14:09Z · note: review pass 6: timed out after 15 minutes — no report; human needed
- 2026-11-28T21:14:09Z · needs_input
- 2026-11-28T22:02:31Z · needs_input (review-failed) cleared for review again by hello@repoos.org
- 2026-11-28T22:03:17Z · note: review pass 7: good to go
- 2026-11-28T22:31:26Z · close-out gate completed in 1195s
- 2026-11-28T22:31:44Z · status done→done, release:success
