---
id: "1385"
title: Add a grok-build driver wake target for Grok Build Projects
type: feature
status: done
priority: p2
area: [server, cli, core]
merged_commit: d890d750309f4027ac0ca08b04839dd43396cad9
assigned_to: ai
created_by: t@t
branch: feat/add-a-grok-build-driver-wake-target-for-
created_at: "2026-12-28T10:50:47Z"
updated_at: "2026-12-28T16:59:38Z"
last_close_out_gate_ms: 198242
last_close_out_gate_at: "2026-12-28T16:57:40.890Z"
review_passes: 5
review_rounds: 2
routing_switches: 1
routing_escalations: 1
---
## Problem

A Grok Build Project (or another Cursor cloud agent) can drive a RepoOS board, but RepoOS cannot wake it. The built-in driver wake from #1367 only reaches a local Codex thread (`codex-thread:<id>`), a local Claude Code session (`claude-rc:<session>`) or a hand-written shell bridge (`command:<shell>`). A cloud driver cannot keep `repoos watch --needs-driver` running, so today it needs a sidecar script and an API key managed by hand.

The Cloud Agents API can message a Project's coordinator directly with `POST https://api.cursor.com/v1/agents/<bc-id>/runs`.

## Desired UX

The user saves a Grok Build API key once, then registers the Project as the driver:

```bash
repoos driver wake-key grok-build        # hidden prompt or stdin
repoos driver register --as grok-build-project --wake grok-build:bc-<uuid>
```

- The key can also be saved in the existing Model providers tab, in a new "Grok Build (driver wake)" row with the standard masked input and Saved / Not set status. That row is the only new UI this task adds.
- Registration checks that the key works and the agent exists, and fails with a clear reason when it does not.
- Board events then arrive as a message to the Project's coordinator, using the same batching and minimum interval as the other wake methods.
- A driver registered with a working wake method is shown as the current driver after the 90-second listening lease expires, and `repoos driver brief` does not tell it to start a watch.
- When delivery cannot succeed, for example an expired key or an archived Project, an attention item says what to fix.

## Acceptance criteria

- [ ] [ai] `repoos driver register --wake grok-build:bc-<uuid>` is accepted and stored like the other wake methods; a malformed id is rejected.
- [ ] [ai] Registration calls `GET /v1/agents/<id>` and refuses with an actionable error when the key is missing or invalid, or the agent is missing or archived.
- [ ] [ai] Each wake batch is sent as `POST https://api.cursor.com/v1/agents/<id>/runs` with `Authorization: Bearer <key>` and `{"prompt": {"text": <batch>}, "delivery": "steer"}`, with a 15-second timeout.
- [ ] [ai] A `403 feature_unavailable` response to steering falls back to an ordinary follow-up without `delivery`.
- [ ] [ai] On `409 agent_busy` the batch is kept and RepoOS polls `GET /v1/agents/<id>` about every 30 seconds before posting again.
- [ ] [ai] 429 waits for `Retry-After`; 5xx, timeouts and network errors use the existing backoff.
- [ ] [ai] 400, 401, 403, 404 and `409 agent_archived` stop fast retries and raise one attention item naming the fix; a new registration or a replaced key resumes delivery and clears it.
- [ ] [ai] The key is stored only through the `docs/api-keys.md` path (`MODEL_PROVIDERS` with a fixed `envVar`, saved via `POST /api/model-providers/:id/key` and `setDotEnvSecret`).
- [ ] [ai] `repoos driver wake-key grok-build` reads the key from a hidden prompt or stdin, never from a command-line argument, and saves it through that same route.
- [ ] [ai] The key never appears in `repoos.toml`, any tracked file, the `--wake` string, the driver registration record or its API responses, logs, error messages or support bundles.
- [ ] [ai] The key's environment variable is removed from the environment of processes RepoOS spawns, including engineer runs, checks and `command:` wake bridges.
- [ ] [ai] A registration with a working wake method counts as a listening driver in `driverRegistrationView`, does not raise the no-listener warning, and is not told by `repoos driver brief` to start a watch.
- [ ] [ai] `codex-thread:`, `claude-rc:` and `command:` delivery behaves as before.
- [ ] [ai] Tests cover delivery, every error path and key handling against a fake HTTP server with fake key values.
- [ ] [ai] `docs/driver-notes.md`, `user-docs/cli.md`, `docs/api-keys.md` and `repoos driver --help` document the new method and key setup.

## Out of scope

- Live verification against a real Grok Build Project. That needs the user's own API key and can be filed as a separate human task.
- Auto-detecting the Project id from a worker's environment.
- A generic `webhook:<https-url>` wake target.

## Notes for AI

Builds on #1367. API reference: https://docs.grok.com/build/agents-window/cloud-agent/api/endpoints#working-with-a-project. The API is in public beta, so confirm the request and error shapes there before implementing.

Suggested layout:

