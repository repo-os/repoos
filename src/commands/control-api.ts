/**
 * Server-backed CLI commands (#0723) — start, pause, sync, review, done, message, etc.
 */
import { c } from "../cli/colors.js";
import { readFileSync } from "node:fs";
import {
  pollUntil,
  RepoOsApi,
  RepoOsApiError,
  isHtmlResponse,
  resolveControlPlaneBase,
  type ApiJson,
} from "../cli/repoos-api.js";
import { effectiveEngineerFromApi } from "../cli/effective-from-api.js";
import { HANDOFF_DEADLINE_MS } from "../server/handoff.js";
import { fmtDuration } from "./driver.js";
import {
  agentModelAllowRows,
  pauseAllowlistEntry,
  resumeAllowlistEntry,
  pairPauseInfo,
} from "../core/budget-allowlist.js";
import { findRepoRoot, loadConfig } from "../core/config.js";
import {
  isNewerGroup,
  normalizeAllowlistGroupPayload,
  readAllowlistGroup,
  writeAllowlistGroup,
} from "../core/allowlist-groups.js";
import { detectAgents } from "../core/detect.js";
import type { RepoOSConfig } from "../core/types.js";
import type { LandableCheck, LandableResult } from "../core/landable.js";
import type { HandoffStatus } from "../server/handoff-status.js";
import { effectiveSummaryJobStatus } from "../core/task-summary.js";

interface CommonOpts {
  json: boolean;
  wait: boolean;
  now: boolean;
  port?: number;
  /** `repoos hold`: free-text reason the task was parked (#0960). */
  reason?: string;
  /** `repoos hold`: ISO-8601 auto-release time (#0960). */
  until?: string;
  /** `repoos hold`: who placed the hold (#0960); defaults to "driver" server-side. */
  by?: string;
  /** `repoos unhold --start`: start the engineer after releasing the hold (#0960). */
  start?: boolean;
  /** `repoos start --force`: start even a held task (#0960). */
  force?: boolean;
}

