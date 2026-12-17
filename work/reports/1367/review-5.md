---
task: "1367"
pass: 5
at: "2026-12-17T09:12:59.359Z"
agent: reviewer
cli: opencode
model: opencode-go/deepseek-v4.1-flash
branch: feat/built-in-driver-wake-deliver-board-event
state: ok
tree_identity: "7bde73011:"
---
## Verdict
good to go — Review-4's two bugs are fixed in HEAD (queue now fed from `emitEvent`, registration reconciles) and no acceptance-criterion defect remains.

## Relevance
still relevant — No landed task replaces the sidecar; #1348 only added `watch --needs-driver`, so server-owned wake delivery is still needed.

## Evidence
No UI captures apply (`shots: skipped`; server/CLI/docs change); no declared shots or browser evidence required.

## Bugs
None found

No further findings of this class were found after grepping: `emitEvent`/`index.on`/`driverWakeQueue.onEvent` wire-ups and shutdown hooks in `server.ts`, route `emitEvent` and driver routes (`routes/driver.ts`, `routes/types.ts`), `DriverRegistrationStore` callers (`driver-no-listener.ts`, `driver-brief.ts`, `commands/driver.ts`, `commands/watch.ts`), `driver-wake.ts` transports/retry paths, docs and tests.

Verified fixed from review-4:
- `server.ts` now calls `driverWakeQueue?.onEvent(e)` from both `emitEvent` definitions, so `emitEvent`-only events (e.g. review-ready → derived `landable`) refresh the snapshot; the duplicate `index.on` subscription is gone and teardown still calls `stop()`.
- `reconcile()` is wired into register/unregister routes and triggers an immediate snapshot refresh (or cancels timers when cleared), with a test.

## Edge cases
- Stale report: round-9 source `86aa934f1` differs from reviewed HEAD `7bde73011` (which adds the review-4 fixes); no report exists for HEAD, so its rationale was not treated as evidence.
- `reconcile()` does not clear queued lines/`seenActions` when a wake method is removed; a later re-registration could deliver previously seen items to a new destination (minor, non-blocking).
- `reconcile()` does not reset backoff `retryDelayMs` after re-registering; first retry after a persistent outage starts at the old delay (non-blocking).
- Claude `held` receipt exceeding the 15 s timeout re-sends under a new `msg_id`; stale endpoints retry at up to 180 s backoff until re-registered (pre-existing, non-blocking).
- `driver-registration.test.ts`'s preserve-wake expiry assertion uses `current(2000 + DRIVER_LEASE_MS)` while `unregister` stamps real `Date.now()`, so it doesn't actually exercise expiry; queue tests cover real-time expiry.

## Suggestions (non-blocking)
- Clear `lines`, `seenActions`, and `retryDelayMs` in `reconcile()` when no wake method remains, and on wake-method change.
- Add an integration-style queue test proving a review-ready `emitEvent` produces a `landable` wake, and one for re-registering during a retry backoff.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