- New `src/server/driver-wake-grok-build.ts` for the HTTP sender and error mapping, with an injectable `fetch` or base URL for tests. Use plain `fetch`; RepoOS has no runtime dependencies, so do not add `@cursor/sdk`.
- `src/server/driver-wake.ts`: add the `grok-build:` branch to `sendDriverWake`, let `WakeBusyError` carry a retry delay, and record the last delivery error.
- `src/server/routes/driver.ts`: accept and validate `grok-build:bc-<uuid>` in `registerDriver`.
- `src/commands/driver.ts` and `src/cli/help.ts`: the `wake-key` subcommand, help text and the brief.
- `src/server/driver-no-listener.ts`: treat a working wake method as listening.
- Tests: `src/ui-app/tests/driver-wake.test.ts`, `src/ui-app/tests/driver-wake-queue.test.ts`, `src/commands/driver-registration-cli.test.ts`, `src/server/driver-no-listener.test.ts`.

Behaviour details:

- Target the Project's coordinator. The API refuses follow-ups to subagents that only their parent can drive. For a Project the user joined, `GET /v1/projects/<id>` returns that user's `coordinatorAgentId`; resolve to it at registration when it differs and store the resolved id.
- Steer by default because a coordinator can sit in `WAITING_FOR_BACKGROUND_WORK` for a long time, and waiting for idle would hold wakes back.
- Follow-ups are limited to 30 a minute and 300 an hour per user. The current 5-second busy retry would use up the hourly budget in 25 minutes, which is why busy polling is slower.
- There is no idempotency key, so a retry after a timeout can deliver a batch twice. Accept that and mention it in the docs.
- Only send the key to `https://api.cursor.com`. Do not follow redirects to another host.

Key storage:

- Follow `docs/api-keys.md`. Add a separate provider row, for example `grok-build` with `REPOOS_GROK_BUILD_API_KEY`, and leave the existing `cursor` dashboard link-out unchanged. The row has no spend API, so handle it the way the Jev row does.
- Do not fall back to the local `cursor-agent` CLI login or any harness auth store.
- `loadDotEnv` copies `.env` into the server environment, and the register and heartbeat routes return the whole registration record. Keep the key out of both the registration record and child-process environments.
- In the docs, tell users to create a dedicated personal key at https://grok.com/dashboard/api-keys with the Run agents permission and a short expiry, because the key can act on all of its owner's cloud agents. The server needs outbound HTTPS to `api.cursor.com`.

Never send a test wake to a real Project; each wake starts a model turn.

## Shots
```json
[
{
"label": "Model providers with Grok Build driver wake row",
"target": "default",
"route": "/agents?tab=providers",
"highlight": "[data-provider-id=\"grok-build\"]"
}
]
```

## Activity

