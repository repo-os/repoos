## TL;DR

Two server-side defects behind the #1311 restart loop are fixed. The watchdog's active-without-engineer recovery now refuses to relaunch a task that is waiting on a human answer, the CTO monitor's idle-nudge loop skips the same state, and the frontmatter parser no longer splits a quoted question at its commas. One engineering round, one review pass (`good to go`), landed as `fb5400d` after five close-out gate runs.

## Outcome

The task existed because of what happened on #1311: an engineer correctly stopped to ask for missing facts, and the watchdog ("restarting engineer after 10m with no live process") plus the CTO monitor (`restart-stalled-agent`) restarted it roughly 20 times between 2026-12-06 14:44Z and 17:47Z, still running the next morning even after the task had been escalated to `needs_input`. Each restart burned model quota and changed nothing.

The root cause was ordering, not a missing guard. `recoverActiveTasksWithoutEngineer` runs earlier in the watchdog scan than the stuck-task check that already skipped `needsInput`. Its pure planner weighed status, holds, pauses, queued work, handoff state and elapsed time — but not `needsInput` — so it returned "recover", after which the application path explicitly cleared `needsInput`, wrote a restart activity entry and launched a fresh engineer. The later guard could never fire because the earlier pass had already erased the waiting state.

The fix adds `needsInput` to the planner's task shape and returns a skip decision before the elapsed-time recovery logic, so the invariant lives at the decision point rather than at launch. `CTOMonitor`'s idle nudge loop, which could still send an automatic completion prompt while a human question was outstanding, got an explicit skip; the `restart-stalled-agent` candidate check in `cto-actions.ts` and the crash-recovery planner already rejected `needsInput` and were left alone. For the second defect, the generic frontmatter parser accepted inline lists but tokenised them with a bare `split(",")`, so `"Which apps, if any, should be included?"` became several fragments; the tokenizer now splits only at commas outside quoted strings and honours escaped double quotes. Task questions are still written as block lists, so this repairs reading of persisted inline values without changing the write format.

Six files changed: `src/core/active-without-engineer-recovery.ts` (+2/−1), `src/core/frontmatter.ts` (+20/−1), `src/server/cto-monitor.ts` (+3/−0), plus regression tests in `active-without-engineer-recovery.test.ts` (+19), `cto-actions.test.ts` (+31) and `frontmatter.test.ts` (+7). Base tree `d7590001552d24cf365dcdc82d768324c1406ea9`, source tree `b13e3f1883d17c7935ba3689e67e3ed96b261ecf`. Both acceptance criteria — no automatic restart while waiting on a human, and a comma-containing question stored and shown whole — are covered by tests.

Final verdict: review pass 1 returned `good to go`; the close-out gate completed and the task moved to `done` with `release: success`. Shots were skipped by the handoff note: the 8 changed paths touch no capture target's globs, matching the task's "server-side change only; no new UI" constraint.

## Process stats

- Engineering rounds: 1 (Round 1, started 2026-12-09T04:03:37.923Z).
- Review rounds: 1 pass (2026-12-09T06:29:53.629Z, state `ok`, verdict `good to go`). No review-driven rework rounds.
- Created: 2026-12-07T01:26:56Z. Done: 2026-12-09T17:54:47Z — 64h 27m 51s end to end. Most of that was the task sitting in `needs_input`/`inbox`: it only went `ready → active` at 2026-12-09T04:03:26Z, so active work spanned 13h 51m 21s.
- Engineer: `codex` / `gpt-6-luna`, session elapsed 6989s (1h 56m 29s), 45,622,673 tokens, cost not recorded.
- Reviewer: `cursor` / `composer-2.5`, 54s. Cost and tokens not recorded.
- Routing: `Model router (jev)`, model not recorded, 0s.
- Debugger: two sessions, both `opencode-go/deepseek-v4.1-flash`, 12s and 15s. Tokens and cost not recorded.
- Restarts or model swaps of engineer/reviewer: none recorded. A `cli_override` and `model_override` were applied at 2026-12-09T04:03:22Z to start the task.
- Cost totals: not recorded.
- Close-out gate: completed 5 times (1517s, 1044s, 1163s, 1122s, 2296s) between 2026-12-09T07:32:29Z and 2026-12-09T17:52:34Z — 7142s total.

