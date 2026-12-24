/**
 * Background watchdog for `active` and `review` tasks whose agent session is
 * dead or stalled (#0180/#0286).
 *
 * ACTIVE tasks (#0180): a task sitting silently in `active` — no live agent
 * process, no recent activity — is detected, the reason it stopped is recorded
 * in the task transcript (agent crashed / exited without a handoff / never
 * started), and it is surfaced by auto-transitioning to a visible state.
 *
 * A task is considered stuck for the ACTIVE path when:
 * - status === 'active'
 * - No agent process is running (`runner.isRunning(id)` === false) and no
 *   server-side handoff is finalizing
 * - Not already flagged `needsInput` (the human is on it)
 * - Not deliberately paused (0070) — `runner.isPaused(id)` is true
 * - No activity since the most recent `status →active` transition (or no
 *   activity at all) for longer than the staleness threshold
 *
 * REVIEW tasks (#0286): a task sitting in `review` whose REVIEWER agent session
 * died silently — no report, no completion log entry, no running process — is
 * detected the same way. The recovery differs: a fresh reviewer run is kicked
 * off (the same action as the human's "Review again"), leaving an Activity
 * trail. If the auto-retry is exhausted and the task is still stuck (no report,
 * no running review), it is escalated to `needsInput` for a human rather than
 * looped.
 *
 * On detection of an ACTIVE task the watchdog:
 * 1. Clears a phantom runner-registry row whose process group is gone (#0863),
 *    so "already running" with no process cannot mask the stall (#0888).
 * 2. Classifies the failure reason — `never-started` (no session ever began),
 *    `crashed` (the persisted handoff log shows an interrupted turn), or
 *    `exited-without-handoff` (a session ran, its process ended, but no clean
 *    handoff signal followed).
 * 3. For a clean exit without a handoff (#0888 — including a deferred
 *    handoff) resumes the engineer through the crash-recovery launch path,
 *    bounded to 3 resumes per 30 minutes per task. At the cap the task is
 *    surfaced as `needs_input` instead of nudged forever.
 * 4. Otherwise records the reason in the task's Activity log and surfaces the
 *    task by auto-transitioning it out of the silent `active` state
 *    (`watchdog.autoTransition`, default on): to `review` when the worktree
 *    holds work (committed or uncommitted — reviewable, never to be silently
 *    discarded, the #0172 lesson), else back to `ready` where it can be picked
 *    up again. The write goes through the live index, so the board updates and
 *    the existing ntfy status-change notification fires. When auto-transition
 *    is disabled it falls back to `needsInput` (the #0156 escalation), which
 *    fires the existing needs-input notification.
 *
 * Guards:
 * - Never fires while the server is mid-reload (`canRun` is observed every
 *   scan — the reload manager reports `isReloading()` during handover).
 * - Never marks a task whose agent is legitimately paused.
 * - Bounded: a task is surfaced/retried at most once per stuck episode
 *   (persisted Activity marker, so the bound survives reloads; the in-memory
 *   set is only a fast path).
 */
import { writeFileSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { RepoOSConfig, Task } from "../core/types.js";
import type { LiveIndex, RepoEvent } from "./live-index.js";
import type { AgentRunner } from "./agents.js";
import type { Logger } from "../core/logger.js";
import type { ReviewReport, ReviewRunResult } from "./review.js";
import { REVIEW_RUN_TRIGGERS } from "./review-automation.js";
import { effectiveStalenessNow } from "../core/agent-run-health.js";
import { parseTask, serializeTask, recordChange } from "../core/task.js";
import { isHoldActive } from "../core/task-selection.js";
import { clearExpiredHoldPauses } from "./hold-guard.js";
import {
  commitTaskFile,
  gitOutputAsync,
  worktreeListAsync,
  worktreeStatusAsync,
} from "../core/git.js";
import { getGitWorker } from "./git-worker.js";
import { clearQueueMarker, readQueueMarkers } from "../core/local-queue-marker.js";
import { CHECK_WAIT_STALLED_MS, formatWaitDuration } from "../core/check-wait.js";
import {
  inspectCrossProcessSlots,
  localCheckLockRoot,
  localFallbackSerializeLockRoot,
  playwrightLockRoot,
} from "../core/cross-process-slots.js";
import { HANDOFF_DEADLINE_MS, scheduleHandoffSignalRetry } from "./handoff.js";
import {
  emitHandoffSupersededIfNeeded,
  readHandoffStatus,
  reconcileHandoffStatus,
} from "./handoff-status.js";
import { handoffProcessLive } from "./handoff-live.js";
import { isTaskClosingOut } from "./close-out-lock.js";
import {
  DEFAULT_ENGINEER_STALL_RESUME_LIMIT,
  DEFAULT_ENGINEER_STALL_RESUME_WINDOW_MS,
  ENGINEER_STALL_RESUME_LOG_KEY,
  parseEngineerStallResumeLog,
  planEngineerStallResume,
  readEngineerCleanExitSignal,
} from "../core/engineer-crash-recovery.js";
import {
  recoverEngineerAfterStalledCleanExit,
  type EngineerStallRecoveryContext,
} from "./engineer-crash-recovery.js";
import { relaunchEngineerOnActiveTask } from "./engineer-launch.js";
import { recoverActiveTasksWithoutEngineer } from "./active-without-engineer-recovery.js";
import {
  IDENTICAL_HANDOFF_FAILURES_REASON,
  assessHandoffFailureLoop,
  parkTaskForIdenticalHandoffFailures,
  readTaskBranchHead,
  scheduleIdenticalCheckFailureEngineerRestart,
  shouldParkForIdenticalHandoffFailures,
} from "./handoff-failure-loop.js";

const DEFAULT_STALENESS_THRESHOLD_MS = 5 * 60 * 1000; // 5 minutes
const WATCHDOG_INTERVAL_MS = 15 * 1000; // Reconcile agent liveness and scan tasks every 15 seconds

/** Activity-log marker the watchdog writes/reads to bound surfacing once. */
const SURFACED_ACTIVITY = /watchdog: auto-surfaced stuck task/;
/** A queue marker older than this was left by a dead process (#0974 follow-up). */
const STALE_QUEUE_MARKER_MS = 6 * 60 * 60_000;
const ESCALATED_ACTIVITY = /watchdog: escalated to needs_input/;
/** Activity-log marker the watchdog writes/reads to bound reviewer retry once. */
const REVIEW_RETRIED_ACTIVITY = /watchdog: auto-retried dead reviewer session/;
const HANDOFF_FAILURE_ACTIVITY = /handoff failed · (.+)$/m;
const HANDOFF_RETAINED = /handoff retained for recovery/;
const HANDOFF_RECOVERY_ATTEMPTED = /handoff recovery attempted/;

/** Why a dead/stalled active task's agent session stopped. */
export type DeadAgentReason = "never-started" | "crashed" | "exited-without-handoff";

/** The dead-session classification plus the exact transcript reason string. */
export interface DeadAgentClassification {
  kind: DeadAgentReason;
  reason: string;
}

/**
 * Best-effort next-step suggestion for an escalation note, matched from the
 * captured failure reason. A generic fallback beats a wrong diagnosis.
 */
export function suggestNextStep(reason: string): string {
  const r = reason.toLowerCase();
  if (/retained for recovery/.test(r)) {
    return "the handoff request was retained for recovery — it will be finalized automatically on the next server start";
  }
  if (/recovery attempted.*finalization failed/.test(r)) {
    return "handoff recovery was attempted but failed — open the task and resume the session manually to finish and hand off";
  }
  if (/permission|approval|allowed|confirm|prompt/.test(r)) {
    return (
      "check the transcript for an unanswered permission/approval prompt — see " +
      "docs/adr/0005-agents-use-repoos-apis-for-privileged-operations.md"
    );
  }
  if (/signal|handoff|rendered|ansi|kiro/.test(r)) {
    return (
      "the handoff signal may not have been detected — ask the agent to put " +
      "`::repoos-handoff-ready::` at the start of a line (preferably alone) " +
      "after checks pass"
    );
  }
  if (/interrupted|stopped|killed|crash|exit/.test(r)) {
    return "the agent turn was interrupted — open the task and resume the session in its worktree to finish and hand off";
  }
  if (/timeout|stall|hung|hang|busy/.test(r)) {
    return "the agent stalled or timed out — see DEFAULT_STALL_TIMEOUT_MS in src/server/agents.ts";
  }
  return "resume the session manually from the task's worktree and check for uncommitted work";
}

/**
 * Pure stuck-detection over a task's Activity log. True when the log has a
 * `status →active` transition and no Activity entry after it for at least
 * `stalenessMs` (a task with zero entries after going active is the purest
 * stuck shape — its clock runs from the transition itself).
 */
export function isStuckActiveTask(body: string, stalenessMs: number, now: number): boolean {
  const transitionAt = lastStatusTransitionTime(body, "active");
  if (transitionAt === null) return false;
  return now - lastActivityTime(body, transitionAt) >= stalenessMs;
}

/**
 * Pure stuck-detection over a task's Activity log for the `review` status.
 * Mirrors `isStuckActiveTask` but bounds the episode by the most recent
 * `status →review` transition: a review task is candidate-stuck when no
 * Activity entry after it (or none at all) exists for at least `stalenessMs`.
 *
 * This is deliberately only the Activity-log staleness half of the decision.
 * The "the review actually completed" half (a report file exists) and the
 * "a review is genuinely in flight" half live in `isStuck`, because they need
 * the `ReviewManager` and filesystem, not just the body string.
 */
export function isStuckReviewTask(body: string, stalenessMs: number, now: number): boolean {
  const transitionAt = lastStatusTransitionTime(body, "review");
  if (transitionAt === null) return false;
  return now - lastActivityTime(body, transitionAt) >= stalenessMs;
}

/** Detect two consecutive clean engineer exits that report the same blocker. */
export function repeatedEngineerBlocker(body: string): string | null {
  const activeMarker = [
    ...body.matchAll(/^- \d{4}-\d{2}-\d{2}T[^\s]+ · status [a-z_]+→active.*$/gm),
  ].at(-1);
  const episode = activeMarker?.index === undefined ? body : body.slice(activeMarker.index);
  // A raised or dismissed flag closes the episode: reports before it were
  // already put in front of the human.
  const needsInputMarker = [
    ...episode.matchAll(
      /^- \S+ · (?:needs_input\b|watchdog: escalated to needs_input|needs human input).*$/gm,
    ),
  ].at(-1)?.index;
  const currentEpisode = needsInputMarker === undefined ? episode : episode.slice(needsInputMarker);
  const reports = [
    ...currentEpisode.matchAll(
      /engineer turn ended without a handoff:[^\n]*?last assistant: ([^·\n]+)/g,
    ),
  ].map((match) => (match[1] ?? "").replace(/\s+/g, " ").trim());
  if (reports.length < 2) return null;
  const latest = reports.at(-1)!;
  const previous = reports.at(-2)!;
  // When both reports name their blocker, compare only that part: the status
  // boilerplate around it is reworded every turn.
  const marker = /\bblocker:\**/i;
  const marked = marker.test(previous) && marker.test(latest);
  const focus = (value: string) => (marked ? value.slice(value.search(marker)) : value);
  const words = (value: string) => new Set(value.toLowerCase().match(/[a-z][a-z0-9_-]{3,}/g) ?? []);
  const a = words(focus(previous));
  const b = words(focus(latest));
  const shared = [...a].filter((word) => b.has(word));
  const blockerLanguage =
    /\b(block(?:ed|er|s)?|broken|cannot|can't|unable|fail(?:s|ed|ing|ure)?|error|reject(?:s|ed)?|refus(?:es|ed)|denied|waiting on|waiting for|needs? (?:a )?human|won't|doesn't work)\b/i;
  // Require a substantial shared blocker phrase; this tolerates small wording
  // differences and the 240-character truncation.
  if (
    !blockerLanguage.test(previous) ||
    !blockerLanguage.test(latest) ||
    shared.length < 3 ||
    shared.length / Math.min(a.size, b.size) < (marked ? 0.45 : 0.6)
  )
    return null;
  return latest;
}

/** Directories never worth scanning for agent activity: irrelevant or huge. */
const ACTIVITY_SCAN_SKIP = new Set([".git", "node_modules"]);
/** Bound on files inspected per scan — a stuck-check must never become slow. */
const ACTIVITY_SCAN_FILE_LIMIT = 2000;

/**
 * True when any file in `dir` was modified within `withinMs` of `now`.
 * Depth-first, bounded by `ACTIVITY_SCAN_FILE_LIMIT`, returns at the first
 * qualifying file found rather than walking the whole tree.
 */
function hasRecentMtime(
  dir: string,
  withinMs: number,
  now: number,
  budget: { left: number },
): boolean {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return false;
  }
  for (const e of entries) {
    if (budget.left <= 0) return false;
    if (ACTIVITY_SCAN_SKIP.has(e.name)) continue;
    const full = join(dir, e.name);
    if (e.isDirectory()) {
      if (hasRecentMtime(full, withinMs, now, budget)) return true;
      continue;
    }
    if (!e.isFile()) continue;
    budget.left--;
    try {
      if (now - statSync(full).mtimeMs <= withinMs) return true;
    } catch {
      /* file vanished mid-scan — not evidence either way */
    }
  }
  return false;
}

/**
 * True when a task's worktree has a file modified within `stalenessMs` of
 * `now` — evidence of a genuinely live agent independent of the in-memory
 * runner registry.
 *
 * The registry (`AgentRunner.isRunning`) is a plain in-memory Map: it goes
 * empty on every server restart, with no record of which PID belonged to
 * which task (#0214). During this repo's own reload-churn-heavy sessions that
 * makes `isRunning()` report false for a still-working agent constantly, not
 * as a rare edge case — the exact false-positive #0203 was filed against
 * ("the agent was never dead: it kept running... and kept writing source
 * files"). The registry cannot be trusted alone; the worktree's own file
 * mtimes are a signal that survives a restart because they live on disk, not
 * in server memory.
 */
export async function hasRecentWorktreeActivity(
  root: string,
  branch: string | undefined,
  stalenessMs: number,
  now: number,
): Promise<boolean> {
  if (!branch) return false;
  const path = await getGitWorker(root).worktreePath(branch);
  if (!path) return false;
  return hasRecentMtime(path, stalenessMs, now, { left: ACTIVITY_SCAN_FILE_LIMIT });
}

/**
 * Classify why an active task's agent session is dead. The `task` is the
 * freshly-parsed on-disk Task (its Activity log may carry a persisted
 * `handoff failed · …` entry); `runner.output(id)` reveals whether the task
 * ever had a session (in-memory or persisted) at all.
 */
export function classifyDeadAgentReason(task: Task, runner: AgentRunner): DeadAgentClassification {
  // A persisted handoff failure is the strongest signal: the turn reached the
  // handoff boundary but its process ended uncleanly (or the task could not be
  // resolved) — the "killed mid-turn" shape.
  const failed = extractHandoffFailure(task.body);
  if (failed) {
    // Check if this is a check failure that has been exhausted
    if (/check failed after \d+ automatic retries/.test(failed)) {
      return {
        kind: "crashed",
        reason: `check-failed-after-retries · ${failed}`,
      };
    }

    // Recovery was attempted but finalization failed — surface that outcome,
    // not the original "retained for recovery" which is now stale (#0235).
    if (HANDOFF_RECOVERY_ATTEMPTED.test(task.body)) {
      return {
        kind: "crashed",
        reason:
          "handoff recovery was attempted after an interrupted turn but finalization failed — manual intervention needed",
      };
    }
    // A "retained for recovery" failure means the request was persisted and
    // will be re-fired on the next server boot — not truly crashed (#0235).
    if (HANDOFF_RETAINED.test(failed)) {
      return {
        kind: "crashed",
        reason:
          "agent turn was interrupted with a pending handoff — retained for recovery on next server start",
      };
    }
    return {
      kind: "crashed",
      reason: `agent crashed or was interrupted mid-turn — ${failed}`,
    };
  }
  // No session ever existed: the task went active but no agent process was
  // ever launched (or its session was never persisted).
  if (!runner.output(task.id)) {
    return {
      kind: "never-started",
      reason: "agent never started — no session exists for this task",
    };
  }
  // A session ran and ended, but the agent never emitted a clean handoff.
  return {
    kind: "exited-without-handoff",
    reason: "agent exited without emitting the handoff signal",
  };
}

/**
 * Where a stuck task lands when surfaced: `review` whenever its worktree holds
 * any work (committed branch commits OR uncommitted changes — either way it is
 * reviewable, and moving it to `ready` could discard it on a clean restart),
 * else `ready` to go back in the pile. Without a branch/worktree there is no
 * work to look at, so `ready`.
 */
export async function autoTransitionTarget(
  config: RepoOSConfig,
  task: Task,
): Promise<"ready" | "review"> {
  if (!task.branch) return "ready";
  if (task.hotfix) {
    const out = await gitOutputAsync(config.root, ["status", "--porcelain"]);
    return out ? "review" : "ready";
  }
  const status = await worktreeStatusAsync(config.root, task.branch);
  return status.dirty ? "review" : "ready";
}

/** The most recent persisted handoff-failure reason in an Activity log, if any. */
function extractHandoffFailure(body: string): string | null {
  const match = body.match(HANDOFF_FAILURE_ACTIVITY);
  return match?.[1]?.trim() || null;
}

/**
 * Whether the task's Activity log already shows a watchdog surface/escalation
 * SINCE the most recent `status →active` transition. Scoped the same way
 * `isStuckActiveTask`/`lastActivityTime` already are — an unscoped whole-body
 * match was a confirmed bug (#0271 follow-up, task #0243): a task surfaced
 * once, then restarted to `active` again (by a human or a fresh run), can get
 * stuck a second time — but the OLD marker from the first, already-resolved
 * session never leaves the append-only Activity log, so an unscoped check
 * permanently disables the watchdog for that task for the rest of its life.
 * #0243 sat silently `active` for 4+ days this way. Scanning only entries
 * after the current transition-into-active line fixes it: each active
 * session gets its own fresh "not yet surfaced" state.
 */
function alreadySurfaced(body: string): boolean {
  const lines = body.split("\n");
  const activityIndex = lines.findIndex((line) => line.trim() === "## Activity");
  if (activityIndex === -1) return false;
  for (let i = lines.length - 1; i > activityIndex; i--) {
    const line = lines[i];
    if (SURFACED_ACTIVITY.test(line) || ESCALATED_ACTIVITY.test(line)) return true;
    // The most recent transition INTO active bounds this session — anything
    // above it (further back) belongs to an earlier, already-resolved one.
    if (/^- \d{4}-\d{2}-\d{2}T\S+ · status [a-z_]+→active\b/.test(line)) return false;
  }
  return false;
}

/**
 * Whether the watchdog has already auto-retried a dead REVIEWER since the most
 * recent `status →review` transition. Scoped exactly like `alreadySurfaced`:
 * scanning only entries after the current transition-into-review keeps each
 * review episode's retry budget (at most one) independent of earlier episodes
 * the append-only Activity log never forgets.
 */
function alreadyRetriedReview(body: string): boolean {
  const lines = body.split("\n");
  const activityIndex = lines.findIndex((line) => line.trim() === "## Activity");
  if (activityIndex === -1) return false;
  for (let i = lines.length - 1; i > activityIndex; i--) {
    const line = lines[i];
    if (REVIEW_RETRIED_ACTIVITY.test(line)) return true;
    // The most recent transition INTO review bounds this episode.
    if (/^- \d{4}-\d{2}-\d{2}T\S+ · status [a-z_]+→review\b/.test(line)) return false;
  }
  return false;
}

/**
 * Whether a stored review report belongs to the CURRENT review episode — i.e.
 * its `at` timestamp post-dates the most recent `status →review` transition.
 *
 * The report file is never cleared when a new review round starts (only the
 * session conversation is reset, #0110), so an old report from a PRIOR round
 * still reads back and would otherwise mask a current dead reviewer. Comparing
 * against the episode's transition time makes "a report exists" mean "this
 * round's review really completed" instead of "some report ever existed".
 */
function isReportForCurrentEpisode(reportAt: string, body: string): boolean {
  const transitionAt = lastStatusTransitionTime(body, "review");
  if (transitionAt === null) return true; // no transition on record — assume current
  const t = Date.parse(reportAt);
  if (Number.isNaN(t)) return false;
  return t >= transitionAt;
}

export interface TaskWatchdogOptions {
  /**
   * Observed each scan; when it returns false the scan is skipped entirely.
   * The server uses this to make the watchdog never fire mid-reload (#0180).
   */
  canRun?: () => boolean;
  /**
   * When true (default), a stuck task is auto-transitioned to a visible state
   * (`review`/`ready`). When false, the #0156 fallback applies instead: the
   * task is escalated to `needsInput` and left `active`.
   */
  autoTransition?: boolean;
  /**
   * The review manager surface, when the watchdog should also recover dead
   * REVIEWER sessions (#0286). Without it (or when a report already exists),
   * review tasks are left alone entirely — the review is either complete or
   * out of scope for this watchdog.
   */
  reviews?: WatchdogReviewManager;
  /**
   * A stuck task just escalated to `needsInput` (#0570): the failure tl;dr
   * pass schedules its one-shot Debugger diagnosis off this. Fire-and-forget;
   * the escalation itself never waits on it.
   */
  onDiagnosableFailure?: (taskId: string, reason: string) => void;
  /**
   * Logger for the clean-exit resume path (#0888). Optional: the watchdog works
   * without one, and the shared engineer launch only needs `task`.
   */
  logger?: Pick<Logger, "task">;
  /**
   * Test seam for the clean-exit resume launch (#0888). Production uses the
   * shared engineer relaunch path, exactly like crash recovery.
   */
  launch?: typeof relaunchEngineerOnActiveTask;
  /** SSE fan-out for durable handoff-status reconciliation (#1085). */
  emitEvent?: (e: RepoEvent) => void;
}

/**
 * The minimal `ReviewManager` surface the watchdog's reviewer-recovery path
 * depends on. Kept structural (not the concrete class) so the watchdog only
 * couples to what it acts on and tests can substitute a fake.
 */
export interface WatchdogReviewManager {
  /** Whether a reviewer run is currently in flight for the task. */
  isRunning(taskId: string): boolean;
  /** The stored review report for the task, or null when none ever completed. */
  read(taskId: string): ReviewReport | null;
  /** Kick off a fresh review run (the same action the human's "Review again" does). */
  run(task: Task, opts?: import("./review.js").ReviewRunOptions): Promise<ReviewRunResult>;
}

export class TaskWatchdog {
  private config: RepoOSConfig;
  private index: LiveIndex;
  private runner: AgentRunner;
  private readonly autoTransition: boolean;
  private readonly canRun?: () => boolean;
  private readonly reviews?: WatchdogReviewManager;
  /** Failure tl;dr trigger (#0570) — fire-and-forget diagnosis of the escalation. */
  private readonly onDiagnosableFailure?: (taskId: string, reason: string) => void;
  /** Logger for the clean-exit resume path (#0888). */
  private readonly logger?: Pick<Logger, "task">;
  /** Test seam for the clean-exit resume launch (#0888). */
  private readonly launch?: typeof relaunchEngineerOnActiveTask;
  private readonly emitEvent?: (e: RepoEvent) => void;
  private timer: ReturnType<typeof setInterval> | null = null;
  private stalenessThresholdMs: number;
  /** Re-entry guard: a scan already in flight is skipped by the next tick. */
  private scanning = false;
  /** Wall time of the previous `checkNow` — sleep-aware staleness (#0678). */
  private lastWatchdogTickMs = Date.now();

  constructor(
    config: RepoOSConfig,
    index: LiveIndex,
    runner: AgentRunner,
    stalenessThresholdMs: number = DEFAULT_STALENESS_THRESHOLD_MS,
    opts: TaskWatchdogOptions = {},
  ) {
    this.config = config;
    this.index = index;
    this.runner = runner;
    this.stalenessThresholdMs = stalenessThresholdMs;
    this.autoTransition = opts.autoTransition !== false;
    this.canRun = opts.canRun;
    this.reviews = opts.reviews;
    this.onDiagnosableFailure = opts.onDiagnosableFailure;
    this.logger = opts.logger;
    this.launch = opts.launch;
    this.emitEvent = opts.emitEvent;
  }

  start(): void {
    if (process.env.REPOOS_PREVIEW_CHILD === "1") return;
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.checkNow();
    }, WATCHDOG_INTERVAL_MS);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /**
   * Wall time of the most recent watchdog tick, and its cadence (#0720) — so
   * the slow-run detector can tell a genuine long run from a laptop that was
   * asleep, using the same awake-time logic as the staleness watchdog (#0678).
   */
  awakeClock(): { lastTickMs: number; intervalMs: number } {
    return { lastTickMs: this.lastWatchdogTickMs, intervalMs: WATCHDOG_INTERVAL_MS };
  }

  /** Run one full scan now (used by the timer and by tests). */
  async checkNow(): Promise<void> {
    if (process.env.REPOOS_PREVIEW_CHILD === "1") return;
    if (this.canRun && !this.canRun()) return;
    // Re-entry guard: the timer fires every 60s and a scan is async; if an
    // earlier scan somehow overlaps (a slow disk, a blocked write), a second
    // would scan the same tasks concurrently. Skip it — the next tick covers
    // anything new. The scan body itself only does fast file/state work: any
    // long-lived work (a review run, a handoff retry) is fired fire-and-forget,
    // so a scan never blocks on it.
    if (this.scanning) return;
    this.scanning = true;
    const wallNow = Date.now();
    const stalenessNow = effectiveStalenessNow(
      wallNow,
      this.lastWatchdogTickMs,
      WATCHDOG_INTERVAL_MS,
    );
    this.lastWatchdogTickMs = wallNow;
    try {
      this.runner.reconcileDeadAgents?.();
      // #1015: bound a human message queued behind a silent engineer. The CTO
      // nudge holds on `message-queued` (another reminder would only queue
      // behind the first) and `restart-stalled-agent` refuses while a turn is
      // "running", so nothing else would ever deliver it.
      await this.recoverSilentEngineerQueues();
      // A hold that stopped an engineer left a pause. Once hold_until passes,
      // that pause must not keep this scan from resuming the task.
      clearExpiredHoldPauses(
        [...this.index.getTasks("active"), ...this.index.getTasks("review")],
        this.runner,
      );
      await recoverActiveTasksWithoutEngineer(
        {
          config: this.config,
          index: this.index,
          runner: this.runner,
          logger: (this.logger ?? { task: () => {} }) as Logger,
          launch: this.launch,
        },
        {
          now: stalenessNow,
          queuedMessageRecoverMs: this.config.watchdog?.queuedMessageRecoverMs,
        },
      );
      // The `active` status is scanned for the dead/stalled ENGINEER shape
      // (#0180). The `review` status is scanned too (#0286): a task whose
      // REVIEWER session died silently sits in `review` forever with no report
      // and no one to nudge it — the same failure mode as a dead engineer, just
      // on the review side where the watchdog never looked before.
      this.reconcileOrphanedHandoffStatuses(stalenessNow);
      for (const status of ["active", "review"] as const) {
        for (const task of this.index.getTasks(status)) {
          // #0960: a held task is inert for all automation, including the
          // watchdog's stuck detection, auto-resume and auto-escalation.
          if (isHoldActive(task)) continue;
          if (await this.isStuck(task, stalenessNow)) {
            await this.handleStuck(task);
          }
        }
      }
      this.escalateStaleQueueWaits();
    } finally {
      this.scanning = false;
    }
  }

  /**
   * Bound a human message queued behind a silent engineer (#1015).
   *
   * A message sent while a turn is running waits for that turn to end. That is
   * correct while the engineer is working, but a turn can be alive and
   * producing nothing — a hung provider call, or an engineer adopted across a
   * server restart whose process outlives the turn that spawned it. Without
   * this the message waits forever and the board only ever says "an
   * undelivered message is already queued". The runner owns every guard
   * (silence window, known work child, pause, handoff); this sweep just offers
   * each task that has a queue.
   */
  private async recoverSilentEngineerQueues(): Promise<void> {
    if (typeof this.runner.recoverSilentEngineerWithQueuedMessage !== "function") return;
    for (const task of this.index.getTasks("active")) {
      if (task.isArchived || task.needsInput || isHoldActive(task)) continue;
      if (task.assignee === "human" || task.assignedTo.trim().toLowerCase() === "human") continue;
      if (
        typeof this.runner.hasQueuedMessages === "function" &&
        !this.runner.hasQueuedMessages(task.id)
      ) {
        continue;
      }
      try {
        await this.runner.recoverSilentEngineerWithQueuedMessage(
          task.id,
          this.config.watchdog?.queuedMessageRecoverMs,
        );
      } catch (error) {
        console.error(
          `[repoos] watchdog: queued-message recovery failed for #${task.id}: ${(error as Error).message}`,
        );
      }
    }
  }

  /** Clear handoff-status records that outlived their finalization (#1085). */
  private reconcileOrphanedHandoffStatuses(now: number): void {
    for (const status of ["active", "review"] as const) {
      for (const task of this.index.getTasks(status)) {
        if (isHoldActive(task)) continue;
        if (readHandoffStatus(this.config, task.id).state !== "running") continue;
        const before = readHandoffStatus(this.config, task.id);
        const after = reconcileHandoffStatus(this.config, task.id, {
          taskStatus: task.status,
          handoffLive: handoffProcessLive(this.config, task.id, this.runner),
          latestReviewAt: this.reviews?.read(task.id)?.at ?? null,
          nowMs: now,
          staleAfterMs: HANDOFF_DEADLINE_MS,
        });
        emitHandoffSupersededIfNeeded(before, after, task.id, this.emitEvent);
      }
    }
  }

  private async isStuck(task: Task, now: number = Date.now()): Promise<boolean> {
    // An archived task is parked (#0657): it is never surfaced or escalated,
    // even if its underlying status is active/review. The human set it aside
    // on purpose; unarchiving restores the stuck-detection window.
    if (task.isArchived) return false;
    // A task the human is already flagged on is not stuck-but-unnoticed: don't
    // auto-surface or re-escalate it.
    if (task.needsInput) return false;
    if (task.needsInputReason === IDENTICAL_HANDOFF_FAILURES_REASON) return false;
    // An agent process is running, or a server-side handoff is finalizing. A
    // runner row whose process group is already gone is a phantom, not work
    // (#0863): clear it here so it cannot mask a stalled task forever (#0888).
    if (this.runner.isRunning(task.id) && !this.runner.releasePhantomForStart(task.id)) {
      return false;
    }
    if (this.runner.isHandoffInFlight(task.id)) return false;
    // Server-side finalization persists the handoff until a terminal result
    // (#0501). Skip only that shape — not an interrupted turn that also left
    // a pending file but recorded HANDOFF_RETAINED in the Activity log.
    if (this.runner.hasPendingHandoff(task.id)) {
      const fresh = this.readCurrent(task);
      if (!HANDOFF_RETAINED.test(fresh.body)) return false;
    }
    // A deliberately paused agent is legitimate — never disturb it (#0180).
    if (this.runner.isPaused(task.id)) return false;
    if (task.status === "review") {
      return this.isStuckReview(task, now);
    }
    // Bounded: never surface a task the watchdog already surfaced.
    if (alreadySurfaced(task.body)) return false;
    if (!isStuckActiveTask(task.body, this.stalenessThresholdMs, now)) return false;
    // The Activity log looks stale, but `isRunning()` above only reflects the
    // in-memory registry, which is empty after every server restart with no
    // memory of which PID belonged to this task (#0214). Before surfacing,
    // check the worktree's own file mtimes — durable, on-disk evidence a
    // registry reset can't erase. Skips the scan entirely once the log
    // already proves recent activity, so the common case pays nothing extra.
    if (
      await hasRecentWorktreeActivity(this.config.root, task.branch, this.stalenessThresholdMs, now)
    ) {
      return false;
    }
    return true;
  }

  /**
   * The `review`-status half of stuck detection. A review task is stuck when
   * its reviewer session ended without ever producing a report for THIS round
   * and no review is in flight — the silent-death shape (#0286). A report that
   * EXISTS for the current episode (written after the current `→review`
   * transition) means the review already completed and surfaced itself, so it
   * is not stuck even if it "failed"; only a round that produced nothing at all
   * needs the watchdog.
   */
  private async isStuckReview(task: Task, now: number): Promise<boolean> {
    if (!this.reviews) return false; // no review manager wired — nothing to do
    if (this.reviews.isRunning(task.id)) return false;
    // A report post-dating this episode's →review transition means this round's
    // review completed. A report from a PRIOR round (older `at`) is stale — the
    // report file is never cleared between rounds — and must not mask a current
    // dead reviewer.
    const report = this.reviews.read(task.id);
    if (report && isReportForCurrentEpisode(report.at, task.body)) return false;
    if (!isStuckReviewTask(task.body, this.stalenessThresholdMs, now)) return false;
    // Durable on-disk worktree evidence a live agent (engineer) is still
    // active; a registry reset can't erase mtimes (#0214/#0203). The
    // completed-review `reviews.read` check above already ruled out the
    // finished case, so this is only a false-suppression guard, never a mask.
    if (
      await hasRecentWorktreeActivity(this.config.root, task.branch, this.stalenessThresholdMs, now)
    ) {
      return false;
    }
    return true;
  }

  private async handleStuck(task: Task): Promise<void> {
    // Re-read fresh from disk (the index copy can lag the canonical board) and
    // re-check the guards against the on-disk reality.
    const current = this.readCurrent(task);
    if (current.status === "review") {
      this.handleStuckReview(current);
      return;
    }
    if (current.status !== "active") return;
    if (alreadySurfaced(current.body)) return;

    const repeatedBlocker = repeatedEngineerBlocker(current.body);
    if (repeatedBlocker) {
      this.escalateToNeedsInput(
        current,
        `engineer reported the same blocker in two consecutive turns: ${repeatedBlocker}`,
        "repeated-engineer-blocker",
      );
      return;
    }

    const { kind, reason } = classifyDeadAgentReason(current, this.runner);

    // Check if this is a terminal check failure that should immediately set needs_input
    if (reason.startsWith("check-failed-after-retries")) {
      this.escalateToNeedsInput(current, reason);
      return;
    }

    if (await this.handleIdenticalHandoffFailureLoop(current)) return;

    // #0888: a clean turn that never asked for review leaves the task silently
    // `active`. A deferred handoff must always resume the engineer so it reads
    // the queued message; otherwise the pre-existing quick signal retry gets
    // first refusal, and once its (lifetime) budget is spent this bounded
    // watchdog resume takes over instead of surfacing the task for a human.
    // A task assigned to a human is never resumed by either path.
    const assignedToHuman =
      current.assignee === "human" || current.assignedTo.trim().toLowerCase() === "human";
    // A deliberate stop is not a stall: never nudge or resume it, regardless of
    // the legacy signal-retry budget (#0888).
    const stoppedByPerson = readEngineerCleanExitSignal(current.body).stoppedByPerson;
    if (kind === "exited-without-handoff" && !assignedToHuman && !stoppedByPerson) {
      if (readEngineerCleanExitSignal(current.body).deferred > 0) {
        if (await this.handleStalledCleanExit(current)) return;
      }
      if (
        scheduleHandoffSignalRetry(this.config, current, this.runner, (absPath) =>
          this.index.applyFileChange(absPath, { guarded: true }),
        )
      ) {
        return;
      }
      if (await this.handleStalledCleanExit(current)) return;
    } else if (!stoppedByPerson && (await this.handleStalledCleanExit(current))) {
      return;
    }
    if (this.autoTransition) {
      await this.surfaceTask(current, await autoTransitionTarget(this.config, current), reason);
      return;
    }
    // Fallback (#0156): keep the task active but flag it for the human.
    this.escalateToNeedsInput(current, reason);
  }

  /**
   * Apply the stalled-clean-exit policy (#0888): a task whose last turn ended
   * cleanly without a handoff is resumed through the same launch path as crash
   * recovery, bounded by `DEFAULT_ENGINEER_STALL_RESUME_LIMIT` per window; at
   * the cap it is surfaced as `needs_input` instead of nudged forever.
   *
   * Returns true when the policy owns this task (a resume was launched, or the
   * cap surfaced it); false means "not a clean-exit stall — use the existing
   * dead-session handling".
   */
  private async handleStalledCleanExit(task: Task): Promise<boolean> {
    const signal = readEngineerCleanExitSignal(task.body);
    const classification = classifyDeadAgentReason(task, this.runner);
    const queuedInRunner =
      typeof this.runner.queuedMessageSummary === "function"
        ? (this.runner.queuedMessageSummary().find((q) => q.id === task.id)?.count ?? 0)
        : 0;
    const queuedMessages = Math.max(signal.deferred, queuedInRunner);
    const exitKind =
      signal.clean || classification.kind === "exited-without-handoff" || queuedInRunner > 0
        ? "clean"
        : "unknown";
    const closingOut = isTaskClosingOut(this.config.root, this.config.cacheDir, task.id);
    const handedOff = await handoffSinceLastCommit(this.config, task);
    // A human message queued for this task lives in the runner, not in the
    // clean-exit signal, so the signal's deferred count can be zero while a
    // message waits. Treat it as a deferred handoff so the engineer is resumed
    // to read it, instead of skipping the task as "no clean-exit signal" (the
    // gap that left #0994 active with an undelivered message for hours).
    const plan = planEngineerStallResume({
      status: task.status,
      isArchived: task.isArchived,
      needsInput: task.needsInput,
      assignedToHuman:
        task.assignee === "human" || task.assignedTo.trim().toLowerCase() === "human",
      paused: this.runner.isPaused(task.id),
      stoppedByPerson: signal.stoppedByPerson,
      running:
        this.runner.isRunning(task.id) ||
        (typeof this.runner.isQueued === "function" && this.runner.isQueued(task.id)),
      handoffInFlight: this.runner.isHandoffInFlight(task.id),
      pendingHandoff: this.runner.hasPendingHandoff(task.id),
      closingOut,
      handoffRequested: false,
      exitKind,
      handoffDeferred: queuedMessages > 0,
      queuedMessages,
      handoffSinceLastCommit: handedOff,
      episodeStart: signal.episodeStart,
      resumes: parseEngineerStallResumeLog(task.extra?.[ENGINEER_STALL_RESUME_LOG_KEY]),
      now: Date.now(),
      limit: DEFAULT_ENGINEER_STALL_RESUME_LIMIT,
      windowMs: DEFAULT_ENGINEER_STALL_RESUME_WINDOW_MS,
    });
    if (plan.action === "skip") return false;

    const context: EngineerStallRecoveryContext = {
      exitKind,
      handoffDeferred: queuedMessages > 0,
      queuedMessages,
      handoffSinceLastCommit: handedOff,
    };
    // Fire-and-forget, like the reviewer retry: a resume runs bootstrap and a
    // real turn, and one slow launch must not stall detection of other stuck
    // tasks on this sweep. The persisted resume log bounds re-entry.
    void recoverEngineerAfterStalledCleanExit(
      {
        config: this.config,
        index: this.index,
        runner: this.runner,
        logger: this.logger,
        launch: this.launch,
      },
      task.id,
      context,
    )
      .then((outcome) => {
        if (outcome.action === "surfaced") {
          this.onDiagnosableFailure?.(task.id, "watchdog-stuck");
        }
      })
      .catch((err: unknown) => {
        console.error(
          `[repoos] watchdog: clean-exit resume failed for #${task.id}: ${(err as Error).message}`,
        );
      });
    return true;
  }

  /**
   * Recover a task whose REVIEWER session died silently mid-review (#0286).
   *
   * Unlike the `active` path (which resumes/restarts the ENGINEER), a dead
   * reviewer is recovered by kicking off a FRESH reviewer run — the same
   * action the human takes manually via "Review again". It never touches
   * engineer state: the task stays in `review` for a human to sign off.
   *
   * Bounded the same way the `active` path is bounded: one automatic retry per
   * review episode (persisted Activity marker, scoped to the current
   * `→review` transition). If the retry is exhausted and the task is still
   * stuck — no report, no running review — it is escalated to `needsInput`
   * for a human instead of looping forever on a genuinely broken reviewer.
   */
  private handleStuckReview(task: Task): void {
    if (!this.reviews) return;
    const current = this.readCurrent(task);
    if (current.status !== "review") return;
    if (current.needsInput) return;
    if (this.reviews.isRunning(current.id)) return;
    // This episode's review completed — only a stale report from a prior round
    // would read back here, and that must not block recovery of a dead reviewer
    // in the current round (#0286 review round 2 fix).
    const report = this.reviews.read(current.id);
    if (report && isReportForCurrentEpisode(report.at, current.body)) return;

    // One automatic retry is the budget; a second stuck episode is a broken
    // reviewer config, not bad luck — hand it to a human, tracked in the log.
    if (alreadyRetriedReview(current.body)) {
      this.escalateToNeedsInput(
        current,
        "reviewer session died and the automatic retry did not recover it — the review agent may be misconfigured",
        "review-failed",
      );
      return;
    }

    // Record the retry (trail + bound) before kicking off a fresh run, so the
    // attempt survives even a mid-run restart and the retry stays at most one.
    const note =
      "watchdog: auto-retried dead reviewer session · the reviewer agent produced no report and its session ended — starting a fresh review";
    try {
      recordChange(current, note);
      this.writeTask(current);
      commitTaskFile(this.config.root, current.absPath, `docs(${current.id}): update task`);
    } catch (err) {
      console.error(
        `[repoos] watchdog: failed to record review retry for #${task.id}: ${(err as Error).message}`,
      );
      return;
    }
    // Fire-and-forget, never awaited: a review can run for up to
    // `review.timeoutMinutes` (15 min by default), and `checkNow` is a background scan that must stay fast so it can
    // keep detecting OTHER stuck tasks on the same sweep. The retry marker above
    // already bounds it, and `ReviewManager.isRunning` short-circuits re-entry for
    // this same task, so there is nothing to await. Mirrors how the route layer
    // starts a review (`void reviews.run(...)`).
    void this.reviews.run(current, { trigger: REVIEW_RUN_TRIGGERS.WATCHDOG_STUCK_REVIEW });
  }

  /**
   * Move a stuck task out of the silent `active` state: write the status +
   * reason in one Activity entry, then commit so main stays mergeable and the
   * indexing write surfaces the change to the board + ntfy notification.
   */
  /**
   * When the branch tip has not moved since the last identical check failure,
   * do not auto-surface into `review` (that only re-runs validation). Park at
   * the cap, or restart the engineer once with the failure text (#0693).
   */
  private async handleIdenticalHandoffFailureLoop(task: Task): Promise<boolean> {
    const head = await readTaskBranchHead(this.config, task);
    const state = assessHandoffFailureLoop(task, head);
    if (!state.lastFailureIsCheck || !state.branchUnchanged) return false;

    if (shouldParkForIdenticalHandoffFailures(task, head)) {
      const detail = state.lastFailure?.detail ?? "check failed";
      parkTaskForIdenticalHandoffFailures(this.config, task, detail, (absPath) =>
        this.index.applyFileChange(absPath),
      );
      return true;
    }

    if (
      !this.runner.isRunning(task.id) &&
      state.lastFailure &&
      (await scheduleIdenticalCheckFailureEngineerRestart(
        this.config,
        task,
        state.lastFailure,
        this.runner,
        (absPath) => this.index.applyFileChange(absPath),
      ))
    ) {
      return true;
    }

    // Unchanged tree with a known check failure — surfacing to `review` would
    // only spin validation again; stay quiet until the branch moves or a human acts.
    return true;
  }

  private async surfaceTask(task: Task, target: "ready" | "review", reason: string): Promise<void> {
    const current = this.readCurrent(task);
    if (current.status !== "active") return;
    if (alreadySurfaced(current.body)) return;
    if (target === "review" && (await this.handleIdenticalHandoffFailureLoop(current))) return;
    try {
      const note = `watchdog: auto-surfaced stuck task · status active→${target} · ${reason} · next step: ${suggestNextStep(reason)}`;
      current.status = target;
      current.needsInput = false;
      current.needsInputReason = undefined;
      recordChange(current, note);
      this.writeTask(current);
      commitTaskFile(this.config.root, current.absPath, `docs(${current.id}): update task`);
    } catch (err) {
      console.error(`[repoos] watchdog: failed to surface #${task.id}: ${(err as Error).message}`);
    }
  }

  /**
   * Escalate a stuck task (#0156 fallback): set `needsInput: true` (which
   * surfaces on the board and fires the existing `notifyNeedsInput`
   * notification) and append an Activity entry with the failure reason and a
   * suggested next step. The task stays `active` — visible, not silent.
   */
  private escalateToNeedsInput(
    task: Task,
    failureReason?: string,
    needsInputReason?: string,
  ): void {
    let current: Task;
    try {
      current = this.readCurrent(task);
    } catch (err) {
      console.error(`[repoos] watchdog: failed to escalate #${task.id}: ${(err as Error).message}`);
      return;
    }
    if (current.needsInput || alreadySurfaced(current.body)) return;

    const reason =
      failureReason ?? extractHandoffFailure(current.body) ?? "handoff signal was not detected";

    const note = `watchdog: escalated to needs_input · ${reason} · next step: ${suggestNextStep(reason)}`;
    try {
      current.needsInput = true;
      const escalatedReason =
        needsInputReason ??
        (reason.startsWith("check-failed-after-retries")
          ? "check-failed-after-retries"
          : "watchdog-stuck");
      current.needsInputReason = escalatedReason;
      recordChange(current, note);
      this.writeTask(current);
      // Schedule the tl;dr for this failure (#0570) — fire-and-forget; the
      // escalation above is already written and must never wait on it.
      this.onDiagnosableFailure?.(current.id, escalatedReason);
    } catch (err) {
      console.error(
        `[repoos] watchdog: failed to write escalation for #${task.id}: ${(err as Error).message}`,
      );
    }
  }

  private readCurrent(task: Task): Task {
    return parseTask({
      content: readFileSync(task.absPath, "utf8"),
      absPath: task.absPath,
      root: this.config.root,
      defaultStatus: this.config.defaultStatus,
      defaultAssignee: this.config.defaultAssignee,
    });
  }

  /** Queue markers are non-blocking waiting state. Only broken waits need input. */
  private escalateStaleQueueWaits(): void {
    let markers;
    try {
      markers = readQueueMarkers(this.config.root, this.config.cacheDir ?? ".repoos");
    } catch {
      return;
    }
    const abnormalWaits = new Map<string, { message: string; waitedMs: number }>();
    const now = Date.now();
    for (const marker of markers) {
      const since = Date.parse(marker.since);
      if (!Number.isFinite(since)) continue;
      const waitedMs = now - since;
      // A marker is only written while a gate waits. One older than any real
      // wait was left behind by a process that died mid-wait (2026-10-28: a
      // 7-day-old marker flagged done task #0001); delete it, never surface it.
      if (waitedMs > STALE_QUEUE_MARKER_MS) {
        clearQueueMarker(
          this.config.root,
          this.config.cacheDir ?? ".repoos",
          marker.taskId,
          marker.kind,
        );
        continue;
      }
      const task = this.index.getTask(marker.taskId);
      // Only a task whose check can be running: never flag done or parked work.
      if (!task || (task.status !== "active" && task.status !== "review")) continue;
      if (task.isArchived) continue;
      if (isHoldActive(task)) continue;
      const cacheDir = this.config.cacheDir ?? ".repoos";
      const lockRoot =
        marker.pool === "local-fallback-serialize"
          ? localFallbackSerializeLockRoot(this.config.root, cacheDir)
          : marker.kind === "playwright"
            ? playwrightLockRoot(this.config.root, cacheDir)
            : localCheckLockRoot(this.config.root, cacheDir);
      const holders = marker.kind === "pressure" ? [] : inspectCrossProcessSlots(lockRoot);
      const dead = holders.find((holder) => holder.dead);
      const stalled = holders.find((holder) => holder.heartbeatAgeMs >= CHECK_WAIT_STALLED_MS);
      const abnormal = dead
        ? `slot holder ${dead.pid} is dead`
        : stalled
          ? "slot holder has made no progress for 30 minutes (no heartbeat)"
          : waitedMs > HANDOFF_DEADLINE_MS
            ? "wait exceeds the handoff deadline"
            : null;
      if (abnormal)
        abnormalWaits.set(task.id, { message: `${marker.message}; ${abnormal}`, waitedMs });
    }
    for (const [id, wait] of abnormalWaits) {
      const task = this.index.getTask(id);
      if (task) this.escalateCheckWait(task, wait.message, wait.waitedMs);
    }
    // Clear ended/recovered waits, including legacy informational flags (#0974).
    {
      for (const task of this.index.getTasks()) {
        if (!task.needsInput || task.needsInputReason !== "check-wait") continue;
        if (!abnormalWaits.has(task.id)) this.clearCheckWaitEscalation(task);
      }
    }
  }

  private escalateCheckWait(task: Task, message: string, waitedMs: number): void {
    let current: Task;
    try {
      current = this.readCurrent(task);
    } catch (err) {
      console.error(`[repoos] watchdog: failed to escalate #${task.id}: ${(err as Error).message}`);
      return;
    }
    if (current.needsInput) return;
    const detail = `waiting: ${message || "for a free slot"} for ${formatWaitDuration(waitedMs)}`;
    const note = `watchdog: check wait escalated · ${detail} · next step: investigate the abnormal wait; the flag clears when the check starts`;
    try {
      current.needsInput = true;
      current.needsInputReason = "check-wait";
      current.needsInputDetail = detail;
      recordChange(current, note);
      this.writeTask(current);
      console.error(`[repoos] watchdog: #${task.id} ${detail}`);
    } catch (err) {
      console.error(
        `[repoos] watchdog: failed to write check-wait escalation for #${task.id}: ${(err as Error).message}`,
      );
    }
  }

  private clearCheckWaitEscalation(task: Task): void {
    let current: Task;
    try {
      current = this.readCurrent(task);
    } catch {
      return;
    }
    if (!current.needsInput || current.needsInputReason !== "check-wait") return;
    try {
      current.needsInput = false;
      current.needsInputReason = undefined;
      current.needsInputDetail = undefined;
      recordChange(current, "watchdog: check wait ended or recovered — cleared needs_input");
      this.writeTask(current);
    } catch {
      /* visibility only */
    }
  }

  private writeTask(task: Task): void {
    if (process.env.REPOOS_PREVIEW_CHILD === "1") return;
    writeFileSync(task.absPath, serializeTask(task));
    // Surface the change to the live index so the board updates and the
    // existing status-change/needs-input notification subscribers fire.
    this.index.applyFileChange(task.absPath);
  }
}

