---
task: "1324"
pass: 2
at: "2026-12-09T22:44:49.986Z"
agent: reviewer
cli: claude code
model: haiku
branch: feat/account-for-shared-android-emulators-in-
state: ok
tree_identity: "18ef49e3c:"
---
## Verdict
needs some work — the round-2 wiring is correct, but the marker-to-slot path has no regression test and the emulator probe is a blocking call on hot paths.

## Relevance
still relevant — the host budget still ignores the shared emulator, and no other landed change accounts for it.

## Evidence
None

## Bugs
- **Class: wiring untested** — `src/core/local-gates.ts:157` and `:174` map `REPOOS_SHARED_ANDROID_CHECK` from `opts.env` into `androidCheck` and the blocker text. No test drives `acquireLocalCheckSlot` with an env. The new tests call `acquireCrossProcessSlot({androidCheck:true})` directly, and `check-plan.test.ts` covers only `sharedAndroidCheckEnvForPlan`. The round-1 defect (marker never reaching the slot) would pass the suite unchanged. Add a test that `{REPOOS_SHARED_ANDROID_CHECK:"1"}` admits at limit one with the emulator running and `{}` times out.
- **Class: unbounded synchronous probe on hot path** — `sharedAndroidRunning()` is a `spawnSync` with a 2 s timeout. It runs on every admission retry (`src/core/cross-process-slots.ts:506`), again on every queued update (`src/core/local-gates.ts:174`, a second probe that can disagree with admission), and on every git-worker stats snapshot via the default in `heavyJobCounts` (`cross-process-slots.ts:625`, `src/server/git-worker-entry.ts:220`). A hung `adb` blocks the git worker for up to 2 s per snapshot. This is review-1's "stats probe" item, still unfixed. Probe once per admission tick and reuse the value, or make the probe async.

No further findings of this class were found after grepping: `spawnSync`/`sharedAndroidRunning`/`heavyJobCounts` callers in `cross-process-slots.ts`, `local-gates.ts`, `heavy-wrap.ts`, `git-worker-entry.ts`, `system.ts`, `control-api.ts`.

## Edge cases
- Round-1 fixes verified: the marker is set in `cmdCheck` before `acquireLocalCheckSlot` (`check.ts:2689`), and handoff and close-out spawn `repoos check` as a child (`done.ts:452`), so they inherit it. The timeout and `ahead` text now name the emulator.
- `check.ts:2695` sets `process.env.REPOOS_SHARED_ANDROID_CHECK` with no restore, unlike `REPOOS_CHECK_STORE_ROOT` a few lines later. Harmless for the CLI, but in-process reuse leaks the marker.
- A forgotten emulator at limit one starves every unmarked check until timeout. The error names the emulator, but nothing recovers it except `emu stop`. Documented as operator-owned.
- An emulator started mid-run does not preempt running jobs, so `running` can exceed the limit. Documented.
- `emu status` on bee was read over ssh. `status` is `adb devices | grep` with an `echo "not running"` fallback that exits 0, which matches the parser.
- The boot-window gap (ADB lag) is documented, not fixed.

## Suggestions
- `sharedAndroidCheck` is a `repoos.toml` feature with no Settings control. AGENTS.md requires one unless a raw-TOML exception is documented; `check.md` does not document one.
- `check-plan-info.ts` (pipeline tooltip DTO) omits the field, so emulator-backed steps are invisible in the UI. This is acceptable under the no-new-UI rule.

## Could not verify (environment)
- Mergeability: relied on the server landing checklist (merge WARN is only the task file, no source conflict). I did not re-run `merge-tree` or the gate.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

