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

Three flaky, host-dependent tests were made hermetic: the servers-command test now injects its registry and service listing, the local slot-pool tests point `REPOOS_LOCAL_CHECK_SLOT_HOME` at a temp directory and poll promptly for an expected rejection, and the debugger test's fake agent is a `/bin/sh` script instead of a Node process. No timeouts were widened and no tests were skipped; the recorded 20× loops passed for all three targets, with one unreproduced miss in a 19/20 tight loop later followed by 30/30. Review pass 3 returned **good to go**, close-out gate passed, and the branch merged as `f8fff48c8024ebe6b7e26c37dd10880f94251ba3`.

## Outcome

Task #1331 fixed a class of close-out flakes caused by tests reading the live state of the host. Three things shipped:

- **`tests/servers-command.test.ts`** no longer reads `~/.repoos/servers`. A `listRegistry` seam was added to `ServersCommandDeps`, matching the existing `listServices` and `getServiceStatus` seams, so the grouping test supplies its own fixture rows. The JSON path also receives the injected service list, because `registeredServiceRows` otherwise falls back to the host's real services and leaked project names into the output. The old `not.toContain("inactive-project")` assertion had only held because the real service list never contained the fake roots; it now expects `inactive-project` after the registry rows.
- **`src/ui-app/tests/local-resource-gates.test.ts`** now sets `REPOOS_LOCAL_CHECK_SLOT_HOME` to a fresh temp directory in a file-level `beforeEach` and restores it in `afterEach`, so slots held by another `repoos check` are invisible. An optional `pollMs` was added to `acquireCrossProcessSlot` with the production default (500 ms) unchanged, and the two cases that assert an expected timeout use a shorter wait and faster poll so the rejection is observed inside the Vitest budget.
- **`src/ui-app/tests/debugger-integration.test.ts`** keeps its event-based wait on the SSE `agent.output` stream, but its fake `opencode` is now `#!/bin/sh` printing one JSON line. The failure under load was the 5 s Vitest timeout consumed by a Node cold start plus server start, not a bad assertion.

