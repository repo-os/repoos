---
task: "1310"
pass: 1
at: "2026-12-06T14:59:42.658Z"
agent: reviewer
cli: cursor
model: composer-2.5
branch: feat/servers-spawn-hundreds-of-lsof-processes
state: ok
tree_identity: "966aa72c2:"
---
## Verdict
`needs some work` — core scan/reaper fixes look sound, but two explicit acceptance tests are absent from the branch diff.

## Relevance
`still relevant` — the per-PID `lsof` fan-out in `scanServeProcesses` matches the incident; nothing on `main` already fixes it.

## Evidence
None

## Bugs
- **Class: acceptance test gap** — `git diff main...HEAD` touches only `server.ts`, `system.ts`, and bookkeeping; no test asserts `closeGitWorker(config.root)` on server stop/restart leaves no `git-worker-entry` leak (AC).
- **Class: acceptance test gap** — no test exercises concurrent/overlapping `scanServeProcesses` with a slow stub and asserts at most one `ps`/`lsof` child (AC: bounded count when scan is slow).

No further findings of this class were found after grepping: `src/ui-app/tests/**/*.test.ts`, `src/server/system.ts`, `src/server/server.ts`, `src/server/git-worker.ts`, `grep serveScanInFlight|resetServeScanCache|closeGitWorker|reapInFlight`.

## Edge cases
`psAvailable()` false or under-pressure skips leave `nextReapAt` stale on the failure path (cheap retries, not an `lsof` storm). PID-modulo stagger is boot-only; seven servers can still align on 30s `setInterval` ticks (≤7 batched `lsof`/run vs hundreds). `.slice(0, 128)` drops cwd for excess serve PIDs (#1303-safe, may miss strays). Engineer report `sourceSha` `cb41602` lags HEAD `966aa72` by docs-only commits; code matches WIP commit. Close-out task-file merge WARN is expected.

## Suggestions
Add focused tests in `system-resources.test.ts` or a small `system-serve-scan.test.ts` (inject/slow `safeExecFile` or mock `execFile`). Optional: bump `nextReapAt` on `psAvailable()` failure; per-server jitter after each reap.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

