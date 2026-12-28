/**
 * `repoos driver brief` (#0731) — print the CTO's board brief from live state.
 *
 * Server-backed: the brief is assembled server-side (it needs the runner, the
 * close-out coordinator, `.repoos/checks.db`, host status and git history) and
 * this command renders it for a human or emits `--json` for a driver agent.
 */
import { c } from "../cli/colors.js";
import { RepoOsApi, RepoOsApiError } from "../cli/repoos-api.js";
import { homedir } from "node:os";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { emitKeypressEvents } from "node:readline";

interface CommonOpts {
  json: boolean;
  port?: number;
}

function parseFlags(args: string[]): { rest: string[]; opts: CommonOpts; error?: string } {
  const opts: CommonOpts = { json: false };
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--json") opts.json = true;
    else if (a === "--port") {
      const p = args[++i];
      const n = Number(p);
      if (!p || !Number.isInteger(n) || n <= 0)
        return { rest, opts, error: "--port requires a positive integer" };
      opts.port = n;
    } else rest.push(a);
  }
  return { rest, opts };
}

function printErr(message: string): void {
  console.error(c.red("  ✗ ") + message);
}

export function parseWakeKeyArgs(args: string[]): { port?: number; error?: string } {
  if (args[0] !== "wake-key" || args[1] !== "grok-build")
    return { error: "Usage: repoos driver wake-key grok-build [--port N]" };
  let port: number | undefined;
  for (let i = 2; i < args.length; i++) {
    if (args[i] !== "--port") return { error: "The API key cannot be passed as an argument." };
    const value = args[++i];
    const parsed = Number(value);
    if (!value || !Number.isInteger(parsed) || parsed <= 0)
      return { error: "--port requires a positive integer" };
    port = parsed;
  }
  return { port };
}

export function readWakeKeyFromStdin(read = () => readFileSync(0, "utf8")): string {
  return read().trim();
}

/** Compact elapsed time for queue/blocker copy (mm:ss / h:mm). */
export function fmtDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  if (total < 60) return `${total}s`;
  const m = Math.floor(total / 60);
  const s = total % 60;
  if (m < 60) return `${m}m ${s}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

async function ensureServer(api: RepoOsApi): Promise<void> {
  if (!(await api.health())) {
    throw new RepoOsApiError(
      `Can't reach the RepoOS server at ${api.base}. Start it with \`repoos serve\`.`,
      0,
    );
  }
}

interface BriefTaskEntry {
  id: string;
  title: string;
  priority: string;
  area: string;
  cause: string | null;
}

interface BriefView {
  generatedAt: string;
  driver?: { name: string | null; lastSeen: string } | null;
  noDriverListeningWarning?: boolean;
  driverWakeActive?: boolean;
  sinceTag: string | null;
  automationPaused: boolean;
  approvalEnabled: boolean;
  mergedSinceTag: { shortSha: string; subject: string; taskId: string | null }[];
  tasksByStatus: { status: string; count: number; tasks: BriefTaskEntry[] }[];
  runningAgents: { taskId: string; startedAt: string; stalled: boolean }[];
  queuedCloseOuts: { taskId: string; title: string; phase: string; queuePosition: number }[];
  failedCloseOuts: { taskId: string; title: string; reason: string | null }[];
  recentCloseOutOutcomes: { taskId: string; outcome: string; at: string; reason: string }[];
  hosts: {
    host: string;
    healthy: boolean;
    probed: boolean;
    inFlight: number;
    queued: number;
    detail: string | null;
    hungRuns: { taskId: string; at: string }[];
    activeRuns?: { taskId: string; kind: string; stage: string | null; elapsedMs: number }[];
    pressureState?: "healthy" | "pressured" | "unknown";
    pressureReason?: string | null;
    pressureFix?: string | null;
    pressureRecheck?: string | null;
    swapUsedRatio?: number | null;
    availableMemRatio?: number | null;
  }[];
  blockedValidations?: {
    taskId: string;
    kind: string;
    host: string;
    position: number;
    ahead: number;
    waitedMs: number;
    blocking: { taskId: string; kind: string; host: string; elapsedMs: number } | null;
  }[];
  pressuredHosts?: {
    host: string;
    reason: string;
    fix: string;
    recheckCommand: string;
    swapUsedRatio: number | null;
    availableMemRatio: number | null;
  }[];
  runs: {
    recentRuns: number;
    hung: number;
    failed: number;
    slowRuns: { label: string; ratio: number; taskId: string | null; likelyCause: string | null }[];
  };
  configChanges: {
    baseline: string | null;
    changes: { shortSha: string; subject: string }[];
    changedKeys: string[];
  };
  rules: { heading: string; text: string }[];
  recommendations: { owner: string; title: string; detail: string; taskId: string | null }[];
  /** #0960: tasks held out of ALL automation, with their hold reason. */
  heldTasks: {
    id: string;
    title: string;
    status: string;
    reason: string | null;
    by: string | null;
    until: string | null;
  }[];
}