function parseCommonFlags(args: string[]): { rest: string[]; opts: CommonOpts; error?: string } {
  const opts: CommonOpts = { json: false, wait: false, now: false };
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--json") opts.json = true;
    else if (a === "--wait") opts.wait = true;
    else if (a === "--now") opts.now = true;
    else if (a === "--reason") {
      const v = args[++i];
      if (v === undefined) return { rest, opts, error: "--reason requires a value" };
      opts.reason = v;
    } else if (a === "--until") {
      const v = args[++i];
      if (v === undefined) return { rest, opts, error: "--until requires a value" };
      opts.until = v;
    } else if (a === "--by") {
      const v = args[++i];
      if (v === undefined) return { rest, opts, error: "--by requires a value" };
      opts.by = v;
    } else if (a === "--start") opts.start = true;
    else if (a === "--force") opts.force = true;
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

function printJson(data: unknown): void {
  console.log(JSON.stringify(data, null, 2));
}

/**
 * Print the agent-driver budget allowlist so a driver can choose an allowed
 * pair before running `repoos override` (#0764). Reads the local config file —
 * no server round-trip.
 */
function printBudgetAllowlist(config: RepoOSConfig): void {
  const rows = config.budget?.allowlist ?? [];
  if (!rows.length) {
    console.log(
      c.dim(
        "  Budget allowlist: (empty — agent drivers are not restricted to any agent+model pair)",
      ),
    );
    return;
  }
  console.log(
    c.dim("  Budget allowlist for agent drivers — allowed agent + model pairs (paused shown):"),
  );
  const now = Date.now();
  for (const row of rows) {
    if (row.paused) {
      const info = pairPauseInfo(rows, row.cli, row.models[0] ?? "", now);
      if (!info.paused) {
        // `pausedUntil` has passed — the row is already selectable again.
        console.log(`  · ${row.cli} + ${row.models.join(", ")}`);
        continue;
      }
      const detail = [info.reason, info.until ? `until ${info.until}` : ""]
        .filter(Boolean)
        .join(", ");
      console.log(
        `  · ${row.cli} + ${row.models.join(", ")} ${c.yellow("(paused agent)")}${detail ? c.dim(` — ${detail}`) : ""}`,
      );
      continue;
    }
    for (const model of row.models) {
      const info = pairPauseInfo(rows, row.cli, model, now);
      const detail = [info.reason, info.until ? `until ${info.until}` : ""]
        .filter(Boolean)
        .join(", ");
      const suffix = info.paused
        ? ` ${c.yellow("(paused)")}${detail ? c.dim(` — ${detail}`) : ""}`
        : "";
      console.log(`  · ${row.cli} + ${model}${suffix}`);
    }
  }
  console.log(
    c.dim(
      "  Paused pairs are never selected. Resume with: repoos agents resume <agent> [--model <model>]",
    ),
  );
}

function printErr(message: string): void {
  console.error(c.red("  ✗ ") + message);
}

function getAtPath(obj: Record<string, unknown>, key: string): unknown {
  if (key in obj) return obj[key];
  const parts = key.split(".");
  let cur: unknown = obj;
  for (const part of parts) {
    if (!cur || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

function parseSetValue(raw: string): unknown {
  if (raw === "true") return true;
  if (raw === "false") return false;
  if (/^-?\d+$/.test(raw)) return Number(raw);
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

async function ensureServer(api: RepoOsApi): Promise<void> {
  if (!(await api.health())) {
    throw new RepoOsApiError(
      `Can't reach the RepoOS server at ${api.base}. Start it with \`repoos serve\`.`,
      0,
    );
  }
}

export async function cmdStart(args: string[]): Promise<number> {
  const { rest, opts, error } = parseCommonFlags(args);
  if (error) {
    printErr(error);
    return 1;
  }
  let fresh = false;
  const idParts: string[] = [];
  for (const a of rest) {
    if (a === "--fresh") fresh = true;
    else idParts.push(a);
  }
  const id = idParts[0];
  if (!id) {
    printErr("Usage: repoos start <id> [--fresh] [--force] [--json] [--port N]");
    return 1;
  }
  const api = new RepoOsApi({ port: opts.port });
  try {
    await ensureServer(api);
    const body: Record<string, unknown> = fresh ? { mode: "fresh" } : {};
    if (opts.force) body.force = true;
    const data = await api.requestOk("POST", `/api/tasks/${id}/start`, body);
    if (opts.json) printJson(data);
    else console.log(c.green("  ✓ ") + c.dim(`started #${id}`));
    return 0;
  } catch (e) {
    printErr((e as RepoOsApiError).message);
    return 1;
  }
}

export async function cmdHold(args: string[]): Promise<number> {
  const { rest, opts, error } = parseCommonFlags(args);
  if (error) {
    printErr(error);
    return 1;
  }
  const id = rest[0];
  if (!id) {
    printErr(
      'Usage: repoos hold <id> --reason "<text>" [--until <date>] [--by <who>] [--json] [--port N]',
    );
    return 1;
  }
  const api = new RepoOsApi({ port: opts.port });
  // #0960: the CLI still requires `--reason`. The HTTP hold route accepts a
  // missing reason (#1033). `--until` must be a real date or it would never
  // auto-release and become a permanent hold.
  if (!opts.reason || !opts.reason.trim()) {
    printErr("hold requires a --reason (free text documenting why the task is parked)");
    return 1;
  }
  if (opts.until !== undefined && !Number.isFinite(Date.parse(opts.until))) {
    printErr(
      `invalid --until "${opts.until}": must be an ISO-8601 date (e.g. 2026-12-01T00:00:00Z)`,
    );
    return 1;
  }
  try {
    await ensureServer(api);
    const body: Record<string, unknown> = {};
    // #0960: `--reason` documents why the task was parked — shown on the board.
    body.reason = opts.reason;
    if (opts.until !== undefined) body.until = opts.until;
    if (opts.by !== undefined) body.by = opts.by;
    const data = await api.requestOk("POST", `/api/tasks/${id}/hold`, body);
    if (opts.json) printJson(data);
    else {
      console.log(c.green("  ✓ ") + c.dim(`held #${id}`));
      if (opts.reason) console.log(c.dim(`    reason: ${opts.reason}`));
      if (opts.until) console.log(c.dim(`    releases: ${opts.until}`));
    }
    return 0;
  } catch (e) {
    printErr((e as RepoOsApiError).message);
    return 1;
  }
}

export async function cmdUnhold(args: string[]): Promise<number> {
  const { rest, opts, error } = parseCommonFlags(args);
  if (error) {
    printErr(error);
    return 1;
  }
  const id = rest[0];
  if (!id) {
    printErr("Usage: repoos unhold <id> [--start] [--json] [--port N]");
    return 1;
  }
  const api = new RepoOsApi({ port: opts.port });
  try {
    await ensureServer(api);
    const body: Record<string, unknown> = {};
    if (opts.start) body.start = true;
    const data = await api.requestOk("POST", `/api/tasks/${id}/unhold`, body);
    if (opts.json) printJson(data);
    else {
      console.log(c.green("  ✓ ") + c.dim(`released hold on #${id}`));
      if (opts.start) console.log(c.green("  ✓ ") + c.dim(`started #${id}`));
    }
    return 0;
  } catch (e) {
    printErr((e as RepoOsApiError).message);
    return 1;
  }
}

export async function cmdPause(args: string[]): Promise<number> {
  const { rest, opts, error } = parseCommonFlags(args);
  if (error) {
    printErr(error);
    return 1;
  }
  const id = rest[0];
  if (!id) {
    printErr("Usage: repoos pause <id> [--json] [--port N]");
    return 1;
  }
  const api = new RepoOsApi({ port: opts.port });
  try {
    await ensureServer(api);
    const data = await api.requestOk("POST", `/api/tasks/${id}/pause`, {});
    if (opts.json) printJson(data);
    else {
      console.log(c.green("  ✓ ") + c.dim(`paused #${id}`));
      console.log(
        c.dim(
          `    pause stops the current run only — to keep a task quiet for ALL automation, use \`repoos hold ${id} --reason "…"\``,
        ),
      );
    }
    return 0;
  } catch (e) {
    printErr((e as RepoOsApiError).message);
    return 1;
  }
}

/** Parse message sources before contacting the server, preserving option values verbatim. */
export function parseMessageInput(
  args: string[],
  stdin = { isTTY: process.stdin.isTTY, read: () => readFileSync(0, "utf8") },
): { id: string; text: string; opts: CommonOpts } {
  const opts: CommonOpts = { json: false, wait: false, now: false };
  let id: string | undefined;
  let source: "inline" | "stdin" | "file" | "message" | undefined;
  let value = "";
  const choose = (next: typeof source, input: string) => {
    if (source && !(source === "inline" && next === "inline"))
      throw new Error("Use only one message input source");
    value = source === "inline" ? `${value} ${input}` : input;
    source = next;
  };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--json") opts.json = true;
    else if (arg === "--now") opts.now = true;
    else if (arg === "--port") {
      const port = Number(args[++i]);
      if (!Number.isInteger(port) || port <= 0)
        throw new Error("--port requires a positive integer");
      opts.port = port;
    } else if (arg === "--message" || arg === "--file" || arg === "--message-file") {
      const input = args[++i];
      if (input === undefined || input.startsWith("--")) throw new Error(`${arg} requires a value`);
      choose(arg === "--message" ? "message" : "file", input);
    } else if (arg.startsWith("--")) throw new Error(`Unknown flag: ${arg}`);
    else if (!id) {
      if (arg === "-") throw new Error("A task id is required before stdin");
      id = arg;
    } else if (arg === "-") choose("stdin", "-");
    else choose("inline", arg);
  }
  if (!id) throw new Error("A task id is required");
  if (!source && !stdin.isTTY) source = "stdin";
  if (source === "stdin" || (source === "file" && value === "-")) {
    if (stdin.isTTY) throw new Error("No stdin provided; pipe a message or use a heredoc");
    try {
      value = stdin.read();
    } catch (e) {
      throw new Error(`Could not read stdin: ${(e as Error).message}`);
    }
  } else if (source === "file") {
    try {
      value = readFileSync(value, "utf8");
    } catch (e) {
      throw new Error(`Could not read message file: ${(e as Error).message}`);
    }
  }
  const text = value.trim();
  if (!text) throw new Error("Message cannot be empty or whitespace-only");
  return { id, text, opts };
}

function messageSummary(text: string): string {
  return `${text.length} characters: ${text.split(/\r?\n/, 1)[0]}`;
}

export async function cmdMessage(
  args: string[],
  stdin?: Parameters<typeof parseMessageInput>[1],
): Promise<number> {
  let input: ReturnType<typeof parseMessageInput>;
  try {
    input = parseMessageInput(args, stdin);
  } catch (e) {
    printErr((e as Error).message);
    return 1;
  }
  const { id, text, opts } = input;
  const api = new RepoOsApi({ port: opts.port });
  try {
    await ensureServer(api);
    const data = await api.requestOk("POST", `/api/tasks/${id}/message`, {
      text,
      ...(opts.now ? { now: true } : {}),
    });
    if (opts.json) printJson(data);
    else if (data?.queued) {
      const why = data.now
        ? (data.reason ?? "agent still busy after the interrupt")
        : "agent busy — delivers when the turn ends";
      console.log(
        c.green("  ✓ ") + c.dim(`message queued to #${id} (${why}) — ${messageSummary(text)}`),
      );
    } else if (data?.deliveredNow) {
      const how = data.interrupted ? " (interrupted the running turn)" : " (agent was idle)";
      console.log(
        c.green("  ✓ ") + c.dim(`message delivered now to #${id}${how} — ${messageSummary(text)}`),
      );
    } else {
      console.log(c.green("  ✓ ") + c.dim(`message sent to #${id} — ${messageSummary(text)}`));
    }
    return 0;
  } catch (e) {
    printErr((e as RepoOsApiError).message);
    return 1;
  }
}

/** `repoos send-back` — reopen, start the engineer, then deliver feedback. */
export async function cmdSendBack(
  args: string[],
  stdin?: Parameters<typeof parseMessageInput>[1],
): Promise<number> {
  let input: ReturnType<typeof parseMessageInput>;
  try {
    input = parseMessageInput(args, stdin);
  } catch (e) {
    printErr((e as Error).message);
    return 1;
  }
  const { id, text: message, opts } = input;
  if (opts.now) {
    printErr(
      "repoos send-back does not support --now; feedback is queued after the engineer starts",
    );
    return 1;
  }
  const api = new RepoOsApi({ port: opts.port });
  try {
    await ensureServer(api);
    const data = await api.requestOk("POST", `/api/tasks/${id}/send-back`, { message });
    if (opts.json) printJson(data);
    else {
      console.log(c.green("  ✓ ") + c.dim(`moved #${id} to active`));
      console.log(c.green("  ✓ ") + c.dim(`started engineer on #${id}`));
      console.log(c.green("  ✓ ") + c.dim(`queued message to #${id} — ${messageSummary(message)}`));
    }
    return 0;
  } catch (e) {
    printErr(`send-back failed: ${(e as RepoOsApiError).message}`);
    return 1;
  }
}

export async function cmdReviewAgain(args: string[]): Promise<number> {
  const { rest, opts, error } = parseCommonFlags(args);
  if (error) {
    printErr(error);
    return 1;
  }
  const id = rest[0];
  if (!id) {
    printErr("Usage: repoos review again <id> [--json] [--port N]");
    return 1;
  }
  const api = new RepoOsApi({ port: opts.port });
  try {
    await ensureServer(api);
    const res = await api.request("POST", `/api/tasks/${id}/review/again`, {});
    const body = res.body;
    if (res.status === 200 && body.ok === true) {
      if (opts.json) printJson(body);
      else console.log(c.green("  ✓ ") + c.dim(`review started for #${id}`));
      return 0;
    }
    const errText =
      typeof body.error === "string" && body.error.trim()
        ? body.error.trim()
        : `review again refused (HTTP ${res.status})`;
    if (opts.json) printJson({ ok: false, error: errText, status: res.status, ...body });
    else printErr(errText);
    return 1;
  } catch (e) {
    printErr((e as RepoOsApiError).message);
    return 1;
  }
}

export async function cmdReview(args: string[]): Promise<number> {
  if (args[0] === "keep") {
    const { rest, opts, error } = parseCommonFlags(args.slice(1));
    const id = rest[0];
    if (error || !id) {
      printErr(error ?? "Usage: repoos review keep <id> [--json] [--port N]");
      return 1;
    }
    try {
      const api = new RepoOsApi({ port: opts.port });
      await ensureServer(api);
      const res = await api.requestOk("POST", `/api/tasks/${id}/review/keep`, {});
      if (opts.json) printJson(res);
      else console.log(c.green("  ✓ ") + c.dim(`kept review verdict for #${id}`));
      return 0;
    } catch (e) {
      printErr((e as RepoOsApiError).message);
      return 1;
    }
  }
  if (args[0] === "followup") {
    const { rest, opts, error } = parseCommonFlags(args.slice(1));
    const id = rest[0];
    if (error || !id) {
      printErr(error ?? "Usage: repoos review followup <id> [--json] [--port N]");
      return 1;
    }
    try {
      const api = new RepoOsApi({ port: opts.port });
      await ensureServer(api);
      const res = await api.requestOk("POST", `/api/tasks/${id}/review/followup`, {});
      if (opts.json) printJson(res);
      else console.log(c.green("  ✓ ") + c.dim(`created follow-up for #${id}`));
      return 0;
    } catch (e) {
      printErr((e as RepoOsApiError).message);
      return 1;
    }
  }
  if (args[0] === "again") {
    return cmdReviewAgain(args.slice(1));
  }
  if (args[0] === "cancel") {
    const { rest, opts, error } = parseCommonFlags(args.slice(1));
    const id = rest[0];
    if (error || !id) {
      printErr(error ?? "Usage: repoos review cancel <id> [--json] [--port N]");
      return 1;
    }
    try {
      const api = new RepoOsApi({ port: opts.port });
      await ensureServer(api);
      const data = await api.requestOk("PATCH", `/api/tasks/${id}`, { status: "active" });
      if (opts.json) printJson(data);
      else
        console.log(c.green("  ✓ ") + c.dim(`review/handoff cancelled for #${id}; task is active`));
      return 0;
    } catch (e) {
      printErr((e as RepoOsApiError).message);
      return 1;
    }
  }
  const { rest, opts, error } = parseCommonFlags(args);
  if (error) {
    printErr(error);
    return 1;
  }
  const id = rest[0];
  if (!id) {
    printErr("Usage: repoos review <id> [--wait] [--json] [--port N]");
    return 1;
  }
  const wait = opts.wait || !opts.json;
  const api = new RepoOsApi({ port: opts.port });
  try {
    await ensureServer(api);
    const started = await api.request("PATCH", `/api/tasks/${id}`, {
      status: "review",
      origin: "cli-review",
    });
    if (started.status !== 202) {
      throw new RepoOsApiError(
        started.body.error ?? `handoff request failed (${started.status})`,
        started.status,
        started.body,
      );
    }
    if (!wait) {
      if (opts.json) printJson({ ok: true, pendingHandoff: true, task: started.body });
      else console.log(c.green("  ✓ ") + c.dim(`handoff started for #${id} (use --wait to block)`));
      return 0;
    }
    const outcome = await waitForReviewHandoff(api, id, {
      timeoutMs: HANDOFF_DEADLINE_MS,
      onProgress: (step) => {
        if (!opts.json) console.log(c.dim(`  … handoff: ${step}`));
      },
    });
    if (outcome.kind === "success") {
      if (opts.json) printJson({ ok: true, task: outcome.task });
      else console.log(c.green("  ✓ ") + c.dim(`#${id} is in review`));
      return 0;
    }
    if (outcome.kind === "failure") {
      const message = `handoff stopped at ${outcome.step}: ${outcome.reason}`;
      if (opts.json) printJson({ ok: false, pendingHandoff: false, failure: outcome });
      else printErr(message);
      return 1;
    }
    const timeoutMessage = `handoff for #${id} is still running — check with repoos show ${id}`;
    if (opts.json)
      printJson({ ok: false, pendingHandoff: true, stillRunning: true, error: timeoutMessage });
    else printErr(timeoutMessage);
    return 1;
  } catch (e) {
    printErr((e as RepoOsApiError).message);
    return 1;
  }
}

type ReviewWaitApi = Pick<RepoOsApi, "requestOk">;
export type ReviewHandoffOutcome =
  | { kind: "success"; task: ApiJson }
  | { kind: "failure"; step: string; reason: string }
  | { kind: "timeout" };

/** Wait for the server's durable finalization outcome; pendingHandoff can clear before it is logged. */
export async function waitForReviewHandoff(
  api: ReviewWaitApi,
  id: string,
  opts: { timeoutMs?: number; intervalMs?: number; onProgress?: (step: string) => void } = {},
): Promise<ReviewHandoffOutcome> {
  const deadline = Date.now() + (opts.timeoutMs ?? HANDOFF_DEADLINE_MS);
  const intervalMs = opts.intervalMs ?? 500;
  let shownProgress = "";
  while (Date.now() < deadline) {
    const task = await api.requestOk("GET", `/api/tasks/${id}`);
    if (task.status === "review") return { kind: "success", task };
    const logs = await api.requestOk("GET", `/api/tasks/${id}/logs`);
    const entries = Array.isArray(logs.logs) ? logs.logs : [];
    const messages = entries
      .map((entry) => (entry && typeof entry === "object" ? (entry as ApiJson).message : null))
      .filter((message): message is string => typeof message === "string");
    // Logs are newest-first. Ignore terminal records from an earlier attempt;
    // the current attempt begins at its most recent "started" marker.
    const startIndex = messages.findIndex((message) =>
      message.startsWith("Server finalization started"),
    );
    const currentMessages = startIndex >= 0 ? messages.slice(0, startIndex) : messages;
    const final = currentMessages.find((message) =>
      message.startsWith("✗ Server finalization stopped at "),
    );
    if (final) {
      const match = final.match(
        /^✗ Server finalization stopped at ([^:]+): (.*?)(?:\. The task stays|\. The same worktree|$)/,
      );
      return match
        ? { kind: "failure", step: match[1]!, reason: match[2]! }
        : { kind: "failure", step: "unknown", reason: final };
    }
    const progress = currentMessages.find((message) => message.startsWith("Server finalization: "));
    if (progress && progress !== shownProgress) {
      shownProgress = progress;
      opts.onProgress?.(progress.slice("Server finalization: ".length));
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  return { kind: "timeout" };
}

export async function cmdIntegration(args: string[]): Promise<number> {
  const { rest, opts, error } = parseCommonFlags(args);
  if (error) {
    printErr(error);
    return 1;
  }
  const action = rest[0] ?? "list";
  const id = rest[1];
  const api = new RepoOsApi({ port: opts.port });
  try {
    await ensureServer(api);
    const path =
      action === "get" && id
        ? `/api/tasks/${id}/integration-job`
        : action === "retry" && id
          ? `/api/integration/pipeline/retry/${id}`
          : action === "refresh-install" && id
            ? `/api/integration/pipeline/refresh-install/${id}`
            : action === "list"
              ? "/api/integration-jobs"
              : action === "pipeline"
                ? "/api/integration/pipeline"
                : "";
    if (!path) {
      printErr(
        "Usage: repoos integration list|pipeline|get <id>|retry <id>|refresh-install <id> [--json] [--port N]",
      );
      return 1;
    }
    const result = await api.request(
      action === "retry" || action === "refresh-install" ? "POST" : "GET",
      path,
      action === "retry" || action === "refresh-install" ? {} : undefined,
    );
    // A 200 whose body is the SPA catch-all HTML is not success — say so.
    if (isHtmlResponse(result.body)) {
      printErr(String(result.body.error ?? `HTTP ${result.status}`));
      return 1;
    }
    if (opts.json) printJson({ status: result.status, ...result.body });
    else if (result.status >= 200 && result.status < 300) printJson(result.body);
    else printErr(result.body.error ?? `HTTP ${result.status}`);
    return result.status >= 200 && result.status < 300 ? 0 : 1;
  } catch (e) {
    printErr((e as RepoOsApiError).message);
    return 1;
  }
}

export async function cmdAttention(args: string[]): Promise<number> {
  const { rest, opts, error } = parseCommonFlags(args);
  if (error) {
    printErr(error);
    return 1;
  }
  const action = rest[0] ?? "list";
  const api = new RepoOsApi({ port: opts.port });
  try {
    await ensureServer(api);
    let result: { status: number; body: ApiJson };
    if (action === "list") result = await api.request("GET", "/api/attention");
    else if (action === "dismiss" && rest[1])
      result = await api.request("POST", `/api/tasks/${rest[1]}/needs-input/dismiss`, {});
    else {
      printErr("Usage: repoos attention list|dismiss <task-id> [--json] [--port N]");
      return 1;
    }
    // A 200 whose body is the SPA catch-all HTML is not success — say so.
    if (isHtmlResponse(result.body)) {
      printErr(String(result.body.error ?? `HTTP ${result.status}`));
      return 1;
    }
    if (opts.json) printJson({ status: result.status, ...result.body });
    else if (result.status >= 200 && result.status < 300) printJson(result.body);
    else printErr(result.body.error ?? `HTTP ${result.status}`);
    return result.status >= 200 && result.status < 300 ? 0 : 1;
  } catch (e) {
    printErr((e as RepoOsApiError).message);
    return 1;
  }
}

/** Merge main into the task branch (drawer "Sync with main"). */
export async function cmdSync(args: string[]): Promise<number> {
  const { rest, opts, error } = parseCommonFlags(args);
  if (error) {
    printErr(error);
    return 1;
  }
  const id = rest[0];
  if (!id) {
    printErr("Usage: repoos sync <id> [--json] [--port N]");
    return 1;
  }
  const api = new RepoOsApi({ port: opts.port });
  try {
    await ensureServer(api);
    const res = await api.request("POST", `/api/tasks/${id}/sync`, {});
    const body = res.body;
    const ok = body.ok === true && res.status === 200;
    if (ok) {
      if (opts.json) printJson(body);
      else console.log(c.green("  ✓ ") + c.dim(`synced #${id} with main`));
      return 0;
    }
    if (opts.json) {
      printJson(body);
    } else {
      const conflicts = Array.isArray(body.conflicts)
        ? body.conflicts.filter((p): p is string => typeof p === "string")
        : [];
      const errText =
        typeof body.error === "string" && body.error.trim()
          ? body.error.trim()
          : conflicts.length
            ? `merge conflict in ${conflicts.join(", ")}`
            : `sync refused (HTTP ${res.status})`;
      printErr(errText);
      for (const path of conflicts) console.error(c.dim(`    · ${path}`));
    }
    return 1;
  } catch (e) {
    printErr((e as RepoOsApiError).message);
    return 1;
  }
}

/** Refresh the current review tree's UI evidence without an engineer turn. */
export async function cmdVerify(args: string[]): Promise<number> {
  const { rest, opts, error } = parseCommonFlags(args);
  if (error) return (printErr(error), 1);
  const id = rest[0];
  if (!id) return (printErr("Usage: repoos verify <id> [--json] [--port N]"), 1);
  const api = new RepoOsApi({ port: opts.port });
  try {
    await ensureServer(api);
    const result = await api.requestOk("POST", `/api/tasks/${id}/verify`, {});
    if (opts.json) printJson(result);
    else {
      if (result.ok === false) {
        console.log(
          c.yellow("  ! ") +
            c.dim(
              `evidence refresh for #${id} finished with verification issues at ${result.headIdentity ?? "unknown HEAD"}`,
            ),
        );
      } else {
        console.log(
          c.green("  ✓ ") +
            c.dim(`evidence refreshed for #${id} at ${result.headIdentity ?? "unknown HEAD"}`),
        );
      }
      if (result.detail) console.log(`  ${result.detail}`);
      for (const line of Array.isArray(result.restored) ? result.restored : []) {
        console.log(c.yellow(`  · ${line}`));
      }
      if (Array.isArray(result.issues) && result.issues.length) {
        for (const issue of result.issues) console.log(c.yellow(`  · ${issue.message ?? issue}`));
      }
    }
    return result.ok === false ? 1 : 0;
  } catch (e) {
    printErr((e as RepoOsApiError).message);
    return 1;
  }
}

export async function cmdDone(args: string[]): Promise<number> {
  const { rest, opts, error } = parseCommonFlags(args);
  if (error) {
    printErr(error);
    return 1;
  }
  let commitDirty = false;
  let cancel = false;
  const idParts: string[] = [];
  for (const a of rest) {
    if (a === "--commit-dirty") commitDirty = true;
    else if (a === "--cancel") cancel = true;
    else idParts.push(a);
  }
  const id = idParts[0];
  if (!id) {
    printErr("Usage: repoos done <id> [--cancel] [--commit-dirty] [--wait] [--json] [--port N]");
    return 1;
  }
  const wait = opts.wait || !opts.json;
  const api = new RepoOsApi({ port: opts.port });
  try {
    await ensureServer(api);
    if (cancel) {
      const result = await api.request("POST", `/api/tasks/${id}/done/cancel`, {});
      if (isHtmlResponse(result.body)) {
        printErr(String(result.body.error ?? `HTTP ${result.status}`));
        return 1;
      }
      const message =
        result.body.error ??
        (result.status === 409
          ? "close-out is still shutting down; check again shortly"
          : result.status >= 200 && result.status < 300
            ? `close-out cancellation returned HTTP ${result.status}`
            : `HTTP ${result.status}`);
      if (opts.json) printJson({ status: result.status, ...result.body });
      else
        console.log(
          `${result.status >= 200 && result.status < 300 ? c.green("  ✓ ") : c.yellow("  · ")}${message} (HTTP ${result.status})`,
        );
      return (result.status >= 200 && result.status < 300) || result.status === 409 ? 0 : 1;
    }
    const started = await api.request(
      "POST",
      `/api/tasks/${id}/done`,
      { commitDirty },
      { timeoutMs: 0 },
    );
    if (started.status === 409 && started.body.needsCommit) {
      throw new RepoOsApiError(
        started.body.error ?? "close-out blocked on dirty tree",
        409,
        started.body,
      );
    }
    // #0834: HEAD moved after handoff only by engineer self-check checkpoint
    // commits — the server started (or found already running) an automatic
    // gate + delta re-review instead of refusing, and close-out resumes itself
    // once the delta review is good to go. This is progress, not an error.
    if (started.status === 202 && started.body.checkpointRecovery) {
      const message = String(
        started.body.message ?? "checkpoint recovery started after engineer checkpoint commit(s)",
      );
      if (!wait) {
        if (opts.json) printJson(started.body);
        else console.log(c.green("  ✓ ") + c.dim(message));
        return 0;
      }
      if (!opts.json) console.log(c.dim(`  … ${message}\n`));
      // Keep waiting: the delta review re-enqueues close-out, and a bounce
      // back to `active` below ends the wait with the reviewer's verdict.
    } else if (started.status !== 200 || !started.body.ok) {
      throw new RepoOsApiError(
        started.body.error ?? `close-out refused (${started.status})`,
        started.status,
        started.body,
      );
    }
    if (!wait) {
      if (opts.json) printJson(started.body);
      else console.log(c.green("  ✓ ") + c.dim(`close-out enqueued for #${id}`));
      return 0;
    }
    // True once the task had a real close-out job — before that, a 404 + an
    // `active` task is the checkpoint-delta bounce (#0834), not a job hiccup.
    let jobSeen = false;
    const jobResult = await pollUntil(
      async () => {
        let jobRes: { status: number; body: ApiJson };
        try {
          jobRes = await api.request("GET", `/api/tasks/${id}/integration-job`);
        } catch {
          return null;
        }
        if (jobRes.status === 404) {
          const task = await api.requestOk("GET", `/api/tasks/${id}`);
          if (task.status === "done") return { phase: "done", task };
          // #0834: a failed checkpoint delta review bounces the task back to
          // `active` and no job will ever be enqueued for this wait — end it
          // with the verdict instead of spinning until the timeout.
          if (task.status === "active" && !jobSeen) {
            return {
              job: {
                taskId: id,
                phase: "failed",
                reason:
                  "the post-handoff delta review asked for changes — the task was returned to the engineer",
              },
            };
          }
          return null;
        }
        const phase = (jobRes.body.job as { phase?: string } | undefined)?.phase;
        jobSeen = true;
        if (phase === "done" || phase === "failed") return jobRes.body;
        if (phase) {
          if (!opts.json) {
            process.stdout.write(c.dim(`  … close-out: ${phase}\n`));
          }
        }
        return null;
      },
      // Close-out runs on the server and can legitimately take longer than any
      // CLI deadline. Keep waiting for its terminal result instead of reporting
      // a timeout while it may still land the task.
      { label: `close-out for #${id}`, timeoutMs: Infinity, intervalMs: 500 },
    );
    const phase = (jobResult.job as { phase?: string } | undefined)?.phase ?? "done";
    if (phase === "failed") {
      const reason =
        (jobResult.job as { reason?: string } | undefined)?.reason ?? "close-out failed";
      throw new RepoOsApiError(reason, 500, jobResult);
    }
    if (opts.json) printJson(jobResult);
    else console.log(c.green("  ✓ ") + c.dim(`#${id} moved to done`));
    return 0;
  } catch (e) {
    printErr((e as RepoOsApiError).message);
    return 1;
  }
}

export async function cmdApi(args: string[]): Promise<number> {
  const method = args.shift()?.toUpperCase();
  const path = args.shift();
  let rawBody: string | undefined;
  let port: number | undefined;
  while (args.length) {
    const flag = args.shift();
    if (flag === "--json") rawBody = args.shift();
    else if (flag === "--port") {
      const value = Number(args.shift());
      if (!Number.isInteger(value) || value <= 0) {
        printErr("--port requires a positive integer");
        return 1;
      }
      port = value;
    } else {
      printErr(`Unknown option: ${flag}`);
      return 1;
    }
  }
  if (!method || !path || !/^\/(?:api)(?:\/|$)/.test(path)) {
    printErr("Usage: repoos api <METHOD> /api/<path> [--json body] [--port N]");
    return 1;
  }
  let body: unknown;
  if (rawBody !== undefined) {
    try {
      body = JSON.parse(rawBody);
    } catch {
      printErr("--json must be valid JSON");
      return 1;
    }
  }
  try {
    const api = new RepoOsApi({ port });
    await ensureServer(api);
    const result = await api.request(method, path, body);
    // An HTML body is the SPA catch-all answering a wrong /api/ path with 200 —
    // report it as the failure it is, not as a successful JSON payload.
    if ((result.body as { htmlResponse?: boolean }).htmlResponse) {
      printErr(String((result.body as { error?: string }).error ?? "Non-JSON response"));
      return 1;
    }
    printJson({ status: result.status, ...result.body });
    return result.status >= 200 && result.status < 300 ? 0 : 1;
  } catch (e) {
    printErr((e as RepoOsApiError).message);
    return 1;
  }
}

export async function cmdOverride(args: string[]): Promise<number> {
  const { rest, opts, error } = parseCommonFlags(args);
  if (error) {
    printErr(error);
    return 1;
  }
  const wantsHelp = rest.includes("--help") || rest.includes("-h");
  const id = rest.find((a) => !a.startsWith("-"));
  if (!id || wantsHelp) {
    const { config } = resolveControlPlaneBase({ port: opts.port });
    console.log(
      c.cyan("Usage:") +
        " repoos override <id> [--cli <name>] [--model <model>] [--json] [--port N]",
    );
    printBudgetAllowlist(config);
    return wantsHelp ? 0 : 1;
  }
  let cli: string | undefined;
  let model: string | undefined;
  for (let i = 1; i < rest.length; i++) {
    if (rest[i] === "--cli") cli = rest[++i];
    else if (rest[i] === "--model") model = rest[++i];
  }
  if (!cli && !model) {
    printErr("Pass at least one of --cli or --model");
    return 1;
  }
  const api = new RepoOsApi({ port: opts.port });
  try {
    await ensureServer(api);
    const patch: Record<string, string> = {};
    if (cli) patch.cliOverride = cli;
    if (model) patch.modelOverride = model;
    const updated = await api.requestOk("PATCH", `/api/tasks/${id}`, patch);
    const configRes = await api.requestOk("GET", "/api/config");
    const agents =
      ((configRes.config as { agents?: unknown } | undefined)?.agents as
        | { name: string; cli: string; model: string; enabled: boolean }[]
        | undefined) ?? [];
    const effective = effectiveEngineerFromApi(agents, {
      agentOverride: updated.agentOverride as string | null | undefined,
      cliOverride: updated.cliOverride as string | null | undefined,
      modelOverride: updated.modelOverride as string | null | undefined,
    });
    const out = {
      ok: true,
      task: updated,
      effective: { name: effective.name, cli: effective.cli, model: effective.model },
    };
    if (opts.json) printJson(out);
    else {
      console.log(
        c.green("  ✓ ") +
          `effective engineer: ${effective.name} · ${effective.cli} · ${effective.model}`,
      );
    }
    return 0;
  } catch (e) {
    printErr((e as RepoOsApiError).message);
    return 1;
  }
}

export async function cmdPreview(args: string[]): Promise<number> {
  const { rest, opts, error } = parseCommonFlags(args);
  if (error) {
    printErr(error);
    return 1;
  }
  let stop = false;
  const idParts: string[] = [];
  for (const a of rest) {
    if (a === "--stop") stop = true;
    else idParts.push(a);
  }
  const id = idParts[0];
  if (!id) {
    printErr("Usage: repoos preview <id> [--stop] [--json] [--port N]");
    return 1;
  }
  const api = new RepoOsApi({ port: opts.port });
  try {
    await ensureServer(api);
    if (stop) {
      const data = await api.requestOk("POST", `/api/tasks/${id}/preview/stop`, {});
      if (opts.json) printJson(data);
      else console.log(c.green("  ✓ ") + c.dim(`preview stopped for #${id}`));
      return 0;
    }
    const data = await api.requestOk("POST", `/api/tasks/${id}/preview`, { target: "default" });
    if (opts.json) printJson(data);
    else
      console.log(
        c.green("  ✓ ") + c.dim(`preview: ${(data as { url?: string }).url ?? "started"}`),
      );
    return 0;
  } catch (e) {
    printErr((e as RepoOsApiError).message);
    return 1;
  }
}

/** One companion service as the dev-target API returns it (#0843). */
interface DevServiceLike {
  name: string;
  status: string;
  error?: string;
  pid?: number;
  port?: number;
  url?: string;
  log?: string[];
}

export async function cmdDev(args: string[]): Promise<number> {
  const { rest, opts, error } = parseCommonFlags(args);
  if (error) {
    printErr(error);
    return 1;
  }
  // `repoos dev list` · `repoos dev <name> start|stop|restart` · `repoos dev <name>`
  // The command run is ALWAYS the one declared in repoos.toml, resolved by name.
  // #0843: `--service <name>` scopes status/logs at one companion service.
  let service: string | undefined;
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (a === "--service") {
      service = rest[++i];
      if (!service) {
        printErr("--service requires a service name");
        return 1;
      }
      continue;
    }
    positional.push(a);
  }
  const sub = positional[0];
  if (!sub || sub === "list" || sub === "status") {
    const api = new RepoOsApi({ port: opts.port });
    try {
      await ensureServer(api);
      const data = (await api.requestOk("GET", "/api/dev/targets", undefined)) as {
        targets?: Array<{
          name: string;
          label: string;
          status: string;
          kind: string;
          url?: string;
          artifactPath?: string;
          error?: string;
          services?: DevServiceLike[];
        }>;
        errors?: string[];
      };
      if (opts.json) {
        printJson(data);
        return 0;
      }
      if (data.errors?.length) {
        for (const e of data.errors) console.log(c.yellow("  ! ") + c.dim(e));
      }
      const targets = data.targets ?? [];
      if (!targets.length) {
        console.log(c.dim("  no dev targets declared in repoos.toml ([[dev.targets]])"));
        return 0;
      }
      for (const t of targets) {
        const dot =
          t.status === "running"
            ? c.green("●")
            : t.status === "failed"
              ? c.red("●")
              : t.status === "starting"
                ? c.yellow("●")
                : c.dim("○");
        const target = t.url ?? t.artifactPath ?? "";
        console.log(
          `  ${dot} ${t.name} ${c.dim(`[${t.kind}] ${t.status}`)}${target ? c.dim(` ${target}`) : ""}`,
        );
        if (t.error) console.log(c.red(`      ${t.error}`));
        // #0843: companion services render as sub-rows with their own state —
        // the real port the service was given, not a placeholder.
        for (const s of t.services ?? []) {
          const sDot =
            s.status === "running"
              ? c.green("●")
              : s.status === "failed"
                ? c.red("●")
                : s.status === "starting"
                  ? c.yellow("●")
                  : c.dim("○");
          const port = typeof s.port === "number" ? ` :${s.port}` : "";
          console.log(
            `    ${sDot} ${c.dim("service")} ${s.name}${port} ${c.dim(String(s.status))}`,
          );
          if (s.error) console.log(c.red(`        ${s.error}`));
        }
      }
      return 0;
    } catch (e) {
      printErr((e as RepoOsApiError).message);
      return 1;
    }
  }

  const name = sub;
  const action = positional[1] ?? "status";
  const valid = ["start", "stop", "restart", "status", "logs"];
  if (!valid.includes(action)) {
    printErr(
      "Usage: repoos dev [list] · repoos dev <name> start|stop|restart|status|logs [--service <name>] [--json] [--port N]",
    );
    return 1;
  }
  const api = new RepoOsApi({ port: opts.port });
  try {
    await ensureServer(api);
    const base = `/api/dev/targets/${encodeURIComponent(name)}`;
    if (action === "start" || action === "stop" || action === "restart") {
      const data = (await api.requestOk("POST", `${base}/${action}`, {})) as {
        target?: { status?: string; error?: string; url?: string };
      };
      if (opts.json) {
        printJson(data);
        return 0;
      }
      if (data.target?.error) {
        printErr(`dev target "${name}" ${data.target.status}: ${data.target.error}`);
        return 1;
      }
      console.log(
        c.green("  ✓ ") +
          c.dim(
            `dev target "${name}" ${data.target?.status ?? action}${data.target?.url ? ` ${data.target.url}` : ""}`,
          ),
      );
      return 0;
    }
    if (action === "status" || action === "logs") {
      const data = (await api.requestOk("GET", base, undefined)) as {
        target?: {
          status?: string;
          error?: string;
          log?: string[];
          services?: DevServiceLike[];
        };
      };
      if (opts.json) {
        printJson(data);
        return 0;
      }
      // #0843: `--service <name>` shows one companion service instead of the
      // target — its state and, for `logs`, its own captured output.
      if (service) {
        const svc = data.target?.services?.find((s) => s.name === service);
        if (!svc) {
          printErr(
            `dev target "${name}" has no service "${service}"` +
              (data.target?.services?.length
                ? ` (declared: ${data.target.services.map((s) => s.name).join(", ")})`
                : " (no services declared)"),
          );
          return 1;
        }
        console.log(c.dim(`  ${name}/${service}: ${svc.status}`));
        if (typeof svc.port === "number") console.log(c.dim(`  port ${svc.port}`));
        if (svc.error) console.log(c.red(`  ${svc.error}`));
        if (action === "logs") {
          for (const line of svc.log ?? []) console.log(`  ${line}`);
        }
        return 0;
      }
      console.log(c.dim(`  ${name}: ${data.target?.status ?? "unknown"}`));
      if (data.target?.error) console.log(c.red(`  ${data.target.error}`));
      if (action === "logs") {
        for (const line of data.target?.log ?? []) console.log(`  ${line}`);
      }
      return 0;
    }
    return 0;
  } catch (e) {
    printErr((e as RepoOsApiError).message);
    return 1;
  }
}

export async function cmdConfig(args: string[]): Promise<number> {
  const { rest, opts, error } = parseCommonFlags(args);
  if (error) {
    printErr(error);
    return 1;
  }
  const sub = rest[0];
  const key = rest[1];
  const valueRaw = rest.slice(2).join(" ");
  if (sub !== "get" && sub !== "set") {
    printErr("Usage: repoos config get|set <key> [value] [--json] [--port N]");
    return 1;
  }
  const api = new RepoOsApi({ port: opts.port });
  try {
    await ensureServer(api);
    if (sub === "get") {
      if (!key) {
        printErr("Usage: repoos config get <key>");
        return 1;
      }
      const data = await api.requestOk("GET", "/api/config");
      const config = (data.config ?? {}) as Record<string, unknown>;
      const val = getAtPath(config, key);
      if (opts.json) printJson({ key, value: val });
      else console.log(val === undefined ? c.dim("(not set)") : String(val));
      return 0;
    }
    if (!key || !valueRaw) {
      printErr("Usage: repoos config set <key> <value>");
      return 1;
    }
    const patch = { [key]: parseSetValue(valueRaw) };
    try {
      const data = await api.requestOk("PATCH", "/api/config", patch);
      if (opts.json) printJson(data);
      else console.log(c.green("  ✓ ") + c.dim(`set ${key}`));
      return 0;
    } catch (e) {
      // The server rejects a patch with no recognized fields — from this
      // command that always means the key name is not a RepoOS setting.
      if (e instanceof RepoOsApiError && e.message === "No valid fields to update") {
        printErr(unknownConfigKeyMessage(key));
        return 1;
      }
      throw e;
    }
  } catch (e) {
    printErr((e as RepoOsApiError).message);
    return 1;
  }
}

export async function cmdRunners(args: string[]): Promise<number> {
  if (args[0] === "capture-check") {
    const { cmdRunnersCaptureCheck } = await import("./runner-engineer.js");
    return cmdRunnersCaptureCheck(args);
  }
  if (args[0] === "check") {
    const { cmdRunnersCheck } = await import("./runner-engineer.js");
    return cmdRunnersCheck(args);
  }
  if (args[0] === "setup") {
    const { cmdRunnersSetup } = await import("./runner-engineer.js");
    return cmdRunnersSetup(args);
  }
  const { rest, opts, error } = parseCommonFlags(args);
  if (error) {
    printErr(error);
    return 1;
  }
  const probe = rest.includes("--probe");
  const api = new RepoOsApi({ port: opts.port });
  try {
    await ensureServer(api);
    let status = await api.requestOk("GET", "/api/remote-validation/status");
    let test: ApiJson | undefined;
    if (probe) {
      test = await api.requestOk("POST", "/api/remote-validation/test", {});
      // The probe is async on the server; re-read so the printed host states
      // include the fresh memory-pressure samples (#0901).
      status = await api.requestOk("GET", "/api/remote-validation/status");
    }
    const out = probe ? { status, test } : status;
    if (opts.json) printJson(out);
    else {
      const rv = status as unknown as {
        enabled?: boolean;
        hosts?: Array<{
          host: string;
          healthy: boolean;
          probed: boolean;
          inFlight: number;
          maxConcurrent: number;
          activeRuns?: Array<{
            taskId: string;
            kind?: string;
            stage?: string | null;
            startedAt: string;
            elapsedMs?: number;
            phases?: Array<{
              phase: string;
              startedAt: string;
              endedAt?: string;
              durationMs?: number;
            }>;
          }>;
          queuedRuns?: Array<{
            taskId: string;
            kind: string;
            host: string;
            position: number;
            waitedMs: number;
            blockers?: Array<{ taskId: string; kind: string; host: string; elapsedMs: number }>;
          }>;
          /** Runner memory health from the probe (#0901). */
          pressure?: {
            state?: string;
            reason?: string | null;
            fix?: string | null;
            recheckCommand?: string | null;
          };
        }>;
      };
      console.log(c.dim("  remote validation:"), rv.enabled ? "on" : "off");
      if (probe && test) {
        console.log(c.dim("  probe:"), (test as { ok?: boolean }).ok ? "ok" : "failed");
      }
      // Same run + queue detail the Runners tab shows (#0897): which host is
      // busy with what, and why a validation is waiting instead of running.
      // Host state carries the memory-pressure banner from #0901 too.
      const now = Date.now();
      for (const h of rv.hosts ?? []) {
        const pressure = h.pressure;
        const memory =
          pressure?.state === "pressured"
            ? c.red(" · MEMORY PRESSURE")
            : pressure?.state === "healthy"
              ? c.green(" · memory healthy")
              : "";
        const state = h.healthy ? "ready" : h.probed ? "unavailable" : "unprobed";
        console.log(
          `  ${h.host} ${state}${memory} ${c.dim(`(${h.inFlight}/${h.maxConcurrent} running)`)}`,
        );
        if (pressure?.state === "pressured") {
          if (pressure.reason) console.log(c.yellow(`    ${pressure.reason}`));
          if (pressure.fix) console.log(c.yellow(`    fix: ${pressure.fix}`));
          console.log(
            c.dim(`    re-check: ${pressure.recheckCommand ?? "repoos runners --probe"}`),
          );
        }
        for (const r of h.activeRuns ?? []) {
          const elapsed = r.elapsedMs ?? Math.max(0, now - Date.parse(r.startedAt));
          const phases = (r.phases ?? [])
            .map((p) => {
              const ms =
                p.durationMs ??
                (p.endedAt
                  ? Date.parse(p.endedAt) - Date.parse(p.startedAt)
                  : Math.max(0, now - Date.parse(p.startedAt)));
              return `${p.phase} ${fmtDuration(ms)}`;
            })
            .join(" · ");
          console.log(
            c.dim(
              `    running #${r.taskId} ${r.kind ?? "checks"}${r.stage ? ` · ${r.stage}` : ""} · ${fmtDuration(elapsed)}`,
            ) + (phases ? c.dim(` (${phases})`) : ""),
          );
        }
        for (const q of h.queuedRuns ?? []) {
          console.log(
            c.yellow(
              `    queued #${q.taskId} ${q.kind} on ${q.host || h.host} — position ${q.position}, waiting ${fmtDuration(q.waitedMs)}`,
            ),
          );
          if (q.blockers?.length) {
            console.log(
              c.dim(
                `      ahead: ${q.blockers
                  .map((b) => `#${b.taskId} ${b.kind} on ${b.host} (${fmtDuration(b.elapsedMs)})`)
                  .join(", ")}`,
              ),
            );
          }
        }
      }
    }
    return 0;
  } catch (e) {
    printErr((e as RepoOsApiError).message);
    return 1;
  }
}

export async function cmdAgentsRunning(args: string[]): Promise<number> {
  if (args.includes("--help") || args.includes("-h")) {
    console.log(c.cyan("Usage:") + " repoos agents [list] [--json] [--port N]");
    console.log(c.cyan("       ") + ` ${AGENTS_PAUSE_USAGE}`);
    return 0;
  }
  if (args[0] === "pause" || args[0] === "resume") {
    return cmdAgentsPauseResume(args[0], args.slice(1));
  }
  const { opts, error } = parseCommonFlags(args);
  if (error) {
    printErr(error);
    return 1;
  }
  const api = new RepoOsApi({ port: opts.port });
  try {
    await ensureServer(api);
    const data = await api.requestOk("GET", "/api/agents/running");
    if (opts.json) printJson(data);
    else {
      const agents = (data.agents ?? []) as Array<{ taskId?: string; role?: string }>;
      if (!agents.length) console.log(c.dim("  (no agents running)"));
      else {
        for (const a of agents) {
          console.log(`  #${a.taskId ?? "?"} · ${a.role ?? "agent"}`);
        }
      }
    }
    return 0;
  } catch (e) {
    printErr((e as RepoOsApiError).message);
    return 1;
  }
}

const AGENTS_PAUSE_USAGE =
  'Usage: repoos agents pause|resume <agent> [--model <model>] [--until <date>] [--reason "..."] [--json] [--port N]';

/**
 * `repoos agents pause|resume` (#0850): pause an allowlist agent or one model
 * without removing the row, or resume it. Writes through PATCH /api/config so
 * the running server (and its Budget Controls tab) sees the change live.
 */
async function cmdAgentsPauseResume(mode: "pause" | "resume", args: string[]): Promise<number> {
  const { rest, opts, error } = parseCommonFlags(args);
  if (error) {
    printErr(error);
    return 1;
  }
  let model: string | undefined;
  // `--reason` and `--until` are shared flags (hold uses them too) and
  // parseCommonFlags already consumed them. Reading them again from `rest`
  // dropped the pause reason on `repoos agents pause`.
  let until = opts.until;
  let reason = opts.reason;
  let agent = "";
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (a === "--help" || a === "-h") {
      console.log(c.cyan("Usage:") + ` ${AGENTS_PAUSE_USAGE}`);
      return 0;
    }
    if (a === "--model") model = rest[++i];
    else if (!a.startsWith("-") && !agent) agent = a;
  }
  if (!agent) {
    printErr(AGENTS_PAUSE_USAGE);
    return 1;
  }
  if (mode === "resume" && until) {
    printErr("--until is only meaningful with `pause`");
    return 1;
  }
  const api = new RepoOsApi({ port: opts.port });
  try {
    await ensureServer(api);
    // A grouped project shares pause state with its group, so `agents pause`
    // and `allowlist pause` must not diverge (#1132).
    return await runAllowlistPauseResume(api, mode, {
      cli: agent,
      model,
      until,
      reason,
      json: opts.json,
    });
  } catch (e) {
    printErr((e as RepoOsApiError).message);
    return 1;
  }
}

// ── Allowlist groups (#1132) ────────────────────────────────────────────────

const ALLOWLIST_USAGE =
  'Usage: repoos allowlist pause|resume <cli> [model] [--until <date>] [--reason "..."] [--no-propagate] [--json]';

interface GroupApplyCliResult {
  host?: string;
  projectName?: string;
  local?: boolean;
  status?: "applied" | "unreachable" | "refused";
  reason?: string;
  notLoggedIn?: string[];
}

interface GroupPauseResponse {
  ok?: boolean;
  group?: { name?: string; updatedAt?: string };
  results?: GroupApplyCliResult[];
}

function printGroupResults(results: GroupApplyCliResult[]): void {
  for (const result of results) {
    const where = result.local
      ? `${result.projectName ?? "this project"} (this machine)`
      : `${result.projectName ?? "RepoOS"} on ${result.host ?? "?"}`;
    const status = result.status ?? "applied";
    const mark =
      status === "applied" ? c.green("✓") : status === "unreachable" ? c.yellow("·") : c.red("✗");
    const detail = result.reason ? c.dim(` — ${result.reason}`) : "";
    console.log(`  ${mark} ${where}: ${status}${detail}`);
    if (result.notLoggedIn?.length) {
      console.log(
        c.dim(
          `      not logged in on that host: ${result.notLoggedIn.join(", ")} (logins are never synced)`,
        ),
      );
    }
  }
}

/**
 * Pause/resume one allowlist entry. A grouped project updates the group (and
 * the server propagates to every member); a project without a group keeps the
 * exact `PATCH /api/config` behaviour it had before #1132.
 */
async function runAllowlistPauseResume(
  api: RepoOsApi,
  mode: "pause" | "resume",
  target: {
    cli: string;
    model?: string;
    until?: string;
    reason?: string;
    json: boolean;
    noPropagate?: boolean;
  },
): Promise<number> {
  const configData = await api.requestOk("GET", "/api/config");
  const cfg = configData.config as Record<string, unknown> | undefined;
  const group =
    typeof cfg?.["budget.allowlistGroup"] === "string" ? cfg["budget.allowlistGroup"].trim() : "";
  const label = target.model ? `${target.cli} + ${target.model}` : `${target.cli} (all models)`;
  let projectRows = agentModelAllowRows(cfg?.["budget.allowlist"]);
  if (group) {
    const state = (await api.requestOk("GET", "/api/budget/allowlist-group?members=0")) as {
      group?: { allowlist?: Array<{ cli: string }> } | null;
      projectRows?: Array<{ cli: string; models: string[] }>;
    };
    projectRows = agentModelAllowRows(state.projectRows);
    // No group file yet means the first pause seeds the group from this
    // project's rows, so it still belongs to the group. Only a local-only CLI
    // in an existing group falls back to the project's committed rows.
    const inGroup =
      !state.group || state.group.allowlist?.some((row) => row.cli === target.cli) === true;
    if (!inGroup) {
      // A local-only entry is not group state; pause it in this repo's own rows.
      const localResult =
        mode === "pause"
          ? pauseAllowlistEntry(projectRows, {
              cli: target.cli,
              model: target.model,
              until: target.until,
              reason: target.reason,
            })
          : resumeAllowlistEntry(projectRows, { cli: target.cli, model: target.model });
      if ("error" in localResult) {
        printErr(localResult.error);
        return 1;
      }
      await api.requestOk("PATCH", "/api/config", { "budget.allowlist": localResult.rows });
      if (target.json) {
        printJson({
          ok: true,
          action: mode,
          agent: target.cli,
          model: target.model ?? null,
          rows: localResult.rows,
        });
      } else {
        console.log(
          c.green("  ✓ ") +
            c.dim(`${mode === "pause" ? "paused" : "resumed"} ${label} in this project only`),
        );
      }
      return 0;
    }
    const body: Record<string, unknown> = {
      action: mode,
      cli: target.cli,
      ...(target.model ? { model: target.model } : {}),
      ...(mode === "pause" && target.until ? { until: target.until } : {}),
      ...(target.reason ? { reason: target.reason } : {}),
      ...(target.noPropagate ? { propagate: false } : { wait: true }),
    };
    const data = (await api.requestOk(
      "POST",
      "/api/budget/allowlist-group/pause",
      body,
    )) as GroupPauseResponse;
    if (target.json) {
      printJson({ ok: true, action: mode, group, target: label, ...data });
      return 0;
    }
    console.log(
      c.green("  ✓ ") +
        c.dim(`${mode === "pause" ? "paused" : "resumed"} ${label} in allowlist group "${group}"`),
    );
    printGroupResults(data.results ?? []);
    return 0;
  }
  const rows = agentModelAllowRows(cfg?.["budget.allowlist"]);
  const result =
    mode === "pause"
      ? pauseAllowlistEntry(rows, {
          cli: target.cli,
          model: target.model,
          until: target.until,
          reason: target.reason,
        })
      : resumeAllowlistEntry(rows, { cli: target.cli, model: target.model });
  if ("error" in result) {
    printErr(result.error);
    return 1;
  }
  await api.requestOk("PATCH", "/api/config", { "budget.allowlist": result.rows });
  if (target.json) {
    printJson({
      ok: true,
      action: mode,
      agent: target.cli,
      model: target.model ?? null,
      rows: result.rows,
    });
  } else {
    console.log(c.green("  ✓ ") + c.dim(`${mode === "pause" ? "paused" : "resumed"} ${label}`));
  }
  return 0;
}

/** `repoos allowlist group apply` — the receiver a tailnet peer's SSH runs. */
async function cmdAllowlistGroupApply(args: string[]): Promise<number> {
  let payloadBase64 = "";
  let checkLogins = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--payload-base64") payloadBase64 = args[++i] ?? "";
    else if (a === "--check-logins") checkLogins = true;
    else if (a === "--json") {
      /* JSON is the only receiver output format */
    } else if (a === "--help" || a === "-h") {
      console.log(
        c.cyan("Usage:") +
          " repoos allowlist group apply --payload-base64 <b64> [--check-logins] [--json]",
      );
      return 0;
    }
  }
  const refuse = (reason: string): number => {
    printJson({ ok: true, applied: false, status: "refused", reason });
    return 0;
  };
  if (!payloadBase64.trim()) return refuse("missing --payload-base64");
  let parsedPayload: unknown;
  try {
    parsedPayload = JSON.parse(Buffer.from(payloadBase64.trim(), "base64").toString("utf8"));
  } catch {
    return refuse("payload is not base64-encoded JSON");
  }
  let root: string;
  try {
    root = findRepoRoot();
  } catch {
    return refuse("run this from a RepoOS project checkout");
  }
  let config: ReturnType<typeof loadConfig>;
  try {
    config = loadConfig(root);
  } catch (error) {
    return refuse(`could not read this project's config: ${(error as Error).message}`);
  }
  const localName = config.budget?.allowlistGroup;
  if (!localName) return refuse("this project is not in an allowlist group");
  const incoming = normalizeAllowlistGroupPayload(parsedPayload, localName);
  if (typeof incoming === "string") return refuse(incoming);
  const current = readAllowlistGroup(incoming.name);
  if (current === "invalid")
    return refuse(`local allowlist group "${incoming.name}" is unreadable`);
  if (!isNewerGroup(incoming, current)) {
    return refuse("this host already has a newer allowlist-group state");
  }
  writeAllowlistGroup(incoming);
  let notLoggedIn: string[] | undefined;
  if (checkLogins && incoming.allowlist.length) {
    const wanted = new Set(incoming.allowlist.map((row) => row.cli));
    try {
      const detected = await detectAgents({ probeAuth: true, versionTimeoutMs: 1200 });
      notLoggedIn = detected
        .filter((agent) => agent.cli && wanted.has(agent.cli) && agent.auth === false)
        .map((agent) => agent.cli as string);
    } catch {
      notLoggedIn = undefined;
    }
  }
  printJson({
    ok: true,
    applied: true,
    status: "applied",
    name: incoming.name,
    updatedAt: incoming.updatedAt,
    ...(notLoggedIn?.length ? { notLoggedIn } : {}),
  });
  return 0;
}

/** `repoos allowlist …` (#1132). */
export async function cmdAllowlist(args: string[]): Promise<number> {
  if (args.includes("--help") || args.includes("-h") || args.length === 0) {
    console.log(c.cyan("Usage:") + ` ${ALLOWLIST_USAGE}`);
    console.log(c.cyan("       ") + " repoos allowlist [show] [--json]");
    console.log(c.cyan("       ") + " repoos allowlist group show|apply …");
    return 0;
  }
  if (args[0] === "group") {
    if (args[1] === "apply") return cmdAllowlistGroupApply(args.slice(2));
    // `group show` is the same view as plain `show`.
    args = ["show", ...args.slice(2)];
  }
  const { rest, opts, error } = parseCommonFlags(args);
  if (error) {
    printErr(error);
    return 1;
  }
  const mode = rest[0] === "pause" || rest[0] === "resume" ? rest[0] : null;
  const api = new RepoOsApi({ port: opts.port });
  try {
    await ensureServer(api);
    if (mode) {
      let model: string | undefined;
      let cli = "";
      const words: string[] = [];
      for (let i = 1; i < rest.length; i++) {
        const a = rest[i]!;
        if (a === "--model") model = rest[++i];
        else if (!a.startsWith("-")) words.push(a);
      }
      if (words.length) cli = words[0]!;
      if (!model && words.length > 1) model = words.slice(1).join(" ");
      if (mode === "resume" && opts.until) {
        printErr("--until is only meaningful with `pause`");
        return 1;
      }
      if (!cli) {
        printErr(ALLOWLIST_USAGE);
        return 1;
      }
      return await runAllowlistPauseResume(api, mode, {
        cli,
        model,
        until: opts.until,
        reason: opts.reason,
        json: opts.json,
        noPropagate: rest.includes("--no-propagate"),
      });
    }
    // show
    const state = await api.requestOk("GET", "/api/budget/allowlist-group");
    if (opts.json) {
      printJson(state);
      return 0;
    }
    const s = state as {
      enabled?: boolean;
      name?: string | null;
      group?: { updatedAt?: string; allowlist?: Array<{ cli: string; models: string[] }> } | null;
      projectRows?: Array<{ cli: string }>;
      sources?: Record<string, string>;
      drift?: Array<{ detail: string }>;
      members?: GroupApplyCliResult[];
    };
    if (!s.enabled) {
      console.log(c.dim("  This project is not in an allowlist group (project-only allowlist)."));
      return 0;
    }
    console.log(
      c.cyan(`  Group "${s.name}"`) +
        (s.group?.updatedAt
          ? c.dim(` · updated ${s.group.updatedAt}`)
          : c.dim(" · not created yet")),
    );
    for (const row of s.group?.allowlist ?? []) {
      const source = s.sources?.[row.cli] ?? "group";
      console.log(`  ${c.bold(row.cli)} · ${row.models.join(", ")} ${c.dim(`(${source})`)}`);
    }
    for (const projectRow of s.projectRows ?? []) {
      if (s.sources?.[projectRow.cli] !== "project") continue;
      if ((s.group?.allowlist ?? []).some((row) => row.cli === projectRow.cli)) continue;
      console.log(`  ${c.bold(projectRow.cli)} ${c.dim("(project only)")}`);
    }
    for (const entry of s.drift ?? []) console.log(c.yellow(`  drift: ${entry.detail}`));
    if (s.members?.length) {
      console.log(c.dim("  Members:"));
      printGroupResults(s.members);
    }
    return 0;
  } catch (e) {
    printErr((e as RepoOsApiError).message);
    return 1;
  }
}

export async function cmdDecisions(args: string[]): Promise<number> {
  const { opts, error } = parseCommonFlags(args);
  if (error) {
    printErr(error);
    return 1;
  }
  const api = new RepoOsApi({ port: opts.port });
  try {
    await ensureServer(api);
    const data = await api.requestOk("GET", "/api/decisions");
    if (opts.json) {
      printJson(data);
      return 0;
    }
    const digest = data as {
      items?: Array<{
        kind: string;
        taskId: string | null;
        title: string;
        cause: { headline: string };
        actions: Array<{ label: string; policyAutomatic: boolean }>;
      }>;
      automationPaused?: boolean;
    };
    const items = digest.items ?? [];
    if (!items.length) {
      console.log(c.green("  ✓ ") + c.dim("No decisions waiting — policy and CTO have the board."));
      return 0;
    }
    const paused = digest.automationPaused ? " (automation paused)" : "";
    console.log(c.yellow(`  ${items.length} item(s) need a decision${paused}:`));
    for (const item of items) {
      const id = item.taskId ? `#${item.taskId}` : item.kind;
      console.log(`  · ${id} — ${item.cause.headline}`);
      const auto = item.actions.filter((a) => a.policyAutomatic).map((a) => a.label);
      const human = item.actions.filter((a) => !a.policyAutomatic).map((a) => a.label);
      if (auto.length) console.log(c.dim(`      CTO/policy: ${auto.join("; ")}`));
      if (human.length) console.log(c.dim(`      You: ${human.join("; ")}`));
    }
    return 0;
  } catch (e) {
    printErr((e as RepoOsApiError).message);
    return 1;
  }
}

export async function cmdStats(args: string[]): Promise<number> {
  const { opts, error } = parseCommonFlags(args);
  if (error) {
    printErr(error);
    return 1;
  }
  const api = new RepoOsApi({ port: opts.port });
  try {
    await ensureServer(api);
    const data = await api.requestOk("GET", "/api/stats/board");
    // System pressure and the top CPU/memory consumers live on /api/system.
    // Best-effort: a board summary must still print on a server that cannot
    // sample processes (Windows without `ps`).
    let system: StatsSystemView | null = null;
    try {
      system = (await api.requestOk("GET", "/api/system")) as StatsSystemView;
    } catch {
      system = null;
    }
    if (opts.json) {
      printJson({ ...(data as Record<string, unknown>), system });
    } else {
      const spend = (data as { totalSpendUsd?: number }).totalSpendUsd;
      if (spend !== undefined) console.log(`  board spend: $${spend.toFixed(2)}`);
      else console.log(JSON.stringify(data));
      if (system) printSystemSummary(system);
    }
    return 0;
  } catch (e) {
    printErr((e as RepoOsApiError).message);
    return 1;
  }
}

interface StatsTopProcess {
  pid: number;
  command: string;
  cpuPercent: number;
  memBytes: number;
  owner: "repoos" | "other";
}

interface StatsSystemView {
  pressure?: {
    level: "normal" | "warning" | "critical";
    reason: string | null;
    warnings?: string[];
    swapUsedRatio?: number | null;
    compressorRatio?: number | null;
    availableMemRatio?: number;
    loadPerCpu?: number;
    source?: "memory" | "load";
  };
  topProcesses?: { byCpu: StatsTopProcess[]; byMemory: StatsTopProcess[] };
  globalEngineers?: { own: number; others: number; servers: unknown[] } | null;
  heavyJobs?: { running: number; queued: number };
  gitJobs?: StatsGitJobView[];
}

function fmtStatBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(0)} MB`;
  return `${(bytes / 1024).toFixed(0)} KB`;
}

interface StatsGitJobView {
  label: string;
  lane?: "bulk" | "fast";
  state?: "running" | "queued";
  queueWaitMs?: number;
  runMs?: number;
  ageMs?: number;
}

/**
 * #0974: `repoos stats` shows each in-flight git job's queue wait vs run time,
 * so "the board is slow" names the job instead of vague slowness. The STUCK
 * request log carries the same fields.
 */
function printGitJobs(jobs: StatsGitJobView[] | undefined): void {
  if (!jobs?.length) return;
  console.log(c.bold(`  git jobs (${jobs.length})`));
  for (const job of jobs.slice(0, 12)) {
    const lane = job.lane ? ` ${job.lane}` : "";
    const state = job.state === "queued" ? c.yellow("queued") : c.green("running");
    const wait = `${Math.round((job.queueWaitMs ?? 0) / 1000)}s queue`;
    const run = job.state === "queued" ? "" : ` · ${Math.round((job.runMs ?? 0) / 1000)}s run`;
    console.log(`    ${state}${lane}  ${job.label}  ${c.dim(`${wait}${run}`)}`);
  }
}

function fmtRatio(ratio: number | null | undefined): string {
  if (typeof ratio !== "number" || !Number.isFinite(ratio)) return "—";
  return `${Math.round(ratio * 100)}%`;
}

function printTopProcesses(title: string, rows: StatsTopProcess[]): void {
  if (!rows.length) return;
  console.log(c.bold(`  ${title}`));
  for (const p of rows.slice(0, 8)) {
    const owner = p.owner === "repoos" ? c.cyan("repoos") : c.dim("other ");
    console.log(
      `    ${String(p.pid).padStart(7)}  ${owner}  ${`${p.cpuPercent.toFixed(1)}%`.padStart(6)}  ${fmtStatBytes(p.memBytes).padStart(8)}  ${p.command}`,
    );
  }
}

export function printSystemSummary(system: StatsSystemView): void {
  const p = system.pressure;
  if (p) {
    const label =
      p.level === "critical"
        ? c.red("critical")
        : p.level === "warning"
          ? c.yellow("warning")
          : c.green("normal");
    console.log(
      c.dim(
        `  pressure: ${label}  swap ${fmtRatio(p.swapUsedRatio)} · compressor ${fmtRatio(
          p.compressorRatio,
        )} · available ${fmtRatio(p.availableMemRatio)} · load ${p.loadPerCpu?.toFixed(1) ?? "—"}×/cpu (${p.source ?? "memory"})`,
      ),
    );
    if (p.level === "warning") {
      console.log(c.dim("    advisory only — warning signals do not hold new work"));
    } else if (p.level === "critical") {
      console.log(c.dim("    holding new work until blocking pressure signals ease"));
    } else {
      console.log(c.dim("    no pressure signal is holding new work"));
    }
    if (p.reason) console.log(`    ${c.yellow(p.reason)}`);
  }
  const heavy = system.heavyJobs;
  if (heavy) {
    console.log(c.dim(`  heavy jobs: ${heavy.running} running, ${heavy.queued} queued`));
  }
  printGitJobs(system.gitJobs);
  const g = system.globalEngineers;
  if (g) {
    console.log(
      c.dim(
        `  engineers: ${g.own} here · ${g.others} on other RepoOS servers (${g.servers.length} registered)`,
      ),
    );
  }
  if (system.topProcesses) {
    printTopProcesses("top CPU", system.topProcesses.byCpu);
    printTopProcesses("top memory", system.topProcesses.byMemory);
  }
}

function landableIcon(status: LandableCheck["status"]): string {
  if (status === "pass") return c.green("✓");
  if (status === "warn") return c.yellow("!");
  return c.red("✗");
}

/**
 * `repoos handoff-status <id>` (#1028): print the latest handoff attempt's
 * state immediately. Never waits for, starts, or alters a handoff — safe to
 * call from an engineer that is unsure whether its request reached the server.
 */
export async function cmdHandoffStatus(args: string[]): Promise<number> {
  const { rest, opts, error } = parseCommonFlags(args);
  if (error) {
    printErr(error);
    return 1;
  }
  const id = rest[0];
  if (!id) {
    printErr("Usage: repoos handoff-status <id> [--json] [--port N]");
    return 1;
  }
  const api = new RepoOsApi({ port: opts.port });
  try {
    await ensureServer(api);
    const status = (await api.requestOk(
      "GET",
      `/api/tasks/${id}/handoff-status`,
    )) as unknown as HandoffStatus;
    if (opts.json) {
      printJson(status);
      return 0;
    }
    const label =
      status.state === "passed"
        ? c.green("passed")
        : status.state === "failed"
          ? c.red("failed")
          : status.state === "running"
            ? c.yellow("running")
            : status.state === "deferred"
              ? c.yellow("deferred")
              : status.state === "superseded"
                ? c.dim("superseded")
                : c.dim("not requested");
    console.log(`  ${c.bold(`#${id}`)} handoff: ${label}`);
    if (status.step) console.log(`    step:   ${status.step}`);
    if (status.reason) console.log(`    reason: ${status.reason}`);
    if (status.updatedAt) console.log(`    at:     ${status.updatedAt}`);
    if (status.stale && status.state === "running") console.log(`    stale:  yes`);
    if (status.state === "not_requested") {
      console.log(
        c.dim(
          `    no handoff has been requested for this task (request it with \`repoos mv ${id} review\`)`,
        ),
      );
    }
    return 0;
  } catch (e) {
    printErr((e as RepoOsApiError).message);
    return 1;
  }
}

