/**
 * The CTO agent (0174): an always-on board monitor that detects stuck tasks,
 * stale reviews, and broken builds, then nudges agents and escalates to the human.
 *
 * Similar to ReviewManager but with a monitor loop and guard-railed actions.
 * The CTO can send messages to task sessions, run repoos check, move tasks
 * between statuses (with strict conditions), and create follow-up bugs.
 * It never moves a task to done, merges, deletes, changes config, or modifies
 * files outside the repo.
 *
 * Zero runtime deps — node:fs / node:path only.
 */
import type { ChildProcess } from "node:child_process";
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  readdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { Agent, AgentOutputEntry, RepoOSConfig, Task } from "../core/types.js";
import { parseDocument, serializeDocument } from "../core/frontmatter.js";
import { commitTaskFile } from "../core/git.js";
import { parseTask, serializeTask, recordChange } from "../core/task.js";
import type { RepoEvent } from "./live-index.js";
import {
  extractOneShotReportText,
  parseOneShotLine,
  resolveCto,
  runBoardAgent,
  usageCostSource,
  type AgentRunner,
  type PromptResult,
  type StopResult,
  INTERRUPTED_MARKER,
} from "./agents.js";
import { getRepoOSDb, type RepoOSDb } from "../core/db.js";
import { patchTaskFile } from "./write.js";

export interface CTOReport {
  id: string;
  at: string;
  agent: string;
  cli: string;
  model: string;
  state: "ok" | "failed";
  markdown: string;
}

const REPORT_CHARS = 20_000;
const SESSION_LINES_CAP = 2000;
const SESSION_WRITE_DEBOUNCE_MS = 300;
const CTO_SESSION_ID_PREFIX = "cto:";
const CTO_TIMEOUT_MS = 300_000; // 5 minutes
const REPORT_KEYS = ["at", "agent", "cli", "model", "state"];

const now = (): string => new Date().toISOString();

const ERROR_REASON_CHARS = 2000;

/**
 * Keep a recorded trigger/error reason bounded. Never a bare empty string — an
 * unset reason stays null so the session row distinguishes "no reason" from
 * "truncated to nothing".
 */
function truncateReason(reason: string | null | undefined): string | null {
  if (reason === null || reason === undefined) return null;
  const trimmed = reason.trim();
  if (!trimmed) return null;
  return trimmed.length > ERROR_REASON_CHARS
    ? `${trimmed.slice(0, ERROR_REASON_CHARS)}…[truncated]`
    : trimmed;
}

export function ctoMission(config: RepoOSConfig, agent: Agent, boardDigest: string): string {
  const role = agent.instructions?.trim();
  const parts: string[] = [];
  if (role) parts.push(role, "");
  parts.push(
    "You are monitoring the RepoOS board. Below is a digest of current state:",
    "- Tasks by status and staleness",
    "- Stuck signals (handoff requested but no done, active with idle session, stale review)",
    "- Serve processes and build freshness",
    "",
    "## Board digest",
    "",
    boardDigest,
    "",
    "## What to do",
    "",
    "1. Read the digest and identify real problems (not false positives).",
    "2. Use the RepoOS-owned **Active engineer state** section (run state, agent-log age, last turn-end event) to tell a slow turn from a stalled one. Do NOT run `ps`, `pgrep`, `lsof`, or any other process inspection: the sandbox may deny it and the digest already carries the answer.",
    "3. A task whose last turn ended cleanly without a handoff AFTER a completion nudge is a resume candidate, not a healthy task. The monitor sends that resume nudge itself; report that it was resumed instead of describing the task as idle with no action.",
    "4. For each other problem, decide: ignore (healthy), nudge (send a message), escalate",
    "   (set needs_input), or file a follow-up bug.",
    "5. Output a concise status report (under 300 words). List what you found and what",
    "   you're doing about it. NO CHATTER when nothing is wrong — silent is golden.",
    "",
    "## Hard boundaries",
    "",
    "- Do NOT edit, create, or delete any file outside this repo.",
    "- Do NOT commit, push, merge, or delete branches.",
    "- Do NOT move a task to 'done'.",
    "- Do NOT spend money or change config.",
    "- Do NOT run servers or long-lived processes.",
    "- Safe actions (restart engineer, refresh main install, re-queue env close-out)",
    "  run only when allowlisted in `cto.actions` — the monitor applies them with",
    "  rate limits; you do not invoke shell or git yourself.",
    "- The monitor may send one standard completion nudge to an active engineer after",
    "  five minutes with no worktree activity. It records and announces that nudge.",
    "- Ask the human before every other action (set needs_input, file a bug, or any",
    "  task/status change).",
    "- Keep nudges rare and brief. A task is only nudged once per digest unless",
    "  new information arrives.",
    "",
    "## Output format",
    "",
    "Output ONLY the report as markdown, with no preamble:",
    "- Title (one line): what you found (e.g., '2 stuck tasks, 1 stale review')",
    "- What you found (bullet points)",
    "- What you're doing (bullet points)",
    "- Write 'Nothing to report' if the board is healthy.",
  );
  return parts.join("\n");
}

