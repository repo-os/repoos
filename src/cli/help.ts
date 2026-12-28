/**
 * `repoos help` and per-command `repoos <cmd> --help` (#0591).
 *
 * The single command table below drives both surfaces, so the top-level help
 * and a command's own usage can never drift apart. Top-level help groups
 * commands under headings and shows the command name only in the left column;
 * flags get their own dim wrapped line under the description, and the full
 * usage line lives in per-command help rather than inline.
 */
import { readVersion } from "../core/version.js";
import { c } from "./colors.js";
import { table, termWidth, visibleWidth, wrap } from "./layout.js";
import { NEW_FLAG_HELP, UPDATE_FLAG_HELP, flagSummary, flagUsageTokens } from "./task-flags.js";

interface CommandEntry {
  /** Command as typed, e.g. "doctor". */
  name: string;
  /** Full usage (without the leading `repoos`) — per-command help. */
  usage: string;
  /** One-line purpose, shown in the table. */
  desc: string;
  /** Flag summary for the dim line under the description, if any. */
  flags?: string;
}

interface CommandGroup {
  name: string;
  commands: CommandEntry[];
}

/** Commands whose own argument parser already handles `--help`. */
export const SELF_HELP_COMMANDS = new Set([
  "support",
  "tunnel",
  "shot",
  "uninstall",
  "override",
  "bundle",
]);

