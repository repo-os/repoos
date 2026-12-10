## TL;DR

RepoOS can now tell an orphaned shared Android emulator from one that is legitimately in use, and reclaim it for the heavy-job budget instead of waiting on it forever. The reclaim rule is token-verified (starter PID plus `ps` start token), refuses to act while a marked emulator-backed check is running, and never lets the stats/dashboard path stop the device. The reference wrapper and operator contract are documented; applying the wrapper on bee is the separate human task #1342. One engineering round and one review pass; verdict `good to go`; landed 2026-12-10T20:36:13Z as `7a22f1dd177d19c78e50ee75c7fa06d6aeae515b`.

## Outcome

Task #1324 had wired host-wide heavy-job admission to `~/bin/emu status`, but `emu status` records no starter. If the project that started the emulator crashed, the emulator kept running and kept consuming the single heavy slot until an operator ran `emu stop`. This task defines and implements the RepoOS half of the contract:

- `~/bin/emu` is expected to write `/tmp/emu.starter.json` containing the starter PID, the `ps` start token, and optionally the project. The reference writer is documented in `user-docs/shared-android-host.md`; the deployed wrapper on bee is untouched by agents.
- `readSharedAndroidStarter` parses the starter file; `sharedAndroidStarterIsLive` requires both a live PID and a matching start token, so PID reuse cannot create a false orphan.
- `sharedAndroidCountsTowardBudget` treats the emulator as blocking when a device is reported and either no starter file exists, the starter is live, or a slot with `sharedAndroidCheck: true` is active. Only a dead starter with no such slot marks the device as reclaimable.
- Admission (`reclaimOrphan: true`) best-effort runs `emu stop`, removes the starter file, clears probe caches and applies a 30-second per-process cooldown. The stats probe (`reclaimOrphan: false`) never stops anything and still reports the emulator as load, so dashboards and `heavyJobCounts` do not under-report.
- `acquireCrossProcessSlot` now records `sharedAndroidCheck: true` on slot metadata when `androidCheck` is set, which is the signal that an earlier-started device may still be in legitimate use.
- `pressureGuard` thresholds are unchanged, as required.

Tests in `src/ui-app/tests/local-resource-gates.test.ts` cover the dead-starter/orphan and live-starter/untouched cases using fake `emu` wrappers, so no real `~/bin/emu` or shared device is touched. Reviewer verdict: `good to go`, with the noted caveat that until #1342 deploys the wrapper on bee, behaviour on the host is unchanged from #1324.

## Process stats

- Created: 2026-12-10T01:15:19Z · Done: 2026-12-10T20:36:13Z → 19h 20m 54s elapsed. Engineering work began at 17:09:48Z (override), task went `active` at 17:10:17Z.
- Engineering rounds: 1 (`opencode`, model `opencode-go/glm-5.3-flash`).
- Engineer sessions: `composer-2.5` — 1518s, 1000 tokens, errored (process exited with an error); `opencode-go/glm-5.3-flash` — 2650s, 424,481 tokens, $0.12733984, finished. Total recorded engineer tokens: 425,481. Only the glm session has a recorded cost; composer session cost is not recorded.
- Review passes: 1, `reviewer` / `composer-2.5`, started 2026-12-10T18:48:51.521Z, 47s, verdict `good to go`. Reviewer tokens and cost not recorded.
- Routing: `Model router (jev)`, model unknown, 0s.
- Restarts/swaps: one — `composer-2.5` errored, then `cli_override`/`model_override` at 2026-12-10T17:39:11Z moved the task to `glm-5.3-flash`.
- Close-out gate: completed in 1676s.
- Cost total across roles: not recorded beyond the $0.12733984 engineer figure.

## What went wrong

