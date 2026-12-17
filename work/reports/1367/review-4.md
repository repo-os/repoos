---
task: "1367"
pass: 4
at: "2026-12-17T06:59:42.903Z"
agent: reviewer
cli: opencode
model: opencode-go/deepseek-v4.1-flash
branch: feat/built-in-driver-wake-deliver-board-event
state: ok
tree_identity: "86aa934f1:"
---
## Verdict
`needs some work` — Wake queue misses emitEvent-only board events, including review-ready, and never reconciles when a wake method is registered at runtime.

## Relevance
still relevant — No landed task replaces the sidecar; #1348 only added the watch, so server-side wake delivery is still needed.

## Evidence
No UI captures apply (shots skipped; server/docs change); no declared shots or browser evidence required.

## Bugs
- **Class: board-event subscription divergence** — `src/server/server.ts:1732-1735` subscribes `DriverWakeQueue` to `index.on`, while `repoos watch` consumes the SSE stream fed by `emitEvent` (plus `index.on(emitEvent)`). Events emitted only through `emitEvent` — `review`, `agent.exited`, `close-out.outcome`, `task-check.done`, `board.alert` — never trigger a snapshot refresh. Concrete miss: `review ready` produces no queue event, so the derived `landable` item (the prototype's main wake, AC1) is not discovered until an unrelated index event occurs.
- **Class: runtime registration reconcile** — `src/server/routes/driver.ts:87-96` registers the wake method in the store without notifying the running queue; `DriverWakeQueue.start()` runs only at server boot (`server.ts:1731`). A wake method registered while actionable items already wait produces no initial reconcile until an unrelated event arrives; re-registering after an outage also leaves any pending backoff timer intact.

No further findings of this class were found after grepping: `index.on`/`emitEvent` call sites and SSE `/api/events` wiring in `server.ts`, `review.ts`, `agents.ts`, `routes/driver.ts`, `driver-wake.ts`, `driver-registration.ts`, `commands/driver.ts`, `commands/watch.ts`, docs/tests, and runtime invocation strings.

## Edge cases
- Stale report: source `1bbcb10da` (tree `e86f66e`) differs from HEAD `86aa934f1` (tree `dfddcf5`); round-8 claims round-3 bugs are fixed and its summary lists only two test files. No current-round report exists for HEAD.
- Landing checklist predates HEAD: it references `1bbcb10da` with an uncommitted `engineer-crash-recovery.test.ts`; HEAD commits that file, and no review lock exists for HEAD.
- `DriverRegistrationStore.current()` keeps wake registrations live past the lease, so brief/status views show stale `listeningSince`/`lastSeen` and `registered: true` after the watch exits.
- A Claude `held` receipt that outlives the 15 s timeout is retried with a new `msg_id`, risking duplicate delivery; a stale Claude endpoint retries at 180 s backoff until re-registered.

## Suggestions
- Feed the queue from the same `emitEvent` path as SSE and trigger a reconcile when registration adds, changes or clears a wake method; add integration tests for review-ready → landable wake and late registration.
- Remove the repeated “stored in the gitignored `.repoos/` registration file” sentence in `docs/driver-notes.md`.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

