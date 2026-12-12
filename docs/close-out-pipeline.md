# Close-out pipeline: how to move a task from `review` to `done` correctly and safely

Written 2026-08-14 after a multi-hour session recovering the close-out pipeline from a
silent, 100%-failure state (task #0118's pipeline had never completed a single job
successfully since it shipped). This doc exists so the next agent (or human) does not
have to re-derive any of this from scratch. Follow it literally — the state machine and
recovery steps below are exact, not illustrative.

**If you are an agent reading this because a task won't move to `done`: read this whole
doc before touching anything. Do not guess. Do not kill processes ad hoc. Do not hand-edit
task frontmatter to force a status change — that bypasses the Activity log, `updated_at`,
and git history, and desyncs the task file from its branch copy (this exact mistake caused
a real, confirmed merge-conflict failure later in this session — see "Task file drift"
below).**

## Parallel validation, serial publish (#1275)

Validation (sync → gate) of several queued close-outs runs at once; publishing to
`main` stays strictly serial, in queue order. Before #1275 one job ran end to end,
so 11 queued tasks took about 4 hours and one slow job blocked all of them.

- **Scheduler.** `server.ts` runs a pump (`pumpCloseOutJobs`) that calls
  `selectCloseOutStarts` (`src/server/integration-job.ts`). It starts up to
  `maxParallelValidations` runs (default 2, 1–8; `1` is the old serial pipeline).
  Each run gets its own `CloseOutOrchestrator`, because per-run state (the owned
  attempt, the tasks it stamped done) lives on the instance. The pump runs again
  whenever a run ends, so a freed slot or a new head starts the next job at once.
- **Publish turn.** Only the head of the pending queue (the first job that is not
  `done`/`failed`, by enqueue time) may publish: `hasPublishTurn` in
  `integration-job.ts`. A job that finishes validating before an earlier one moves
  to `publishing`, keeps its candidate, and parks (`awaiting publish turn`) without
  writing anything. The pump starts it once it becomes the head. A failed or
  cancelled head leaves the queue, so it never blocks the jobs behind it.
- **Stop a parked job.** `POST /api/tasks/:id/done/cancel` marks the job cancelled
  and wakes the pump. A cancelled job never validates, so the scheduler starts its
  teardown (candidate and record) regardless of the concurrency limit or a pressure
  hold, and it does not wait for the head to finish. The cancel request waits only
  for that teardown. A job cancelled after validation but before its publish turn
  tears down at the publish step too, instead of parking again.
