import { isDocsOnlyCheck, DOCS_ONLY_SKIP_REASON } from "../core/check-docs-only.js";
import {
  checkSnapshot,
  compatibleCheckSnapshots,
  findReusableHandoffCheck,
} from "../core/check-reuse.js";
/**
 * Trusted finalization for a handoff capability.
 *
 * Agents only edit their assigned worktree and emit a structured readiness
 * signal (or run `repoos mv <own id> review` inside their runner session, which
 * records the same request — see handoff-request.ts). The runner binds that
 * request to its active turn and calls this code after the process exits. No
 * agent-controlled command or path is executed: task, branch and worktree are
 * all checked against RepoOS state.
 *
 * #0507: this is the ONE finalization path. It used to be reachable only from
 * a runner-minted capability, which left the Review button, board drag, a
 * direct PATCH and a `repoos mv` from a human's shell all going through the
 * bare commit/vacuity gate instead — and the route agents actually use
 * (`repoos mv <own id> review`) was the worst of them, because it also killed
 * the agent that asked. `finalizeReviewHandoff` is the same code without the
 * capability requirement, and every route in server.ts / routes/tasks.ts now
 * funnels through it; the shared body below is what both entry points run.
 */
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  lstatSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import {
  TIMEOUT_CLEANUP_GRACE_MS,
  processGroupAlive,
  terminateProcessGroupAndWait,
} from "../core/process-group.js";
import type { RepoOSConfig, Status, Task } from "../core/types.js";
import type { LogLevel } from "../core/logger.js";
import type { PreviewManager } from "./preview.js";
import {
  preflightUiEvidence,
  readUiHandoffGateEvidence,
  runUiHandoffGate,
  taskNeedsBrowserUiVerification,
  taskNeedsUiHandoffVerification,
} from "./ui-handoff-gate.js";
import {
  runGit,
  worktreePathForBranch,
  branchChangesSinceBase,
  uncommittedWorkFiles,
  workFileFilter,
  commitTaskFile,
  pathsChangedBetweenCommits,
  getChangedFilePaths,
  gitRunLockContention,
  retryOnGitLock,
  restoreForeignTaskBookkeepingFromMain,
  foreignTaskBookkeepingPaths,
} from "../core/git.js";
import { gitDirectorySnapshot } from "../core/git-directory-snapshot.js";
import { getGitWorker } from "./git-worker.js";
import { resolveDefaultBranch } from "../core/repo-log.js";
import { bookkeepingDirs } from "../core/config.js";
import { parseTask } from "../core/task.js";
import { isHoldActive } from "../core/task-selection.js";
import { taskWithLiveHold } from "./hold-guard.js";
import { assessTaskUnderspecified } from "../core/task-underspecified.js";
import { notifyGitMutation } from "../core/git-activity.js";
import { parseDocument, serializeDocument } from "../core/frontmatter.js";
import type { AgentHandoffRequest, AgentRunner } from "./agents.js";
import { resolveAgentForTask } from "./agents.js";
import {
  beginHandoffStatus,
  finishHandoffStatus,
  updateHandoffStatusStep,
  updateHandoffStatusProgress,
  readHandoffStatus,
  setHandoffWaitingReason,
} from "./handoff-status.js";
import { patchTaskFile } from "./write.js";
import { scheduleCloseOutRepairHandback } from "./close-out-repair.js";
import { guardReviewTransition } from "./review-guard.js";
import { guardStrayRepoosTomlOnTaskBranch } from "../core/repoos-toml-branch-guard.js";
import { checkGateHeadDriftAllowed } from "../core/check-gate-bookkeeping.js";
import {
  acquireCheckGateLock,
  checkGateBusyRun,
  checkGateWaitBudgetMs,
  waitForCheckGateRelease,
} from "./check-gate-lock.js";
import { runFormatFixes } from "../core/check-format.js";
import { recordWorktreeHandoffProtection } from "./worktree-handoff-guard.js";
import { closingOutRefusal, isTaskClosingOut } from "./close-out-lock.js";
import { clearHandoffFailureLoopMetadata } from "./handoff-failure-loop.js";
import type { TaskCheckManager, TaskCheckListener } from "./task-check.js";
import {
  DEFAULT_HOST_LOCK_WAIT_SECS,
  cancelRemoteBrowserCaptures,
  type RemoteValidator,
} from "./remote-validation.js";
import { remoteBrowserEvidenceTransport } from "./browser-capture-policy.js";
import {
  remotePreReviewEnabled,
  runRemotePreReviewGate,
  checkEnvAfterRemoteGate,
  REPOOS_CHECK_GATE_NOTE,
  REPOOS_REMOTE_VALIDATION_DONE,
  spawnedRepoosCheckArgs,
  type RemotePreReviewOutcome,
} from "./pre-review-remote-gate.js";
import { checkRunSkipped } from "../core/check-skip.js";
import {
  BRANCH_ADDS_PROJECT_NO_CHECK_PLAN,
  branchAddsBuildableProjectMarker,
} from "../core/check-buildable-project.js";
import { buildLastCheckFailureSummary } from "../core/check-failure-summary.js";
import {
  finalizeEngineeringReport,
  listEngineeringReports,
  resolveEngineeringReportBase,
} from "./engineering-reports.js";
import { engineeringReportRelPath, legacyEngineeringReportRelPath } from "../core/report-paths.js";

/** Plain-English handoff state while a running self-check holds the worktree (#1082). */
const CHECK_GATE_WAIT_LABEL = "Waiting for the running check to finish";

/**
 * Run one handoff git step that a running self-check may refuse. While it
 * waits, the handoff shows `CHECK_GATE_WAIT_LABEL`; the label is cleared in a
 * `finally`, so an error or timeout never leaves it stuck (#1082).
 */
async function runWhileCheckGateWait<T>(
  config: RepoOSConfig,
  taskId: string,
  deadlineAt: number,
  attempt: () => Promise<T>,
  busy: (result: T) => boolean,
): Promise<T> {
  // The label is keyed to the attempt that started the wait, so a late waiter
  // cannot mark a newer handoff as waiting (#1082).
  const attemptKey = readHandoffStatus(config, taskId).attemptKey;
  let waiting = false;
  try {
    const waited = await waitForCheckGateRelease(attempt, busy, {
      boardRoot: config.root,
      cacheDir: config.cacheDir ?? ".repoos",
      timeoutMs: checkGateWaitBudgetMs(deadlineAt),
      onWait: () => {
        waiting = true;
        setHandoffWaitingReason(config, taskId, CHECK_GATE_WAIT_LABEL, attemptKey);
      },
    });
    return waited.result;
  } finally {
    if (waiting) setHandoffWaitingReason(config, taskId, null, attemptKey);
  }
}

export type HandoffStep = "validate" | "check" | "verify" | "commit" | "review" | "main" | "done";

export interface HandoffResult {
  ok: boolean;
  detail?: string;
  step: HandoffStep;
  /** When false at the check step, the server must not auto-retry the engineer. */
  checkRetryable?: boolean;
}

interface RunResult {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: NodeJS.ErrnoException;
}

/**
 * The branch a task's work diverged from — the anchor for the merge-base used
 * by the bookkeeping restore, the stray-`repoos.toml` guard, the check scope and
 * the engineering-report base.
 *
 * Resolved from the repo's default branch (`main`), NOT from the main
 * checkout's `currentBranch()`. If the main checkout happens to sit on a
 * feature branch, `merge-base(feat/x, HEAD)` can miss a sibling file present in
 * both trees, so handoff would report a heal while the branch still carried the
 * file (#1076).
 */
async function handoffBaseBranch(config: RepoOSConfig): Promise<string> {
  return await resolveDefaultBranch(config.root);
}

export function runHandoffCommand(
  cmd: string,
  args: string[],
  cwd: string,
  timeoutMs: number,
  env?: NodeJS.ProcessEnv,
  onChunk?: (text: string) => void,
  registerCancel?: (cancel: () => Promise<boolean>) => void,
  taskId?: string,
): Promise<RunResult> {
  return new Promise((finish) => {
    const child = spawn(cmd, args, {
      cwd,
      env: env ?? process.env,
      detached: process.platform !== "win32",
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    let childClosed = false;
    let closeCode: number | null = null;
    let cancellationRequested = false;
    let timedOut = false;
    let termination: Promise<void> | undefined;
    let finalizePromise: Promise<void> | undefined;
    let closeResolve!: () => void;
    const childClose = new Promise<void>((resolveClose) => {
      closeResolve = resolveClose;
    });
    let timer: ReturnType<typeof setTimeout>;
    const done = (status: number | null, error?: NodeJS.ErrnoException): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      finish({ status, stdout, stderr, error });
    };
    child.stdout.on("data", (data: Buffer) => {
      const text = data.toString("utf8");
      stdout += text;
      onChunk?.(text);
    });
    child.stderr.on("data", (data: Buffer) => {
      const text = data.toString("utf8");
      stderr += text;
      onChunk?.(text);
    });
    child.on("error", (error: NodeJS.ErrnoException) => done(null, error));
    const finalize = (code: number | null): Promise<void> => {
      if (finalizePromise) return finalizePromise;
      finalizePromise = (async () => {
        if (child.pid && process.platform !== "win32") {
          if (!termination && processGroupAlive(child.pid)) {
            termination = terminateProcessGroupAndWait(child.pid, { taskId });
          }
          await termination;
        }
        done(cancellationRequested || timedOut ? null : code);
      })();
      return finalizePromise;
    };
    child.on("close", (code) => {
      childClosed = true;
      closeCode = code;
      closeResolve();
      void finalize(code);
    });
    registerCancel?.(async () => {
      if (settled) return true;
      if (!child.pid) return settled;
      cancellationRequested = true;
      if (process.platform === "win32") {
        child.kill("SIGTERM");
        await childClose;
        return settled;
      }
      termination ??= terminateProcessGroupAndWait(child.pid, { taskId });
      await termination;
      if (!childClosed) await childClose;
      await finalize(closeCode);
      return settled;
    });
    timer = setTimeout(() => {
      timedOut = true;
      if (!child.pid) return;
      if (process.platform === "win32") child.kill("SIGKILL");
      else
        termination ??= terminateProcessGroupAndWait(child.pid, {
          taskId,
          graceMs: TIMEOUT_CLEANUP_GRACE_MS,
        });
    }, timeoutMs);
  });
}

function samePath(a: string, b: string): boolean {
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return resolve(a) === resolve(b);
  }
}

