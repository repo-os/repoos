# Architecture

The current-state map of how RepoOS fits together. Unlike the ADRs in
`docs/adr/` (frozen decision records) and the vision (which rarely changes),
this document is living — it should track the system as it actually is today.
If you change the structure and this doc no longer matches, update it in the
same change.

## Shape

RepoOS is a zero-runtime-dependency TypeScript package that runs under Bun (and
under Node >= 20 once built). It is a library with a CLI and a local server on
top, all operating over one idea: the repo's `work/*.md` files are the source
of truth, and everything else is derived.

    files on disk (work/*.md + git)      <- source of truth
            |
       src/core      the engine: parse, index, mutate
            |
       +-- src/cli + src/commands        one-shot commands (repoos ...)
       |
       +-- src/server                    long-lived: API + SSE + watcher + agent runner
            |         \
            |     src/server/agents.ts    spawn agents in git worktrees, stream output
            |
       src/ui-app                        the Vite + Vue 3 web UI, served by the server

## Layers

### UI build generations

The server serves the current Vite shell and content-hashed files from one
`dist/ui` directory. Shell responses replace the build-hash placeholder with
the hash loaded by the server; `/assets/*` never falls through to the SPA
document and returns a real 404 when a hashed file is gone. This atomic
directory model is the local/development deployment contract: rebuilds replace
the directory in place, while an already-open shell detects the health
endpoint's newer hash or a failed lazy import and offers a reload. The UI
remembers the attempted route and only auto-reloads when no editor drafts,
attachments, or active agent/test work are present.

### src/core — the engine

Pure logic, no transport. Everything else calls into this.

- `types.ts` — the shared data model (Task, Status, Agent, AgentOutputEntry,
  RepoIndex, config). The contract every layer agrees on.
- `frontmatter.ts` — dependency-free YAML frontmatter parse/serialize.
  Preserves unknown keys on round-trip (a core promise). The highest-risk
  surface.
- `config.ts` — resolves the repo root and merges `repoos.toml` over defaults.
- `git.ts` — best-effort git facts (branch existence, last commit, worktree
  creation/removal, merge). Degrades silently if git is absent.
- `task.ts` — turns a file's content+path into a normalized Task, and back.
- `indexer.ts` — walks `work/`, builds the sorted RepoIndex, manages the
  derived `.repoos/index.json` cache. `buildIndex` is synchronous (the CLI's
  one-shot commands use it). The server queues `buildIndexDetailedAsync` in
  the dedicated Git child through `live-index.ts`'s `refreshAllAsync`; batched
  ref/worktree facts replace per-task Git queries. The listener does not wait
  for the cold index. See [Server Git worker](server-git-worker.md) for cache
  invalidation, the paged tasks API, and remaining migration/measurement work.
- `repoos.ts` — the createRepoOS() facade: getTasks, getTask, counts,
  updateStatus, updateTask, createTask, reindex. The CLI and server both go
  through this; no business logic lives outside it.
- `detect.ts` — probes PATH for installed coding agents (opencode, Claude Code,
  Qwen Code, Codex, GitHub Copilot CLI, Antigravity CLI, Kiro, Pi, Cursor, and
  Crush) and reports version, availability, auth state, and compatibility.
- `models.ts` — per-CLI model list adapters (e.g. sources `opencode models` and
  `agy models` live for the Agents page dropdown). Each adapter fails soft with
  an `error` reason (binary missing, timed out, not signed in, spawn failed)
  instead of a bare empty list, and `listModelSources` keeps a ~60s per-CLI
  TTL cache that `refresh`/`?refresh=1` bypasses (#0593). Copilot model
  discovery is not stable, so it offers its default and supports per-model
  compatibility probes.
- `build.ts` — build staleness check (hash of `src/` vs `dist/.build-info.json`,
  which holds `{ hash, version }` and is deterministic across rebuilds) plus
  `readBuildStamp()`, the single reader for the build timestamp in the
  gitignored `dist/.build-stamp.json`.
- `storage/` — the seam attachment bytes live behind (#0658). `types.ts` defines
  the minimal `StorageProvider` (put/get/list/remove by `namespace`+`name`);
  `local.ts` is the reference implementation storing under
  `<baseDir>/.attachments/` — exactly today's gitignored directories, just named
  behind the interface; `registry.ts` maps provider ids to factories (local is
  the default and always-available fallback) so a later cloud/Neon backend
  (#0660) plugs in without touching callers. Task-screenshot and input-attachment
  storage/retrieval both go through it; `.attachments` trees stay gitignored and
  are never committed.

### src/cli + src/commands — one-shot commands

Thin shells over the facade. `cli/index.ts` routes argv; each `commands/*.ts`
calls a facade method and prints. `cli/colors.ts` is the terminal styling.
Commands: init, new, new-doc, list, show, note, mv, update, index, gc, status,
check, serve, stop, tunnel, upgrade. `tunnel` is machine-global, not
repo-local — see docs/tunnel-registry.md.

### `repoos status` — the one-screen health snapshot

`repoos status` answers "what is the state of this repo right now?" in one
screen (#0324): the serve process (port, PID, uptime from
`.repoos/serve[-<port>].lock`'s `startedAt`), build freshness (the same
`src/`-hash vs `dist/.build-info.json` check every `repoos` command runs —
printed first and loud when stale, since a stale build is this repo's #1
time-waster), board counts with every `active` task's branch, worktree path
and last activity (a task whose worktree is missing is flagged), worktree
count vs `worktreeWarnThreshold` plus the same candidate / retained / external
breakdown `repoos gc --dry-run` reports (same sweep, so the numbers match by
construction), a one-line tunnel
summary (configured / running / published hostnames), and the main
checkout's git state (branch, clean/dirty, ahead/behind `main`).

It works with the server STOPPED — everything above is read from the
lockfile, the build marker, `work/*.md`, and git directly. When the server IS
up, the picture is enriched best-effort from `/api/health` (running
confirmation, thin-lockfile start time, the **running server's own RepoOS build**
— `serverVersion`/`serverBuildHash`/`serverBuildAt`) and
`/api/tunnel/readiness` (tunnel running state + hostnames); those probes have
tight timeouts and can never make the command hang. On auth-protected servers
the readiness probe 401s (the CLI has no session), and the local computation —
identical to `repoos tunnel status` — is used instead. A lockfile naming a
dead process while the port still answers, or a port answering for a
*different* repo root, is called out explicitly — those are the "wrong port"
traps. A "running" verdict is grounded in the port: a lockfile whose PID was
recycled by an unrelated process (verified against the process's command
line) with nothing listening on the port reports `stopped`.

`repoos status` compares that server build with the CLI's **own** build
(`readBuildMeta()` of the running process) and, when they differ, prints a
banner naming both and the restart command that applies — `repoos service
restart` for a managed OS service, `repoos restart` for a hand-run process
(`managedService`, from the service registry, tells them apart; a hand-run serve
writes a serve lock but never appears there). This is the tuk-private failure
(#0701): a five-day-old server quietly kept serving stale code while nothing
said so. The `build` line always describes *this checkout*, so for a project
repo it reads "no RepoOS build" rather than the misleading "source checkout".

**Machine-wide running servers:** each control-plane `repoos serve` also
registers under `~/.repoos/servers/<port>.json` (atomic, user-only permissions).
A hand-run serve registers whether it was started from the main checkout or a
linked task worktree; only preview children, `--preview-overrides`, ephemeral
port `0` and `REPOOS_NO_REGISTRY=1` are intentionally excluded.
`repoos servers` lists and validates those entries for Hub and scripts; see
[server-registry.md](./server-registry.md). This is not `~/.repoos/services.json`
(managed OS services only).

The serve lock records whether registration was attempted or deliberately
skipped, and `repoos status` reconciles that intent with the registry
(`server.registration`: `registered`, `excluded`, `unregistered`, or
`not-running`). A running server that is missing or intentionally excluded is
called out with its reason, so `status` never implies that `repoos servers` and
tailnet discovery can see an instance they cannot.

`repoos status --json` emits the same snapshot for agents/tooling (stable
shape, covered by test):

```
{ generatedAt, root,
  driver: { expected, registered, name, listeningSince, lastSeen, noDriverListeningWarning },
  server: { lifecycle: "managed"|"unmanaged"|"stopped",
            running, port, pid, host, startedAt, startedAtSource,
            uptimeSeconds, health: "ok"|"foreign"|"unreachable",
            healthRoot, locks,
            registration: "registered"|"excluded"|"unregistered"|"not-running",
            registrationReason,
            version, buildHash, buildAt, managedService,
            buildState: "stale"|"same"|"unknown" },
  cli:    { version, buildHash, buildAt },
  build:  { code, stale, message, version, buildAt },
  board:  { taskCount, counts, active: [{ id, title, branch, worktreePath,
            worktreeMissing, updatedAt, needsInput }] },
  worktrees: { count, managedCount, warnThreshold,
               candidates: [{branch, path, reason, taskId?, taskStatus?,
                             commitsAhead?, dirtyPaths?, ignoredPaths?,
                             changedSourcePaths?}],
               retained: [{branch, path, reason, taskId?, taskStatus?,
                           commitsAhead?, dirtyPaths?, ignoredPaths?,
                           changedSourcePaths?}],
               external: [{branch, path, reason}],
               errors: [string],
               counts: { candidates, retained, external } },
  tunnel: { configured, tunnelName, running, hostnames },
  git:    { branch, clean, dirtyFiles, isMainBranch, ahead, behind } }
```

`server.version`/`buildHash`/`buildAt` are the running server's own build, and
`server.buildState` is that build compared with `cli` — scripts can detect a
stale server without parsing human output.

### src/server — the long-lived process

Adds liveness over the one-shot core. No new business logic.

- `live-index.ts` — holds the index in memory, applies incremental per-file
  updates, emits typed events (task.created / task.updated / task.deleted).
  `refreshAllAsync` lets `server.ts` bind the port before the worker's full
  rebuild finishes. Incremental changes request worker facts without blocking
  HTTP; polled task-list and worktree-GC routes use the index/cache instead of
  requesting a rebuild. The synchronous `refreshAll` remains for legacy
  one-shot/test callers.
  Lifecycle-session loading and dependency validation request metadata only
  (`buildIndex` with `skipGit`), avoiding Git enrichment for those reads.
- Turn completion includes bounded Kiro/Crush session discovery and usage
  capture before publishing agent exit or recording spend. Review completion
  remains in flight until its report and pass counter are stored, including
  adopted turns after reload. Review starts reserve their run before the first
  worker read, so concurrent starts cannot overlap during preparation. Duplicate
  exit notifications share one completion promise; failures release the fence
  and propagate through the completion hook. Automatic close-out callbacks run
  after the completion fence is released.
- `watcher.ts` — native fs.watch over `work/`, debounced; feeds live-index.
- `write.ts` — safe single-task mutation that re-reads immediately before
  writing, so concurrent edits to the same file don't clobber.
- `server.ts` — dependency-free HTTP server (Node/Bun http): the JSON API, the
  SSE stream at `/api/events`, static serving of the UI at `/`, and read-only
  serving of markdown docs for the Context view.
- `agents.ts` — the AgentRunner: spawns coding agents in task worktrees, streams
  output as structured events over SSE, manages session transcripts for resume,
  self-heals board state when the agent exits, and hosts the persistent
  repository-level RepoOS Guide conversation using the same session model. Its
  Antigravity driver consumes the documented `init`/`step_update`/`result` stream,
  preserves CLI-reported conversation and usage metadata, and surfaces
  permission/auth recovery guidance. Its Copilot CLI driver uses JSONL output
  and role-specific tool permissions; Antigravity's blanket permission
  bypass is documented as a security tradeoff in `user-docs/agents.md`.
- `freeform.ts` — parses freeform task description output from the PM agent
  into structured task frontmatter + body.
- `integration-orchestrator.ts` — the live Move-to-done pipeline: merges into
  a candidate worktree, validates, publishes to main, and cleans up.
- `done.ts` — shared release/check helpers and the legacy close-out
  implementation; its `completeTask` path is not the live branch-merge route.
- `branchless-release.ts` — checks main and records release for already-landed
  work with no task branch; it does not merge anything.
- `review.ts` — the review agent: when a task lands in `review` (by any route),
  it instructs the enabled `reviewer` agent to work read-only in the task's
  worktree and commits a short numbered report to
  `work/reports/<id>/review-<pass>.md` for the human signing off (with a local
  cache mirror for the drawer). Advisory: it never edits the repo and never
  moves a task to `done` —
  a task that comes back `done` is put straight back into `review`. After the
  report lands it runs the mechanical verification in `review-verification.ts`
  and clamps a clean verdict to `needs some work` when a check fails — see
  `docs/review-verification.md`.
- `preview.ts` — starts/stops read-only worktree preview servers on dedicated
  ports. On-demand only (`POST /api/tasks/:id/preview`), capped at ONE running
  at a time — starting a new one evicts the last (FIFO). Used to auto-launch
  on a task entering `review` and allow 4 concurrent (#0198); removed once
  startup got fast enough that the wait it existed to avoid stopped mattering
  (#0271) — auto-launching several at once (at boot, or as tasks land in
  review in a burst) was itself a source of CPU contention.
- `reload.ts` — auto-reload: watches the dist hash and swaps in a zero-downtime
  replacement process. A failed handoff backs off (10s, doubling, capped at
  5min) before the next AUTOMATIC retry so a run of failures can't retry every
  ~5s forever — see the #0271 incident this guards against, where that
  thrashing (spawning a full server boot every ~5s, 29 times) took the control
  plane down. `POST /api/server/restart` (a human explicitly asking) bypasses
  the backoff.

### Child stdin writes must not crash the server (#0646)

A child process that exits before draining its stdin — an `ssh` to a remote
validation host that drops or times out, a Codex app-server that dies during
startup — makes the next write to `child.stdin` fail with `EPIPE: broken pipe,
write`. That error surfaces on the child's **stdin stream**, not the child's own
`error` event, so a caller that only attaches `child.on("error")` never sees it
and it becomes an uncaught exception. `registerFatalHandlersOnce` in
`server.ts` then called `process.exit(1)`, taking the whole control plane down
and leaving the serve lock behind. On 2026-10-03/04 the server died this way 12
times; the fatal record had no stack because Bun throws a non-`Error` for the
stream failure, so the origin was unknowable from the log.

Two rules came out of it:

- **Every child stdin write goes through `writeChildStdin`
  (`src/core/child-stdin.ts`)** — never `child.stdin.write()`/`.end()` directly.
  The helper attaches the `error` listener *before* the write, logs the failing
  command at warn, and reports the error to the caller so it can resolve as a
  failed/empty result. `remote-validation.ts` (`runLocalWithStdin`) and
  `models.ts` (Codex app-server) are the two current call sites.
- **A process-level `EPIPE`/`syscall: "write"` does not exit the server.** The
  fatal handler classifies it (`isBenignEpipe`) and logs it at error level with
  the command context, then keeps serving; every other uncaught error keeps the
  log-and-exit behaviour. `describeFatalError` records `origin`, error `name`,
  `code`, `syscall`, `String(err)` and a captured stack (`new Error().stack`)
  for the non-`Error` throws that used to log `stack: undefined`.

### src/ui-app — the web UI

The Vite + Vue 3 SFC application reads from the API on load, subscribes to the
SSE stream, and renders the dashboard / work board / context viewer.
Responsive: sidebar on desktop, bottom tabs on mobile. Vite builds it into
`dist/ui/`.

The sidebar **canary** digit (0–9) is a hidden smoke-test trigger: it creates a
freeform task whose only code change is incrementing the digit in
`.repoos/canary.txt` (tracked via a gitignore exception inside `cacheDir`).
`GET /api/health` reads that file from the managed repo root, not from RepoOS's
own build. `repoos init` seeds the file; older repos get it on first canary
run, committed to `main` before the task is created.

## Data flow

- Read: UI/CLI -> facade (or server's live-index) -> parse `work/*.md` ->
  Task[]. The index cache accelerates this but is never authoritative.
- Write: UI -> PATCH /api/tasks/:id -> safe-write re-reads the file, merges the
  change, writes. Or an agent/human edits the file directly. Either way ->
- Watch: the file change -> watcher -> live-index re-parses that one file ->
  emits an event -> SSE pushes it -> every connected UI updates. No polling.
- Agent: UI/API -> POST /api/tasks/:id/start -> AgentRunner spawns the coding
  agent in the task's git worktree -> stdout/stderr line-buffered into a session
  transcript -> structured JSON events parsed and emitted as SSE `agent.output`
  events -> the UI renders the agent chat tab in real time. Follow-ups via
  POST /api/tasks/:id/message resume the same session.

  Rendering that transcript is a view-layer transform, shared by every chat:
  `toDisplayRows` in `src/ui-app/src/lib/chat-rows.ts` turns a flat
  `AgentOutputEntry[]` into the rows a chat draws — a maximal run of adjacent
  `tool` entries collapses into one expandable row (with success/error counts and
  the run's newest timestamp), adjacent text parts merge, and `step` markers
  are dropped because they carried no content. `<ChatToolCallRow>` draws that
  row. Nothing upstream changes: the stored transcript, the SSE events and the
  export/debugger endpoints still see the original individual entries in order,
  and `step` entries stay in the data model for the consumers that read them
  (report extraction, skill suggestions). Because the grouping happens after
  per-driver normalization and branches on nothing agent-specific, it behaves
  identically for every CLI in `AGENT_CLIS` — see docs/ai-chat-standards.md.
- Guide chat: the app-root launcher -> POST /api/chat/message -> the built-in
  RepoOS Guide agent runs read-only at the repository root with a live task and
  context-document summary. Its streamed transcript uses the same AgentRunner
  and SSE events, so it survives client-side route changes without becoming a task.
- Review: a task reaching `review` -> live-index event -> the review agent is
  instructed to inspect the task's worktree without edits -> its report is
  stored under `.repoos/` and served by GET /api/tasks/:id/review -> the drawer
  shows it beside "Move to done", which stays the human's call.
- Release: after the review-to-done flow merges a task and its post-merge checks
  pass, it appends a `released` entry to that task's Activity log. The Control
  page derives its persistent feature-release timeline from those entries;
  ordinary status edits and failed close-outs never create releases.

This convergence — API edits, raw file edits, and agent output all producing
the same event stream — is the architectural payoff: agents participate by
editing files, needing to know nothing about RepoOS itself.

## Driver permissions: every engineer must be able to run the gate

Each coding-agent CLI grants tool permissions differently (a bypass flag, an
allowlist, an OS sandbox), and with no human to answer prompts, a command the
launch doesn't cover is simply refused. The agent then can't pass `repoos
check`, never emits the handoff signal, and the task stalls with an error that
looks unrelated. This happened three times on 2026-09-18: Codex's sandbox
blocked localhost binds (#0406), Copilot's narrow allowlist omitted commands
needed by the task (#0412), and Qwen was launched without approvals turned off.

Managed Codex engineering turns now bypass approvals and the OS sandbox, like
the other unattended drivers. This also avoids macOS WebKit aborting during app
registration inside workspace-write. The worktree is a Git isolation mechanism,
not a security boundary; commands have the user's normal host access. Advisory
Codex roles retain their existing permissions. This is an explicit exception to
ADR-0005: normal agent-driven browser testing needs host application services,
and the current runner has no narrow server-owned browser-check request. See
`user-docs/agents.md` for the permission tradeoff.

Two guards now exist, both in `src/server/agents.ts`:

- `engineerPermissionGaps(cli, args)` declares each driver's permission model
  and reports what its launch can't run from `ENGINEER_REQUIRED_COMMANDS`
  (`repoos`, `bun`, `bunx`, `git`). `driver-permissions.test.ts` checks every
  CLI in `AGENT_CLIS`, start and resume. A new driver without a declared
  model fails that test — add its case when you add the driver.
- `detectPermissionDenial(engine, line)` recognizes a denial in live output and
  records a plain-language transcript note. The task's needs-input detail then
  says "permission problem, not a code failure" instead of a generic error.

## GitHub Copilot CLI driver

RepoOS runs GitHub Copilot CLI (`npm i -g @github/copilot`) in a task worktree
with `-p`, `--output-format json`, `--no-ask-user`, and
`--yolo`. A headless run cannot answer approval prompts, and a static command
allowlist cannot cover a real project's test/build commands. Its JSONL transcript captures assistant text, tool
activity, errors, and the final `sessionId`; follow-up task-chat prompts use
that id with `--resume=<session-id>`. It does not use `--continue`, which could
resume a different task's most recent session.

Every Copilot invocation receives `--yolo` (all tools, paths and URLs), including
task PM chat, one-shot authoring, reviews, Debugger, and RepoOS Guide.
`--allow-all-tools` alone was not enough: path verification still denied the
reviewer's built-in `rg` tool on a worktree path (#0625), failing the review.
Their prompts still define the intended scope, but tool approval is not a
read-only boundary: Copilot can run commands with the user's normal access.
Copilot's live model listing is not yet a stable CLI interface, so the Agents page
lists Auto tiers plus verified named `--model` ids from `src/core/copilot-models.ts`
(cataloged with `copilot --model` probes, CLI 1.0.109+). `default` means
`Auto · Balance` (RepoOS's economical Auto default); Balance and Intelligence pass
`--model auto --auto-tier <tier>`. The persisted id `copilot-auto-efficiency` is a
legacy alias that maps to Balance. Named models (for example `gpt-6-luna`,
`claude-haiku-5.5`) pass `--model <id>` with a pinned economical `--reasoning-effort`
(`low` by default); per-model reasoning levels and failure text live in
`copilot-models.ts`. Auto tiers do not accept `--reasoning-effort`. Some accounts
no longer accept the CLI `efficiency` tier GitHub once documented. Valid tier ids
are account-specific; when the CLI rejects a tier it may suggest replacements in
the error text rather than listing a fixed catalog.

## Cursor Agent CLI driver

RepoOS runs the Cursor Agent CLI under its explicit `cursor-agent` binary
(`curl https://cursor.com/install -fsS | bash`) — never a bare `agent`, which
can collide with another tool on `PATH`. It launches in a task worktree with
`-p --output-format stream-json`, plus `--trust` and `--force`. Both flags are
load-bearing: stdin is ignored, so without `--trust` Cursor blocks on a
workspace-trust prompt and without `--force` it blocks on tool approval — either
one hangs the turn forever. The blast radius is the task's own worktree; RepoOS
never launches this driver in the main checkout.

`parseCursorEvent` reads the stream defensively: `system/init` carries the
`session_id` and model, `assistant` events nest text under `message.content[]`,
`tool_call`/`started` and `tool_call`/`completed` are paired by `call_id` into a
single tool card, `error` and a failed terminal `result` surface as sys lines,
and unknown future event types are swallowed rather than dumped as raw JSON.
Follow-up turns resume the EXACT captured session id with `--resume <id>`; when
no id is known it starts a fresh turn rather than using `--continue` (which
could attach a different task's most recent session). Recognizable stderr
failures (auth, permission, stale CLI) are mapped to an actionable hint once per
session. Models come from `cursor-agent --list-models`; `default` omits
`--model` and lets Cursor choose.

## Antigravity CLI driver

The Antigravity integration invokes only the official `agy` executable. Task
turns use `agy -p <mission> --output-format stream-json
--dangerously-skip-permissions` from the task's linked worktree. Its protocol is
distinct from Gemini/Claude/Cursor: `init`, `step_update`, and terminal `result`
events are parsed by the dedicated Antigravity parser. `conversation_id` is
captured and passed back as `--conversation <id>` for exact follow-ups; when it
is absent, RepoOS labels the next turn as fresh rather than guessing with a
most-recent-session flag.

Antigravity's headless default soft-denies shell commands because no approval
prompt can be answered by RepoOS. The explicit permission bypass keeps ordinary
worktree edits and permitted checks from hanging, but it is intentionally
documented as a blanket bypass: Antigravity may approve commands outside the
worktree. RepoOS still owns the worktree, task lifecycle, checks, review,
handoff, and merge boundary, and never runs the permission-bypassing driver in
the main checkout: `AgentRunner.spawnOrQueue` refuses any `agy` turn whose cwd is
`config.root` (task turns and board-level chats alike), and `runPrompt` refuses
a bypassing one-shot (e.g. the CTO's `reviewCommand`) outside a linked worktree.
Read-only one-shots — model tests, PM authoring — run `agy` without the bypass
and may use the main checkout, like every other CLI.

## The three runtime states (don't conflate them)

- Truth — the markdown files + git. Survives everything.
- Derived — `.repoos/index.json`, the in-memory index. Disposable, rebuilt from
  truth at any time.
- Ephemeral — SSE connections, live logs. Never touches disk.

## Invariants

- The facade (core/repoos.ts) is the only place that mutates task files.
- Status is a frontmatter field; files never move (see ADR-0002).
- Zero runtime dependencies. Dev deps only.
- The server adds transport, not logic — anything reusable belongs in core.
- Every string handed to an agent CLI is NUL-sanitized at the spawn boundary
  (`core/spawn-args.ts`, #0889). Prompts are assembled from agent output, task
  bodies, logs and paths; a NUL byte there must never make `spawn` throw and
  kill a start or a crash recovery.

## Build and layout notes

`bun run build` runs tsc, builds `src/ui-app/` with Vite into `dist/ui/`, and
finally writes the build markers (`scripts/copy-assets.mjs`). The marker is
written **last** on purpose: it is what staleness compares against, so a failed
tsc or Vite pass must not leave it claiming the current `src/` is fresh while
`dist/` is half-built. It is staleness-aware by default (#0377): the
`build` script is `scripts/build.mjs`, which reuses `checkBuildForRoot`
(src/core/build.ts) and skips the whole pipeline when `src/` is unchanged since
`dist/.build-info.json` was written (a full rebuild is ~5–9s; the skip is
~0.1s). Force one with `--force` or `REPOOS_FORCE_BUILD=1`; the raw pipeline is
`build:raw`. The marker hashes only `src/`, so a `scripts/`, `package.json`,
`tsconfig.json` or `bun.lock` edit does not by itself trigger a rebuild — use
`--force` for those. The published package ships prebuilt `dist/`, so users never
compile. NodeNext modules mean `.ts` source uses `.js` import specifiers
— intentional, not a bug.

## Runtime: Node or Bun

The package has zero runtime dependencies and `src/core/db.ts` already targets
`bun:sqlite` OR `node:sqlite`, so the whole thing runs unchanged on either
runtime. Bun boots ~2-3x faster, holds less memory, and runs the test suite
~5x faster with no swap-thrash flake — a clear win, so it's the **default when
`bun` is on PATH**.

Every `repoos` command re-execs under Bun on startup (as of 2026-09-15; before
that, only `serve` did):

| `REPOOS_RUNTIME` | behavior |
| --- | --- |
| unset / `auto` | Bun if on PATH, else Node, silently (default) |
| `bun` | require Bun; prints one line + stays on Node if missing |
| `node` | always Node (the opt-out) |

`REPOOS_BUN_PATH` overrides the PATH lookup. The switch is a true `execve`
(same PID, no wrapper) on Node ≥ 22.15 / POSIX, and a signal-relaying child
process elsewhere. `src/core/runtime.ts` guards against re-exec loops with
`REPOOS_RUNTIME_REEXEC=1`, which the Bun process deletes as soon as it starts,
so a `repoos` command an agent runs from inside the server still makes its own
switch instead of inheriting the flag and staying on Node. Everything the
server spawns via `process.execPath` (reload replacements, preview children,
`repoos check`) inherits the same runtime.

After the runtime switch, the CLI checks its linked build marker against
`src/` (#0549). If stale, it runs `bun run build` in the package root and
re-execs the original command with the same arguments. `REPOOS_STALENESS_REEXEC=1`
limits this to one attempt and is cleared in the restarted process so it does
not affect commands launched later. A failed build or unchanged stale marker
still reaches the normal staleness warning or `repoos check` failure. Published
packages and source-mode runs skip this bootstrap.

The switch used to be `serve`-only, on the theory that short commands would
pay for a second process start for no benefit. Measured on 2026-09-15 (Node
24.21, Bun 1.3.14), that was backwards: `repoos list` takes ~656 ms on Node,
~344 ms on Node-then-Bun, and ~253 ms launched directly on Bun, so even with
the extra hop every command is roughly twice as fast. Launchers that can start
Bun directly skip the hop: the `repoos` launcher that `install.sh` writes (and
`repoos upgrade` regenerates) execs Bun when it's on PATH, the `justfile` uses
`bun`, and `bunfig.toml`'s `[run] bun = true` makes `bun run <script>` run
`node …` commands and Node-shebang tools (`tsc`, `vue-tsc`, `vite`, `vitest`)
on Bun. `npm run <script>` still uses Node, the fallback for machines without
Bun.

What changes when the build runs on Bun (checked 2026-09-15): the compiled
server and CLI in `dist/` are byte-identical, and each runtime's build is
deterministic on its own. The UI bundle's chunk hashes do change, because
Vite builds its lazy-load preload helper from `preload.toString()`, and Bun's
`Function.prototype.toString()` returns Bun's re-transpiled source (helper
functions become function expressions and move above the constants). The
shipped helper was compared in full: same CSP-nonce handling, same
existing-`<link>` check, same `import.meta.url` use, just reordered. If a
future Vite or Bun upgrade makes that helper differ in substance, that is a
reason to run `vite build` on Node, so re-check it when either is upgraded.

**Process-relative clocks differ between the runtimes (#1032).**
`process.hrtime.bigint()` is system uptime under Node but relative to process
start under Bun (a fresh `bun -e 'console.log(process.hrtime.bigint())'` prints
a few milliseconds, not hours). A monotonic reading is therefore only
comparable inside the process that produced it. Never persist one and subtract
it in another process: cross-process ages use the wall clock (or file mtime),
and a persisted record may keep a monotonic value only as a same-process
shortcut alongside the wall clock and the writer's PID. `cross-process-slots.ts`
follows this rule for `.heartbeat.json` / `.started.json`; the watchdog and the
stale-slot reclaim read their `wallMs`, never their `monotonicMs` from another
PID. Audit any new persisted monotonic field against the same rule.

`repoos check`'s vitest step also runs under Bun — `preferBunForDevTasks()`
(→ `bun run --bun test`) is true when the repo is Bun-native (has `bun.lock`)
and not pinned to Node, so RepoOS's own check is fast while a managed repo
whose test script expects Node is left alone.

**`scripts/run-tests.mjs` (`bun run test`) self-re-execs onto Bun too, as of
2026-09-05.** Before that fix, `package.json`'s `"test"` script was literally
`node scripts/run-tests.mjs` — so a bare `bun run test` (what AGENTS.md
documents, and what a human types) silently ran the ENTIRE suite under Node,
and only `bun run --bun test` (what `repoos check` uses internally) actually
got Bun. Same command text, two different runtimes, depending on a flag
nothing but `check.ts` remembered to pass. That split surfaced as a real bug,
not just an inconsistency: `boot-timing.test.ts`'s fixture behaves
differently enough between the two runtimes (Bun's much faster subprocess
spawning can flip which of two concurrent async operations finishes first —
see that file's header and #0330) that a test fix verified under one runtime
failed deterministically under the other. `run-tests.mjs` now re-execs itself
onto Bun whenever it's resolvable and `REPOOS_RUNTIME` isn't `node`, mirroring
`reexecUnderBunIfRequested()` above (duplicated inline, not imported —
this file runs directly via `node`, with no TypeScript loader available). So
`bun run test`, `npm run test`, `node scripts/run-tests.mjs`, and
`bun run --bun test` all converge on the same runtime now. `just test` /
`just test-node` still pick the runtime explicitly for local iteration.
`just test-node` runs `REPOOS_RUNTIME=node node scripts/run-tests.mjs`
directly: `bunfig.toml` aliases `node` to Bun inside `bun run`, so going
through `bun run test` can no longer reach Node at all.

Converging the runtimes removed the *symptom* of that split, not its cause
(#0330). The assertion that flipped was a race between the background index
build and the ~23 `await`s `startServer` performs before it calls `listen()`,
and the winner depended on machine and runtime speed — under Bun the build
finished in ~1s and the listener bound second, so the "listener first" state
check could never hold. No wall-clock tolerance fixes that: the quantity being
compared was never a duration, it was an ordering, and a runtime that shifts
the two operations relative to each other breaks any threshold built on it.

The fix is a test-only seam rather than a reordering of production code.
`ServeOptions.indexBuildGate` is forwarded to
`LiveIndex.refreshAllAsync({ indexBuildGate })`, which awaits it after the
build has finished and immediately before swapping the result into the index.
`boot-timing.test.ts` holds that gate open, so the build is parked at a
"built but not published" point: the build provably completed all its git work
and reached its final swap step, so a listener that bound while the gate was
shut provably did not wait for that build — a consequence of two facts rather
than a timing observation. Option 2 from that task — restructuring `startServer`
to call `listen()` with zero intervening `await`s — was not taken: the ordering
it would have made structural is already provable, and it would have moved real
setup (auth config, route wiring, port resolution) across the point where the
port opens, for a guarantee no consumer needed.

It is worth being precise about what the gate does *not* buy, because the
obvious reading is wrong. It does not make "the index is empty when the
listener binds" checkable. `WorkWatcher` runs its own 5s `reconcile()` poll
that calls `applyFileChange` for every task file it has not yet tracked, and
that populates the same `byId` map the gated build would have — so the count at
bind time is 0 or the full board depending on which of two unrelated producers
won. Measured on the same code: 20 on every Node run, 0 on every Bun run. The
state-based formulation of this assertion had been tried and reverted before,
and this is why it could not simply be revived: it looks like the same
guaranteance in state form, but state probes and ordering probes are not
interchangeable, and only the latter is deterministic here. The general rule:
when a test's verdict depends on which of two concurrent operations wins,
inject a synchronisation point rather than tuning a threshold — and check that
the thing you are about to measure is fed by only one of the racing writers.
