# Debugging `repoos check` failures

## Remote UI handoff shot failures

If a remote UI handoff reports that the runner omitted the UI verification
record, read the runner's per-shot failure detail in the task's Activity entry
and in the handoff-failed note. It names the shot and the missing selector or
step; partial captures are also kept with the task's shot evidence when present.

Written 2026-09-13, consolidating incidents from 2026-08-15 → 2026-09-03.

## Reviewer sandbox cannot run landing checks (#0910)

The review prompt includes the server-computed `repoos landable` checklist for
the reviewed commit. Reviewers must rely on those facts rather than executing
`repoos landable` or `git merge-tree --write-tree` from their sandbox. If the
sandbox cannot reach the RepoOS server, create a temporary git file, or run a
tool, record that under `Could not verify (environment)`. Environment-only
reports with no code findings do not change the verdict and do not consume
review rounds. If the server checklist itself reports a failure, that is a real
landing gate and must be handled from the named check.

`repoos check` failing on a task whose diff couldn't plausibly have caused it is
one of the most common time sinks in this repo. This is the triage order, and
the incidents that taught it.

## A scoped check selected the entire suite

Vitest treats changes to `package.json` or its Vite/Vitest configuration as
full-suite triggers, even with `--changed`. Check the branch diff for these
paths when a scoped check unexpectedly selects every test file. For #0950,
adding only a convenience benchmark script alias to `package.json` selected
602 files and hit the 420-second tests-step timeout; the benchmark already
ran directly with `bun scripts/bench-page-loads.mjs`, so removing that redundant
alias restored scoped selection. Keep real package/config changes and their
full validation; do not weaken Vitest's triggers to bypass them.

## The decision rule

**If it reproduces in isolation on an idle machine, it is a real bug. Debug it
as one.** Resource-pressure flakes do not reproduce on a quiet box.

Two corollaries that have each cost days here:

- **Run the whole suite, not just the first failing file.** One root cause
  routinely breaks several suites at once; the first failure is rarely the most
  informative one.
- **Be suspicious of exact-count assertions against streamed agent output**
  (`lines.length === 3`, `expect(lines).toEqual([...])`). Any change to what the
  agent driver emits per turn breaks these, and the failure presents as a
  timeout rather than an assertion error.

Only after that rules out a real bug should you reach for the flake explanation
below.

## The genuine flake: memory pressure

Many server and integration tests spawn real child processes (fake `opencode`
CLI stubs, `git`) and poll with `waitFor`. When the machine is under memory
pressure — swap near full, heavy `compressor` — a subprocess launch that
normally takes ~200ms takes >15s, and those tests hit `testTimeout`.

Observed 2026-08-27: `agent-review.test.ts` failed 9/9 with pure timeouts even
run alone on pristine `main`; the full suite failed 18 tests, 17 of them
timeouts. Swap was 14.3G/15.4G used, ~80M RAM free. Confirmed not a regression
by running the same files in isolation against untouched `main`.

In a task's Activity log this looks like: repeated `handoff failed · check
failed after 2 automatic retries` citing tests the diff never touched
(watchdog, agent-review, done-reliability, boot-timing…), then `watchdog:
auto-surfaced stuck task · status active→review`. Each loop looks like a new
review round — `review_passes` climbs — but it's the same unfinished handoff.

What helps: free memory and re-run; run in small batches. The config already
mitigates with `testTimeout: 15_000` and a conservative `maxWorkers` floor.
Running under Bun (the default) cut the full suite 403s→~82s with no flakes,
largely because its lower RSS leaves headroom — so a Node-pinned run is more
exposed to this than a Bun one.

## The pressure guard held the starts (#0891, #0900, #0918)

The **host pressure guard** (`src/core/pressure-guard.ts`) samples the machine
before every new engineer start, local check slot, and Playwright step. When it
blocks, `AgentRunner.spawnOrQueue` returns `queued: true` with reason
`pressure` and never spawns. Tests that start real engineers through the server
then sit on a `waitFor` that can never succeed and report a timeout. The branch
is fine; the host was thrashing or the test forgot to disable the guard.

As of **#0918**, blocking uses **paging activity** (sustained swap in/out and
pageout rates over a rolling window), reclaimable memory, macOS
`memory_pressure` free percentage, and Linux PSI — **not** swap used/total or
compressor share alone. Those occupancy ratios still show as warnings on the
Runners tab and in hold messages, but a quiet laptop with a full compressor
pool should not hold work for hours.

Observed 2026-10-21: #0894 failed its handoff gate on spawn-heavy tests while
runners sat at high **swap occupancy**; the same files passed on an idle laptop.
With `remoteValidation.fallbackToLocal`, close-out also waits on the same guard
before running the full gate locally (`acquireLocalCheckSlot` in
`src/core/local-gates.ts`).

**How to spot it**

- The task's queue marker: `.repoos/queue-markers/<taskId>-pressure.json` with
  `"kind": "pressure"`. The `message` field names the signal (for example
  `swap in/out 4.1 MB/s over 30 s`).
- `agent.queued` events with `reason: "pressure"` in the task log.
- Spawn-heavy test failures (`agent-review`, `agent-concurrency`, `agent-drivers`)
  while the diff touches none of them.

**Check what the guard is reacting to — do not read it off the test failure**

```sh
# macOS: paging activity + occupancy (occupancy alone is not a block)
vm_stat 1
memory_pressure -Q
sysctl kern.memorystatus_vm_pressure_level

