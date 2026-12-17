---
task: "1367"
pass: 1
at: "2026-12-16T17:42:06.300Z"
agent: reviewer
cli: opencode
model: opencode-go/deepseek-v4.1-flash
branch: feat/built-in-driver-wake-deliver-board-event
state: ok
tree_identity: "1a6922eca:"
---
## Verdict
needs some work — Core wake delivery is broken by the 90 s registration lease, and event selection does not follow `needs-driver`.

## Relevance
still relevant — No landed task replaces the sidecar; the problem still holds (#1348 only added the watch).

## Evidence
No UI captures apply (server/docs change). Engineering report source `7dcae863e` matches the reviewed code tree; later commits only update the task file and report.

## Bugs
- **Class: lease-bound registration lifecycle** — `src/server/driver-wake.ts:150-153` reads `DriverRegistrationStore.current()`, which expires after 90 s (`driver-registration.ts:57`). An explicit `repoos driver register --wake …` has no heartbeat, and the chat driver is told not to run a watch, so after 90 s `deliver()` sees no registration and clears queued lines. This breaks AC1 (no wake later than 90 s after registration) and AC3/AC4: retries for a busy thread or socket outage past 90 s drop the batch. Also `src/commands/watch.ts:338-343` POSTs `/api/driver/register` with only `{name}`, overwriting an explicit wake method with `null`; watch exit unregisters it. `routes/driver.ts:53-57` always replaces the registration.
- **Class: event selection divergence from needs-driver** — `driver-wake.ts:133-140` queues every projected SSE event except `attention.updated`. It wakes on routine `task.updated`, passed `task-check.done`, review start, successful close-outs and normal `agent.exited`, while it can never emit the `landable` or `start` items `driverItems()` derives from the brief and `/api/tasks/:id/landable` (`commands/watch.ts:138-159`). The prototype's main delivered event (`landable … review ready to land`) is therefore impossible, and routine progress pings the user's phone.
- **Class: unimplemented declared transport** — `routes/driver.ts:47` accepts and stores `claude-rc:<session>`, but `driver-wake.ts:107-113` has no sender and throws on every delivery, retrying exponentially. The task title and proposal explicitly require Claude remote-control wake; accepting the registration silently is misleading.

No further findings of this class were found after grepping: `DriverRegistrationStore` callers (`watch.ts`, `routes/driver.ts`, `driver-no-listener.ts`), `projectBoardWatchEvent` callers, `board-events.ts`, registration validation, docs, and tests. No new bare `node`/`npm`/`npx` invocation.

## Edge cases
- `deliver()` calls `void this.deliver()` from inside `try` while `sending=true` (`driver-wake.ts:173`), so it returns immediately; leftover lines rely on a later event's batch timer. An event arriving during send with the same formatted line is deleted by the success cleanup (`:172`).
- Min-interval waits can overwrite `retryTimer` without clearing the prior one (`:157-162`).
- Multi-line `agent.exited` causes can exceed the 12-line batch bound.
- Queue itself has no test (batching, coalescing, interval, busy retry, outage); only the Codex client is tested.

## Suggestions
Add `DriverWakeQueue` tests with a fake clock/sender, give wake registration a heartbeat or non-expiring store, share the needs-driver snapshot/reconciliation logic, and either implement or reject `claude-rc:` at registration.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

