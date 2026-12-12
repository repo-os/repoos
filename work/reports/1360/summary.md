## TL;DR

Task 1360 added an advisory driver lease to RepoOS: a `repoos watch --needs-driver` session registers itself, heartbeats while its event stream is open, and clears its lease on exit; explicit `repoos driver register` / `unregister` commands do the same by hand. `repoos driver brief` now prints the registered driver and last-seen time, or a neutral “no driver”, plus one tip line telling drivers to watch rather than poll. The lease lives in gitignored `.repoos/driver-registration.json`, replaces any previous registration, and expires after 90 seconds without a heartbeat. The task was narrowed mid-flight: the “no driver is listening” warning, its Settings control and the dashboard/status display moved to #1361, so this branch ships registration and the brief only. Review pass 2 returned `good to go`; the task landed with recorded merge commit `5c26617a8a0494bc380cc8a79df5eb0fab8fc791` and `release:success`.

## Outcome

The shipped feature is deliberately small and advisory — nothing about registration can block a command or a watch.

- **Lease store.** `src/server/driver-registration.ts` keeps one registration under `.repoos/driver-registration.json`. Each `register()` gets a fresh opaque UUID, replacing the previous registration. `current()` returns `null` once 90 seconds have passed since `lastSeen`. `heartbeat()` and `unregister()` check the caller’s id, so an older watch cannot refresh or clear a newer driver’s lease. A resume heartbeat can revive an expired lease without stealing one owned by a later registration.
- **Watch integration.** `repoos watch --needs-driver [--as <name>]` registers only after the SSE response has a readable stream. It heartbeats while connected, releases its own lease on a clean exit, and resumes on reconnect — including after its lease expired — while staying out of the way of a newer registration. Registration failures are logged as advisory and do not stop event processing.
- **CLI.** `repoos driver register [--as <name>]` and `repoos driver unregister` are documented in `src/cli/help.ts`. `--as` is optional; an unnamed registration is shown as “unnamed”.
- **Brief.** `repoos driver brief` prints `Driver: <name> · last seen <timestamp>` or `Driver: no driver`, and the requested tip: “Run `repoos watch --needs-driver` in the background instead of polling; use `--as <name>` so the board knows you are driving.” No warning appears when no driver is registered; that belongs to #1361.
- **API and parity.** The server exposes `POST /api/driver/register`, `POST /api/driver/heartbeat` and `POST /api/driver/unregister`; the register and unregister routes have CLI commands. Heartbeat is an internal watch operation with a reasoned parity exemption rather than a separate user-facing command.
- **Docs and tests.** `user-docs/cli.md`, `docs/driver-notes.md` and `docs/board-events-contract.md` describe registration, replacement, expiry and unregistering. Tests cover the lease lifecycle, replacement, expiry, rejection of an empty unregister id, CLI output and watch registration.

Final verification: review pass 2, `good to go`; task status `done`; close-out release `success`. The merged diff contains no board-view or board-store change; UI activity is limited to `src/ui-app/tests/watch-cli.test.ts`. Shots were skipped automatically on both review passes because the docs site declared no docs shot.

## Process stats

- **Wall clock:** created 2026-12-12T04:07:02Z, done 2026-12-12T07:42:31Z — 3 h 35 m 29 s. Active from 04:07:11Z to done — 3 h 35 m 20 s.
- **Engineering rounds:** one recorded round report, `round-1.json` at 06:49:02.895Z, labelled `cursor` / `composer-2.5`. The activity log records eight engineer turns ending without a handoff: seven clean exits and one exit 143 used to deliver a queued message.
- **Review passes:** two. Pass 1 at 06:50:18Z returned `needs some work`; pass 2 at 07:20:19Z returned `good to go`. Both used agent `reviewer` with model `default`, in 71 s and 69 s.
- **Engineer sessions:** the sessions table records four engineer rows, all with start time 04:07:15.917Z: `gpt-6.1-terra` (4,210 s, 28,268,437 tokens, errored on the Codex quota), two `default` rows (5,181 s and 6,484 s, 28,269,437 tokens, finished), and `composer-2.5` (8,206 s, 28,269,437 tokens, finished). The three finished rows carry the same token figure, so 28,269,437 is the recorded total, not a four-row sum.
- **Debugger:** `opencode-go/deepseek-v4.1-flash`, one session at 04:52:01.862Z, 6 s, finished. Tokens not recorded.
- **Routing:** Model router (`jev`), model unknown, six sessions of 0 s each (04:07:11.429Z, 04:53:36.019Z, 04:53:39.562Z, 05:53:10.759Z, 06:49:04.698Z, 07:19:07.194Z). Tokens not recorded.
- **Restarts / swaps:** Codex `gpt-6.1-terra` → `opencode` + `opencode-go/deepseek-v4.1-flash` at 05:52:38Z after 1/3 crashes in 30 m; a `cli_override, model_override` followed at 05:58:11Z. The final round report names `cursor` / `composer-2.5`.
- **Tokens:** 28,269,437 engineer tokens recorded; the errored Codex row records 28,268,437. Reviewer, debugger and routing token counts were not recorded.
- **Cost:** not recorded for any role.
- **Close-out gate:** completed twice — 651 s at 07:31:29Z and 629 s at 07:42:02Z. The reason for the second run is not recorded; the final release recorded `success`.
- **Final suite counts:** not recorded.