/** The command table itself, exported for the docs-coverage QA test. */
export const GROUPS: readonly CommandGroup[] = [
  {
    name: "Setup",
    commands: [
      {
        name: "init",
        usage:
          "init [name|--dir <path>] [--new --description <text>|--description-file <path>|- --areas a,b --commit|--no-commit --launch|--no-launch --json] [--docs-from <dir|file|.zip>] [--starter vision|codebase] [--force]",
        desc: "Scaffold work/, repoos.toml, AGENTS.md; guided flow for a new project",
        flags:
          "new-project (--new/--yes): --description · --description-file · --areas · --layout · --commit/--no-commit · --launch/--no-launch · --preview-stub/--no-preview-stub · --dir · --force · --json. Any init: --docs-from <dir|file|.zip> · --starter vision|codebase · --force. Existing-repo init takes none of the new-project flags.",
      },
      {
        name: "upgrade",
        usage: "upgrade [--channel beta|canary|rc]",
        desc: "Self-update a standalone (curl-installed) repoos",
        flags: "--channel beta|canary|rc",
      },
      {
        name: "release",
        usage: "release email --preview <version> [--json] [--port N]",
        desc: "Render a release email without sending (GET /api/release/email/preview)",
        flags: "--json · --port",
      },
      {
        name: "uninstall",
        usage: "uninstall [--yes]",
        desc: "Remove the standalone (curl-installed) repoos from this machine",
        flags: "--yes",
      },
    ],
  },
  {
    name: "Tasks",
    commands: [
      {
        name: "list",
        usage: "list [inbox|ready|active|review|done|archived]",
        desc: "Show the board, one status column, or archived tasks",
      },
      { name: "show", usage: "show <id>", desc: "Show a task's full spec" },
      {
        name: "new",
        usage: 'new "<title>" ' + flagUsageTokens(NEW_FLAG_HELP).join(" "),
        desc: "Create a task",
        flags: flagSummary(NEW_FLAG_HELP),
      },
      {
        name: "new-doc",
        usage: 'new-doc "<desc>"',
        desc: "Create a document from a description via the PM agent",
      },
      {
        name: "docs",
        usage: "docs <import|scaffold> [path] [--force] [--dry-run]",
        desc: "Import an existing doc set, or scaffold starter project docs",
        flags: "--force · --dry-run",
      },
      {
        name: "note",
        usage: 'note <id> "<text>"',
        desc: "Append a note to a task's activity log",
      },
      {
        name: "mv",
        usage: "mv <id> <status> [--note <text>] [--force-not-merged]",
        desc: "Move a task to a new status (file write) — --note only adds an activity note; it does not message the engineer",
        flags: '--note "..." · --force-not-merged',
      },
      {
        name: "send-back",
        usage:
          'send-back <id> [text | - | --message "…" | --file <path> | --message-file <path>] [--json] [--port N]',
        desc: "Return a task to the engineer, start work, then queue feedback",
        flags: "--message · --file · --message-file · --json · --port",
      },
      {
        name: "start",
        usage: "start <id> [--fresh] [--force] [--json] [--port N]",
        desc: "Start or resume the engineer on a task (POST /api/tasks/:id/start). --force starts a held task (see hold below)",
        flags: "--fresh · --force · --json · --port",
      },
      {
        name: "pause",
        usage: "pause <id> [--json] [--port N]",
        desc: "Pause the running agent (POST /api/tasks/:id/pause). To keep a task out of ALL automation — not just stop the current run — use hold instead",
        flags: "--json · --port",
      },
      {
        name: "hold",
        usage: 'hold <id> --reason "…" [--until <date>] [--by <who>] [--json] [--port N]',
        desc: "Park a task out of ALL automation: stop any running engineer and block auto-dispatch, CTO nudges/restarts, watchdog resume, crash recovery and queued messages (POST /api/tasks/:id/hold)",
        flags: "--reason · --until · --by · --json · --port",
      },
      {
        name: "unhold",
        usage: "unhold <id> [--start] [--json] [--port N]",
        desc: "Release a hold: clear the flag, its reason/until, and any `hold` tag, re-enabling automation. --start also re-launches the engineer (POST /api/tasks/:id/unhold)",
        flags: "--start · --json · --port",
      },
      {
        name: "message",
        usage:
          'message <id> [text | - | --message "…" | --file <path> | --message-file <path>] [--now] [--json] [--port N]',
        desc: "Send a follow-up to the task agent; queues while busy, --now interrupts the turn and delivers immediately (POST /api/tasks/:id/message)",
        flags: "--message · --file · --message-file · --now · --json · --port",
      },
      {
        name: "review",
        usage:
          "review <id> [--wait] [--json] [--port N] · review cancel <id> · review again <id> · review keep <id> · review followup <id>",
        desc: "Request review synchronously (PATCH status=review; waits for handoff)",
        flags: "--wait · --json · --port",
      },
      {
        name: "review again",
        usage: "review again <id> [--json] [--port N]",
        desc: "Start a fresh review run on a task already in review (POST /api/tasks/:id/review/again)",
        flags: "--json · --port",
      },
      {
        name: "review followup",
        usage: "review followup <id> [--json] [--port N]",
        desc: "Create a follow-up task from the latest non-blocking review suggestions",
        flags: "--json · --port",
      },
      {
        name: "sync",
        usage: "sync <id> [--json] [--port N]",
        desc: "Merge main into the task branch (POST /api/tasks/:id/sync)",
        flags: "--json · --port",
      },
      {
        name: "verify",
        usage: "verify <id> [--json] [--port N]",
        desc: "Refresh task shots and UI verification at the current branch HEAD",
        flags: "--json · --port",
      },
      {
        name: "done",
        usage: "done <id> [--cancel] [--commit-dirty] [--wait] [--json] [--port N]",
        desc: "Run or cancel the close-out pipeline (POST /api/tasks/:id/done)",
        flags: "--cancel · --commit-dirty · --wait · --json · --port",
      },
      { name: "abort", usage: "abort <id> [--json] [--port N]", desc: "Alias for done --cancel" },
      {
        name: "api",
        usage: "api <METHOD> /api/<path> [--json body] [--port N]",
        desc: "Authenticated API escape hatch for routes without a dedicated command",
        flags: "--json body · --port",
      },
      {
        name: "landable",
        usage: "landable <id> [--json] [--port N]",
        desc: "Read-only checks before merging (verdict, lock, worktree, merge, scope, main) — exits non-zero when the task is not ready to merge (GET /api/tasks/:id/landable)",
        flags: "--json · --port",
      },
      {
        name: "summary",
        usage: "summary <id> [--json] [--port N]",
        desc: "Generate or retry the post-merge PM summary report (POST /api/tasks/:id/summary)",
        flags: "--json · --port",
      },
      {
        name: "handoff-status",
        usage: "handoff-status <id> [--json] [--port N]",
        desc: "Non-blocking state of the latest handoff attempt: not requested, running, passed, failed, deferred or superseded (GET /api/tasks/:id/handoff-status)",
        flags: "--json · --port",
      },
      {
        name: "override",
        usage: "override <id> [--cli <name>] [--model <model>] [--json] [--port N]",
        desc: "Set per-task engineer overrides (PATCH /api/tasks/:id). --help prints the agent-driver budget allowlist",
        flags: "--cli · --model · --json · --port",
      },
      {
        name: "preview",
        usage: "preview <id> [--stop] [--json] [--port N]",
        desc: "Start or stop the task preview (POST /api/tasks/:id/preview)",
        flags: "--stop · --json · --port",
      },
      {
        name: "dev",
        usage:
          "dev [list] · dev <name> start|stop|restart|status|logs [--service <name>] [--json] [--port N]",
        desc: "Start, stop and inspect a declared dev target, including its companion services (--service, #0843)",
        flags: "--service · --json · --port",
      },
      {
        name: "config",
        usage: "config get|set <key> [value] [--json] [--port N]",
        desc: "Read or write server config (GET/PATCH /api/config)",
        flags: "--json · --port",
      },
      {
        name: "runners",
        usage:
          "runners [check | capture-check <host> | setup <host> [--login <cli>]] [--probe] [--json] [--port N]",
        desc: "Remote validation runner status (and optional probe)",
        flags: "--probe · --json · --port",
      },
      {
        name: "integration",
        usage:
          "integration list|pipeline|get <id>|retry <id>|refresh-install <id> [--json] [--port N]",
        desc: "Inspect and retry integration jobs",
        flags: "--json · --port",
      },
      {
        name: "attention",
        usage: "attention list|dismiss <task-id> [--json] [--port N]",
        desc: "List attention items or dismiss a task's needs-input notice",
        flags: "--json · --port",
      },
      {
        name: "agents",
        usage:
          'agents [list] · agents pause|resume <agent> [--model <model>] [--until <date>] [--reason "..."] [--json] [--port N]',
        desc: "List running agents, or pause/resume an allowlist agent or model without removing it",
        flags: "--model · --until · --reason · --json · --port",
      },
      {
        name: "allowlist",
        usage:
          'allowlist [show] · allowlist pause|resume <cli> [model] [--until <date>] [--reason "..."] [--no-propagate] [--json]',
        desc: "Show the budget allowlist group, or pause/resume an entry and propagate it to every group member",
        flags: "--until · --reason · --no-propagate · --json · --port",
      },
      {
        name: "stats",
        usage: "stats [--json] [--port N]",
        desc: "Board spend summary (GET /api/stats/board)",
        flags: "--json · --port",
      },
      {
        name: "watch",
        usage:
          "watch [--needs-driver [--as <name>]] [--once] [--all] [--json] [--task <id>] [--port N]",
        desc: "Stream board SSE events for external driver sessions (GET /api/events)",
        flags: "--needs-driver · --as · --once · --all · --json · --task · --port",
      },
      {
        name: "driver",
        usage:
          "driver brief [--json] [--port N] | driver register [--as <name>] [--wake <method>] [--port N] | driver unregister [--port N] | driver wake-key grok-build [--port N]",
        desc: "Show the board brief, register a driver, or save the Grok Build wake key. Wake methods: codex-thread:<id> · claude-rc:<session> · command:<shell> · grok-build:bc-<uuid>",
        flags: "--as · --wake · --json · --port",
      },
      {
        name: "rm",
        usage: "rm <id> --yes",
        desc: "Delete a task file from the repo (same as the UI Delete button)",
        flags: "--yes",
      },
      {
        name: "update",
        usage: "update <id> " + flagUsageTokens(UPDATE_FLAG_HELP).join(" "),
        desc: "Edit a task's metadata or body",
        flags: flagSummary(UPDATE_FLAG_HELP),
      },
      {
        name: "bundle",
        usage:
          'bundle add <id> --title "…" --area … --fix "…" --source "…" [--test "…"] | bundle edit <id> <En> --section "…" --section-body <text|-> | bundle done|undo <id> <En>',
        desc: "Edit one easter-eggs bundle item (POST /api/tasks/:id/bundle); task status unchanged",
        flags: "--force · --json · --port",
      },
      {
        name: "story",
        usage:
          'story new "<name>" --body <text|-> | story list | story show <number|name> | story update <number|name> [--name …] [--body <text|->]',
        desc: "Create, list, show or update story definitions verbatim (no PM agent)",
        flags: "new/show/update: --body - · list/show: --json",
      },
      {
        name: "schedule",
        usage:
          "schedule list | run <id> | enable|disable <id> | delete <id> --yes | new … | update <id> … | preview …",
        desc: "Manage task schedules under schedules/ (Agents → Scheduled Tasks)",
        flags:
          "new/update: --cadence --timezone --time-of-day --task-title --body - · list/preview: --json · delete: --yes",
      },
      {
        name: "index",
        usage: "index [--json]",
        desc: "Rebuild the derived index cache",
        flags: "--json",
      },
      {
        name: "gc",
        usage: "gc [--yes|--dry-run]",
        desc: "Collect leaked task worktrees and branches",
        flags: "--yes · --dry-run",
      },
      {
        name: "migrate",
        usage: "migrate [--dry-run]",
        desc: "Move local attachment bytes to the configured cloud provider",
        flags: "--dry-run",
      },
      {
        name: "attachments",
        usage: "attachments sweep",
        desc: "Sweep cloud attachment namespaces with no live task or input parent",
        flags: "sweep",
      },
    ],
  },
  {
    name: "Code",
    commands: [
      {
        name: "outline",
        usage: "outline <file> [--json]",
        desc: "Print a file's symbols and line ranges (read ranges, not whole files)",
        flags: "--json",
      },
    ],
  },
  {
    name: "Health",
    commands: [
      {
        name: "status",
        usage: "status [--json]",
        desc: "One-screen health snapshot: server, build, board, worktrees, tunnel, git",
        flags: "--json",
      },
      {
        name: "check",
        usage:
          "check [--profile <name>|-p <name>] [--changed <ref>] [--print-plan] [--fix] [--step <name>] [--steps <name>] [--local-tests]",
        desc: "Definition-of-done gate: runs the plan declared in repoos.toml",
        flags:
          "--profile <name> · -p <name> · --changed <ref> · --print-plan · --fix · --step <name> · --steps <name> · --local-tests",
      },
      {
        name: "checks timings",
        usage:
          "checks timings [--tests] [--run-id ID] [--recent-runs N] [--limit N] [--offset N] [--json]",
        desc: "Recent check durations, slowest test files, and slow individual test cases",
        flags: "--tests · --run-id ID · --recent-runs N · --limit N · --offset N · --json",
      },
      {
        name: "checks slots",
        usage: "checks slots [--release SLOT --confirm PID]",
        desc: "Inspect local check slot holders and queue; explicitly release a wedged holder",
        flags: "--release SLOT · --confirm PID",
      },
      {
        name: "doctor",
        usage:
          "doctor [--json] [--verbose] [--probe <cli> [--model <id>]] [--yes] [--binary <path>]",
        desc: "Readiness preflight: config, layout, tools, server and secrets",
        flags: "--json · --verbose · --probe <cli> · --model <id> · --yes · --binary <path>",
      },
      {
        name: "secrets",
        usage:
          "secrets <list|add|replace|delete> <environment> [KEY] | bind <consumer> <environment> [KEY ...] | bindings",
        desc: "Manage project environment values and explicit per-consumer key grants",
      },
      {
        name: "certify",
        usage: "certify <cli> [--yes] [--json] [--force] [--binary <path>]",
        desc: "Run the adapter contract suite and record certification evidence",
        flags: "--yes · --json · --force · --binary <path>",
      },
      {
        name: "support",
        usage: "support [bundle|inspect] [--dry-run|--out <path>|--json]",
        desc: "Write or inspect a redacted diagnostic bundle",
        flags: "bundle: --dry-run --out <path> · inspect: --json",
      },
    ],
  },
  {
    name: "Server",
    commands: [
      {
        name: "serve",
        usage:
          "serve [--port N] [--host <h>] [--no-tailscale-https] [--preview-overrides|--no-preview-overrides] [--quiet]",
        desc: "Start the local server (live API + SSE stream)",
        flags:
          "--port N · --host <h> · --no-tailscale-https · --preview-overrides · --no-preview-overrides · --quiet",
      },
      {
        name: "stop",
        usage: "stop [--port N]",
        desc: "Stop this repo's serve process (by its own lockfile)",
        flags: "--port N",
      },
      {
        name: "restart",
        usage: "restart [--when-idle] [--force] [--root <path>] [--port N]",
        desc: "Restart this repo's server (managed service, supervised, or hand-run)",
        flags: "--when-idle · --force · --root <path> · --port N",
      },
      {
        name: "servers",
        usage: "servers [--json] [--prune] [--tailscale]",
        desc: "List locally registered RepoOS servers, optionally across the tailnet",
        flags: "--json · --prune · --tailscale",
      },
      {
        name: "move",
        usage: "move prepare <user@host:/path> | move rollback <user@host:/destination/path>",
        desc: "Prepare an additive project copy on another host",
        flags: "prepare · rollback",
      },
      {
        name: "service",
        usage: "service <sub>",
        desc: "Manage background services",
        flags: "list|status|install|start|stop|restart|enable|disable|remove|health",
      },
      {
        name: "tunnel",
        usage: "tunnel <sub>",
        desc: "Publish local apps via Cloudflare Tunnel + Zero Trust",
        flags:
          "setup|create|destroy|rename|allow|deny|start|install|stop|list|status · create: --port --domain --allow --no-access",
      },
      {
        name: "shot",
        usage:
          "shot [<route|url>] [--target <t>] [--selector <css>] [--env KEY=VALUE] [--glob <glob>] [--task <id>] [--base <ref>] [--wait <ms>] [--viewport WxH] [--full-page]",
        desc: "Capture preview screenshots into the task's shots folder",
        flags:
          "--target · --selector · --env · --glob · --task · --base · --wait · --viewport · --full-page",
      },
    ],
  },
];