- **Stale base is never published.** Publish still compares the job's
  `baseMainSha` with `main` under `repoLock`/`rootLock`. Bookkeeping-only drift
  publishes directly (`mainDriftIsBookkeepingOnly`, #0386). Any real code drift
  sends the job back to `syncing`, so the candidate is rebuilt and re-gated before
  it can publish. The cap on consecutive drift resyncs (`MAX_PUBLISH_DRIFT_RETRIES`,
  5) still applies. A cheaper re-merge that skips the gate was not proven safe, so
  it is not used (fail closed).
- **Budget.** Time spent parked for the publish turn is excluded from
  `closeOut.timeoutMs`, but the validation time already spent remains charged.
  When the turn is granted, the budget anchor moves forward by the parked
  duration; it does not reset. Publishing continues against that same attempt
  budget.
- **Host choice and pressure.** Remote runs still go through the existing host
  lease: fewest active runs, `remoteValidation.maxConcurrent` per host, and the
  pressure guard (#0901). Local gates are bounded by the local check slots
  (`localChecks.maxConcurrent`). Starts beyond the first concurrent run are also
  held while `pressureReason(config)` reports a hold, re-checked every 30 s. The
  first run is never held, as before.
- **Locks.** The close-out lock (which defers auto-reload) is a run counter, so it
  holds while any run is live. The advisory per-worktree check gate (#1061) is per
  task, so it never serializes two different tasks.
- **API and UI.** `queuePosition` (`GET /api/tasks/:id/integration-job`,
  `GET /api/integration-jobs`, the driver brief) is **publish order**: `0` is the next job to publish.
  Read `phase` for what a job is doing. `validating` jobs can sit at any position,
  and a `publishing` job that is not at position `0` is parked. The pipeline
  snapshot lists the head as `active`, other started jobs as `parallel` ("Also
  running" in the status bar and pipeline summary), and only unstarted jobs as
  `queue`. Each parallel entry carries its own `stage`, `startedAt` and
  `lastProgressAt`, so its card, drawer and stall warning describe that job, not the
  head. `queueDetail.position` and the UI fallback both count started jobs ahead.
- **Settings.** `maxParallelValidations` (Settings → General → Close-out). It is
  documented in `user-docs/configuration.md`.

Known limits: overlap raises the number of publish-time drift resyncs. Each one
re-validates the job, so a busy board can use up `MAX_PUBLISH_DRIFT_RETRIES` for a
job queued far back. That failure is retryable and never publishes a stale
candidate. Candidates share one object store and ref namespace, and overlapping `git`
writes to them have not been load-tested yet; a ref-lock collision would show up
as that job's sync failing.

## Watchdog ↔ handoff validation loops (#0693)

A stuck `active` task with work in its branch used to be auto-surfaced to `review`, which
re-ran server-side `repoos check`, failed the same way on an unchanged branch tip, and
bounced back to `active` — repeating every few minutes. RepoOS now fingerprints check-step
handoff failures (`last_handoff_failure_sha` / Activity log), skips redundant validation
while the branch tip is unchanged, restarts a dead engineer once with the failure text, and
after three identical consecutive failures parks the task (`needs_input` reason
`identical-handoff-failures`) instead of re-running remote checks. Paused tasks are exempt
from watchdog surfacing and from the CTO monitor's idle completion nudge when no engineer
session is running. See `src/server/handoff-failure-loop.ts` and `src/server/task-watchdog.ts`.

## Driving close-out on a busy board

When a human or agent is landing many tasks in one session (overnight triage,
release soak), a few patterns recur. Full CLI table and incident notes:
[`agent-run-operations.md`](agent-run-operations.md).

- **Use `repoos done <id>`** (optionally `--commit-dirty`, `--wait`) for the
  merge pipeline — not `repoos mv <id> done`. Use **`repoos review <id>`** for
  synchronous handoff when you need the validation result in the terminal.
- **`--commit-dirty` on `main`:** only when uncommitted paths are source or an
  intentional config commit you mean to land with that close-out. Live task
  markdown (`work/<id>-*.md`) no longer needs it: Move to done checkpoints that
  bookkeeping at publish (#1020). Never commit another task's dirty source or an
  owner's WIP via this flag.
- **Branch work after a failed handoff (driver):** `repoos mv <id> active` (or
  API) **before** worktree merges/commits, then merge/check/commit and
  `repoos review <id>`. Automated close-out conflict repair stays in `review` —
  see [`agent-run-operations.md`](agent-run-operations.md#handoff-and-status-flips).
  A **conflict-free `main` merge on the branch** while in `review` can still pass
  close-out integrity (#0624); not every tip advance is "HEAD moved" drift.
- **Close-out waits for a remote host slot** while engineers hold standalone
  self-check locks: see [Remote validation → host lock](remote-validation.md#cross-process-limit-the-host-lock)
  and the #0705 dispatcher/tab behavior in
  [`agent-run-operations.md`](agent-run-operations.md#remote-runner-slot-starvation-0694-0705-0706).
- **Task previews** run as read-only preview children. They reject mutating API
  requests, do not run the task watchdog or engineer recovery, and the shared git
  commit helper refuses commits from a preview child. This prevents a shot
  capture rooted in task B's worktree from recording task A's activity there.
  During handoff validation, a concurrent RepoOS commit that changes only the
  handed-off task's own `work/<id>-*.md` file is tolerated, matching close-out's
  bookkeeping allowance; source changes and another task's task file still
  invalidate the handoff.
- **Stray `repoos.toml` on the feature branch** (#0827): handoff and Move to done
  both fail fast when the branch diff against `main` touches `repoos.toml` and
  the task did not declare that file in its title, `paths`, or `config` area —
  the error names the offending diff lines and tells the engineer to run
  `git checkout main -- repoos.toml`. Implement commits and engineer WIP checkpoints
  never stage `repoos.toml` unless the task explicitly scoped config work.

## Queueing several close-outs

When several tasks are green at once, queue every one of them right away. Do not
wait for one close-out to finish before queueing the next.

- **Which tasks:** each one that `repoos landable <id>` reports as ready to merge,
  once the human has approved landing it (AGENTS.md, Review and sign-off).
- **Queue them:** run `repoos done <id>` for each task back to back, without
  `--wait`. Each call returns once its job is queued. Each task is its own
  integration job, and the queue runs the jobs in order.
- **Check the queue:** `GET /api/tasks/<id>/integration-job` returns
  `queuePosition` (0 runs next, `-1` once the job is no longer queued) and
  `queueLength`. `repoos driver brief` shows the same positions under
  "Close-out queue". Observed 2026-11-20: six close-outs queued together showed
  `queuePosition` 0..5 and ran in that order.
- **Speed comes from machine load, not click timing.** Waiting in the queue does
  not spend the close-out budget: `closeOut.timeoutMs` starts when a job leaves
  the queue. A slow gate or a loaded machine slows the queue, so queueing the
  rest early is what keeps it busy.
- **When one fails:** a failed job moves to `failed` with a `reason` and drops
  out of the queue. The jobs behind it keep running. Read the reason. If the
  branch needs work (a merge conflict or a failing check), fix it on the same
  branch, confirm `repoos landable <id>` again, and queue the task again. If the
  failure is environmental (a timeout, a lock, a server reload), queue the task
  again without changing the branch.

## Merge-readiness checks: `repoos landable <id>` (#0867)

Before approving a task in `review` and before pressing **Move to done**, run
`repoos landable <id>` (or read the same checklist in the task drawer next to
the button). It is the single read-only answer to "is this branch ready to merge?", and
exits `0` only when every check passes. `--json` prints one stable object:
`{ taskId, branch, headSha, lockSha, landable, checks: [{ id, label, status,
detail, nextStep? }], summary: { pass, warn, fail } }`.

| Check (`id`) | Fails when | Next step it names |
| --- | --- | --- |
| `review-verdict` | latest review pass is missing, incomplete, failed, predates the latest handoff, lists blocking bugs, or is not `good to go` | fix findings, then `repoos review again <id>` |
| `review-lock` | a review lock exists and its sha differs from the worktree HEAD (a **missing** lock is a warning, not a failure) | request a fresh review of the current commit |
| `worktree-clean` | the task worktree has uncommitted files | commit them on the branch or discard them |
| `merge-conflicts` | `git merge-tree` reports a conflict outside the task's own `work/<id>-*.md` (own-file-only is a warning: close-out takes main's copy) | merge main into the branch (`repoos sync <id>`), keep both sides, re-review |
| `task-scope` | the diff changes `repoos.toml`, or another task's `work/`, `inputs/` or `stories/` file. This task's own `work/<id>-*.md` and its own `work/engineering-reports/<id>/` are bookkeeping, not drift | restore that path from main, re-review |
| `main-clean` | the primary checkout has uncommitted files, listed with their owner (`repoos.toml`, `work/`, `reminders/`, `schedules/`, `unknown`). A `repoos.toml` diff that is only automatic quota/pause fields is ignored. A tracked task file is ignored only when its entire delta is a valid watchdog check-wait escalation/recovery: the watchdog fields and exact activity entry, with the rest of the task unchanged. A task markdown file under `work/` that **this branch does not change** is a **warning**, not a failure: publish checkpoint-commits it (#1020). A dirty, parseable `repoos.toml` this branch does not change is a **warning** too (#1362): publish checkpoint-commits it and records that in the task activity log. A task file the branch itself changes, any source file, a report under `work/reports/`, an unparseable `repoos.toml`, or a reminder/schedule/input still fails. | commit or stash the named paths on main (live task files and routine `repoos.toml` churn need no action) |

A `## Bugs` section that opens with `None found` (or an equivalent) is treated as having no blocking bugs even when unordered bullets follow — those bullets are commentary (what the reviewer checked), not findings (#1097); numbered items and bold-labelled findings after that opener still block (fail closed), and a section with no `None found` opener keeps the original rule that any list-marker line is a finding.

The server gathers these facts with the same `gatherApprovalPreflight` the
opt-in approval policy uses (`src/server/request-close-out.ts`), so the command,
auto-approval and Move to done cannot disagree; only the finer classification
(own-file-only conflicts, foreign bookkeeping paths, main-dirty ownership) is
added on top. The evaluation itself is pure and table-tested in
`src/core/landable.ts`. Nothing in the path writes: no commits, no status
changes, no worktree edits.

A reviewer must not report `good to go` while this command exits non-zero — say
which check failed and what the next step is. The drawer shows the same
checklist, and the Move to done button's tooltip names the first failing check.

The reviewer receives this server-computed checklist for the reviewed commit
in its prompt and must rely on it instead of re-running `repoos landable` or
`git merge-tree` in its sandbox. Sandbox failures (server unreachable, temp-file
creation denied, missing tool) belong under `Could not verify (environment)`;
they do not count as findings or review rounds. With no code findings, such a
report is treated as `good to go`; actual failing checklist facts remain
authoritative and still block the merge.

## Running the control-plane server: choose one owner

There are two supported ways to run the server on port 7171. **Use exactly one at a
time.** Running both makes two processes compete for the port and `.repoos/serve.lock`,
and makes it impossible to tell whether a shutdown was intentional or a supervisor
restart.

### Foreground server and optional background service

Run a foreground development server with `just serve`; after rebuilding, or if it
stops, use `just restart`. This process is managed by the invoking shell and does
not start automatically at login.

For an always-on server, use RepoOS's per-repository service management from the
Settings page or `repoos service` commands. Installing and enabling a service are
explicit actions. macOS uses a repository-specific LaunchAgent and Linux uses a
systemd user unit. The OS service manager restarts a failed process; RepoOS also
supports an explicit service health check. There is no separate
`com.repoos.watchdog` LaunchAgent that polls `/api/health` every minute, and no
three-failure kickstart rule. The reload handoff may leave a replacement process
that the OS service manager no longer tracks; service stop/restart/remove use the
RepoOS serve lock to find and reap that process. See the
[`repoos service` guide](../user-docs/cli.md#repoos-service-subcommand) for the
available commands.

Do not run a foreground server and a managed service for the same repository and
port at the same time. The service installer refuses a port that is already in use.

**Historical incident, 2026-08-23:** an earlier manually configured LaunchAgent
for this checkout repeatedly crashed while competing with foreground development
servers. That setup predates the per-repository service manager and is not the
current supported configuration. The root cause was not established; use the
RepoOS service controls rather than recreating the old fixed-name agents.

## Workflow ownership

The normal branched-task workflow is owned by RepoOS, with or without a Git
remote: engineer handoff → RepoOS review → human approval via Move to done or
`POST /api/tasks/:id/done` → the close-out job below. A GitHub remote does not
select a PR-based approval/merge path. External agents helping on a task use
the same workflow; `repoos mv <id> done` changes metadata, never merges code.

A separate `/done` path exists for branchless tasks whose work already landed
on main (for example, an explicitly authorized direct-to-main hotfix). For a
task with no branch that is neither `review` nor `done`, `releaseBranchless`
checks main and records release without enqueueing a merge job. This exception
does not authorize skipping review for a task with an unmerged branch.

## The two state machines

There are two separate, nested state machines. Confusing them is the #1 cause of
misdiagnosis.

**1. Task status** (`work/<id>-*.md` frontmatter `status:`):
`inbox → ready → active → review → done`

**2. Close-out job phase** (in-memory + `.repoos/jobs/`, one job per task moving through
`review → done`): `queued → syncing → validating → publishing → cleanup → done`, or
`failed` at any point.

A task sitting in `review` with `needsMerge: false` and no job is just waiting for a
human (or `POST /api/tasks/:id/done`) to start the SECOND state machine. A task stuck in
`review` with a `failed` job is stuck in the second state machine — the fix is almost
always in the job, not the task.

## How to check current job state

```bash
curl -s http://localhost:7171/api/tasks/<id>/integration-job
curl -s http://localhost:7171/api/integration-jobs   # every job in the queue
```

Fields that matter: `phase`, `reason` (only present when `failed`), `baseMainSha`,
`branchSha`, `handoffSha` (feature HEAD at handoff, when recorded), `candidateSha`.
While an attempt runs, the live fields below say what it is doing right now.

## Live attempt progress (#1276)

Every processing run of a close-out attempt streams its progress, so a driver can
tell "running", "waiting for a host slot", "retrying" and "stopped writing" apart
without reading the server log.

- **Log.** Each attempt appends to `.repoos/logs/integration/<id>-attempt-<n>.log`:
  a start line, one line per step change (`step: <step> · host: <host>`), a
  `heartbeat` line at least every 15 seconds while the attempt is active, and an
  end line naming the outcome (`published`, or the failure reason). This is
  separate from the per-check output log (`<id>-<checkAttempt>.log`, #0428), which
  holds one failed gate run's full transcript.
- **Job record and API.** `GET /api/tasks/<id>/integration-job` returns `attempt`
  (the generation, which goes up on every retry), `step`, `host` (`local` or the
  remote runner host), `lastProgressAt`, `progressStale`, `progressLogPath`,
  `startedAt` (when this attempt began processing) and `previousFailure` (`attempt`,
  `reason`, `failedAt` of the attempt this one replaced, set only on a retry). The
  card, status bar and drawer tooltip show the same reason as "Attempt 2 — attempt 1
  failed: …".
- **Steps.** `queued for host slot` (waiting for a runner slot), `bundling and
  uploading`, `installing dependencies`, `building candidate`, `running tests` (with remote done/total test
  file progress when available), `syncing with
  main`, `running checks · <step>` (local gate), `publishing to main`,
  `cleaning up`, and `remote validation`. The runner's combined build-and-test
  command reports as `remote validation` until its first test marker, then moves to
  `running tests`, so a remote build is never labelled as tests. A job waiting in
  the close-out queue has no running attempt yet, so its `step` and `lastProgressAt`
  are null and `progressStale` is false.
- **Slot wait and host.** A remote run waiting for a runner slot reports `queued for
  host slot` with no host (`host` is null). Once it holds a slot the step names that
  host. Local steps report `local`. The host is also read from the live remote run on
  each progress poll, so a failover to another runner is picked up.
- **Stale.** `progressStale` is true when the attempt's own last progress write is 90
  seconds old or more. Only that write counts: a fresh stage event does not mask a
  recorder that stopped writing. A heartbeat writes every 15 seconds, so a stale
  value means the writer stopped, which is usually a hung close-out, not a slow
  step. A quiet remote test run still heartbeats and is not flagged. The card and
  drawer label a stale attempt `stalled · <step> · no progress …` and append the
  retry reason when the attempt is one, alongside the host and attempt.
- **Retries.** A rerun inside a running close-out is a new attempt, not a silent second
  pass. That covers a failed validation rerun, a scoped remote run's full-suite rerun,
  and a host failover. The job record moves to attempt `n+1` with `previousFailure`
  naming the reason and `startedAt` set to the retry's start; the recorder closes
  `attempt-<n>.log` with `retried as attempt <n+1>: <reason>` and opens
  `attempt-<n+1>.log`. The timeout budget does not reset, so a retry still spends the
  same close-out budget (#0573). A retry after a failed job is a new enqueue, as
  before, and carries `previousFailure` the same way.
- **Live push.** Every persisted write (a step or host change, or a heartbeat) emits the
  pipeline snapshot at once, so the UI sees a live `lastProgressAt` even while a
  stage is quiet. A finished attempt's record is final: the recorder never writes to a
  `done` or `failed` job. A failed log append or job-record write is retried on the
  next write, with its step, host and log line kept. `lastProgressAt` is stamped only
  when the log line landed, and the saved heartbeat advances only when the record
  write did too. Failures are reported to the integration logger; the close-out
  itself continues. A cancelled attempt does not set `previousFailure`.

Helpers: `src/server/close-out-progress.ts` (recorder, step names, slot step, stale
rule, `beginAttempt`); `advanceAttempt` in `src/server/integration-job.ts` starts the
next attempt; the orchestrator reports steps through `reportStep` and `reportSlot`,
starts retries through `beginRetryAttempt`, and the recorder wraps each `processJob`
run. Tests: `src/ui-app/tests/close-out-progress.test.ts`.

## Handoff snapshot and worktree integrity (#0598)

When a task lands in `review`, RepoOS records the feature branch HEAD and the fact
that the worktree was clean under `.repoos/handoff-snapshots/<id>.json`, and writes an
advisory lock at `.repoos/locks/<id>.json` (`status: review` or `closing-out` while
Move to done runs). Agent runners refuse to start an engineer in a locked worktree;
interactive sessions should treat the lock the same way. A `closing-out` lock is
also a hard write fence: `repoos mv`, a runner handoff request, the server's
handoff finalization, and `PATCH /api/tasks/:id` all refuse before touching the
task file (#0886).

`POST /api/tasks/:id/done` compares the live worktree to that snapshot **before**
enqueueing the close-out job. If `HEAD` moved or the tree is dirty after handoff, the
request fails fast with `worktree changed after handoff: …` (file list and mtimes for
attribution) — the merge gate does not run. The response also carries a per-file `files`
array (`git diff --numstat` from the handoff commit to the live worktree — committed and
uncommitted edits, untracked files included) that the "Worktree changed after handoff"
modal renders with each file's `+N / -M` line counts (#0810). **Exception (#0600):**
commits after handoff that touch only `work/*.md` task files (RepoOS bookkeeping on the
task branch, or `syncTaskBranch` merging main and bringing in another task's committed
task file) do not count as implementation drift. Mixed drift (any source path, or a dirty non-bookkeeping
tree) still fails. **Exception (#0624):** a conflict-free merge of main into the task
branch while it is in review does not count either — the guard tolerates HEAD drift when
every commit on the task's first-parent chain since handoff is either bookkeeping-only,
or a merge (two-parent or octopus) of main ancestors that is exactly what git computes on
its own: every non-first parent must be an ancestor of main, and the committed tree must
equal the result of re-running the merge (`git merge-tree --write-tree`) on the merge's
own parents, on every non-bookkeeping path. A clean content-level merge (the task and main
edited different lines of the same file) therefore passes, while a conflict resolution
("keep ours", "keep theirs", combined by hand), an edit slipped into the merge commit, or a
merge that conflicts fails. Only the task's first-parent chain is checked, and
reachability from main does not exempt a commit on it: a post-handoff source edit —
including a mode-only change, and even one main later absorbed — or a merge of a branch
main never contained still fails. **Exception (#0834):** when the worktree is clean and
every commit on the first-parent chain since the handoff SHA is an engineer self-check WIP
checkpoint (`WIP: engineer self-check checkpoint (#<id>)` for this task), Move to done does
not hard-fail. RepoOS re-runs the handoff gate on the new HEAD, runs a **delta-only** review
since the approved SHA (the original numbered review pass stays tied to that commit), then
resumes the authorized close-out if the delta review is `good to go`. A delta verdict of
`needs some work` auto-bounces the task to `active` like any other review finding; a gate
that fails on the new HEAD leaves the task in `review` with the usual inline close-out error
(Move to done retries, or send it back to the engineer). The card shows **re-reviewing
checkpoint…** while this runs, so the task is never silently parked in `review`. Any other
post-handoff drift still uses the hard error below.

The same check runs again at the start of `syncing` and immediately
before publish; a change mid-close-out aborts before main is mutated and leaves the task
in `review` with a failed job reason.

Resolutions: `POST /api/tasks/:id/worktree-handoff/discard` resets the feature
worktree to the handoff commit, or send the task back to `active` through RepoOS and
hand off again after fixes.

**Incident (#0594, 2026-09-30):** #0594 was approved and Move to done started; four
source files were edited in its worktree during close-out (outside the runner). Close-out
merged only the committed branch tip, kept the dirty worktree, and flagged
`needs_input` — the fixes never landed on `main` until a follow-up cherry-pick.

## The five phases, what each one does, and what "stuck" looks like

### 1. `queued` → `syncing`
Creates (or resets) a **candidate worktree** at `repoos-worktrees/repoos/integrate/<id>`
on branch `repoos/integrate/<id>`, hard-reset to current `main`. By default (`[closeOut]
candidate = "symlink-main"`, the default) symlinks `node_modules` from the primary
checkout. Set `candidate = "own-install"` (or `[worktrees] candidate`) to run a frozen
install in the candidate instead — slower, but avoids stale main installs and monorepo
path guards (Vite `Denied ID`). When symlinking, main's install must stay current: after
every merge that changes package inputs, publish runs `closeOut.postPublishCommand` or an
inferred lockfile install in the primary checkout (#0674). If that refresh fails, close-out
**fails** (the merge has already landed; use **Refresh install and retry** or install in
main manually). A branch that changes `package.json` / lockfiles always gets its own
candidate install before the gate (#0449).

**Pre-flight conflict check (#0358):** before the candidate is created, `syncing`
runs a non-destructive dry-run of the same merge against the feature branch's own
worktree (`mergeBranch(..., { dryRun: true })` — `git merge --no-commit --no-ff`,
then always abort). If it reports a real, non-auto-resolvable conflict, no candidate
worktree is ever created: the job goes straight to the same `onMergeConflict` repair
handoff a conflict found during `validating` would, recorded against the `validating`
phase so the reason format and non-retryable classification are identical. The dry
run reuses `mergeBranch`'s own classification, so there is exactly one definition of
"a real conflict". Any failure of the check itself — missing feature worktree, a dirty
checkout, an already-in-progress merge/rebase, a git error — fails open: the job
proceeds into the normal sync/validate flow unchanged.

**Known-fixed bug (commit `d66c7877`):** the candidate branch prefix was
`.repoos/integrate/` — a leading dot is not a valid git refname, so *every* job failed
here, silently, for the pipeline's entire lifetime until 2026-08-14. If you ever see
`could not create candidate worktree`, check the prefix constant in
`integration-orchestrator.ts` hasn't regressed back to a dot-prefixed value.

### 2. `syncing` → `validating`
Merges the task's feature branch into the candidate worktree.

**Known-fixed bug (commit `e34485c7`):** this merge used to have zero conflict
auto-resolution. `dist/.build-info.json` used to carry a unique hash+timestamp on
*every* independent build, so it conflicted on essentially every single merge — this
alone failed nearly every job. The task's own doc file also routinely conflicts (status/
review_rounds bookkeeping differs between the branch's copy and main's copy). Both are
now auto-resolved via `mergeBranch()`'s `autoResolve` list (`dist/`, the
task's own file — same mechanism the legacy `done.ts` path already used).

**Root cause removed (2026-08-15):** the timestamp moved out of the tracked marker into
a gitignored `dist/.build-stamp.json`, so `dist/.build-info.json` is now
`{ hash, version }` and a rebuild of unchanged source produces a byte-identical tree.
`dist/` conflicts should now be RARE (only when the branch and main genuinely built
different source), not universal. **Keep `autoResolve` anyway** — it is the general
mechanism for generated-file conflicts, and every repo has some. If you see `dist/`
conflicting on every job again, determinism has regressed: check that
`scripts/copy-assets.mjs` has not put a timestamp back into the marker.

**If you see `merge conflict in <path>` for anything OTHER than `dist/`, or a
bookkeeping file under `work/`, `inputs/`, `stories/`, `reminders/` or
`schedules/` (the closing task's own
`work/<id>-*.md` plus every other server-written file in those dirs auto-resolves
to main's copy): that is a REAL source conflict.** Do not force-resolve
it blindly — it means the task's branch and main both changed the same file. Resolve it
properly in the feature branch's own worktree (merge main into the feature branch, fix
the conflict there, let the branch re-validate), not in the candidate.

### 3. `validating` (build + check)
Runs `bun run build` then `repoos check` in the candidate worktree. Both must succeed.

**No-check-plan skip (#0592):** a candidate whose repo resolves to NO check plan (no declared
`[[check.steps]]`, no legacy `[check]` keys, nothing inferable) and no errors skips the check gate
instead of failing it — a repo in its early planning phase (stories/tasks/docs only) could
otherwise never close anything out (`neung` canary report). The skip is recorded with outcome
`skipped` — never `passed`, and the UIs show "No checks configured" with an actionable reminder
(`repoos check --print-plan`, or the one-click file-a-setup-task action), never as green. Config
`errors` in the plan keep failing exactly as before. See `src/core/check-skip.ts` and
`user-docs/check.md`.

**Docs/bookkeeping fast path (#1059):** the CLI, handoff and close-out classify the diff against the base. For the conservative paths listed in `user-docs/check.md`, they skip the build, tests, browser checks and remote validation while retaining the local repository guards. A Git error falls back to the normal gate. `check.docsOnlySkip = false` disables the shortcut, and release checks always run the full suite. The merge, conflict-marker scan, dropped-merge guard, and `resetForeignWorkFiles` still run unconditionally.

**Remote Validation Runner (2026-08-28):** when `[remoteValidation] enabled` (see
`docs/remote-validation.md`), the expensive half — `bun install` + `bun run build` +
`bun run test` — runs on a disposable Hetzner VM instead, and the local `repoos check`
here runs with `REPOOS_SKIP_TESTS=1` (guards + UI smoke only). A remote infra failure
fails the job *retryably* (resume from this phase); a real remote test failure is
non-retryable — fix it in the feature branch and resubmit.

Since #0377, `bun run build` is itself staleness-aware (`scripts/build.mjs`): it reuses
`checkBuildForRoot` (src/core/build.ts) and skips the rebuild when `src/` is unchanged
since `dist/.build-info.json` was written. The candidate is built immediately before
`repoos check`, so check's own "Full build" step now detects the fresh marker and skips
itself — exactly one build per close-out — with no private env flag. (Before #0377 that
skip was the `REPOOS_SKIP_BUILD=1` opt-in; it was removed once the build became smart on
its own, so the decision lives in one place instead of three.)

**Measured win (#0377):** a no-op `bun run build` on an unchanged tree returns in
staleness-check time (~0.05–0.1s) instead of a full rebuild (~5–9s). The close-out's
second ("Full build") invocation is now that no-op; the first real build still runs.
For an interactive `repoos check` on a stale linked build, CLI startup now builds
and re-execs before the check plan runs (#0549). Its staleness step therefore
checks the fresh process, while a failed rebuild or still-stale marker retains
the existing failure. The earlier #0213 instrumentation (a `bun` shim counting
`run build` invocations: 0 inside the skip-build check subprocess vs 1
standalone) measured the same saved step — the mechanism changed, the saving
did not.

**Browser/server dedup (#0213, scoped down):** the UI smoke test `repoos check` runs
RepoOS's own `smoke` script since #0348. Its ephemeral server and headless WebKit
launching are centralized in `src/commands/ui-harness.ts`
(`startPreviewServer` + `launchWebkit`), so the smoke-test launch logic has one
implementation.

**Known-fixed bug (commit `3fbbd707`):** the check step called a globally-linked `repoos`
CLI (or `bun run repoos check`, which runs from *source*, not the freshly-built `dist/`).
Either can silently validate against the WRONG code — a global install's build-freshness
and gate logic can disagree with the checkout actually being validated (same failure
class as #0130 in the legacy path). Now it runs the candidate's own
`dist/cli/index.js` first. **If `repoos check` fails here but passes when you `cd` into
the candidate worktree and run it manually, that first-choice CLI selection has
regressed — check `integration-orchestrator.ts`'s `validateCandidate()` still prefers
`join(wtPath, "dist", "cli", "index.js")` before any fallback.**

**The close-out gate scope (#0446, #0724):** every close-out invocation of
`repoos check` passes `--profile full` (`CLOSEOUT_CHECK_ARGS` in
`src/core/check-plan.ts`), so a step a repo deliberately holds back from a
routine run (`profiles = ["full"]`) still runs before anything merges. A plan
step that can't run — a missing tool, an unusable row — Fails the gate rather
than passing; only an explicitly optional or excluded step may skip.

Close-out uses `closeOut.gate` (`full | scoped | reuse`, default `scoped`).
The default no longer runs every test: it runs changed-path tests against the
merged candidate's merge base with current main, plus the always-run safety
suites declared by the tests step's `alwaysRun` (or `[check] alwaysRun`). This
also runs when the candidate matches the handoff-tested tree. All other steps
still run under the full check profile.

The test wrapper computes the union before execution and fails closed to the
full suite if merge-base, git diff or test discovery fails. A failing scoped
gate retries once without a changed ref. `closeOut.gate = "full"`, matching
`[check] fullSuitePaths`, and release validation still run every test. Use
`repoos check --profile release` for an unscoped full gate on demand.

Explicit `closeOut.gate = "reuse"` keeps the earlier tree comparison policy:
byte-identical handoff trees or bookkeeping-only main drift can reuse the
handoff tests; otherwise it scopes against the tested base, or runs the full
suite when no tested base is available. The Checks tab records the mode and
reason through `REPOOS_CHECK_GATE_NOTE`.

**Diagnosing a `check failed: ...` reason (#0428):** the reason now leads with the
gate's own `── Results ──` summary — which checks failed (`✗ check-fmt:check`,
`✗ tests`) with the key detail for each (the files with format issues, the `FAIL`
test names) — and the checks that were skipped because an earlier one failed
(`⏭ build — skipped — formatting/lint failed`). The complete, untruncated output
is written to `.repoos/logs/integration/<id>-<attempt>.log` (the job record's
`logPath`, also named in the reason). Before that fix the reason was only the
tail of the combined output, which is how #0423/#0425's real cause (main itself
failing `oxfmt --check`) was hidden behind test-run stderr. If the named check
still isn't enough, don't guess — go reproduce it directly:
```bash
cd repoos-worktrees/repoos/integrate/<id>
bun dist/cli/index.js check
```
This is the command the orchestrator runs. It launches the candidate's CLI with the
server's own runtime (`process.execPath`), which is Bun whenever Bun is installed; use
`REPOOS_RUNTIME=node node dist/cli/index.js check` only if the server is pinned to Node. If it passes here but the job still
reports `failed`, the job likely got interrupted mid-flight by a server reload (see
"The reload-churn interaction" below) — retry `POST /api/tasks/<id>/done` rather than
debugging the candidate further.

### 4. `validating` → `publishing` → `cleanup` → `done`
Acquires a repo lock and re-checks whether main has drifted since the candidate was
synced. If it has, the default is to go back to `syncing` and rebuild against the new
main — correct self-healing for a competing change. Two refinements bound and focus
that loop (#0386, #0637): a drift touching only bookkeeping — task files under the
work dir, `inputs/` captures, `stories/` definitions, `reminders/` notes,
`schedules/` definitions, or generated `dist/` output,
all server-produced commits that can never compete with the task closing out —
cannot invalidate the candidate's validation, so it
publishes straight through without a resync; a drift that does touch real code
(including `docs/` and `user-docs/`, on purpose — the check plan builds user-docs
and tests may read docs, so a docs change can alter a validation result) resyncs,
capped at `MAX_PUBLISH_DRIFT_RETRIES` (5) before the job gives up with an actionable
reason instead of racing forever. It then fast-forward-or-merges the candidate into live
`main`, removes the candidate worktree/branch and the task's own feature
worktree/branch, and marks the task `done`.

If a job fails here (rare — validation already passed), main was NOT touched; the repo
lock guarantees that. Safe to just retry. Two recovery details (#0643):

- **A failed publish restores the checkout it moved.** Publishing switches the main
  checkout to the primary branch before merging — for a branch-mode hotfix that
  checkout *is* the task's "worktree" (checked out on its `hotfix/…` branch). If the
  publish fails before the merge lands, the orchestrator checks the previous branch
  back out in a `finally`, so the hotfix branch keeps a worktree and the retry no
  longer dies with `feature branch … worktree not found`. The sync phase also reads the
  task branch ref directly, so a hotfix whose branch is not checked out anywhere still
  syncs.
- **A transient `index.lock` is retried.** The writes in the publish path (the checkout
  and the merge) go through `retryOnGitLock` (`src/core/git.ts`) — a short, bounded
  backoff that retries *only* lock-contention failures. If the lock outlives the retry
  window, the failure names `index.lock` and says retrying Move to done is safe.

#### Close-out outcome events (#0640)

When a job reaches a terminal, reportable state the orchestrator records a durable
outcome and the server pushes it over SSE for the notices bell:

- `succeeded` — `cleanup` finished and the task is `done`.
- `failed` — a genuine gate/merge failure; the task stays `review`, retryable.
- `timedOut` — the budget was exhausted (`TIMEOUT_REASON_PREFIX` in
  `integration-orchestrator.ts`). Recorded as a `failed` job (retryable) but
  reported distinctly, because the advice differs from a real gate failure.

A user cancel (`Stop MTD`) records nothing — it is not an outcome. Events are
appended to `.repoos/close-out-outcomes.json` (`src/server/close-out-outcome.ts`,
capped, deduped by `taskId + finishedAt`), served newest-first from
`GET /api/close-out/outcomes`, and emitted as the `close-out.outcome` SSE frame.
The notices bell consumes both: SSE for the live path, the list endpoint to
backfill a tab closed while the run happened. The client dedupe id is
`<kind>:<taskId>:<finishedAt>`, so a retry that later succeeds is a new notice and
a dismissed one never resurrects.

#### The worktree-cleanup invariant (#0512)

> **What is tested is what is committed, and nothing uncommitted is ever deleted.**

The merge above carries the feature branch's **commits**. Anything the branch had not
committed was never part of what the `validating` gate tested, and deleting it with the
worktree made it unrecoverable. Cleanup therefore obeys three rules:

1. **`removeWorktree` is not forced** (`src/core/git.ts`). Plain `git worktree remove`
   — no `--force` — removes a worktree holding only ignored files (`dist/`,
   `node_modules/`, the cache dir) but *refuses* one with modified or untracked files.
   The only callers that pass `{ force: true }` have decided the work may be lost: a
   restart/reset, a throwaway `repoos/integrate/<id>` candidate (derived entirely from
   branches that still exist), and GC of a worktree it has already established is
   merged *and* clean. The restart case is the one force a *human* chose, so the
   confirmation names what it destroys: `GET /api/tasks/:id/worktree-dirty` returns the
   worktree's uncommitted files on demand (never on the index — the boot-time
   per-worktree `git status` fan-out is a known cost) and the restart dialog lists
   them above the "Start clean" button, saying so plainly if the list cannot be read.
2. **Cleanup keeps a dirty feature worktree.** On refusal the orchestrator logs the
   file list, skips the branch delete (git refuses it anyway, and skipping is what
   keeps the worktree attached to its branch), and sets `needs_input` on the task with
   a detail naming the files. The close-out itself is still `done` — the merge landed;
   the leftover is a decision for a human, not a failure to retry.
3. **Close-out asks first.** `POST /api/tasks/:id/done` checks the task worktree before
   enqueueing and returns the same `409 + needsCommit` shape the dirty-`main` guard has
   always returned, with `dirtyScope: "worktree"`. "Commit & continue" commits through
   the *same* path a handoff uses (`guardReviewTransition`: no `dist/`, no the task's
   own file, no other task's `work/*.md` drift), so the merge gate then validates the
   commit rather than the raw working tree. Cancel changes nothing.

**RepoOS-provisioned paths are not uncommitted work (#1135).** The untracked check
ignores what RepoOS itself put in the worktree: a symlink resolving into the main
checkout (the inherited `.env` from `[worktrees] inheritEnv`, see
`docs/previews.md`) and any untracked path main's own ignore rules cover
(`git check-ignore` is run in the main checkout). This matters after a stalled
worktree removal has already deleted the worktree's `.gitignore`: `.env` then reads
as `?? .env`, and close-out used to keep the whole worktree and flag the Done card
Needs input for a link the merge never carried. Only `??` entries are eligible — a
tracked file's modification is real work whatever the ignore rules say. A genuinely
untracked change still keeps the worktree and still names its files.

The pre-review gate follows the same rule from the other side
(`src/server/handoff.ts`): the commit/vacuity gate runs **before** `repoos check`, so
the tree the check tested is the tree that got committed, and after the check the
worktree's `HEAD` and uncommitted work must be byte-identical to what it was before —
a file rewritten while the check ran (#0506) fails the handoff loudly instead of
landing a green result that describes a tree which no longer exists. A RepoOS commit
during the check is tolerated only when its entire diff is the task's own
`work/<id>-*.md` bookkeeping file; source changes and another task's file still fail.
`dist/`, the cache dir and the task dir are excluded from the uncommitted-file comparison,
because the check itself writes there.

## The reload-churn interaction (SIGNIFICANTLY MITIGATED as of #0271, 2026-08-25 — read this before troubleshooting flakiness)

Every `validating` phase's `bun run build` builds `dist/` on the **candidate**
worktree, which is harmless. (Since 2026-08-15 a rebuild of unchanged source rewrites
the marker with identical content, so a no-op rebuild no longer trips the auto-reload
hash watcher at all; since #0377 an unchanged build skips the rebuild entirely, so it
does not even touch the marker.) But if a job is running close together with other repo activity
(another agent's build landing on `main`, or you running `bun run build`/`repoos check`
on `main` directly), the MAIN server process's own auto-reload (`src/server/reload.ts`)
may attempt a handoff at the same time.

**#0271 update:** the original failure mode here was that `index.refreshAll()` ran
hundreds of serial+redundant git spawns SYNCHRONOUSLY before `server.listen()` —
20-30s at 260 tasks — which starved every replacement's health-handshake window, so
handoffs almost always failed (`reload: replacement failed to become ready`) and the
old process re-bound. That was confirmed live: 29 failed handoff attempts in a row in
one incident, which eventually took the whole control plane down (not just "briefly
unresponsive"). The fix (`buildIndexAsync`/`refreshAllAsync`, boot no longer blocks
`listen()`) cut boot time to ~1s and, in live re-testing immediately after, produced
two clean successful handoffs in a row (~6-7s spawn-to-confirmed each) where every
prior attempt in the incident had failed. `reload.ts` also now backs off automatic
retries after a failure (10s, doubling, capped at 5min) instead of retrying every
~5s forever, so even a genuine failure can no longer thrash the server down the way
the original incident did — see `src/server/reload.ts` and the #0271 task history for
the full writeup.
**Not proven eliminated under the original incident's exact load** (many concurrent
agent/preview processes) — treat "still occasionally unresponsive for a few seconds
during a handoff" as expected, and "server goes down and stays down" as the regression
to actually worry about now.

**What to do when you hit this:**
- A `POST /api/tasks/:id/done` (or any API call) that returns nothing / times out: wait
  a few seconds and retry. Do not assume the server is down for good — check
  `curl http://localhost:7171/api/health` first.
- If health genuinely fails for more than ~60-90 seconds: check
  `ps aux | grep "dist/cli/index.js serve"` and `lsof -i :7171`. If there is a live,
  listening process, it will very likely recover on its own (the watchdog described
  below also self-heals this on macOS after 3 consecutive failed health checks).
- **Never `kill -9` a repoos serve process without checking `.repoos/serve.lock` first**
  (see next section) — this is a documented trap, not a hypothetical.
- Do not run `bun run build` on `main` repeatedly in quick succession while a job is
  mid-`validating` — each one is an extra reload trigger stacked on top of the job's own.
- The remaining structural gap here is tracked for `#0185` (always-on service
  management / crash supervision) — the server can still die outright (it did, in the
  #0271 incident), and nothing currently auto-restarts it. `reload.ts`'s design has
  been hardened through several specific past incidents (`#0096`, `#0143`, now
  `#0271`); read it in full before touching it further.

## The serve lockfile trap (confirmed live during this session)

> **Updated 2026-09-13.** The lockfile is now **per-port**:
> `.repoos/serve-<port>.lock` (`serve-reaper.ts`, `serve-${port}.lock`). It was a
> single global `.repoos/serve.lock` when this section was written, and that was
> itself the bug — one repo's reaper would kill another repo's server. Read the
> paths below as `serve-<port>.lock`. See "Per-repo serve identity" further down.

`src/server/serve-reaper.ts` maintains a lockfile recording the
PID of the currently-serving process, specifically so a NEW `repoos serve` refuses to
silently coexist with a live one. It correctly detects a stale lock (dead PID) and
self-clears — **but only when a repoos-managed code path checks it**. If you manually
`kill -9` a serve process from outside repoos's own reap/reload logic, and something else
then tries to start a new server while the lock still points at that now-dead PID, you
can hit a race where the lock hasn't been observed-and-cleared yet, and the new instance
refuses to bind with `Port 7171 is already bound by another repoos serve process (PID
...)` — even though that PID is dead.

**If you see that exact error and you're sure the named PID is dead:**
```bash
cat .repoos/serve.lock   # confirm the PID it names
ps -p <that pid>         # confirm it's actually dead
rm .repoos/serve.lock    # only after confirming — never blind
launchctl kickstart -k gui/$(id -u)/com.repoos.serve   # macOS, if using the LaunchAgent
```
Prefer letting the existing reap logic handle it (it runs at boot and on conflict
detection) over manual intervention — only intervene if the server has been down for
more than ~2 minutes.

**Related, not yet fixed (`#0284`):** the conflict check above trusts the lockfile
alone and never actually probes the port. If the lockfile is missing/stale (not just
"points at a dead PID" — genuinely absent) while a live process holds the port, or a
new bind lands in the ~100ms window a reload handoff briefly releases its listener in,
a second process can bind the port out from under a live one with no error from
either side. Confirmed live during the #0271 investigation. Low-probability in normal
operation (requires the lockfile to already be gone AND a bind landing in a narrow
timing window) — see `#0284` for the full repro and fix proposal.

## Task file drift (confirmed live during this session)

The task's own `work/<id>-*.md` file exists in TWO places while a task is `active` or
`review`: the copy in `main`'s `work/` directory (canonical, what the UI/API read), and
the copy inside the task's own feature-branch worktree (what the agent edits and
commits). Repoos's own write paths (`patchTaskFile`, `commitTaskFile`, the auto-bounce
review logic in `review.ts`) keep these in sync as part of normal operation.

**If you hand-edit the main copy directly** (e.g. bumping `review_rounds` by hand,
patching frontmatter with a script, anything that writes the file without going through
repoos's own task-file API) **you will desync it from the branch's copy**, and the next
close-out attempt will hit a real merge conflict on that file — which used to hard-fail
the whole job before the `autoResolve` fix above, and even now just means "the branch's
version wins," silently discarding whatever you hand-edited on main. **Don't hand-edit
task frontmatter. Use the API** (`PATCH /api/tasks/:id`, the `message`/`review/message`
routes, or the CLI) **so the change is tracked, logged, and synced correctly.**

### Failed close-out must not demote the task to `inbox` (#0838)

Move to done only runs from `review`. When publish-time merge auto-resolve fails
(for example `auto-resolve failed for work/<id>-*.md` after a corrupt or
binary task file, #0835), main's canonical `work/<id>-*.md` must stay in
`review` with the failure recorded on the integration job — never fall back to
`inbox` (which blocks the next handoff with "task must be active or review, but
is inbox").

`failOrReconcile` now calls `preserveClosingTaskReviewStatusOnMain`
(`src/server/close-out-task-status.ts`): discard any half-applied merge debris
on the task file (`git checkout HEAD -- <file>`), then patch back to `review`
when the on-disk status is anything other than `review` or `done`. A failed job
is re-enqueued normally on the next Move to done; no `repoos mv … active` repair
step.

### A closing task never shows as `inbox` (#0886)

The board used to show a task in the **inbox** column for the 1–3 minutes between
the publish merge and the later `docs(<id>): set status done` commit. Every
landing hit it: both parents of the merge said `status: review`, yet the merge
commit's task file said `inbox` with a fresh `updated_at`.

Two links formed the race:

1. A late engineer handoff (`repoos mv <id> review`, or a raw `status: review`
   edit the watcher picked up) could start while the publish merge had the task
   file conflicted. Its "handoff requested (cli)" note re-parsed the file and
   `parseDocument` treated git's `=======` conflict divider as a frontmatter
   delimiter — so `status:` was no longer in the parsed block and the writer
   committed the parser default, `inbox`.
2. The publish merge then staged and committed that stray write as part of the
   merge commit.

The fix has three independent layers:

- **The parser** (`src/core/frontmatter.ts`) never treats `<<<<<<<`, `=======`,
  `>>>>>>>` or `|||||||` as a frontmatter delimiter, and
  `hasUnresolvedConflictMarkers()` is used by every task writer
  (`patchTaskFile`, core `rewrite`) to refuse a mid-merge file instead of
  re-serializing it.
- **Atomic stamp** (`stampTaskDoneOnPublish` in `src/server/write.ts`,
  `stampPublishedTaskDone` in `integration-orchestrator.ts`): immediately after
  the merge lands and before the slow post-merge install/rebuild, the task file
  is set to `status: done` + `merged_commit`. A real merge commit is amended, so
  it carries the final state; a fast-forward gets one stamp commit right after.
  `markTaskReleased` still records the single `release:success` marker at
  release. If a post-merge step fails, the stamp is reverted to `review` so the
  retry path is unchanged.
- **Fence** (`src/server/close-out-lock.ts`): both enqueue paths write the
  `closing-out` lock even when there is no handoff snapshot, and wait for the
  engineer process to leave. `repoos mv`, `writeHandoffRequest`,
  `finalizeReviewHandoff`/`handoffTask`, `startUnifiedHandoff` and
  `PATCH /api/tasks/:id` all reject with a clear message and write nothing while
  that lock is present. A failed or cancelled close-out drops the lock back to
  `review`, so a retry is not stuck.

## Known failure classes and their guards

Written 2026-09-13. Four classes of close-out bug have bitten this repo hard
enough to leave permanent guards in the code. If you are changing
`integration-orchestrator.ts`, `review-guard.ts` or `core/git.ts`, know what
these guards are for before you weaken one.

### 1. The merge that silently drops the branch's work

**The worst one.** A task publishes as `done`, `release:success`, and none of
its code is on `main`. Discovered 2026-08-27 on tasks 0306/0309/0312; the
`salvage/*` tags in this repo show it recurred well beyond those three — there
are ten (`0193`, `0207-early`, `0243`, `0275`, `0302`, `0306`, `0307`, `0309`,
`0312`, `0316`), each pointing at a branch tip preserved so the work would
survive branch GC.

Mechanism: on a badly stale branch (0306 was ~80 commits behind, its `work/`
snapshot missing dozens of newer task files) *every* conflict is
auto-resolvable, so `mergeBranch`'s `autoResolveOurs` bookkeeping-dir set
resolves them all and commits — yielding a tree identical to `main`. The gate then runs
against what is effectively bare `main` (trivially green), and publish
fast-forwards `main` to itself. `saveDiffSnapshot` records an empty diff, so the
Changes tab reads "No saved code changes are available for this completed task."

**Signature:** `candidateSha == baseMainSha` in
`.repoos/integration-jobs/<id>.json`.

**Guard:** `detectDroppedMerge()` — fails the job when the merge produced no
change to `main` *and* the branch still carries commits `main` lacks. It runs
after the validate-phase merge and (since `a7f1d98c`) after the publish-phase
merge too, because that path gained conflict auto-resolution at the same time
and would otherwise have reintroduced the same failure mode one step later.

**Second mechanism, fixed 2026-09-18 (#0399).** `detectDroppedMerge` can only
fire if the feature branch is actually *merged* somewhere first. When main
advanced *during* `validating`, `validateCandidate` discarded the candidate and
returned `syncCandidate`'s result as **success**; `processJob` then promoted
that now-empty candidate straight to `publishing`. The publish merge of the
candidate branch (which was sitting at bare main) into main was a no-op, and
the publish-time guard compares main against the *candidate* branch — which
also had no delta — so it saw nothing to catch. #0389 shipped `done` this way
with a 1346-line branch delta that never reached main; its job file has the
same `candidateSha == baseMainSha` signature. The fix: `validateCandidate`
returns a distinct `resynced: true` result and `processJob` returns without
promoting, so the phase machine re-runs `syncing → validating` (real merge,
real gate, real guard) from the new tip. It is bounded like the publish-time
resync — `MAX_VALIDATE_DRIFT_RETRIES` (5) consecutive drifts fail the job with
an actionable reason instead of revalidating forever (this repo's background
bookkeeping commits can invalidate every validation window on a busy board).
Do not "simplify" this back into returning the sync result from the drift
branch — that is the bug. And `resynced` must be checked after **both**
`validateCandidate` calls in `processJob`: the #0216 gate-retry second call can
also discover drift, and there it would otherwise be misclassified as a real
gate failure and fail the job with a misleading "main advanced … revalidating"
reason.

**Bookkeeping-only drift is exempt at validate time too (#0637).** Until
#0637, only the publish-time check had the bookkeeping escape hatch; the
validate-time check reset the job for ANY advance. That re-ran a fully passing
remote validation whenever the server itself committed inputs/stories/work
bookkeeping during the (4+ minute) gate — the second half of #0633's
close-out timeout. `validateCandidate` now runs the same
`mainDriftIsBookkeepingOnly` check: work-dir, `inputs/`, `stories/`,
`reminders/`, `schedules/` and
`dist/`-only advances log "main advanced with bookkeeping-only commits —
validating against the new tip", advance `baseMainSha` in place, and keep the
existing candidate (the publish merge folds main's bookkeeping in and keeps
main's work-dir copies, as always). Real code drift — including `docs/` and
`user-docs/` — still discards and resyncs, still bounded by
`MAX_VALIDATE_DRIFT_RETRIES`; bookkeeping drift does not consume a retry.

### 2. Foreign bookkeeping drift published to main

Distinct from #1: this is *extra* stale content rather than dropped content. A
feature branch accumulates edits to **other** tasks' `work/<id>-*.md` files, to
`inputs/*.md` captures, to `stories/*.md` definitions, to `reminders/*.md`
notes, or to `schedules/*.md` definitions (concurrent board writes, a `repoos`
CLI call inside the worktree, a partial merge).
`autoResolveOurs` — the managed bookkeeping dirs, from
`bookkeepingKeepOursPrefixes` — only forces main's copy **on a conflict**; a
clean merge (main untouched since the merge-base) folds the stale copy straight
to `main`.

Observed live: #0319's close-out (`0967dd37`) landed frontmatter drift on
`work/0202` and `work/0275` — bumped `updated_at`/`review_passes`, reordered
keys. Nothing was lost and it self-healed on the next board write, but it is
real pollution of another task's record.

**Guards** (both added `be3acd3f`, 2026-08-29; extended to all five bookkeeping
dirs in #0726 and #0860):
- `guardReviewTransition` (`review-guard.ts`) unstages every foreign
  `work/<other-id>-*.md` AND `work/reports/<other-id>/**` (`.json` as well as
  `.md`) that isn't the task's own after `git add -A`, so drift never reaches the
  branch (#1076).
- The engineer self-check WIP checkpoint
  (`commitWipCheckpointForRemoteGate`, `engineer-remote-self-check.ts`) commits
  only the paths it intended (`git commit -- <paths>`) and resets any foreign
  `work/` bookkeeping first, so a board write left dirty-and-staged can no longer
  be folded into the branch by a bare `git commit` (#1076).
- `restoreForeignTaskBookkeepingFromMain` (`git.ts`) runs at handoff, and
  `healForeignBookkeepingAfterSync` runs after every **sync with main** attempt
  (#1086) — merge success or aborted conflict. Both run after the commit gate
  and before the review lock (#1076). The heal grades `work/`, `inputs/`, and
  `stories/` in every git tree state (committed, staged, unstaged, untracked).
  Siblings at the merge-base are **restored** to main's tip (main's copy wins on
  the branch). Post-merge siblings that **exist on main** but not at the merge-base
  are **dropped** from the branch (not copied in) so main stays authoritative at
  landing; stray adds with no main blob are removed. If the heal throws, handoff
  stops at the **commit** step with a message naming the paths — it does not
  silently succeed. Sync heal is best-effort after every attempt, including when
  the merge aborts on conflict (#1086). This heals drift from WIP checkpoints or
  concurrent board writes instead of bouncing the engineer.
  A handoff is also refused on an unchanged branch tip with a recorded identical
  check failure; a new commit (even a docs touch) is the way to request a fresh
  validation after a failure that is no longer reproducible.
- `resetForeignWorkFiles` (`integration-orchestrator.ts`) restores main's copy of
  every foreign bookkeeping file the candidate changed — under the work dir,
  `inputs/`, `stories/`, `reminders/` or `schedules/`, per
  `bookkeepingDirs(config)` — `git rm`s ones the
  branch newly added, and commits, catching drift already committed in an earlier
  round. Only the closing task's OWN `work/<id>-*.md` may differ.

The same five dirs are the close-out's `autoResolveOurs` set (merged into the
candidate in the validate phase and into live `main` at publish), so a *conflict*
in any of them resolves to main's copy instead of failing the close-out. And the
publish-time dirty-main guard treats a dirty file under any of the five (plus
`repoos.toml`) as routine, server-written churn it may auto-checkpoint — a dirty
file anywhere else still fails closed. **Live task markdown
(`work/<id>-*.md`) is the main case (#1020):** the server rewrites it on `main`
for every active task while a close-out gate runs, so a finished 20-minute gate
used to abort at publish with "main has 2 uncommitted files". It is now
checkpoint-committed by the publish step — preserving every byte — when the
merge leaves it untouched. A dirty task file the merge *would* overwrite is
never checkpoint-committed; it goes through the stash/pop path below. Automatic
quota/usage pauses are not part of that `repoos.toml` checkpoint (#0998): they
are stored in the gitignored `.repoos/budget-runtime.json`. A `repoos.toml`
whose only uncommitted change is those automatic pause fields is omitted from
the dirty-main list, so it is neither a close-out blocker nor
checkpoint-committed. A human settings edit, a human pause, an unknown key, or a
parse failure still blocks.

The enqueue guard (`POST /api/tasks/:id/done`, `repoos done`, the approval
policy) and the `main-clean` landing check apply the same split: only paths
that are not publish checkpoint churn are blockers. Dirty live task markdown
and a dirty, parseable `repoos.toml` are warnings — they no longer need
"Commit & continue" before a close-out can be enqueued (#1362).

Before that classification, publish asks `git merge-tree` which of main's dirty
paths the merge would actually overwrite (#0820). Only those are stashed — a
`git stash push` scoped to exactly that set, immediately before the merge — and
always popped back on top afterwards, so a merge git would otherwise refuse
("Your local changes … would be overwritten by merge") still lands and the local
edit is reapplied. Dirty files the merge does not touch are never stashed. A pop
that conflicts keeps the stash (git does not drop it on failure), reports the
conflict with the preserved edit in the error card, and hands the task to the
Debugger — the edit is never committed or discarded to make the merge fit.

The dirty set is re-read a bounded number of times before the merge (three
short retries). New live task markdown found there is included and
checkpoint-committed, with a log line naming the paths. A new **non-task** path
(a source edit, a `repoos.toml` change) gets that same short grace window and
is then reported as a blocker — the retry can absorb a one-second dirty moment,
but cannot make a real local edit safe to commit.

**Only if the human explicitly authorizes manual recovery outside the normal
pipeline:** when hand-landing a stale branch, do this check yourself; the guards
only run inside the pipeline:

```bash
git diff main...HEAD --name-only | grep -E '^(work|inputs|stories)/'   # anything but the task's own file
git checkout main -- <those files>                  # before merging
```

### 3. Leaked worktrees and branches

`git worktree list` had grown to 40 on a one-active board (28 `feat/*` for
`done` tasks, 11 `repoos/integrate/*` candidates), inflating every cold boot's
per-worktree `git status` fan-out. Causes: the orchestrator's `cleanup()` only
ran on a **successful** publish, so every `failOrReconcile` abandoned its
candidate; `removeWorktree` couldn't heal a half-deleted worktree and every
caller ignored its return value; `deleteBranch` was `git branch -d` only, which
refuses squash/rebase-merged branches.

Note that `done.ts`'s `completeTask`/`completeTaskLocked` worktree cleanup is
**dead code** — tests only. The live review→done path is `CloseOutOrchestrator`.

**Guard and policy:** `sweepStaleWorktrees` (`core/worktree-gc.ts`) runs the
same automatic, fail-closed rules at boot, after every close-out, and from
`repoos gc` (#1004):

- The boot/close-out sweep is a **full safe sweep**, not merely
  `integrate-only`: throwaway candidates plus resolved task worktrees that are
  proven redundant with main. `REPOOS_NO_WORKTREE_GC=1` opts out.
- A feature worktree is reclaimed only when its task is **resolved** — `done`,
  or archived (archive metadata alone is never enough) — and either the branch
  is an ancestor of main and clean, or its non-task-file changes are **proven
  represented in main**. The proof compares the branch tip against main over
  the paths the branch touched; when a task records a `merged_commit` that is
  in main, only commits added after that close-out need comparing, so WIP
  self-check checkpoints whose content already shipped are reclaimable. If main
  later changed those files differently, the branch is not proven and stays.
  Rename detection is disabled for the comparison, so a rename is checked as
  both its addition and its deletion. A content-proven branch that is not an
  ancestor of main (a squash/rebase landing) is deleted with `-D`; dry-run
  reports exactly that deletion.
- Committed `work/*.md` changes are handled the same way: the branch's bytes
  must match main's canonical copy exactly. A task file the branch adds, or
  modifies to different bytes than main, may hold unique data and keeps the
  worktree. A branch deletion carries nothing to preserve.
- `work/*.md` dirt does **not** by itself block cleanup, but it is only
  discarded when every dirty task file's working-tree bytes are exactly main's
  canonical bytes (or the file was deleted). Unique task data keeps the
  worktree. This is the same "main's task file wins" rule the merge path uses,
  applied only after a content comparison — never path alone.
- Active and review worktrees, held/unresolved tasks, human-assigned work,
  unmerged source changes, and dirty files outside `work/*.md` are **always
  retained** with a reason. A task marked done/archived does not make its
  branch disposable; the content proof does.
- Retained entries carry an audit, not just a reason: `commitsAhead`,
  `changedSourcePaths` (all non-task paths the branch changed relative to its
  merge base with main), `dirtyPaths`, and `ignoredPaths`. This is measured
  before the lifecycle verdict, so an active or human-owned worktree is still
  fully audited. `repoos status` mirrors these fields.
- Ignored files are **not** visible to a plain `git status`, so they are
  inspected explicitly. A resolved or throwaway worktree whose only ignored
  content is regenerable output may still be reclaimed; any other ignored path
  (`.env`, `.env*.local`, `work/.attachments/`, scratch dirs) keeps the
  worktree with an `ignored files may hold local data` reason. "Regenerable" is
  a **scoped** allowlist, not a path-segment match: root `dist/`, root
  `coverage/`, the configured root `cacheDir` (`.repoos/`), `node_modules/`
  installs, and the docs site's `.vitepress` build/cache. A nested `dist/`,
  `coverage/`, or `.repoos/` (e.g. `src/tool/dist/`) is **not** assumed
  generated and keeps the worktree. Tracked dirty files are never discarded by
  path at all, even when they live under a directory named `dist`. An ignored
  `.env` symlink into the canonical main checkout is the one safe exception:
  removing the link leaves the canonical file in place. A symlink that cannot
  be resolved (a loop, EACCES/EIO) is an inspection failure, not a dangling
  link, and retains the worktree. This closes a force-removal hole where a
  worktree containing only a local secret or task attachment looked clean and
  was deleted.
- Inspection is fail-closed. Only a **confirmed absence** counts as safe:
  `lstat`/`realpath` errors other than `ENOENT`/`ENOTDIR`, and any failure to
  read a branch or main blob (`ls-tree`/`cat-file`), retain the worktree with a
  `could not inspect branch content` reason. A timeout or permission error must
  never be mistaken for a deletion.
- A branch with **no task record** is treated as lifecycle-unknown: a live
  worktree is retained (the index may be stale or partial), and only a vanished
  directory is cleaned after the same content proof.
- A managed worktree whose branch has **no matching task record** is retained
  too: a missing record is indistinguishable from a stale/partial index, and
  content proof alone cannot establish that an agent or close-out is finished
  with it. The reason says the lifecycle state is unknown.
- If the task index cannot be built, or the durable close-out-job records
  cannot be read, the sweep **skips cleanup entirely** and reports an error.
  An empty or partial lifecycle view must never make an active task or a live
  close-out look absent.
- Scope boundary is paths inside `worktreesDir(root)` only. Other coding
  agents' worktrees (e.g. `~/.codex/worktrees/*`) are reported as **external**
  and are never inspected (`git status` is not run there) or removed — there is
  no agent-name matching anywhere, by design.
- `repoos gc --dry-run` and `repoos status` run the same sweep and report the
  same **candidate / retained / external** counts, so they agree by
  construction. `repoos gc` applies the safe candidates; `--yes` remains an
  accepted alias.

The conservatism is deliberate: it is what keeps a `salvage/*` situation (class
#1) recoverable rather than garbage-collected.

**Leaked ≠ dirty (#0512).** Being kept is not a leak, and the two are now
different mechanisms: GC decides *whether a worktree may be removed* (resolved
task AND content represented in main, with the task-file-content exception
above), while `removeWorktree`'s non-forced default enforces *whether it may be
deleted*. A worktree the close-out kept because it had uncommitted work (see
"The worktree-cleanup invariant" above) will therefore keep being reported by
`repoos gc` until a human commits or discards it — that is the intended
behaviour, not a regression. Fixing such a task means dealing with the files
named in its `needs_input` detail, then `git worktree remove <path>` (or
"Start clean" from the restart dialog, which force-discards and lists what it
is about to throw away).

### 4. Per-repo serve identity

Two `repoos serve` instances on one machine used to kill each other — four
separate mechanisms did it. Fixed `5ca3f0fb` / `b6c365c5`:

- The lockfile is **per-port** (`.repoos/serve-<port>.lock`), so a reaper only
  reaps a stale predecessor on its own port.
- `repoos stop [--port N]` SIGTERMs only this repo's server, by the PID in its
  own lockfile — replacing a machine-wide `pkill` that killed every RepoOS
  repo's server (they share one linked CLI).
- Port resolution is `--port` → `repoos.toml` `servePort` → a djb2 hash of the
  repo root into 7200–7999, so unconfigured repos get stable, non-colliding
  ports. This repo pins `servePort = 7171`.
- The 30s stray-process sweep now classifies a detached serve belonging to a
  **different live root** as `foreign` — censused, never reaped.

## Hung MTD: timeout vs Stop MTD vs a real failure (#0573)

Three different things can end a close-out that looks stuck, and they are easy
to tell apart:

| Outcome | How it ends | Badge | Job record | What to do |
|---|---|---|---|---|
| **Pipeline timeout** | Automatically, once the attempt spends its close-out budget from `startedAt` (monotonic elapsed time — laptop sleep does not count, #0679) | Inline error card | `failed` — reason starts `close-out timed out after ` | Raise the budget (Settings → General → "Close-out timeout", or `[closeOut] timeoutMs` in `repoos.toml`) or retry when the runner is less loaded. Retryable: the task stays `review`, feature branch/worktree untouched. |
| **Stop MTD** (#0459) | You clicked Stop | none — a cancel is not a failure | job record removed, no `failed` state | Inspect what happened, then click **Move to done** again. |

**Stop MTD vs. an in-flight attempt (#0736).** A cancel is cooperative: the
running orchestrator aborts at its next checkpoint, so a remote-validation
await or a running child can stay alive for a moment after you click Stop.
While that cancelled attempt is **still executing**, clicking **Move to done**
again is **deferred** — the server returns a 409 ("still shutting down") and
keeps the cancelled record, rather than replacing it with a new queued job. The
old callback would otherwise outlive the record (its cancel flag and identity
replaced), later mutate the fresh job, and let two close-outs publish for one
task. Each attempt carries a durable, monotonically increasing generation
(`.repoos/integration-jobs/<id>.gen`); a run's writes are scoped to the
generation it started with, so a late callback from a superseded attempt is
refused. Once the old run reaches terminal and drops its own record, clicking
Move to done starts a normal new attempt.
| **Genuine gate failure** | The gate itself failed | Inline error card with the check's Results summary | `failed` — `check failed: …`, `merge conflict in …`, … | Fix per the reason; a real conflict resolves on the feature branch. |

**How the budget works:**

- The clock starts when the job transitions `queued → syncing` (`startedAt`)
  and **never resets**: the single validating retry (#0216), the drift/resync
  loops, and remote validation all spend the same budget. The remaining budget
  is passed to `runRemotePreReviewGate` as `deadlineAt`, so a run sitting in
  the host-pool queue or on a stuck SSH session (#0521) cannot outlive the
  pipeline either.
- Child step timeouts are capped at `min(stepTimeout, remaining budget)`, so a
  10-minute `[[check.steps]]` timeout cannot defeat a 6-minute pipeline.
- Enforcement checkpoints mirror Stop MTD exactly: `runProcess` children are
  SIGKILLed at the deadline, and `processJob` / `syncCandidate` /
  `validateCandidate` / `publishCandidate` check between phases (cancel is
  always checked first, so a stopped job never gains a failure badge). The
  **last** checkpoint is the one immediately before the publish merge — once
  main is mutated, `cleanup` finishes as `done` and is deliberately never
  failed out from under a landed merge.
- When `[closeOut] timeoutMs` is **not** set in `repoos.toml`, the effective
  budget is adaptive (#0679): `max(10 min, 3 × last successful merge-gate
  duration)`, persisted in `.repoos/close-out-gate-timing.json`. Each successful
  close-out also records `last_close_out_gate_ms` on the task file for tuning.
- `closeOut.timeoutMs = 0` disables the ceiling (the unbounded pre-#0573
  behaviour); invalid or negative values fall back to the default with a
  `[closeOut] timeoutMs …` console warning.

## Merge conflicts, semantic gate failures, and engineer handback (#0679)

When Move to done fails on a **real merge conflict** or on a **merge-gate check
failure that reproduces identically on retry** (the branch passed handoff review
but the merged candidate is red — e.g. a semantic conflict), RepoOS:

1. Marks the close-out job `failed` (unchanged).
2. Moves the task from `review` → `active`, clears the handoff snapshot/lock so
   the worktree is editable again.
3. Messages the engineer with the conflict list or check output and the
   instruction to merge main, resolve, re-run `repoos check`, and hand off again.

**Lockfile-only conflicts** (`bun.lock`, `package-lock.json`, …) are resolved
automatically during the candidate merge by regenerating the lockfile (`bun
install`) when possible — no engineer round-trip.

### Narrow resolution of an eligible conflict (#0692)

A real conflict that is *provably safe to resolve mechanically* — and on a task
that already passed review — does **not** restart the full engineering/review
cycle. `src/server/conflict-resolution.ts` owns the deterministic core:

- `classifyConflictResolution` / `classifyConflictForTask` decide eligibility from
  the conflict set the real merge produced (via `git merge-tree`, which never
  touches a worktree, index or ref). The allowlist is **semantic, not path-based**:
  the closing task's own bookkeeping file; generated output; a regenerated
  lockfile; and *disjoint, insertions-only* declarations (both sides purely add
  distinct lines at distinct places — the #0728 watch vs #0730
  decisions/attention CLI registration shape). Anything else fails closed to the
  full cycle: an edit rather than an append, overlapping hunks, an unclassifiable
  path, or no prior review.
- **A task-file-only conflict is the one exception to the prior-review rule
  (#0754).** A set made up only of the closing task's own `work/<id>-*.md` is
  pure bookkeeping — status/activity/branch, written by RepoOS on both sides —
  and resolves by taking **main's copy** via `resolveTaskFileByTakingMain`, not
  the union (the task file is an edit, and splicing two activity logs is never
  right). Because that resolution is not a code change, it needs no feature
  review to be safe; refusing here is what once bounced a task back to its
  engineer over a file the maintainer had to resolve by hand. Any second path in
  the set (code, generated output, another task's file) keeps the ordinary rules
  and the prior-review requirement.
- `resolveConflictByUnion` applies the union resolution (both sides preserved)
  only for a proven-insertions region; a diff3 base section (a genuine edit)
  refuses.
- The sync-phase **pre-flight** dry-run (`preflightConflict`) still detects
  conflicts early for the full handback path, but when the narrow path is
  enabled and `merge-tree` agrees on the same paths, sync **continues** so
  `applyUnionResolution` can run in the candidate instead of failing the job
  after only logging/SSE.
- `applyUnionResolution` (orchestrator) re-runs the merge in the candidate,
  resolves only the classifier-approved paths (the task file to main's copy,
  declaration conflicts by union), commits, records a **resolution-delta**
  review (marker-free verification), then continues to the **combined gate** on
  the exact resolved tree — one gate run, not two.
- The candidate records provenance (`createResolutionProvenanceStore`):
  approved feature SHA, main base SHA, conflict paths, resolution
  commit/tree, the **resolution-only** review verdict, and the gate result. The
  original review is never rewritten — the resolution has its own record.
- At publish, `assertResolvedTreeUnchanged` calls
  `canResumeAuthorizedCloseOut` and refuses to land a candidate whose tree is
  not the one the gate validated. A main advance that is code (not bookkeeping)
  still resyncs; a dirty tree, a cancellation, or a stale provenance generation
  cannot resume.
- `GET /api/tasks/:id/integration-job` includes `conflictResolution` when
  provenance exists (CLI/UI parity).

The UI shows the stage as **resolving integration conflict**
(`resolve-conflict` in `PIPELINE_STAGES`) — distinct from new development — and
the task card names the original feature review separately from the pending or
passed resolution review.

**Follow-up messages while in `review`:** `POST /api/tasks/:id/message` moves
the task to `active` first (unless a close-out job is still in-flight), so fixes
can be committed and re-handoffed instead of leaving the task in `review` with a
dirty worktree Move to done will refuse.
- Release cuts (`release.ts`) still pass no deadline of their own — sharing
  this budget helper there is a possible follow-up, deliberately out of scope
  for #0573.

**If a job is still stuck with no terminal state** (the pre-#0573 failure
mode: >23 minutes on the check step with no actionable error): grep
`.repoos/logs/system.log` for `close-out hit its pipeline timeout`, confirm
`closeOut.timeoutMs` in `repoos.toml` has not been set to `0`, and check that
the deadline still reaches `runRemotePreReviewGate` in
`integration-orchestrator.ts`. Otherwise Stop MTD works as before.

## Quick reference: symptom → cause → fix

| Symptom | Likely cause | Fix |
|---|---|---|
| `could not create candidate worktree` | Candidate branch prefix regressed to a dot-prefix | Check `CANDIDATE_BRANCH_PREFIX` in `integration-orchestrator.ts` |
| `could not get main SHA (branch: …; root: …; exit status: …; timedOut: …; stderr: …)` | The resolved local default branch could not be read as a commit, often because refs changed during close-out or the repository is in a broken git state | Check the reported branch and root, then inspect the reported git stderr/status. Restore the branch ref or repair the repository before retrying `POST .../done`. |
| `merge conflict in dist/...` or `merge conflict in work/<id>-*.md` | Should not happen post-`e34485c7` — if it does, `autoResolve` regressed | Check `validateCandidate()`'s `autoResolve` array still includes `dist/` and the task's own path |
| `dist/` dirty on `main` after a plain `bun run build` | Build determinism regressed — a timestamp/random value is back in `dist/.build-info.json` | Check `scripts/copy-assets.mjs`: the marker holds `{ hash, version }` only; `generatedAt` belongs in the gitignored `dist/.build-stamp.json` |
| `merge conflict in <any other file>` | Real source conflict between the feature branch and main | If the conflict is provably-safe and the task already passed review it is resolved in the candidate (see #0692 above); otherwise fix it in the feature branch's own worktree, not the candidate |
| `resolved candidate tree … no longer matches the tree the combined gate validated` | A resolution candidate was rebuilt (drift resync / stray write) after its gate ran | Re-run Move to done so the resolution and its combined gate are rederived (#0692) |
| `check failed: <unhelpful shell preamble>` | Should not happen post-`3fbbd707` — if it does, the tail-line diagnostic or local-CLI-first ordering regressed | Reproduce manually: `cd` into the candidate worktree, run `node dist/cli/index.js check` directly |
| `check failed: <real reason>`, and it reproduces manually in the candidate worktree | The task's actual code has a real bug | Fix it on the feature branch, not the candidate (the candidate is discarded and rebuilt from the branch every retry) |
| API call to `/done` or `/integration-job` returns nothing / times out | Reload churn (see above) | Check `/api/health`, wait, retry — don't assume corruption |
| `Port 7171 is already bound by another repoos serve process (PID N)` and PID N is dead | Stale `.repoos/serve.lock` after a manual kill | See "The `.repoos/serve.lock` trap" above |
| Job failed with `close-out timed out after 6m — …` | The pipeline budget ran out (slow gate, remote queue wait, loaded machine) | Retry Move-to-done, or raise `closeOut.timeoutMs` (Settings → "Close-out timeout"); the task stays `review` with its branch intact (#0573) |
| Job silently disappears / stays `validating` far longer than a normal check run (~2-3 min) | Server reload interrupted the job mid-flight — or, since #0573, budget enforcement regressed (it should terminate at `closeOut.timeoutMs` first) | Retry `POST .../done` — the job will resync from a fresh candidate; if it hangs past the budget, check the timeout wiring |

## Before you conclude something is "broken" — checklist

1. Is `main` itself green? `cd` to the main checkout, run `repoos check`. If this fails,
   that's a real, separate problem — stop and fix it before touching the close-out
   pipeline at all.
2. Does the task's OWN code pass check, in its own feature-branch worktree, run
   manually? If not, the bug is in the task's implementation, not the pipeline.
3. Does it pass in the CANDIDATE worktree (`repoos-worktrees/repoos/integrate/<id>`),
   run manually? If yes but the job still reports `failed`, the bug is in the
   orchestrator's invocation (wrong CLI, wrong cwd, swallowed output) — not in the code
   being validated.
4. Only after 1-3 are ruled out should you suspect the reload-churn interaction or a
   fresh, not-yet-seen bug in `integration-orchestrator.ts` itself.

Do not skip straight to "the pipeline is broken, let me rewrite it" — nearly every
failure this session traced back to one of a small number of specific, fixable causes
above, not a fundamentally broken design.
# Local check slot recovery

Close-out checks use the machine-wide local check slots. A slot records its
holder PID, process start identity, and monotonic heartbeat. If the PID exits
or has been reused, the slot is reclaimed immediately. A live holder becomes
wedged after `localChecks.staleAfterMs`; after
`localChecks.reclaimGraceMs`, managed process groups receive SIGTERM and then
SIGKILL if needed. The Checks page and `repoos checks slots` show slot owners
and queued checks. A wedged managed holder can be released explicitly after
confirming its displayed PID.
