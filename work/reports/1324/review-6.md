---
task: "1324"
pass: 6
at: "2026-12-10T02:17:37.618Z"
agent: reviewer
cli: claude code
model: haiku
branch: feat/account-for-shared-android-emulators-in-
state: ok
tree_identity: "e46cad047:"
---
Repeated review classes: earlier passes kept finding stats-path blocking, the marker not reaching admission, docs that describe behaviour the code lacks, and automatic teardown beyond scope. Pass 5's orphan `emu stop` reclaim is gone, `probeSharedAndroidForStats` is now async, and the starter-PID docs are removed, so those are fixed. The docs-versus-behaviour class came back in new wording, and a human should look at this recurring pattern because nothing but a reader catches it.

## Verdict
needs some work — the memory-pressure doc misstates when the emulator marker is set, and an exact-count test reads the live host emulator.

## Relevance
still relevant — `user-docs/shared-android-host.md` still says RepoOS does not count the emulator, and this branch implements the count.

## Evidence
None

## Bugs
- **Class: docs contradict behaviour** — `docs/memory-pressure-guard.md` (shared Android paragraph) says "a check plan that has a device step gets `REPOOS_SHARED_ANDROID_CHECK=1` set automatically". `sharedAndroidCheckEnvForPlan` in `src/core/check-plan.ts` sets it only when a selected step declares `sharedAndroidCheck = true`; no device step is detected. Name the flag instead.
- **Class: live host probe leaks into exact-count tests** — `src/ui-app/tests/engineer-resources.test.ts` ~L377–392 calls `heavyJobCounts(sharedLockRoot)` with no probe argument, so the default `probeSharedAndroidForStats()` reads the real `~/bin/emu status`. On bee, where this suite runs, an emulator reporting a device makes `running` 3 instead of 2, and the poll times out. Inject `() => false` at both call sites.

No further findings of this class were found after grepping: `docs/` and `user-docs/` for "device step" and emulator-count wording; `src/` for `heavyJobCounts(`, `probeSharedAndroidForStats`, and `sharedAndroidRunning` (the production caller, `git-worker-entry.ts` L220, uses the default probe); `src/ui-app/tests/` for `heavyJobCounts(`.

## Edge cases
- **Run-wide marker at limit one:** `cmdCheck` sets the marker for the whole run, so every step of a run that selects a marked step is admitted alongside the emulator, which means two heavy units on a budget of one. This is wider than the device step and is documented only in code. The human should confirm they accept it.
- **Ad-hoc `repoos heavy`:** `src/core/heavy-wrap.ts` never sets the marker, so an emulator-backed command run this way at limit one queues until `emu stop` unless `REPOOS_SHARED_ANDROID_CHECK=1` is set by hand. This is documented.
- **Dedup and reclaim:** one emulator counts once, because the observation is a single boolean per admission. Dead check holders are reclaimed by the existing PID logic (`slotDirs` digit-only filter excludes `.allocation`). Both behaviours are covered by the tests at `local-resource-gates.test.ts` L185 and L240.
- **Admission probe:** `sharedAndroidRunning` is a synchronous `spawnSync` with a 2 s timeout, refreshed at most every 5 s. It runs only in check and heavy-wrap processes, not the server.
- **Marker restore:** `cmdCheck` restores `REPOOS_SHARED_ANDROID_CHECK` in the catch and finally paths.

## Suggestions (non-blocking)
- Narrow the run-wide exception to the device step if the outer slot can be split, or record the trade-off in `user-docs/check.md`.
- Add a test that `REPOOS_SHARED_ANDROID_CHECK` is not inherited by a run that selects no marked step.

## Could not verify (environment)
- Did not re-run tests (per instructions) or read `~/bin/emu` over ssh; the wrapper behaviour relies on the docs and the earlier passes.
- Merge state comes from the server checklist: only the task's own file conflicts, which close-out resolves from main.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

