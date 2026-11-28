---
id: "1297"
title: "Hub tailnet search: show saved results at once, add each machine as it answers, give up fast on silent ones"
type: feature
status: done
priority: p1
area: [mobile, server]
merged_commit: ab37f1cc897a4169d92448db5a9ee958f9a79ff8
assigned_to: ai
created_by: t@t
branch: feat/hub-tailnet-search-show-saved-results-at
cli_override: codex
model_override: gpt-6-luna
created_at: "2026-11-28T04:54:41Z"
updated_at: "2026-11-28T17:32:32Z"
last_close_out_gate_ms: 416465
last_close_out_gate_at: "2026-11-28T06:30:05.969Z"
review_passes: 2
review_rounds: 1
---
## Problem

"Find servers on my tailnet" in the Hub app feels slow, and the human saw it time out (reported as "more than 15 seconds") while looking for a newly added project (jainotes on bee). Each machine keeps its own project list in `~/.repoos/servers/`; there is no central list. The phone asks one saved server (`GET /api/servers/tailnet`), which asks every online peer live and returns nothing until the slowest one has answered or been given up on.

From reading the code (not reproduced): a peer that Tailscale lists as online but that does not answer can spend `HTTP_DISCOVERY_TIMEOUT_MS` (7s) and then fall back to SSH for `HOST_TIMEOUT_MS` (8s), 15s in total, inside a 25s whole-pass deadline (`src/core/tailnet-servers.ts`). The Hub client allows 30s (`mobile/src/tailnet.ts`). On 2026-11-28 a full pass from the Mac took about 5s; bee answered the discovery port in 0.4-1.2s; `mini` and `muse` did not answer it.

## Desired UX

- Opening the search shows the last known results immediately, clearly marked as being refreshed.
- Each machine's projects appear or update as soon as that machine answers.
- Silent machines are given up on quickly and shown as unreachable with the reason; they never hold back the others.
- Selecting and adding an already shown server works while the refresh is still running, and a refresh never clears the user's selection.

## Acceptance criteria

- [ ] With one peer that never answers, results from the responsive peers are visible in the Hub in under 2 seconds (test with fake peers and a controlled clock, not wall-clock timing).
- [ ] A silent peer is reported unreachable within about 5 seconds in total, including any SSH fallback.
- [ ] A repeat search shows saved results before any network answer arrives, and replaces each machine's rows when its fresh answer lands. Projects that disappeared are removed once that machine answers.
- [ ] A newly added project on a responsive machine appears on the next search without any manual cache clearing.
- [ ] A new Hub against an older server (single JSON response), and an older Hub against a new server, both still work.
- [ ] `repoos servers --tailscale` still works and benefits from the shorter limits.
- [ ] Tests cover the above; user docs for Hub discovery are updated.

## Notes for AI

- Code: `src/core/tailnet-servers.ts` (`collectTailnetServers`), `src/server/routes/servers.ts`, `mobile/src/tailnet.ts`, `mobile/src/app-state.ts`, `mobile/src/components/TailnetDiscoveryView.vue`.
- Keep the existing security boundary: authenticated route for the phone, tailnet-address check for the peer discovery listener, no credentials, tokens or project paths added to payloads, no network scanning.
- Keep zero runtime dependencies.
- Do not cut real peers off too eagerly: a cold first answer over Tailscale took over 1 second.
- The only new UI is the refreshing and per-machine states described above.
- Never edit `repoos.toml`. Do not use a real phone; the human installs and tests on their device.

## Activity

- 2026-11-28T04:54:41Z · created · t@t
- 2026-11-28T04:54:44Z · cli_override, model_override
- 2026-11-28T04:54:46Z · status inbox→ready
- 2026-11-28T04:54:47Z · status ready→active, branch
- 2026-11-28T05:10:12Z · body
- 2026-11-28T05:15:54Z · message_queued at 2026-11-28T05:15:54.171Z
- 2026-11-28T05:15:54Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-11-28T05:17:21Z · body
- 2026-11-28T05:17:29Z · CTO nudge: held — an undelivered message is already queued
- 2026-11-28T05:21:15Z · queued message undelivered for 5m and the engineer produced no output — ending the turn so it is delivered
- 2026-11-28T05:21:15Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code unknown) · last assistant: I preserved selection keys across peer refreshes, including when a selected result temporarily disappears from the refreshed rows, which matches the stated UX. I’m rerunning the complete gate against that final behavior before drafting the… · stderr: Reading additional input from stdin... 2026-11-28T04:56:44.120504Z ERROR codex_core::tools::router: error=apply_patch verification failed: Failed to find expected lines in /Users/nick/code/nick/repoos-worktrees/feat/hub-tailnet-search-show-saved-results-at/user-docs/android-hub.md: The phone makes one request to that …
- 2026-11-28T05:21:16Z · message_delivered: 1 message(s)
- 2026-11-28T05:22:29Z · CTO nudge: held — handoff gate is running
- 2026-11-28T05:43:56Z · status active→review
- 2026-11-28T05:43:56Z · message_queued at 2026-11-28T05:43:56.359Z
- 2026-11-28T05:43:56Z · note: shots: skipped — Docs site skipped: no docs shot declared
- 2026-11-28T05:45:00Z · note: review pass 1: needs some work
- 2026-11-28T05:45:01Z · message_delivered: 1 message(s)
- 2026-11-28T05:45:01Z · status review→active
- 2026-11-28T05:54:32Z · body
- 2026-11-28T05:56:39Z · status active→review
- 2026-11-28T05:56:39Z · message_queued at 2026-11-28T05:56:39.652Z
- 2026-11-28T05:56:39Z · note: shots: skipped — Docs site skipped: no docs shot declared
- 2026-11-28T05:57:31Z · note: review pass 2: good to go
- 2026-11-28T06:05:46Z · close-out gate completed in 313s
- 2026-11-28T06:30:05Z · close-out gate completed in 416s
- 2026-11-28T06:30:21Z · status done→done, release:success
- 2026-11-28T17:32:32Z · message_dropped: 1 queued message(s) discarded — task is done