## What went wrong

- **Handoff loop.** Six engineer turns ended cleanly without a handoff between 04:08:29Z and 04:46:41Z. The watchdog auto-resumed three times (04:27:41Z, 04:35:57Z, 04:43:27Z) and escalated to `needs_input` at 04:52:00Z when no handoff followed. The resolution was scope, not another resume: the acceptance criteria were rewritten at 04:53:23Z (5 added, 7 removed), cutting the warning, Settings and dashboard work to #1361. A seventh clean-exit no-handoff turn occurred at 05:18:56Z while a queued message was being delivered.
- **Codex provider quota crash.** At 05:52:38Z the engineer exited with a Codex usage-limit error after 4,210 s and 28,268,437 recorded tokens. Crash recovery switched the pair to `opencode` + `opencode-go/deepseek-v4.1-flash` (1/3 crashes in 30 m), the task went `needs_input`, and an override was recorded at 05:58:11Z. The eventual round-1 report is labelled `cursor` / `composer-2.5`; the sessions table still shows the earlier `gpt-6.1-terra` and `default` rows.
- **Queued messages stalled behind idle turns.** One message sat undelivered for 16 m with no engineer output, so the turn was ended at 06:08:50Z with exit 143 to deliver it. A second message sat for 3 m and was delivered the same way at 07:07:54Z. Both resolutions were the delivery fallback working as designed, but each cost another turn.
- **Review pass 1 found a real ownership bug.** `DriverRegistrationStore.unregister("")` treated the empty string like an omitted id, and the route accepted it, so a malformed request could clear the current driver instead of failing the ownership check. The fix rejects an empty id in both the route and the store and adds a regression test; pass 2 explicitly confirmed it.
- **The engineering report was stale and partly unlanded.** Pass 2 noted the report’s `sourceSha` (`45f8df5`) lagged the reviewed branch (`cdbf06e`) and refused to treat its claims as evidence. The round-1 narrative also describes a board initial-load race fix and a regression test for overlapping responses; neither is in the merged diff, which has no `src/ui-app/src` change. No code impact, but the report’s change summary does not describe the landed tree.
- **Two unrelated suite timeouts** occurred in a heavily loaded local run and passed when rerun in isolation. They did not block the handoff.
- **CTO nudges were held** because a message was already queued or the handoff gate was still running. No intervention was needed.

## Learnings

- **Presence should follow the subscription, not the process.** Registering before the event stream is readable, or keeping heartbeats through a disconnect, overstates “someone is listening”. The lease lifecycle belongs to the SSE stream, with an explicit resume path for reconnects.
- **A lease needs an identity on every write path.** Cleanup and reconnect are exactly where an old watcher can erase a newer driver. The id guard is not ceremony; it is the difference between “last writer wins” and “current driver wins”. This is documented in `docs/driver-notes.md` and enforced by tests.
- **Empty string is not “omitted”.** The pass-1 bug is a reusable class: optional identity parameters must reject an explicit empty value at both the HTTP boundary and the store. The same check is worth applying to other lease or token-shaped APIs.
- **Advisory state must fail open.** The watch keeps processing events when registration fails, and a one-shot registration expires unless a live watch refreshes it. That is intentional and should stay explicit in the docs so a future change does not turn presence into a gate.
- **Three auto-resumes cannot fix an over-wide task.** The handoff loop broke only when the task was narrowed and the remaining work given its own task. The watchdog escalation was correct, but the durable lesson belongs in `docs/driver-notes.md`: when an agent repeatedly reports “not complete”, check scope before resuming again.
- **Review the diff, not the report.** A round report is evidence only when its source commit matches the reviewed branch tip, and even then its claims should be checked against the diff. The existing `docs/agent-workflow-rules.md` rule about re-reading live state could carry one sentence about comparing `sourceSha` to HEAD.
- **The brief tip is the migration path.** Existing projects’ `AGENTS.md` files were deliberately left alone; drivers learn about registration from the brief they already read.

## Follow-ups

- **#1361** — “Driver registration: warn when no driver is listening, Settings control and dashboard display”, dependent on #1360, created 2026-12-12T04:53:11Z and `inbox` at the time of this record. Filed because the warning, `driver.expected` / threshold settings and UI display were cut from #1360 to keep it small.

No other follow-up tasks were filed. One gap has no task id: the board-load race described in round 1 is not in the merged diff, so if it is still real it needs its own task rather than being assumed fixed here.

<!-- repoos:generated-changes -->
## Changed files

- No changed files.