/**
 * `repoos landable <id>` (#0867): print the read-only landing pre-checks and
 * exit 0 only when every check passes. Never edits, commits or moves status.
 */
export async function cmdLandable(args: string[]): Promise<number> {
  const { rest, opts, error } = parseCommonFlags(args);
  if (error) {
    printErr(error);
    return 1;
  }
  const id = rest[0];
  if (!id) {
    printErr("Usage: repoos landable <id> [--json] [--port N]");
    return 1;
  }
  const api = new RepoOsApi({ port: opts.port });
  try {
    await ensureServer(api);
    const result = (await api.requestOk(
      "GET",
      `/api/tasks/${id}/landable`,
    )) as unknown as LandableResult;
    if (opts.json) printJson(result);
    else {
      const verdict = result.landable
        ? c.green(`#${id} is ready to merge`)
        : c.red(`#${id} is not ready to merge yet`);
      console.log(`  ${verdict}`);
      for (const check of result.checks) {
        console.log(`    ${landableIcon(check.status)} ${c.bold(check.label)} — ${check.detail}`);
        if (check.nextStep) console.log(c.dim(`        next: ${check.nextStep}`));
      }
      const { pass, warn, fail } = result.summary;
      const parts = [
        `${pass} passed`,
        `${warn} warning${warn === 1 ? "" : "s"}`,
        `${fail} failing`,
      ];
      console.log(c.dim(`  ${parts.join(" · ")}`));
    }
    return result.landable ? 0 : 1;
  } catch (e) {
    printErr((e as RepoOsApiError).message);
    return 1;
  }
}

