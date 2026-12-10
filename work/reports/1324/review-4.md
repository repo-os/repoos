---
task: "1324"
pass: 4
at: "2026-12-10T00:57:28.861Z"
agent: reviewer
cli: claude code
model: haiku
branch: feat/account-for-shared-android-emulators-in-
state: ok
tree_identity: "f4b921e71:"
---
## Verdict
needs some work — the emulator-only stale holder has no recovery, contrary to the AC, and the memory-pressure doc contradicts the automatic marker.

## Relevance
still relevant — nothing else on main accounts for the shared emulator, and `user-docs/shared-android-host.md` still says RepoOS does not count it.

## Evidence
None

## Bugs
- **Class: stale-holder recovery** — `src/core/cross-process-slots.ts` (`emulatorBlocks` path) and `docs/shared-android-accounting.md`. An emulator left running after its starting project crashes keeps the only limit-1 unit occupied until an operator runs `emu stop`, and every unmarked heavy check times out. The AC says a crashed project must not keep the slot forever. The doc records this as operator recovery instead of meeting the AC. Either add a recovery rule (for example, have the wrapper record its starter and reclaim when that process is dead) or get the human to waive the AC in the task.
- **Class: docs contradict behavior** — `docs/memory-pressure-guard.md` says "A check that uses the device must set `REPOOS_SHARED_ANDROID_CHECK=1`". The code and `user-docs/shared-android-host.md` set it automatically from `sharedAndroidCheck`. The review-3 suggestion to reword this was not applied. The other doc and code mentions are correct.

No further findings of this class were found after grepping: `docs/`, `user-docs/` (`check.md`, `shared-android-host.md`), `src/core/types.ts`, `check-plan.ts`, `check.ts`, `local-gates.ts`, `cross-process-slots.ts`, `heavy-wrap.ts`, and the spawners `done.ts`, `integration-orchestrator.ts`, `branchless-release.ts`, `cto.ts`.

## Edge cases
- **Fixed from earlier passes:** the review-3 blocking stats probe now uses async `execFile` with a 5 s TTL, and a cold cache returns false at once (test "never blocks on the default probe"). The review-1 unwired marker is closed: `cmdCheck` derives it from the same selection, and close-out, handoff, branchless-release and cto all spawn `repoos check`. Review-2 wiring is covered by the `acquireLocalCheckSlot` env tests. Review-1 diagnostics now name the emulator.
- **Capacity math:** limit 1 with emulator and marked check gives 2 running. Limit 2 gives 1 extra. The emulator holds no slot, so no self-wait.
- **Admission cost:** `sharedAndroidRunning` is a `spawnSync` on every admission iteration, including every `tsc`/`vitest` shim call on hosts without an emulator. Each call runs `adb devices`, which can start the adb server.
- **Run-wide exemption:** the marker admits every step of the run at limit one, not only the device step. Harmless, but undocumented.
- **docsOnly:** the marker ignores the docsOnly path, but the skip list makes any mismatch over-admit only.
- **Probe race:** probe-then-lock is documented as best-effort.
- **No bare node/npm/npx** in added lines.

## Suggestions
- Document the run-wide exemption in `user-docs/check.md`.
- Lengthen the admission probe interval, or cache it for about 5 s, so shim calls stop spawning `emu` each time.
- `shared_android_check` is accepted but undocumented; document it or drop it.
- `check-plan-info.ts` omits the field. Acceptable under the no-UI rule.

## Could not verify (environment)
Tests were not re-run, per instructions. Mergeability comes from the server checklist: only the task's own file conflicts, which close-out resolves from main.

No further findings of these classes were found after grepping: stale-holder recovery and docs contradicting behaviour, across the paths listed under the docs bug.

## Verdict
needs some work — the emulator-only stale holder has no recovery, contrary to the AC, and the memory-pressure doc contradicts the automatic marker.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