interface Example {
  cmd: string;
  comment?: string;
}

const EXAMPLES: readonly Example[] = [
  { cmd: "repoos init" },
  { cmd: "repoos init myproject", comment: "guided new-project flow outside a git repo" },
  {
    cmd: 'repoos init myproject --new --description "A tiny social app" --areas web,api --no-launch',
    comment: "non-interactive new project (no TTY, e.g. an agent)",
  },
  {
    cmd: 'repoos new "Add company dashboard" --ai --type feature --area web,server --priority p1',
  },
  { cmd: 'repoos new-doc "API design doc for the payment system"' },
  { cmd: "repoos mv 0012 active" },
  { cmd: 'repoos mv 0012 active --note "Fix the regression in checkout; see review"' },
  { cmd: 'repoos note 0012 "Handle the reviewer\'s suggestions before the next review"' },
  { cmd: 'repoos update 0012 --title "New title" --area web,core' },
  {
    cmd: 'repoos story new "Project updates email" --body "Why this slice exists, scope and non-goals"',
    comment: "verbatim story, no PM",
  },
  { cmd: "repoos story list", comment: "registered stories, with numbers" },
  { cmd: "repoos story show 0007", comment: "definition + member tasks and their statuses" },
  { cmd: "repoos schedule list", comment: "recurring task templates under schedules/" },
  { cmd: "repoos schedule run 0001", comment: "create a task from a schedule now" },
  { cmd: "repoos list ready" },
  { cmd: "repoos outline src/server/agents.ts", comment: "then read only the range you need" },
  { cmd: "repoos doctor", comment: "passing checks are hidden; --verbose shows all" },
  { cmd: "repoos shot", comment: "screenshot the task preview for the current worktree" },
  { cmd: "repoos shot /repo/commits/abc123", comment: "capture one route" },
  { cmd: "repoos shot --target 'Docs site' --selector '.sidebar'" },
  { cmd: "repoos status", comment: "one-screen health snapshot" },
  { cmd: "repoos status --json", comment: "machine-readable, for agents/tools" },
  { cmd: "repoos index --json", comment: "machine-readable, for agents/tools" },
  {
    cmd: "repoos serve",
    comment: "live API + SSE at the project-specific address printed at startup",
  },
];

