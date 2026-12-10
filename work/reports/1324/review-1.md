---
task: "1324"
pass: 1
at: "2026-12-09T21:56:06.550Z"
agent: reviewer
cli: claude code
model: haiku
branch: feat/account-for-shared-android-emulators-in-
state: ok
tree_identity: "fd2fd9f19:"
---
## Verdict
needs some work — RepoOS never sets `REPOOS_SHARED_ANDROID_CHECK`, so RepoOS-launched emulator checks at limit one still wait on their own emulator.

## Relevance
still relevant — the host budget still ignores the shared emulator, and nothing else on main solves it.

## Evidence
None

## Bugs
- **Class: opt-in marker never wired** — `src/core/local-gates.ts:156` reads `REPOOS_SHARED_ANDROID_CHECK` from the caller's env, but no launcher sets it. Close-out and dispatched checks (`src/server/integration-orchestrator.ts` ~3600) build their env without it. An emulator-backed check run that way gets `androidCheck=false`, so capacity is 0 while the emulator runs and it waits out the queue timeout. That is the self-wait the spec forbids. Fix: declare the marker per check or per launched task, and add a test that a RepoOS-launched android check gets `androidCheck: true`.
- **Class: misleading wait diagnostics** — `src/core/cross-process-slots.ts` timeout text (~line 535) and the `onQueued` blocker text in `src/core/local-gates.ts` (~line 169) list only check holders. An emulator-caused wait therefore reports "position 1 (0 ahead)" and "another check … may be stuck", and never names the emulator. Fix: count the emulator in `ahead` and name it in both messages.

No further findings of this class were found after grepping: `acquireCrossProcessSlot`, `acquireLocalCheckSlot`, `heavy-wrap.ts`, `check.ts`, `integration-orchestrator.ts`, `git-worker-entry.ts`, `docs/` and `user-docs/` for `REPOOS_SHARED_ANDROID_CHECK`, `androidCheck` and `sharedAndroid`.

## Edge cases
- **Boot window:** ADB registration lags the emulator process. Its RAM during boot is not counted, and the wrapper's `/tmp/emu.lock` is not read. The docs acknowledge this, but the original incident pattern stays open during boot.
- **Limit one:** while the emulator runs, every non-android local check is blocked until timeout. A forgotten emulator starves the host with no recovery; the design leaves that to the operator.
- **Probe cost:** `sharedAndroidRunning()` runs `spawnSync` (up to 2s) inside the `.allocation` lock on every waiter retry. The inner allocation wait is capped at 1s, so a slow `adb` can make waiters miss the lock.
- **Stats probe:** `heavyJobCounts`'s default spawns `emu status` on every resource snapshot in the git worker.
- **Tests:** the env-to-`androidCheck` mapping in `local-gates.ts` is untested. The stale-holder test does catch a missing reclaim, because capacity is 1 there.
- **Wrapper contract:** I read `~/bin/emu` on bee over ssh. Absent emulators print `not running` with exit 0, which the regex correctly ignores.
- **Mergeability:** the landing checklist shows only the task file conflicting, not source. I did not re-run it.

## Suggestions
- Run the probe outside the allocation lock, or cache it per admission tick.
- Read `/tmp/emu.lock` or the emulator process as an earlier signal, to narrow the boot window.
- Add a test that a RepoOS-launched check carries the marker.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

