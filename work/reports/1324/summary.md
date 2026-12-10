## TL;DR

A shared headless Android emulator on a host now occupies exactly one unit of RepoOS's existing host-wide local heavy-job budget, discovered by running the operator's own `~/bin/emu status` wrapper, without changing `pressureGuard` thresholds or verdict logic. Checks that genuinely need the device opt in per step (`sharedAndroidCheck = true`, which `repoos check` turns into `REPOOS_SHARED_ANDROID_CHECK=1` before slot admission) so an emulator-backed check cannot deadlock waiting on the unit its own emulator holds at a limit of one. Final verdict: **good to go** (review pass 7), landed as commit `aadffff48fec889c9dfd6f4c4d1aa5fc46e6bf73`.

## Outcome

The follow-up to #1323 closed the gap where every project on a host saw only its own check slots while a shared emulator added memory load invisible to admission. The change extends the cross-process slot pool in `src/core/cross-process-slots.ts`:

- **Discovery** is host-level observation. A successful `emu status` reporting an `emulator-<port>` line counts as one occupied unit; a missing, failing, or slow wrapper counts as none, so a broken probe never blocks unrelated checks.
- **Counting** is one unit per host per emulator, shared by all checkouts, added to `heavyJobCounts`' `running` figure for stats. A short-lived `.allocation` lock under the slot root serializes the capacity check so two projects cannot both take the last slot.
- **Deadlock avoidance**: a selected check step declaring `sharedAndroidCheck` makes `repoos check` set `REPOOS_SHARED_ANDROID_CHECK` before the outer heavy slot is taken, covering CLI, handoff, and close-out children; capacity then admits one marked check alongside the emulator at a limit of one. The marker is restored after the plan finishes.
- **Stale recovery** stays with the existing PID/heartbeat/wedged-slot reclaim for process-owned check slots. The emulator holds no slot directory, so it cannot wait on itself.
- **Stats path** never blocks the git worker: `probeSharedAndroidForStats` returns `false` on a cold cache, refreshes via async `execFile`, and caches for five seconds.
- **Docs**: new `docs/shared-android-accounting.md`, plus updates to `docs/memory-pressure-guard.md`, `user-docs/shared-android-host.md`, and `user-docs/check.md`.

The driver's scope decision (2026-12-10, after four review rounds) narrowed one acceptance criterion: an emulator left running by a crashed project is real load and keeps counting until `emu stop`; automatic orphan reclaim needs the wrapper to record its starter and became a separate follow-up. Two design choices worth flagging: counting observes ADB state rather than per-repo lease files (a lease can outlive a crashed project or double-count), and the marker is run-wide for that `repoos check` invocation, not limited to the device step.

## Process stats

- **Wall clock, created to done**: 2026-12-09T15:48:03Z → 2026-12-10T07:15:45Z, 15h 27m 42s.
- **Engineering rounds**: 5 recorded (round 1 2026-12-09T21:53:42Z through round 5 2026-12-10T05:42:54Z), all with agent `cursor` and model `composer-2.5`.
- **Review passes**: 7 recorded; passes 1–6 returned "needs some work", pass 7 returned "good to go" (2026-12-10T05:30:57Z). Reviewer was `claude code` / `haiku` on every pass. Six reviewer session rows exist: 910s elapsed in total, 180,508 tokens, $0.48825637 (the seventh pass has no session row).
- **Engineer sessions**: two recorded with the same start (2026-12-09T18:33:14.826Z): `gpt-6.1-terra`, 3573s, 537,735 tokens, errored ("Reading additional input from stdin..."); `composer-2.5`, 997s, 541,735 tokens, finished with a finalization error. Engineer cost is not recorded. Recorded engineer tokens across those two sessions total 1,079,470; the numerous crash-restarted sessions carry no token figures.
- **Restarts / swaps**: engineer agent+model was changed by human override at 2026-12-09T20:54:48Z from `codex` + `gpt-6.1-terra` to `cursor` + `composer-2.5`. Nine crash-recovery entries and six watchdog restarts (at roughly ten-minute intervals) occurred before that swap, all on the pinned codex model. Later watchdog restarts: 2026-12-09T23:12:45Z, 2026-12-10T01:12:56Z, 01:58:49Z, and 04:19:52Z (identical check failure).
- **Debugger sessions**: 9, agent `debugger`, model `opencode-go/deepseek-v4.1-flash`, each 3–7s; tokens and cost not recorded.
- **Close-out gate**: completed twice, in 1671s and 1890s.

## What went wrong