- **Errored engineer session.** The first engineer run (`composer-2.5`) exited with an error after 1518s and 1000 tokens. The task was stopped by request at 17:39:08Z and restarted under `glm-5.3-flash` at 17:39:11Z. The prior session's WIP checkpoint was reviewed and carried forward by the new session.
- **Repeated turn ends without handoff.** Several engineer turns ended cleanly with no review request — first because an undelivered queued message had to be delivered (exit code 143, at 17:18:05Z, 17:29:54Z and 17:34:54Z), then repeatedly while the engineer waited on a long-running scoped check (17:53Z through 18:43Z). CTO completion reminders fired roughly every five minutes throughout.
- **Orphaned check process.** At 17:39:12Z an orphaned run process was stopped: pid 49355, `/opt/homebrew/bin/bun /Users/nick/.bun/bin/repoos check`, cpu 2s, age 3m. This was collateral from the engineer stop/restart.
- **Slow/queued scoped check.** The self-check at priority 30 waited for a validation slot alongside another task's pre-review validation, then spent a long UI build and a 290-file test run. Progress was reported as normal, not stuck.
- **`ui-smoke` gate failure.** Server-side finalization failed twice with `smoke fixture task card: waitForFunction: Timeout 40000ms exceeded`. This matches the known smoke-under-load flake tracked as #1332, triggered by concurrent checks on the host. Resolution was evidential rather than a code change: scoped `repoos check --changed main` passed twice locally, isolated `repoos check --step ui-smoke` passed, and all 35 local-resource-gates tests passed. The branch touches no UI code, so this was not fixable here without scope creep. The task note records the diagnosis for future readers.
- **Handoff deferred by queued messages.** At 18:43:04Z handoff was deferred: one queued message had to be read before review. The engineer was resumed, delivered the messages, and handoff proceeded; status moved `active → review` at 18:48:45Z.
- **Post-review message overdue.** A message queued at review time was still undelivered after 60 minutes (19:54:21Z). No effect on the code, but worth noting as a coordination loose end.
- **Task-file merge conflict.** The reviewer anticipated a task-file-only conflict on `work/1329-*.md`; close-out heals that from main, and landing succeeded.

## Learnings

- **Cleanup of shared infrastructure needs an explicit, token-verified ownership contract.** Inferring ownership from a shell's `$PPID` was tried on #1324 and correctly rejected: short-lived shells made false orphans likely. A starter file containing PID **and** a `ps` start token is the durable pattern, and it is already the pattern local check slots use for dead holders.
- **Separate “report load” from “free capacity.”** Stats and dashboards should keep counting a dead-starter emulator (`reclaimOrphan: false`) so load is not hidden; only admission, where a waiter can act, should attempt `emu stop`. This avoids blocking the git worker while still preventing one-slot deadlocks. This is documented in `docs/shared-android-accounting.md`, which is the right home for the rule.
- **Marked slot metadata is the right proxy for “possibly still in use.”** When the original starter is gone, a live `sharedAndroidCheck: true` slot is a better reason to leave the device alone than any timing heuristic.
- **Vitest ESM namespace spying fails.** `vi.spyOn(node:child_process, "spawnSync")` does not work; a table-driven fake-wrapper test proved the stats path never stops the emulator instead. Worth remembering for the next time a test wants to assert “this callback did not shell out.”
- **The smoke-under-load failure is a known environmental flake, not a branch defect.** The useful habit, already encoded in this task's notes, is to pin the failure to #1332 with the exact signature and record the local evidence rather than widening the branch. Background belongs with #1332 and the debugging docs (`docs/debugging-check-failures.md`), not in this report alone.
- **Scope split protects human-owned hosts.** The wrapper deployment on bee was deliberately carved into a human task with a step-by-step guide (#1342). The durable rule — agents must not edit `~/bin/emu` on bee — already lives in the task body and should stay visible in the shared-host docs.

## Follow-ups

- **#1342** (human, inbox, created 2026-12-10T17:52:02Z): apply the starter-file wrapper to bee's `~/bin/emu` — writes `/tmp/emu.starter.json` on start/reuse and removes it on stop. Depends on this task; until it lands, orphan reclaim on the host is inert.
- **#1332** (pre-existing, p2): the `waitForFunction` 40000ms `ui-smoke` flake under concurrent checks. Not filed by this task, but it is the reason finalization needed two attempts; this report records the matching signature and local evidence for that task.
- No other tasks were filed from this run.

<!-- repoos:generated-changes -->
## Changed files

- No changed files.