/**
 * Clears a stale `check_retry_count` once a handoff's `repoos check` step
 * passes. The field exists only to cap `scheduleCheckFailureRetry`'s retries
 * and to let the board show "fixing check failure" while a retry is in
 * flight (0265) — left on the file after the check that mattered has passed,
 * it would mislabel any later, unrelated resume of this task's engineer
 * session as still fixing a check failure. Best-effort: never fails the
 * handoff over a cosmetic field.
 */
function clearCheckRetryCount(root: string, absPath: string): void {
  try {
    const raw = readFileSync(absPath, "utf8");
    const doc = parseDocument(raw);
    if (doc.data.check_retry_count === undefined) return;
    delete doc.data.check_retry_count;
    writeFileSync(absPath, serializeDocument(doc.data, `\n${doc.body}\n`, Object.keys(doc.data)));
    // Same bookkeeping-on-main concern as the retry writers below (#0682):
    // commit the cleared field so it never sits dirty and blocks close-out.
    commitTaskFile(root, absPath, "docs: clear check-failure retry count");
  } catch (err) {
    console.error(
      `[repoos] could not clear check_retry_count for ${absPath}: ${(err as Error).message}`,
    );
  }
}

function concise(run: RunResult): string {
  if (run.error) return run.error.message;
  return (
    [run.stdout, run.stderr]
      .join("\n")
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(-8)
      .join(" · ") || `exit ${run.status}`
  );
}

/**
 * Hard cap on the LOCAL `repoos check` child during handoff. It was 4 minutes,
 * which SIGKILLed the check mid-run on a loaded laptop (build + tests + UI
 * smoke + contrast audit take longer once the runner path is skipped), so
 * every handoff failed as a cancelled "Check plan" (2026-10-26, #0950). The
 * whole finalization is already bounded by HANDOFF_DEADLINE_MS; give the check
 * most of that. Override with REPOOS_LOCAL_CHECK_TIMEOUT_MS.
 */
const LOCAL_CHECK_TIMEOUT_MS = (() => {
  const raw = Number(process.env.REPOOS_LOCAL_CHECK_TIMEOUT_MS);
  return Number.isFinite(raw) && raw >= 60_000 ? raw : 20 * 60_000;
})();

async function runCheck(
  worktree: string,
  config: RepoOSConfig,
  onChunk?: (text: string) => void,
  extraEnv?: NodeJS.ProcessEnv,
  remoteGateOutcome: RemotePreReviewOutcome | { kind: "skip" } = { kind: "skip" },
  /** Task the gate is for — recorded in the check-run history (#0564). */
  taskId?: string,
  /**
   * Merge-base the run is scoped to, precomputed by the caller so the handle
   * metadata and the child env agree without a second resolution (#0564).
   * Absent → resolved here (legacy behavior).
   */
  changedBase?: string | null,
  registerCancel?: (cancel: () => Promise<boolean>) => void,
): Promise<RunResult> {
  const checkArgs = spawnedRepoosCheckArgs(config, remoteGateOutcome, "pre-review");
  // Prefer the assigned worktree's compiled CLI. A globally linked `repoos`
  // resolves build freshness relative to its own package checkout, which can
  // falsely pass or fail when finalizing a different linked worktree.
  const localCli = join(worktree, "dist", "cli", "index.js");
  const candidates: ReadonlyArray<readonly [string, ...string[]]> = existsSync(localCli)
    ? [[process.execPath, localCli, "check", ...checkArgs]]
    : [
        ["repoos", "check", ...checkArgs],
        ["bun", "run", "repoos", "check", ...checkArgs],
      ];
  // Scope the test step to what this branch actually changed since its
  // merge-base with main (see changedTestRef in commands/check.ts): this is
  // re-verifying the SAME isolated branch the engineer already self-checked,
  // not main's merged state, so narrowing coverage here is safe and cuts a
  // ~10-minute full run down to seconds for a typical small task. Falls back
  // to an unscoped (full) run when the merge-base can't be resolved.
  const base =
    changedBase !== undefined
      ? changedBase
      : (
          await getGitWorker(config.root).branchChangesSinceBase(
            worktree,
            await handoffBaseBranch(config),
          )
        ).base;
  // Identify the caller to the check-run history (#0564): the child records
  // its own completed run, pointed at THIS repo's store so the history is one
  // file the server reads, not one per worktree. The scope mirrors the env
  // above — a merge-base run is a changed-path pass, everything else full.
  const historyEnv: NodeJS.ProcessEnv = taskId
    ? {
        REPOOS_CHECK_TASK_ID: taskId,
        REPOOS_CHECK_PHASE: "pre-review",
        REPOOS_CHECK_STORE_ROOT: config.root,
      }
    : {};
  const env = {
    ...(base ? { ...process.env, REPOOS_CHECK_CHANGED: base } : process.env),
    ...historyEnv,
    ...extraEnv,
  };
  let last: RunResult = { status: null, stdout: "", stderr: "check command unavailable" };
  let gate: Awaited<ReturnType<typeof acquireCheckGateLock>> | null = null;
  if (taskId) {
    const branch = await runGit(worktree, ["branch", "--show-current"], 10_000);
    if (branch.status !== 0) {
      return { status: 1, stdout: "", stderr: "could not resolve task branch for check-gate lock" };
    }
    gate = await acquireCheckGateLock({
      boardRoot: config.root,
      cacheDir: config.cacheDir ?? ".repoos",
      taskId,
      branch: branch.stdout.trim(),
      worktree,
      kind: "handoff-finalize",
      config,
    });
    if (!gate.ok) return { status: 1, stdout: "", stderr: gate.reason };
  }
  try {
    for (const candidate of candidates) {
      last = await runHandoffCommand(
        candidate[0],
        [...candidate.slice(1)],
        worktree,
        LOCAL_CHECK_TIMEOUT_MS,
        env,
        onChunk,
        registerCancel,
        taskId,
      );
      if (last.status === 0) return last;
      if (!last.error || (last.error.code !== "ENOENT" && last.error.code !== "EACCES"))
        return last;
    }
    return last;
  } finally {
    if (gate?.ok) await gate.release();
  }
}

/** Hard cap on an entire finalization, whatever route asked for it. */
/** Must exceed max host lock wait ({@link DEFAULT_HOST_LOCK_WAIT_SECS}) plus local/remote gate time. */
/** Override with REPOOS_HANDOFF_DEADLINE_MS (at least 5 min) when local gates run long. */
export const HANDOFF_DEADLINE_MS = handoffDeadlineMs(process.env.REPOOS_HANDOFF_DEADLINE_MS);

export function handoffDeadlineMs(raw: string | undefined): number {
  const value = Number(raw);
  return Number.isFinite(value) && value >= 5 * 60_000
    ? value
    : (DEFAULT_HOST_LOCK_WAIT_SECS + 15 * 60) * 1000; // 30 minutes
}

/** Where a handoff came from. Diagnostics only — never trusted for authority. */
export type HandoffOrigin =
  | "agent-signal"
  | "agent-mv"
  | "ui-review"
  | "board-drag"
  | "task-file"
  | "api";

/** Side channels a caller supplies to observe a finalization as it runs. */
export interface HandoffSink {
  onProgress?: (step: HandoffStep) => void;
  onStatusChange?: (task: Task, prev: Status, next: Status) => void;
  /** Records this finalization's `repoos check` run for the Debug tab (0310). */
  taskChecks?: TaskCheckManager;
  onTaskCheckEvent?: TaskCheckListener;
  /** When set and remote validation is enabled, tests run on the runner first (#0520). */
  remoteValidator?: RemoteValidator;
  /** Server-owned previews — required for the UI handoff verification gate (#0680). */
  previews?: PreviewManager;
  /** Optional task log sink for UI verification lines. */
  onTaskLog?: (taskId: string, level: LogLevel, message: string) => void;
}