## What went wrong

**First post-handoff check was red on unrelated grounds.** The first full changed-path check surfaced test failures involving browser timing, temporary fixtures and environment-dependent assertions. A test-only retry narrowed it to one sign-in browser test that lost its execution context during navigation; running that test in isolation passed, and the subsequent full changed-path check was green (build, test suite, rendered contrast audit, UI smoke). Cost roughly one extra check cycle; no code change was needed.

**The close-out gate ran five times before the task landed.** Gate completions are recorded at 07:32:29Z (1517s), 07:50:02Z (1044s), 08:56:16Z (1163s), 17:09:25Z (1122s) and 17:52:34Z (2296s), with `done` at 17:54:47Z. The records show repeated completed gates, not a failed gate, but nothing in the recorded facts identifies why the first four did not lead to a landing; treat the repeated 17–38 minute gate cycles as the dominant cost of this task's day.

**A queued message went undelivered for over an hour.** `message_queued` at 2026-12-09T06:28:54Z was still queued at 07:39:56Z (`message_overdue: still queued after 60m without being delivered`). An earlier message queued at 04:51:54Z was delivered 15 seconds later, so the delivery path was not uniformly broken — the overdue one coincided with the handoff and gate activity.

**Two CTO nudges were suppressed.** At 04:28:46Z and 06:26:52Z the monitor recorded "held — handoff gate is running". This is the system behaving as designed (a nudge would have been a wasted restart), but it means two of the day's automation attempts produced nothing.

**Eight orphaned run processes were reaped** by the watchdog during the run: pids 54092, 54249, 54311 and 54548 (`sleep 60`, 0s CPU, ages 10–34s), pids 96712, 96859 and 97120 (`muse --version`, 0s CPU, ages 14–41s) and pid 97123 (`curl`, 0s CPU, 56s). These were incidental leftovers rather than the restart loop itself, and were stopped automatically with no manual intervention.

## Learnings

**Recovery order beats recovery guards.** A skip condition placed late in a watchdog scan cannot protect a task from an earlier pass that has already cleared its waiting state and launched a replacement. The `needsInput` check belonged in the pure decision function, not in stuck detection or at launch. This generalises to any of the other automatic launchers (crash recovery, stall resume, CTO actions): each decision point needs its own view of `needsInput` rather than relying on a downstream guard. Worth a short note in `docs/agent-debugging-and-incidents.md` under the #1311/#1312 incident, or a paragraph in whichever doc describes the watchdog scan order.

**Delimiters in a serialised format need the format's quoting rules.** Splitting an inline list on commas without tracking quotes silently corrupts valid values even when the writer emitted them quoted. The write path here used block lists, so the bug only appeared on documents that had inline lists — a class of bug that is easy to miss because the common path never exercises it. Worth stating as a rule wherever frontmatter parsing is described.

**"Escalated to `needs_input`" is not the same as "protected from automation."** The flag existed and was honoured by some paths but not others, which is why the observed behaviour looked like a reset rather than a bug. Any new automatic launcher should be checked against it explicitly.

**Repeated close-out gate runs deserve investigation earlier.** Five completed gates across ten hours with no recorded failure reason is a signal that should be surfaced rather than absorbed; the gate cycle cost more wall-clock than the engineering did.

## Follow-ups

None recorded — the task lists no linked tasks.

The review pass noted one gap it did not treat as a blocker: the new CTO regression test exercises `runCtoMonitorSafeActions` / `restart-stalled-agent`, which already skipped `needsInput` in `cto-actions.ts`, and does not assert that `nudgeIdleActiveTasks` leaves needs-input tasks alone — the behavioural gap the engineer actually fixed in `cto-monitor.ts`. That focused unit test was recommended "later" but no follow-up task id is recorded, so it remains unfiled.

<!-- repoos:generated-changes -->
## Changed files

- No changed files.