- **Codex engineer never got off the ground.** From 2026-12-09T19:42Z the pinned `codex` + `gpt-6.1-terra` engineer repeatedly exited with "Reading additional input from stdin..." and a rollout-recording error. RepoOS tried two resume-based recoveries, then surfaced instead of swapping because the human-set override was pinned; the watchdog restarted it six times. Resolved only when the override was changed to `cursor` + `composer-2.5` at 20:54:48Z. The two turns before that (18:33:57Z, 18:39:49Z) also ended cleanly with no handoff — the engineer described the design constraints it had found and stopped.
- **Two long stretches of no visible work.** The engineer spent many turns "Checking check status and finishing verification" while a foreground `repoos check` ran; the CTO nudge then queued messages the engineer never read, several turns were killed with exit 143 solely to deliver one, and orphaned children (`bun repoos check`, an `ssh` probe, repeated `sleep 60`) were reclaimed 14 times across the run. Message delivery, not code, drove most of the turn churn.
- **Four failed handoffs**, each with a distinct cause: worktree changed while the gate ran (`src/core/cross-process-slots.ts`, `src/ui-app/tests/local-resource-gates.test.ts` appeared mid-check, 23:46:13Z); three remote-validation test failures in `local-resource-gates.test.ts` (01:31:30Z); a remote `work-board-large-perf-browser.test.ts` failure on bee (03:55:25Z); and a missing engineering-report draft `.repoos/engineering-report-drafts/1324.md` (05:14:40Z). All were fixed on the branch and re-run.
- **Review ran out of rounds once.** `review-rounds-exhausted` was set at 2026-12-10T00:04:34Z and cleared by a human at 00:54:30Z.
- **Repeated review classes.** The same four complaints recurred across passes: the opt-in marker never reaching admission (pass 1), a blocking `emu status` probe on stats/hot paths (passes 2–3), docs describing behaviour the code did not have (passes 3–6), and out-of-scope automatic teardown. Pass 5 rejected the starter-PID `emu stop` reclaim because bee's deployed wrapper never wrote that file and the proposed wrapper used `$PPID`, which could kill emulators other projects were using; round 4 removed the reclaim wholesale, along with its tests and the doc claims, replaced by a test that status alone drives counting. Pass 6 caught an exact-count test reading the live host emulator (`engineer-resources.test.ts`), fixed by injecting `() => false`.
- **Host pressure during the gate.** At 04:25:39Z the guard escalated a check wait: swap in/out 90.9 MB/s over 26.703s (limit 1.0 MB/s) and pageouts 353 KB/s over 26.703s (limit 256 KB/s), with the wait exceeding the handoff deadline for 30m; it cleared at 04:52:48Z.
- **Unrelated test churn carried on the branch.** To get the remote gate green, `work-board-large-perf-browser.test.ts` was loosened (median-of-three opens, idle budget 2000→3000 ms) with a matching `docs/qa/2026-11-large-board-perf-qa.md` edit — the reviewer flagged in pass 7 that this is not emulator work.

## Learnings

- Heavy-job visibility and admission must share one discovery path. Counting an emulator only in dashboard stats would have recreated the incident.
- Account for shared host processes by observing the interface operators already use (`emu status`), not by inventing lease files. Best-effort cleanup that mutates shared infrastructure (`emu stop`) needs an explicit wrapper contract; inferring a starter from `$PPID` is unsafe. This belongs in `docs/memory-pressure-guard.md`, which the change already touches.
- When a wire format sits between plan parsing and admission (here `REPOOS_SHARED_ANDROID_CHECK`), test the public entry (`acquireLocalCheckSlot` with env), not just the primitive. This is a general test-design lesson worth adding to `docs/agent-workflow-rules.md`.
- Exact-count tests must inject probes; never let a test read live host state (bee's emulator changed `running` from 2 to 3). Relevant to `docs/debugging-check-failures.md`.
- Separate sync admission probes (fresh, cached per tick) from async read-mostly stats probes (cold-false plus TTL cache) whenever the probe shells out on a latency-sensitive worker.
- A human-pinned agent override blocks crash-driven swapping; wording the surface message clearly (as here) matters, but recovery still needs a human. Consider documenting the pin-versus-swap trade-off in `docs/agent-workflow-rules.md`.
- The `sharedAndroidCheck` marker admits every step of a run at limit one, which can put two heavy units on a budget of one. Intentional, documented in `user-docs/check.md`, but worth remembering as a capacity trade-off.

## Follow-ups

- **#1329** — automatic orphan reclaim for a running shared emulator, requiring the `emu` wrapper to record its starter; deferred because bee's deployed wrapper cannot support it safely. (Referenced in round 4's report; not listed under Linked tasks.)
- Not filed, but outstanding per pass 7: `src/ui-app/tests/local-resource-gates.test.ts:626` still calls `heavyJobCounts(lockRoot)` with the live default probe and should inject `() => false`; the perf-test budget loosening could be split off; and tests for restoring `REPOOS_SHARED_ANDROID_CHECK` and for a run selecting no marked step not inheriting it are still missing.

Depends on **#1323** (done), which records the host setup and the `emu` wrapper in `user-docs/shared-android-host.md`.

<!-- repoos:generated-changes -->
## Changed files

- No changed files.