/** Options for the non-capability entry point (`finalizeReviewHandoff`). */
export interface ReviewHandoffOptions extends HandoffSink {
  /** Persist check marker snapshots for clients that reload during finalization. */
  onCheckProgress?: (chunk: string) => void;
  /**
   * Human-only override (#0507): run the commit/vacuity gate but NOT
   * `repoos check`. Reached exclusively through the Review button's explicit
   * "Skip checks" choice, which the UI gates behind a confirm modal and the
   * server records in the activity log. Agents never get this.
   */
  skipChecks?: boolean;
  /** Who chose to skip, recorded in the activity entry. */
  actor?: string;
  /** Which route asked — surfaced in progress/sys lines for debugging. */
  origin?: HandoffOrigin;
  /**
   * Re-run the handoff gate on a new HEAD while the task stays in `review`
   * (#0834). The prior review at `approvedSha` is preserved; only the delta
   * is re-reviewed before close-out resumes.
   */
  checkpointRecovery?: { approvedSha: string };
  /**
   * #0960 round-3 TOCTOU guard: only the agent handoff path (an automatic or
   * recovered engineer handoff) passes this. When set, `runHandoffFinalization`
   * re-reads the live task file at entry and refuses to move a held task to
   * review — closing the window between the `onHandoff` pre-check (which runs
   * before `consumeHandoff`) and the awaited finalization, where a hold that
   * lands mid-finalization would otherwise slip through. Human-initiated review
   * (`finalizeReviewHandoff`) never sets this, so a human may still move a held
   * task to review deliberately.
   */
  holdGuard?: boolean;
}

/** The worktree-side facts the finalization body needs, once resolved. */
interface ResolvedWorktree {
  workdir: string;
  isHotfix: boolean;
  worktreeTaskPath: string;
  worktreeTask: Task;
}

/** Only an unfinished handoff can reuse its committed report. */
export function canReuseEngineeringReport(
  task: Task,
  reportAt: string,
  draft: string | null,
): boolean {
  if (task.status === "review") return true;
  if (!draft) return false;
  const reportTime = Date.parse(reportAt);
  if (!Number.isFinite(reportTime)) return false;
  return ![...task.body.matchAll(/^- (\S+) · status [^\s]+→review\s*$/gm)].some(
    (match) => Date.parse(match[1]!) >= Math.floor(reportTime / 1000) * 1000,
  );
}

function fail(step: HandoffStep, detail: string): HandoffResult {
  return { ok: false, step, detail };
}

/** What the gate is about to test: the committed `HEAD` plus the working-tree
 *  changes still sitting on top of it (a task's own uncommitted work). */
interface WorktreeState {
  head: string;
  files: Record<string, string>;
}

/**
 * Snapshot the worktree's `HEAD` and its uncommitted task work, for the
 * "nothing changed underneath the gate" comparison (#0512). `dist/` and the
 * cache/task dirs are excluded because the gate itself writes there — they are
 * not evidence that anything changed.
 *
 * Throws when the state cannot be read: an unknown state is never reported as
 * an unchanged one.
 */
async function worktreeState(workdir: string, config: RepoOSConfig): Promise<WorktreeState> {
  const head = await runGit(workdir, ["rev-parse", "HEAD"], 10_000);
  if (head.status !== 0) {
    throw new Error(`could not resolve HEAD (${concise(head)})`);
  }
  const paths = await uncommittedWorkFiles(workdir, workFileFilter(config), {
    ignoreProvisionedFromMain: config.root,
  });
  const files: Record<string, string> = {};
  for (const path of paths) {
    try {
      const absolute = join(workdir, path);
      const stat = lstatSync(absolute);
      if (stat.isSymbolicLink()) {
        files[path] = `symlink:${readlinkSync(absolute)}`;
      } else if (stat.isDirectory()) {
        const directory = await gitDirectorySnapshot(workdir, path, stat.mode & 0o777);
        if (directory === null) throw new Error(`could not fingerprint tracked directory ${path}`);
        files[path] = directory;
      } else if (stat.isFile()) {
        files[path] = createHash("sha256").update(readFileSync(absolute)).digest("hex");
      } else {
        files[path] = `non-regular:${stat.mode}:${stat.size}:${stat.mtimeMs}`;
      }
    } catch (error) {
      throw new Error(`could not read worktree path ${path}: ${(error as Error).message}`);
    }
  }
  return { head: head.stdout.trim(), files };
}

/**
 * Describe how the worktree's state moved between two snapshots, or `null`
 * when it did not. A moving `HEAD` means a commit landed during the gate; a
 * changed file list means the working tree was written to (the #0506
 * `style.css` flip, where the edit vanished for the commit and came back
 * afterwards, leaving the gate's result describing a tree that no longer
 * existed).
 */
async function describeStateDrift(
  workdir: string,
  config: RepoOSConfig,
  taskId: string,
  before: WorktreeState,
  after: WorktreeState,
): Promise<string | null> {
  const parts: string[] = [];
  if (before.head !== after.head) {
    const drift = await checkGateHeadDriftAllowed(workdir, config, taskId, before.head, after.head);
    if (!drift.ok) parts.push(drift.reason);
  }
  const added = Object.keys(after.files).filter((f) => !(f in before.files));
  const removed = Object.keys(before.files).filter((f) => !(f in after.files));
  const changed = Object.keys(before.files).filter(
    (f) => f in after.files && before.files[f] !== after.files[f],
  );
  if (added.length > 0) parts.push(`appeared: ${added.join(", ")}`);
  if (removed.length > 0) parts.push(`disappeared: ${removed.join(", ")}`);
  if (changed.length > 0) parts.push(`content changed: ${changed.join(", ")}`);
  if (parts.length === 0) return null;
  return (
    `the worktree changed while the gate was running (${parts.join("; ")}) — the check result no ` +
    "longer describes what is committed, so the handoff was refused. Nothing was lost: the change " +
    "is still in the worktree. Re-run the handoff once the worktree is stable."
  );
}

/**
 * Resolve the task's registered worktree and its own copy of the task file,
 * refusing anything RepoOS state does not vouch for. Shared by both entry
 * points; `expectWorkdir` is the capability path's additional binding (a runner
 * turn may only hand off from the worktree it was actually launched in).
 */
async function resolveWorktree(
  config: RepoOSConfig,
  task: Task,
  expectWorkdir?: string,
): Promise<{ ok: true; resolved: ResolvedWorktree } | { ok: false; result: HandoffResult }> {
  // #0886: Move to done owns the task from the moment it enqueues to the
  // moment it merges or fails. A handoff request that arrives in that window
  // (a still-running engineer, or a phantom the runner no longer tracks) must
  // be turned away before it writes anything — and never as a status error
  // caused by its own mid-merge parse.
  if (isTaskClosingOut(config.root, config.cacheDir, task.id)) {
    return { ok: false, result: fail("validate", closingOutRefusal(task.id)) };
  }
  if (task.status !== "active" && task.status !== "review") {
    return {
      ok: false,
      result: fail("validate", `task must be active or review, but is ${task.status}`),
    };
  }
  if (!task.branch) {
    return {
      ok: false,
      result: fail("validate", `task #${task.id} has no branch to finalize from`),
    };
  }
  const isHotfix = task.hotfix === true;
  const registered = await getGitWorker(config.root).worktreePath(task.branch);
  const registeredIsRoot = registered ? samePath(registered, config.root) : false;
  if (isHotfix) {
    if (!registeredIsRoot || (expectWorkdir && !samePath(config.root, expectWorkdir))) {
      return {
        ok: false,
        result: fail("validate", "hotfix handoff must run in the main checkout"),
      };
    }
  } else if (
    !registered ||
    !existsSync(registered) ||
    (expectWorkdir && !samePath(registered, expectWorkdir))
  ) {
    return {
      ok: false,
      result: fail("validate", "handoff worktree does not match the registered task worktree"),
    };
  }
  // After validation, `registered` is non-null for both paths — hotfix
  // requires registeredIsRoot, non-hotfix requires `registered` truthy.
  const workdir = isHotfix ? config.root : registered!;
  const branch = await runGit(workdir, ["branch", "--show-current"], 10_000);
  if (branch.status !== 0 || branch.stdout.trim() !== task.branch) {
    return {
      ok: false,
      result: fail("validate", "registered worktree is not on the expected branch"),
    };
  }
  const worktreeTaskPath = join(workdir, task.path);
  if (!existsSync(worktreeTaskPath)) {
    return {
      ok: false,
      result: fail("validate", "task file is missing from the registered worktree"),
    };
  }
  let worktreeTask: Task;
  try {
    worktreeTask = parseTask({
      content: readFileSync(worktreeTaskPath, "utf8"),
      absPath: worktreeTaskPath,
      root: workdir,
      defaultStatus: config.defaultStatus,
      defaultAssignee: config.defaultAssignee,
    });
  } catch (error) {
    return {
      ok: false,
      result: fail("validate", `could not parse the worktree task: ${(error as Error).message}`),
    };
  }
  if (worktreeTask.id !== task.id || (worktreeTask.branch && worktreeTask.branch !== task.branch)) {
    return {
      ok: false,
      result: fail("validate", "worktree task identity does not match the active task"),
    };
  }
  return { ok: true, resolved: { workdir, isHotfix, worktreeTaskPath, worktreeTask } };
}

