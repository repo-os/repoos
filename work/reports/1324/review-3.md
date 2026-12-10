---
id: review-3
title: review-3
type: feature
status: inbox
priority: p2
area: general
assigned_to: ai
created_by: ""
branch: feat/account-for-shared-android-emulators-in-
task: "1324"
pass: 3
at: "2026-12-09T23:29:21.787Z"
agent: reviewer
cli: claude code
model: haiku
state: ok
tree_identity: "793b54c6d:"
---
## Relevance
still relevant — the host budget still ignored the shared emulator, `user-docs/shared-android-host.md` is on main from #1323, and nothing else on main accounts for it.

## Evidence
None

## Bugs
- **Class: blocking host probe on shared worker path** — `src/core/cross-process-slots.ts:183` `sharedAndroidRunning()` is a `spawnSync` with a 2 s timeout. `heavyJobCounts` reaches it through `probeSharedAndroidForStats` (`:194`, `:647`), and `src/server/git-worker-entry.ts:220` calls it on every `resource-snapshot`. The 5 s cache limits how often this happens, but each miss blocks the git worker for up to 2 s while adb hangs, which delays the stats response in `src/server/system.ts:1122`. This is review-2's probe finding, only partly fixed: the admission probe now runs outside the `.allocation` lock and only once per tick, but the stats path is still synchronous. Make the stats probe async or move it off the worker.

No further findings of this class were found after grepping: `spawnSync`/`execSync` in `cross-process-slots.ts`, `local-gates.ts`, `heavy-wrap.ts`, `check.ts`, `git-worker-entry.ts`, `system.ts`, and all callers of `heavyJobCounts` and `probeSharedAndroidForStats`.

## Edge cases
- Round 1 and round 2 items checked:
- The marker is set in `cmdCheck` before `acquireLocalCheckSlot` (`check.ts:2699`) and restored in the catch and finally blocks. Its only caller is `runCheckPlan`, so no android step runs unmarked.
- Close-out and handoff spawn `repoos check` (`done.ts:452`), which sets the marker itself.
- The timeout and queue text name the emulator.
- The env-to-`androidCheck` wiring now has a test (`local-resource-gates.test.ts`).
- The stale-holder test discriminates: a dead holder with capacity 1 times out if it is not reclaimed.
- The `.allocation` directory is not counted, because `slotDirs` matches only numeric names.
- `release` and `dev` profiles, and `docsOnly`, derive the same marker that `runCheckPlan` selects, or a harmless one.
- The probe-then-lock race lets one extra check start if the emulator comes up in between. Documented as best-effort.
- A forgotten emulator starves unmarked heavy work until timeout. Operator-owned and documented.
- The round-2 engineering report's source commit is `18ef49e3c`, but HEAD is `793b54c6d`. No report covers HEAD, so I relied on the diff.
- I did not run tests, per instructions. Mergeability is taken from the server checklist.

## Suggestions
- `docs/memory-pressure-guard.md` says a device check "must set `REPOOS_SHARED_ANDROID_CHECK=1`". RepoOS sets it from `sharedAndroidCheck`; the env var is for ad-hoc commands. Reword it to match `docs/shared-android-accounting.md`.
- The marker is per process, so one flagged step lets every step in that `repoos check` run occupy the limit-one exception. Document this in `user-docs/check.md`.
- `src/server/check-plan-info.ts` omits the field, so emulator steps are invisible in the UI. Acceptable under the no-new-UI rule.
- While a check waits on bee, the admission loop runs `emu status` every 500 ms. Consider a longer interval.

## Verdict
needs some work — the `emu status` probe on the git-worker stats path still blocks for up to 2 s per snapshot while adb hangs.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

