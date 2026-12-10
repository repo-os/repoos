---
task: "1324"
pass: 7
at: "2026-12-10T05:30:57.505Z"
agent: reviewer
cli: claude code
model: haiku
branch: feat/account-for-shared-android-emulators-in-
state: ok
tree_identity: "53f20cbda:"
---
Repeated review classes: docs-versus-behaviour, live host probe in exact-count tests, blocking on the stats path, and out-of-scope automatic teardown recurred across passes 1 to 6. All four are fixed at this HEAD. The marker docs match `sharedAndroidCheckEnvForPlan` and `cmdCheck`, `engineer-resources.test.ts` injects the probe, the stats probe is async `execFile` with a cold-false cache, and the `emu stop` reclaim is gone. One more uninjected probe call remains (see Suggestions). A human should look at the docs pattern, since only a careful reader has caught it each time.

## Verdict
good to go — accounting, stats path and marker wiring match the spec; only non-blocking test and scope hygiene remain.

## Relevance
still relevant — `user-docs/shared-android-host.md` previously said RepoOS did not count the emulator, and this branch now implements the count.

## Evidence
None

## Bugs
None found

## Edge cases
- **Left-running emulator at limit 1:** per the driver's scope decision, an emulator left by a crashed project keeps counting until `emu stop`. Every unmarked check then queues and times out with the emulator named in the error. Intended, but the human should know.
- **Admission order:** the emulator probe runs outside the `.allocation` lock, so admission can be one 5 s cache window stale. The capacity check and `tryTakeSlot` are inside the lock, so two projects cannot both take the last slot.
- **Allocation lock recovery:** the inner `.allocation` acquire uses default stale timings, not `opts.staleAfterMs`. A live but wedged allocation holder can delay admissions for up to the default stale window.
- **Marker lifetime:** `REPOOS_SHARED_ANDROID_CHECK` is set on `process.env` for the whole run and restored in `finally`. No early exit sits between the set and the `try`.
- **Wrapper contract:** I read `~/bin/emu` on bee over ssh. `status` is `adb devices | grep ^emulator-5590`, exits 0, and prints `not running` when absent. The regex matches `device`, `offline` and `unauthorized`, so all three count, which matches the docs.

## Suggestions (non-blocking)
- `src/ui-app/tests/local-resource-gates.test.ts:626` still calls `heavyJobCounts(lockRoot)` with the default live probe. A cold cache makes it pass today, but an earlier test's async `execFile` refresh can repopulate the cache. Inject `() => false`, as pass 6 asked for `engineer-resources`.
- Consider splitting out the unrelated `work-board-large-perf-browser.test.ts` budget loosening (idle 2000→3000 ms, open median of three) and the matching `docs/qa/2026-11-large-board-perf-qa.md` edit. Neither concerns emulator accounting, and the human should decide whether they land here.
- Add a test that `cmdCheck` restores `REPOOS_SHARED_ANDROID_CHECK` and that a run selecting no marked step does not inherit it.
- The landing checklist says "4 pass, 1 warn, 1 fail", but no listed item is FAIL. Confirm the count before close-out.

## Could not verify (environment)
- Did not re-run tests, per instructions.
- Mergeability comes from the server checklist. The only conflict is this task's own `work/1324-*.md`, which close-out resolves from main.

## Verdict
good to go — accounting, stats path and marker wiring match the spec; only non-blocking test and scope hygiene remain.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

