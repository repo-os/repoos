# Driver notes — lessons from running the board

An append-only log for whoever is driving this board — the CTO, a human, or an
external agent session rotating in. Append a dated entry when you hit something
that would cost the next driver time; do not keep it in private memory
(see `AGENTS.md`, "Where project knowledge goes: the repo, not your harness").

Start a shift by reading `repoos driver brief` (or the UI's attention feed) and
this file. The brief is generated from live state; this file is the part that
cannot be — the judgement calls and the sharp edges.

## Format

```
## YYYY-MM-DD — <one-line summary>

What happened, what I did, and what RepoOS could do better — with the evidence
(task id, command, error text, numbers). Triage anything durable into a task.
```

## Entries

## STANDING ORDER FROM NICK (2026-12-09) — hand-fix easy, safe findings early

A driving agent may hand-fix a task's worktree after **3 review rounds**, or as
soon as no round has come back green, when the fix is **easy and safe**: small,
in the task's own scope, no schema/parser/security change, and a failing
`repoos check --changed main` would catch a mistake. (Hard or risky fixes keep
the older limit: hand-finish by round 4–5.) Typical case: the reviewer finds a
new instance of one bug class each round (#1313: cancel state checked at ten
call sites) — collapse it into a single predicate yourself instead of sending
it back. Procedure: move the task to active first, edit by absolute worktree
path, run the scoped check, commit on the task branch, `repoos mv <id> review`,
and tell Nick what you changed. Never push or merge by hand; landing still goes
through Move to done.

## STANDING ORDER FROM NICK (2026-11-17) — read this first, every agent, every harness

This applies to ANY agent driving this board (Claude Code, Codex, Cursor, Muse,
Grok, or anything else), not just one tool. Nick has repeated it several times;
do not make him say it again.

1. **Keep 3 engineers running at all times.** `repoos list` should show 3 tasks
   `active` with a live engineer. The moment a task lands, goes to review, is
   stopped or crashes, start another one in the same check-in.
2. **Never sit idle because "nothing obvious is next".** If there is no
   complete-spec candidate, create work: file and start a task to fix something
   broken, test the app on desktop web and on mobile widths (and the native Hub
   apps) and fix what you find, or take the next complete-spec inbox task. Ask
   Nick only if you are genuinely unsure, and keep working meanwhile.
3. **Fix broken things now.** If a task is stuck, a check is flaky, an agent is
   failing, or an app is broken, fix or file-and-start it. Change the engineer
   (`repoos override <id> --cli <cli> --model <model>`, allowlisted pairs only)
   when the current one fails. Do not wait for Nick.
4. Still never: cut a release or run `repoos done` without Nick's say-so
   (he has said "click Move to done on any task with a green review"), commit
   to main outside the AGENTS.md exceptions, start #1055 (on hold) or #1124
   (his call), or work around the pressure guard.


## 2026-10-07 — the brief replaces the hand-written handoff

Nine of the planks in the 2026-10-06/07 overnight run were routine, rule-shaped
work that a spec can carry: poll state, verify a green review, serialize merges,
restart dead engineers, retry hung close-outs, and write the handoff note. This
task (#0731, story #0009) turns the handoff note into `repoos driver brief`,
generated from live state, so a new driver starts from the board's actual
condition rather than a document that went stale before it was read.

Lesson worth keeping: a handoff doc is a *cache of live state*, and it is always
wrong by the time it is read. Generate it instead of writing it.

## 2026-10-20 — reviews, messages and handoffs race

On 2026-10-20, four tasks (#0843, #0854, #0860, #0861) took about 49 of that
day's 68 review passes. Three failure shapes repeated:

- **A queued message does not reach the engineer before its handoff.**
  `repoos message` is delivered only at a turn boundary. On #0854 pass 8 the
  review read work from before the fix message; on #0860 codex crashed after the
  message and a handoff was auto-requested on the unmerged branch. Send the
  message *before* starting an idle engineer, say "do not hand off until … and
  `repoos check` passes", and check `message_delivered` in the task file.
  `--now` interrupts the running turn and logs "agent exited with an error" —
  reserve it for an engineer that is stuck and unread.
- **Reviews chain on an unchanged tree.** #0861 passes 2–9 ran over ~45 minutes
  with no engineer working, all on the same finding, and `repoos message` was
  refused while each review ran. Until fixed by #0865, wait for the task to come
  back to `active` before messaging, and do not re-trigger `repoos review again`
  without reading the latest verdict.
- **Whack-a-mole.** #0843 went past 22 review passes, #0854 past 15 and #0861
  through 13, each finding one more instance of the same class. When messaging
  an engineer, send ONE complete list that names the class and asks for an
  audit plus table-driven tests, not the single instance. Until fixed by #0872,
  the reviewer prompt does not ask for the whole class by itself.

Stale evidence only ("STALE-EVIDENCE-ONLY") is cheaper than a fix: `repoos
verify <id>` then `repoos review again <id>`. #0861 (landed 2026-10-20) stops
`work/`-only commits from making evidence stale; read the verdict before
re-running anyway.

## 2026-10-20 — phantom runners and crashed engineers need different repairs

**Phantom runner.** `repoos start <id>` says "Task #<id> is already running"
while no process exists, and the task sits `active` with no commits or activity
for 10+ minutes. The watchdog and the CTO's `restart-stalled-agent` do nothing
because the runner table says the engineer is alive; `repoos pause` plus
`start --fresh` often still fails. Repair with `repoos mv <id> ready` then
`repoos start <id>`. Seen on #0843, #0854, #0860 and #0861. The CTO nudge
("completion reminder after 5m") does not mean the engineer is dead — check for
a live process or a long gate first. Until fixed by #0863.

**Crashed engineer.** "agent exited with an error (codex) · Reading additional
input from stdin" was followed by an automatic handoff request on an unfinished
branch, and the `needs_input` flag stayed stale after the engineer resumed. The
CTO only restarts the same agent and model. Clear the flag (`repoos update <id>
--needs-input false`), switch to an allowed pair (`repoos override <id> --cli
opencode --model opencode-go/deepseek-v4.1-flash`, after `repoos override
--help`), resend the FULL context (a fresh engineer has none), then `repoos
start <id>`. Until fixed by #0869.

## 2026-10-20 — run the landing pre-checks as their own step, not inside `repoos done`

#0860 had a "good to go" on a HEAD that still conflicted with main in
`src/core/types.ts`; the conflict only surfaced when `repoos done` refused. A
review can stay green on an unchanged commit while the branch never merged, so a
verdict is not a landing check. Check separately: the review lock sha equals the
worktree HEAD (a missing lock is only a warning), the worktree is clean, `git
merge-tree --write-tree main <branch>` conflicts only in this task's own
`work/<id>-*.md`, and the branch diff contains no `repoos.toml` and no other
tasks' files. `repoos mv <id> done` is not a landing path — see AGENTS.md,
"Review and sign-off". `repoos landable <id>` runs the same checklist read-only;
use it from the moment it is available. Until fixed by #0867.

## 2026-10-20 — the machine thrashes mostly on non-RepoOS processes

This 24 GB laptop hit load 90–500 with swap full and the memory compressor above
10 GB. Load average is inflated by threads waiting on swap, so it is a poor
signal on its own: `top -l 1 -n 0` (CPU idle %) and `sysctl vm.swapusage` say
more, and `ps -axo pid,etime,%cpu,rss,command | sort -k3 -rn | head` names the
consumers. On 2026-10-19/20 the top consumers were Chrome helpers at 80–120% CPU,
the Claude desktop app, WindowServer, and a second RepoOS project (LightingAI)
with three active engineers on the same machine. Quitting Chrome dropped load
from 92 to 3 once. Let RepoOS's `pressureGuard` hold new starts — read
`repoos stats` or the task queue marker instead of inventing swap or load
floors; ask Nick to close other apps rather than restarting the server.
Superseded for start gating by #0871 / #0940 (pressure guard + agent guidance).

## 2026-10-20 — ask before deleting unknown untracked files on main

An untracked `repoos/.repoos/checks.db*` in the main checkout blocked two green
tasks for ~2 hours ("main has 3 uncommitted files") because no one was
authorized to delete it. It held four pre-review check runs whose worktree was a
LightingAI worktree — a cross-project cache write, not RepoOS's own state. Ask
once, early, with the evidence (path, what wrote it, which tasks are blocked),
then act on the answer. Never delete or commit a file on main on a guess. Until
fixed by #0870 (check-store root and nested `.repoos/` gitignore).

## 2026-10-20 — a declared shot on the wrong target burns review rounds

#0860's Settings shot resolved to the Docs site target and failed with
"'text/html' is not a valid JavaScript MIME type"; #0861's `drawer:shotEvidence`
shot was captured on the Docs site / the board instead of a task drawer, so the
reviewer reported an evidence gap pass after pass. Declare an explicit app
target and a route that really serves the screen (`/work?task=9999&tab=changes`
for a drawer), then open the PNG and check it shows the change. AGENTS.md's
shot-hygiene rules apply. Until fixed by #0866, a wrong target is caught only
when the capture fails.

## 2026-10-21 — re-read live state before every action; memory and loop prompts are hints

An overnight loop prompt still said story #0011's chain had not started, and a
driver acted on it: it moved already-landed #0879 from done back to ready and
started an engineer on it, after the whole chain (#0879–#0884) had merged to
main hours earlier. It was only repaired later, by a status-only `mv` to done
that the human authorized.

The failure was not the prompt, it was acting on remembered or summarized state.
Before ANY action on a task (start, restart, message, override, mv, review,
land), re-read it live: `repoos list`, `repoos landable <id>`, and for "not
started" claims `git log main --grep <id>` or the merge history. Handoff docs,
loop prompts, compaction summaries and your own earlier output are hints, never
facts. A task found done or already merged is never reopened; report it.

## 2026-10-21 — macOS spent half of every git-heavy run re-validating ad-hoc-signed git

Tests and gates on the laptop were ~2x slower than their CPU work explained.
`syspolicyd` used +11 s of CPU during a 19 s, 6-test run (idle: +0.1 s) and
`trustd` +3 s. Plain launches of `git`, `bun` or `/bin/echo` (300 each) cost
~0, so the trigger is more specific than "unsigned binary". Putting Apple's
`/usr/bin/git` ahead of Homebrew's on `PATH` took 289 tests from 166 s / 154 s
to 73 s / 87 s. The "Developer Tools" exemption for the terminal made no
difference. Fix: `preferAppleGit()` in `src/core/runtime.ts` (called from
`src/cli/index.ts`), opt out with `REPOOS_PREFER_APPLE_GIT=0`. Diagnose with
`log stream --predicate 'process == "syspolicyd"'` while a test runs; a flood of
`SecTrustEvaluate`/`SecKeyVerifySignature` lines is the signature. The
remaining +5 s `syspolicyd` per run is still unexplained (bun/node suspected).
Do not benchmark with `git --version`: it is cheap and does not reproduce the
signature-validation cost. Measure real git commands during the workload.

## 2026-10-28 — "running" is not progress: check every wait for movement

Twice in one day a task sat for 25+ minutes while the driver assumed it was
working. #0970's handoff check ran at 0% CPU with no children: the check runs
the task branch's own `dist/`, and that branch predated the macOS pressure-guard
hotfix, so its local guard silently waited for the compressor to drop below
8 GB. #0972 would have done the same. Earlier the same day the git worker's
full `work/` history walk took 2–5 minutes (stale commit-graph), every short
git call queued behind it timed out, and the server crash-looped at boot.

Rules for the driver:
- A watcher must check for **movement**, not just a status. Every 5–10 minutes,
  for each running check or engineer, confirm at least one of: a new session
  line, `check_runs.steps_done` / `tests_done` rising, or real CPU on the check
  process and its children. No movement for 10 minutes means investigate now:
  `ps -o etime,%cpu`, `pgrep -P <pid>`, `sample <pid> 2` (an idle `kevent64`
  loop with no children is a wait, not work), `repoos checks slots`,
  `repoos stats`.
- After any hotfix on main that changes how checks, guards or git run, merge
  main into every active task branch and rebuild before its next check. A task
  check runs the branch's code, not main's.
- When `git log -- work` or the board is slow, time it directly and check the
  commit-graph (`ls -la .git/objects/info/commit-graphs/`); rebuild with
  `git commit-graph write --reachable --changed-paths`. #0974 automates this.
- Silent waits are bugs. A check held by the pressure guard, a slot or a queue
  must say so on the task card; #0974 tracks surfacing it.

## 2026-10-28 — pace Codex across its 5-hour window; read the real usage numbers

Codex has two limits: a 5-hour window and a weekly one, shared by every model
on the account (Sol and Luna run out together). Three Sol engineers used a whole
5-hour window in about 35 minutes (11:43Z start, limit hit 12:17Z), then every
Codex task sat idle for 4.5 hours. One full window cost about 16% of the weekly
limit.

The live numbers are in Codex's own session logs:
`~/.codex/sessions/**/*.jsonl` carry `"primary"` (5-hour, `window_minutes: 300`)
and `"secondary"` (weekly, `10080`) objects with `used_percent` and
`resets_at` (Unix seconds). Read the newest one before choosing how many Codex
engineers to run and on which model.

Rules:
- Pace to the window: by minute M of 300, use about M/3 percent. Over pace,
  drop to one engineer on the cheaper model; under pace with weekly headroom,
  add an engineer or move one machinery task to the stronger model.
- Default to the cheaper model (Luna) so a window lasts its full 5 hours; keep
  the stronger model for one task at a time that needs it.
- When a weekly limit is about to reset with headroom left, run more Codex
  engineers in its last windows: unused weekly allowance is lost.

## 2026-10-28 — a src/ commit on main can start a build storm

Every `repoos` command rebuilds a stale `dist/` before it runs. After a hotfix
commit changed `src/` on main, several commands started at once (a driver
watcher polling `repoos show` every minute, engineers' `repoos` calls, driver
messages) and each began its own full `tsc` + Vite build. Load average hit 320
and the server stopped answering health checks for minutes. Rules: run
`bun run build` in the main checkout immediately after committing `src/`
changes there, before any other `repoos` command; and poll task state from the
files (`work/<id>-*.md`, `.repoos/sessions/<id>.json`, `.repoos/checks.db`), not
by looping the CLI. #0974 tracks a build lock so concurrent CLIs share one
build.

## 2026-10-29 — a Codex resume can fail when a fresh start works

After a Codex usage-limit reset, restarting #0966 and #0976 with a plain
`repoos start` resumed their old Codex sessions, and every attempt failed with
`error: workspace routing discovery failed` after five reconnects. Codex itself
was fine (`codex exec "Reply with OK only."` answered). `repoos start <id>
--fresh` started a new session and both engineers worked at once. When an
engineer's first lines are Codex connection errors on resume, restart it with
`--fresh` before anything else. Separately: pinning a model with
`repoos override` stops crash recovery from switching engines, so a usage-limit
crash loop on a pinned task just stops (3/3 crashes) until a driver acts.

## 2026-11-20 — queue every green close-out at once; don't wait between them

Best practice: once the human has approved a set of tasks, queue each one that
`repoos landable <id>` reports as ready to merge, back to back with
`repoos done <id>`. Don't wait for one close-out to finish before queueing the
next. Each task becomes its own integration job, and the queue runs them in
order. Observed: six close-outs queued together showed `queuePosition` 0..5 and
ran in order. The machine's load, not click timing, sets the pace. A failed job
drops out of the queue and the others keep going: fix it on the branch or retry
it, then queue it again. The full procedure is in
[Queueing several close-outs](close-out-pipeline.md#queueing-several-close-outs).


### Driver wake-up watch

A watch registers the listening driver; use `--as "name"` to identify the
session. The latest registration replaces the previous one. While watch runs it
renews its lease; it unregisters on exit, and a missed heartbeat expires after
90 seconds. `repoos driver register --as "name"` registers explicitly and
`repoos driver unregister` clears the current registration. The listening lease
expires without heartbeats, while an optional wake method remains configured
until explicit unregister. Registration is advisory.

`repoos watch --needs-driver` subscribes to board changes and prints actionable
items already waiting at startup and when new ones arise: landable reviews,
crashed engineers, active or review work whose engineer is waiting on input,
failed close-outs (including timeouts), and eligible ready work when nothing is
running. A live but quiet engineer is not reported; the watchdog handles it and
escalates if it cannot. It reconciles against the
driver brief and the landability check; ordinary progress and repeated events do
not produce output. A resolved item can be reported again if it recurs.
Use `--once` to exit after the first batch, `--json` for one JSON object per
line, and `--task <id>` to restrict output. Re-read live board state before
taking action.

An explicit registration may include `--wake "codex-thread:<id>"` to deliver a
turn through the local Codex app-server control socket, or
`--wake "claude-rc:<session>"` to post to the Claude Code session's local
cross-session inbox. Run that registration command inside the target Claude
session so its inbox socket and token are available to RepoOS. They are stored
in the gitignored `.repoos/` registration file with owner-only file permissions.
The session must be on the same machine as the RepoOS server.
Alternatively, use
`--wake "command:<shell>"` to call an installed bridge. The shell receives the
batch through `REPOOS_DRIVER_WAKE`. Codex reconnects for each batch and leaves events
queued while its thread has an in-progress turn or the socket is unavailable.
The message tells the chat driver not to start its own watch. Claude remote
control inboxes are reconnected for each delivery. RepoOS checks the session
registry and waits while the Claude session is busy; it keeps the batch queued
until the inbox reports delivery. After Claude Code `/clear` or a session
restart changes the inbox, register again from inside that session. Delivery
failures keep the batch queued for retry.

## 2026-12-28 — Grok Build Project driver

Save a dedicated API key with `repoos driver wake-key grok-build`, then
register the Project coordinator with
`repoos driver register --as grok-build-project --wake grok-build:bc-<uuid>`.
The key must have Run agents permission. RepoOS verifies the Project and
coordinator before storing the wake target. After a busy response it treats
agent status `ACTIVE` or `IDLE` as steerable. Clearing the Grok key disables
only a registered `grok-build:` wake; replacing that wake with `command:`,
`codex-thread:` or `claude-rc:` still delivers. See [API keys](api-keys.md) for
key scope, expiry and retry behavior.
