---
id: summary
title: summary
type: feature
status: inbox
priority: p2
area: general
assigned_to: ai
created_by: ""
branch: ""
---
## TL;DR

Adding or removing an allowlist row in Agents → Budget Controls was slow because the API handler waited for tailnet SSH propagation to finish, including a 10 s budget per unreachable member. The shipped fix persists the local group write, returns immediately with `propagation.state: "running"`, and pushes to other members in a background job with concurrent SSH; the UI polls status and keeps the existing **Retry** action. With a fake hanging SSH peer, the mutation returned in about 126 ms against a `< 1000 ms` test assertion, versus roughly 10 s or more per dead host before. Review pass 1 found two real defects (premature success toast, overlapping background jobs); both were fixed. Pass 2 returned **good to go**, and the task released successfully at commit `0997d481fbde860f2f4a2986859c9c2249aa1108`.

## Outcome

What shipped, in plain English:

- The allowlist mutation route (`/api/budget/allowlist-group/...`) no longer awaits remote members. It writes the local group file, reloads config, seeds a per-group propagation record (`applied` locally, `pending` remotely), starts discovery plus SSH propagation in the background, and responds.
- Remote SSH calls were already issued with `Promise.all` at the propagation layer; the actual bug was that the HTTP handler still awaited the whole fan-out. Propagation now runs detached, with an `onResult` callback updating each member row as SSH completes.
- New endpoints expose propagation status and retry, registered in `server.ts` and `api-route-parity.ts`. Retry re-contacts only failed members.
- The Budget Controls UI closes the add dialog on the fast response, polls every 1 s while propagation is running, shows `applied` / `pending` / `unreachable` per member, and surfaces **Retry** via `needsRetry` when a remote member did not apply.
- The CLI path keeps an explicit `wait: true`, so scripts that expect final member statuses in one response still get them. `propagate: false` remains local-only and synchronous, unchanged.
- Group rows still never get copied into committed `repoos.toml`; who may edit the allowlist is unchanged.
- Tests use a fake `remoteExec` that holds the first SSH attempt open. They assert the mutation returns under one second (recorded ~126 ms), that status transitions from `pending` to `unreachable`, that retry makes a second SSH call and ends `applied`, and that the group file changed while `repoos.toml` did not.
- `docs/allowlist-groups.md` documents the background push, polling and retry behaviour.

Measurement caveat: the “before” figure is reasoned from the existing 10 s per-member timeout, not a logged live tailnet measurement; the “after” figure comes from the faked-SSH test. No live timing of one add and one remove with and without real members was recorded, so the “measure first” criterion is only partly evidenced. Both reviews also noted that propagation state is in-memory: a server restart makes the poll return null.

Final verdict: review pass 2, **good to go**, carrying a `STALE-EVIDENCE-ONLY` note asking for a fresh Budget Controls capture on the final HEAD. A later UI verification at 16:46:32 passed with 1 of 1 shot and a clean console. The close-out gate completed in 1368 s and the release succeeded.

## Process stats

- Wall clock, created to done: 2026-12-10T02:22:26Z → 2026-12-10T17:04:03Z = **14 h 41 m 37 s**.
- Development rounds: **1** (Round 1, recorded 2026-12-10T14:44:27.808Z).
- Review passes: **2** (needs some work, then good to go).
- Engineer: `composer-2.5` (Round 1 header records `cursor · composer-2.5`). The sessions table has two engineer rows, both starting 2026-12-10T02:26:08.580Z and both recording the same cost, `$2.3458534999999996`:
- model `sonnet`, elapsed 707 s, 26,134 tokens, finished;
- model `composer-2.5`, elapsed 5,926 s, 29,134 tokens, finished with `RetriableError: Connection stalled repeatedly`.
The record does not explain the duplicated start time or why one row is labelled `sonnet`; no aggregate token or cost total is recorded.
- Reviewer: `composer-2.5`, pass 1 elapsed 94 s, pass 2 elapsed 57 s. Reviewer tokens and cost are not recorded.
- Routing: Model router (jev), model unknown, elapsed 0 s, finished.
- Debugger: `opencode-go/deepseek-v4.1-flash`, recorded elapsed 0 s, errored with “the opencode agent timed out after 180s”.
- Restarts and swaps: watchdog restarted the engineer at 02:34:50 and 14:58:49; model/CLI overrides were logged at 02:24:26 and 09:28:25; the engineer turn was terminated repeatedly to deliver queued messages (exit code 143, plus one exit code 0); the cursor agent exited with a connection-stall error at 15:17:31.
- Close-out gate: 1368 s.