/**
 * The ONE finalization body every route into `review` runs: validate →
 * commit/vacuity gate → (check, then confirm the worktree did not move under
 * it) → worktree copy → canonical board copy.
 *
 * The commit gate runs BEFORE the check on purpose (#0512): the gate's verdict
 * is only meaningful for the tree that gets committed, and the close-out later
 * merges that commit — so the order is "commit, then prove the commit", not
 * "prove something, then commit whatever else has appeared since".
 *
 * It never moves the task anywhere on its own initiative: every early return
 * leaves the task in the status it arrived in. The caller's job is to keep the
 * task `active` until this returns ok, which is why the server-side routes
 * await it before writing `status: review` anywhere.
 */
async function runHandoffFinalization(
  config: RepoOSConfig,
  task: Task,
  resolved: ResolvedWorktree,
  opts: ReviewHandoffOptions,
): Promise<HandoffResult> {
  const { workdir, isHotfix, worktreeTaskPath, worktreeTask } = resolved;
  const onProgress = opts.onProgress;
  const onStatusChange = opts.onStatusChange;
  // #0960: agent handoff must not reach review if a hold lands during the
  // awaited check. Re-read the task file at each commit point; a human review
  // leaves `holdGuard` unset.
  const heldHandoff = (step: HandoffStep): HandoffResult | null => {
    if (!opts.holdGuard) return null;
    const live = taskWithLiveHold(config, task);
    if (!isHoldActive(live)) return null;
    return fail(
      step,
      `task #${task.id} is held — release it with "repoos unhold ${task.id}" before it can move to review`,
    );
  };
  const heldAtEntry = heldHandoff("validate");
  if (heldAtEntry) return heldAtEntry;
  // Mirrors `withHandoffDeadline` (armed moments before this body runs): a remote
  // run still QUEUED at that point cancels itself and releases its host slot
  // instead of orphaning it (#0521).
  const handoffDeadlineAt = Date.now() + HANDOFF_DEADLINE_MS;

  const reportDraft = join(workdir, config.cacheDir, "engineering-report-drafts", `${task.id}.md`);
  // The report commit is intentionally made before task status writes, so a
  // failure in either status update can leave HEAD at that commit while the
  // task is still active. Recognize that exact shape on retry: the commit must
  // descend from the report's source commit and contain only that report plus
  // the task's own bookkeeping file. The worktree status write can itself
  // commit after the report, so requiring the report commit to be HEAD would
  // miss precisely the retry this path must recover.
  const reportAtHead = async () => {
    const reports = listEngineeringReports({ ...config, root: workdir }, task.id);
    const pendingNarrative = existsSync(reportDraft)
      ? readFileSync(reportDraft, "utf8").trim()
      : null;
    for (const report of [...reports].reverse()) {
      // A retry retains its draft until both status updates succeed. A report
      // from a completed handoff must not satisfy a later engineering round,
      // even if that round has not changed source files yet.
      if (!canReuseEngineeringReport(task, report.at, pendingNarrative)) continue;
      const sourceIsAncestor = await runGit(
        workdir,
        ["merge-base", "--is-ancestor", report.sourceSha, "HEAD"],
        10_000,
      );
      if (sourceIsAncestor.status !== 0) continue;
      const changed = await runGit(
        workdir,
        ["diff", "--name-only", `${report.sourceSha}..HEAD`],
        10_000,
      );
      if (changed.status !== 0) continue;
      const paths = changed.stdout.trim().split("\n").filter(Boolean);
      const reportPath = engineeringReportRelPath(config, task.id, report.round);
      const legacyReportPath = legacyEngineeringReportRelPath(config, task.id, report.round);
      const isReportPath = (path: string): boolean =>
        path === reportPath || path === legacyReportPath;
      const ownTaskPath = `${(config.workDir ?? "work").replace(/\\/g, "/").replace(/\/+$/, "")}/${task.id}-`;
      const reportNarrative = report.markdown.split("\n\n## Generated change summary", 1)[0];
      if (
        paths.some(isReportPath) &&
        (!pendingNarrative || reportNarrative === pendingNarrative) &&
        paths.every(
          (path) => isReportPath(path) || (path.startsWith(ownTaskPath) && path.endsWith(".md")),
        )
      ) {
        return report;
      }
    }
    return null;
  };
  let finalizedReport = await reportAtHead();

  if (task.status === "review" && worktreeTask.status === "review" && !opts.checkpointRecovery) {
    if (finalizedReport) rmSync(reportDraft, { force: true });
    onProgress?.("done");
    return { ok: true, step: "done", detail: "handoff was already finalized" };
  }

  // Auto-format BEFORE the commit gate (#0651): a format-only violation would
  // otherwise reject the whole handoff and cost the engineer a full round-trip
  // (fix, re-check, re-handoff). Running the fixer first means the commit gate
  // commits the formatted tree and the check below verifies exactly what will
  // merge. It resolves the repo's own check plan (never a RepoOS-shaped
  // command), and CLOSE-OUT deliberately does not do this — the merge gate must
  // still fail an unformatted committed tree. Skipped under `skipChecks` so a
  // deliberate no-gate override does not rewrite the tree under the human.
  if (!opts.skipChecks) {
    try {
      const fixes = await runFormatFixes(workdir, config);
      for (const command of fixes.commands) {
        const failed = fixes.failures.some((f) => f.command === command);
        console.log(`[repoos] handoff auto-format: ${command}${failed ? " (failed)" : ""}`);
      }
    } catch (error) {
      console.error(`[repoos] handoff auto-format skipped: ${(error as Error).message}`);
    }
  }

  onProgress?.("commit");
  // COMMIT FIRST, THEN GATE (#0512). The order used to be check → commit,
  // which meant the gate tested a working tree the handoff had not yet
  // captured: anything the agent wrote after the check started was folded into
  // the implement commit afterwards and ran through NEITHER the local suite
  // nor (once #0520 lands) the remote one. Committing first makes the tested
  // tree and the committed tree the same object.
  //
  // The gate resolves the worktree from `task.branch`, so it must be given the
  // CANONICAL branch, not the worktree copy's. A worktree's own copy of the
  // task file legitimately lags main's frontmatter — `patchTaskFile` commits
  // status changes to main only, so a worktree created before a branch was
  // recorded still carries no `branch:` at all. Tolerated two lines up in
  // `resolveWorktree` (an empty worktree branch is a lag, not a mismatch),
  // but fatal here, and the mismatch was invisible until #0507 started routing
  // file edits through this path.
  // A self-check that still holds the worktree makes this step wait, not fail
  // (#1082); the handoff row says so in plain words while it waits.
  // The wait stops before the handoff deadline, so it never outlives the
  // handoff it belongs to (#1082).
  const guardAttemptKey = readHandoffStatus(config, task.id).attemptKey;
  let waitingForCheck = false;
  let gate: Awaited<ReturnType<typeof guardReviewTransition>>;
  try {
    gate = await guardReviewTransition(
      config,
      { ...worktreeTask, branch: task.branch },
      {
        checkGateWait: { timeoutMs: checkGateWaitBudgetMs(handoffDeadlineAt) },
        onCheckGateWait: () => {
          waitingForCheck = true;
          setHandoffWaitingReason(config, task.id, CHECK_GATE_WAIT_LABEL, guardAttemptKey);
        },
      },
    );
  } finally {
    if (waitingForCheck) setHandoffWaitingReason(config, task.id, null, guardAttemptKey);
  }
  if (!gate.ok) {
    return fail("commit", gate.detail ?? "the commit/vacuity gate rejected the transition");
  }

  // #1076: a self-check WIP checkpoint (or a concurrent board write, or a
  // partial merge of main) can leave ANOTHER task's `work/` bookkeeping on this
  // branch. Restore main's copy now, before the check snapshots the
  // tree and before the review lock — the restore lands as one bookkeeping
  // commit, so a branch that already drifted is healed here instead of failing
  // landing with "the diff changes another task's bookkeeping". Report it; never
  // fail on it.
  if (!isHotfix) {
    try {
      const bkDirs = bookkeepingDirs(config);
      const restored = await restoreForeignTaskBookkeepingFromMain({
        worktree: workdir,
        baseBranch: await handoffBaseBranch(config),
        taskId: task.id,
        ownTaskFile: task.path,
        workDir: bkDirs.workDir,
        inputsDir: bkDirs.inputsDir,
        storiesDir: bkDirs.storiesDir,
      });
      if (restored.length > 0) {
        const listed = restored.slice(0, 8).join(", ");
        const more = restored.length > 8 ? ` (+${restored.length - 8} more)` : "";
        opts.onTaskLog?.(
          task.id,
          "info",
          `restored main's copy of another task's bookkeeping on this branch: ${listed}${more}`,
        );
      }
    } catch (error) {
      // Fail closed on a real restore failure: continuing would hand off a
      // branch that still carries a sibling's files and cannot land.
      return fail(
        "commit",
        `could not restore main's copy of another task's bookkeeping on this branch: ${(error as Error).message}`,
      );
    }
  }

  const tomlGuard = await guardStrayRepoosTomlOnTaskBranch(
    workdir,
    await handoffBaseBranch(config),
    task,
  );
  if (!tomlGuard.ok) {
    return fail("commit", tomlGuard.detail);
  }

  // #0734: cheap evidence preflight BEFORE the expensive suite. It resolves the
  // declared capture plan and any stale prior evidence without browsing, so a
  // declaration that requires visual acceptance but cannot produce a plan
  // entry fails here — not after minutes of remote validation + full check.
  // The CANONICAL task body is used (task.body), not the worktree copy's, so a
  // `## Shots` edit on the board is honored even when the worktree's task file
  // lags (#0734; the same reason `worktreeTask` cannot be trusted for the gate).
  if (!opts.skipChecks && (await taskNeedsUiHandoffVerification(config, task))) {
    const pre = await preflightUiEvidence(config, task);
    if (!pre.ok) {
      return fail("verify", pre.detail);
    }
    if (pre.detail) opts.onTaskLog?.(task.id, "info", pre.detail);
  }

  if (!opts.skipChecks) {
    const outerGate = await acquireCheckGateLock({
      boardRoot: config.root,
      cacheDir: config.cacheDir ?? ".repoos",
      taskId: task.id,
      branch: task.branch,
      worktree: workdir,
      kind: "handoff-finalize",
      config,
    });
    if (!outerGate.ok) return fail("check", outerGate.reason);
    try {
      // The state the gate is about to test, captured BEFORE it runs so the
      // comparison afterwards is against what was committed (#0512).
      let before: WorktreeState;
      try {
        before = await worktreeState(workdir, config);
      } catch (error) {
        return fail(
          "commit",
          `could not snapshot the worktree before the gate (${(error as Error).message})`,
        );
      }

      onProgress?.("check");
      // Remote half first (#0520). It bundles the worktree's HEAD, which after the
      // commit gate above IS the tree the gate is about to prove — so the remote
      // suite and the committed tree are the same object (#0512).
      // One Debug-tab record covers the remote and local halves, so a remote
      // failure is recorded too instead of vanishing from the board.
      // The run's scope (#0564) comes from the same merge-base the check scopes
      // its test step to — resolved once here so the handle metadata and the
      // child env agree without a second resolution.
      let checkScope = "full";
      let changedBase: string | undefined;
      {
        const { base } = await getGitWorker(config.root).branchChangesSinceBase(
          workdir,
          await handoffBaseBranch(config),
        );
        if (base) {
          changedBase = base;
          checkScope = `changed:${base}`;
        }
      }
      const docsOnly = isDocsOnlyCheck(
        changedBase ? await getChangedFilePaths(workdir, changedBase) : null,
        config.check?.docsOnlySkip !== false,
      );
      const checkHandle =
        opts.taskChecks && opts.onTaskCheckEvent
          ? opts.taskChecks.start(task.id, "handoff-finalize", opts.onTaskCheckEvent, {
              scope: checkScope,
              // The remote host is only known once its row is recorded; until
              // then don't label the run with this (orchestrating) machine.
              machine:
                !docsOnly && opts.remoteValidator && remotePreReviewEnabled(config)
                  ? "remote host"
                  : undefined,
            })
          : undefined;
      const reusedCheck = await findReusableHandoffCheck(
        config.root,
        config.cacheDir,
        task.id,
        workdir,
      );
      const reuseNote = reusedCheck
        ? `reused check ${reusedCheck.id} — same clean commit and main base`
        : undefined;
      if (reuseNote) {
        opts.onTaskLog?.(task.id, "info", reuseNote);
        checkHandle?.chunk?.(`\n[${reuseNote}]\n`);
      }
      if (docsOnly) {
        opts.onTaskLog?.(task.id, "info", DOCS_ONLY_SKIP_REASON);
        checkHandle?.chunk?.(`\n[${DOCS_ONLY_SKIP_REASON}]\n`);
      }
      let remoteOutcome: RemotePreReviewOutcome | { kind: "skip" } = { kind: "skip" };
      if (!docsOnly && !reusedCheck && opts.remoteValidator && remotePreReviewEnabled(config)) {
        remoteOutcome = await runRemotePreReviewGate({
          config,
          remoteValidator: opts.remoteValidator,
          worktreePath: workdir,
          taskId: task.id,
          phase: "pre-review",
          kind: "handoff",
          onChunk: checkHandle?.chunk,
          deadlineAt: handoffDeadlineAt,
        });
        if (remoteOutcome.kind === "fail") {
          checkHandle?.done(1);
          return {
            ok: false,
            step: "check",
            detail: remoteOutcome.detail,
            checkRetryable: remoteOutcome.retryable,
          };
        }
      }
      const check = await runCheck(
        workdir,
        config,
        (chunk) => {
          checkHandle?.chunk?.(chunk);
          opts.onCheckProgress?.(chunk);
        },
        {
          ...checkEnvAfterRemoteGate(remoteOutcome, config),
          ...(reuseNote
            ? {
                REPOOS_SKIP_TESTS: "1",
                [REPOOS_REMOTE_VALIDATION_DONE]: "1",
                [REPOOS_CHECK_GATE_NOTE]: reuseNote,
              }
            : {}),
        },
        remoteOutcome,
        task.id,
        changedBase,
        checkHandle ? (cancel) => checkHandle.setCancel(cancel) : undefined,
      );
      // The outer holder spans both remote and local validation, then drift and
      // UI evidence checks. Its finally below also covers thrown validator errors.
      checkHandle?.done(check.status);
      const checkOutput = `${check.stdout}\n${check.stderr}`;
      if (check.status !== 0) {
        return fail("check", `repoos check failed: ${buildLastCheckFailureSummary(checkOutput)}`);
      }
      if (checkRunSkipped(checkOutput)) {
        const baseBranch = await handoffBaseBranch(config);
        if (branchAddsBuildableProjectMarker(workdir, baseBranch)) {
          return fail("check", BRANCH_ADDS_PROJECT_NO_CHECK_PLAN);
        }
      }
      if (reusedCheck) {
        const current = await checkSnapshot(workdir);
        if (
          !reusedCheck.candidateSha ||
          !reusedCheck.reuseContext ||
          !(await compatibleCheckSnapshots(
            workdir,
            { candidateSha: reusedCheck.candidateSha, ...reusedCheck.reuseContext },
            current,
          ))
        ) {
          return fail("check", "reused check inputs changed during handoff — run the check again");
        }
      }
      clearCheckRetryCount(config.root, task.absPath);

      // Nothing may change underneath the gate (#0512). The gate's verdict is
      // about one exact tree; a file rewritten while it ran — the #0506
      // `style.css` flip — would make a green check describe code that is no
      // longer what HEAD holds. Fail loudly instead of moving to `review` on a
      // result that no longer describes anything.
      let after: WorktreeState;
      try {
        after = await worktreeState(workdir, config);
      } catch (error) {
        return fail(
          "check",
          `the gate passed but the worktree's state could not be re-checked (${(error as Error).message}) — refusing to hand off a result that cannot be tied to a tree`,
        );
      }
      const drift = await describeStateDrift(workdir, config, task.id, before, after);
      if (drift) {
        return fail("check", drift);
      }

      if (!opts.skipChecks) {
        // #0734: use the CANONICAL task body for declarations (task.body), not a
        // possibly-stale worktree copy — a `## Shots` edit on the board must be
        // honored without breaking branch source validation (which still runs
        // against the worktree).
        const uiTask = { ...task };
        if (await taskNeedsUiHandoffVerification(config, uiTask)) {
          onProgress?.("verify");
          const ui = await runUiHandoffGate(
            config,
            uiTask,
            opts.previews,
            (id, level, message) => opts.onTaskLog?.(id, level, message),
            { remoteTransport: remoteBrowserEvidenceTransport(config, opts.remoteValidator) },
          );
          if (!ui.ok && !ui.skipped) {
            return fail("verify", ui.detail);
          }
          // #0909 review round 2: a skipped gate (no preview, Playwright missing,
          // watchdog-only `review` transition) must not reach review while the
          // mechanical console check still expects `.repoos/ui-verification/*.json`.
          if (
            (await taskNeedsBrowserUiVerification(config, uiTask)) &&
            !readUiHandoffGateEvidence(config, task.id)
          ) {
            const detail = ui.skipped
              ? `browser verification did not run: ${ui.detail}`
              : "browser verification did not store evidence — console errors were not checked";
            return fail("verify", detail);
          }
        }
      }
    } finally {
      await outerGate.release();
    }
  } else {
    // Keep the step sequence honest for a UI that renders "Running checks…":
    // the commit gate is still real work, so report it as the step in flight.
    onProgress?.("check");
  }

  // Every new handoff requires a report. Finalize it only after every
  // handoff gate (including UI evidence) passed.
  // Keeping this after the final gate means a retryable evidence failure does
  // not consume the draft or create a report for a handoff that never happened.
  // The commit gate may have changed HEAD since the retry check at entry.
  finalizedReport = await reportAtHead();
  if (!finalizedReport && !opts.checkpointRecovery) {
    if (!existsSync(reportDraft)) {
      return fail(
        "review",
        `Engineering report draft is missing: ${config.cacheDir}/engineering-report-drafts/${task.id}.md`,
      );
    }
    const source = await worktreeState(workdir, config);
    const baseBranch = await handoffBaseBranch(config);
    const codingAgent = resolveAgentForTask(config, task);
    if (!codingAgent) {
      return fail("review", "could not resolve the coding agent metadata for the report");
    }
    // A retry of an unfinished handoff may reuse its already-written report.
    // A new engineering round (including one after review feedback) must not:
    // even with an unchanged source tree it appends its own immutable report.
    const reports = listEngineeringReports({ ...config, root: workdir }, task.id);
    const pendingDraft = existsSync(reportDraft) ? readFileSync(reportDraft, "utf8").trim() : null;
    const retriedReport = [...reports]
      .reverse()
      .find((report) => canReuseEngineeringReport(task, report.at, pendingDraft));
    // Later rounds diff from the previous round's source tree, not the branch
    // merge-base, so their summary does not replay all earlier rounds.
    const base = await resolveEngineeringReportBase({
      workdir,
      baseBranch,
      sourceSha: source.head,
      reports,
      retryRound: retriedReport?.round,
    });
    if ("error" in base) return fail("review", base.error);
    const finalized = await finalizeEngineeringReport({
      config: { ...config, root: workdir },
      taskId: task.id,
      workdir,
      branch: task.branch,
      agent: codingAgent.cli,
      model: codingAgent.model,
      baseSha: base.baseSha,
      sourceSha: source.head,
      retryRound: retriedReport?.round,
      taskPath: task.path,
    });
    if (!finalized.report)
      return fail("review", finalized.error ?? "engineering report could not be finalized");
    finalizedReport = finalized.report;
    const reportRound = finalized.report.round;
    const reportPath = engineeringReportRelPath(config, task.id, reportRound);
    const staged = await retryOnGitLock(
      () => runGit(workdir, ["add", "--", reportPath], 10_000),
      gitRunLockContention,
    );
    if (staged.status !== 0)
      return fail("review", `could not stage finalized engineering report: ${concise(staged)}`);
    const stagedDiff = await runGit(
      workdir,
      ["diff", "--cached", "--quiet", "--", reportPath],
      10_000,
    );
    if (stagedDiff.status === 1) {
      const reportCommit = await runWhileCheckGateWait(
        config,
        task.id,
        handoffDeadlineAt,
        () =>
          retryOnGitLock(
            () =>
              runGit(
                workdir,
                [
                  "commit",
                  "-m",
                  `docs: record engineering report for #${task.id} round ${reportRound}`,
                  // Pathspec, not a bare commit: this runs after the check gate (minutes
                  // long), well past the one-shot foreign-bookkeeping restore, and a
                  // sibling staged in that window must not ride this commit (#1076).
                  "--",
                  reportPath,
                ],
                20_000,
              ),
            gitRunLockContention,
          ),
        checkGateBusyRun,
      );
      if (reportCommit.status !== 0)
        return fail(
          "review",
          `could not commit finalized engineering report: ${concise(reportCommit)}`,
        );
    } else if (stagedDiff.status !== 0) {
      return fail(
        "review",
        `could not inspect finalized engineering report: ${concise(stagedDiff)}`,
      );
    }
  }

  onProgress?.("review");
  if (
    !opts.checkpointRecovery &&
    (worktreeTask.status !== "review" || worktreeTask.branch !== task.branch)
  ) {
    const heldBeforeWorktree = heldHandoff("review");
    if (heldBeforeWorktree) return heldBeforeWorktree;
    try {
      patchTaskFile({ ...config, root: workdir }, worktreeTaskPath, {
        status: "review",
        branch: task.branch,
      });
    } catch (error) {
      return fail("review", `could not update the worktree task: ${(error as Error).message}`);
    }
  }

  onProgress?.("main");
  if (!opts.checkpointRecovery && task.status !== "review") {
    try {
      // A branch-mode hotfix runs in the root checkout, so task.absPath points
      // at the hotfix branch's copy. Before the checkout returns to main (for
      // example during a server reload), write the same metadata to main's
      // canonical board copy as well. Otherwise the next server reads the
      // pre-hotfix task and makes completed work look ready again.
      if (isHotfix && task.hotfixTarget !== "main") {
        const onHotfixBranch = await runGit(config.root, ["branch", "--show-current"], 10_000);
        if (onHotfixBranch.status !== 0 || onHotfixBranch.stdout.trim() !== task.branch) {
          return fail("main", "hotfix checkout changed before canonical task sync");
        }
        const checkoutMain = await runGit(config.root, ["checkout", "main"], 20_000);
        if (checkoutMain.status !== 0) {
          return fail("main", `could not check out main for task sync: ${concise(checkoutMain)}`);
        }
        // RepoOS moved HEAD in the root checkout: tell the sidebar git-state
        // indicator directly rather than waiting for a watcher event (#0584).
        notifyGitMutation(config.root, "checkout");
        try {
          const heldBeforeCanonical = heldHandoff("main");
          if (heldBeforeCanonical) return heldBeforeCanonical;
          patchTaskFile(
            config,
            join(config.root, task.path),
            {
              status: "review",
              branch: task.branch,
              hotfix: true,
              hotfixTarget: task.hotfixTarget,
            },
            { onStatusChange },
          );
        } finally {
          const restore = await runGit(config.root, ["checkout", task.branch], 20_000);
          if (restore.status !== 0) {
            return fail(
              "main",
              `canonical task synced but could not restore hotfix checkout: ${concise(restore)}`,
            );
          }
          notifyGitMutation(config.root, "checkout");
        }
      } else {
        const heldBeforeCanonical = heldHandoff("main");
        if (heldBeforeCanonical) return heldBeforeCanonical;
        patchTaskFile(
          config,
          task.absPath,
          {
            status: "review",
            ...(opts.skipChecks && opts.actor
              ? { note: `review without checks by ${opts.actor}` }
              : {}),
          },
          { onStatusChange },
        );
      }
    } catch (error) {
      return fail("main", `could not update the canonical task: ${(error as Error).message}`);
    }
  }

  // #0613: at handoff-to-review, surface an underspecified body as a visible
  // activity note — never needs_input here (that would fight review dismissals
  // and close-out). Start and body PATCH use the full flag instead.
  // Body edits land on the canonical board copy only; the worktree task file
  // can lag, so assess `task.body` (what the caller loaded from main), not
  // `worktreeTask.body`.
  // Reload the canonical task right before assessing so a body edit that raced
  // with this handoff is not judged from the stale in-memory copy.
  let canonicalBody = task.body;
  try {
    canonicalBody = parseTask({
      content: readFileSync(task.absPath, "utf8"),
      absPath: task.absPath,
      root: config.root,
      defaultStatus: config.defaultStatus,
      defaultAssignee: config.defaultAssignee,
    }).body;
  } catch {
    /* keep the caller's copy */
  }
  const { underspecified, detail } = assessTaskUnderspecified(canonicalBody, {
    area: task.area,
    assignee: task.assignee,
  });
  if (underspecified) {
    try {
      patchTaskFile(config, task.absPath, {
        note: `Task body is underspecified: ${detail}`,
      });
    } catch {
      /* best-effort — handoff already succeeded */
    }
  }

  if (!isHotfix && task.branch) {
    try {
      await recordWorktreeHandoffProtection(config, task.id, task.branch, workdir);
    } catch {
      /* best-effort — close-out still has the dirty-worktree guards */
    }
  }

  clearHandoffFailureLoopMetadata(config, task);

  // The draft is the retry record until every fallible status update above
  // has completed. Removing it any earlier made a later handoff retry unable
  // to reconstruct or recognize the report that was already committed.
  if (finalizedReport) rmSync(reportDraft, { force: true });

  onProgress?.("done");
  return { ok: true, step: "done" };
}