/** Shape of `GET /api/tasks/:id/summary` used by `repoos summary`. */
export interface TaskSummaryState {
  ok: boolean;
  exists: boolean;
  markdown: string | null;
  status: "idle" | "pending" | "done" | "failed";
  statusAt: string | null;
  /** Anchor for this `pending` run (ISO); mirrors server payload. */
  pendingSince: string | null;
  reportMtimeMs: number | null;
  error: string | null;
}

/**
 * Terminal poll states: `done`/`failed`, a committed report while status is
 * `idle` (lost write), or `pending` long enough that the server coerces to `done`
 * (API returns `done` when stale; this mirrors that for older servers).
 */
export function isSummaryPollTerminal(
  state: Pick<
    TaskSummaryState,
    "status" | "exists" | "statusAt" | "pendingSince" | "reportMtimeMs"
  >,
  expectedRunAt?: string | null,
): boolean {
  if (state.status === "failed") return true;
  // A successful POST starts a specific run. Do not let an unchanged idle/done
  // record and its previous report satisfy that run's poll.
  if (expectedRunAt) {
    const runAt = Date.parse(expectedRunAt);
    if (!Number.isFinite(runAt)) return false;
    if (state.status === "pending") {
      const pendingAt = Date.parse(state.pendingSince ?? state.statusAt ?? "");
      if (!Number.isFinite(pendingAt) || pendingAt < runAt) return false;
    } else {
      const stateAt = Date.parse(state.statusAt ?? "");
      if (!Number.isFinite(stateAt) || stateAt < runAt) return false;
      if (state.exists && state.reportMtimeMs !== null && state.reportMtimeMs < runAt) return false;
    }
  }
  if (state.status === "done") return true;
  const eff = effectiveSummaryJobStatus(
    state.status,
    state.statusAt ?? "",
    state.exists,
    Date.now(),
    state.reportMtimeMs ?? null,
    state.pendingSince,
  );
  if (eff === "done") return true;
  if (state.exists && state.status !== "pending") return true;
  return false;
}