interface Run {
  proc?: ChildProcess;
  cancelled: boolean;
}

/**
 * The CTO manager (0174).
 *
 * Reload-durability note (0288 "Also check"): unlike the reviewer, the CTO is
 * INTENTIONALLY kept on the one-shot `runPrompt` path and is NOT durable. Both
 * roles share the same `runPrompt` reload-death exposure, but the blast radius
 * differs fundamentally:
 *
 * - The review produces a ONE-TIME sign-off artifact
 *   (work/reports/<id>/review-<pass>.md, committed with the task) that would
 *   otherwise be lost if the process reloads mid-run — hence #0288 made it
 *   durable.
 * - The CTO is a PERIODIC board monitor (default 5-min cadence). A run lost to
 *   a reload merely delays the next sweep; the monitor simply re-runs on its
 *   own next tick and self-heals. It never produces a one-of-a-kind artifact.
 *
 * So the CTO's `runPrompt` exposure is accepted (and it is force-cancelled on
 * reload/close, which is correct *because* it is non-durable). If the CTO ever
 * needs to guarantee a specific run survives a reload, it should be moved onto
 * the same durable `AgentRunner` path (#0288) — but that is out of scope here.
 */
export class CTOManager {
  private readonly config: RepoOSConfig;
  private readonly emit: (e: RepoEvent) => void;
  private readonly runs = new Map<string, Run>();
  private readonly sessions = new Map<string, AgentOutputEntry[]>();
  private readonly sessionTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /**
   * Human messages sent while a CTO run was in progress (#0821), drained in
   * order when the run finishes. Mirrors the task/chat message queue so a CTO
   * send is queued instead of refused with "a CTO run is already in progress".
   */
  private readonly queuedMessages: string[] = [];
  private readonly runner?: AgentRunner;
  /** Database for recording CTO sessions (0230). */
  private readonly db: RepoOSDb | null;

  constructor(config: RepoOSConfig, emit: (e: RepoEvent) => void, runner?: AgentRunner) {
    this.config = config;
    this.emit = emit;
    this.runner = runner;
    this.db = getRepoOSDb(config.root);
  }

  enabled(): boolean {
    return resolveCto(this.config) !== null;
  }

  isRunning(): boolean {
    return this.runs.size > 0;
  }

  runningCount(): number {
    return this.runs.size;
  }

  path(): string {
    return join(this.config.root, this.config.cacheDir, "cto", "report.md");
  }

  read(): CTOReport | null {
    const file = this.path();
    if (!existsSync(file)) return null;
    let raw: string;
    try {
      raw = readFileSync(file, "utf8");
    } catch {
      return null;
    }
    const doc = parseDocument(raw);
    const str = (key: string): string => {
      const v = doc.data[key];
      return v === null || v === undefined ? "" : String(v);
    };
    return {
      id: "cto",
      at: str("at"),
      agent: str("agent"),
      cli: str("cli"),
      model: str("model"),
      state: str("state") === "failed" ? "failed" : "ok",
      markdown: doc.body.trim(),
    };
  }