/**
 * Race a finalization against a hard deadline. If the deadline fires, return a
 * failure immediately without awaiting inner cleanup — the handoff promise
 * never hangs indefinitely. The timer is unref'd: it exists to bound the
 * RESULT, and a process with nothing else to do has nobody left to notify.
 */
function withHandoffDeadline(
  run: (markSettled: () => void) => Promise<HandoffResult>,
): Promise<HandoffResult> {
  let settled = false;
  const markSettled = (): void => {
    settled = true;
  };
  const timeoutPromise = new Promise<HandoffResult>((res) => {
    const timer = setTimeout(() => {
      if (settled) return;
      markSettled();
      res(fail("check", "server-side finalization timed out (deadline exceeded)"));
    }, HANDOFF_DEADLINE_MS);
    timer.unref?.();
  });
  return Promise.race([run(markSettled), timeoutPromise]);
}

/**
 * Finalize one capability issued by an active runner turn — the
 * `::repoos-handoff-ready::` signal, or a `repoos mv <own id> review` the same
 * turn recorded. The capability check is what makes this safe to fire without
 * further ceremony: task id, run id, branch and worktree must all match the
 * live turn, so a forged, expired, or cross-task request never finalizes.
 */
export async function handoffTask(
  config: RepoOSConfig,
  task: Task,
  request: AgentHandoffRequest,
  onProgress?: (step: HandoffStep) => void,
  onStatusChange?: (task: Task, prev: Status, next: Status) => void,
  taskChecks?: TaskCheckManager,
  onTaskCheckEvent?: TaskCheckListener,
  remoteValidator?: RemoteValidator,
  previews?: PreviewManager,
  onTaskLog?: (taskId: string, level: LogLevel, message: string) => void,
  /** #0960 round-3: when true, refuse to finalize a held task (agent handoff only). */
  holdGuard?: boolean,
): Promise<HandoffResult> {
  // #1028: the runner turn's id is this attempt's identity. A replayed request
  // (server recovery, or the same callback firing twice) keeps the existing
  // record, so its outcome message is never queued twice.
  const attemptKey = request.runId || `agent-${randomUUID()}`;
  beginHandoffStatus(config, task.id, { attemptKey, origin: "agent", step: "validate" });
  const trackedProgress = (step: HandoffStep): void => {
    updateHandoffStatusStep(config, task.id, attemptKey, step);
    onProgress?.(step);
  };
  let progressBuffer = "";
  const onCheckProgress = (chunk: string): void => {
    progressBuffer = (progressBuffer + chunk).slice(-16_384);
    const at = progressBuffer.lastIndexOf("::repoos-check-progress::");
    if (at < 0) return;
    try {
      const line = progressBuffer
        .slice(at + "::repoos-check-progress::".length)
        .split(/\r?\n/, 1)[0];
      updateHandoffStatusProgress(config, task.id, attemptKey, JSON.parse(line));
    } catch {
      /* incomplete or malformed progress output */
    }
  };
  const result = await withHandoffDeadline(async (markSettled) => {
    try {
      trackedProgress("validate");
      if (!request.runId || request.taskId !== task.id) {
        return fail("validate", "handoff does not match the active runner session");
      }
      if (!task.branch || request.branch !== task.branch) {
        return fail("validate", "handoff branch does not match the task branch");
      }
      const resolved = await resolveWorktree(config, task, request.workdir);
      if (!resolved.ok) return resolved.result;
      return await runHandoffFinalization(config, task, resolved.resolved, {
        onProgress: trackedProgress,
        onStatusChange,
        taskChecks,
        onTaskCheckEvent,
        remoteValidator,
        previews,
        onTaskLog,
        onCheckProgress,
        holdGuard,
      });
    } catch (err) {
      markSettled();
      const message = err instanceof Error ? err.message : String(err);
      return fail("validate", `unexpected error: ${message}`);
    }
  });
  if (!result.ok) await cancelRemoteBrowserCaptures(config, remoteValidator, task.id);
  finishHandoffStatus(config, task.id, attemptKey, result);
  return result;
}