const SUMMARY_MAX_GET_ERRORS = 10;

/**
 * Poll a summary status fetcher until terminal. A committed report (`exists`)
 * with non-`pending` status is terminal (including `idle` when the done-status
 * write was lost). While `pending`, keep polling even when the file exists —
 * a retry may still be running. Persistent fetch failures fail fast.
 */
export async function pollSummaryState(
  getState: () => Promise<TaskSummaryState>,
  opts: {
    label?: string;
    timeoutMs?: number;
    intervalMs?: number;
    maxConsecutiveErrors?: number;
    expectedRunAt?: string | null;
  } = {},
): Promise<TaskSummaryState> {
  const maxConsecutiveErrors = opts.maxConsecutiveErrors ?? SUMMARY_MAX_GET_ERRORS;
  let consecutiveGetErrors = 0;
  const label = opts.label ?? "summary";
  return pollUntil(
    async () => {
      let state: TaskSummaryState;
      try {
        state = await getState();
      } catch (err) {
        consecutiveGetErrors += 1;
        if (consecutiveGetErrors >= maxConsecutiveErrors)
          throw new RepoOsApiError(
            `summary status unreachable (${label}): ${(err as Error).message}`,
            503,
          );
        return null;
      }
      consecutiveGetErrors = 0;
      return isSummaryPollTerminal(state, opts.expectedRunAt) ? state : null;
    },
    { label, timeoutMs: opts.timeoutMs ?? 900_000, intervalMs: opts.intervalMs ?? 2_000 },
  );
}

