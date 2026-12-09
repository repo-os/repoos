## TL;DR

Shipped a shared-Android-host guide, verified bee's `emu start|stop|status` wrapper before documenting it, and added a one-line Android rule to the `repoos init` AGENTS.md template with a test. The resource pressure guard was deliberately left unchanged; follow-up #1324 covers counting a running emulator as a heavy job. Merged as `f3b18a4dfe8b299e1d28bd1d0ae36369b33798c5`; review pass 1 returned `good to go`.

## Outcome

RepoOS now has a findable reference for hosts that build several native Android projects at once. `user-docs/shared-android-host.md` (new, 72 lines) explains the working setup from bee:

- At most one shared headless emulator per host, 2 GB RAM, reused across tasks and stopped when the check finishes.
- Host-wide Gradle limits in the user's `~/.gradle/gradle.properties`: daemon idle timeout of 10 minutes, 4 workers, and a 1 GB Kotlin daemon, rather than per-project settings.
- Never start a private emulator when a shared one exists.
- The actual `emu start|stop|status` wrapper: port 5590, `-memory 2048`, `-read-only -no-snapshot -no-window -no-audio -gpu swiftshader_indirect`, and a lock so two starts cannot race.
- Prerequisites, port and AVD adjustments, and the observed lifecycle.

The guide was exercised on bee before being presented as recommended. With no device initially listed, two concurrent starts were run: one acquired the lock and reached ready, while the other exited with the lock message. `status` showed the device and `stop` returned OK. A separate start, reuse, status and stop sequence also completed; status showed the device had disappeared after the wait. The guide records those observations, including the emulator's port warning and the asynchronous-stop caveat.

Supporting changes:

- `user-docs/.vitepress/config.mts` gained a "Shared Android host" navigation entry under Dev targets (+1).
- `docs/memory-pressure-guard.md` gained a note (+13) recording the incident and reasoning: about 20 of 28 GB memory used, 4 GB swap full, four Gradle daemons at 1.4–3 GB each, and the headless emulator freezing with "System UI isn't responding". It links the user guide and argues that emulator accounting belongs in the shared heavy-job budget, while explicitly preserving the existing guard verdict and thresholds.
- `src/commands/init.ts` gained a two-line rule (+3) in the scaffolded AGENTS.md template pointing Android projects at the guidance, with coverage in `src/ui-app/tests/init-scaffold.test.ts` (+8). The repository's own `AGENTS.md` was not expanded, keeping it under its size limit.
- The docs name #0300 (native RepoOS Hub mobile testing, not started) as a future adopter; #0300 itself was not edited.

Final verdict: review pass 1, `state: ok`, `good to go`. Close-out completed and the release reported `release:success` at 2026-12-09T17:13:24Z.

## Process stats

- Created: 2026-12-09T15:40:57Z; done: 2026-12-09T17:13:24Z. Wall clock start to done: about 1h 32m 27s.
- Engineering rounds: 1 (round 1 recorded 2026-12-09T16:11:58.304Z).
- Review passes: 1 (pass 1 at 2026-12-09T16:12:54.195Z, state `ok`, verdict `good to go`). No re-review, restart or model swap recorded.
- Close-out gate: completed in 255s at 2026-12-09T16:43:56Z, then completed again in 537s at 2026-12-09T17:10:28Z. The facts do not record why it ran twice.

| Role | Agent | Model | Recorded activity |
| --- | --- | --- | --- |
| Engineer | codex | gpt-6.1-terra | started 2026-12-09T15:46:50.155Z; 857s elapsed; 11,347,646 tokens; cost not recorded; finished |
| Reviewer | reviewer | composer-2.5 | started 2026-12-09T16:12:03.995Z; 50s elapsed; tokens not recorded; cost not recorded; finished |
| Routing | Model router (jev) | unknown | started 2026-12-09T16:11:59.966Z; 0s elapsed; tokens and cost not recorded; finished |

Known token total: 11,347,646 (engineer only). No costs were recorded for any role. No watchdog restarts, engineer swaps or reviewer model changes are recorded.

## What went wrong

