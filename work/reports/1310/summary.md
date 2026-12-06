## TL;DR

Task 1310 fixed the p0 `lsof` storm that was driving Nick's Mac to a load average around 113. The serve census now runs one bounded `ps` plus at most one batched `lsof`, coalesces concurrent scans, skips overlapping reaper ticks, staggers servers, backs off under the existing `pressureGuard`, and closes its root-scoped git worker on stop/reload. Review passed on the second pass, the close-out gate completed, and the branch merged as `4af8f299818ab66aef7cf5d833e6827d41b430dd`. The requested before/after measurement on the affected seven-server Mac was never taken.

## Outcome

The reported explosion matched `scanServeProcesses` in `src/server/system.ts`: it parsed a machine-wide `ps` listing and then ran a separate `lsof -a -p <pid> -d cwd -Fn` for every serve candidate. With seven servers each doing that on their own 30-second timer, slow `lsof` calls multiplied and fed the load that made them slower still.

What shipped:

- **Batched census.** Up to 128 candidate PIDs go to one `lsof` invocation instead of one process per PID. Both `ps` and `lsof` run through `safeExecFile` with its 5,000 ms timeout. Linux keeps reading cwd from `/proc` and launches no `lsof`.
- **No overlap.** A module-level in-flight promise makes concurrent callers share one scan, and the reaper has a busy flag that skips a tick while reaping is active.
- **Staggering and backoff.** Each server's first eligible reap is offset by its PID. The callback reads the existing `pressureGuard` verdict via `pressureSnapshot(config)`; a non-normal verdict pushes the next attempt out five minutes. No new thresholds were introduced.
- **Worker cleanup.** Server teardown, including reload handoff, calls `closeGitWorker(config.root)`, scoped to the current project root so other projects' workers are untouched.
- **#1303 preserved.** The scanner still resolves actual cwd and treats an unknown root conservatively, so a linked checkout cannot claim or stop another project's server.
- **Regression tests.** A slow-scanner test drives twelve concurrent callers and asserts one `ps` and at most one `lsof`; a lifecycle test starts a real git worker, closes and restarts the server, and checks the child count returns to baseline.

Final verification passed: 259 test files, 4,296 tests passed and 1 skipped, plus local formatting, lint, rendered contrast and UI smoke checks. The close-out gate completed in 1133 s and recorded `release:success`. The reviewer's final verdict was **good to go**. No UI was added and `repoos.toml` was unchanged.

## Process stats

- **Wall clock:** created 2026-12-06T14:09:23Z, done 2026-12-06T15:43:35Z — 1 h 34 m 12 s. The task went active at 14:42:38Z.
- **Engineering rounds:** 2. Round 1 handed off at 14:58:50Z; round 2 at 15:20:53Z.
- **Review passes:** 2. Pass 1 at 14:59:43Z returned `needs some work`; pass 2 at 15:22:00Z returned `good to go`.
- **Engineer:** codex / gpt-6-luna. One session recorded, started 14:43:01.506Z, elapsed 1934 s, **33,063,138 tokens**. Cost not recorded.
- **Reviewer:** cursor / composer-2.5 for both passes: 46 s on pass 1, 60 s on pass 2. Tokens and cost not recorded.
- **Routing:** Model router (jev), model unknown, 0 s on each of two routing sessions.
- **Restarts / swaps:** none recorded. Both engineering rounds used the same engineer model and both review passes the same reviewer model. The activity log records a `cli_override, model_override` at 14:42:27Z before the start; the override values themselves are not recorded.
- **Close-out gate:** 1133 s (18 m 53 s).
- **Final suite:** 259 files, 4,296 passed, 1 skipped. Round 1 reported 4,294 passed and 1 skipped; the two added regressions account for the difference.

## What went wrong

- **Review pass 1 rejected the branch for missing acceptance tests.** The code changes were judged sound, but the diff had no test for the git-worker leak across stop/restart and none for bounded process count under a slow scan. Round 2 added both, and pass 2 verified them explicitly.
- **The first lifecycle test was unreliable.** It asserted an increase over a baseline while the test process already had the git-worker cap full. The test was rewritten to close existing test workers, wait for a zero baseline, then measure both server cycles. The focused file then passed with all 38 tests.
- **The first scheduler design was insufficient.** Skipping only the current tick during pressure would still wake every 30 seconds on an overloaded host. Round 2 replaced it with an explicit next-eligible timestamp set five minutes out after a non-normal pressure verdict.
- **The requested before/after measurement could not be taken.** The worktree session had no access to Nick's seven-server Mac. Remote validation ran on the configured ThinkPad and exercises code and tests, not macOS process counts or load. The engineer correctly made no live reduction claim.
- **Engineer report commit lag.** Pass 1 noted the report's `sourceSha` (`cb41602`) lagged HEAD (`966aa72`) by docs-only commits; the code matched the WIP commit. No code impact.
- **One known edge case was left in place.** When `psAvailable()` is false, the callback returns without advancing `nextReapAt`, so it retries every 30 seconds. The reviewer classified this as cheap retries rather than an `lsof` storm and did not block on it.
- **No crashes, agent stalls or failed handoffs were recorded.** The close-out gate was long at 1133 s but completed successfully.

## Learnings

- **A process census needs three limits, not one:** child-process fan-out, wall-clock time, and scheduling. Batching fixes the per-PID explosion; single-flight prevents duplicating a slow run; staggering and pressure backoff stop several servers synchronising the same expensive work. A timeout alone would not have fixed this incident.
- **Ownership proof is correctness, not overhead.** The cwd lookup exists because linked checkouts can share a CLI path. Batching was safe only because an unresolved cwd still leaves the root unknown and the parser stays conservative. A future performance pass must not trade that away.
- **Use the existing pressure verdict.** Backoff keyed to `pressureGuard` avoided inventing machine thresholds. The boot-only PID stagger reduces first-run alignment but does not prevent later interval alignment; that is worth remembering before claiming servers are fully decorrelated.
- **Live behavior claims need the affected host.** A green remote check does not substantiate a macOS load or process-count reduction. This belongs alongside the existing debugging guidance in `docs/agent-debugging-and-incidents.md`.
- **The census invariants are durable design knowledge.** A short note in `docs/architecture.md` covering single-flight, bounded batching, conservative ownership, and pressure backoff would keep the next change from reintroducing the storm.

## Follow-ups

None recorded in Linked tasks; no follow-up tasks were filed during this work.

Unfiled gaps worth considering: a live before/after measurement on a Mac running several servers, the stale `nextReapAt` retry when `psAvailable()` is false, and the boot-only stagger that still allows later interval alignment.

<!-- repoos:generated-changes -->
## Changed files

- No changed files.