The final status is `done` with `release:success`. Review pass 3 judged it **good to go**, noting the pass 1–2 source conflicts were resolved (only a task-file landing WARN remained, which close-out handles by taking main's copy). Remaining gap: acceptance criterion 1 (passing while a concurrent `repoos check` and a registered server run) is satisfied by construction rather than demonstrated live for the whole 20× loop; the reviewer accepted the isolation as sound.

## Process stats

- **Wall-clock, creation to done:** 2026-12-10T02:11:52Z → 2026-12-10T11:13:40Z = **9h 1m 48s**.
- **Engineering rounds:** 2 recorded — round 1 at 07:43:01 by claude code / sonnet; round 2 at 10:10:24 by cursor / grok-4.7-low.
- **Review passes:** 3, all cursor / composer-2.5 — pass 1 verdict 07:43:50 (`needs some work`), pass 2 at 09:03:33 (`needs some work`), pass 3 at 10:14:07 (`good to go`).
- **Close-out gate:** completed in 649 s at 11:11:15.
- **Sessions (role / agent / model / elapsed / tokens / cost / status):**
- Engineer / claude code / sonnet — started 02:20:52.987Z, 9912 s, 13,021 tokens, 3.4416563, errored.
- Engineer / cursor / grok-4.7-low — started 02:20:52.987Z, 11,731 s, 14,021 tokens, 3.4416563, errored.
- Reviewer / composer-2.5 — 43 s, 5,000 tokens, cost not recorded; 92 s, tokens and cost not recorded; 75 s, tokens and cost not recorded.
- Debugger / deepseek-v4.1-flash — 12 s and 11 s, tokens and cost not recorded.
- Routing / Model router (jev) / unknown — three sessions of 0 s, tokens and cost not recorded.
- **Totals:** a reliable token or cost total is **not recorded**. The two engineer rows share the same start time and the same recorded cost, consistent with one long session whose model was overridden (engineer stopped by request at 09:26:58, overrides at 09:27:02 and 09:28:20), so summing the two cost figures would double-count. Recorded token figures are 13,021 and 14,021 for the engineer rows and 5,000 for review pass 1; everything else is blank.

## What went wrong

The task took three handoffs and two engineer model changes, with most lost time spent waiting on slots, queued messages and stale merge state rather than on the test fixes.

- **Early engineer stalls.** Queued messages at 02:26:09 and 02:31:54 went undelivered; the watchdog restarted the engineer at 02:34:34 because a message had waited 8 m with no live process, then auto-surfaced the task active→ready at 02:44:00 because the agent exited without emitting the handoff signal. Two queued messages were delivered at 03:12:03.
- **Engineer process error.** At 03:47:09 the claude engineer exited with an error. Both engineer session rows carry the same reason: `Server finalization stopped at check: reused check inputs changed during handoff — run the check again. The same worktree can be resumed and retried.` The retry on the same worktree cleared it.
- **Check-slot wait.** At 06:16:55 a check wait escalated to `needs_input`: waiting behind #1324's check (pid 46851, alive), with slot holder 83382 dead for 5 s. It cleared at 06:17:10 when the check started. This is the same cross-process slot pressure the task was fixing in tests.
- **Unidentified check failure.** Round 1 records that the first server-side handoff failed at the tests step after 945.8 s with no failing test named; a rerun of `REPOOS_CHECK_CHANGED=main repoos check` passed every step. The failing test was never identified, and the round report says so rather than guessing.
- **Stale merge conflicts across two review passes.** Pass 1 and pass 2 both returned `needs some work` for conflicts with main in `src/core/cross-process-slots.ts` (branch `pollMs` vs main's `sharedAndroid` work) and `src/ui-app/tests/local-resource-gates.test.ts` (overlapping setup). Round 2 confirmed `git merge-tree` against current main was clean after merge commit `a225e484f`, keeping both sides; pass 3 accepted that resolution. Review also noted round 1's report predated the later JSON and `pollMs` fixes.
- **Second stall and a forced turn end.** Another queued message waited from 08:57 to 09:00:21, when the watchdog restarted the engineer. At 09:26:58 the engineer was stopped by request for a model override; an orphaned vitest process (pid 83794, age 1 m) was stopped at 09:27:09. At 09:41:56 the turn ended cleanly without a handoff to deliver a queued message (exit code 143); the watchdog auto-surfaced the task to review at 09:49:23 and the CLI handoff followed at 09:49:34.
- **False-positive screenshot gate.** All three handoffs logged `visible change, no screenshots` because no capture target matched the changed paths. The diff is CLI seams and tests, so this was a false positive, not a missing manual visual check.
- **One tight-loop miss.** Round 2 recorded `local-resource-gates` at 19/20 in a tight back-to-back loop, then 30/30 for the whole file in a separate 40.7 s run. The single miss was counted from Vitest's failed summary line and never captured as a named assertion, so it cannot be attributed to a specific case. Servers grouping and the debugger optimistic-turn test both passed 20/20 in round 2; round 1 recorded 20/20 for all three, with the debugger loop partly overlapping a deliberate CPU spin-load.

## Learnings

- **Host-global paths must be overridden before the module resolves them, and registry scans need a dependency seam.** Spying on an ESM namespace export did not reliably intercept the call inside `cmdServers`; the working fix was an injected `listRegistry`, plus injected services for the JSON fallback. Belongs in `docs/debugging-check-failures.md`.
- **A fake agent written in Node pays a Node cold start inside the test budget.** For fakes that only print, use `/bin/sh`. Same document.
- **An expected timeout is still a sleep.** If two expected waits fit inside the test budget only on an idle machine, the budget is the flake: shorten the wait being asserted and poll so the rejection is seen promptly, rather than widening the Vitest timeout. This reinforces the "remove races, do not widen timeouts" rule already in `docs/debugging-check-failures.md`.
- **After merging main, run `git merge-tree` against current main before trusting a stale review's conflict list.** Two consecutive passes named conflicts that the merge commit had already resolved; the reviewer's list can lag the branch. Worth a line in `docs/agent-workflow-rules.md` near the sync/conflict guidance.
- **State plainly when an acceptance criterion is met by construction rather than demonstrated live.** Criterion 1 asked for a concurrent `repoos check` and a registered server for the whole 20× loop; the engineer and both reviews said isolation was structural, not live-proven. That honesty is the right pattern, and the expectation should be spelled out in `docs/agent-workflow-rules.md`.
- **The screenshot gate can flag test-only diffs as "visible change."** A path-based heuristic cannot tell CLI seams from UI; recording it as a false positive in the handoff was sufficient here, and QA should keep treating an unexplained shot skip as a defect signal rather than noise.

## Follow-ups

None filed — Linked tasks records none. Reviewer pass 3's remaining items were optional (a 20× loop per named test title while another check holds real slots, and logging the failing case if the 19/20 miss reproduced); no task was created for either.

<!-- repoos:generated-changes -->
## Changed files

- No changed files.