- 2026-12-28T10:50:47Z · created · t@t
- 2026-12-28T11:01:22Z · status inbox→ready
- 2026-12-28T11:01:28Z · status ready→active, branch
- 2026-12-28T11:25:15Z · message_queued at 2026-12-28T11:25:15.217Z
- 2026-12-28T11:25:15Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-28T11:28:27Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-28T11:28:28Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code unknown) · last assistant: The repository check has moved through the large safety suite without a reported failure. The run is broader than the six focused files because RepoOS includes its always-run safety suites in changed-path checks. · stderr: Reading additional input from stdin... 2026-12-28T11:04:45.506091Z ERROR codex_core::tools::router: error=apply_patch verification failed: Failed to find expected lines in /Users/nick/code/nick/repoos-worktrees/feat/add-a-grok-build-driver-wake-target-for-/src/server/routes/driver.ts: import { reconcileNoDriverListeni…
- 2026-12-28T11:28:30Z · message_delivered: 1 message(s)
- 2026-12-28T11:43:45Z · body
- 2026-12-28T11:43:55Z · message_queued at 2026-12-28T11:43:55.756Z
- 2026-12-28T11:45:16Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-28T11:48:27Z · queued message undelivered for 5m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-28T11:48:28Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code unknown) · last assistant: Remote upload has reached about 90% but slowed substantially; the runner hasn’t started its checks yet. I’m continuing to wait on the same check rather than launching a second validation. · stderr: 2026-12-28T11:28:35.289173Z ERROR codex_models_manager::manager: failed to refresh available models: request timed out 2026-12-28T11:28:35.376597Z ERROR codex_models_manager::manager: failed to refresh available models: request timed out 2026-12-28T11:28:53.484886Z ERROR codex_models_manager::manager: failed to refres…
- 2026-12-28T11:48:29Z · message_delivered: 1 message(s)
- 2026-12-28T12:21:56Z · engineer stopped by request
- 2026-12-28T12:42:09Z · body
- 2026-12-28T12:50:16Z · CTO nudge: held — handoff gate is running
- 2026-12-28T12:52:34Z · note: ui verification passed: 1 of 1 shot captured with clean console (1 shot warning)
- 2026-12-28T12:52:39Z · status active→review
- 2026-12-28T12:57:19Z · note: review pass 1: needs some work
- 2026-12-28T12:57:21Z · status review→active
- 2026-12-28T13:01:22Z · engineer stopped by request
- 2026-12-28T13:21:33Z · body
- 2026-12-28T13:25:27Z · status active→review
- 2026-12-28T13:30:11Z · note: ui verification passed: 1 of 1 shot captured with clean console (1 shot warning)
- 2026-12-28T13:30:13Z · message_queued at 2026-12-28T13:30:13.209Z
- 2026-12-28T13:33:40Z · note: review pass 2: needs some work
- 2026-12-28T13:33:42Z · message_delivered: 1 message(s)
- 2026-12-28T13:33:43Z · status review→active
- 2026-12-28T13:55:38Z · body
- 2026-12-28T14:05:16Z · CTO nudge: held — handoff gate is running
- 2026-12-28T14:06:51Z · note: ui verification passed: 1 of 1 shot captured with clean console (1 shot warning)
- 2026-12-28T14:06:55Z · status active→review
- 2026-12-28T14:11:55Z · note: review pass 3: needs some work
- 2026-12-28T14:11:55Z · needs_input
- 2026-12-28T14:24:35Z · status review→active
- 2026-12-28T14:24:35Z · note: Review rounds exhausted; driver hand-fix of pass 3 findings (ACTIVE busy-preflight, Grok key Clear scoped to grok-build wakes)
- 2026-12-28T15:12:26Z · orphaned run process stopped · pid 78417 · sleep 60 · cpu 0s · age 8s
- 2026-12-28T15:12:41Z · orphaned run process stopped · pid 78477 · sleep 60 · cpu 0s · age 18s
- 2026-12-28T15:12:41Z · orphaned run process stopped · pid 78552 · sleep 60 · cpu 0s · age 17s
- 2026-12-28T15:12:42Z · orphaned run process stopped · pid 78581 · sleep 60 · cpu 0s · age 17s
- 2026-12-28T15:12:56Z · orphaned run process stopped · pid 78870 · sleep 60 · cpu 0s · age 26s
- 2026-12-28T15:13:11Z · orphaned run process stopped · pid 79617 · sleep 60 · cpu 0s · age 16s
- 2026-12-28T15:22:26Z · orphaned run process stopped · pid 32733 · sleep 60 · cpu 0s · age 16s
- 2026-12-28T15:22:27Z · orphaned run process stopped · pid 32814 · sleep 60 · cpu 0s · age 11s
- 2026-12-28T15:22:28Z · orphaned run process stopped · pid 32868 · sleep 60 · cpu 0s · age 11s
- 2026-12-28T15:22:28Z · orphaned run process stopped · pid 32895 · sleep 60 · cpu 0s · age 10s
- 2026-12-28T15:22:56Z · orphaned run process stopped · pid 33109 · sleep 60 · cpu 0s · age 35s
- 2026-12-28T15:22:56Z · orphaned run process stopped · pid 33962 · sleep 60 · cpu 0s · age 10s
- 2026-12-28T15:38:35Z · note: handoff requested (cli)
- 2026-12-28T15:58:47Z · note: ui verification passed: 1 of 1 shot captured with clean console (1 shot warning)
- 2026-12-28T15:58:53Z · status active→review
- 2026-12-28T16:01:59Z · note: review pass 4: needs some work
- 2026-12-28T16:01:59Z · needs_input
- 2026-12-28T16:02:00Z · needs_input
- 2026-12-28T16:02:28Z · status review→active
- 2026-12-28T16:02:35Z · note: Review rounds exhausted; driver hand-fix of pass 4: reconcile(true) must clear the in-memory delivery gate when a disabled Grok wake is replaced by a non-Grok wake, keeping the failure marker.
- 2026-12-28T16:05:35Z · orphaned run process stopped · pid 65171 · sleep 60 · cpu 0s · age 15s
- 2026-12-28T16:05:36Z · orphaned run process stopped · pid 65373 · sleep 60 · cpu 0s · age 9s
- 2026-12-28T16:05:36Z · orphaned run process stopped · pid 65473 · sleep 60 · cpu 0s · age 9s
- 2026-12-28T16:06:05Z · orphaned run process stopped · pid 65843 · sleep 60 · cpu 0s · age 33s
- 2026-12-28T16:06:06Z · orphaned run process stopped · pid 68741 · sleep 60 · cpu 0s · age 8s
- 2026-12-28T16:19:58Z · note: handoff requested (cli)
- 2026-12-28T16:38:03Z · note: ui verification passed: 1 of 1 shot captured with clean console (1 shot warning)
- 2026-12-28T16:38:07Z · status active→review
- 2026-12-28T16:39:46Z · note: review pass 5: good to go
- 2026-12-28T16:39:47Z · needs_input
- 2026-12-28T16:57:40Z · close-out gate completed in 198s
- 2026-12-28T16:59:38Z · status done→done, release:success