**UI verification failed on an external DNS lookup.** At 2026-12-09T16:01:20Z the handoff gate failed with one console issue: `api.iconify.design` could not be resolved while loading `https://api.iconify.design/simple-icons/github.svg` (`Name or service not known`). This was environmental, not a defect in the docs change. A message was queued at 16:01:21Z and delivered at 16:01:24Z; the task body was edited at 16:04:41Z, and verification passed at 16:11:43Z with 2 shots captured and a clean console.

**Handoff shots showed the wrong page.** The reviewer found that the handoff PNGs were the docs homepage (phone and desktop), not `/shared-android-host`, the new page this task added. The shots were non-blank, routes matched, and the console was clean, so the reviewer accepted them, but noted that auto-shots had not captured the new page and suggested a human skim `/shared-android-host` when signing off.

**The follow-up task was created with warnings.** The attempt to file the pressure-guard follow-up returned #1324 but warned that its body was underspecified and that its bookkeeping commit failed. The CLI also reported that it targeted the main checkout's board. Because that checkout is off limits to a task worktree, no further board operations were attempted. #1324 exists on main with `depends_on: ["1323"]`, so the docs reference is valid.

**Two CTO nudges reported the handoff gate held.** At 15:57:14Z and 16:07:14Z the CTO nudged with "held — handoff gate is running". These were ordinary queued-gate waits and resolved when the gate finished.

**Emulator verification exposed operational caveats, not failures.** Stopping is asynchronous, so the device can remain listed for a while; a reuse response may arrive before boot completes; and the wrapper is port-specific and does not track other users. The guide documents these behaviours and tells operators to check readiness and for other devices rather than claiming a fully coordinated host-wide service.

**Independent verification was not possible for the reviewer.** The reviewer could not re-run SSH against bee, so the recorded `emu` lifecycle evidence rests on the engineer's run. The reviewer listed this under "could not verify (environment)". There was no source-file merge conflict; only this task's own `work/1323-*.md` conflicted with main, which close-out resolves from main.

## Learnings

- **Test the lock's failure path, not just the happy path.** The `emu` lock rejects a competing start immediately rather than waiting. That is a deliberate, documented behaviour, but it means callers must decide whether to retry; a future wrapper that silently queues starts would change the contract.
- **Gradle properties are not a host-wide daemon budget.** The three settings bound idle time, worker count and Kotlin daemon memory, but do not cap how many Gradle daemons exist or their total memory. Coordination across projects still matters. This belongs with the existing pressure-guard guidance in `docs/memory-pressure-guard.md`.
- **Emulator accounting needs its own design.** Counting a running emulator as a heavy job is sensible, but a naive reservation could deadlock a check that needs the emulator it is waiting for. That is why #1324 asks for lifecycle, discovery, stale-holder recovery and tests before changing behaviour, and why this task did not touch `pressureGuard` thresholds.
- **Verify a recommended setup before documenting it.** The acceptance criterion forced a real bee run first, and that run surfaced the asynchronous-stop and reuse-timing caveats that a paper description would have missed. Keep this practice for host-level reference scripts.
- **Declared shots should target the page being documented.** Homepage shots passed mechanical checks but did not let the reviewer see the new guide. The durable place for that rule is `docs/agent-ui-and-preview-conventions.md`, alongside the existing shot guidance.
- **The durable homes for this task's knowledge are already in place:** `user-docs/shared-android-host.md` for operators, `docs/memory-pressure-guard.md` for the incident and guard reasoning, and the `src/commands/init.ts` template for newly scaffolded projects. No separate ADR was warranted for an operational guide.

## Follow-ups

- **#1324** — "Account for shared Android emulators in host heavy-job scheduling" (dependent, inbox, created 2026-12-09T15:48:03Z). Assess how a running shared emulator can count toward the host-wide heavy-job budget across RepoOS projects without double-counting or deadlocking emulator-backed checks; define lifecycle, discovery, stale-holder recovery and tests, preserving existing `pressureGuard` verdicts and thresholds unless separately justified.

<!-- repoos:generated-changes -->
## Changed files

- No changed files.
