/**
 * CTO monitoring loop (0174): periodically builds a board digest and runs the
 * CTO agent to detect stuck tasks, stale reviews, and other board health issues.
 *
 * Triggers: every N seconds (configurable cadence), and on key events:
 * - task status change
 * - review run completes
 * - agent turn exits
 *
 * When `ctoSkipHealthy` is on (default), a tick with no stuck tasks, fresh build,
 * normal processes, and an unchanged structural digest skips the CTO model entirely
 * — so an idle board does not launch an agent every interval (#0649, #0989).
 *
 * The digest includes:
 * - task counts and staleness (active with no recent output, review stuck)
 * - stuck patterns (handoff requested, no done; session idle > threshold)
 * - serve processes (zombie checks)
 * - build marker freshness
 *
 * The CTO reads the digest and decides: ignore (nothing wrong), report only,
 * or suggest actions (nudge, escalate, file a bug). All actions are
 * logged and visible to the human. The sole automatic action is one bounded
 * completion nudge to an active engineer after five minutes of real inactivity.
 */
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import type { RepoOSConfig, Task } from "../core/types.js";
import type { LiveIndex } from "./live-index.js";
import type { CTOManager } from "./cto.js";
import { resolveAgentForTask, type AgentRunner } from "./agents.js";
import { isHoldActive } from "../core/task-selection.js";
import { clearExpiredHoldPauses } from "./hold-guard.js";
import { hasRecentWorktreeActivity, repeatedEngineerBlocker } from "./task-watchdog.js";
import { patchTaskFile } from "./write.js";
import { pressureReason, type OrphanedRunPressureInfo } from "../core/pressure-guard.js";
import {
  lastEngineerCleanExitAt,
  readEngineerCleanExitSignal,
} from "../core/engineer-crash-recovery.js";
import {
  NO_ENGINEER_PROCESS,
  decideIdleNudge,
  describeIdleSkip,
  resolveCtoNudgeCooldownMs,
  resolveCtoNudgeIdleMs,
  shouldRecordIdleSkip,
  type EngineerProcessState,
  type IdleNudgeSkipReason,
} from "../core/cto-idle-nudge.js";

const AUTOMATIC_NUDGE_MARKER = "CTO nudge: sent engineer a completion reminder";

/**
 * Injectable signals for the idle-nudge check (#0873). Everything the monitor
 * can observe itself (runner, worktree mtimes) needs no wiring; these are the
 * server-owned pieces.
 */
export interface CTOMonitorProbes {
  /** Process snapshot for a task; defaults to the runner's own sample. */
  engineerProcess?: (taskId: string) => EngineerProcessState | Promise<EngineerProcessState>;
  /** Machine-pressure reason, or null when pressure is normal. */
  pressureReason?: () => string | null;
  /** True while a review turn is running for the task. */
  reviewRunning?: (taskId: string) => boolean;
  /** True while a remote-validation run is active for the task. */
  remoteValidationRunning?: (taskId: string) => boolean;
  /** Orphaned run processes the control plane's reaper found (#1134). */
  orphanedRunProcesses?: () => readonly OrphanedRunPressureInfo[];
}

/** A built board digest plus the structural verdict used to gate model calls. */
interface BuiltDigest {
  /** Rendered digest handed to the CTO prompt. */
  text: string;
  /** Structural, minute-free signal compared for idempotence. */
  material: string;
  /** True when nothing in the digest needs the model's attention. */
  healthy: boolean;
}

/** One health check's verdict: a boolean plus the human-readable label. */
interface HealthSignal {
  healthy: boolean;
  label: string;
}

/** Simple hash for idempotence checks (not cryptographic). */
function simpleHash(text: string): string {
  let hash = 0;
  for (let i = 0; i < text.length; i++) {
    const char = text.charCodeAt(i);
    hash = (hash << 5) - hash + char;
    hash = hash & hash; // Convert to 32bit integer
  }
  return Math.abs(hash).toString(36);
}

/** Compact human age for the CTO digest (seconds / minutes / hours). */
function describeAge(ms: number): string {
  if (ms < 60_000) return `${Math.max(0, Math.round(ms / 1000))}s`;
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `${minutes}m`;
  return `${Math.round(minutes / 6) / 10}h`;
}