function renderBrief(brief: BriefView): void {
  const line = (s = "") => console.log(s);
  line();
  line(c.bold("  RepoOS board brief") + c.dim(`  ·  ${brief.generatedAt}`));
  const flags = [
    brief.automationPaused ? c.yellow("automation paused") : null,
    brief.approvalEnabled ? "auto-approve on" : "auto-approve off",
  ]
    .filter(Boolean)
    .join("  ·  ");
  line(c.dim(`  ${flags}`));
  line(
    `  Driver: ${brief.driver ? `${brief.driver.name || "unnamed"} · last seen ${brief.driver.lastSeen}` : "no driver"}`,
  );
  if (brief.noDriverListeningWarning) {
    line(c.yellow("  ⚠ No driver is listening — driver-needed work has been waiting too long."));
  }
  if (!brief.driverWakeActive && !brief.driver)
    line(
      c.dim(
        "  Run `repoos watch --needs-driver` in the background instead of polling; use `--as <name>` so the board knows you are driving.",
      ),
    );
  line();

  line(
    c.dim(
      "  Verify live state first: re-read `repoos list` / `repoos landable <id>` before acting; memory and prompts are hints.",
    ),
  );
  line();

  // Recommendations first — a new driver wants the next moves up top.
  line(c.bold("  Next actions"));
  if (!brief.recommendations.length) line(c.dim("    (none)"));
  for (const r of brief.recommendations) {
    const owner = r.owner === "cto" ? c.cyan("CTO ") : c.yellow("you ");
    line(`    ${owner} ${r.title}`);
    line(c.dim(`          ${r.detail}`));
  }
  line();

  // Board by status.
  line(c.bold("  Board"));
  if (!brief.tasksByStatus.length) line(c.dim("    (no tasks)"));
  for (const g of brief.tasksByStatus) {
    line(`    ${c.bold(g.status)} ${c.dim(`(${g.count})`)}`);
    for (const t of g.tasks.slice(0, 8)) {
      const cause = t.cause ? c.dim(` — ${t.cause}`) : "";
      line(`      #${t.id} [${t.priority}] ${t.title}${cause}`);
    }
    if (g.tasks.length > 8) line(c.dim(`      … ${g.tasks.length - 8} more`));
  }
  line();

  // Held tasks (#0960): parked out of ALL automation — list them with reason so
  // a driver sees at a glance what was deliberately silenced.
  line(c.bold("  Held"));
  if (!brief.heldTasks.length) line(c.dim("    (none)"));
  for (const t of brief.heldTasks) {
    const reason = t.reason ? c.dim(` — ${t.reason}`) : "";
    const by = t.by ? c.dim(`  by ${t.by}`) : "";
    const until = t.until ? c.dim(`  auto-releases ${t.until}`) : "";
    line(`    #${t.id} [${t.status}] ${t.title}${reason}${by}${until}`);
  }
  line();

  // Merged since the last tag.
  line(c.bold(`  Merged since ${brief.sinceTag ?? "the beginning"}`));
  if (!brief.mergedSinceTag.length) line(c.dim("    (nothing merged)"));
  for (const m of brief.mergedSinceTag.slice(0, 15)) {
    const tag = m.taskId ? c.dim(` (#${m.taskId})`) : "";
    line(`    ${c.dim(m.shortSha)} ${m.subject}${tag}`);
  }
  line();

  // Running agents and close-outs.
  line(c.bold("  Running"));
  if (!brief.runningAgents.length) line(c.dim("    (no agents running)"));
  for (const a of brief.runningAgents) {
    const stall = a.stalled ? c.yellow("  stalled") : "";
    line(`    #${a.taskId} engineer${stall}`);
  }
  if (brief.queuedCloseOuts.length) {
    line(c.bold("  Close-out queue"));
    for (const j of brief.queuedCloseOuts) {
      const pos = j.queuePosition >= 0 ? c.dim(` #${j.queuePosition + 1}`) : "";
      line(`    #${j.taskId} ${j.phase}${pos}`);
    }
  }
  if (brief.failedCloseOuts.length) {
    line(c.red("  Failed close-outs"));
    for (const j of brief.failedCloseOuts) {
      line(`    #${j.taskId} — ${j.reason ?? "close-out failed"}`);
    }
  }
  const recentFailures = brief.recentCloseOutOutcomes.filter((o) => o.outcome !== "succeeded");
  if (recentFailures.length) {
    line(c.dim("  Recent close-out outcomes"));
    for (const o of recentFailures.slice(0, 5)) {
      line(c.dim(`    #${o.taskId} ${o.outcome} — ${o.reason || "no reason recorded"}`));
    }
  }
  line();

  // Host health and recent runs.
  line(c.bold("  Hosts"));
  if (!brief.hosts.length) line(c.dim("    (no remote hosts configured)"));
  for (const h of brief.hosts) {
    const state = h.healthy
      ? c.green("healthy")
      : h.probed
        ? c.red("unhealthy")
        : c.dim("unprobed");
    const pressure =
      h.pressureState === "pressured"
        ? c.red(
            ` · MEMORY PRESSURE${
              h.swapUsedRatio != null ? ` (swap ${Math.round(h.swapUsedRatio * 100)}%)` : ""
            }`,
          )
        : "";
    const detail = h.detail ? c.dim(` — ${h.detail}`) : "";
    line(
      `    ${h.host} ${state}${pressure} ${c.dim(`(${h.inFlight}/${h.queued} running/queued)`)}${detail}`,
    );
    for (const r of h.activeRuns ?? []) {
      line(
        c.dim(
          `      running #${r.taskId} ${r.kind}${r.stage ? ` · ${r.stage}` : ""} · ${fmtDuration(r.elapsedMs)}`,
        ),
      );
    }
  }
  for (const p of brief.pressuredHosts ?? []) {
    line(c.red(`    pressure on ${p.host}: ${p.reason}`));
    line(c.yellow(`      fix: ${p.fix}`));
    line(c.dim(`      re-check: ${p.recheckCommand}`));
  }
  line(
    c.dim(
      `    recent runs: ${brief.runs.recentRuns} · failed ${brief.runs.failed} · hung ${brief.runs.hung}`,
    ),
  );
  for (const s of brief.runs.slowRuns) {
    line(c.yellow(`    slow: ${s.label} at ${s.ratio.toFixed(1)}× median`));
    if (s.likelyCause) line(c.dim(`          ${s.likelyCause}`));
  }
  if (brief.blockedValidations?.length) {
    line(c.yellow("  Blocked validations (queued >2m)"));
    for (const b of brief.blockedValidations) {
      const mins = Math.round(b.waitedMs / 60_000);
      line(
        `    #${b.taskId} ${b.kind} on ${b.host || "?"} — position ${b.position}, waiting ${mins}m`,
      );
      if (b.blocking) {
        line(
          c.dim(
            `          ahead: #${b.blocking.taskId} ${b.blocking.kind} on ${b.blocking.host} ` +
              `(${fmtDuration(b.blocking.elapsedMs)})`,
          ),
        );
      }
    }
  }
  line();

  // Config changes since the baseline.
  line(c.bold(`  Config changes since ${brief.configChanges.baseline ?? "baseline"}`));
  if (!brief.configChanges.changes.length && !brief.configChanges.changedKeys.length) {
    line(c.dim("    (none)"));
  }
  for (const ch of brief.configChanges.changes) line(`    ${c.dim(ch.shortSha)} ${ch.subject}`);
  if (brief.configChanges.changedKeys.length) {
    line(c.dim(`    keys changed: ${brief.configChanges.changedKeys.join(", ")}`));
  }
  line();

  // The rules that matter to a driver.
  if (brief.rules.length) {
    line(c.bold("  Rules that matter (from AGENTS.md)"));
    for (const r of brief.rules) {
      line(c.dim(`    [${r.heading}]`));
      line(`      ${r.text}`);
    }
    line();
  }
}

