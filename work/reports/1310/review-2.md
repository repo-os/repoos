---
task: "1310"
pass: 2
at: "2026-12-06T15:22:00.266Z"
agent: reviewer
cli: cursor
model: composer-2.5
branch: feat/servers-spawn-hundreds-of-lsof-processes
state: ok
tree_identity: "80e5b8103:"
---
## Verdict
good to go

## Relevance
`still relevant` — batched `lsof`, single-flight, pressure backoff, and worker teardown directly target the per-PID `lsof` storm described in the incident.

## Evidence
None

## Bugs
None found

No further findings of this class were found after grepping: `src/server/system.ts` (`scanServeProcesses`, `serveScanInFlight`, `resetServeScanCache`, `reapStrayServeProcesses`, `readProcessCwd`, `scanTestHelperProcesses`), `src/server/server.ts` (`reapInFlight`, `nextReapAt`, `pressureSnapshot`, `closeGitWorker`), `src/server/git-worker.ts`, `src/ui-app/tests/system-resources.test.ts`, bare `node`/`npm`/`npx` in the diff.

## Edge cases
Pass-1 items verified: slow-scan single-flight test (one `ps`, ≤1 `lsof`, `peakActive` 1) and git-worker stop/restart lifecycle test with baseline zeroing. `reapInFlight` skips overlapping 30s ticks; `pressureSnapshot` defers five minutes when not `normal`. Stagger is boot-only (`process.pid % REAP_INTERVAL_MS`); seven servers can still align on later intervals (≤7 batched scans vs hundreds). `.slice(0, 128)` may skip cwd for excess serves (#1303-safe). `psAvailable()` false returns without advancing `nextReapAt` (cheap 30s retries). `scanTestHelperProcesses` still uses per-candidate `readProcessCwd` (unchanged, separate timer). macOS batched `-p pid1,pid2` verified locally. Close-out task-file merge WARN is expected.

## Suggestions
None

## Could not verify (environment)
Seven-server Mac load/`lsof` before-after (engineer noted); landing checklist “not landable” likely reflects prior review, not code—task-file merge WARN only.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