  canRun(): { ok: boolean; reason?: string } {
    if (this.runs.size > 0) {
      return { ok: false, reason: "a CTO run is already in progress" };
    }
    const agent = resolveCto(this.config);
    if (!agent) {
      return { ok: false, reason: "the CTO agent is disabled on the Agents page" };
    }
    return { ok: true };
  }

  async run(
    boardDigest: string,
    trigger: string = "manual",
  ): Promise<{ ok: boolean; reason?: string; report?: CTOReport }> {
    if (this.runs.size > 0) {
      return { ok: false, reason: "a CTO run is already in progress" };
    }
    const agent = resolveCto(this.config);
    if (!agent) {
      return { ok: false, reason: "the CTO agent is disabled" };
    }

    // Preserve earlier monitoring runs (#0732): each pass appends to the board
    // conversation instead of wiping it, so earlier reports stay readable
    // alongside human messages. `ensureSession` also reloads the persisted
    // buffer, so history survives a server reload. The saved latest report is
    // now only a fallback for when this history is missing.
    this.ensureSession();

    const run: Run = { cancelled: false };
    this.runs.set("cto", run);
    this.emit({ type: "cto", state: "running", at: now() });
    this.appendMarker(`CTO monitoring started — ${agent.name} (${agent.cli})`);

    const mission = ctoMission(this.config, agent, boardDigest);
    let result;
    let quarantined: string[] = [];
    try {
      const outcome = await runBoardAgent(agent, mission, {
        cwd: this.config.root,
        cacheDir: this.config.cacheDir,
        timeoutMs: CTO_TIMEOUT_MS,
        onSpawn: (proc) => {
          run.proc = proc;
          if (run.cancelled) proc.kill("SIGTERM");
        },
        onLine: (line) => this.appendSessionLine(agent.cli, line),
      });
      result = outcome.result;
      quarantined = outcome.quarantined;
    } finally {
      this.runs.delete("cto");
    }

    if (run.cancelled) {
      // Persist the in-memory lines (including the interrupted marker appended
      // by `interrupt()`) so a user-initiated stop survives reload/restart.
      this.persistSession();
      this.recordRun(agent, result, now(), false, {
        statusOverride: "cancelled",
        trigger,
        errorReason: "cancelled",
      });
      this.emit({ type: "cto", state: "cancelled", at: now() });
      return { ok: false, reason: "CTO run cancelled" };
    }

    const state: CTOReport["state"] = result.ok && result.output ? "ok" : "failed";
    const quarantineNote = quarantined.length
      ? `\n\n> Quarantined ${quarantined.length} stray file(s) this run created in the repo ` +
        `(moved under ${join(this.config.cacheDir, "quarantine")}): ${quarantined
          .map((p) => `\`${p}\``)
          .join(", ")}`
      : "";
    let body =
      state === "ok"
        ? extractOneShotReportText(agent.cli, result.output ?? "")
        : `The CTO produced no report: ${result.error ?? "unknown error"}`;
    // A quarantine is a write the agent was not allowed to make: surface it in
    // the report. A successful circuit is still "ok" (the stray file was caught,
    // not left behind); a failed run stays failed but names the file too.
    if (quarantined.length) {
      body = `${body.trim() ? body : "Nothing to report."}${quarantineNote}`;
    }
    const report: CTOReport = {
      id: "cto",
      at: now(),
      agent: agent.name,
      cli: agent.cli,
      model: agent.model,
      state,
      markdown: body.slice(0, REPORT_CHARS),
    };
    this.write(report);
    this.appendMarker(
      state === "ok"
        ? `✓ CTO monitoring complete${quarantined.length ? ` (quarantined ${quarantined.length} stray file(s))` : ""}`
        : `✗ CTO run failed: ${result.error ?? "no report"}`,
    );
    this.persistSession();
    this.recordRun(agent, result, report.at, state === "ok", {
      trigger,
      errorReason: state === "ok" ? null : (result.error ?? "unknown error"),
    });
    this.emit({
      type: "cto",
      state: state === "ok" ? "ready" : "failed",
      at: report.at,
      ...(state === "failed" ? { error: result.error } : {}),
    });

    return state === "ok"
      ? { ok: true, report }
      : { ok: false, reason: result.error ?? "the CTO agent failed", report };
  }

  /**
   * Send a chat message to the CTO. A message sent while a run is in progress
   * is queued (#0821), not refused: it is delivered, in order, once the current
   * run finishes, so the human never has to retype it.
   */
  send(text: string): { ok: boolean; reason?: string; queued?: boolean } {
    if (this.runs.size > 0) return this.queueMessage(text);
    void this.runChat(text).finally(() => {
      queueMicrotask(() => void this.drainQueuedMessages());
    });
    return { ok: true };
  }

  /** Queue a CTO chat message for delivery after the current run (#0821). */
  queueMessage(text: string): { ok: true; queued: true } {
    this.queuedMessages.push(text);
    return { ok: true, queued: true };
  }

  /** Deliver queued CTO chat messages in order, one run at a time (#0821). */
  private async drainQueuedMessages(): Promise<void> {
    if (this.runs.size > 0) return;
    const next = this.queuedMessages.shift();
    if (next === undefined) return;
    void this.runChat(next).finally(() => {
      queueMicrotask(() => void this.drainQueuedMessages());
    });
  }

  private async runChat(text: string): Promise<{ ok: boolean; reason?: string }> {
    const agent = resolveCto(this.config);
    if (!agent) {
      return { ok: false, reason: "the CTO agent is disabled" };
    }

    // `appendEntry` loads the persisted buffer on first use, so a chat message
    // after a reload continues the history rather than starting empty.
    this.appendEntry({ type: "human", text });

    const run: Run = { cancelled: false };
    this.runs.set("cto", run);
    this.emit({ type: "cto", state: "running", at: now() });

    const mission = `You are the CTO. Respond to this question about the board and the tasks:\n\n${text}`;
    let result;
    let quarantined: string[] = [];
    try {
      const outcome = await runBoardAgent(agent, mission, {
        cwd: this.config.root,
        cacheDir: this.config.cacheDir,
        timeoutMs: CTO_TIMEOUT_MS,
        onSpawn: (proc) => {
          run.proc = proc;
          if (run.cancelled) proc.kill("SIGTERM");
        },
        onLine: (line) => this.appendSessionLine(agent.cli, line),
      });
      result = outcome.result;
      quarantined = outcome.quarantined;
    } finally {
      this.runs.delete("cto");
    }

    if (run.cancelled) {
      // Persist the in-memory lines (including the interrupted marker appended
      // by `interrupt()`) so a user-initiated stop survives reload/restart.
      this.persistSession();
      this.recordRun(agent, result, now(), false, {
        statusOverride: "cancelled",
        trigger: "manual",
        errorReason: "cancelled",
      });
      this.emit({ type: "cto", state: "cancelled", at: now() });
      return { ok: false, reason: "CTO run cancelled" };
    }

    if (!result.ok) {
      this.appendMarker(`✗ the CTO could not answer: ${result.error ?? "unknown error"}`);
      this.persistSession();
      this.recordRun(agent, result, now(), false, {
        trigger: "manual",
        errorReason: result.error ?? "unknown error",
      });
      this.emit({ type: "cto", state: "failed", at: now() });
      return { ok: false, reason: result.error ?? "the CTO failed to answer" };
    }

    if (quarantined.length) {
      this.appendMarker(
        `⚠ the CTO created ${quarantined.length} stray file(s); quarantined under ${join(this.config.cacheDir, "quarantine")}: ${quarantined.join(", ")}`,
      );
    }

    const completedAt = now();
    this.persistSession();
    this.recordRun(agent, result, completedAt, true, { trigger: "manual" });
    this.emit({ type: "cto", state: "ready", at: completedAt });
    return { ok: true };
  }

  session(): AgentOutputEntry[] {
    return this.ensureSession();
  }

  cancel(): void {
    const run = this.runs.get("cto");
    if (!run) return;
    run.cancelled = true;
    try {
      run.proc?.kill("SIGTERM");
    } catch {
      /* already gone */
    }
  }

  cancelAll(): void {
    this.cancel();
  }

  /**
   * Interrupt an in-progress CTO run/response. Stops the in-flight agent process
   * and appends a persistent "response interrupted" marker to the board
   * conversation so it reads as user-stopped rather than completed normally.
   * Idempotent — safe to call when nothing is running.
   */
  interrupt(): StopResult {
    const wasRunning = this.runs.has("cto");
    this.cancel();
    if (wasRunning) {
      this.appendMarker(INTERRUPTED_MARKER);
    }
    return { stopped: wasRunning };
  }

  // ---- Guard-railed actions ----

  /**
   * Send a message to a task's agent session (nudge or escalation).
   * The caller records any automatic nudge separately so it is visible to the
   * human in the task activity feed.
   */
  sendTaskMessage(taskId: string, message: string, agent: Agent | null): boolean {
    if (!this.runner || !agent) return false;
    try {
      // The completion nudge is advisory: it may queue, but it must not defer a
      // handoff the engineer requests in the same turn (#0715).
      return this.runner.send(taskId, message, agent, { automatic: true }).ok;
    } catch {
      return false;
    }
  }

  /**
   * Persist and announce the one automatic action the CTO monitor may take:
   * a completion reminder to an idle active engineer. Keeping this separate
   * from `sendTaskMessage` makes the human-facing audit entry durable even
   * when the agent transcript is later compacted or the server reloads.
   */
  recordAutomaticNudge(task: Task, idleMinutes?: number): boolean {
    try {
      const current = parseTask({
        content: readFileSync(task.absPath, "utf8"),
        absPath: task.absPath,
        root: this.config.root,
        defaultStatus: this.config.defaultStatus,
        defaultAssignee: this.config.defaultAssignee,
      });
      if (current.status !== "active") return false;

      const idle = idleMinutes && idleMinutes > 0 ? `${idleMinutes}m` : "the configured window";
      const note = `CTO nudge: sent engineer a completion reminder after ${idle} without worktree activity`;
      recordChange(current, note);
      writeFileSync(task.absPath, serializeTask(current));
      commitTaskFile(this.config.root, task.absPath, `docs(${current.id}): record CTO nudge`);
      this.appendMarker(
        `↗ CTO nudged engineer for #${current.id} after ${idle} idle — human notified`,
      );
      this.emit({ type: "task.corrected", id: current.id, path: current.path, note, at: now() });
      return true;
    } catch (err) {
      console.error(
        `[repoos] CTO: failed to record nudge for #${task.id}: ${(err as Error).message}`,
      );
      return false;
    }
  }

  /**
   * Record that the idle nudge was deliberately held (#0873), once per reason
   * per idle stretch. The monitor decides when the reason changed; this method
   * only writes the durable audit entry, so a machine under pressure or a
   * running gate is visible instead of leaving the engineer's silence
   * unexplained.
   */
  recordIdleNudgeSkip(task: Task, reason: string): boolean {
    try {
      const current = parseTask({
        content: readFileSync(task.absPath, "utf8"),
        absPath: task.absPath,
        root: this.config.root,
        defaultStatus: this.config.defaultStatus,
        defaultAssignee: this.config.defaultAssignee,
      });
      if (current.status !== "active") return false;

      const note = `CTO nudge: held — ${reason}`;
      recordChange(current, note);
      writeFileSync(task.absPath, serializeTask(current));
      commitTaskFile(this.config.root, task.absPath, `docs(${current.id}): record held CTO nudge`);
      this.emit({ type: "task.corrected", id: current.id, path: current.path, note, at: now() });
      return true;
    } catch (err) {
      console.error(
        `[repoos] CTO: failed to record held nudge for #${task.id}: ${(err as Error).message}`,
      );
      return false;
    }
  }

  /**
   * Run repoos check on a task's worktree to verify it passes before
   * taking automatic actions. Returns true if check passes, false otherwise.
   */
  runRepoosCheck(workdir: string): Promise<boolean> {
    return new Promise((resolve) => {
      let child: ChildProcess;
      try {
        child = spawn("repoos", ["check"], { cwd: workdir, stdio: "ignore" });
      } catch {
        resolve(false);
        return;
      }
      child.once("error", () => resolve(false));
      child.once("close", (code) => resolve(code === 0));
    });
  }

  /**
   * Move a task from review to active (or mark needs_input) when genuinely stuck.
   * Only call this after human confirmation or verification that the task is
   * actually stuck (not just slow). The action is logged to task activity.
   */
  moveTaskStatus(
    taskAbsPath: string,
    fromStatus: string,
    toStatus: string,
    reason: string,
  ): boolean {
    try {
      const content = readFileSync(taskAbsPath, "utf8");
      const task = parseTask({
        content,
        absPath: taskAbsPath,
        root: this.config.root,
        defaultStatus: this.config.defaultStatus,
        defaultAssignee: this.config.defaultAssignee,
      });

      if (task.status !== fromStatus) {
        return false; // Status changed since check
      }

      // Guard: never move to 'done'
      if (toStatus === "done") {
        return false;
      }

      // Record the change and update
      recordChange(task, `CTO action: ${reason}`);
      task.status = toStatus as any;
      writeFileSync(taskAbsPath, serializeTask(task));
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Set needs_input flag on a task to escalate to human review.
   * This surfaces the task in the UI and fires notifications.
   */
  setNeedsInput(taskAbsPath: string, reason: string): boolean {
    try {
      const content = readFileSync(taskAbsPath, "utf8");
      const task = parseTask({
        content,
        absPath: taskAbsPath,
        root: this.config.root,
        defaultStatus: this.config.defaultStatus,
        defaultAssignee: this.config.defaultAssignee,
      });

      if (task.needsInput) {
        return true; // Already set
      }

      recordChange(task, `CTO action: ${reason}`);
      task.needsInput = true;
      task.needsInputReason = "cto-escalation";
      task.needsInputDetail = reason;
      writeFileSync(taskAbsPath, serializeTask(task));
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Create a follow-up bug task for systemic issues detected by the CTO.
   * Returns the new task id on success, null on failure.
   */
  createFollowUpBug(title: string, body: string, area: string): string | null {
    try {
      const workDir = join(this.config.root, this.config.workDir);
      let maxId = 0;
      const files = readdirSync(workDir);
      for (const file of files) {
        const m = file.match(/^(\d+)/);
        if (m) maxId = Math.max(maxId, parseInt(m[1], 10));
      }

      const nextId = String(maxId + 1).padStart(4, "0");
      const filename = `${nextId}-${title.toLowerCase().replace(/\s+/g, "-")}.md`;
      const filePath = join(workDir, filename);

      const now = new Date().toISOString();
      const content = `---
id: "${nextId}"
title: "${title}"
type: "bug"
status: "inbox"
priority: "p2"
area: "${area}"
assigned_to: "unassigned"
created_at: "${now}"
updated_at: "${now}"
---
## Problem
Created by CTO monitoring (0174): ${title}

## Context
${body}

## Activity
- ${now} · created · CTO`;

      writeFileSync(filePath, content, "utf8");
      return nextId;
    } catch {
      return null;
    }
  }

  // ---- private methods ----

  /**
   * Record a CTO run to the database (0230). Persisted with the cto session
   * type, real wall-clock elapsed time, and any CLI-reported tokens/cost.
   * Best-effort — never crashes the monitor. Cancelled runs record too (0331):
   * the process ran and may have burned tokens before the stop landed, and the
   * board panel must show every role's real spend.
   */
  private recordRun(
    agent: Agent,
    result: PromptResult,
    completedAt: string,
    success: boolean,
    opts: { statusOverride?: string; trigger?: string | null; errorReason?: string | null } = {},
  ): void {
    if (!this.db) return;
    try {
      const sessionId = `cto:${completedAt}`;
      const elapsedMs = result.elapsedMs ?? 0;
      const costSource = usageCostSource(agent, result);
      this.db.upsertSession({
        sessionId,
        sessionType: "cto",
        taskId: null, // CTO observes the whole board, not one task
        agent: agent.name,
        model: agent.model,
        codingAgent: agent.cli,
        startedAt: new Date(Date.parse(completedAt) - elapsedMs).toISOString(),
        endedAt: completedAt,
        elapsedMs,
        inputTokens: result.inputTokens ?? undefined,
        outputTokens: result.outputTokens ?? undefined,
        totalTokens: result.totalTokens ?? undefined,
        cacheReadTokens: result.cacheReadTokens ?? undefined,
        cacheCreationTokens: result.cacheCreationTokens ?? undefined,
        turns: result.turns ?? undefined,
        costUsd: result.costUsd ?? undefined,
        costSource,
        status: opts.statusOverride ?? (success ? "finished" : "errored"),
        lastActivityAt: completedAt,
        trigger: truncateReason(opts.trigger),
        errorReason: truncateReason(opts.errorReason),
      });
    } catch {
      // Database recording is best-effort and must never crash.
    }
  }

  private sessionId(): string {
    return `${CTO_SESSION_ID_PREFIX}board`;
  }

  /**
   * The board conversation buffer, loaded from disk on first use. Every writer
   * (a monitoring pass or a chat message) appends through this, so history
   * continues across runs and survives a server reload instead of being wiped.
   * The in-memory copy is capped to `SESSION_LINES_CAP`.
   */
  private ensureSession(): AgentOutputEntry[] {
    const existing = this.sessions.get("cto");
    if (existing) return existing;
    this.readSession();
    const loaded = this.sessions.get("cto");
    if (loaded) return loaded;
    const empty: AgentOutputEntry[] = [];
    this.sessions.set("cto", empty);
    return empty;
  }

  private sessionFile(): string | null {
    return join(this.config.root, this.config.cacheDir, "cto", "session.json");
  }

  private readSession(): AgentOutputEntry[] | null {
    const file = this.sessionFile();
    if (!file || !existsSync(file)) return null;
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8")) as { lines?: unknown };
      if (!Array.isArray(parsed.lines)) return null;
      const lines = parsed.lines as AgentOutputEntry[];
      this.sessions.set("cto", lines.slice(-SESSION_LINES_CAP));
      return lines;
    } catch {
      return null;
    }
  }

  private persistSession(): void {
    const timer = this.sessionTimers.get("cto");
    if (timer) clearTimeout(timer);
    this.sessionTimers.delete("cto");
    const lines = this.sessions.get("cto");
    const file = this.sessionFile();
    if (!lines || !file) return;
    try {
      mkdirSync(dirname(file), { recursive: true });
      const temp = `${file}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
      try {
        writeFileSync(temp, JSON.stringify({ lines }, null, 2), "utf8");
        renameSync(temp, file);
      } finally {
        if (existsSync(temp)) unlinkSync(temp);
      }
    } catch {
      /* best-effort */
    }
  }

  private scheduleSessionWrite(): void {
    const existing = this.sessionTimers.get("cto");
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => this.persistSession(), SESSION_WRITE_DEBOUNCE_MS);
    timer.unref?.();
    this.sessionTimers.set("cto", timer);
  }

  private appendEntry(entry: AgentOutputEntry): void {
    const lines = this.ensureSession();
    if (!entry.at) entry = { ...entry, at: new Date().toISOString() };
    lines.push(entry);
    if (lines.length > SESSION_LINES_CAP) lines.splice(0, lines.length - SESSION_LINES_CAP);
    this.emit({
      type: "agent.output",
      id: this.sessionId(),
      entry,
      stream: "out",
      at: now(),
    });
    this.scheduleSessionWrite();
  }

  private appendSessionLine(cli: string, line: string): void {
    const entry = parseOneShotLine(cli, line);
    if (!entry) return; // a recognized-but-voiceless structured event
    this.appendEntry(entry);
  }

  private appendMarker(text: string): void {
    this.appendEntry({ type: "sys", d: text });
  }

  private write(report: CTOReport): void {
    const file = this.path();
    try {
      mkdirSync(dirname(file), { recursive: true });
      const data: Record<string, unknown> = {
        at: report.at,
        agent: report.agent,
        cli: report.cli,
        model: report.model,
        state: report.state,
      };
      writeFileSync(file, serializeDocument(data, `\n${report.markdown}\n`, REPORT_KEYS));
    } catch (err) {
      console.error(`[repoos] could not write the CTO report: ${(err as Error).message}`);
    }
  }
}
