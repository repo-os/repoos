---
task: "1367"
pass: 2
at: "2026-12-16T19:21:29.212Z"
agent: reviewer
cli: opencode
model: opencode-go/deepseek-v4.1-flash
branch: feat/built-in-driver-wake-deliver-board-event
state: ok
tree_identity: "08156329d:"
---
## Verdict
needs some work — Wake queue starts and binds before the control-plane listen, and Claude wake has contract/busy mismatches.

## Relevance
still relevant — No landed change replaces the sidecar; #1348 only added the watch, so server-side wake delivery is still needed.

## Evidence
No UI captures apply (server/docs change). Earlier pass-1 findings on the lease, event selection and missing Claude transport are addressed in code, though the new Claude transport has the defects below.

## Bugs
- **Class: wake queue lifecycle/binding** — `src/server/server.ts:1726-1738` constructs and `start()`s the queue in every server mode (preview child and ephemeral harness servers too), while only the event subscription is gated by `isControlPlane`; those servers still refresh the snapshot and can deliver duplicate/rogue wakes. `RepoOsApi({ root })` resolves its port before `server.listen()`, ignoring `opts.port`, so a control plane started with `--port N` polls the wrong port and never delivers wakes (AC1). There is also no `stop()`; `batchTimer`/`retryTimer`/`actionTimer` survive shutdown/reload.
- **Class: optional-path gating** — `src/server/driver-wake.ts:218-271` refreshes `driverItems()` via HTTP at startup and on every board event even when `currentWake()` is null, so a driver without a wake method does not "behave as today" (extra brief/landability work per event).
- **Class: Claude inbox protocol contract** — `src/server/driver-wake.ts:107-145`, `src/commands/driver.ts:345-377`: the frame sends `session_id` from the user-supplied `claude-rc:<session>` value; Claude checks that against the receiver's UUID and silently drops mismatches (and can omit the optional field). Content uses `from="repoos"`, not a well-formed `uds:` reply address, though receivers re-serialize envelopes exactly. A clean socket close is treated as delivery success, so a held/refused message deletes the batch. `src/server/routes/driver.ts:47-71` also accepts `claude-rc:` without `wakeEndpoint`, which then errors on every retry.
- **Class: busy-thread gating** — `src/server/driver-wake.ts:107-145`: the Claude sender has no turn-in-progress check; Claude injects messages mid-turn between tool calls, so AC3 holds only for Codex.

No further findings of this class were found after grepping: `driverItems` callers, `DriverRegistrationStore` callers, `projectBoardWatchEvent`, route validation, `watch.ts` register/unregister paths, server close paths, docs and tests. No new bare `node`/`npm`/`npx` invocation.

## Edge cases
- Engineering report is stale: source `7dcae863` (tree `d84be468`) does not match reviewed HEAD `08156329`; no current-round report exists, so its rationale/change summary is unverified.
- Busy is a generic failure, so backoff escalates to 180 s; a wake may wait minutes after a turn ends.
- A wake-only driver still raises "no driver is listening" (`current()` expires); `/clear` or session restart invalidates `claude-rc` endpoints.

## Suggestions
Avoid self-HTTP (call internal brief/landability helpers), bind/start after listen with the actual port, add `stop()`, and cover `--port`, preview mode, shutdown and Claude frame/registration validation in tests.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

