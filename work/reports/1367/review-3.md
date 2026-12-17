---
task: "1367"
pass: 3
at: "2026-12-17T01:43:08.508Z"
agent: reviewer
cli: opencode
model: opencode-go/deepseek-v4.1-flash
branch: feat/built-in-driver-wake-deliver-board-event
state: ok
tree_identity: "337a80dc3:"
---
## Verdict
needs some work — Wake queue listens only to `index.on`, missing emitEvent-only board events, and runtime wake registration never reconciles waiting items.

## Relevance
still relevant — No landed task replaces the sidecar; #1348 only added `watch --needs-driver`, so server-side wake delivery is still needed.

## Evidence
No UI captures apply (shots skipped; server/docs change). Report source `337a80d` matches the reviewed code tree (`52b6f25` adds only the round-6 report). Earlier pass findings on the lease, event selection, Claude endpoint validation, busy gating, control-plane gating and `--port` look fixed.

## Bugs
- **Class: board-event subscription divergence** — `src/server/server.ts:1732-1738` subscribes the wake queue to `index.on`, while `repoos watch --needs-driver` consumes the SSE stream fed by `emitEvent` (plus `index.on(emitEvent)` at `:1725`). Events emitted only via `emitEvent` — `agent.exited`, `review`, `task-check.done`, `close-out.outcome`, `board.alert` — never reach `DriverWakeQueue.onEvent`, so no snapshot refresh/wake occurs unless a task file also changes. Concrete miss: `engineer-crashed` items derive from session DB state updated on `agent.exited` with no task-file write; watchers wake, the queue does not (AC1).
- **Class: runtime registration reconcile** — `DriverWakeQueue.start()` runs only at server boot (`server.ts:1731`); `registerDriver` writes the store without notifying the queue (`routes/driver.ts:87-95`). Registering a wake method while actionable items already wait produces no initial reconcile until some unrelated index event arrives, leaving the driver asleep indefinitely on a quiet board.

No further findings of this class were found after grepping: `index.on`/`emitEvent`/`emitIntegration` call sites in `server.ts`, `agents.ts`, `review.ts`, `live-index.ts`, `routes/driver.ts`, `watch.ts`, `driver-wake.ts`, queue tests, and docs.

## Edge cases
- Queue lines and `seenActions` are memory-only; server reload re-wakes every still-pending item once, and outage recovery state resets.
- `DriverRegistrationStore.current()` treats any wake-configured registration as live, so `driverRegistrationView`/brief reports stale `listeningSince`/`lastSeen` and permanently clears the no-listener warning even if wake delivery is failing (errors are retried silently).
- After `/clear` a stale Claude endpoint retries forever with up to 180 s backoff; a "held" receipt that outlives the 15 s socket timeout re-sends the batch with a new `msg_id`, risking duplicates if the receiver later delivers the held frame.

## Suggestions
Feed the queue from the same emitEvent stream as SSE, trigger a reconcile when wake configuration appears, and expose last wake success/error in the driver status view.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