/**
 * Finalize a handoff for every NON-agent route into `review` (#0507): the
 * Review button, a board drag, `PATCH status: review`, a direct task-file edit
 * and a `repoos mv` from a human's shell. Identical to {@link handoffTask} —
 * scoped `repoos check`, then the commit/vacuity gate, then `review` — minus
 * the runner capability, which those routes by definition do not have.
 *
 * Callers must NOT write `status: review` themselves: this function is what
 * moves the task, so a failure leaves it exactly where it was (`active`) with
 * the failure to show. `onStatusChange` fires only once the check and the gate
 * have both passed.
 */
export async function finalizeReviewHandoff(
  config: RepoOSConfig,
  task: Task,
  opts: ReviewHandoffOptions = {},
): Promise<HandoffResult> {
  // Each explicit non-agent route asks for a fresh attempt. The attempt id
  // dedupes its outcome message; a replayed agent request keeps the runner's
  // run id instead (see `handoffTask`).
  const attemptKey = `review-${randomUUID()}`;
  beginHandoffStatus(config, task.id, {
    attemptKey,
    origin: opts.origin ?? null,
    step: "validate",
  });
  const trackedProgress = (step: HandoffStep): void => {
    updateHandoffStatusStep(config, task.id, attemptKey, step);
    opts.onProgress?.(step);
  };
  let progressBuffer = "";
  const onCheckProgress = (chunk: string): void => {
    progressBuffer = (progressBuffer + chunk).slice(-16_384);
    const marker = "::repoos-check-progress::";
    const at = progressBuffer.lastIndexOf(marker);
    if (at < 0) return;
    try {
      const line = progressBuffer.slice(at + marker.length).split(/\r?\n/, 1)[0];
      updateHandoffStatusProgress(config, task.id, attemptKey, JSON.parse(line));
    } catch {
      /* incomplete or malformed progress output */
    }
  };
  const result = await withHandoffDeadline(async (markSettled) => {
    try {
      trackedProgress("validate");
      const resolved = await resolveWorktree(config, task);
      if (!resolved.ok) return resolved.result;
      return await runHandoffFinalization(config, task, resolved.resolved, {
        ...opts,
        onProgress: trackedProgress,
        onCheckProgress,
      });
    } catch (err) {
      markSettled();
      const message = err instanceof Error ? err.message : String(err);
      return fail("validate", `unexpected error: ${message}`);
    }
  });
  if (!result.ok) await cancelRemoteBrowserCaptures(config, opts.remoteValidator, task.id);
  finishHandoffStatus(config, task.id, attemptKey, result);
  return result;
}