/**
 * `repoos summary <id>` (#1041): queue the post-merge PM summary report and
 * wait for its terminal state. Requires a released (`done`) task — the normal
 * path runs it automatically after Move to done; this is the visible retry.
 * Never touches the task status.
 */
export async function cmdSummary(args: string[]): Promise<number> {
  const { rest, opts, error } = parseCommonFlags(args);
  if (error) {
    printErr(error);
    return 1;
  }
  const id = rest[0];
  if (!id) {
    printErr("Usage: repoos summary <id> [--json] [--port N]");
    return 1;
  }
  const api = new RepoOsApi({ port: opts.port });
  try {
    await ensureServer(api);
    const queued = await api.request("POST", `/api/tasks/${id}/summary`, {});
    if (queued.status === 404) throw new RepoOsApiError(`Task #${id} not found`, 404, queued.body);
    if (queued.status !== 202 || !queued.body.ok)
      throw new RepoOsApiError(
        queued.body.error ?? `summary refused (${queued.status})`,
        queued.status,
        queued.body,
      );
    if (!opts.json) console.log(c.dim(`  … generating post-merge summary for #${id}`));
    const expectedRunAt =
      typeof queued.body.pendingSince === "string" ? queued.body.pendingSince : null;
    const final = await pollSummaryState(
      async () =>
        (await api.requestOk("GET", `/api/tasks/${id}/summary`)) as unknown as TaskSummaryState,
      { label: `summary for #${id}`, expectedRunAt },
    );
    const eff = effectiveSummaryJobStatus(
      final.status,
      final.statusAt ?? "",
      final.exists,
      Date.now(),
      final.reportMtimeMs ?? null,
      final.pendingSince,
    );
    const success = eff === "done" || (final.exists && eff !== "failed" && eff !== "pending");
    if (opts.json) {
      printJson(final);
      return success ? 0 : 1;
    }
    if (success) {
      console.log(c.green(`  ✓ #${id} summary ready: work/reports/${id}/summary.md`));
      return 0;
    }
    printErr(final.error ?? `summary generation failed for #${id}`);
    return 1;
  } catch (e) {
    printErr((e as RepoOsApiError).message);
    return 1;
  }
}

/**
 * Plain-English rewrite of the server's generic "No valid fields to update"
 * reply: `repoos config set <key> <value>` with a key that is not a RepoOS
 * setting. Names the key and where valid keys are listed.
 */
export function unknownConfigKeyMessage(key: string): string {
  return (
    `Unknown setting "${key}" — RepoOS has no config field with that name. ` +
    "Open Settings in the web UI to see the valid keys, or check an existing one with `repoos config get <key>`."
  );
}

/** Shared server-down check for tests. */
export async function controlApiServerDownMessage(port: number): Promise<string> {
  const { baseUrl } = resolveControlPlaneBase({ port });
  const api = new RepoOsApi({ port });
  try {
    await ensureServer(api);
    return "";
  } catch (e) {
    return (e as Error).message;
  }
}