/** Command aliases accepted by the dispatcher (`src/cli/index.ts`). */
const ALIASES: Record<string, string> = {
  ls: "list",
  cat: "show",
  add: "new",
  reindex: "index",
  server: "serve",
  stories: "story",
};

/** Resolve an alias to its canonical command name (identity when not an alias). */
export function canonicalCommand(name: string): string {
  return ALIASES[name] ?? name;
}

/** Full usage for a command (or alias), without the leading `repoos`, or null. */
export function commandUsage(name: string): string | null {
  const canonical = canonicalCommand(name);
  for (const group of GROUPS) {
    for (const cmd of group.commands) if (cmd.name === canonical) return cmd.usage;
  }
  return null;
}

/** One EXAMPLES row, wrapping the command and moving its comment down if needed. */
function renderExample(ex: Example, width: number): string {
  const indent = "  ";
  const base = c.dim("$") + " " + ex.cmd;
  const comment = ex.comment ? c.dim("# " + ex.comment) : "";
  const fitsOnOneLine =
    !ex.comment || visibleWidth(indent) + visibleWidth(base) + 2 + visibleWidth(comment) <= width;
  if (fitsOnOneLine) {
    return wrap(base + (comment ? "  " + comment : ""), width - indent.length, indent);
  }
  const commentIndent = "      ";
  return [
    wrap(base, width - indent.length, indent),
    wrap(comment, width - commentIndent.length, commentIndent),
  ].join("\n");
}