/** Automatic retries allowed for a `check`-step finalization failure before
 *  the task is left for the task watchdog / a human (mirrors review.ts's
 *  MAX_AUTO_REVIEW_ROUNDS bound on auto-bounce). */
const MAX_CHECK_RETRY_ATTEMPTS = 2;
/** Resume is deferred this long past the failed handoff so AgentRunner has
 *  cleared the task from `handoffsInFlight` — `send()` rejects while set. */
const CHECK_RETRY_DELAY_MS = 3_000;

/** Cap on the `detail` text inlined into `last_check_failure`. Task files are
 *  committed and diffed, so an unbounded check log would bloat every change
 *  that touches the file. Long enough to identify the failing step; the full
 *  output still reaches the engineer via the retry message. */
const MAX_CHECK_FAILURE_DETAIL = 500;

/**
 * Render a handoff check failure as a single frontmatter-safe line.
 *
 * Task frontmatter is a FLAT scalar format — `scanFrontmatterLines` matches
 * keys with /^([A-Za-z0-9_-]+):(.*)$/, which has no leading-whitespace
 * tolerance, so an indented child line is skipped entirely on the next read.
 * Emitting a nested YAML mapping would therefore be *worse* than the string it
 * replaces: the value would round-trip back as null. One line, newlines
 * collapsed, so the record survives parse → serialize and stays greppable in
 * the raw file.
 */
/** Prefer step + error line when `detail` still carries raw gate output (#0700). */
function summarizeForLastCheckFailure(detail: string): string {
  if (/^repoos check failed:\s*[^:]+\s+—\s+/i.test(detail.replace(/\s+/g, " "))) {
    return detail;
  }
  const body = detail.replace(/^repoos check failed(?:\s+with\s+exit\s+\d+)?[:\s]*/i, "").trim();
  const summary = buildLastCheckFailureSummary(body || detail);
  if (summary !== "check failed") return `repoos check failed: ${summary}`;
  return detail;
}

export function formatCheckFailure(detail: string, exitCode?: string | null): string {
  const flat = detail.replace(/\s+/g, " ").trim();
  const shown =
    flat.length > MAX_CHECK_FAILURE_DETAIL
      ? `${flat.slice(0, MAX_CHECK_FAILURE_DETAIL)}… (truncated)`
      : flat;
  // The ISO timestamp's colons make serializeScalar quote this, and
  // coerceScalar unquotes it on read — so it round-trips verbatim.
  const exit = exitCode ? ` (exit ${exitCode})` : "";
  return `repoos check${exit} at ${new Date().toISOString()}: ${shown}`;
}

/**
 * On a finalization failure at the `check` step, automatically resume the
 * same engineer session with the check output and ask it to fix (or re-verify,
 * if the failure looks transient) and re-hand-off — up to
 * `MAX_CHECK_RETRY_ATTEMPTS` times. Every other failure step (validate,
 * commit, review, main) is structural/environmental, not something a plain
 * retry of the same session fixes, so only `check` is retried.
 *
 * Returns true when a retry was scheduled. On give-up (cap reached, or no
 * engineer configured) the failure reason is persisted to the task's Activity
 * log via `AgentRunner.persistHandoffFailure` so the task watchdog classifies
 * it correctly instead of falling back to its generic
 * "exited without handoff" guess.
 */