# Linux: swap I/O + PSI
grep -E '^(pswpin|pswpout):' /proc/vmstat
cat /proc/pressure/memory
grep -E '^(SwapTotal|SwapFree|MemAvailable):' /proc/meminfo
```

**What keeps it from recurring:** fixtures that start engineers set
`pressureGuard.enabled = false` unless the guard is the subject. The guard's
suite injects samples (`pressure-guard.test.ts`, `agent-pressure-guard.test.ts`);
`pressure-guard.test.ts` covers idle-but-full occupancy without paging activity;
`agent-start-host-pressure.test.ts` covers the host guard with a fixture that
also includes high swap I/O. **Never lower activity thresholds just to green a
test** on a machine that is actually paging hard.

## Counter-example: when it looked identical but wasn't

2026-09-03, v0.5.36 release cuts kept failing with `agent-drivers.test.ts >
qwen code driver … Test timed out in 30000ms`. Diagnosed at first as the
memory-pressure flake. **That was wrong, and the misdiagnosis persisted for
days.**

It was a deterministic regression: `ead7245f` (route skills per task run) added
a leading `Skill routing: …` line to *every* agent turn, including "no skills
selected". That shifted the output-entry shape and broke exact assertions in
three suites — `agent-drivers.test.ts` (a `lines.length === 3` check that
manifested as a 30s hang), `json-events.test.ts`, and
`session-persistence.test.ts`. It had been failing every `repoos check` since
2026-09-01.

Fixed in `06e24987` by emitting the sys line only when a skill is actually
injected, plus exporting `selectSkillsForRun` and adding `skill-routing.test.ts`
— the feature had **zero** test coverage, which is why it read as a flake
rather than a regression.

## Browser-capture env leaking into gate tests (#0905)

When browser steps or capture are offloaded (`remoteValidation.offloadBrowserSteps`,
`browserCaptureMode = runner-only`), the remote runner's `validate.sh` passes
`REPOOS_OFFLOAD_BROWSER_STEPS=1` and the `REPOOS_BROWSER_CAPTURE_*` variables
into the `repoos-ci` container. It also sets `REPOOS_ROOT=/repo`. All of these
describe the **runner**, not the fixture repo a test creates, and a test that
spawns `repoos check` inherits them.

The failure looks like a behaviour change, not a code assertion: a suite that
drives the managed engineer check takes a different branch and prints the
*unmanaged* warning — `uncommitted changes (...) — the remote gate tests
committed HEAD only` — instead of the `could not commit a WIP checkpoint` line
it asserts on. `REPOOS_ROOT=/repo` alone does the same thing by making the
fixture's task id look foreign (#0870), dropping the run's attribution. A test
that used to exit at a warning may instead run the whole local gate and time
out, which reads like a hang.

Recognition:

- It passes in isolation and on an idle local box, and fails only in the remote
  gate (or only when the capture policy is switched to runner-only).
- Re-running the file with the runner's env reproduces it deterministically:

  ```bash
  REPOOS_OFFLOAD_BROWSER_STEPS=1 REPOOS_BROWSER_CAPTURE_MODE=shots \
    bunx vitest run --config src/ui-app/vite.config.ts \
    src/ui-app/tests/check-remote-wip.test.ts
  ```

- Clearing the variables (`env -u REPOOS_OFFLOAD_BROWSER_STEPS -u
  REPOOS_BROWSER_CAPTURE_MODE ...`) makes it pass, with no source change.

The fix is in the test worker setup, not in `validate.sh`: `check-env.ts`
clears `VALIDATE_INJECTED_ENV_KEYS` (`src/ui-app/tests/setup/validate-injected-env.ts`)
once for every file, and `validate-env-isolation.test.ts` fails when
`validate.sh` gains a `-e REPOOS_*` line that is not in that list. A test that
deliberately exercises the managed check still saves, clears and restores the
set around its own run (`check-remote-wip.test.ts`) so the result is independent
of the caller's environment. Do not treat "passes in isolation in the runner
container" as proof — run it with the offload variables set.

## Related: it can also be a runtime difference

"Passes for me, fails in the pipeline" is a version or runtime difference far
more often than it is flakiness. Two incidents in AGENTS.md's *"Debugging:
search the error, then check the versions"* section cover this in detail — a
Node 24 vs Node 26 `localStorage` divergence, and a `bun run test` path that
silently ran under Node. Check which runtime each path actually uses before
concluding anything.

## Other fixed causes worth recognizing

- **The host pressure guard leaking into an agent test (#0891).** `AgentRunner`
  defers every `start()` while `pressureReason(config)` is non-null, so a test
  whose fixture config leaves `pressureGuard` at its default measures the
  runner's host memory/load rather than the behaviour under test. On a loaded
  runner the first start is queued as `pressure`, a concurrency test's
  `r1.queued`/`isRunning` assertions fail, and every later `waitFor` times out.
  Tests that spawn agents set `pressureGuard: { enabled: false }` unless the
  guard is the subject; `agent-pressure-guard.test.ts` covers the guard itself.
  The same fixtures should hold a fake CLI open until the test releases it (a
  SIGTERM handler that exits cleanly) instead of letting it self-exit: a drain
  assertion must depend on an explicit exit event, never on how fast a spawned
  process finished.
- **Internal `waitFor` deadlines separate from `testTimeout`.**
  `pending-handoff.test.ts` had a hard 3s deadline around real child-process
  spawn/exit, independent of the 15s `testTimeout`; it blocked a release cut
  until widened to 10s (`60437b33`).
- **Leaked test fixtures.** ~17,850 orphaned `<fixture>-worktrees` directories
  had accumulated in `$TMPDIR` because `reapStaleFixtures` only removed a
  fixture's `-worktrees` sibling as a rider on its primary directory, while
  worktree tests' `clean()` did a bare `rmSync(root)`. Fixed in `2c48b5ae`;
  every `bun run test` now runs a global reap that **warns when it removes >50
  in one run** — that warning is how a new leak becomes visible, so don't
  ignore it.
  A later warning (74 dirs, #0858) traced to files that never cleaned their own
  fixture roots at all — `built-in-agents.test.ts` alone created one
  `repoos-techdebt-*` per test. Each test file now gets its own tmpdir under a
  per-run root (`src/ui-app/tests/setup/tmp-isolation.ts`), which is removed
  both at the end of the file and in `global-reap`'s teardown after every
  worker exits, so the warning should only fire after a crashed or killed
  worker.
- **Leaked test helper processes (#1017).** Directories were not the only
  residue: a killed worker also left its fake CLIs, preview servers and
  `bun -e` stubs reparented to pid 1 for days. `global-reap` now kills the
  process groups whose command line names the run's unique temp root (and
  recorded pids), fails the run if any survive SIGKILL, and the next run sweeps
  stale roots from the real OS temp dir even when a managed agent's `TMPDIR`
  points into the checkout. A control-plane census in `src/server/system.ts`
  then reaps any orphan older than 30 minutes on a slow timer, as the
  machine-wide backstop when the whole test process is killed. Matching is by
  run-root path/tag only, never by process name. See
  [`agent-process-safety.md`](agent-process-safety.md#test-helper-processes-1017).
- **Nothing enforced formatting before `665f6289`**, so source drifted while
  `dist/` built fine. `fmt:check` + `lint` are now part of the gate.

## Misread as a check flake: output-health kills (#0709, #0718)

During a long agent-driven run, engineers can die mid-turn while handoff or
watchdog activity still cites **unrelated** gate failures. A separate failure
mode is **`needs_input` · provider-failure** (or **degenerate output**) where the
detail is a **random stream-json line** and **stderr is empty** — healthy agents
killed because output health substring-matched tool output or timestamps (#0709),
or scanned tool payloads as assistant text (#0718). That looks like a provider
outage or a silent harness bug; it is **not** a `repoos check` regression and
does not reproduce as a failing test on an idle machine.

Current rules: `scrapeProviderFailure` only inspects structured error fields on
JSON events and short plain lines; the degenerate tracker only scores assistant
text blocks. Recognition, CLI steps, and overnight incident context:
[`agent-run-operations.md`](agent-run-operations.md#false-provider-or-credit-kills-0709-0718).

## The structural fix: Remote Validation Runner

When `[remoteValidation] enabled`, the close-out gate runs `bun install`,
`bun run build` and `bun run test` on a disposable Hetzner VM (created from a
snapshot, deleted on idle), and the local `repoos check` runs guards and the UI
smoke test only via `REPOOS_SKIP_TESTS=1`. Hooked into `validateCandidate`
(integration-orchestrator.ts) and `completeTask` (done.ts). Infrastructure
failure is retryable unless `remoteValidation.fallbackToLocal`.

Off by default; needs `HETZNER_API_TOKEN` and `REPOOS_REMOTE_SSH_KEY` plus a
prebuilt snapshot. See `remote-validation.md`.

If close-out sits on **check** with no card detail for tens of minutes, check
whether the runner is uploading a large bundle: the card should now show per-byte
progress, and uploads abort after `remoteValidation.bundleUploadStallSecs` (no
progress) or `bundleUploadBudgetSecs` (wall clock) instead of waiting for an
SSH broken pipe. A host at high swap is skipped before upload (#0901 / #0917);
see the Runners tab or `Ran locally` attention events for the skip reason.

## Agent provider usage limits

An explicit provider quota message or HTTP 429 is classified separately from an
engineer crash. With `watchdog.autoPauseOnUsageLimit = true` (the default),
RepoOS pauses the failing agent+model, includes the error in its pause reason,
and uses a provider supplied reset timestamp when available. Active engineer
recovery then chooses another unpaused allowlist pair, including when the task
has a CLI or model pin. Check **Agents → Budget Controls** for the paused pair;
resume it there when usage is available, or run
`repoos agents resume <cli> --model <model>`. If no allowed pair remains, add
an allowed alternative or resume an existing pair before restarting work.

RepoOS does not send a usage-limit probe while that pause is still before
its reset time, or while the pause has no date (resume those by hand). After
the reset time, a low-token probe runs at most once per backoff interval,
starting at 10 minutes and doubling up to 6 hours. Probe usage is recorded
with session type `usage-limit-probe`. A successful reply resumes the pair.
Another usage-limit reply extends `pausedUntil` from the reset time in the
error when one is given, and that confirmation is omitted from Mission
Control's recent failures. The bell records one item for each exhaustion
event and includes the exact resume command.

The detector recognizes explicit usage/quota limit and HTTP 429 wording from
the supported CLI output. Generic network errors are still handled by ordinary
crash recovery. Set `watchdog.autoPauseOnUsageLimit = false` to disable
automatic pauses.
# A check is stuck at “queued · local check”

Local check slots are shared across the checkout. Open **Checks → Now** or run
`repoos checks slots` to see each slot, its holder PID, task, heartbeat age, and
the wait queue. A dead holder is reclaimed on the next queue poll; a live holder
with no heartbeat is marked wedged and gets the configured reclaim grace.
For a wedged managed close-out, release it explicitly with
`repoos checks slots --release <slot> --confirm <pid>` after checking the holder
shown by the listing. The PID confirmation prevents releasing a slot whose
owner changed between inspection and action.


## Step timing audit (#0970, 2026-10-28)

Checks → Runs now reports median, nearest-rank p90, failures / executed samples,
and skipped counts per step over the latest 300 runs. Expand **any measured
run**, including a pass, for its step outcomes and durations. Local CLI runs
also print a timing summary. `check_runs.step_timings` is an additive nullable
JSON column: old rows have unknown timings, never zero-duration samples.
Remote install/build/tests emit the same structured records; browser-only
passes cannot overwrite earlier measured build/test results with skips.

The initial audit used this task worktree's declared commands, sequentially,
with RepoOS's local heavy-check slot. The retained audit database and log from
the earlier task turn contained one run; the resumed turn measured the five
non-browser candidates again, including the previously unmeasured Telegram
tests. These are **small local samples**, not a historical per-step failure
rate or a runner benchmark. The old 1,000-run aggregate in the task cannot
supply timings that were never recorded.

| Step | Executed samples | Median | p90 | Failures |
| --- | ---: | ---: | ---: | ---: |
| rendered-contrast | 1 | 1,065.995s | 1,065.995s | 1/1 timeout |
| user-docs-build | 2 | 260.069s | 505.452s | 0/2 |
| macos-hub-icon-transparency | 2 | 28.054s | 53.811s | 0/2 |
| landing-build | 2 | 5.288s | 6.560s | 0/2 |
| telegram-manager-build | 2 | 2.538s | 2.829s | 0/2 |
| telegram-manager-test | 1 | 3.753s | 3.753s | 0/1 |

These samples were taken on a loaded laptop. On an idle machine the same steps
measured far less: rendered contrast **17.6s** and the docs build **6–7s** (driver
runs, 2026-10-28). The contrast sample above was a browser timeout, not a
completed audit. Step cost depends heavily on machine load; read the report's
medians over many runs before moving any step out of close-out.

The test suite is the dominant cost: 6½–8 minutes scoped, and most of a ~57
minute full close-out. Handoff now passes the default profile instead of
`--profile full`; with no profile-restricted steps in `repoos.toml` the two
select the same steps. Narrowing which tests close-out runs is a follow-up task.
The runner host needs the updated `validate.sh` to report remote step timings.

## Remote host lock queue test flaked under load (#1101)

The `remote-host-pool.test.ts` lock-wait test used `process.pid + 1_000_000` as
the “dead” queue entry and compared the entire queue directory to exactly
`[process.pid]`. Those assumptions depended on unrelated process state, but
the production queue scan also had a real bug: it stopped at the first live
higher-priority waiter. When that filename sorted before a dead PID entry, the
scan deferred correctly but never reached the dead entry to remove it. The
test's offset PID could additionally belong to a real process, its exact
directory assertion rejected legitimate concurrent waiters, and its
wall-clock upper bound measured host scheduling as well as lock behavior.

Continue scanning after recording a live blocker so every queue entry is
checked for a dead PID before deferring. In the test, create and terminate a
child process to obtain a known-dead PID after the lock shell starts; assert
only the fixture entries (dead removed, live blocker retained), and avoid
elapsed-time ceilings. Keep the lock's configured wait budget unchanged.

The same full check also exposed a zero-wait edge in the adjacent acquire-gate
loop: if its `mkdir` lost a brief race, the loop only checked a positive wait
budget and could sleep forever when `waitSecs` was zero. The gate retry now
checks the zero budget after its first failed attempt, matching the outer
acquisition loop. A regression test holds the gate and verifies immediate
timeout.

## Close-out flakes on remote runners (#1125)

Under a full gate on bee/thinkpad/mini, unrelated tasks kept failing the same
timing-shaped tests:

- `pressure-guard.test.ts` · `waitForPressureRelief` · relief probe — on the
  second poll, `pressureSnapshot` mixed the injected memory probe with a **live
  CPU-idle sample** (`sampleCpuIdlePercent`). On a busy validator host the idle
  delta read as below `minIdleCpuPercent`, so relief never arrived and the test
  timed out or called `onWaiting` more than once. **Pattern:** when a test
  injects `MemoryPressureProbe`, do not also sample the host; reset CPU sampling
  between tests if you must exercise idle gates.
- `agent-review.test.ts` · reviewer chat — local `waitForAsync` / review-running
  polls used a hard **10s** ceiling while the shared helpers use 60s. A slow
  second `opencode` spawn under load missed the reviewer reply. **Pattern:** use
  `WAIT_FOR_TIMEOUT_MS` / `WAIT_FOR_POLL_MS` from `src/ui-app/tests/helpers.ts`.
- `agent-drivers.test.ts` · engineer resource limits — `start()` can return
  `queued: true` for a capacity slot while still `ok: true`; the test only
  waited for the spawn log. **Pattern:** drain `isQueued` before asserting spawn
  records.
- `remote-host-pool.test.ts` host-side lock — (1) deferred-queue setup used
  `sleep 0.2` before the lock shell; under scheduler delay the shell could scan
  an empty queue and acquire. Use a **fixture gate file** the parent creates only
  after dead/live wait entries exist (#1101). (2) orphan stale-break used
  platform-specific `touch -t` only; remote validators need **`utimesSync` plus a
  touch fallback** so `find -mmin` sees the slot as stale before asserting
  acquisition — not a longer `waitSecs`.