/**
 * The full `repoos help` text at `width` — grouped command table plus
 * examples. Returns a string so it is unit-testable at fixed widths.
 */
export function renderHelp(width: number = termWidth()): string {
  const lines: string[] = [""];
  lines.push(
    wrap(
      `${c.bold(c.cyan("RepoOS"))} ${c.dim("v" + readVersion())} — the repo is the operating system`,
      width - 2,
      "  ",
    ),
  );
  lines.push("");
  lines.push("  " + c.bold("USAGE"));
  lines.push("    repoos <command> [args]");
  lines.push("    repoos <command> --help");
  lines.push(
    ...wrap(c.dim("full usage and flags for one command"), Math.max(1, width - 6), "      ").split(
      "\n",
    ),
  );
  for (const group of GROUPS) {
    lines.push("");
    lines.push("  " + c.bold(group.name));
    lines.push(
      table(
        group.commands.map((cmd) => ({
          label: c.cyan(cmd.name),
          description: cmd.desc + (cmd.flags ? "\n" + c.dim("flags: " + cmd.flags) : ""),
        })),
        { indent: 4, gap: 2, width },
      ),
    );
  }
  lines.push("");
  lines.push("  " + c.bold("EXAMPLES"));
  for (const ex of EXAMPLES) lines.push(renderExample(ex, width));
  lines.push("");
  return lines.join("\n");
}

export function printHelp(width: number = termWidth()): void {
  console.log(renderHelp(width));
}

/**
 * Print `repoos <name> --help`. Returns false when `name` is not a known
 * command (so the caller can fall through to its normal dispatch).
 */
export function printCommandHelp(name: string, width: number = termWidth()): boolean {
  const canonical = canonicalCommand(name);
  for (const group of GROUPS) {
    const cmd = group.commands.find((entry) => entry.name === canonical);
    if (!cmd) continue;
    const lines: string[] = [""];
    lines.push(...wrap(c.bold("repoos") + " " + cmd.usage, width - 2, "  ").split("\n"));
    lines.push(...wrap(cmd.desc, width - 2, "  ").split("\n"));
    if (cmd.flags) {
      lines.push(...wrap(c.dim("flags: " + cmd.flags), width - 2, "  ").split("\n"));
    }
    lines.push("");
    console.log(lines.join("\n"));
    return true;
  }
  return false;
}