export function scheduleCheckFailureRetry(
  config: RepoOSConfig,
  task: Task,
  result: HandoffResult,
  runner: AgentRunner,
  /** Called right after `check_retry_count` is persisted so the live index
   *  (and its SSE `task.updated` event) picks up the new count immediately —
   *  this write bypasses `patchTaskFile`, so nothing else refreshes it. */
  onFileChange?: (absPath: string) => void,
): boolean {
  if (result.step !== "check" && result.step !== "verify") return false;
  if (result.checkRetryable === false) {
    runner.persistHandoffFailure(
      task.id,
      task,
      result.detail ?? "pre-review gate failed (non-retryable)",
    );
    return false;
  }
  let retries = task.extra?.check_retry_count as number | undefined;
  if (typeof retries !== "number") retries = 0;
  const detail = result.detail ?? "repoos check failed";
  const lastFailureDetail = summarizeForLastCheckFailure(detail);

  if (retries >= MAX_CHECK_RETRY_ATTEMPTS) {
    runner.persistHandoffFailure(
      task.id,
      task,
      `check failed after ${MAX_CHECK_RETRY_ATTEMPTS} automatic retries · ${detail}`,
    );
    return false;
  }

  const engineer = resolveAgentForTask(config, task);
  if (!engineer) {
    runner.persistHandoffFailure(
      task.id,
      task,
      `check failed and no engineer is configured to retry · ${detail}`,
    );
    return false;
  }

  const attempt = retries + 1;
  setTimeout(() => {
    const message = [
      `Server finalization's \`repoos check\` failed after your handoff (automatic retry ${attempt} of ${MAX_CHECK_RETRY_ATTEMPTS}):`,
      "",
      detail,
      "",
      "Fix the failure — or, if it looks like an unrelated flaky/timing test, just re-run and re-verify — then re-emit the handoff signal once `repoos check` passes.",
    ].join("\n");
    const sent = runner.send(task.id, message, engineer, { skipBoardDivergence: true });
    if (!sent.ok) {
      runner.system(
        task.id,
        `✗ automatic check-failure retry could not resume: ${sent.reason ?? "unknown error"}`,
      );
      runner.persistHandoffFailure(
        task.id,
        task,
        `could not auto-retry after check failure · ${sent.reason ?? "unknown error"}`,
      );
      return;
    }
    try {
      const raw = readFileSync(task.absPath, "utf8");
      const doc = parseDocument(raw);
      doc.data.check_retry_count = attempt;

      // Persist handoff-check failure details. Task frontmatter is a FLAT
      // scalar format: `serializeScalar` stringifies anything that isn't a
      // boolean or number, so assigning the structured object this used to
      // hold wrote the literal "[object Object]" and discarded stage, exit
      // code and detail — the only record of why the check failed. See
      // `formatCheckFailure` for why a nested mapping isn't the answer.
      doc.data.last_check_failure = formatCheckFailure(
        lastFailureDetail,
        result.detail?.match(/exit (\d+)/)?.[1],
      );

      const keys = Object.keys(doc.data).filter(
        (k) => k !== "check_retry_count" && k !== "last_check_failure",
      );
      keys.unshift("check_retry_count", "last_check_failure");
      writeFileSync(task.absPath, serializeDocument(doc.data, `\n${doc.body}\n`, keys));
      // Bookkeeping write, not a full task patch: commit it (fail-soft) so it
      // never sits dirty on main and blocks the next close-out (#0682).
      commitTaskFile(config.root, task.absPath, `docs(${task.id}): record check-failure retry`);
      onFileChange?.(task.absPath);
    } catch (err) {
      console.error(
        `[repoos] could not persist check_retry_count for #${task.id}: ${(err as Error).message}`,
      );
    }
    runner.system(
      task.id,
      `↻ automatically resuming after check failure (attempt ${attempt} of ${MAX_CHECK_RETRY_ATTEMPTS})`,
    );
  }, CHECK_RETRY_DELAY_MS);

  return true;
}

/**
 * On a close-out `validating`-phase failure caused by a REAL merge conflict
 * (the candidate's merge of the feature branch into itself failed with named
 * conflicting paths — not the task's own bookkeeping file or `dist/`/
 * `dist/`, which auto-resolve, and not an infra failure), automatically
 * resume the task's engineer session and ask it to merge main into ITS OWN
 * branch and resolve the conflict there — the exact manual recovery
 * docs/close-out-pipeline.md prescribes (#0271 follow-up: this was
 * previously always a human/agent-operator manual step, discovered when
 * task #0282 sat failed until someone noticed).
 *
 * Unlike `scheduleCheckFailureRetry`, this does NOT ask the engineer to
 * re-emit the handoff signal — the task is already `review`, and a fresh
 * handoff attempt against an already-`review` task just short-circuits as
 * "already finalized" (see the check near the top of `handoffTask`) without
 * re-running the close-out. Instead, server.ts's `agent.exited` handler
 * watches for this exact session ending while its job is still the
 * failed-on-this-conflict record, and re-enqueues the close-out itself —
 * the same action a human clicking "Move to done" again performs. The
 * engineer's job is just to fix the branch and end its turn.
 *
 * Otherwise mirrors `scheduleCheckFailureRetry` closely: same retry cap
 * shape, same give-up-to-persistHandoffFailure fallback, same
 * do-not-flip-status behavior (the task stays in `review` — TaskCard.vue can
 * label this state the same way it labels a check-failure retry). Capped,
 * because a conflict that survives two resolve attempts is very likely the
 * agent resolving it WRONG in a way that reintroduces the same conflict, not
 * something a third attempt fixes — same logic `MAX_CHECK_RETRY_ATTEMPTS`
 * already encodes.
 *
 * Returns true when a retry was scheduled.
 */
export function scheduleMergeConflictRetry(
  config: RepoOSConfig,
  task: Task,
  reason: string,
  runner: AgentRunner,
  /** Same purpose as in `scheduleCheckFailureRetry` — let the live index pick
   *  up the new retry count immediately via its own SSE event. */
  onFileChange?: (absPath: string) => void,
): boolean {
  return scheduleCloseOutRepairHandback(
    config,
    task,
    "merge-conflict",
    reason,
    runner,
    onFileChange,
  );
}

/** Cap mirrors the other two retry schedulers — same reasoning, different failure step. */
const MAX_HANDOFF_SIGNAL_RETRY_ATTEMPTS = 2;
const HANDOFF_SIGNAL_RETRY_DELAY_MS = 3_000;

/**
 * Third instance of the same pattern (#0271 follow-up), for the task-watchdog's
 * `exited-without-handoff` classification (task-watchdog.ts): a session ran to
 * completion but no handoff signal was detected in its output, so no
 * handoff ever fired. Previously the watchdog could only surface this — move
 * the task to `review`/`ready` and leave a human to notice and click Restart
 * (task #0268 sat this way until someone asked "why hasn't this recovered on
 * its own").
 *
 * Unlike the other two, this failure has no specific diagnostic to hand back —
 * "you didn't finish right" is vaguer than a named conflict or check output —
 * so it's a strictly weaker signal, which is exactly why the watchdog didn't
 * already do this: auto-resuming on a vague prompt risks looping on genuine
 * confusion, not just fixing a rendering hiccup. The cap bounds that risk the
 * same way it bounds the other two; on exhaustion this returns false and the
 * caller (task-watchdog.ts) falls through to the #0888 clean-exit resume path,
 * which has its own 3-per-30-minutes budget and then surfaces `needs_input`.
 *
 * Returns true when a retry was scheduled; false means "give up, surface it
 * the normal way" — either the cap was hit or no engineer is configured.
 */
export function scheduleHandoffSignalRetry(
  config: RepoOSConfig,
  task: Task,
  runner: AgentRunner,
  onFileChange?: (absPath: string) => void,
): boolean {
  let retries = task.extra?.handoff_signal_retry_count as number | undefined;
  if (typeof retries !== "number") retries = 0;
  if (retries >= MAX_HANDOFF_SIGNAL_RETRY_ATTEMPTS) return false;

  const engineer = resolveAgentForTask(config, task);
  if (!engineer) return false;

  const persistAttempt = (): void => {
    // Persisted on EVERY attempt, success or failure of `send()` — otherwise a
    // structural send failure (e.g. the runner reports busy every time) would
    // never advance the counter and this could retry forever every watchdog
    // scan instead of respecting the cap.
    try {
      const raw = readFileSync(task.absPath, "utf8");
      const doc = parseDocument(raw);
      doc.data.handoff_signal_retry_count = attempt;
      const keys = Object.keys(doc.data).filter((k) => k !== "handoff_signal_retry_count");
      keys.unshift("handoff_signal_retry_count");
      writeFileSync(task.absPath, serializeDocument(doc.data, `\n${doc.body}\n`, keys));
      // Bookkeeping write — commit it (fail-soft) so it can't dirty main (#0682).
      commitTaskFile(config.root, task.absPath, `docs(${task.id}): record handoff-signal retry`);
      onFileChange?.(task.absPath);
    } catch (err) {
      console.error(
        `[repoos] could not persist handoff_signal_retry_count for #${task.id}: ${(err as Error).message}`,
      );
    }
  };

  const attempt = retries + 1;
  setTimeout(() => {
    const message = [
      `Automatic recovery (attempt ${attempt} of ${MAX_HANDOFF_SIGNAL_RETRY_ATTEMPTS}): your previous turn on this task ended without the server detecting a clean handoff.`,
      "",
      "Put `::repoos-handoff-ready::` at the start of a line, preferably alone. RepoOS also accepts following text joined to the token, but not incidental mentions in prose.",
      "",
      "Check your last output and the current state of your worktree. If the work is actually complete and `repoos check` passes: emit the signal line correctly this time. If it is NOT complete: finish it, verify `repoos check` passes, then emit the signal.",
    ].join("\n");
    const sent = runner.send(task.id, message, engineer, {
      skipBoardDivergence: true,
      fromCrashRecovery: true,
    });
    persistAttempt();
    if (!sent.ok) return; // capped; the watchdog's next scan surfaces it normally
    runner.system(
      task.id,
      `↻ automatically resuming after a missed handoff signal (attempt ${attempt} of ${MAX_HANDOFF_SIGNAL_RETRY_ATTEMPTS})`,
    );
  }, HANDOFF_SIGNAL_RETRY_DELAY_MS);

  return true;
}
