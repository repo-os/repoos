# RepoOS

**The repo is the operating system. Your AI dev team, living in your repo, for CTOs and builders.**

RepoOS is a lightweight, repo-native way to track work that lives as markdown
files inside your repo. Tasks, specs, bugs, and feature requests are plain
`.md` files with YAML frontmatter — versioned in git, readable by humans, and
designed to be consumed directly by AI coding agents.

It is **not** a Jira/Linear replacement bolted onto your repo. It is the
connective tissue for an AI-native workflow: humans define and review work,
agents read the same files as full context and execute against the repo.
RepoOS directly spawns and manages coding agents in isolated worktrees,
streams their output, and leaves merge decisions with humans.

```
the repo  ──▶  source of truth (markdown + git)
   │
   ├─ work/*.md      tasks, specs, bugs  (status lives in frontmatter)
   ├─ docs/          architecture, ADRs, AGENTS.md
   └─ .repoos/       derived index cache (gitignored, disposable)
```

## Built with RepoOS

<!-- projects:start -->
- [DivotBar](https://divotbar.app) — An open-source Mac status bar designed around the camera notch. (macOS, open source)
- [Tiao](https://tiao.jachowski.fyi) — An Android app for frequent travellers: currencies, time zones, sunrise and local info when you land. (Android, travel utility)
- [Neung](https://neung.jachowski.fyi) — One person, one button: a tiny, private Android app for calling the person you call most. (Android, personal utility)
- [Laisen](https://laisen.jachowski.fyi) — A Thai-first Android app for preparing, signing and tracking business documents. (Android, Thai-first business software)
- [JaiNotes](https://jainotes.jachowski.fyi) — A native, local-first notes app that works offline. (native, local-first / offline)
- [WifiPic](https://wifipic.jachowski.fyi) — An Android app: photograph a Wi-Fi sign, check the details, and connect. (Android, utility)
<!-- projects:end -->

See the [project overview](https://docs.repoos.org/built-with-repoos) for more.

## Why

Traditional trackers fragment context away from where agents actually work. The
friction that historically made "markdown as a task system" lose to Jira was
*humans* editing YAML — and that's exactly the friction an LLM removes. RepoOS
leans into that: the task file is the spec the agent reads, the status it
updates, and the artifact git versions.

RepoOS doesn't just host tasks that agents read — it spawns and manages the
agents themselves. You configure a coding agent on the Agents page, click Start
on a task, and RepoOS launches the agent in a dedicated git worktree, streams
its output live, and lets you resume the conversation at any point. When the
agent finishes, the task moves to review for human approval. Agents are
first-class participants, but people decide what merges.

## Install

Choose one installation method:

### curl

Install the standalone `repoos` command. This is the quickest option when you
want a self-contained release build:

```bash
curl -fsSL https://repoos.org/install | bash
```

It runs on Bun when available (recommended), otherwise requires Node.js >=
20.6.0. It installs to `~/.local/share/repoos` and links `repoos` into
`~/.local/bin`. Machine state stays in `~/.repoos`.

### Homebrew

```bash
brew install repo-os/tap/repoos
```

### npm

```bash
npm install -g @repo-os/repoos
```

### Bun

```bash
bun add -g @repo-os/repoos
```

### pnpm

```bash
pnpm add -g @repo-os/repoos
```

mise is not a recommended install method. See `docs/install-layout.md`.

Bun installs `bun` into `~/.bun/bin`; add that directory to `PATH` before
`bun add -g`. pnpm on a clean account needs `SHELL` set and `pnpm setup`
before a global install.

Use the same tool to update a package-manager install: `npm update -g
@repo-os/repoos`, `bun update -g @repo-os/repoos`, `pnpm update -g
@repo-os/repoos`, or `brew update && brew upgrade repo-os/tap/repoos`. A
standalone install updates with `repoos upgrade` and removes with
`repoos uninstall`. When run from a recognised package-manager install,
`repoos upgrade` prints the matching package-manager command instead.

Then in any repo:

```bash
repoos init        # scaffold repoos/work/, repoos/docs/, repoos.toml, AGENTS.md (idempotent)
```

Zero config required. `repoos init` walks up to find your repo root, creates the
folders if missing, adds a sample task, and gitignores the derived cache.

## Core principles

1. **Files are truth.** Every task is a markdown file. Delete the cache, lose
   nothing.
2. **Status is a field, not a folder.** `repoos mv 0012 active` edits the
   `status:` frontmatter — the file never moves. No git churn, no merge
   conflicts from two agents touching a queue.
3. **The index is derived.** `.repoos/index.json` is a disposable cache,
   rebuilt from files on demand. It exists for fast reads (and the upcoming
   local server), never as a source of truth.
4. **Zero runtime dependencies.** Installs instantly; nothing to break.
5. **Degrades gracefully.** No git? Still works. No config? Sensible defaults.

## Commands

```bash
repoos init                    Scaffold this repo for RepoOS
repoos list [status]           Show the board, or one column
repoos show <id>               Show a task's full spec
repoos mv <id> <status>        Move a task (inbox|ready|active|review|done)
repoos new "<title>" [flags]   Create a task
repoos index [--json]          Rebuild the derived index (--json for agents/tools)
repoos serve [--port N]        Start the local server: live API + SSE event stream
repoos check                   Pre-merge checks (build, typecheck, tests, UI smoke)
repoos tunnel [subcommand]     Cloudflare Tunnel + Zero Trust publishing
```

**`repoos new` flags:** `--ai` (assign to AI), `--type`, `--area`, `--priority`, `--body` (`-` reads from stdin). Unknown flags are rejected.

```bash
repoos new "Add company dashboard" --ai --type feature --area web --priority p1
repoos mv 0012 active
repoos list ready
repoos index --json        # machine-readable, pipe to agents
```

## Task file format

```markdown
---
id: "0012"
title: Add company dashboard
type: feature
status: ready
priority: p1
area: web
assigned_to: ai
created_by: human
branch: feat/0012-company-dashboard
---

## Problem
Agency owners have no single view of placements, fill rate, and revenue.

## Desired UX
A glanceable dashboard: KPI cards, a revenue chart, upcoming shifts.

## Acceptance criteria
- [ ] KPI summary cards
- [ ] Revenue chart with range selector

## Notes for AI
Use the StatCard component from @ui. Mock data until backend #0020 lands.
```

Unknown frontmatter keys are **preserved** on write — RepoOS never clobbers
fields it doesn't recognize.

## Use as a library

The CLI is a thin shell over a programmatic API. The same API powers the
local server and can be called from your own scripts or agents.

```ts
import { createRepoOS } from "@repo-os/repoos";

const repoos = createRepoOS();              // resolves repo root + config

repoos.getTasks("active");                  // Task[]
repoos.getTask("0012");                     // Task | null
repoos.counts();                            // { inbox, ready, active, review, done }
repoos.updateStatus("0012", "review");      // edits frontmatter, returns Task
repoos.createTask({ title: "New thing", assignedTo: "ai", priority: "p1" });
repoos.reindex();                           // rebuild + cache the index
```

## Configuration

Optional `repoos.toml` at the repo root. These are the defaults:

```toml
workDir = "work"
docsDir = "docs"
defaultStatus = "inbox"
defaultAssignee = "unassigned"
cacheDir = ".repoos"
```

## The local server

`repoos serve` starts a long-lived process that holds the index in memory, watches
your task files, and serves a JSON API plus a live event stream. It adds no new
business logic — it's a transport layer over the same core the CLI uses.

```bash
repoos serve                 # prints this project's address (or your Tailscale IP, if detected)
repoos serve --port 8080     # custom port
repoos serve --host 0.0.0.0  # listen on all interfaces
repoos serve --quiet         # no terminal activity log
```

If Tailscale is running on the machine, `repoos serve` binds to `0.0.0.0` (all
interfaces) by default instead of localhost-only, so it's reachable both from
your other Tailscale devices and from localhost-only tools on the same machine
(e.g. a Cloudflare Tunnel's local origin). Pass `--host 127.0.0.1` explicitly
to restrict it to localhost only.

In that mode `repoos serve` also runs `tailscale serve` for you and prints an
`https://<machine>.<tailnet>.ts.net` URL. Use it: a plain-`http://` Tailscale IP
isn't a browser secure context, so some UI features can't work there. It is
tailnet-only (not Funnel), never overwrites another `tailscale serve` mapping
(it falls back to port 8443, then 10000), and needs MagicDNS + HTTPS
Certificates enabled in the Tailscale admin console (`serve` prints a hint if
not). Pass `--no-tailscale-https` to skip it.

### Endpoints

```
GET    /api/health             { ok, root, taskCount, workDir }
GET    /api/tasks              Task[]   (?status=active to filter)
GET    /api/tasks/:id          Task | 404
GET    /api/counts             { inbox, ready, active, review, done }
GET    /api/index              full RepoIndex snapshot
GET    /api/docs               [{ path, title }]  context docs listing
GET    /api/skills             [{ name, path }]  installed skills
GET    /api/config             current repoos.toml config
GET    /api/agents/detect      installed coding agents found on PATH
GET    /api/agents/running     currently running agent sessions
GET    /api/tasks/:id/output   agent session transcript for a task
POST   /api/tasks              create  { title, type?, area?, priority?, assignedTo? }
POST   /api/tasks/freeform     create  { prompt }  AI-drafted task from a description
PATCH  /api/tasks/:id          patch   { status?, title?, priority?, ... }
PATCH  /api/config             edit repoos.toml fields
DELETE /api/tasks/:id          delete a task
POST   /api/tasks/:id/start    launch an agent on this task
POST   /api/tasks/:id/pause    stop a running agent (graceful)
POST   /api/tasks/:id/message  send a follow-up to an agent session
POST   /api/tasks/:id/done     review-to-done: merge branch, close worktree
GET    /api/events             SSE stream of repo events
```

### The event stream

`GET /api/events` is a Server-Sent Events stream. It emits an event whenever the
repo changes — whether the change came through the API or from a file edited
directly on disk (e.g. by an AI agent). This is the heartbeat the UI subscribes
to; no polling.

```
event: task.updated
data: {"type":"task.updated","task":{...},"prev":{"status":"ready"},"at":"..."}
```

Event types: `hello`, `index.rebuilt`, `task.created`, `task.updated`,
`task.deleted`, `agent.running`, `agent.exited`, `agent.output`,
`task.corrected`. Because an agent editing a markdown file produces the same
event as an API call, agents are first-class participants without needing to
know RepoOS exists — they just edit files.

### Concurrent writes

Status lives in per-task files, so two writers touching *different* tasks never
conflict. For the same task, the server re-reads the file immediately before
writing and merges the change onto current on-disk state, so a status update
won't clobber a body edit an agent made a moment earlier.

## The web UI

`repoos serve` also serves a web UI at the root URL. Open the address printed
at startup in a browser; each project has its own stable port. It's a live control plane: a dashboard, the work board, an Agents
page for configuring and running coding agents, a context-docs viewer with
skills, and settings. All reading from the API and updating in real time via the
SSE stream. Edit a task file in your editor (or let an agent edit it) and the
board updates instantly — no reload.

The UI ships prebuilt and vendored (Vue is bundled, not loaded from a CDN), so
it works fully offline — important for a tool running on a local box.

## Agent orchestration

RepoOS can spawn and manage coding agents (opencode, Claude Code, Qwen, Codex)
to execute tasks. Agents run in isolated git worktrees per task so parallel work
never collides. Output streams over SSE in real time, and the per-task chat tab
lets you resume a session mid-flight. When the agent finishes, the task moves to
review — a human decides whether it is ready to merge.

Configure agents on the Agents page: choose the CLI, pick a model (sourced live
from `opencode models`), add custom instructions, and set up PM and reviewer
roles alongside the engineer agent. Freeform task creation sends a description
through the PM agent for structured drafting. All agent capability is local —
no API tokens leave your machine unless you configure them.

## RepoOS Hub for macOS

A native Mac companion app (macOS 13+; sessions persist across relaunches on
macOS 14+) that connects to the RepoOS servers you run locally or remotely.
From one window, pin tasks across servers, see live attention counts in the
sidebar and Dock badge, and jump between servers and tasks with Cmd-K. Each
server loads in its own isolated WebKit session — sessions are never shared
between servers, and server pages get no bridge into your files or Keychain.
Local loopback servers need zero setup; remote servers use short-lived,
revocable capability tokens (created over HTTPS on the server, stored in the
Keychain) for their attention and search endpoints.

Download the latest [RepoOS Hub DMG](https://github.com/repo-os/repoos/releases/latest/download/RepoOSHub.dmg),
or browse [GitHub Releases](https://github.com/repo-os/repoos/releases). Setup,
pairing, and limitation details are in the [Hub guide](https://docs.repoos.org/macos-hub).
Current builds are ad-hoc signed and not notarized. After a first blocked launch,
use **System Settings → Privacy & Security → Open Anyway**; the guide has the
exact steps. Developer ID signing and notarization are planned.

## RepoOS Hub for Android

The same Hub for your phone, requiring **Android 8.0 (API 26) or newer**. It
keeps the server list on the device and opens each server in an isolated
WebView, so accounts and cookies never cross between servers.

Download the latest [RepoOS Hub APK](https://repoos.org/downloads/repoos-hub.apk)
when one is published. It is not on the Play Store yet, so you sideload the
APK. Install, update, and certificate verification steps are in the
[Android Hub guide](https://docs.repoos.org/android-hub).

## Roadmap

- **Stage 1 — parser + index + CLI** ✅
- **Stage 2 — local server** ✅ — live index, file watcher, JSON API, SSE.
- **Stage 3 — web UI** ✅ — Vite + Vue 3 SFC, served from the local server,
  responsive (desktop + mobile), live-updating via SSE.
- **Stage 4** — read-only deploy/infra panel (Railway, Cloudflare Pages).
- **Stage 5 — agent orchestration** ✅ — spawn coding agents (opencode, Claude
  Code, Qwen, Codex) in git worktrees per task, stream their output over SSE,
  resume sessions via chat, and move completed work into review. Actively
  being hardened and extended (agent-visible worktree previews, context packs,
  and sandbox handoff).

For live status and what's in progress, run `repoos list`. The task files in
`work/` are the authoritative record of current work.

## License

[FSL-1.1-MIT](LICENSE.md) — free to use, self-host, and modify. The only
restriction is offering it as a competing commercial product/service. Each
version converts to plain MIT two years after release.
