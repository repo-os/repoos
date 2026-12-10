---
task: "1324"
pass: 5
at: "2026-12-10T01:34:54.953Z"
agent: reviewer
cli: claude code
model: haiku
branch: feat/account-for-shared-android-emulators-in-
state: ok
tree_identity: "75bb5c6d7:"
---
## Verdict
needs some work — the new orphan-reclaim path runs `emu stop` automatically, which the driver's scope decision excludes and which can kill an emulator other projects are using.

## Relevance
still relevant — no other change on main accounts for the shared emulator, and `user-docs/shared-android-host.md` still says RepoOS does not count it.

## Evidence
None

## Bugs
- **Class: out-of-scope automatic teardown** — `src/core/cross-process-slots.ts` `tryReclaimOrphanSharedAndroid` (called from `sharedAndroidCountsTowardBudget`) runs `emu stop` when `/tmp/emu.starter.pid` names a dead PID. The wrapper's starter is `$PPID`, usually a short-lived shell, so the next admission or stats probe after any `emu start` returns can stop an emulator other projects are using. The driver's decision is that an orphan keeps counting until `emu stop`, and automatic reclaim is a follow-up that needs the wrapper to record its starter. The test "reclaims an orphan emulator when the starter pid is dead" asserts the stop.
- **Class: blocking on the stats path** — `probeSharedAndroidForStats` (default probe) runs `sharedAndroidCountsTowardBudget` inside the `execFile` callback. That reaches `spawnSync` for `emu stop` (5 s timeout) and `processIsAlive`'s `ps` (1 s), blocking the git worker's event loop. This breaks the "stats probe never blocks" AC. The same spawnSync sits on the admission path.
- **Class: docs contradict behaviour** — `user-docs/shared-android-host.md` (lines 27 and 55) and `docs/shared-android-accounting.md` (line 19) say the wrapper writes `/tmp/emu.starter.pid`. The `~/bin/emu` on bee, read over ssh, does not. The guide's script block is a proposed wrapper, not the deployed one. The docs also describe the automatic `emu stop` in the first bug.

No further findings of this class were found after grepping: `src/` (`cross-process-slots.ts`, `git-worker-entry.ts` `heavyJobCounts` caller), `docs/`, and `user-docs/` for `probeSharedAndroidForStats`, `sharedAndroidRunning`, `tryReclaimOrphanSharedAndroid`, `processIsAlive(`, `starter.pid`.

Fixed from earlier passes: the review-4 admission-probe cost is now covered by a 5 s admission cache, and the review-4 `docsOnly`/run-wide notes are documented in `user-docs/check.md`. The `docs/memory-pressure-guard.md` automatic-marker wording now matches the code. The review-4 stale-holder finding is not fixed. The branch replaces "operator recovery" with auto-stop, which is the out-of-scope change above. The review-4 `REPOOS_SHARED_ANDROID_CHECK` wording issue is fixed.

## Edge cases
- Limit 1 with emulator and a marked check: capacity is 1 and the emulator holds no slot, so no self-wait. Checked in the code, not tested in the live setup.
- Dead check holders are reclaimed by the existing stale logic; `.allocation` is excluded from `slotDirs` by the digit-only filter.
- Marker is run-wide: at limit one, every step of a run is admitted alongside the emulator, not only the device step. Documented in `user-docs/check.md`.
- Fix direction: remove `tryReclaimOrphanSharedAndroid`, `SHARED_ANDROID_STARTER_PID_PATH` and the starter-file branch, so an emulator counts until `emu stop`. Then correct the two docs. Keep the stats probe async with no spawnSync.

## Suggestions (non-blocking)
- Add a test that the stats callback never spawns, and that `heavyJobCounts` with a dead starter file counts the emulator as running.
- Drop the `EMU_STARTER_PID` wording from the docs until the wrapper change ships.

## Could not verify (environment)
Tests were not re-run, per instructions. Mergeability comes from the server checklist (only the task's own file conflicts, which close-out resolves from main).

## Verdict
needs some work — the orphan auto-stop path kills shared emulators, breaks the non-blocking stats probe AC, and the docs describe a host wrapper that is not deployed.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