export function lastStatusTransitionTime(body: string, status: string): number | null {
  const lines = body.split("\n");
  const activityIndex = lines.findIndex((line) => line.trim() === "## Activity");
  if (activityIndex === -1) return null;
  for (let i = lines.length - 1; i > activityIndex; i--) {
    const match = lines[i].match(/^- (\d{4}-\d{2}-\d{2}T[^\s]+) · status [a-z_]+→(\w+)/);
    if (match && match[2] === status) {
      const t = Date.parse(match[1]);
      return Number.isNaN(t) ? null : t;
    }
  }
  return null;
}

/**
 * True when the task was handed off to review after the branch's most recent
 * commit — a completed handoff means there is no unfinished turn to resume.
 * A missing branch, worktree or commit means "no evidence of a later handoff",
 * so the clean-exit signal stands on its own.
 *
 * Only a review transition inside the CURRENT `→active` episode counts. A
 * review from an earlier episode was already bounced back to active (review
 * findings are unfinished work), so it must not suppress this episode's resume.
 */
export async function handoffSinceLastCommit(config: RepoOSConfig, task: Task): Promise<boolean> {
  const activeAt = lastStatusTransitionTime(task.body, "active");
  if (activeAt === null) return false;
  const handoffAt = lastStatusTransitionTime(task.body, "review");
  if (handoffAt === null || handoffAt <= activeAt || !task.branch) return false;
  const worktrees = await worktreeListAsync(config.root);
  const workdir = worktrees.get(task.branch)?.path ?? null;
  if (!workdir) return false;
  try {
    const raw = (await gitOutputAsync(workdir, ["log", "-1", "--format=%ct"])) ?? "";
    const seconds = Number(raw);
    if (!Number.isFinite(seconds) || seconds <= 0) return false;
    return handoffAt >= seconds * 1000;
  } catch {
    return false;
  }
}

/**
 * The timestamp of the most recent Activity entry after the `status →active`
 * transition. Falls back to the transition time itself when there is none.
 */
function lastActivityTime(body: string, afterTime: number): number {
  const lines = body.split("\n");
  const activityIndex = lines.findIndex((line) => line.trim() === "## Activity");
  if (activityIndex === -1) return afterTime;
  for (let i = lines.length - 1; i > activityIndex; i--) {
    const line = lines[i].trim();
    if (!line.startsWith("-")) continue;
    const match = line.match(/^- (\d{4}-\d{2}-\d{2}T[^\s]+) · /);
    if (!match) continue;
    const t = Date.parse(match[1]);
    if (Number.isNaN(t)) continue;
    if (t > afterTime) return t;
    // Entries are append-only, so the first one at-or-before the transition
    // means nothing newer exists.
    return afterTime;
  }
  return afterTime;
}