export class CTOMonitor {
  private config: RepoOSConfig;
  private index: LiveIndex;
  private cto: CTOManager;
  private runner?: AgentRunner;
  private timer: ReturnType<typeof setInterval> | null = null;
  private eventQueue: string[] = [];
  private eventDebounce: ReturnType<typeof setTimeout> | null = null;
  /**
   * Hash of the last *material* board signal we ran (or deliberately skipped)
   * on. Structural, not rendered: idle-minute counters change every minute but
   * are not material, so they must not retrigger a run (#0649).
   */
  private lastMaterialHash: string = "";
  /** Cleared as soon as the worktree becomes active again: one nudge per idle stretch. */
  private nudgedIdleTasks = new Set<string>();
  /**
   * Last skip reason recorded per task (#0873), so a machine under pressure or
   * a running gate is logged once per idle stretch rather than on every tick.
   */
  private idleSkipReported = new Map<string, string>();
  /** Optional allowlisted recovery pass (#0688), wired from the server boot. */
  private safeActions: (() => Promise<void>) | null = null;
  /** Called when the monitor wakes (#0728 CTO heartbeat). */
  private heartbeatTouch: (() => void) | null = null;
  private readonly probes: CTOMonitorProbes;

  constructor(
    config: RepoOSConfig,
    index: LiveIndex,
    cto: CTOManager,
    runner?: AgentRunner,
    probes: CTOMonitorProbes = {},
  ) {
    this.config = config;
    this.index = index;
    this.cto = cto;
    this.runner = runner;
    this.probes = probes;
  }