export async function cmdDriver(args: string[]): Promise<number> {
  const sub = args[0];
  if (sub === "wake-key") {
    const parsed = parseWakeKeyArgs(args);
    if (parsed.error) {
      printErr(parsed.error);
      return 1;
    }
    let key: string;
    if (!process.stdin.isTTY) key = readWakeKeyFromStdin();
    else {
      process.stdout.write("Grok Build API key (hidden; press Enter): ");
      emitKeypressEvents(process.stdin);
      process.stdin.setRawMode(true);
      key = await new Promise<string>((resolve) => {
        let value = "";
        const onKey = (chunk: string, info: { name?: string; ctrl?: boolean }) => {
          if (info.ctrl && info.name === "c") {
            process.stdin.off("keypress", onKey);
            resolve("");
            return;
          }
          if (info.name === "return") {
            process.stdin.off("keypress", onKey);
            resolve(value);
            return;
          }
          if (info.name === "backspace") value = value.slice(0, -1);
          else if (chunk && !info.ctrl && /^[\x20-\x7e]+$/.test(chunk)) value += chunk;
        };
        process.stdin.on("keypress", onKey);
      }).finally(() => {
        process.stdin.setRawMode(false);
        process.stdin.pause();
        process.stdout.write("\n");
      });
    }
    if (!key) {
      printErr("No key supplied. Pipe a key on stdin or run this in a terminal.");
      return 1;
    }
    try {
      const api = new RepoOsApi({ port: parsed.port });
      await ensureServer(api);
      await api.requestOk("POST", "/api/model-providers/grok-build/key", { key });
      console.log("Grok Build API key saved.");
      return 0;
    } catch (error) {
      printErr((error as RepoOsApiError).message);
      return 1;
    }
  }
  if (sub === "register" || sub === "unregister") {
    let name: string | undefined;
    let wakeMethod: string | undefined;
    let port: number | undefined;
    for (let i = 1; i < args.length; i++) {
      if (args[i] === "--as" && sub === "register") name = args[++i]?.trim();
      else if (args[i] === "--wake" && sub === "register") wakeMethod = args[++i]?.trim();
      else if (args[i] === "--port") port = Number(args[++i]);
      else {
        printErr(`Unknown argument: ${args[i]}`);
        return 1;
      }
      if (
        (args[i - 1] === "--as" && (!name || name.startsWith("--"))) ||
        (args[i - 1] === "--wake" && (!wakeMethod || wakeMethod.startsWith("--"))) ||
        (args[i - 1] === "--port" && (!Number.isInteger(port) || port! <= 0))
      ) {
        printErr("Invalid option value");
        return 1;
      }
    }
    const wakeEndpoint = wakeMethod?.startsWith("claude-rc:")
      ? process.env.CLAUDE_CODE_MESSAGING_SOCKET && process.env.CLAUDE_CODE_MESSAGING_TOKEN
        ? {
            socketPath: process.env.CLAUDE_CODE_MESSAGING_SOCKET,
            token: process.env.CLAUDE_CODE_MESSAGING_TOKEN,
            sessionRegistryPath: join(
              process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"),
              "sessions",
            ),
          }
        : null
      : undefined;
    if (wakeMethod?.startsWith("claude-rc:") && !wakeEndpoint) {
      printErr(
        "Register claude-rc from inside the target Claude Code session so its inbox socket is available",
      );
      return 1;
    }
    const api = new RepoOsApi({ port });
    try {
      await ensureServer(api);
      await api.requestOk(
        "POST",
        `/api/driver/${sub}`,
        name || wakeMethod
          ? {
              ...(name ? { name } : {}),
              ...(wakeMethod ? { wakeMethod } : {}),
              ...(wakeEndpoint ? { wakeEndpoint } : {}),
            }
          : {},
      );
      console.log(
        sub === "register" ? `Driver registered${name ? `: ${name}` : ""}` : "Driver unregistered",
      );
      return 0;
    } catch (e) {
      printErr((e as RepoOsApiError).message);
      return 1;
    }
  }
  if (sub !== "brief") {
    printErr(
      "Usage: repoos driver brief [--json] [--port N] | register [--as <name>] [--wake <method>] [--port N] | unregister [--port N] | wake-key grok-build",
    );
    return 1;
  }
  const { opts, error } = parseFlags(args.slice(1));
  if (error) {
    printErr(error);
    return 1;
  }
  const api = new RepoOsApi({ port: opts.port });
  try {
    await ensureServer(api);
    const data = await api.requestOk("GET", "/api/driver/brief");
    if (opts.json) {
      console.log(JSON.stringify(data, null, 2));
      return 0;
    }
    renderBrief(data as unknown as BriefView);
    return 0;
  } catch (e) {
    printErr((e as RepoOsApiError).message);
    return 1;
  }
}