## What went wrong

- **A long early stall.** From roughly 02:25 the task sat with queued messages; the watchdog restarted the engineer at 02:34:50 because a message waited 4 m with no live process. At 02:49:29 the task was auto-surfaced as stuck and moved `active→ready` because the agent exited without emitting the handoff signal. Messages were reported overdue at 03:49:04, 04:19:03 and 05:39:17. A handoff at 04:29:45 was deferred because a queued message had to be read first, and a resume was logged at 04:29:47. Work resumed at 13:09:10 when the task moved `ready→active`.
- **Repeated forced turn endings during verification.** Between 13:27:39 and 13:45:41 the turn was ended several times to deliver queued messages (exit code 143, one exit 0). The recorded last assistant message was “Retrying verification after the ui-smoke timeout and completing handoff.” This was resolved by the message finally being delivered and verification progressing.
- **UI verification failure at 14:11:00.** Both phone (390×844) and desktop (1280×800) shots declared route `/` but the browser landed on `/work`, i.e. a login or redirect, so verification failed with 2 issues. It passed at 14:44:25 with 1 of 1 shot and a clean console.
- **Review pass 1 found two real bugs** at 14:46:08: the UI counted failures from an empty `results` array before background discovery ran, so it could show a false success toast; and a new propagation job replaced the record without cancelling the old job, letting stale group state keep going over SSH. Both were fixed with `await job.ready` seeding, `toastGroupPropagationOutcome`, and `isCurrent`/`shouldContinue` supersession, covered by new tests.
- **Remote validation failed at 14:55:35:** “test failure: gate exit 2 on bee”. This blocked handoff until fixed on the branch.
- **Runtime instability.** The watchdog restarted the engineer again at 14:58:49. At 15:17:31 the cursor agent exited with `RetriableError: Connection stalled repeatedly`; the debugger session errored after a 180 s timeout at 15:20:31. `needs_input` was recorded at 16:09:21.
- **Orphaned process.** At 16:21:34 an orphaned run process (`ssh`, pid 50242, age 6 m) was stopped. The log does not say which command spawned it.
- **Handoff failure at 16:48:51:** “could not commit finalized engineering report: A check is running; wait for it to finish.” This resolved on retry.
- **Bookkeeping anomaly.** The activity log records `status done→review` at 17:02:21, immediately after the pass-2 verdict, then `review→done, release:success` at 17:04:03. The log does not explain the intermediate write.

## Learnings

- **Separate “commit here” from “push elsewhere”.** User-perceived latency for distributed config is dominated by the slowest optional step — tailnet discovery plus SSH — not the local write, which is tens of milliseconds. The pattern belongs in `docs/allowlist-groups.md` (updated here) and is reusable for any multi-host config.
- **Background jobs need a generation check.** Replacing a propagation record is not cancellation; an in-flight job can keep pushing an old snapshot. `isCurrent`/`shouldContinue` plus tests is the durable fix, worth remembering when adding more background work.
- **Do not let consumers infer success from a partial response.** The handler must seed the job record (`await job.ready`) before responding, and the UI must read final outcomes, not an empty early array. This is a general API/UI contract lesson.
- **Keep an explicit synchronous escape hatch.** `wait: true` preserves CLI behaviour without forcing the UI to block. Worth documenting wherever a backgrounded path is introduced.
- **Test distributed paths with hanging fakes and a latency assertion.** Faking SSH and asserting a sub-second bound made the regression testable without real hosts.
- **Measure live, not only in tests.** The acceptance criterion asked for real add/remove timings with and without members; this change only has the faked figure. Future latency tasks should log the live numbers in the report.
- **UI shot gotcha:** a declared route of `/` can land on `/work` via login redirect. That belongs in `docs/agent-ui-and-preview-conventions.md` as a route/fixture caveat.
- **Handoff signalling:** the early stall was an agent exiting without the handoff signal. The existing AGENTS.md rule — put `::repoos-handoff-ready::` at the start of a line, preferably alone — is the right home; this incident is another data point for it.

## Follow-ups

None recorded; the Linked tasks section lists none. The reviews noted two open edges with no task id: propagation state is lost on server restart (poll returns null), and the “measure first” acceptance item is evidenced by tests rather than live tailnet timings.

<!-- repoos:generated-changes -->
## Changed files

- M src/core/allowlist-group-sync.ts: +1 / −3
- M src/ui-app/src/components/BudgetControlsPanel.vue: +1 / −3