  start(intervalMs: number = 300_000): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.checkNow("timer");
    }, intervalMs);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.eventDebounce) {
      clearTimeout(this.eventDebounce);
      this.eventDebounce = null;
    }
  }

  /** Trigger a monitor check from an event (task status change, review complete, etc). */
  onEvent(reason: string): void {
    this.eventQueue.push(reason);
    if (this.eventDebounce) clearTimeout(this.eventDebounce);
    this.eventDebounce = setTimeout(() => {
      const detail = this.eventQueue.join("; ");
      this.eventQueue = [];
      void this.checkNow("event", detail);
    }, 2000);
  }

  /**
   * `kind` names the trigger (timer | event | manual); `detail` carries the
   * event reason(s). Both are recorded on the run so the Tokens view shows why
   * a CTO pass happened, not just that it did (#0649).
   */
  async checkNow(kind: string = "manual", detail?: string): Promise<void> {
    if (!this.cto.enabled()) return;
    this.heartbeatTouch?.();

    // This is deliberately independent of the CTO's longer report turn: an
    // engineer nudge should still be timely if a report is in progress. The
    // master kill switch (#0727) halts the automatic nudge too.
    if (this.config.automation?.paused !== true) {
      await this.nudgeIdleActiveTasks();
    }
    if (this.safeActions) {
      await this.safeActions();
    }

    if (this.cto.isRunning()) return;

    const built = await this.buildDigest();
    if (!built) return;

    const materialHash = simpleHash(built.material);

    // Deterministic pre-check: a healthy board costs a tick, never a model
    // call. Record the material hash so the next material change re-runs.
    if (this.shouldSkipHealthy() && built.healthy) {
      this.lastMaterialHash = materialHash;
      return;
    }

    // Idempotence on the structural signal (task ids + stuck kinds + counts),
    // not the rendered text: an unchanged board with an idle-minute counter
    // ticking must not rerun the model. This replaces the old
    // identical-within-60s check, which both reran on cosmetic text changes
    // and gave up on a genuinely unchanged board after a minute.
    if (materialHash === this.lastMaterialHash) return;

    this.lastMaterialHash = materialHash;
    await this.cto.run(built.text, this.triggerLabel(kind, detail));
  }

  wireSafeActions(fn: () => Promise<void>): void {
    this.safeActions = fn;
  }

  wireHeartbeatTouch(fn: () => void): void {
    this.heartbeatTouch = fn;
  }

  private shouldSkipHealthy(): boolean {
    // Default on; an explicit false is the only way to opt out.
    return this.config.ctoSkipHealthy !== false;
  }

  private triggerLabel(kind: string, detail?: string): string {
    const trimmed = detail?.trim();
    return kind === "event" && trimmed ? `event: ${trimmed}` : kind;
  }

  /**
   * Offer one completion reminder to an engineer who is genuinely idle.
   *
   * "No worktree activity" alone is not idleness: a long check, a test run, a
   * remote-validation wait, a headless browser step, an in-flight review or a
   * thrashing machine all leave files untouched (#0873). Every one of those
   * holds the nudge and records the reason once, so the board shows why the
   * engineer was silent instead of sending a reminder that queues behind the
   * work and arrives as noise.
   */
  private async nudgeIdleActiveTasks(): Promise<void> {
    const now = Date.now();
    const idleMs = resolveCtoNudgeIdleMs(this.config);
    const cooldownMs = resolveCtoNudgeCooldownMs(this.config);
    const activeIds = new Set<string>();
    // Sample machine pressure at most once per tick.
    let pressure: string | null | undefined;
    const pressureNow = (): string | null => {
      if (pressure === undefined) pressure = this.currentPressureReason();
      return pressure;
    };
    const active = this.index.getTasks("active");
    if (this.runner) clearExpiredHoldPauses(active, this.runner);
    for (const task of active) {
      // Archived tasks are parked (#0657): never nudge them, even if their
      // underlying status is active.
      if (task.isArchived) continue;
      // A needs-input task is waiting for the human; don't queue a reminder
      // that could be mistaken for an automatic restart invitation.
      if (task.needsInput) continue;
      // #0960: a held task is inert for all automation, including idle nudges.
      if (isHoldActive(task)) continue;
      if (task.assignee === "human" || task.assignedTo.trim().toLowerCase() === "human") continue;
      activeIds.add(task.id);
      if (this.runner?.isPaused(task.id)) {
        this.idleSkipReported.delete(task.id);
        continue;
      }

      const runnerRunning = this.runner?.isRunning(task.id) ?? false;
      // Only a completed engineer turn can establish a repeated blocker. Do
      // this after all inert/paused/running guards so an active turn cannot be
      // interrupted and a stale task file cannot abort the monitor tick.
      // A handoff, review, remote check or queued message means the last
      // reports are not the final word yet.
      const inFlight = {
        handoffInFlight: this.runner?.isHandoffInFlight(task.id) ?? false,
        pendingHandoff: this.runner?.hasPendingHandoff(task.id) ?? false,
        reviewRunning: this.probes.reviewRunning?.(task.id) ?? false,
        remoteValidationRunning: this.probes.remoteValidationRunning?.(task.id) ?? false,
        messageQueued: this.runner?.hasQueuedMessages?.(task.id) ?? false,
      };
      if (!runnerRunning && !Object.values(inFlight).some(Boolean)) {
        const repeatedBlocker = repeatedEngineerBlocker(task.body);
        if (repeatedBlocker) {
          try {
            patchTaskFile(this.config, task.absPath, {
              needsInput: true,
              needsInputReason: "repeated-engineer-blocker",
              needsInputDetail: `The engineer ended two consecutive turns reporting the same blocker: ${repeatedBlocker}. A human should review it before work resumes.`,
              note: "needs human input after repeated engineer blocker",
            });
            await this.index.applyFileChange(task.absPath);
          } catch (err) {
            console.error(
              `[repoos] CTO could not flag repeated blocker for #${task.id}: ${(err as Error).message}`,
            );
          }
          continue;
        }
      }
      // Only a tracked turn needs a process sample. For an idle task the
      // RepoOS-owned data below (run state, agent-log mtime, turn-end event)
      // decides — no process inspection, which a sandbox may deny (#0715).
      const process = runnerRunning
        ? await this.processStateFor(task.id, true)
        : NO_ENGINEER_PROCESS;
      const recentWorktreeActivity =
        runnerRunning &&
        (await hasRecentWorktreeActivity(this.config.root, task.branch, idleMs, now));
      const agentLogRecent = this.agentLogRecent(task.id, idleMs, now);
      const signal = readEngineerCleanExitSignal(task.body);
      const lastCleanExitAt = lastEngineerCleanExitAt(task.body);
      const lastNudgeAt = this.lastNudgedAt(task);
      const cleanExitSinceNudge =
        signal.clean &&
        lastCleanExitAt !== null &&
        lastNudgeAt !== null &&
        Date.parse(lastCleanExitAt) > lastNudgeAt;
      const decision = decideIdleNudge({
        runnerRunning,
        processGroupAlive: process.groupAlive,
        busyChild: process.busyChild,
        paused: false,
        ...inFlight,
        recentWorktreeActivity,
        agentLogRecent,
        cleanExitSinceNudge,
        idleForMs: this.idleFor(task, now),
        idleThresholdMs: idleMs,
        cooldownActive: this.wasRecentlyNudged(task, now, cooldownMs),
        pressureReason: pressureNow(),
      });

      if (!decision.nudge) {
        this.recordIdleSkip(task, decision.reason, decision.detail);
        if (
          decision.reason === "recent-activity" ||
          decision.reason === "not-running" ||
          decision.reason === "paused"
        ) {
          this.nudgedIdleTasks.delete(task.id);
          this.idleSkipReported.delete(task.id);
        }
        // Keep the in-memory reminder for a task already nudged inside the
        // cooldown, so it is not re-checked on every tick.
        if (decision.reason === "cooldown") this.nudgedIdleTasks.add(task.id);
        continue;
      }

      const engineer = resolveAgentForTask(this.config, task);
      const idleMinutes = Math.max(1, Math.round(idleMs / 60_000));
      // #0507: this nudge used to say "commit and hand off to review", which
      // engineers reasonably read as `repoos mv <id> review` — a bare
      // frontmatter write that skipped the checks and, because it moved the
      // task out of `active`, got the asking agent killed and booked as a dev
      // error (#0505, #0499). Name the command that actually records a handoff,
      // and say plainly that it does not move the task.
      const message =
        `CTO check-in: this task has had no worktree activity for ${idleMinutes} minute` +
        `${idleMinutes === 1 ? "" : "s"}. If a long step is still running, finish it; otherwise ` +
        "please run the relevant verification and hand off — either run " +
        "`repoos mv <this task's id> review` or finish your reply with the " +
        "`::repoos-handoff-ready::` signal. Both ask RepoOS to run the checks and move the task; " +
        "neither sets the status yourself. Or clearly report the blocker.";
      if (!this.cto.sendTaskMessage(task.id, message, engineer)) continue;

      // The write emits an SSE task.corrected event for the human. Apply it
      // immediately too; relying solely on the file watcher makes the board
      // lag on some filesystems.
      if (this.cto.recordAutomaticNudge(task, idleMinutes)) {
        this.nudgedIdleTasks.add(task.id);
        this.idleSkipReported.delete(task.id);
        void this.index.applyFileChange(task.absPath);
      }
    }
    for (const id of this.nudgedIdleTasks) {
      if (!activeIds.has(id)) this.nudgedIdleTasks.delete(id);
    }
    for (const id of this.idleSkipReported.keys()) {
      if (!activeIds.has(id)) this.idleSkipReported.delete(id);
    }
  }

  /** Time since the task's last recorded activity; 0 when it has no valid stamp. */
  private idleFor(task: Task, now: number): number {
    const updated = task.updated_at ? Date.parse(task.updated_at) : NaN;
    return Number.isFinite(updated) ? Math.max(0, now - updated) : 0;
  }

  /** Runner process sample, with a conservative fallback for test doubles. */
  private async processStateFor(
    taskId: string,
    runnerRunning: boolean,
  ): Promise<EngineerProcessState> {
    if (this.probes.engineerProcess) return await this.probes.engineerProcess(taskId);
    if (this.runner?.engineerProcessState) return await this.runner.engineerProcessState(taskId);
    return runnerRunning
      ? { tracked: true, groupAlive: true, busyChild: null }
      : NO_ENGINEER_PROCESS;
  }

  private currentPressureReason(): string | null {
    if (this.probes.pressureReason) return this.probes.pressureReason();
    return pressureReason(this.config);
  }

  /** Record a held nudge once per reason per idle stretch (#0873). */
  private recordIdleSkip(
    task: Task,
    reason: IdleNudgeSkipReason | null,
    detail: string | null,
  ): void {
    if (!reason || !shouldRecordIdleSkip(reason)) return;
    const text = describeIdleSkip(reason, detail);
    if (!text) return;
    if (this.idleSkipReported.get(task.id) === text) return;
    if (typeof this.cto.recordIdleNudgeSkip !== "function") return;
    if (this.cto.recordIdleNudgeSkip(task, text)) {
      this.idleSkipReported.set(task.id, text);
      void this.index.applyFileChange(task.absPath);
    }
  }

  /** Whether an agent log for this task was written inside the idle window. */
  private agentLogRecent(taskId: string, idleMs: number, now: number): boolean {
    const age = this.agentLogAgeMs(taskId, now);
    return age !== null && age < idleMs;
  }

  /** Milliseconds since the newest agent log for this task, or null when none exists. */
  private agentLogAgeMs(taskId: string, now: number = Date.now()): number | null {
    const cacheDir = join(this.config.root, this.config.cacheDir ?? ".repoos", "agent-logs");
    let newest: number | null = null;
    for (const name of [`${taskId}.out.log`, `${taskId}.err.log`]) {
      try {
        const stat = statSync(join(cacheDir, name));
        newest = newest === null ? stat.mtimeMs : Math.max(newest, stat.mtimeMs);
      } catch {
        /* no log for this task */
      }
    }
    return newest === null ? null : Math.max(0, now - newest);
  }

  /** When the most recent durable CTO completion nudge was recorded. */
  private lastNudgedAt(task: Task): number | null {
    const marker = new RegExp(`- ([^\\n]+) · ${AUTOMATIC_NUDGE_MARKER}`, "g");
    let match: RegExpExecArray | null;
    let last = 0;
    while ((match = marker.exec(task.body)) !== null) {
      const at = Date.parse(match[1]);
      if (Number.isFinite(at)) last = Math.max(last, at);
    }
    return last > 0 ? last : null;
  }

  /** Cooldown survives a server reload, while the in-memory set handles normal idle stretches. */
  private wasRecentlyNudged(task: Task, now: number, cooldownMs: number): boolean {
    const last = this.lastNudgedAt(task);
    return last !== null && now - last < cooldownMs;
  }

  private async buildDigest(): Promise<BuiltDigest | null> {
    // Archived tasks are parked (#0657): they must not appear in the digest's
    // stuck list or count as work in progress. The status counts below come
    // from `index.counts()`, which already excludes them.
    const tasks = this.index
      .getTasks()
      .filter((task) => !task.isArchived && task.assignee !== "human");
    const lines: string[] = [];

    lines.push("## Task Status Summary");
    lines.push("");

    const counts = { inbox: 0, ready: 0, active: 0, review: 0, done: 0 };
    for (const task of tasks) {
      if (task.status in counts) counts[task.status as keyof typeof counts]++;
    }
    lines.push(`- **Inbox**: ${counts.inbox} tasks`);
    lines.push(`- **Ready**: ${counts.ready} tasks (waiting to start)`);
    lines.push(`- **Active**: ${counts.active} tasks (in progress)`);
    lines.push(`- **Review**: ${counts.review} tasks (awaiting sign-off)`);
    lines.push(`- **Done**: ${counts.done} tasks`);
    lines.push("");

    lines.push("## Potentially Stuck Tasks");
    lines.push("");

    const stuckTasks = tasks.filter((t) => this.isTaskStuck(t));
    if (stuckTasks.length === 0) {
      lines.push("None — all tasks look healthy.");
    } else {
      for (const task of stuckTasks) {
        lines.push(`- **#${task.id}** (${task.status}): ${this.describeStuckSignal(task)}`);
      }
    }
    lines.push("");

    const build = this.buildHealth();
    const processes = await this.processHealth();
    const orphanedRuns = this.probes.orphanedRunProcesses?.() ?? [];
    lines.push("## Build and Process Health");
    lines.push("");
    lines.push(`- Build marker: ${build.label}`);
    lines.push(`- Agent turns: ${processes.label}`);
    lines.push("");
    if (orphanedRuns.length > 0) {
      // #1134: high load used to be reported only as a number. Name the cause:
      // a finished turn left these processes behind, with the PIDs to prove it.
      lines.push("## Orphaned run processes");
      lines.push("");
      for (const process of orphanedRuns.slice(0, 12)) {
        const state = process.state === "reaped" ? "stopped by RepoOS" : "STILL RUNNING";
        const task = process.taskId ? `#${process.taskId} ` : "";
        const cpu =
          process.cpuTimeMs !== undefined ? `, cpu ${describeAge(process.cpuTimeMs)}` : "";
        const age = process.ageMs !== undefined ? `, age ${describeAge(process.ageMs)}` : "";
        lines.push(
          `- ${task}PID ${process.pid} — ${process.command.trim().slice(0, 140)} ` +
            `(${state}${cpu}${age})`,
        );
      }
      if (orphanedRuns.length > 12) {
        lines.push(`- +${orphanedRuns.length - 12} more`);
      }
      lines.push("");
    }

    // #0715: RepoOS-owned idle evidence. The CTO agent used to be told to work
    // out "slow vs stalled" from `ps`, which a sandbox may deny (the 2026-11-04
    // report: "sandbox denied process inspection", "server unavailable"). Run
    // state, agent-log mtime and the durable turn-end event say the same thing
    // from data RepoOS already owns.
    const activeTasks = tasks.filter((task) => task.status === "active");
    if (activeTasks.length) {
      lines.push("## Active engineer state");
      lines.push("");
      for (const task of activeTasks) {
        const signal = readEngineerCleanExitSignal(task.body);
        const lastCleanExit = lastEngineerCleanExitAt(task.body);
        const lastNudge = this.lastNudgedAt(task);
        const logAge = this.agentLogAgeMs(task.id);
        const runState =
          this.runner?.isRunning(task.id) === true
            ? "running"
            : this.runner?.isPaused(task.id) === true
              ? "paused"
              : this.runner?.isHandoffInFlight(task.id) === true
                ? "handoff-in-flight"
                : "idle";
        const turnEnd = signal.stoppedByPerson
          ? "stopped by request"
          : signal.clean
            ? "clean exit without a handoff"
            : "no clean-exit event";
        const nudgeAfter =
          lastCleanExit !== null && lastNudge !== null && lastNudge >= Date.parse(lastCleanExit);
        lines.push(
          `- **#${task.id}** (active): run=${runState}; agent log ${
            logAge === null ? "not found" : `updated ${describeAge(logAge)} ago`
          }; last turn end=${turnEnd}; completion nudge sent after it=${nudgeAfter ? "yes" : "no"}`,
        );
      }
      lines.push("");
    }

    const orphanedStillRunning = orphanedRuns.filter((process) => process.state !== "reaped");
    const healthy =
      stuckTasks.length === 0 &&
      build.healthy &&
      processes.healthy &&
      orphanedStillRunning.length === 0;

    // The material signal is what a run is *for*: task identities and why
    // each is stuck, the board counts, and a boolean build/process verdict.
    // It deliberately excludes the rendered text — including the per-minute
    // idle counters in describeStuckSignal — so a board that is unchanged in
    // substance never re-triggers a model call (#0649).
    const material = [
      `counts=${counts.inbox},${counts.ready},${counts.active},${counts.review},${counts.done}`,
      ...stuckTasks.map((t) => `${t.id}:${this.stuckKind(t)}`),
      `build=${build.healthy ? "ok" : "bad"}`,
      `proc=${processes.healthy ? "ok" : "bad"}`,
      `orphans=${orphanedRuns
        .map((process) => `${process.pid}:${process.state}`)
        .sort()
        .join(",")}`,
    ].join("|");

    return { text: lines.join("\n"), material, healthy };
  }

  /**
   * A stable, minute-free stuck classification — the structural reason a task
   * is stuck, not how long it has been that way.
   */
  private stuckKind(task: Task): string {
    if (task.status === "active") return "active-idle";
    if (task.status === "review") return "review-stale";
    if (task.body.includes("::handoff::") && task.status !== "done") return "handoff-no-done";
    return "unknown";
  }

  private buildHealth(): HealthSignal {
    try {
      const srcDir = join(this.config.root, "src");
      const distDir = join(this.config.root, "dist");

      if (!existsSync(srcDir) || !existsSync(distDir)) {
        return {
          healthy: false,
          label: "src or dist directory missing — cannot check staleness",
        };
      }

      const srcStat = statSync(srcDir);
      const distStat = statSync(distDir);
      const srcTime = srcStat.mtimeMs;
      const distTime = distStat.mtimeMs;

      if (distTime < srcTime) {
        const staleSec = Math.round((srcTime - distTime) / 1000);
        return {
          healthy: false,
          label: `⚠️ stale — src updated ${staleSec}s ago, dist needs rebuild`,
        };
      }
      return { healthy: true, label: "✓ fresh" };
    } catch {
      return { healthy: false, label: "? unable to check staleness" };
    }
  }

  /**
   * RepoOS-owned process signal (#0715): report the live turns the runner is
   * tracking instead of shelling out to `ps aux`. The old check failed outright
   * in a sandbox and then blamed "unable to check processes", while the real
   * idle question (is a turn running, is its agent log moving, did it end
   * without a handoff) is answerable from the digest's own state.
   */
  private async processHealth(): Promise<HealthSignal> {
    const running =
      typeof this.runner?.running === "function" ? this.runner.running() : ([] as unknown[]);
    const orphans = this.probes.orphanedRunProcesses?.() ?? [];
    const stillRunning = orphans.filter((process) => process.state !== "reaped");
    const orphanNote =
      orphans.length === 0
        ? ""
        : stillRunning.length > 0
          ? ` — ⚠ ${stillRunning.length} orphaned run process(es) still running (PIDs ${stillRunning
              .map((process) => process.pid)
              .join(", ")})`
          : ` — ${orphans.length} orphaned run process(es) stopped since the last digest`;
    if (running.length === 0) {
      return {
        healthy: stillRunning.length === 0,
        label: `✓ no live agent turns${orphanNote}`,
      };
    }
    return {
      healthy: stillRunning.length === 0,
      label: `✓ ${running.length} tracked agent turn(s) running${orphanNote}`,
    };
  }

  private isTaskStuck(task: Task): boolean {
    // Active task with idle session for too long (no agent running)
    if (task.status === "active" && task.updated_at) {
      const lastActivity = Date.parse(task.updated_at);
      const staleness = Date.now() - lastActivity;
      if (staleness > 15 * 60 * 1000) return true; // 15 minutes
    }

    // Review task stuck with no action for too long
    if (task.status === "review" && task.updated_at) {
      const lastActivity = Date.parse(task.updated_at);
      const staleness = Date.now() - lastActivity;
      if (staleness > 30 * 60 * 1000) return true; // 30 minutes
    }

    // Check for handoff-but-no-done pattern (0172): task body has handoff marker
    // but status hasn't transitioned to done
    const hasHandoffMarker = task.body.includes("::handoff::");
    if (hasHandoffMarker && task.status !== ("done" as any)) {
      return true;
    }

    return false;
  }

  private describeStuckSignal(task: Task): string {
    if (task.status === "active") {
      const lastActivity = task.updated_at ? Date.parse(task.updated_at) : 0;
      const min = Math.round((Date.now() - lastActivity) / 60_000);
      return `active, idle session (${min}m with no output)`;
    }

    if (task.status === "review") {
      const lastActivity = task.updated_at ? Date.parse(task.updated_at) : 0;
      const min = Math.round((Date.now() - lastActivity) / 60_000);
      return `review stuck, no action taken (${min}m stale)`;
    }

    if (task.body.includes("::handoff::") && task.status !== "done") {
      return `handoff requested but not finalized — task still in ${task.status}, should be done`;
    }

    return "possibly stuck";
  }
}
