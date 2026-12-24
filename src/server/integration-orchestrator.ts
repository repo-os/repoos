import { isDocsOnlyCheck, DOCS_ONLY_SKIP_REASON } from "../core/check-docs-only.js";
/**
 * Orchestrates individual close-out jobs through their lifecycle. Each job:
 *   1. Validates the candidate away from live main (temporary worktree/branch)
 *   2. Checks for main SHA drift and rebuilds if needed
 *   3. Publishes only a green candidate while holding the repo lock
 *   4. Cleans up the candidate and task resources
 *
 * Phases track recovery: if interrupted mid-flight, retry resumes from the current phase.
 */

import {
  readFileSync,
  existsSync,
  symlinkSync,
  readdirSync,
  mkdirSync,
  writeFileSync,
} from "node:fs";
import { join, relative } from "node:path";
import { spawn } from "node:child_process";
import { notifyGitMutation } from "../core/git-activity.js";
import { resolveDefaultBranch } from "../core/repo-log.js";
import type { RepoOSConfig, Task } from "../core/types.js";
import type { IntegrationJob, JobCoordinator, JobPhase } from "./integration-job.js";
import { hasPublishTurn, jobAttempt, publishTurnTaskId } from "./integration-job.js";
import {
  CLOSE_OUT_STEP,
  CloseOutProgressRecorder,
  LOCAL_HOST,
  progressWritable,
  stepForSlotState,
} from "./close-out-progress.js";
import type { CloseOutOutcome, CloseOutOutcomeEvent } from "./close-out-outcome.js";
import type { RepositoryLock, RootLock } from "./repo-lock.js";
import type { Logger } from "../core/logger.js";
import {
  runGit,
  ensureWorktree,
  removeWorktree,
  deleteBranch,
  pruneWorktrees,
  isGitRepo,
  commitTaskFile,
  mergeBranch,
  mainDirtyFilesForCloseOut,
  dirtyRepoosTomlUnparseable,
  REPOOS_CONFIG_REL,
  dirtyPathsOverwrittenByMerge,
  isTaskMarkdownBookkeepingPath,
  stashPublishPaths,
  popPublishStash,
  publishStashDiff,
  PUBLISH_STASH_MESSAGE,
  commitFiles,
  dirtyFiles,
  uncommittedWorkFiles,
  workFileFilter,
  stagedForeignBookkeepingPaths,
  getDiff,
  getDiffStats,
  getChangedFilePaths,
  GitDirtyCheckError,
  isGitLockContention,
  gitRunLockContention,
  retryOnGitLock,
  type MergeBranchResult,
} from "../core/git.js";
import { getGitWorker, sweepAndWarnAsync } from "./git-worker.js";
import { acquireCheckGateLock } from "./check-gate-lock.js";
import {
  candidateMissingDependenciesAdvice,
  hasDependencyInputChange,
  inferLockfileInstallCommand,
  isCloseOutEnvironmentFailure,
  prepareCandidateDependencyInstall,
  resolveCloseOutCandidateMode,
  resolveInstallShellCommand,
  refreshMainInstallAfterPublish,
  shouldPrepareCandidateDependencies,
} from "../core/dependency-install.js";

export { hasDependencyInputChange } from "../core/dependency-install.js";
import type { DoneStep } from "./done.js";
import { redactSecrets, stripAnsi } from "./done.js";
import type { RemoteSlotState, RemoteValidator, UploadProgressInfo } from "./remote-validation.js";
import { formatBundleUploadDetail } from "./bundle-upload.js";
import {
  checkEnvAfterRemoteGate,
  runRemotePreReviewGate,
  spawnedRepoosCheckArgs,
} from "./pre-review-remote-gate.js";
import {
  markTaskReleased,
  patchTaskFile,
  revertPublishDoneStamp,
  stampTaskDoneOnPublish,
} from "./write.js";
import { saveDiffSnapshot } from "./diff-snapshot.js";
import { parseTask } from "../core/task.js";
import { resolveCheckPlan } from "../core/check-plan.js";
import { planGateSkips } from "../core/check-skip.js";
import {
  BRANCH_ADDS_PROJECT_NO_CHECK_PLAN,
  diffTouchesBuildableProjectMarker,
} from "../core/check-buildable-project.js";
import { getCheckStore, localMachineName } from "../core/check-store.js";
import {
  fullSuitePaths as configuredFullSuitePaths,
  planCloseOutGate,
  resolveCloseOutGateMode,
  type CloseOutGatePlan,
} from "../core/close-out-gate.js";
import { detectRepoMarkers } from "../core/check-runner.js";
import { guardStrayRepoosTomlOnTaskBranch } from "../core/repoos-toml-branch-guard.js";
import { DEFAULT_CONFIG, bookkeepingDirs, loadConfig } from "../core/config.js";
import type { BookkeepingDirs } from "../core/config.js";
import { isOwnReportPath } from "../core/report-paths.js";
import {
  effectiveCloseOutTimeoutMs,
  recordCloseOutGateTimingStats,
} from "../core/close-out-timing.js";
import { recordTaskCloseOutGateDuration } from "./close-out-repair.js";
import { queueTaskSummary, readTaskFromDisk } from "./task-summary.js";
import { summarizeCheckFailure } from "../core/check-failure-summary.js";
import { checkFailureSignature, summarizeCheckOutput } from "../core/check-results.js";
import type { TaskCheckManager, TaskCheckListener } from "./task-check.js";
import {
  clearWorktreeHandoffProtection,
  readHandoffSnapshot,
  restoreWorktreeReviewLockAfterFailedCloseOut,
  verifyWorktreeHandoffIntegrity,
  WORKTREE_CHANGED_AFTER_HANDOFF_PREFIX,
} from "./worktree-handoff-guard.js";
import { preserveClosingTaskReviewStatusOnMain } from "./close-out-task-status.js";
import {
  analyzeConflictForResolution,
  canResumeAuthorizedCloseOut,
  classifyConflictForTask,
  createResolutionProvenanceStore,
  resolveConflictByUnion,
  resolveTaskFileByTakingMain,
  type ConflictResolutionVerdict,
} from "./conflict-resolution.js";
import { listReviewPasses } from "../core/review-passes.js";

// Candidate branch prefix. Must be a valid git refname: a leading dot is
// rejected by git (`'.repoos/integrate/…' is not a valid branch name`), which
// silently failed every close-out job at worktree creation.
const CANDIDATE_BRANCH_PREFIX = "repoos/integrate/";

/** Shared literal for the failed job phase so recovery paths stay consistent. */
const PHASE_FAILED = "failed";

/**
 * Reason recorded when the user stops an in-flight close-out (#0459). Not a
 * gate failure and never surfaced as a `failed` job — the task returns to a
 * plain, actionable `review` state.
 */
export const CANCEL_REASON = "close-out cancelled by user";

/**
 * Stable, grep-friendly prefix for the failure reason recorded when a
 * close-out runs past its wall-clock budget (#0573). Deliberately distinct
 * from `CANCEL_REASON`: a timeout is a normal retryable `failed` job with an
 * inline error card, while a user cancel is never a failure.
 */
export const TIMEOUT_REASON_PREFIX = "close-out timed out after";

/** Human-readable budget for the timeout reason (360000 → "6m", 90000 → "90s"). */
export function formatCloseOutBudget(timeoutMs: number): string {
  if (timeoutMs % 3_600_000 === 0) return `${timeoutMs / 3_600_000}h`;
  const minutes = timeoutMs / 60_000;
  if (Number.isInteger(minutes)) return `${minutes}m`;
  if (timeoutMs % 1000 === 0) return `${timeoutMs / 1000}s`;
  return `${Math.round(timeoutMs)}ms`;
}

/**
 * Human-readable byte count for the upload-progress detail line (#0782),
 * e.g. "27 MB". Exported for tests.
 */
export function formatUploadBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "unknown";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = units[0]!;
  for (let i = 1; value >= 1024 && i < units.length; i++) {
    value /= 1024;
    unit = units[i]!;
  }
  return `${value.toFixed(value >= 10 ? 0 : 1)} ${unit}`;
}

/**
 * Cadence for the in-stage heartbeat (#0799). Long stages — the remote test
 * run and each local gate step — otherwise report no stage progress for
 * minutes and the close-out card labels a healthy job "stalled · no progress".
 * The heartbeat refreshes the server's stall timer and shows a moving detail
 * line (the current step), so "stalled" only appears when heartbeats truly
 * stop.
 */
export const STAGE_HEARTBEAT_INTERVAL_MS = 5_000;

/**
 * Emit a steady heartbeat every `intervalMs` while a long stage runs (#0799),
 * calling `label()` each tick for the current step name. A `null` label skips
 * that tick (e.g. while the #0782 upload heartbeat owns the detail line).
 * Returns a stop function the caller must invoke when the stage finishes. The
 * timer is unref'd so it never holds the process open, and observer errors are
 * swallowed — a heartbeat must never disturb the close-out. Exported for tests.
 */
export function startStageHeartbeat(
  emit: (detail: string) => void,
  label: () => string | null,
  intervalMs: number = STAGE_HEARTBEAT_INTERVAL_MS,
): () => void {
  const tick = (): void => {
    try {
      const detail = label();
      if (detail) emit(detail);
    } catch {
      /* a heartbeat must never disturb the close-out */
    }
  };
  const timer = setInterval(tick, intervalMs);
  timer?.unref?.();
  return () => clearInterval(timer);
}

/** Effective budget for one close-out attempt (#0573, adaptive default #0679). */
export function closeOutTimeoutMs(config: RepoOSConfig): number {
  return effectiveCloseOutTimeoutMs(config);
}

/** The recorded failure reason for a close-out that hit its budget (#0573). */
export function closeOutTimeoutReason(timeoutMs: number): string {
  return (
    `${TIMEOUT_REASON_PREFIX} ${formatCloseOutBudget(timeoutMs)} — increase closeOut.timeoutMs ` +
    "or retry when the runner is less loaded"
  );
}

/**
 * Absolute epoch-ms deadline for one close-out attempt: `startedAt +
 * closeOut.timeoutMs`. `null` means "no ceiling" — the budget is disabled
 * (`closeOut.timeoutMs = 0`) or the job has not left `queued` yet (no
 * `startedAt` set), in which case today's unbounded behaviour is preserved.
 * Exported for tests (#0573).
 */
export function closeOutDeadline(
  config: RepoOSConfig,
  startedAt: string | null | undefined,
  budgetMonotonicStartNs?: string | null,
): number | null {
  const timeoutMs = closeOutTimeoutMs(config);
  if (!(timeoutMs > 0) || !startedAt) return null;
  if (budgetMonotonicStartNs) {
    const start = BigInt(budgetMonotonicStartNs);
    const elapsedMs = Number(process.hrtime.bigint() - start) / 1e6;
    const remaining = timeoutMs - elapsedMs;
    return remaining <= 0 ? Date.now() : Date.now() + remaining;
  }
  const started = Date.parse(startedAt);
  if (!Number.isFinite(started)) return null;
  return started + timeoutMs;
}

/** Monotonic elapsed ms for a job's close-out budget (#0679). */
export function closeOutMonotonicElapsedMs(job: IntegrationJob): number | null {
  if (!job.budgetMonotonicStartNs) return null;
  return Number(process.hrtime.bigint() - BigInt(job.budgetMonotonicStartNs)) / 1e6;
}

/**
 * Cap on consecutive publish-time "main advanced" resyncs (#0386). Every
 * OTHER retry path in the close-out pipeline is capped (#0216's validate
 * retry, handoff.ts's MAX_*_RETRY_ATTEMPTS) — this one wasn't, so on a busy
 * board a task could restart forever, never winning the race to publish.
 * Deliberately generous: a single trivial `docs(<id>): update task` commit
 * for an unrelated task is common and harmless to resync past once or
 * twice; this only fires once retries are clearly not converging.
 */
const MAX_PUBLISH_DRIFT_RETRIES = 5;

/** Stable gate signature across retries, excluding explanatory retry prose. */
export function repeatedGateFailureSignature(reason: string): string {
  const failure = reason.replace(
    / — (?:this looks like a stale or incomplete dependency install[\s\S]*?retry Move to done\.|reproduced identically on retry[\s\S]*|NOTE: the first attempt failed differently[\s\S]*)$/,
    "",
  );
  const results = failure.match(/Results:[\s\S]*?(?=\nFull check output:|$)/)?.[0];
  const failedChecks = results?.split("\n").flatMap((line) => {
    const failed = line.match(/^\s*✗\s+(.+)$/);
    return failed ? [failed[1]!.split(" — ", 1)[0]!.trim()] : [];
  });
  return checkFailureSignature(failedChecks, results ?? failure);
}

/**
 * Cap on consecutive validate-time "main advanced" resyncs (#0399). The
 * validate-phase resync has the same exposure as its publish-time twin above:
 * this repo's background bookkeeping commits land on main continuously, so a
 * candidate whose validation window keeps getting invalidated would otherwise
 * be discarded and rebuilt forever with no terminal state. Once retries are
 * clearly not converging, fail with an actionable reason instead. Same value as
 * the publish cap (a busy board can strand either path the same way).
 */
const MAX_VALIDATE_DRIFT_RETRIES = 5;

/**
 * Publish-time bounded rechecks when a NEW non-task dirty path appears on main
 * while publish is preparing (#1020). New live-task bookkeeping is accepted
 * and checkpointed; this window only absorbs a transient non-task write before
 * naming it as a blocker, so a multi-minute gate does not end on a one-second
 * dirty moment. Kept tiny: after the gate, waiting longer is worse than
 * telling the human which path to clear.
 */
const MAX_PUBLISH_DIRTY_RECHECKS = 3;
const PUBLISH_DIRTY_RECHECK_DELAY_MS = 150;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function candidateBranchName(taskId: string): string {
  return `${CANDIDATE_BRANCH_PREFIX}${taskId}`;
}

/**
 * Extract the conflicted paths from a close-out conflict reason, in the exact
 * format `validateCandidate`/`preflightConflict` emit:
 * `merge conflict in a.ts, b.ts — resolve it in …`. Returns `[]` for any other
 * string so callers fall back to the full handback rather than guessing.
 */
export function parseConflictPathsFromReason(reason: string): string[] {
  const m = /^merge conflict in (.+?)(?: —|$)/.exec(reason.trim());
  if (!m) return [];
  return m[1]
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * The bookkeeping directory prefixes (#0637): paths whose change on main can
 * never invalidate a build/test run that already passed on the candidate —
 * task bookkeeping under the work dir, human-submitted inputs, story
 * definitions, reminder notes, scheduled-task definitions, and generated
 * `dist/` output. The publish merge auto-resolves (or ignores) all of these,
 * so they are non-code drift by construction.
 * The commits are produced by the server itself (`inputs(<id>): capture`,
 * `docs(stories): add …`, `docs(<id>): update task`), never competing work.
 *
 * ONE named list derived from config, so adding another bookkeeping directory
 * later is a one-line change. Deliberately excludes `docs/` and `user-docs/`:
 * the check plan builds user-docs and tests may read docs, so a docs change
 * can alter a validation result and must resync.
 */
function bookkeepingDirPrefixes(dirs: {
  workDir?: string;
  inputsDir?: string;
  storiesDir?: string;
  remindersDir?: string;
  schedulesDir?: string;
}): string[] {
  const resolved = bookkeepingDirs(dirs);
  return [
    `${resolved.workDir}/`,
    `${resolved.inputsDir}/`,
    `${resolved.storiesDir}/`,
    `${resolved.remindersDir}/`,
    `${resolved.schedulesDir}/`,
    "dist/",
  ];
}

function isNonCodePublishDrift(path: string, prefixes: string[]): boolean {
  return prefixes.some((prefix) => path.startsWith(prefix));
}

/**
 * The `autoResolveOurs` prefixes for a close-out merge: on a conflict in one of
 * these directories, MAIN's copy wins (`--ours`), because the closing task's
 * branch is not authoritative for other tasks' files, human inputs, story
 * definitions, reminders or schedule stamps — all server-written, main-owned
 * bookkeeping (#0726). The task's
 * own `work/<id>-*.md` is listed separately in `autoResolve` (branch wins), so
 * it is deliberately the one bookkeeping file that may differ.
 */
function bookkeepingKeepOursPrefixes(config: {
  workDir?: string;
  inputsDir?: string;
  storiesDir?: string;
  remindersDir?: string;
  schedulesDir?: string;
}): string[] {
  const resolved = bookkeepingDirs(config);
  return [
    `${resolved.workDir}/`,
    `${resolved.inputsDir}/`,
    `${resolved.storiesDir}/`,
    `${resolved.remindersDir}/`,
    `${resolved.schedulesDir}/`,
  ];
}

/**
 * Is main's advance between `baseMainSha` and `currentMainSha` purely
 * non-code churn?
 *
 * The close-out pipeline discards a validated candidate and resyncs from
 * scratch whenever main moved, because a code change on main could invalidate
 * the candidate's validation. That is correct for a competing feature merge;
 * it is pure waste for bookkeeping-only drift, which is auto-resolved to
 * main's copy at publish time and cannot affect a build or test result.
 *
 * This is the root cause of #0376/#0382's unbounded resync loops: git log for
 * both incident windows showed a burst of `docs(<id>): update task` commits
 * across UNRELATED tasks, not competing feature merges. Skipping the resync
 * for exactly that case lets the candidate land directly instead of
 * rebuilding a byte-identical tree and hoping to win a race it never had to
 * run. #0633 added inputs/ and stories/ commits to that burst (the server
 * creates tasks from inputs while a close-out runs), and the second gap was
 * the validate phase, which re-ran a fully passing remote validation for the
 * same reason. A drift touching any real source/config path still resyncs
 * (bounded by MAX_PUBLISH_DRIFT_RETRIES / MAX_VALIDATE_DRIFT_RETRIES).
 *
 * Fails closed: a git error, or any path that is not bookkeeping/generated,
 * returns false so the caller takes the existing, capped resync path.
 */
export async function mainDriftIsBookkeepingOnly(opts: {
  root: string;
  baseMainSha: string;
  currentMainSha: string;
  /** Bookkeeping directories, derived from config (#0637). */
  dirs: {
    workDir?: string;
    inputsDir?: string;
    storiesDir?: string;
    remindersDir?: string;
    schedulesDir?: string;
  };
}): Promise<boolean> {
  const { root, baseMainSha, currentMainSha, dirs } = opts;
  const res = await runGit(
    root,
    ["diff", "--name-only", `${baseMainSha}..${currentMainSha}`],
    10_000,
  );
  if (res.status !== 0) return false;
  const prefixes = bookkeepingDirPrefixes(dirs);
  // No net tree change (e.g. main advanced only via an empty/merge commit) is
  // trivially safe to publish past.
  return res.stdout
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean)
    .every((p) => isNonCodePublishDrift(p, prefixes));
}

/**
 * The git-aware half of the close-out gate decision (#0724).
 *
 * Compares the merged candidate tree against the handoff-tested tree
 * (`testedSha`, from `check_runs.candidate_sha`), works out whether main
 * advanced with real code or only bookkeeping, then delegates the mode choice
 * to the pure `planCloseOutGate`. Exported so the git comparison is testable
 * without running the whole merge gate.
 */
export async function planCloseOutGateFromGit(opts: {
  worktreePath: string;
  testedSha: string | null;
  currentMainSha: string;
  config: RepoOSConfig;
}): Promise<CloseOutGatePlan> {
  const setting = resolveCloseOutGateMode(opts.config);
  const fsp = configuredFullSuitePaths(opts.config);

  if (setting === "scoped") {
    const paths = await getChangedFilePaths(
      opts.worktreePath,
      opts.testedSha ?? opts.currentMainSha,
    );
    if (paths === null)
      return {
        mode: "full",
        reuseTests: false,
        scoped: false,
        reason: "git could not inspect candidate paths — running the full suite",
      };
    return planCloseOutGate({
      setting,
      candidateBaseRef: opts.currentMainSha,
      fullSuitePaths: fsp,
      candidateChangedPaths: paths,
    });
  }

  if (!opts.testedSha) {
    // Nothing recorded what the handoff validated — no safe reuse, no base to
    // scope against. Run the full suite, same as before #0724.
    return planCloseOutGate({ setting, fullSuitePaths: fsp });
  }

  // Compare the merged candidate TREE against the tested tree. The candidate
  // HEAD is a fresh merge commit, so its SHA never equals the tested one —
  // only the tree can match.
  const treeDiff = await runGit(
    opts.worktreePath,
    ["diff", "--quiet", opts.testedSha, "HEAD"],
    10_000,
  );
  // `--quiet` exits 0 for identical trees, 1 for differences, >1 for errors.
  const treesIdentical = treeDiff.status === 0 ? true : treeDiff.status === 1 ? false : undefined;

  const changedPaths =
    treesIdentical === true ? [] : await getChangedFilePaths(opts.worktreePath, opts.testedSha);

  // Did MAIN advance with real code since the tested base? A bookkeeping-only
  // advance (work/, inputs/, stories/, dist/) cannot invalidate the tested
  // tree, so the suite can be reused even though the candidate tree differs.
  let mainAdvancedWithCode: boolean | undefined;
  const mainDiff = await runGit(
    opts.worktreePath,
    ["diff", "--name-only", opts.testedSha, opts.currentMainSha],
    10_000,
  );
  if (mainDiff.status !== 0) {
    // Cannot prove the advance is safe → treat as a real change (full/scoped).
    mainAdvancedWithCode = true;
  } else {
    const advancePaths = mainDiff.stdout
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
    const prefixes = bookkeepingDirPrefixes(opts.config);
    mainAdvancedWithCode = advancePaths.some((p) => !isNonCodePublishDrift(p, prefixes));
  }

  return planCloseOutGate({
    setting,
    fullSuitePaths: fsp,
    candidateChangedPaths: changedPaths,
    treesIdentical,
    mainAdvancedWithCode,
    scopeRef: opts.testedSha,
  });
}

/**
 * The merge that just ran left the candidate at exactly base main — it added
 * nothing. That is legitimate when the feature branch was already fully
 * integrated (a re-run of a close-out, a branch cherry-picked onto main
 * earlier): the close-out is idempotent and the task genuinely has nothing
 * left to land.
 *
 * It is a BUG when the branch still carries commits main lacks and the merge —
 * or, far more often, the conflict auto-resolution in `mergeBranch` — silently
 * dropped them. Left unguarded, the gate then runs `build` + `check` against
 * what is effectively bare main (which trivially passes) and the task publishes
 * as `done` with none of its code integrated. This bit #0306/#0307/#0309/#0312.
 *
 * Returns an actionable failure reason in the bug case, `null` when the no-op
 * is legitimate (or when git errored and a downstream step should surface it).
 */
export async function detectDroppedMerge(
  root: string,
  mainBranch: string,
  featureBranch: string,
  postMergeHead: string,
  baseMainSha: string,
): Promise<string | null> {
  if (postMergeHead !== baseMainSha) return null;
  // `git diff --quiet A...B` — exit 0: B adds nothing over the merge-base
  // (branch already in main → legit); exit 1: B carries a real delta that the
  // merge failed to bring across; >1: git error, leave it for a later step.
  const delta = await runGit(root, ["diff", "--quiet", `${mainBranch}...${featureBranch}`], 15_000);
  if (delta.status !== 1) return null;
  return (
    `merge of ${featureBranch} produced no change to ${mainBranch}, but the branch still carries ` +
    `commits ${mainBranch} does not have — the merge, or its conflict auto-resolution, dropped them. ` +
    `Rebase ${featureBranch} onto ${mainBranch} and resolve the conflicts there, then retry.`
  );
}

/**
 * Make main's `<workDir>/*.md` state authoritative for every task file the
 * merged candidate changed that is NOT the closing task's own file, and commit
 * the restore.
 *
 * A feature branch can carry stale edits to other tasks' files — a concurrent
 * board write, a `repoos` CLI call in the worktree, a partial merge — that git
 * folds in without a conflict (main untouched since the merge-base), so the
 * close-out's conflict-only `autoResolveOurs` never catches them and the stale
 * version publishes to main. This closes that gap: a foreign file modified or
 * deleted by the branch is restored to main's copy; one the branch newly added
 * is removed (a close-out never creates another task's file). Returns the paths
 * touched (empty when there were none); throws only if the git ops fail.
 *
 * Exported for tests.
 */
export async function resetForeignWorkFiles(opts: {
  candidateWtPath: string;
  baseMainSha: string;
  /** Managed bookkeeping dirs (work/inputs/stories/reminders/schedules), resolved from config. */
  dirs: BookkeepingDirs;
  /**
   * The closing task's own task file (repo-relative), the one file under the
   * work dir that legitimately differs and must NOT be reset.
   */
  ownWorkFile: string | null;
  /**
   * When set, this task's own report files (work/reports/<id>/, #1013) are also
   * its bookkeeping and must survive the reset. Another task's reports do not.
   */
  taskId?: string;
}): Promise<string[]> {
  const { candidateWtPath, baseMainSha, dirs, ownWorkFile, taskId } = opts;
  const prefixes = [
    dirs.workDir,
    dirs.inputsDir,
    dirs.storiesDir,
    dirs.remindersDir,
    dirs.schedulesDir,
  ].map(withDirSlash);
  const changed = await runGit(
    candidateWtPath,
    ["diff", "--name-only", `${baseMainSha}..HEAD`, "--", ...prefixes],
    10_000,
  );
  if (changed.status !== 0) return [];
  // Task markdown is the classic case, but a report is bookkeeping too: both
  // the shared (`reports/`) and legacy (`engineering-reports/`) directories can
  // hold JSON or markdown, and another task's report must not survive either.
  const workDirPrefix = withDirSlash(dirs.workDir);
  const reportPrefixes = [`${workDirPrefix}reports/`, `${workDirPrefix}engineering-reports/`];
  const isReportFile = (path: string): boolean =>
    reportPrefixes.some((prefix) => path.startsWith(prefix));
  const foreign = changed.stdout
    .split("\n")
    .map((s) => s.trim())
    .filter(
      (p) =>
        p &&
        (p.endsWith(".md") || isReportFile(p)) &&
        p !== ownWorkFile &&
        !(taskId !== undefined && isOwnReportPath(p, dirs, taskId)),
    );
  if (foreign.length === 0) return [];

  // Partition by whether the file exists at main's tip: modified/deleted files
  // get main's version back; branch-added files get removed.
  const onMain: string[] = [];
  const addedByBranch: string[] = [];
  for (const p of foreign) {
    const exists = await runGit(candidateWtPath, ["cat-file", "-e", `${baseMainSha}:${p}`], 5_000);
    (exists.status === 0 ? onMain : addedByBranch).push(p);
  }

  if (onMain.length > 0) {
    const restore = await runGit(
      candidateWtPath,
      ["checkout", baseMainSha, "--", ...onMain],
      15_000,
    );
    if (restore.status !== 0) {
      throw new Error(`could not restore unrelated bookkeeping files: ${restore.stderr.trim()}`);
    }
    await runGit(candidateWtPath, ["add", "--", ...onMain], 10_000);
  }
  if (addedByBranch.length > 0) {
    const removed = await runGit(candidateWtPath, ["rm", "-q", "--", ...addedByBranch], 10_000);
    if (removed.status !== 0) {
      throw new Error(`could not drop stray bookkeeping files: ${removed.stderr.trim()}`);
    }
  }

  // Pathspec-scoped to exactly the foreign paths restored or removed above: a
  // bare commit would fold in anything else the candidate's index holds (a
  // concurrent board write, `bun install` output) and publish it (#1076).
  const staged = await runGit(
    candidateWtPath,
    ["diff", "--cached", "--quiet", "--", ...foreign],
    10_000,
  );
  if (staged.status !== 1) return []; // nothing actually differed after all
  await runGit(
    candidateWtPath,
    [
      "commit",
      "-m",
      `chore: keep main's copy of ${foreign.length} unrelated bookkeeping file(s) during close-out`,
      "--",
      ...foreign,
    ],
    10_000,
  );
  return foreign;
}

/** `dir` with exactly one trailing slash, for git pathspec prefixes. */
function withDirSlash(dir: string): string {
  return `${dir.replace(/\/+$/, "")}/`;
}

/**
 * Whether this project is expected to build its own `dist/cli/index.js` at
 * all. True only for RepoOS itself (self-hosting) and any other managed
 * project that happens to declare the same `bin` target — the vast majority
 * of managed projects (a Vue app, a backend service, ...) never produce a
 * CLI there, so a missing local CLI for them is normal, not a regression.
 * Detected via `package.json`'s `bin` field rather than a name check so any
 * project that legitimately ships a `dist/cli/index.js` binary is covered.
 */
function expectsOwnCli(wtPath: string): boolean {
  try {
    const pkg = JSON.parse(readFileSync(join(wtPath, "package.json"), "utf8")) as {
      bin?: string | Record<string, string>;
    };
    const binPaths = typeof pkg.bin === "string" ? [pkg.bin] : Object.values(pkg.bin ?? {});
    return binPaths.some((p) => p.replace(/^\.\//, "") === "dist/cli/index.js");
  } catch {
    return false;
  }
}

// How much of a failed command's output to keep as the failure reason.
const TAIL_LINES = 15;
const TAIL_MAX_CHARS = 800;

/**
 * Locate a task's file directly on disk by id, independent of the live
 * index's freshness. Used only as a fallback when `getTask` misses — the
 * normal, common path is the index lookup, which is far cheaper than a
 * directory scan. Task ids are unique by filename convention (`<id>-*.md`).
 */
function findTaskFileById(
  root: string,
  workDir: string | undefined,
  taskId: string,
): string | null {
  // Every other caller defaults an unset workDir to "work"; do the same here so
  // a config without the key does not throw inside a failure path (#0886).
  const dir = join(root, workDir ?? "work");
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return null;
  }
  const match = entries.find((f) => f.startsWith(`${taskId}-`) && f.endsWith(".md"));
  return match ? join(dir, match) : null;
}

/**
 * The useful part of a failed command's combined output. bun/npm wrap a child
 * failure with a generic trailing line (`error: script "repoos" exited with
 * code 1`) that is useless as a reason on its own, so keep the last several
 * meaningful lines — the real cause (a failing test, a compiler error) sits
 * just above the wrapper.
 *
 * The reason is persisted to `.repoos/integration-jobs/<id>.json` and shown
 * verbatim in the UI, so it must be free of ANSI escapes (the gate's test
 * output is colored) and of anything that looks like a credential. When the
 * excerpt exceeds the character cap it is cut from the front at a WORD
 * boundary — cutting mid-word produced reasons like `check failed: …eletion
 * detected by…` (0215) that read as garbage.
 */
export function tailLine(stdout: string, stderr: string): string {
  const cleaned = redactSecrets(stripAnsi(`${stdout}\n${stderr}`));
  // Vitest's final lines are usually the least useful part of a failure: a
  // partial received/expected diff followed by its generic runner summary.
  // Prefer its explicit FAIL block when present; the full transcript remains
  // available in the task's Debug tab.
  const testFailure = summarizeCheckFailure(cleaned);
  if (testFailure) return testFailure;
  const lines = cleaned
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return "unknown error";
  let tail = lines.slice(-TAIL_LINES).join("\n");
  if (tail.length > TAIL_MAX_CHARS) {
    const cut = tail.length - TAIL_MAX_CHARS;
    const lastWs = Math.max(tail.lastIndexOf(" ", cut), tail.lastIndexOf("\n", cut));
    const start = lastWs >= 0 ? lastWs + 1 : cut;
    return `…${tail.slice(start)}`;
  }
  return tail;
}

/**
 * The current `repoos check` step name from a stream chunk (#0799). The child
 * CLI prints each step as `  ◆ <name>`; the close-out heartbeat shows that name
 * while the step runs, so a long local gate step is visibly moving instead of
 * reading as a hang. Takes the LAST heading in the text and tolerates ANSI
 * colour codes. Exported for tests.
 */
export function parseCheckStepHeading(text: string): string | null {
  const matches = stripAnsi(text).matchAll(/◆\s*([^\n\r]+)/g);
  let last: string | null = null;
  for (const m of matches) {
    const name = m[1]?.trim();
    if (name) last = name;
  }
  return last;
}

/**
 * Latest local test-count marker (`::repoos-check-progress::{"testsDone":N,"testsTotal":M}`)
 * in streamed check output, so the close-out step shows the local suite's done/total
 * the same way remote runs do (#1276). Takes the LAST marker; null when none or when
 * the counts are missing. Exported for tests.
 */
export function parseCheckTestProgress(text: string): { done: number; total: number } | null {
  const matches = [...stripAnsi(text).matchAll(/::repoos-check-progress::(\{[^\n\r]+\})/g)];
  for (let i = matches.length - 1; i >= 0; i--) {
    try {
      const parsed = JSON.parse(matches[i]![1]!) as { testsDone?: unknown; testsTotal?: unknown };
      if (typeof parsed.testsDone === "number" && typeof parsed.testsTotal === "number") {
        return { done: parsed.testsDone, total: parsed.testsTotal };
      }
    } catch {
      // A truncated marker at the buffer edge: fall back to an earlier one.
    }
  }
  return null;
}

/**
 * Move a close-out's monotonic budget anchor forward by the time the job spent
 * parked waiting for its publish turn, so only the wait is excluded from the
 * budget and the time already spent validating still counts (#1275 review). The
 * anchor never moves past `nowNs`. Returns null when there is nothing to shift
 * (no anchor, or no usable parked-since time). Exported for tests.
 */
export function shiftBudgetAnchorPastWait(
  anchorNs: string | null | undefined,
  parkedAtNs: string | null | undefined,
  nowNs: bigint,
): string | null {
  if (!anchorNs || !parkedAtNs) return null;
  let parkedAt: bigint;
  let anchor: bigint;
  try {
    parkedAt = BigInt(parkedAtNs);
    anchor = BigInt(anchorNs);
  } catch {
    return null;
  }
  // A mark from a previous boot (clock went backwards) is unusable.
  if (parkedAt > nowNs) return null;
  let shifted = anchor + (nowNs - parkedAt);
  if (shifted > nowNs) shifted = nowNs;
  return shifted.toString();
}

export interface ProcessRunResult {
  status: number | null;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
  /** Spawn error code, e.g. "ENOENT" when the command isn't installed. */
  errorCode?: string;
  /**
   * True when the child was SIGKILLed because the job was cancelled by the
   * user (#0459). Distinct from `timedOut`: the caller must abort the whole
   * close-out rather than report a gate failure.
   */
  cancelled?: boolean;
}

export function formatMainShaFailureReason(
  root: string,
  branch: string,
  result: Pick<ProcessRunResult, "status" | "timedOut" | "stderr">,
): string {
  return (
    `could not get main SHA (branch: ${branch}; root: ${root}; ` +
    `exit status: ${result.status}; timedOut: ${result.timedOut}; ` +
    `stderr: ${result.stderr.trim() || "(empty)"})`
  );
}

/**
 * Run a close-out child process (build, check, install) with its own step
 * timeout, `isCancelled` polling for Stop MTD (#0459), and — when a pipeline
 * deadline is active (#0573) — a `deadlineAt` cap so the step can never
 * outlive the close-out itself: the effective kill timer is
 * `min(stepTimeout, remaining budget)`. Exported for tests.
 */
export function runProcess(
  cmd: string,
  args: string[],
  opts: {
    cwd: string;
    timeout: number;
    env?: NodeJS.ProcessEnv;
    onChunk?: (text: string) => void;
    /**
     * Polled while the child runs; when it returns true the child is killed
     * and the result is flagged `cancelled` (#0459). This is how "Stop MTD"
     * interrupts a hung build or check without waiting for its own timeout.
     */
    isCancelled?: () => boolean;
    /**
     * Absolute epoch-ms pipeline deadline (#0573). When set, the kill timer is
     * capped to the remaining budget, so a long step (a 10-minute check) can
     * never outlive the close-out (default 6 minutes). The caller classifies
     * the kill by re-checking the pipeline clock after the child returns.
     */
    deadlineAt?: number;
  },
): Promise<ProcessRunResult> {
  return new Promise((resolve) => {
    // Own a process group so cancelling a CLI also stops its test/build workers.
    // Negative-PID signals address only this detached child group.
    const child = spawn(cmd, args, {
      cwd: opts.cwd,
      env: opts.env,
      detached: process.platform !== "win32",
    });
    const effectiveTimeout =
      opts.deadlineAt !== undefined
        ? Math.min(opts.timeout, Math.max(0, opts.deadlineAt - Date.now()))
        : opts.timeout;
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let cancelled = false;
    let errorCode: string | undefined;
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancelPoll: ReturnType<typeof setInterval> | undefined;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    let groupPoll: ReturnType<typeof setInterval> | undefined;
    let childClosed = false;
    let terminationStarted = false;
    let terminationAt = 0;

    const signalTree = (signal: NodeJS.Signals): void => {
      if (child.pid === undefined) return;
      try {
        if (process.platform !== "win32") process.kill(-child.pid, signal);
        else child.kill(signal);
      } catch {
        /* process group already exited */
      }
    };

    const groupAlive = (): boolean => {
      if (child.pid === undefined) return false;
      if (process.platform === "win32") return !childClosed;
      try {
        process.kill(-child.pid, 0);
        return true;
      } catch (error) {
        return (error as NodeJS.ErrnoException).code === "EPERM";
      }
    };

    const terminateTree = (wasCancelled: boolean): void => {
      if (terminationStarted) return;
      terminationStarted = true;
      terminationAt = Date.now();
      cancelled = wasCancelled;
      signalTree("SIGTERM");
      // Do not clear this when the direct child exits: its descendants may
      // ignore SIGTERM and still hold the candidate worktree/check slot.
      killTimer = setTimeout(() => signalTree("SIGKILL"), 1500);
    };

    const finish = (status: number | null): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (cancelPoll) clearInterval(cancelPoll);
      if (groupPoll) clearInterval(groupPoll);
      // finish() is reached only once the direct child and its process group
      // are gone (or spawn failed), so no later signal can hit a reused PID.
      if (killTimer) clearTimeout(killTimer);
      resolve({ status, stdout, stderr, timedOut, errorCode, cancelled });
    };

    child.stdout.on("data", (d: Buffer) => {
      const text = d.toString("utf8");
      stdout += text;
      opts.onChunk?.(text);
    });
    child.stderr.on("data", (d: Buffer) => {
      const text = d.toString("utf8");
      stderr += text;
      opts.onChunk?.(text);
    });
    child.on("error", (err: NodeJS.ErrnoException) => {
      errorCode = err.code;
      finish(null);
    });
    child.on("close", (code: number | null) => {
      childClosed = true;
      if (!terminationStarted || !groupAlive()) {
        finish(code);
        return;
      }
      groupPoll = setInterval(() => {
        if (!groupAlive()) finish(code);
        else if (Date.now() - terminationAt > 5000) {
          // Last bounded cleanup attempt. Keep the cancel request pending
          // until the process group can no longer hold resources.
          signalTree("SIGKILL");
        }
      }, 100);
    });

    if (opts.isCancelled) {
      cancelPoll = setInterval(() => {
        if (opts.isCancelled!()) {
          terminateTree(true);
          if (cancelPoll) clearInterval(cancelPoll);
        }
      }, 400);
    }

    timer = setTimeout(() => {
      timedOut = true;
      terminateTree(false);
    }, effectiveTimeout);
  });
}

/**
 * True when the command couldn't be launched at all (not installed), as
 * opposed to running and failing. Only then is falling back to another tool
 * (npm instead of bun) useful; a build that ran and failed is the real result.
 */
function commandMissing(res: ProcessRunResult): boolean {
  return res.errorCode === "ENOENT" || res.errorCode === "EACCES";
}

interface CandidateDependencyPreparation {
  ok: boolean;
  reason?: string;
  cancelled?: boolean;
  /** True when the install was killed by the pipeline deadline (#0573). */
  timedOut?: boolean;
}

/**
 * Turn a candidate's shared node_modules link into a private, lockfile-exact
 * install after its merge changed package inputs. Never run this against main:
 * doing so would mutate the shared install to match code that has not passed
 * the gate yet.
 */
async function prepareCandidateDependencies(
  candidatePath: string,
  config: RepoOSConfig,
  isCancelled: () => boolean,
  deadlineAt?: number,
): Promise<CandidateDependencyPreparation> {
  const result = await prepareCandidateDependencyInstall(candidatePath, config, {
    isCancelled,
    deadlineAt,
  });
  if (result.cancelled) return { ok: false, cancelled: true };
  if (result.timedOut) return { ok: false, timedOut: true };
  if (result.ok) return { ok: true };
  return { ok: false, reason: `dependency install failed: ${result.reason ?? "unknown"}` };
}

/** Candidate validation and publication orchestrator for one job. */
export class CloseOutOrchestrator {
  /**
   * The attempt generation this run owns (#0736), captured when `processJob`
   * starts. Every coordinator write this run makes is scoped to it, so a late
   * callback from a superseded attempt is refused rather than mutating the
   * task's current job. `undefined` before a run starts (and for direct
   * single-phase test calls), which means "no ownership claim".
   */
  private ownedAttempt: number | undefined = undefined;

  /**
   * The live progress recorder for the run in flight (#1276). Set for the span
   * of one `processJob` call; `reportStep` is a no-op without it.
   */
  private progress: CloseOutProgressRecorder | undefined = undefined;

  /**
   * Tasks whose `status: done` this process stamped into the publish commit
   * (#0886). Only these may be reverted on failure — a task that was already
   * done from an earlier close-out must stay moot/untouched.
   */
  private publishStampedTasks = new Set<string>();

  constructor(
    private config: RepoOSConfig,
    private coordinator: JobCoordinator,
    private repoLock?: RepositoryLock,
    private rootLock?: RootLock,
    private getTask?: (taskId: string) => Task | null,
    private onProgress?: (step: DoneStep) => void,
    private logger?: Logger,
    /**
     * Fired when `validating` fails on a REAL, named merge conflict (never
     * for the task's own bookkeeping file or generated paths, which
     * auto-resolve; never for infra failures). The job itself is still
     * marked `failed` as before — this is a separate, best-effort trigger
     * to auto-resume the engineer to fix it and resubmit (#0271 follow-up).
     */
    private onMergeConflict?: (taskId: string, reason: string) => void,
    /** Gate failed on a branch that already passed handoff review (#0679). */
    private onCloseOutGateFailure?: (taskId: string, reason: string) => void,
    /**
     * Runs the expensive half of the gate (build + test) on a cloud VM when
     * `config.remoteValidation.enabled` — see validateCandidate. Undefined
     * disables remote validation regardless of config.
     */
    private remoteValidator?: RemoteValidator,
    /** Records the MTD merge-gate `repoos check` run for the Debug tab (0310). */
    private taskChecks?: TaskCheckManager,
    private onTaskCheckEvent?: TaskCheckListener,
    /**
     * Fired once when a job reaches a terminal, REPORTABLE outcome — success,
     * genuine failure, or timeout (#0640). A user cancel is deliberately not
     * reported. Used by the server to record the durable outcome event and
     * push it over SSE; observation must never disturb the close-out.
     */
    private onOutcome?: (event: CloseOutOutcomeEvent) => void,
    /**
     * Remote validation was enabled but this close-out ran the gate locally
     * (#0687). Observation only — must never disturb the close-out.
     */
    private onRemoteFallback?: (taskId: string, detail: string) => void,
    /**
     * Fired INSTEAD of `onMergeConflict` when a real conflict is eligible for
     * the narrow resolution path (#0692): the classifier proved the conflict
     * safe AND the task has a prior successful feature review, so the close-out
     * should resolve against current main and review only the resolution delta
     * rather than restarting engineering/review. When absent (or when the
     * conflict is not eligible) the existing `onMergeConflict` handback runs.
     * Appended last so existing positional constructor callers are unaffected.
     */
    private onResolutionEligible?: (
      taskId: string,
      reason: string,
      verdict: ConflictResolutionVerdict,
    ) => void,
    /**
     * Fired every few seconds while the remote-validation bundle upload is in
     * flight (#0782), with a human-readable detail line ("uploading bundle
     * 27 MB · 45s"); fired once more with `null` when the transfer finishes
     * so the card stops saying "uploading" before the test run starts
     * (#0782 review). Appended last so existing positional constructor
     * callers are unaffected. Observation only — must never disturb the
     * close-out.
     */
    private onUploadProgress?: (taskId: string, detail: string | null) => void,
    /**
     * Fired at a steady interval while a long NON-upload stage runs (#0799) —
     * the remote test run and each local gate step — with a short detail line
     * naming the current step ("remote tests", "full build"). Unlike
     * `onUploadProgress`, it never carries `null`; the server already clears the
     * detail when the next stage is reported. Observation only — must never
     * disturb the close-out. Appended last so existing positional constructor
     * callers are unaffected.
     */
    private onStageHeartbeat?: (taskId: string, detail: string) => void,
    /**
     * Fired when an attempt's step or host changes (#1276), so the pipeline
     * snapshot reaches the UI at once rather than on the next stage event.
     * Observation only. Appended last so existing callers are unaffected.
     */
    private onAttemptProgress?: (taskId: string) => void,
  ) {}

  /** Discard any in-flight resolution provenance for a task (#0692). */
  private clearResolutionProvenance(taskId: string): void {
    try {
      createResolutionProvenanceStore(this.config.root, this.config.cacheDir).clear(taskId);
    } catch {
      /* best-effort */
    }
  }

  /** Reuse the primary checkout's `node_modules` in a candidate worktree (#0674). */
  private symlinkMainNodeModulesIntoCandidate(candidatePath: string, root: string): void {
    const candidateNodeModules = join(candidatePath, "node_modules");
    if (!existsSync(candidateNodeModules)) {
      const rootNodeModules = join(root, "node_modules");
      if (existsSync(rootNodeModules)) {
        try {
          symlinkSync(rootNodeModules, candidateNodeModules, "dir");
        } catch {
          /* fail-soft: the build step will report the real error */
        }
      }
    }
  }

  /**
   * Run one long stage while emitting a steady heartbeat (#0799). `label`
   * returns the step name currently shown on the card, or `null` to skip a
   * tick (e.g. while the #0782 upload heartbeat owns the detail line). The
   * heartbeat refreshes the server's stall timer from the same detail write.
   */
  private async withStageHeartbeat<T>(
    taskId: string,
    label: () => string | null,
    fn: () => Promise<T>,
  ): Promise<T> {
    const stop = startStageHeartbeat((detail) => this.onStageHeartbeat?.(taskId, detail), label);
    try {
      return await fn();
    } finally {
      stop();
    }
  }

  /** Report a finished close-out, swallowing observer errors (#0640). */
  private emitOutcome(
    taskId: string,
    outcome: CloseOutOutcome,
    reason: string,
    finishedAt: string,
  ): void {
    try {
      // Timing history for the status bar's median/countdown chip (#0814). The
      // job record still carries its start time in every terminal path; a
      // legacy/incomplete record simply contributes no sample.
      const startedAt = this.coordinator.getJob(taskId)?.startedAt ?? null;
      const startedMs = startedAt ? Date.parse(startedAt) : Number.NaN;
      const finishedMs = Date.parse(finishedAt);
      const durationMs =
        Number.isFinite(startedMs) && Number.isFinite(finishedMs) && finishedMs >= startedMs
          ? finishedMs - startedMs
          : null;
      this.onOutcome?.({ taskId, outcome, finishedAt, reason, startedAt, durationMs });
    } catch {
      /* observing outcomes must never break the close-out itself */
    }
  }

  /**
   * Whether the task is, on disk, already `done`. The live index is an
   * in-memory cache that can lag the actual file (a duplicate/stale close-out
   * — #0289 — can run right after the first successful publish, before the
   * index rebuilds), so this reads the authoritative task file directly,
   * falling back to the index only when the file cannot be located or parsed.
   */
  private taskIsDone(taskId: string): boolean {
    const live = this.getTask?.(taskId);
    const workDir = this.config.workDir;
    const path =
      live?.absPath ?? (workDir ? findTaskFileById(this.config.root, workDir, taskId) : null);
    if (path && existsSync(path)) {
      try {
        const task = parseTask({
          content: readFileSync(path, "utf8"),
          absPath: path,
          root: this.config.root,
          defaultStatus: this.config.defaultStatus ?? "inbox",
          defaultAssignee: this.config.defaultAssignee ?? "unassigned",
        });
        if (task.status === "done") return true;
      } catch {
        /* fall through to the index below */
      }
    }
    return live?.status === "done";
  }

  /**
   * Record a close-out job failure, OR reconcile it away when it is moot.
   *
   * A failure is moot when the task is already `done`: the failing job is a
   * duplicate/stale enqueue against a task that already finished successfully
   * through an earlier job (#0289). That earlier close-out's cleanup deleted
   * the worktree/branch, which is exactly why a later redundant enqueue fails
   * (e.g. "worktree not found"). There is no gate failure here needing a
   * human's attention, and the failed job record would otherwise sit forever
   * with no path to resolution, so it is dropped instead.
   *
   * Returns the `{ ok, reason }` the caller should return: `ok: true` for a
   * reconciled (moot) failure so the pipeline treats it as a normal completion
   * and never surfaces it as an actionable error; `ok: false` for a genuine
   * failure, which is recorded as `failed` (and `onRecorded`, e.g. the merge-
   * conflict retry, runs) so the UI and status bar can surface it.
   */
  /**
   * Tear down the `repoos/integrate/<id>` candidate worktree + branch. Safe to
   * call whether or not the candidate exists. The candidate is a throwaway
   * scratch area rebuilt from scratch on the next run, so its branch is
   * force-deleted (git will not see it as merged after a failed job) and its
   * worktree removal is forced too — everything in a candidate is derived from
   * branches that still exist, so nothing human-authored is lost (#0512: a
   * candidate is the one place a forced removal is safe).
   *
   * Runs on EVERY terminal job outcome — success (`cleanup`), genuine failure,
   * and moot/reconciled — so a candidate never outlives its job. Without this,
   * every failed close-out leaked a worktree that inflated cold-boot `git
   * status` fan-out until someone ran gc.
   */
  private removeCandidate(taskId: string): void {
    const root = this.config.root;
    const branch = candidateBranchName(taskId);
    removeWorktree(root, branch, { force: true });
    deleteBranch(root, branch, { force: true });
    pruneWorktrees(root);
  }

  /**
   * Whether the user asked to stop this close-out (#0459). Read fresh from the
   * durable job record so a "Stop MTD" issued from an HTTP request is observed
   * by this already-running orchestrator at its next checkpoint.
   *
   * Ownership-aware (#0736): when this run owns an attempt generation and the
   * record now belongs to a DIFFERENT generation, the run has been superseded —
   * it reports "cancelled" so it aborts at the next checkpoint, but its abort
   * must not mutate the current job (guarded by `ownedAttempt` in every write
   * below). See {@link jobWasSuperseded} to distinguish the two.
   */
  private isCancelled(taskId: string): boolean {
    const job = this.coordinator.getJob(taskId);
    // A record we were running that has since vanished means our job is gone:
    // treat it as cancelled so the run stops. With no ownership claim
    // (`ownedAttempt` undefined — direct single-phase calls), a missing record
    // is not a cancellation, matching the pre-#0736 behaviour.
    if (!job) return this.ownedAttempt !== undefined;
    if (this.ownedAttempt !== undefined && jobAttempt(job) !== this.ownedAttempt) return true;
    return job.cancelled === true;
  }

  /**
   * Whether this run has lost ownership of the task's job to a newer attempt
   * (#0736) — the task was requeued after this run was cancelled. A superseded
   * run must stop WITHOUT touching the current job or the shared candidate.
   */
  private jobWasSuperseded(taskId: string): boolean {
    if (this.ownedAttempt === undefined) return false;
    const job = this.coordinator.getJob(taskId);
    if (!job) return false;
    return jobAttempt(job) !== this.ownedAttempt;
  }

  /**
   * Re-check the feature worktree against the handoff SHA (#0598). When the
   * job has no `handoffSha` (legacy tasks or a race before enqueue wrote it),
   * the check is skipped rather than blocking close-out.
   */
  private async assertHandoffWorktreeUnchanged(
    job: IntegrationJob,
  ): Promise<{ ok: true } | { ok: false; reason: string }> {
    const expectedSha = job.handoffSha;
    const branch = job.branch;
    if (!expectedSha || !branch) return { ok: true };
    const snap = readHandoffSnapshot(
      this.config.root,
      this.config.cacheDir ?? ".repoos",
      job.taskId,
    );
    const check = await verifyWorktreeHandoffIntegrity(this.config, branch, expectedSha, {
      handoffAt: snap?.at,
      taskId: job.taskId,
    });
    if (check.ok) return { ok: true };
    const reason =
      check.reason ??
      `${WORKTREE_CHANGED_AFTER_HANDOFF_PREFIX}: the feature worktree no longer matches the handoff snapshot`;
    return { ok: false, reason };
  }

  /**
   * Settle main's publish-time dirty set (#1020).
   *
   * Live tasks rewrite their own markdown on `main` continuously, so a
   * multi-minute gate routinely ends with `work/<other-id>-*.md` dirty. Those
   * files must not fail the publish: the merge leaves them untouched unless
   * the candidate itself changes them (task-scope drift, reset earlier), and
   * `untouchedDirty` below checkpoint-commits them. Re-read a bounded number
   * of times so live churn is INCLUDED rather than reported as a concurrent
   * blocker, and so a transient non-task file gets a short grace window before
   * it is named. A non-task path that persists is still a hard blocker.
   */
  private async settlePublishDirty(
    job: IntegrationJob,
    root: string,
    branch: string,
  ): Promise<{ ok: true; dirty: string[]; overwritten: string[] } | { ok: false; reason: string }> {
    const workDir = bookkeepingDirs(this.config).workDir;
    const readDirty = async (
      phase: string,
    ): Promise<{ ok: true; files: string[] } | { ok: false; reason: string }> => {
      try {
        return { ok: true, files: await mainDirtyFilesForCloseOut(root, this.config) };
      } catch (err) {
        if (err instanceof GitDirtyCheckError) {
          return {
            ok: false,
            reason: `could not verify main is clean ${phase} (${err.message}). The candidate was NOT merged; retry, or commit/stash main's working tree first.`,
          };
        }
        throw err;
      }
    };

    const initial = await readDirty("at publish time");
    if (!initial.ok) return initial;
    let dirty = initial.files;
    let overwritten =
      dirty.length > 0 ? await dirtyPathsOverwrittenByMerge(root, branch, dirty) : [];
    let blockingNew: string[] = [];

    for (let attempt = 0; attempt <= MAX_PUBLISH_DIRTY_RECHECKS; attempt++) {
      const latest = await readDirty("immediately before publish");
      if (!latest.ok) return latest;
      const newPaths = latest.files.filter((path) => !dirty.includes(path));
      const removed = dirty.filter((path) => !latest.files.includes(path));
      if (latest.files.includes(REPOOS_CONFIG_REL) && dirtyRepoosTomlUnparseable(root)) {
        return {
          ok: false,
          reason:
            "repoos.toml has uncommitted changes that do not parse at publish preparation; the candidate was NOT merged. Fix repoos.toml on main and retry.",
        };
      }
      // Only task markdown may join the set mid-preparation. Every other new
      // path is exactly the ambiguous/human-work case the old guard named.
      blockingNew = newPaths.filter((path) => {
        if (isTaskMarkdownBookkeepingPath(path, workDir)) return false;
        if (path === REPOOS_CONFIG_REL && !dirtyRepoosTomlUnparseable(root)) return false;
        return true;
      });
      if (blockingNew.length > 0) {
        if (attempt === MAX_PUBLISH_DIRTY_RECHECKS) break;
        this.logger?.integration(
          job.taskId,
          "warn",
          `main gained ${blockingNew.length} uncommitted non-task file${blockingNew.length === 1 ? "" : "s"} during publish preparation — rechecking (attempt ${attempt + 1}/${MAX_PUBLISH_DIRTY_RECHECKS})`,
          { paths: blockingNew },
        );
        await delay(PUBLISH_DIRTY_RECHECK_DELAY_MS * (attempt + 1));
        continue;
      }
      if (newPaths.length === 0 && removed.length === 0) break;
      dirty = latest.files;
      overwritten = dirty.length > 0 ? await dirtyPathsOverwrittenByMerge(root, branch, dirty) : [];
      if (newPaths.length > 0) {
        this.logger?.integration(
          job.taskId,
          "info",
          "live task bookkeeping changed on main during publish preparation — including it in the publish checkpoint",
          { paths: newPaths },
        );
      }
    }

    if (blockingNew.length > 0) {
      return {
        ok: false,
        reason: `main gained ${blockingNew.length} uncommitted file${blockingNew.length === 1 ? "" : "s"} during publish preparation: ${blockingNew.slice(0, 8).join(", ")}${blockingNew.length > 8 ? ", …" : ""}. The candidate was NOT merged; commit or stash those paths on main and retry.`,
      };
    }
    return { ok: true, dirty, overwritten };
  }

  /**
   * Absolute epoch-ms deadline for THIS close-out attempt (#0573):
   * `startedAt + closeOut.timeoutMs`, or `null` when the budget is disabled
   * (`timeoutMs = 0`) or the job has not left `queued` yet. `startedAt` is
   * read fresh from the durable job record, so retries, drift resyncs and the
   * single #0216 validate retry all count against ONE budget — the clock
   * never resets.
   */
  private pipelineDeadline(job: IntegrationJob): number | null {
    const fresh = this.coordinator.getJob(job.taskId);
    return closeOutDeadline(
      this.config,
      fresh?.startedAt ?? job.startedAt,
      fresh?.budgetMonotonicStartNs ?? job.budgetMonotonicStartNs,
    );
  }

  /** True when the close-out has spent its budget (#0573, monotonic #0679). */
  private pipelineTimedOut(job: IntegrationJob): boolean {
    const fresh = this.coordinator.getJob(job.taskId);
    const timeoutMs = closeOutTimeoutMs(this.config);
    if (!(timeoutMs > 0)) return false;
    const startNs = fresh?.budgetMonotonicStartNs ?? job.budgetMonotonicStartNs;
    if (startNs) {
      const elapsedMs = Number(process.hrtime.bigint() - BigInt(startNs)) / 1e6;
      return elapsedMs >= timeoutMs;
    }
    const deadline = this.pipelineDeadline(job);
    return deadline !== null && Date.now() >= deadline;
  }

  /**
   * Record a budget-exhausted close-out as a normal `failed` job (#0573).
   *
   * Uses the same machinery as every other gate failure — `failOrReconcile`
   * tears down the throwaway candidate and records `failed` + a stable,
   * grep-friendly `reason` — deliberately NOT the silent job removal a user
   * cancel uses: a timeout must show the inline error card and stay
   * retryable, while the task remains in `review` with its feature
   * branch/worktree untouched. Distinct from #0459 by construction: cancel
   * is always checked first everywhere below, so a stopped job never gets a
   * failure badge.
   */
  private async timeoutJob(job: IntegrationJob): Promise<{ ok: boolean; reason?: string }> {
    const timeoutMs = closeOutTimeoutMs(this.config);
    const reason = closeOutTimeoutReason(timeoutMs);
    this.logger?.integration(job.taskId, "error", "close-out hit its pipeline timeout", {
      reason,
      phase: job.phase,
      startedAt: job.startedAt,
      timeoutMs,
    });
    return await this.failOrReconcile(job, job.phase, reason);
  }

  /** The `{ ok: false, timedOut: true }` phase result for an expired budget (#0573). */
  private timeoutResult(): { ok: false; timedOut: true; reason: string } {
    return {
      ok: false,
      timedOut: true,
      reason: closeOutTimeoutReason(closeOutTimeoutMs(this.config)),
    };
  }

  /**
   * Abort a cancelled close-out cooperatively (#0459). Tears down the throwaway
   * `repoos/integrate/<id>` candidate and drops the job record so the task
   * leaves `inPipeline` and becomes actionable again. The task's own feature
   * branch/worktree is deliberately never touched: it is not merged, so the
   * work is intact and a fresh "Move to done" resumes from it.
   *
   * Never marks the task `done` and never records a `failed` job — a user
   * cancellation is not a failure, and a stale failure badge would be
   * misleading.
   *
   * Ownership-aware (#0736): if this run was superseded by a newer attempt, the
   * candidate and the job record now belong to that attempt; tearing them down
   * here would kill the live replacement run. Abort silently instead — the
   * replacement owns cleanup.
   */
  private cancelJob(job: IntegrationJob): { ok: boolean; reason?: string } {
    if (this.jobWasSuperseded(job.taskId)) {
      this.logger?.integration(
        job.taskId,
        "info",
        "cancelled attempt superseded by a newer close-out — releasing without touching the current job (#0736)",
      );
      return { ok: false, reason: CANCEL_REASON };
    }
    this.removeCandidate(job.taskId);
    this.clearResolutionProvenance(job.taskId);
    // If cancellation arrived after the publish merge landed, the stamp must be
    // reverted with it: `done` without a `release:success` marker is an
    // unfinished release (the same state a failed post-merge step leaves).
    this.revertPublishedTaskDoneStamp(job);
    this.coordinator.removeJob(job.taskId, this.ownedAttempt);
    this.logger?.integration(job.taskId, "info", "close-out cancelled by user (#0459)");
    return { ok: false, reason: CANCEL_REASON };
  }

  /**
   * Fail a job whose run kept crashing, through the normal failure path so the
   * candidate is torn down, the review lock restored and the task's review
   * status preserved (#1275 review). Throws when there is nothing to fail.
   */
  async failCrashed(taskId: string, reason: string): Promise<void> {
    const job = this.coordinator.getJob(taskId);
    if (!job || job.phase === "done" || job.phase === PHASE_FAILED) return;
    this.ownedAttempt = job.attempt ?? jobAttempt(job);
    await this.failOrReconcile(job, job.phase, reason);
    const after = this.coordinator.getJob(taskId);
    if (after && after.phase !== PHASE_FAILED && after.phase !== "done") {
      throw new Error("crashed close-out could not be failed");
    }
  }

  /**
   * Run `fn` while holding the publish locks that own the live main checkout
   * (#1275 review). With several close-outs in flight, any write to main outside
   * a lock can collide with another job's publish. Returns false (and runs
   * nothing) when the locks cannot be taken in time. Reentrancy-safe: it is only
   * called when this task does not already hold them.
   */
  private async withMainCheckout(
    taskId: string,
    fn: () => void | Promise<void>,
    waitMs = 90_000,
  ): Promise<boolean> {
    const deadline = Date.now() + waitMs;
    let haveRepo = !this.repoLock;
    let haveRoot = !this.rootLock;
    while (Date.now() < deadline) {
      if (!haveRepo && this.repoLock?.acquire(taskId)) haveRepo = true;
      if (haveRepo && !haveRoot && this.rootLock?.acquire(taskId, "close-out")) haveRoot = true;
      if (haveRepo && haveRoot) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (!(haveRepo && haveRoot)) {
      if (haveRepo) this.repoLock?.release(taskId);
      this.logger?.integration(
        taskId,
        "warn",
        "main checkout busy — bookkeeping write will be retried",
      );
      return false;
    }
    try {
      await fn();
      return true;
    } finally {
      if (this.rootLock) this.rootLock.release(taskId);
      if (this.repoLock) this.repoLock.release(taskId);
    }
  }

  private async failOrReconcile(
    job: IntegrationJob,
    failedPhase: JobPhase,
    reason: string | undefined,
    onRecorded?: () => void,
    gateReason = reason,
  ): Promise<{ ok: boolean; reason?: string }> {
    // Ownership guard (#0736): a superseded run's failure belongs to the old
    // attempt, whose record is gone. Never tear down the replacement's
    // candidate or overwrite its job with `failed`.
    if (this.jobWasSuperseded(job.taskId)) {
      this.logger?.integration(
        job.taskId,
        "info",
        "superseded attempt failed after a newer close-out started — not recording it (#0736)",
        { reason },
      );
      return { ok: false, reason };
    }
    // #0886: a failure AFTER the publish stamp (the merge landed but a later
    // guard/step failed) must not read `done` without a release marker — that
    // would make the check below drop the job as "moot" and hide the retry.
    this.revertPublishedTaskDoneStamp(job);
    this.removeCandidate(job.taskId);
    // #0692: a failed close-out abandons any in-flight resolution provenance.
    // The evidence it held described a resolution that never published; leaving
    // it would let a later attempt mistake it for a passed gate.
    this.clearResolutionProvenance(job.taskId);
    if (this.taskIsDone(job.taskId)) {
      this.logger?.integration(
        job.taskId,
        "info",
        "close-out failure is moot — task already done; dropping job",
        { reason },
      );
      this.coordinator.removeJob(job.taskId, this.ownedAttempt);
      return { ok: true };
    }
    const failureBranch = await resolveDefaultBranch(this.config.root);
    const failureHead = await runGit(
      this.config.root,
      ["rev-parse", `${failureBranch}^{commit}`],
      4000,
    );
    // Timeouts and environment failures stay retryable and leave the stored
    // signature alone, so one in between two gate failures does not hide them.
    const gateSignature =
      failedPhase === "validating" &&
      !isCloseOutEnvironmentFailure(gateReason ?? "") &&
      /^(?:repoos\s+)?(?:check|build) failed:/i.test(gateReason ?? "")
        ? repeatedGateFailureSignature(gateReason ?? "")
        : null;
    const repeatedGate =
      gateSignature !== null && this.coordinator.getJob(job.taskId)?.gateFailure === gateSignature;
    const recorded = this.coordinator.updateJob(
      job.taskId,
      {
        ...(gateSignature !== null ? { gateFailure: gateSignature } : {}),
        failureMainSha: failureHead.status === 0 ? failureHead.stdout.trim() : undefined,
        phase: PHASE_FAILED,
        failedPhase,
        reason,
      },
      this.ownedAttempt,
    );
    if (!recorded) return { ok: false, reason };
    const restoreReviewState = async (): Promise<void> => {
      const restored = await this.withMainCheckout(
        job.taskId,
        async () => {
          restoreWorktreeReviewLockAfterFailedCloseOut(
            this.config.root,
            this.config.cacheDir ?? ".repoos",
            job.taskId,
          );
          await preserveClosingTaskReviewStatusOnMain(this.config, job.taskId, this.getTask);
        },
        1_000,
      );
      if (!restored) {
        const timer = setTimeout(() => void restoreReviewState(), 5_000);
        timer.unref?.();
      }
    };
    await restoreReviewState();
    // A budget-exhausted close-out is recorded as a `failed` job (so it stays
    // retryable) but reported as a distinct `timedOut` outcome (#0640): the
    // bell's advice differs from a real gate failure.
    this.emitOutcome(
      job.taskId,
      reason?.startsWith(TIMEOUT_REASON_PREFIX) ? "timedOut" : "failed",
      reason ?? "",
      recorded?.failedAt ?? new Date().toISOString(),
    );
    // The same gate failing the same way twice is deterministic: it belongs to
    // the human. Never queue the repair handback, even if flagging has to be
    // retried, because the handback would restart the loop.
    if (repeatedGate)
      await this.flagRepeatedGate(job.taskId, reason ?? "", recorded.attempt, gateSignature);
    else onRecorded?.();
    return { ok: false, reason };
  }

  /** Retry transient bookkeeping failures, but never flag a superseded job. */
  private async flagRepeatedGate(
    taskId: string,
    reason: string,
    attempt: number | undefined,
    signature: string | null,
    retries = 0,
  ): Promise<void> {
    let written = false;
    let obsolete = false;
    try {
      written = await this.withMainCheckout(taskId, () => {
        const job = this.coordinator.getJob(taskId);
        const task = readTaskFromDisk(this.config, taskId);
        if (
          !job ||
          job.phase !== PHASE_FAILED ||
          job.attempt !== attempt ||
          job.gateFailure !== signature ||
          !task ||
          task.status !== "review"
        ) {
          obsolete = true;
          return;
        }
        patchTaskFile(this.config, task.absPath, {
          needsInput: true,
          needsInputReason: "closeout-repeated-gate-failure",
          needsInputDetail: `The close-out gate failed the same way twice: ${reason}. Fix this failure before retrying Move to done.`,
          note: "close-out stopped after the same gate failure occurred twice",
        });
      });
    } catch (err) {
      this.logger?.integration(taskId, "error", "could not flag repeated close-out gate failure", {
        error: (err as Error).message,
      });
    }
    if (!written && !obsolete && retries < 5) {
      const timer = setTimeout(
        () => void this.flagRepeatedGate(taskId, reason, attempt, signature, retries + 1),
        5_000,
      );
      timer.unref?.();
    } else if (!written && !obsolete) {
      this.logger?.integration(
        taskId,
        "error",
        "repeated close-out gate alert could not be saved after retries",
      );
    }
  }

  /**
   * Process the next job in the queue: validate and publish it.
   * Phases are atomic; a retry at any phase resumes from that phase.
   * May return early if the job transitions back to an earlier phase (e.g., on main drift).
   */
  async processNext(): Promise<{
    ok: boolean;
    reason?: string;
    requiresRetry?: boolean;
  }> {
    const job = this.coordinator.peekNext();
    if (!job) return { ok: true, reason: "queue empty" };

    return this.processJob(job);
  }

  /**
   * Run one specific job (#1275). The server runs several jobs at once, each
   * with its own orchestrator instance, because per-run state (the owned
   * attempt, the done-stamped tasks) lives on the instance. Publishing is still
   * ordered: a job that is not at the head of the queue parks in `publishing`
   * until its turn (see processJob).
   */
  async processTask(taskId: string): Promise<{ ok: boolean; reason?: string }> {
    const job = this.coordinator.getJob(taskId);
    if (!job || job.phase === "done" || job.phase === "failed") {
      return { ok: true, reason: "job not pending" };
    }
    return this.processJob(job);
  }

  /**
   * One processing run of the job's current attempt (#1276). Streams the run's
   * step, host and heartbeat to the attempt's progress log and job record, and
   * closes the log with the run's outcome. Observation only: it never changes
   * what the phases do.
   */
  private async processJob(job: IntegrationJob): Promise<{ ok: boolean; reason?: string }> {
    const attempt = job.attempt ?? jobAttempt(this.coordinator.getJob(job.taskId));
    const recorder = new CloseOutProgressRecorder({
      root: this.config.root,
      taskId: job.taskId,
      attempt,
      persist: (patch, patchAttempt) => {
        // A terminal record is final: a late heartbeat must not stamp a
        // `failed` or `done` job with a live step or a fresh timestamp (#1276).
        if (!progressWritable(this.coordinator.getJob(job.taskId)?.phase)) return false;
        return !!this.coordinator.updateJob(job.taskId, patch, patchAttempt);
      },
      onWriteError: (error) =>
        this.logger?.integration(job.taskId, "warn", "close-out progress write failed", {
          error: String(error),
        }),
      remoteRun: () =>
        this.remoteValidator?.activeRemoteRuns?.().find((run) => run.taskId === job.taskId),
      onChange: () => this.onAttemptProgress?.(job.taskId),
    });
    this.progress = recorder;
    recorder.start();
    let outcome = "stopped before finishing";
    try {
      const result = await this.runJobPhases(job);
      outcome = result.ok ? "published" : (result.reason ?? "failed");
      return result;
    } finally {
      recorder.stop(outcome);
      this.progress = undefined;
    }
  }

  /** Report the run's current step to its progress log and job record (#1276). */
  private reportStep(step: string, host: string | null = LOCAL_HOST): void {
    this.progress?.setStep(step, host);
  }

  /**
   * Report a remote run's place in the host pool (#1276): waiting for a slot
   * (no host yet) or holding one on a named host.
   */
  private reportSlot(slot: RemoteSlotState): void {
    const { step, host } = stepForSlotState(slot);
    this.reportStep(step, host);
  }

  /**
   * Start a new attempt for a retry inside this run (#1276): the job record and
   * the progress log both move to it, carrying the reason the previous attempt
   * failed. Returns `false` when this run no longer owns the job (#0736), in
   * which case the caller must stop without rerunning anything.
   */
  private beginRetryAttempt(job: IntegrationJob, reason: string): boolean {
    // No ownership claim (a direct single-phase call): there is no job generation
    // to advance, so the rerun proceeds as it always did (#0736).
    if (this.ownedAttempt === undefined) return true;
    const next = this.coordinator.advanceAttempt(job.taskId, this.ownedAttempt, reason);
    if (!next) return false;
    this.ownedAttempt = jobAttempt(next);
    this.progress?.beginAttempt(this.ownedAttempt, reason);
    this.onAttemptProgress?.(job.taskId);
    return true;
  }

  private async runJobPhases(job: IntegrationJob): Promise<{ ok: boolean; reason?: string }> {
    const root = this.config.root;

    // Pin the execution generation this run owns (#0736). Every coordinator
    // write below is scoped to it, so a late callback from a superseded
    // attempt is refused instead of mutating the task's newer job.
    this.ownedAttempt = job.attempt ?? jobAttempt(this.coordinator.getJob(job.taskId));
    // Whether this run resumes a job parked for its publish turn (#1275). Only
    // that wait is excluded from the budget; a publish reached in the same run
    // as its validation keeps the attempt's budget, so drift resyncs cannot
    // keep resetting it.
    const resumedFromTurnWait = job.phase === "publishing";

    this.logger?.integration(job.taskId, "info", `Processing job phase: ${job.phase}`, {
      taskId: job.taskId,
      phase: job.phase,
      attempt: this.ownedAttempt,
    });

    try {
      if (!isGitRepo(root)) {
        return { ok: false, reason: "not a git repository" };
      }

      // A job the user already stopped before this run began (#0459): drop the
      // throwaway candidate and the record without touching the task branch.
      if (job.cancelled || this.isCancelled(job.taskId)) {
        return this.cancelJob(job);
      }

      // The record may have been superseded between peek and here — a requeue
      // that created a new attempt while this one waited (#0736). Release
      // without touching the replacement.
      if (this.jobWasSuperseded(job.taskId)) {
        return { ok: false, reason: "close-out attempt superseded" };
      }

      // Budget check (#0573): a close-out that already spent its wall-clock
      // budget fails here — before any further work — with a retryable
      // `failed` job. `cleanup` is deliberately excluded: by then the publish
      // merge has landed, so the job must finish as `done`, never be failed
      // out from under a completed merge. `publishing` is excluded too: a job
      // parked for its publish turn (#1275) spent its wait in the queue, not
      // on work, and its budget restarts when the turn is granted below.
      if (job.phase !== "cleanup" && job.phase !== "publishing" && this.pipelineTimedOut(job)) {
        return this.timeoutJob(job);
      }

      // Transition from queued to syncing.
      if (job.phase === "queued") {
        const updated = this.coordinator.updateJob(
          job.taskId,
          {
            phase: "syncing",
            startedAt: new Date().toISOString(),
            budgetMonotonicStartNs: process.hrtime.bigint().toString(),
          },
          this.ownedAttempt,
        );
        if (!updated) return { ok: false, reason: "job disappeared or was superseded" };
        job = updated;
      }

      // Syncing phase: ensure the candidate worktree exists and is up to date with main.
      if (job.phase === "syncing") {
        this.reportStep(CLOSE_OUT_STEP.syncing);
        const syncRes = await this.syncCandidate(job);
        if (syncRes.cancelled) return this.cancelJob(job);
        if (syncRes.timedOut) return this.timeoutJob(job);
        if (!syncRes.ok) {
          this.logger?.integration(job.taskId, "error", "sync failed", {
            reason: syncRes.reason,
          });
          if (syncRes.conflict) {
            // A real conflict caught by the pre-flight (#0358): the candidate
            // worktree was never created, but the outcome is identical to one
            // found during `validating` — same reason format, same
            // non-retryable handling, same repair handoff. Recorded against
            // `validating` so nothing downstream can tell the timing moved.
            //
            // #0692: classify it first. An eligible conflict with a prior
            // review routes to the narrow resolution path instead of bouncing
            // the task to the engineer; anything else keeps the full handback.
            await this.noteResolutionEligibility(job, syncRes.reason!, job.baseMainSha);
            return this.failOrReconcile(job, "validating", syncRes.reason, () =>
              this.routeConflictRecovery(job, syncRes.reason!, job.baseMainSha ?? ""),
            );
          }
          return this.failOrReconcile(job, "syncing", syncRes.reason);
        }
        // Budget spent while syncing (#0573): fail before the gate starts.
        if (this.pipelineTimedOut(job)) return this.timeoutJob(job);
        const validating = this.coordinator.updateJob(
          job.taskId,
          { phase: "validating" },
          this.ownedAttempt,
        );
        if (!validating) {
          return { ok: false, reason: "close-out attempt superseded before validation" };
        }
        job = validating;
      }

      // Validating phase: run the full gate (build, check) on the candidate.
      //
      // The gate is retried once before the job is failed (#0216). A false
      // failure here is expensive — the branch is green, but the task is
      // stranded in review and the user cannot tell contention from a real
      // regression. The retry also classifies the failure, which is the part
      // that actually helps: a genuine defect reproduces with the SAME reason
      // (Node-version-dependent breakage did exactly this on #0205, failing
      // identically twice), whereas load-induced failures land on a different
      // test each run (#0211 failed on two unrelated tests). Two attempts is
      // the cap — this must never loop.
      if (job.phase === "validating") {
        let validateRes = await this.validateCandidate(job);
        if (validateRes.cancelled) return this.cancelJob(job);
        if (validateRes.timedOut) return this.timeoutJob(job);
        if (validateRes.resynced) {
          // Main advanced while the candidate was being validated: it was
          // discarded and the job reset to `syncing`. Return now so the next
          // processNext() re-runs the whole syncing → validating cycle —
          // including the feature-branch merge and detectDroppedMerge.
          // Promoting this now-empty candidate to `publishing` (the previous
          // behaviour) merged bare main into itself and marked the task done
          // with none of the branch's work integrated (#0399, same class as
          // #0306/#0307/#0309/#0312).
          return { ok: false, reason: validateRes.reason };
        }
        if (!validateRes.ok && validateRes.retryable === false) {
          // Deterministic by construction — a second run proves nothing and
          // costs the user another full gate cycle.
          this.logger?.integration(job.taskId, "error", "validation failed (non-retryable)", {
            reason: validateRes.reason,
          });
          // A named, real conflict (not the task's own bookkeeping file or a
          // generated path — those auto-resolve inside validateCandidate and
          // never reach here) is the one non-retryable failure with an
          // actionable fix: merge main into the FEATURE branch and resolve it
          // there. Give the engineer a shot at that automatically instead of
          // leaving the job sitting `failed` until a human notices (#0271
          // follow-up).
          const conflict = validateRes.reason?.startsWith("merge conflict in ");
          await this.noteResolutionEligibility(job, validateRes.reason ?? "", job.baseMainSha);
          return this.failOrReconcile(
            job,
            "validating",
            validateRes.reason,
            conflict
              ? () => this.routeConflictRecovery(job, validateRes.reason!, job.baseMainSha ?? "")
              : undefined,
          );
        }
        if (!validateRes.ok) {
          // The single #0216 retry spends the SAME budget (#0573): when the
          // clock is already gone, fail as a timeout instead of starting a
          // second full gate cycle the pipeline cannot afford.
          if (this.pipelineTimedOut(job)) return this.timeoutJob(job);
          const firstReason = validateRes.reason ?? "unknown";
          const firstChecks = validateRes.failedChecks;
          // The rerun is a new attempt that records why it runs (#1276).
          if (!this.beginRetryAttempt(job, firstReason)) return this.cancelJob(job);
          validateRes = await this.validateCandidate(job);
          if (validateRes.cancelled) return this.cancelJob(job);
          if (validateRes.timedOut) return this.timeoutJob(job);
          if (validateRes.resynced) {
            // Main advanced before the retry could run: identical to the first
            // call's drift branch — candidate discarded, job reset to
            // `syncing`. This MUST be checked before the retry-failure
            // classification below; otherwise the resync's `ok: false` is
            // reported as a genuine validation failure and the job is failed
            // with a misleading "main advanced … revalidating" reason instead
            // of being revalidated (#0399, one loop later).
            return { ok: false, reason: validateRes.reason };
          }
          if (!validateRes.ok) {
            const secondReason = validateRes.reason ?? "unknown";
            // Compare the FAILED-CHECK LISTS when the gate named them, not the
            // raw output tails (#0428): the durable log path in each reason
            // differs per attempt, so a tail comparison would call a
            // deterministic `check-fmt:check` failure "unrelated" and blame
            // machine load. Only fall back to the reason when no check list is
            // available (a non-gate failure).
            const firstSig = checkFailureSignature(firstChecks, firstReason);
            const secondSig = checkFailureSignature(validateRes.failedChecks, secondReason);
            const envFailure =
              isCloseOutEnvironmentFailure(firstReason) &&
              isCloseOutEnvironmentFailure(secondReason);
            const reason = envFailure
              ? `${secondReason} — this looks like a stale or incomplete dependency install in the primary checkout, not a regression in the branch. Refresh the install in main and retry Move to done.`
              : firstSig === secondSig
                ? `${secondReason} — reproduced identically on retry, so this is a real failure in the branch, not machine load`
                : `${secondReason} — NOTE: the first attempt failed differently (${firstReason}). Two unrelated failures point at machine load or infrastructure rather than a regression in this branch; check for stray serve processes and retry.`;
            const gateHandback =
              !envFailure &&
              firstSig === secondSig &&
              /^(?:repoos\s+)?(?:check|build) failed:/i.test(secondReason);
            return this.failOrReconcile(
              job,
              "validating",
              reason,
              gateHandback ? () => this.onCloseOutGateFailure?.(job.taskId, reason) : undefined,
              secondReason,
            );
          }
        }
        // A green gate breaks the sequence even if a later step fails.
        if (
          !this.coordinator.updateJob(job.taskId, { gateFailure: undefined }, this.ownedAttempt)
        ) {
          return { ok: false, reason: "close-out attempt superseded after validation" };
        }
        // Gate green — but never promote past an exhausted budget (#0573):
        // fail here while main is still untouched.
        if (this.pipelineTimedOut(job)) return this.timeoutJob(job);
        if (validateRes.gateDurationMs && validateRes.gateDurationMs > 0) {
          const gateMs = validateRes.gateDurationMs;
          recordCloseOutGateTimingStats(this.config.root, this.config.cacheDir, gateMs);
          const absPath =
            this.getTask?.(job.taskId)?.absPath ??
            findTaskFileById(root, this.config.workDir, job.taskId);
          if (absPath) {
            // The bookkeeping commit writes to main: take the publish locks so it
            // cannot collide with another job's publish (#1275 review). Visibility
            // only, so a short wait is enough.
            await this.withMainCheckout(
              job.taskId,
              () => recordTaskCloseOutGateDuration(this.config, absPath, gateMs),
              15_000,
            );
          }
        }
        const promoted = this.coordinator.updateJob(
          job.taskId,
          {
            phase: "publishing",
            candidateSha: validateRes.candidateSha,
            parkedAtNs: process.hrtime.bigint().toString(),
          },
          this.ownedAttempt,
        );
        if (!promoted) {
          return { ok: false, reason: "close-out attempt superseded before publish" };
        }
        job = promoted;
      }

      // Publishing phase: merge candidate to live main, holding the repo lock.
      if (job.phase === "publishing") {
        // Publish order (#1275): only the head of the queue merges. A job that
        // finished validating ahead of an earlier one stays parked here, with
        // its candidate intact, and the server re-runs it when the head's run
        // ends. Nothing is written, so the job's phase and attempt are unchanged.
        // A parked job the user stopped tears down now, not when the head ends:
        // its candidate is throwaway and nothing has merged (#1275 review).
        if (job.cancelled || this.isCancelled(job.taskId)) {
          return this.cancelJob(job);
        }
        if (!hasPublishTurn(this.coordinator.allJobs(), job.taskId)) {
          this.logger?.integration(job.taskId, "info", "validated — waiting for publish turn", {
            headTaskId: publishTurnTaskId(this.coordinator.allJobs()),
          });
          return { ok: true, reason: "awaiting publish turn" };
        }
        // Queue wait never counts against the close-out budget (#1275). Only the
        // wait is excluded: the budget anchor moves forward by the time spent
        // parked, so the time already spent validating still counts and a job
        // cannot exceed the configured ceiling by parking (#1275 review).
        if (resumedFromTurnWait) {
          const anchorNs =
            this.coordinator.getJob(job.taskId)?.budgetMonotonicStartNs ??
            job.budgetMonotonicStartNs;
          const shifted = shiftBudgetAnchorPastWait(
            anchorNs,
            this.coordinator.getJob(job.taskId)?.parkedAtNs ?? job.parkedAtNs,
            process.hrtime.bigint(),
          );
          // Clear the mark whether or not it shifted, so it is used once.
          {
            const turn = this.coordinator.updateJob(
              job.taskId,
              shifted
                ? { budgetMonotonicStartNs: shifted, parkedAtNs: null }
                : { parkedAtNs: null },
              this.ownedAttempt,
            );
            if (!turn) return { ok: false, reason: "close-out attempt superseded before publish" };
            job = turn;
          }
        }
        this.reportStep(CLOSE_OUT_STEP.publishing);
        const pubRes = await this.publishCandidate(job);
        if (pubRes.cancelled) return this.cancelJob(job);
        if (pubRes.timedOut) return this.timeoutJob(job);
        if (!pubRes.ok) {
          // Check if the job phase was changed by publishCandidate() (e.g., drift handling).
          // If it was moved back to "syncing" for retry, don't overwrite it to "failed".
          const currentJob = this.coordinator.getJob(job.taskId);
          if (currentJob && currentJob.phase === "syncing") {
            // Drift detected and handled - will retry on next processNext() call
            this.logger?.integration(
              job.taskId,
              "info",
              "main drifted during publish — resyncing",
              {
                reason: pubRes.reason,
              },
            );
            return pubRes;
          }
          this.logger?.integration(job.taskId, "error", "publish failed", {
            reason: pubRes.reason,
          });
          return this.failOrReconcile(job, "publishing", pubRes.reason);
        }
        const afterPublish = this.coordinator.updateJob(
          job.taskId,
          { phase: "cleanup" },
          this.ownedAttempt,
        );
        if (!afterPublish) {
          return { ok: false, reason: "close-out attempt superseded after publish" };
        }
        job = afterPublish;
      }

      // Cleanup phase: remove candidate worktree, delete candidate branch, remove task worktree.
      if (job.phase === "cleanup") {
        this.reportStep(CLOSE_OUT_STEP.cleanup);
        const cleanRes = await this.cleanup(job);
        if (!cleanRes.ok) {
          // Log but don't fail: the merge succeeded, so task is done even if cleanup is messy.
          this.logger?.integration(job.taskId, "warn", "cleanup warning", {
            reason: cleanRes.reason,
          });
          console.warn(`Cleanup warning for task ${job.taskId}: ${cleanRes.reason}`);
        }
        const done = this.coordinator.updateJob(job.taskId, { phase: "done" }, this.ownedAttempt);
        if (!done) {
          return { ok: false, reason: "close-out attempt superseded during cleanup" };
        }
        job = done;
        // The one success path: the merge landed and cleanup ran. Record the
        // durable outcome the notices bell shows (#0640).
        this.emitOutcome(job.taskId, "succeeded", "", new Date().toISOString());
        this.logger?.integration(job.taskId, "info", "close-out complete — published to main");
      }

      return { ok: true };
    } catch (err) {
      const reason = err instanceof Error ? err.message : "unknown error";
      this.logger?.integration(job.taskId, "error", "orchestrator error", {
        reason,
      });
      return this.failOrReconcile(job, job.phase ?? "unknown", `orchestrator error: ${reason}`);
    }
  }

  /**
   * Cheap, non-destructive pre-flight (#0358): would merging the task's feature
   * branch into current main hit a REAL (non-auto-resolvable) conflict?
   *
   * Runs BEFORE any candidate worktree exists, in the feature branch's own
   * worktree (`worktreePathForBranch`, already checked out and cheap to use)
   * against the CURRENT main SHA, reusing `mergeBranch`'s dry-run mode so the
   * classification is literally the real merge's — never a second, drifting
   * definition of "a real conflict". Returns the conflict reason in the exact
   * format `validateCandidate` uses, or `null` when there is no real conflict.
   *
   * Fail-open by construction: a missing feature worktree, any git error, or a
   * dry-run that cannot run cleanly all return `null`, so the caller falls
   * through to the existing sync/validate flow rather than blocking on a broken
   * optimization.
   */
  private async preflightConflict(
    job: IntegrationJob,
    baseMainSha: string,
  ): Promise<string | null> {
    const root = this.config.root;
    const featureBranch = job.branch ?? job.taskId;

    // No worktree to run against: let the normal flow report the real failure
    // ("feature branch … worktree not found") rather than guessing here.
    const featureWtPath = await getGitWorker(root).worktreePath(featureBranch);
    if (!featureWtPath) return null;

    const task = this.getTask?.(job.taskId);
    const autoResolve = task ? [relative(root, task.absPath)] : [];
    // Same semantics as `validateCandidate`: unrelated bookkeeping files
    // (other tasks' under work/, inputs/, stories/) keep main's side,
    // everything else in `autoResolve` takes the branch's side. Only the
    // real-conflict classification is needed here, so the direction is moot.
    const autoResolveOurs = bookkeepingKeepOursPrefixes(this.config);

    let preflight: MergeBranchResult;
    try {
      preflight = await mergeBranch(featureWtPath, baseMainSha, {
        autoResolve,
        autoResolveOurs,
        dryRun: true,
      });
    } catch (err) {
      this.logger?.integration(
        job.taskId,
        "warn",
        "pre-flight conflict check failed — falling through to the normal sync/validate flow",
        { reason: err instanceof Error ? err.message : String(err) },
      );
      return null;
    }

    if (preflight.merged || preflight.conflicts.length === 0) return null;
    return (
      `merge conflict in ${preflight.conflicts.join(", ")} — resolve it in ` +
      `the feature branch's own worktree (merge main into the branch), then retry`
    );
  }

  /**
   * Decide whether a REAL conflict (already classified non-auto-resolvable by
   * the merge itself) is eligible for the narrow resolution path (#0692), and
   * record its provenance when it is.
   *
   * Eligibility is deliberately conservative. It requires BOTH:
   *   - a prior successful feature review for this task (`review_passes`), so
   *     there is an approval to preserve rather than a cycle to skip; and
   *   - a conflict set the classifier can PROVE safe from the real merge stage
   *     (pure, disjoint insertions; generated output; a lockfile; the task's
   *     own bookkeeping file).
   *
   * Anything else — no prior review, an edit rather than an append, an
   * unclassifiable path, a git error — returns `eligible: false` and the caller
   * runs the existing full engineering/review handback unchanged. Never throws:
   * a failure to classify is the safe outcome (`full-handoff-required`).
   */
  private async classifyResolutionEligibility(
    job: IntegrationJob,
    baseMainSha: string,
    conflictPaths: string[],
  ): Promise<ConflictResolutionVerdict> {
    const task = this.getTask?.(job.taskId);
    // Prior feature approval: at least one recorded review pass whose verdict
    // reads as an approval. Without one there is no shortcut to take.
    let hasPriorFeatureApproval = false;
    try {
      const passes = listReviewPasses(this.config, job.taskId);
      hasPriorFeatureApproval = passes.some((p) => p.state === "ok" && p.verdict === "good to go");
    } catch {
      hasPriorFeatureApproval = false;
    }

    const verdict = await classifyConflictForTask(this.config.root, job.branch ?? job.taskId, {
      hasPriorFeatureApproval,
      ownTaskFile: task ? relative(this.config.root, task.absPath) : null,
      generatedPrefixes: bookkeepingDirPrefixes(this.config),
    });
    const eligible = verdict.eligible ? verdict : undefined;
    if (eligible) {
      try {
        createResolutionProvenanceStore(this.config.root, this.config.cacheDir).begin({
          taskId: job.taskId,
          // The reviewed feature commit IS the handoff SHA when known; its
          // absence means no immutable approval to bind to, so use the
          // branch's current commit as the best available evidence.
          approvedFeatureSha: job.handoffSha ?? job.branchSha ?? "",
          mainBaseSha: baseMainSha,
          conflictPaths,
          resolutionClasses: eligible.classes,
        });
      } catch {
        /* recording is best-effort; the verdict still stands */
      }
    }
    return verdict;
  }

  /**
   * Route a REAL conflict to the right recovery: the narrow resolution path
   * when the classifier proves it eligible and a prior review exists (#0692),
   * otherwise the existing full engineering/review handback. Both callbacks
   * are observations — the job is already recorded `failed`, exactly as before,
   * so a missing/erroring callback can never change the outcome.
   */
  private routeConflictRecovery(job: IntegrationJob, reason: string, baseMainSha: string): void {
    const conflictPaths = parseConflictPathsFromReason(reason);
    const verdict = this.pendingResolutionVerdict;
    // `classifyResolutionEligibility` is async; we are inside a synchronous
    // failOrReconcile `onRecorded` callback, so enter the resolution path only
    // when a classification has already been computed for this conflict.
    if (
      this.onResolutionEligible &&
      verdict?.verdict.eligible &&
      conflictPaths.length > 0 &&
      verdict.appliesTo === conflictPaths.join(", ")
    ) {
      this.onResolutionEligible(job.taskId, reason, verdict.verdict);
      return;
    }
    this.onMergeConflict?.(job.taskId, reason);
  }

  /**
   * Classification computed for the current conflict before the job was
   * recorded failed. Set by `noteResolutionEligibility`, read by
   * `routeConflictRecovery` (which runs inside a synchronous callback).
   */
  private pendingResolutionVerdict:
    | { verdict: ConflictResolutionVerdict; appliesTo: string }
    | undefined;

  /**
   * Classify the current conflict ahead of `failOrReconcile` and remember the
   * result so the synchronous `onRecorded` callback can route on it. Never
   * throws; a classification failure simply leaves `pendingResolutionVerdict`
   * unset and the full handback runs.
   */
  /**
   * When pre-flight sees a real conflict, only defer the sync failure when the
   * narrow path is enabled AND merge-tree agrees with the dry-run paths — same
   * classification `validateCandidate` will use when it merges in the candidate.
   */
  private async shouldDeferPreflightConflictFailure(
    job: IntegrationJob,
    baseMainSha: string,
    preflightReason: string,
  ): Promise<boolean> {
    if (!this.onResolutionEligible) return false;
    const preflightPaths = parseConflictPathsFromReason(preflightReason);
    if (preflightPaths.length === 0) return false;
    try {
      const verdict = await this.classifyResolutionEligibility(job, baseMainSha, preflightPaths);
      if (!verdict.eligible) return false;
      const task = this.getTask?.(job.taskId);
      const analysis = await analyzeConflictForResolution(
        this.config.root,
        job.branch ?? job.taskId,
        {
          ownTaskFile: task ? relative(this.config.root, task.absPath) : null,
          generatedPrefixes: bookkeepingDirPrefixes(this.config),
        },
      );
      if (!analysis.ok) return false;
      const mergeTreePaths = [...new Set(analysis.files.map((f) => f.path))].sort();
      const sortedPreflight = [...preflightPaths].sort();
      if (mergeTreePaths.join(",") !== sortedPreflight.join(",")) {
        this.logger?.integration(
          job.taskId,
          "warn",
          "pre-flight conflict paths differ from merge-tree — not deferring pre-flight failure",
          { preflight: sortedPreflight, mergeTree: mergeTreePaths },
        );
        return false;
      }
      return true;
    } catch {
      return false;
    }
  }

  private async noteResolutionEligibility(
    job: IntegrationJob,
    reason: string,
    baseMainSha: string | null,
  ): Promise<void> {
    this.pendingResolutionVerdict = undefined;
    if (!this.onResolutionEligible) return;
    const paths = parseConflictPathsFromReason(reason);
    if (paths.length === 0) return;
    try {
      const verdict = await this.classifyResolutionEligibility(job, baseMainSha ?? "", paths);
      if (verdict.eligible) {
        this.pendingResolutionVerdict = { verdict, appliesTo: paths.join(", ") };
      }
    } catch {
      this.pendingResolutionVerdict = undefined;
    }
  }

  private async applyUnionResolution(
    taskId: string,
    wtPath: string,
    featureBranch: string,
    conflictPaths: string[],
  ): Promise<{ ok: boolean; strategy?: "task-file-main" | "union" | "mixed" }> {
    // Re-run the merge without auto-resolve side effects so the conflicted
    // state is on disk for us to resolve; `mergeBranch` aborted the first one.
    const merge = await runGit(wtPath, ["merge", "--no-commit", "--no-ff", featureBranch], 60_000);
    if (merge.status === 0) {
      // Fast-forward or already-merged: nothing to resolve.
      return { ok: true };
    }
    const conflicted = (
      await runGit(wtPath, ["diff", "--name-only", "--diff-filter=U"], 10_000)
    ).stdout
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);

    const task = this.getTask?.(taskId);
    const ownTaskFile = task ? relative(this.config.root, task.absPath) : null;
    // The closing task's own `work/<id>-*.md` is bookkeeping, not code: its
    // resolution is main's copy (the server-written record), never a union of
    // two activity logs. Everything else the classifier approved is resolved by
    // union. `autoResolve`/`autoResolveOurs` mirror the normal merge so routine
    // bookkeeping conflicts `mergeBranch` would have handled are handled here
    // too, in the same direction.
    const autoResolve = ownTaskFile ? [ownTaskFile] : [];
    const autoResolveOurs = [`${this.config.workDir}/`];
    const matchesRule = (p: string, rules: string[]): boolean =>
      rules.some((r) => p === r || p.startsWith(r.endsWith("/") ? r : r + "/"));
    const approved = new Set(conflictPaths);
    let resolvedTaskFile = false;
    let resolvedByUnion = false;
    const remaining: string[] = [];
    for (const p of conflicted) {
      // The closing task's own file: take main's side, always. This is the
      // #0754 fix — a task-file-only conflict previously fell through to the
      // union path, which could not resolve an edit, and the `remaining.length
      // === 0` guard aborted the whole resolution even though the file was
      // already staged. Prefer the pure resolver (main's side of every region),
      // and fall back to git's `--ours` for the shapes it refuses — a
      // modify/delete or a binary task file.
      if (ownTaskFile !== null && p === ownTaskFile) {
        let resolvedOk = false;
        try {
          const content = readFileSync(join(wtPath, p), "utf8");
          const taskRes = resolveTaskFileByTakingMain(content);
          if (taskRes.ok) {
            writeFileSync(join(wtPath, p), taskRes.content);
            resolvedOk = true;
          }
        } catch {
          resolvedOk = false;
        }
        if (!resolvedOk) {
          const checkout = await runGit(wtPath, ["checkout", "--ours", "--", p], 10_000);
          resolvedOk = checkout.status === 0;
        }
        if (!resolvedOk) {
          await runGit(wtPath, ["merge", "--abort"], 10_000);
          return { ok: false };
        }
        await runGit(wtPath, ["add", "--", p], 10_000);
        resolvedTaskFile = true;
        continue;
      }
      const ours = matchesRule(p, autoResolveOurs);
      const theirs = matchesRule(p, autoResolve);
      if (!ours && !theirs) {
        remaining.push(p);
        continue;
      }
      // Ambiguous only if the classifier ALSO claims it — then the union path
      // owns it; otherwise take the bookkeeping side the normal merge would.
      if (approved.has(p) && !ours) {
        remaining.push(p);
        continue;
      }
      const side = theirs ? "--theirs" : "--ours";
      const resolved = await runGit(wtPath, ["checkout", side, "--", p], 10_000);
      if (resolved.status !== 0) {
        await runGit(wtPath, ["merge", "--abort"], 10_000);
        return { ok: false };
      }
      await runGit(wtPath, ["add", "--", p], 10_000);
    }

    // What remains must be exactly what the classifier approved — no extra file
    // may be resolved by this narrow path. A set that resolved ONLY the task
    // file is complete (there is nothing left to union), so it must not be
    // rejected for an empty `remaining`.
    if (remaining.some((p) => !approved.has(p))) {
      await runGit(wtPath, ["merge", "--abort"], 10_000);
      return { ok: false };
    }
    if (remaining.length === 0 && !resolvedTaskFile) {
      // Nothing was approved and nothing was resolved: this is not a conflict
      // set the narrow path understands. Refuse rather than commit an
      // unresolved merge.
      await runGit(wtPath, ["merge", "--abort"], 10_000);
      return { ok: false };
    }

    for (const file of remaining) {
      let content: string;
      try {
        content = readFileSync(join(wtPath, file), "utf8");
      } catch {
        await runGit(wtPath, ["merge", "--abort"], 10_000);
        return { ok: false };
      }
      const union = resolveConflictByUnion(content);
      if (!union.ok) {
        await runGit(wtPath, ["merge", "--abort"], 10_000);
        return { ok: false };
      }
      writeFileSync(join(wtPath, file), union.content);
      resolvedByUnion = true;
    }
    const add = await runGit(wtPath, ["add", "-A", "--", ...remaining], 10_000);
    if (add.status !== 0) {
      await runGit(wtPath, ["merge", "--abort"], 10_000);
      return { ok: false };
    }
    // A conflict marker that survived would make the later marker scan fail the
    // candidate anyway; fail here with a clean abort instead.
    for (const file of remaining) {
      try {
        if (/^<{7}$|^={7}$|^>{7}$/m.test(readFileSync(join(wtPath, file), "utf8"))) {
          await runGit(wtPath, ["merge", "--abort"], 10_000);
          return { ok: false };
        }
      } catch {
        await runGit(wtPath, ["merge", "--abort"], 10_000);
        return { ok: false };
      }
    }
    // A bare `--no-edit` is required here: this runs while the merge is in
    // progress, and git refuses a pathspec commit then ("cannot do a partial
    // commit during a merge"). The scoped `add -A -- ...remaining` above keeps a
    // sibling out of the *conflicted* paths, but a sibling staged after the
    // merge started (a concurrent board write, `bun install`) still sits in the
    // index and a bare merge commit would publish it (#1076). Unstage foreign
    // bookkeeping first, as the lockfile-conflict path does.
    const foreignStaged = await stagedForeignBookkeepingPaths(wtPath, {
      ...workFileFilter(this.config),
      taskId,
    });
    if (foreignStaged.length > 0) {
      const unstage = await runGit(
        wtPath,
        ["reset", "--quiet", "HEAD", "--", ...foreignStaged],
        10_000,
      );
      if (unstage.status !== 0) {
        await runGit(wtPath, ["merge", "--abort"], 10_000);
        return { ok: false };
      }
    }
    const commit = await runGit(
      wtPath,
      ["commit", "--no-edit", "-m", "chore: resolve integration conflict by union (#0692)"],
      15_000,
    );
    if (commit.status !== 0) {
      await runGit(wtPath, ["merge", "--abort"], 10_000);
      return { ok: false };
    }
    notifyGitMutation(wtPath, "merge");
    // Record the resolution commit/tree for the provenance trail.
    try {
      const sha = (await runGit(wtPath, ["rev-parse", "HEAD"], 4_000)).stdout.trim();
      const tree = (await runGit(wtPath, ["rev-parse", "HEAD^{tree}"], 4_000)).stdout.trim();
      createResolutionProvenanceStore(this.config.root, this.config.cacheDir).update(taskId, {
        resolutionCommit: sha,
        resolutionTree: tree,
      });
    } catch {
      /* provenance is best-effort */
    }
    return {
      ok: true,
      strategy:
        resolvedTaskFile && resolvedByUnion
          ? "mixed"
          : resolvedTaskFile
            ? "task-file-main"
            : "union",
    };
  }

  /**
   * Record a resolution-only review after union resolution — separate from the
   * combined gate, which runs later on the same tree (acceptance criteria 1/4).
   */
  private async recordResolutionDeltaReview(
    taskId: string,
    wtPath: string,
    conflictPaths: string[],
  ): Promise<{ ok: boolean }> {
    for (const file of conflictPaths) {
      let content: string;
      try {
        content = readFileSync(join(wtPath, file), "utf8");
      } catch {
        return { ok: false };
      }
      if (/^<{7}$|^={7}$|^>{7}$/m.test(content)) return { ok: false };
    }
    const commit = (await runGit(wtPath, ["rev-parse", "HEAD"], 4_000)).stdout.trim();
    if (!commit) return { ok: false };
    try {
      const updated = createResolutionProvenanceStore(
        this.config.root,
        this.config.cacheDir,
      ).update(taskId, {
        resolutionReview: {
          reviewer: "resolution-delta",
          verdict: "pass",
          reviewedCommit: commit,
          at: new Date().toISOString(),
          summary:
            "resolution delta verified: proven-safe union with no remaining conflict markers",
        },
      });
      return { ok: updated !== null };
    } catch {
      return { ok: false };
    }
  }

  private async assertResolvedTreeUnchanged(
    job: IntegrationJob,
    candidateWtPath: string,
  ): Promise<{ ok: true } | { ok: false; reason: string }> {
    let provenance;
    try {
      provenance = createResolutionProvenanceStore(this.config.root, this.config.cacheDir).get(
        job.taskId,
      );
    } catch {
      return { ok: true };
    }
    // No resolution in play: the ordinary publish path is unchanged.
    if (!provenance || provenance.gate.result !== "pass" || !provenance.gate.validatedTree) {
      return { ok: true };
    }
    const treeRes = await runGit(candidateWtPath, ["rev-parse", "HEAD^{tree}"], 4_000);
    if (treeRes.status !== 0) {
      return { ok: false, reason: "could not verify the resolved candidate tree before publish" };
    }
    const candidateTree = treeRes.stdout.trim();
    const root = this.config.root;
    const mainBranch = await resolveDefaultBranch(root);
    const currentMainRes = await runGit(root, ["rev-parse", `${mainBranch}^{commit}`], 4_000);
    const currentMainSha =
      currentMainRes.status === 0 ? currentMainRes.stdout.trim() : (job.baseMainSha ?? "");
    const mainAdvanceIsBookkeepingOnly =
      job.baseMainSha && currentMainSha && job.baseMainSha !== currentMainSha
        ? await mainDriftIsBookkeepingOnly({
            root,
            baseMainSha: job.baseMainSha,
            currentMainSha,
            dirs: this.config,
          })
        : true;
    const featureBranch = job.branch ?? job.taskId;
    const featureWt = await getGitWorker(root).worktreePath(featureBranch);
    let worktreeDirty = false;
    if (featureWt) {
      const por = await runGit(featureWt, ["status", "--porcelain"], 5_000);
      worktreeDirty = por.status === 0 && por.stdout.trim().length > 0;
    }
    const resume = canResumeAuthorizedCloseOut({
      provenance,
      authorized: true,
      validatedTree: provenance.gate.validatedTree,
      candidateTree,
      currentMainSha,
      validatedMainBaseSha: provenance.mainBaseSha,
      mainAdvanceIsBookkeepingOnly,
      worktreeDirty,
      cancelled: this.isCancelled(job.taskId),
    });
    if (!resume.ok) {
      return {
        ok: false,
        reason:
          `refusing to publish resolved candidate (${resume.reason}): ${resume.detail}. ` +
          "Re-run Move to done so the resolution, its review, and its gate are rederived.",
      };
    }
    return { ok: true };
  }

  private async syncCandidate(job: IntegrationJob): Promise<{
    ok: boolean;
    reason?: string;
    candidateSha?: string;
    conflict?: boolean;
    cancelled?: boolean;
    /** Pipeline budget spent before any work ran (#0573). */
    timedOut?: boolean;
  }> {
    this.onProgress?.("sync");
    const root = this.config.root;
    const branch = candidateBranchName(job.taskId);

    // Stop MTD (#0459) can land between a queued job and this phase.
    if (this.isCancelled(job.taskId)) {
      return { ok: false, cancelled: true, reason: CANCEL_REASON };
    }
    // Pipeline budget already spent (#0573) — abort before touching git.
    if (this.pipelineTimedOut(job)) {
      return this.timeoutResult();
    }

    const handoffGuard = await this.assertHandoffWorktreeUnchanged(job);
    if (!handoffGuard.ok) {
      return { ok: false, reason: handoffGuard.reason };
    }

    // Resolve the repository's actual default branch
    const mainBranch = await resolveDefaultBranch(root);

    const taskRecord = this.getTask?.(job.taskId);
    const featureBranch = job.branch ?? job.taskId;
    const featureWtForToml = await getGitWorker(root).worktreePath(featureBranch);
    if (taskRecord && featureWtForToml) {
      const tomlGuard = await guardStrayRepoosTomlOnTaskBranch(
        featureWtForToml,
        mainBranch,
        taskRecord,
      );
      if (!tomlGuard.ok) {
        return { ok: false, reason: tomlGuard.detail };
      }
    }

    // Record main SHA at validation start.
    const mainShaRes = await runGit(root, ["rev-parse", `${mainBranch}^{commit}`], 4000);
    if (mainShaRes.status !== 0) {
      return {
        ok: false,
        reason: formatMainShaFailureReason(root, mainBranch, mainShaRes),
      };
    }
    const baseMainSha = mainShaRes.stdout.trim();

    this.coordinator.updateJob(job.taskId, { baseMainSha }, this.ownedAttempt);

    // Pre-flight (#0358): a real, non-auto-resolvable conflict against current
    // main is fully knowable from cheap git plumbing, so detect it BEFORE the
    // candidate worktree is created and route straight to the conflict-repair
    // handoff the validating phase already uses. This job then never pays for
    // a candidate worktree (or a doomed merge) just to rediscover a conflict
    // that was predictable in advance. Any failure of the check itself is
    // fail-open — fall through to the normal sync/validate flow unchanged.
    const preflightReason = await this.preflightConflict(job, baseMainSha);
    if (preflightReason) {
      // #0692: an eligible pre-flight conflict must reach `validateCandidate`,
      // where `applyUnionResolution` runs in the isolated candidate. Failing
      // sync here only logged/SSE'd via `onResolutionEligible` and never
      // resolved — a dead end on every retry.
      const deferFailure = await this.shouldDeferPreflightConflictFailure(
        job,
        baseMainSha,
        preflightReason,
      );
      if (!deferFailure) {
        return { ok: false, conflict: true, reason: preflightReason };
      }
      this.logger?.integration(
        job.taskId,
        "info",
        "pre-flight conflict eligible for narrow resolution — continuing to candidate merge (#0692)",
        { reason: preflightReason },
      );
    }

    // Ensure candidate worktree exists and is on main.
    const wtRes = ensureWorktree(root, branch, `candidate-${job.taskId}`);
    if (!wtRes.ok) {
      return {
        ok: false,
        reason: `could not create candidate worktree: ${wtRes.reason}`,
      };
    }

    // A fresh candidate worktree has no dependencies, and the gate below runs a
    // full `bun run build` + check. Reuse the main checkout's node_modules via
    // a symlink instead of a slow cold install unless the project opted into
    // per-candidate installs (#0674). Fail-soft so a missing install surfaces
    // as a build/check error rather than a misleading sync failure.
    if (resolveCloseOutCandidateMode(this.config) === "symlink-main") {
      this.symlinkMainNodeModulesIntoCandidate(wtRes.path, root);
    }

    // Reset candidate to main so it's a clean base for the merge.
    const resetRes = await runGit(wtRes.path, ["reset", "--hard", mainBranch], 30_000);
    if (resetRes.status !== 0) {
      return {
        ok: false,
        reason: `could not reset candidate to main: ${resetRes.stderr}`,
      };
    }

    // Validate and record the feature branch SHA.
    const taskBranch = job.branch ?? job.taskId;
    const taskWtPath = await getGitWorker(root).worktreePath(taskBranch);
    let branchSha: string | null = null;
    if (taskWtPath) {
      const branchShaRes = await runGit(taskWtPath, ["rev-parse", "HEAD"], 4000);
      if (branchShaRes.status === 0) branchSha = branchShaRes.stdout.trim();
    } else if (this.getTask?.(job.taskId)?.hotfix) {
      // A branch-mode hotfix's branch normally lives in the MAIN checkout. After
      // a failed publish left that checkout on `main` (the `finally` in
      // publishCandidate now restores it) there is no linked worktree to read,
      // so use the branch ref directly. `git merge <branch>` in the candidate
      // below resolves the same ref. Scoped to hotfix tasks: every other task
      // still needs its feature worktree and still fails with the actionable
      // "worktree not found" when it is genuinely missing, so non-hotfix
      // close-out behaviour is unchanged.
      branchSha = await getGitWorker(root).branchCommit(taskBranch);
    }
    if (!branchSha) {
      return { ok: false, reason: `feature branch ${taskBranch} worktree not found` };
    }

    this.coordinator.updateJob(job.taskId, { branchSha }, this.ownedAttempt);

    return { ok: true, candidateSha: baseMainSha };
  }

  /**
   * Persist a failed gate check's complete output to a durable log and build
   * the `{ reason, failedChecks }` the caller records (#0428).
   *
   * The reason leads with the check's own Results summary — which checks
   * failed, with the offending files / `FAIL` test names — instead of the
   * output tail that misled #0423/#0425 into "machine load". The full,
   * untruncated transcript is always written to disk and referenced by both
   * the reason text and the job's `logPath`.
   */
  private recordCheckFailure(
    job: IntegrationJob,
    label: string,
    res: ProcessRunResult,
  ): { ok: false; reason: string; failedChecks: string[] } {
    const attempt = (this.coordinator.getJob(job.taskId)?.checkAttempt ?? 0) + 1;
    const logPath = this.writeCheckLog(job.taskId, attempt, res.stdout, res.stderr);
    this.coordinator.updateJob(job.taskId, { checkAttempt: attempt, logPath }, this.ownedAttempt);
    const summary = summarizeCheckOutput(`${res.stdout}\n${res.stderr}`);
    const reason = summary
      ? `${label}: ${summary.summary}\nFull check output: ${logPath}`
      : `${label}: ${tailLine(res.stdout, res.stderr)}\nFull check output: ${logPath}`;
    return { ok: false, reason, failedChecks: summary?.failedChecks ?? [] };
  }

  /** Best-effort durable log of one check run's full output; never throws. */
  private writeCheckLog(taskId: string, attempt: number, stdout: string, stderr: string): string {
    const rel = join(".repoos", "logs", "integration", `${taskId}-${attempt}.log`);
    try {
      mkdirSync(join(this.config.root, ".repoos", "logs", "integration"), { recursive: true });
      writeFileSync(join(this.config.root, rel), redactSecrets(stripAnsi(`${stdout}\n${stderr}`)));
    } catch {
      /* best effort — the reason still names the failing checks */
    }
    return rel;
  }

  /**
   * Decide how much of the merge gate this close-out needs to run (#0724).
   *
   * Default scoped runs candidate changes against current main plus safety
   * suites. Explicit reuse compares the handoff-tested tree; full and declared
   * machinery paths still run every test. The wrapper fails closed to full if
   * merge-base or test discovery fails.
   */
  private async planCloseOutGateFor(
    taskId: string,
    wtPath: string,
    currentMainSha: string,
  ): Promise<CloseOutGatePlan> {
    // The handoff gate's tested tree, if it recorded one (#0694). The latest
    // green, full, remote run for this task at a pre-review/cli phase carries
    // the exact SHA the handoff gate validated.
    let testedSha: string | null = null;
    try {
      const rows = getCheckStore(this.config.root, this.config.cacheDir).list({
        taskId,
        remote: true,
        limit: 50,
      });
      const green = rows.find(
        (r) =>
          r.outcome === "pass" &&
          r.candidateSha &&
          (r.phase === "pre-review" || r.phase === "cli") &&
          (r.scope ?? "full") === "full",
      );
      testedSha = green?.candidateSha ?? null;
    } catch {
      testedSha = null;
    }
    return planCloseOutGateFromGit({
      worktreePath: wtPath,
      testedSha,
      currentMainSha,
      config: this.config,
    });
  }
  /**
   * Merge the feature branch into the candidate, then run the gate on it.
   *
   * `retryable: false` marks a failure that cannot possibly resolve on a second
   * identical run — a merge conflict is the same conflict every time — so the
   * caller can skip its retry instead of spending another few minutes proving
   * the point. Everything else defaults to retryable: build and check failures
   * are where genuine flakiness lives.
   */
  private async validateCandidate(job: IntegrationJob) {
    const branch = job.branch ?? job.taskId;
    const worktree = await getGitWorker(this.config.root).worktreePath(branch);
    if (!worktree) return this.validateCandidateUnlocked(job);
    const gate = await acquireCheckGateLock({
      boardRoot: this.config.root,
      cacheDir: this.config.cacheDir ?? ".repoos",
      taskId: job.taskId,
      branch,
      worktree,
      kind: "merge-gate",
      config: this.config,
    });
    if (!gate.ok) return { ok: false, retryable: true, reason: gate.reason };
    try {
      return await this.validateCandidateUnlocked(job);
    } finally {
      await gate.release();
    }
  }

  private async validateCandidateUnlocked(job: IntegrationJob): Promise<{
    ok: boolean;
    reason?: string;
    candidateSha?: string;
    retryable?: boolean;
    /**
     * Names of the checks that failed, when the failure came from the gate's
     * Results block (#0428). `processJob` compares these instead of raw reason
     * tails so a deterministic failure is never classified as machine load.
     */
    failedChecks?: string[];
    /**
     * True when the user stopped this close-out (#0459) — either before the
     * gate started or by killing a running build/check child. `processJob`
     * must abort the job rather than record a gate failure.
     */
    cancelled?: boolean;
    /**
     * True when the close-out spent its wall-clock budget (#0573) — before the
     * gate started or while a build/check child was running. `processJob`
     * records a retryable timeout failure, never a gate failure and never the
     * silent removal of a user cancel.
     */
    timedOut?: boolean;
    /**
     * Main advanced between sync and validate, so the candidate was discarded
     * and the job reset to `syncing`. Distinguishes this retry from a genuine
     * validation failure — `processJob` must return to the phase machine
     * instead of promoting the (now un-merged) candidate to publishing.
     */
    resynced?: boolean;
    /** Wall time spent in this validate pass (#0679). */
    gateDurationMs?: number;
  }> {
    const root = this.config.root;
    const branch = candidateBranchName(job.taskId);
    const wtPath = await getGitWorker(root).worktreePath(branch);
    if (!wtPath) {
      return { ok: false, reason: "candidate worktree not found" };
    }
    const gateStartedNs = process.hrtime.bigint();

    // Stop MTD (#0459): abort before the merge/gate if already requested.
    if (this.isCancelled(job.taskId)) {
      return { ok: false, cancelled: true, reason: CANCEL_REASON };
    }
    // Pipeline budget (#0573): computed once — `startedAt` never moves during
    // an attempt, so every step below (install, build, remote gate, check)
    // shares the same absolute deadline. `undefined` = ceiling disabled.
    const deadlineAt = this.pipelineDeadline(job) ?? undefined;
    if (deadlineAt !== undefined && Date.now() >= deadlineAt) {
      return this.timeoutResult();
    }

    // Check for main SHA changes. If main advanced, discard candidate and rebuild.
    const mainBranch = await resolveDefaultBranch(root);
    const currentMainRes = await runGit(root, ["rev-parse", `${mainBranch}^{commit}`], 4000);
    if (currentMainRes.status !== 0) {
      return { ok: false, reason: "could not get current main SHA" };
    }
    const currentMainSha = currentMainRes.stdout.trim();

    if (job.baseMainSha && currentMainSha !== job.baseMainSha) {
      // Bookkeeping-only escape hatch (#0637): main advancing via work/,
      // inputs/, stories/ or dist/ commits cannot invalidate what the gate is
      // about to check, so rebase the job's recorded base onto the new tip and
      // keep validating the existing candidate — the same exemption the
      // publish phase has (#0386). Discarding here threw away a fully passing
      // remote validation on #0633 (the server created tasks from inputs while
      // it ran) and blew the pipeline budget re-running it.
      const bookkeepingOnly = await mainDriftIsBookkeepingOnly({
        root,
        baseMainSha: job.baseMainSha,
        currentMainSha,
        dirs: this.config,
      });
      if (bookkeepingOnly) {
        this.logger?.integration(
          job.taskId,
          "info",
          "main advanced with bookkeeping-only commits — validating against the new tip",
          { from: job.baseMainSha, to: currentMainSha },
        );
        // Bump the recorded base without touching the drift counter: these
        // commits are not resyncs, and MAX_VALIDATE_DRIFT_RETRIES keeps
        // bounding real code drift exactly as before.
        this.coordinator.updateJob(job.taskId, { baseMainSha: currentMainSha }, this.ownedAttempt);
      } else {
        // Main advanced with a real code change: discard the candidate and
        // reset the job to `syncing` so the next processNext() rebuilds from
        // the new tip and re-runs the full syncing → validating cycle. Do NOT
        // merge or validate here, and do NOT report success: returning
        // syncCandidate's result as success let processJob promote this
        // un-merged candidate to publishing, which then merged bare main into
        // itself and published the task as done with none of its branch's
        // work integrated (#0399). The next syncing phase runs the same
        // pre-flight conflict check, so a real conflict still reaches the
        // repair handoff with the identical non-retryable classification.
        //
        // Bounded exactly like the publish-time resync (#0386): on a busy
        // board with a stream of background bookkeeping commits, a candidate
        // whose validation window keeps being invalidated would otherwise be
        // discarded and rebuilt forever with no terminal state.
        const driftCount = (job.validateDriftCount ?? 0) + 1;
        if (driftCount > MAX_VALIDATE_DRIFT_RETRIES) {
          return {
            ok: false,
            retryable: false,
            reason:
              `main advanced ${driftCount} times in a row while validating the candidate — giving up ` +
              "rather than revalidating forever. The branch itself is fine, it's just losing the race " +
              "to land; retry Move-to-done once main quiets down.",
          };
        }
        removeWorktree(root, branch, { force: true }); // throwaway candidate, rebuilt below
        this.coordinator.updateJob(
          job.taskId,
          {
            phase: "syncing",
            baseMainSha: null,
            candidateSha: null,
            validateDriftCount: driftCount,
          },
          this.ownedAttempt,
        );
        return {
          ok: false,
          resynced: true,
          reason: `main advanced during validation (${job.baseMainSha} → ${currentMainSha}); revalidating from the new tip`,
        };
      }
    }

    // Merge feature branch into candidate.
    const featureBranch = job.branch ?? job.taskId;

    // Verify feature branch still exists before attempting merge
    const branchListRes = await runGit(root, ["branch", "--list", featureBranch], 4000);
    if (branchListRes.status !== 0 || !branchListRes.stdout.trim()) {
      return {
        ok: false,
        reason: `feature branch ${featureBranch} no longer exists`,
      };
    }

    // In the candidate worktree, merge the feature branch from its location.
    // The closing task's own doc file routinely differs between main and the branch
    // (status/review_rounds bookkeeping on either side), so its branch
    // version is taken as authoritative, same as the legacy done.ts close-out
    // path. Reuses the existing, tested autoResolve semantics in core/git.ts
    // rather than reimplementing conflict resolution here. Project source and
    // generated-output conflicts are deliberately left for an explicit repair.
    const task = this.getTask?.(job.taskId);
    const autoResolve = task ? [relative(root, task.absPath)] : [];
    // The task currently closing is authoritative on its branch. Other
    // bookkeeping files (other tasks' work/<id>.md, inputs/, stories/) can
    // change independently on main (for example, a CTO nudge or a captured
    // input), so preserve main's version for those rather than blocking
    // close-out.
    const autoResolveOurs = bookkeepingKeepOursPrefixes(this.config);
    this.onProgress?.("merge");
    const merge = await mergeBranch(wtPath, featureBranch, {
      autoResolve,
      autoResolveOurs,
      regenerateLockfileConflicts: true,
      taskId: job.taskId,
      workFileFilter: { workDir: this.config.workDir, cacheDir: this.config.cacheDir },
    });
    if (!merge.merged) {
      // A conflict is a property of the two trees, not of the machine. Retrying
      // re-derives the identical conflict; the fix is always to merge main into
      // the feature branch and resolve it there (see docs/close-out-pipeline.md).
      const conflictReason = merge.conflicts.length
        ? `merge conflict in ${merge.conflicts.join(", ")} — resolve it in the feature branch's own worktree (merge main into the branch), then retry`
        : (merge.reason ?? "merge failed");

      // #0692: before handing the whole feature back to the engineer, try the
      // narrow resolution path. If the conflict is eligible (proven-safe
      // semantic class — including a task-file-only conflict, which is pure
      // bookkeeping and needs no prior review, #0754) resolve it in the
      // candidate — taking main's copy for the task file, the union for
      // declaration conflicts — record provenance, and continue on to the
      // combined gate rather than restarting engineering/review.
      if (merge.conflicts.length > 0 && this.onResolutionEligible) {
        const verdict = await this.classifyResolutionEligibility(
          job,
          currentMainSha,
          merge.conflicts,
        );
        if (verdict.eligible) {
          const resolved = await this.applyUnionResolution(
            job.taskId,
            wtPath,
            featureBranch,
            merge.conflicts,
          );
          if (resolved.ok) {
            const deltaReview = await this.recordResolutionDeltaReview(
              job.taskId,
              wtPath,
              merge.conflicts,
            );
            if (!deltaReview.ok) {
              return {
                ok: false,
                retryable: false,
                reason: conflictReason,
              };
            }
            this.onProgress?.("resolve-conflict");
            this.logger?.integration(
              job.taskId,
              "info",
              resolved.strategy === "task-file-main"
                ? "integration conflict was the task's own bookkeeping file — took main's copy and continued (#0754)"
                : "integration conflict eligible for narrow resolution — resolved in the candidate (#0692)",
              {
                classes: verdict.classes,
                files: merge.conflicts,
                strategy: resolved.strategy ?? "union",
              },
            );
            try {
              this.onResolutionEligible(job.taskId, conflictReason, verdict);
            } catch {
              /* observation only */
            }
            // Fall through to the post-merge guards below: the candidate now
            // holds the resolved merge and must pass the same checks as any
            // other candidate before it can publish.
          } else {
            return {
              ok: false,
              retryable: false,
              reason: conflictReason,
            };
          }
        } else {
          return {
            ok: false,
            retryable: false,
            reason: conflictReason,
          };
        }
      } else {
        return {
          ok: false,
          retryable: merge.conflicts.length > 0 ? false : true,
          reason: conflictReason,
        };
      }
    }

    // The merge "succeeded" but must have actually changed something, unless
    // the branch was already fully in main. A no-op merge that swallowed real
    // branch work would otherwise sail through the gate (it validates bare
    // main) and publish the task as done with nothing integrated (#0306 et al).
    const postMergeHead = await runGit(wtPath, ["rev-parse", "HEAD"], 4000);
    if (postMergeHead.status === 0) {
      const dropped = await detectDroppedMerge(
        root,
        mainBranch,
        featureBranch,
        postMergeHead.stdout.trim(),
        currentMainSha,
      );
      if (dropped) {
        return { ok: false, retryable: false, reason: dropped };
      }
    }

    // A clean merge still carries any edits the feature branch made to OTHER
    // bookkeeping files (other tasks' work/<id>.md, inputs/, stories/): the
    // branch changed them, main did not touch them since the merge-base, so git
    // merged them with no conflict and `autoResolveOurs`, which only runs on
    // conflicts, never fired. Restore main's copy of each. Observed live:
    // #0319's close-out published #0202/#0275 frontmatter drift.
    try {
      const reset = await resetForeignWorkFiles({
        candidateWtPath: wtPath,
        baseMainSha: currentMainSha,
        dirs: bookkeepingDirs(this.config),
        ownWorkFile: task ? relative(root, task.absPath) : null,
        taskId: task?.id,
      });
      if (reset.length > 0) {
        this.logger?.integration(
          job.taskId,
          "info",
          "restored unrelated task files to main during close-out",
          { files: reset },
        );
      }
    } catch (err) {
      this.logger?.integration(
        job.taskId,
        "warn",
        "could not restore unrelated task files during close-out",
        { reason: err instanceof Error ? err.message : String(err) },
      );
    }

    // Check for merge conflict markers in text files (unresolved conflicts in content).
    const lsRes = await runGit(wtPath, ["ls-files"], 5000);
    if (lsRes.status === 0) {
      const files = lsRes.stdout.split("\n").filter(Boolean);
      const textExtensions = [".json", ".md", ".ts", ".tsx", ".js", ".jsx", ".css", ".html"];
      for (const file of files) {
        if (textExtensions.some((ext) => file.endsWith(ext))) {
          try {
            const content = readFileSync(join(wtPath, file), "utf8");
            // Check for git conflict markers: exactly 7 of each character at line start
            if (/^<{7}$|^={7}$|^>{7}$/m.test(content)) {
              return {
                ok: false,
                reason: `unresolved conflict markers in ${file}`,
              };
            }
          } catch {
            /* skip unreadable files */
          }
        }
      }
    }

    // Docs-only fast path (#0355): a candidate whose merged diff touches
    // nothing but documentation cannot be affected by build/typecheck/tests/
    // ui-smoke, so the whole expensive post-merge gate is skipped. The
    // predicate is literal — ANY path outside the allowlist (one line in
    // src/, repoos.toml, package.json, scripts/, .github/, …) runs the full
    // gate unchanged — and a git error (`null`) always fails safe to the full
    // gate too.
    const changedPaths = await getChangedFilePaths(wtPath, mainBranch);
    // Resolve from the merged CANDIDATE, not the live checkout. A task can
    // introduce its first check plan, as pn's initial documentation task did.
    // The close-out must honour the state it is about to publish.
    const candidateCheckPlan = resolveCheckPlan({
      check: loadConfig(wtPath).check,
      markers: detectRepoMarkers(wtPath),
    });
    const hasBuildStep = candidateCheckPlan.steps.some((step) => step.kind === "build");
    // #0592: one shared predicate (src/core/check-skip.ts) — zero steps AND
    // zero errors — so the close-out skips on exactly the state the CLI's own
    // `repoos check` skips on.
    const bootstrapWithoutPlan = planGateSkips(candidateCheckPlan);
    const docsOnly = isDocsOnlyCheck(
      changedPaths,
      loadConfig(wtPath).check?.docsOnlySkip !== false,
      { allowEmpty: true },
    );
    // #0724: how much of the suite the merged candidate needs. The same commit
    // already passed the full gate at handoff; only main's real advance can
    // make that stale, so most close-outs reuse it or scope to the changes.
    const gatePlan = docsOnly
      ? null
      : await this.planCloseOutGateFor(job.taskId, wtPath, currentMainSha);
    if (gatePlan) {
      this.logger?.integration(
        job.taskId,
        "info",
        `close-out gate: ${gatePlan.mode} — ${gatePlan.reason}`,
      );
    }
    if (docsOnly) {
      this.logger?.integration(job.taskId, "info", DOCS_ONLY_SKIP_REASON, { paths: changedPaths });
    }
    {
      // Reuse main's install when configured; package-input merges and candidates
      // with no usable node_modules get a private install (#0449, #0674, #0712).
      if (resolveCloseOutCandidateMode(this.config) === "own-install") {
        // No package-input change: try symlink before deciding on a cold install (#0674).
        this.symlinkMainNodeModulesIntoCandidate(wtPath, root);
      }
      if (
        shouldPrepareCandidateDependencies(this.config, wtPath, changedPaths, candidateCheckPlan)
      ) {
        const canInstall =
          resolveInstallShellCommand(this.config) !== undefined ||
          inferLockfileInstallCommand(wtPath) !== null;
        if (!canInstall) {
          return {
            ok: false,
            retryable: true,
            reason: candidateMissingDependenciesAdvice(wtPath, this.config),
          };
        }
        this.onProgress?.("build");
        const dependencies = await prepareCandidateDependencies(
          wtPath,
          this.config,
          () => this.isCancelled(job.taskId),
          deadlineAt,
        );
        if (dependencies.cancelled) {
          return { ok: false, cancelled: true, reason: CANCEL_REASON };
        }
        if (dependencies.timedOut || this.pipelineTimedOut(job)) {
          return this.timeoutResult();
        }
        if (!dependencies.ok) {
          return {
            ok: false,
            retryable: !dependencies.reason?.startsWith("package inputs changed"),
            reason: dependencies.reason ?? "could not prepare candidate dependencies",
          };
        }
      }

      // A close-out used to run `bun run build` unconditionally here. That
      // makes an empty RepoOS project unable to complete its first docs,
      // config, or scaffolding task: there is deliberately no build script
      // yet. The declared check plan is the contract. Prebuild only when it
      // actually includes the built-in build step; raw commands remain owned
      // by their plan and run below through `repoos check`.
      if (hasBuildStep && !docsOnly) {
        this.onProgress?.("build");
        // A long build reports nothing between the "build" stage events; the
        // heartbeat keeps the card live instead of reading as a hang (#0799).
        const buildLabel = (): string => "building candidate";
        this.reportStep(CLOSE_OUT_STEP.building);
        let buildRes = await this.withStageHeartbeat(job.taskId, buildLabel, () =>
          runProcess("bun", ["run", "build"], {
            cwd: wtPath,
            timeout: 300_000,
            isCancelled: () => this.isCancelled(job.taskId),
            ...(deadlineAt !== undefined ? { deadlineAt } : {}),
          }),
        );
        if (buildRes.cancelled) {
          return { ok: false, cancelled: true, reason: CANCEL_REASON };
        }
        if (this.pipelineTimedOut(job)) {
          return this.timeoutResult();
        }
        if (commandMissing(buildRes)) {
          buildRes = await this.withStageHeartbeat(job.taskId, buildLabel, () =>
            runProcess("npm", ["run", "build"], {
              cwd: wtPath,
              timeout: 300_000,
              isCancelled: () => this.isCancelled(job.taskId),
              ...(deadlineAt !== undefined ? { deadlineAt } : {}),
            }),
          );
        }
        if (buildRes.cancelled) {
          return { ok: false, cancelled: true, reason: CANCEL_REASON };
        }
        if (this.pipelineTimedOut(job)) {
          return this.timeoutResult();
        }
        if (buildRes.status !== 0) {
          return {
            ok: false,
            reason: `build failed: ${tailLine(buildRes.stdout, buildRes.stderr)}`,
          };
        }
      }

      // Remote Validation Runner (docs/remote-validation.md): hand the expensive
      // half of the gate — `bun install` + `bun run build` + `bun run test` — to a
      // disposable cloud VM, which is where MTD keeps failing under local memory
      // pressure. On a remote pass, the LOCAL `repoos check` below runs only the
      // cheap static guards + UI smoke (REPOOS_SKIP_TESTS=1). On a transient infra
      // failure the job fails RETRYABLY (resumes from this phase) unless
      // `remoteValidation.fallbackToLocal` is set; a real remote test failure is
      // non-retryable — fix it in the feature branch and resubmit; and a
      // config/routing failure (no host provides a required capability) is
      // non-retryable too, but its detail names the config to fix and it never
      // falls back locally (#0521).
      let remoteGateOutcome: Awaited<ReturnType<typeof runRemotePreReviewGate>> = {
        kind: "skip",
      };
      // #0724 reuse: the tree is identical to what the handoff gate already ran
      // in full, so there is nothing for the runner to prove — record it and run
      // only the cheap local steps. Scoped runs pass `--changed <tested base>`
      // so the runner exercises just the affected tests.
      const reuseRemoteTests = gatePlan?.reuseTests === true;
      const remoteGateEnabled =
        !docsOnly && hasBuildStep && this.remoteValidator && this.config.remoteValidation?.enabled;
      // Set when a scoped remote run failed and its full-suite retry succeeded:
      // the local cheap checks must then also run unscoped, or they would
      // disagree with what the runner actually verified.
      let remoteScopedFellBackToFull = false;
      if (remoteGateEnabled && !reuseRemoteTests) {
        this.onProgress?.("check");
        // #0799: the remote test run (after the bundle lands) can produce no
        // output for minutes. `remoteUploading` defers the stage heartbeat to
        // the #0782 upload heartbeat while the transfer is in flight, then the
        // stage heartbeat takes over for the test run.
        let remoteUploading = false;
        const runRemoteGate = (changedRef?: string) =>
          runRemotePreReviewGate({
            config: this.config,
            remoteValidator: this.remoteValidator!,
            worktreePath: wtPath,
            taskId: job.taskId,
            phase: "close-out",
            kind: "close-out",
            ...(changedRef ? { changedRef } : {}),
            // The pool queue and a stuck SSH session must spend the SAME budget
            // as the rest of the pipeline (#0573 → #0521's queue-deadline path):
            // without this, remote validation could sit past any local cap.
            ...(deadlineAt !== undefined ? { deadlineAt } : {}),
            // #0782: a slow bundle upload (27 MB over a slow link took 228s)
            // otherwise reports no stage progress for minutes and the card
            // reads "stalled". Each heartbeat forwards a detail line so the
            // card shows the upload moving instead of a hang; the server
            // refreshes the stall timer from the same heartbeat (one SSE
            // emission, no stage churn). A final `null` clears the line the
            // moment the transfer lands, so it never lingers into the
            // remote test run (#0782 review).
            onUploadProgress: (info: UploadProgressInfo) => {
              try {
                remoteUploading = true;
                this.onUploadProgress?.(
                  job.taskId,
                  formatBundleUploadDetail({
                    hostLabel: info.hostLabel ?? "runner",
                    bytesSent: info.bytesSent,
                    totalBytes: info.bundleBytes,
                    rateBps: info.rateBps ?? 0,
                    etaSecs: info.etaSecs ?? null,
                    attempt: info.attempt,
                    stageElapsedSecs: info.stageElapsedSecs,
                    partial: info.partial,
                    fullBundleNote: info.fullBundleNote,
                  }),
                );
              } catch {
                /* observation must never break close-out */
              }
            },
            onUploadComplete: () => {
              try {
                remoteUploading = false;
                this.onUploadProgress?.(job.taskId, null);
              } catch {
                /* observation must never break close-out */
              }
            },
            // Waiting for a host slot, then holding one (#1276).
            onSlotState: (slot) => this.reportSlot(slot),
            // A host failover reruns the suite on another host: a new attempt
            // that says which failure it is retrying (#1276).
            onRetry: (reason) => {
              this.beginRetryAttempt(job, reason);
            },
          });

        const scopedRemoteRef =
          gatePlan?.scoped && gatePlan.changedRef ? gatePlan.changedRef : undefined;
        // #0782 review: the upload heartbeat sets an in-stage detail line, but
        // a FAILED upload never fires `onUploadComplete` — clear the line when
        // the gate settles so "uploading…" can't linger until the next stage
        // event. (A landed upload already cleared it; this is a no-op then.)
        const runRemoteGateAndClear = async (
          changedRef?: string,
        ): Promise<typeof remoteGateOutcome> => {
          try {
            return await runRemoteGate(changedRef);
          } finally {
            remoteUploading = false;
            try {
              this.onUploadProgress?.(job.taskId, null);
            } catch {
              /* observation must never break close-out */
            }
          }
        };
        const remoteGateLabel = (): string | null => (remoteUploading ? null : "remote tests");
        // No host yet: the slot callbacks name the host once one is held (#1276).
        this.reportStep(CLOSE_OUT_STEP.remote, null);
        remoteGateOutcome = await this.withStageHeartbeat(job.taskId, remoteGateLabel, () =>
          runRemoteGateAndClear(scopedRemoteRef),
        );

        // #0724 escape hatch, remote half: a SCOPED remote run that fails on a
        // real (non-transient) red suite is not proof the branch is broken — it
        // only says the affected tests failed, and the runner stops before the
        // local check would. Retry once WITHOUT `changedRef` (the full suite on
        // the runner) before failing the close-out, mirroring the local path. A
        // transient infra failure keeps its existing retryable resume-from-check
        // handling, and a genuine full-run failure still fails.
        if (
          remoteGateOutcome.kind === "fail" &&
          scopedRemoteRef &&
          !remoteGateOutcome.retryable &&
          !this.pipelineTimedOut(job) &&
          !this.isCancelled(job.taskId)
        ) {
          this.logger?.integration(
            job.taskId,
            "warn",
            "scoped remote close-out gate failed — re-running the full suite once on the runner before failing the close-out",
            { detail: remoteGateOutcome.detail },
          );
          // The full-suite rerun is a new attempt that records the scoped failure (#1276).
          if (
            !this.beginRetryAttempt(job, remoteGateOutcome.detail ?? "scoped remote tests failed")
          ) {
            return this.cancelJob(job);
          }
          remoteGateOutcome = await this.withStageHeartbeat(job.taskId, remoteGateLabel, () =>
            runRemoteGateAndClear(),
          );
          remoteScopedFellBackToFull = remoteGateOutcome.kind !== "fail";
        }

        if (remoteGateOutcome.kind === "fail") {
          return {
            ok: false,
            retryable: remoteGateOutcome.retryable,
            reason: remoteGateOutcome.retryable
              ? `${remoteGateOutcome.detail} — the branch IS merged into the candidate; retrying resumes from the check step`
              : remoteGateOutcome.detail,
          };
        }
        if (remoteGateOutcome.kind === "local-only") {
          if (!remoteGateOutcome.skipTests) {
            this.logger?.integration(
              job.taskId,
              "warn",
              "remote validation unavailable — falling back to the full local gate (remoteValidation.fallbackToLocal)",
              { detail: remoteGateOutcome.detail },
            );
          }
          if (this.config.remoteValidation?.enabled) {
            try {
              this.onRemoteFallback?.(job.taskId, remoteGateOutcome.detail ?? "");
            } catch {
              /* attention observation must never break close-out */
            }
          }
        }
      }

      // Stop MTD (#0459) may have landed while the remote runner was busy —
      // and the remote wait may have burned the pipeline budget (#0573).
      if (this.isCancelled(job.taskId)) {
        return { ok: false, cancelled: true, reason: CANCEL_REASON };
      }
      if (this.pipelineTimedOut(job)) {
        return this.timeoutResult();
      }

      if (bootstrapWithoutPlan) {
        if (changedPaths !== null && diffTouchesBuildableProjectMarker(changedPaths)) {
          return {
            ok: false,
            reason: BRANCH_ADDS_PROJECT_NO_CHECK_PLAN,
          };
        }
        // #0592: the candidate's own `repoos check` would SKIP the gate (exit
        // 0 with a "no check plan" reminder), so nothing runs here either —
        // but the run is recorded as `skipped`, never as a pass.
        this.logger?.integration(
          job.taskId,
          "info",
          "bootstrap candidate — no check plan or recognised stack yet; skipped (not passed) " +
            "the check gate. Remind the user to file a task to set up [[check.steps]] once " +
            "the repo can build or test (`repoos check --print-plan`, user-docs/check.md).",
        );
        try {
          getCheckStore(this.config.root, this.config.cacheDir).record({
            taskId: job.taskId,
            phase: "close-out",
            machine: localMachineName(),
            remote: false,
            scope: "full",
            startedAt: new Date().toISOString(),
            durationMs: 0,
            outcome: "skipped",
            detail: "no check plan configured in the merged candidate — nothing verified",
          });
        } catch {
          /* visibility only */
        }
      } else {
        this.onProgress?.("check");
        // The candidate's OWN freshly-built CLI comes first, same as the legacy
        // done.ts close-out gate (#0130): a globally linked `repoos` resolves
        // build freshness and gate code against its own install snapshot, which
        // can disagree with the checkout actually being validated here. Running
        // `check` via the candidate's own `dist/cli/index.js` guarantees the gate
        // evaluates the exact code that was just merged and built above.
        // The build above already ran `bun run build` with nothing changed since,
        // and `bun run build` is staleness-aware now (#0377), so `check`'s own
        // "Full build" step detects the fresh marker and skips itself — no
        // private skip env flag needed.
        const checkEnv = {
          ...process.env,
          ...checkEnvAfterRemoteGate(remoteGateOutcome, this.config),
          // #0724: reuse skips the test step locally (the handoff gate already
          // ran it). This is the same flag a remote pass sets, so the run
          // records an explicit, auditable "skipped" tests step rather than a
          // silent absence.
          ...(reuseRemoteTests ? { REPOOS_SKIP_TESTS: "1" } : {}),
          // Scoped: the local cheap guards still run against the same changed
          // base the runner used, so a change that breaks a static guard is
          // caught here even when the test step is scoped. When a scoped remote
          // run already fell back to the full suite, run the local checks
          // unscoped too so both halves describe the same scope (#0724 review).
          ...(docsOnly
            ? { REPOOS_CHECK_CHANGED: mainBranch }
            : gatePlan?.scoped && gatePlan.changedRef && !remoteScopedFellBackToFull
              ? { REPOOS_CHECK_CHANGED: gatePlan.changedRef }
              : {}),
          // #0724: record which gate mode ran and why in the run history.
          ...(gatePlan
            ? {
                REPOOS_CHECK_GATE_NOTE: remoteScopedFellBackToFull
                  ? "scoped remote gate failed — re-ran the full suite once before the local checks"
                  : gatePlan.reason,
              }
            : {}),
          // Identify the caller to the check-run history (#0564): the child
          // records its own completed run in THIS repo's store.
          REPOOS_CHECK_TASK_ID: job.taskId,
          REPOOS_CHECK_PHASE: "close-out",
          REPOOS_CHECK_STORE_ROOT: this.config.root,
          // The close-out child is detached by runProcess; persist that fact
          // in its local slot so a later sweep can reap its whole group if the
          // candidate directory vanished during an interrupted shutdown.
          REPOOS_CHECK_PROCESS_GROUP: "1",
        };
        const baseCheckArgs = spawnedRepoosCheckArgs(this.config, remoteGateOutcome);
        // #0724: a scoped run drops `--changed` for its fallback full pass; a
        // reuse run keeps the `REPOOS_SKIP_TESTS` env and no changed ref. A
        // remote scoped failure that already retried as full is treated the
        // same — the local pass must not re-scope what the runner ran in full.
        const scopedRef =
          gatePlan?.scoped && !remoteScopedFellBackToFull ? gatePlan.changedRef : undefined;
        const localCli = join(wtPath, "dist", "cli", "index.js");
        const localCliPresent = existsSync(localCli);
        const checkHandle =
          this.taskChecks && this.onTaskCheckEvent
            ? this.taskChecks.start(job.taskId, "merge-gate", this.onTaskCheckEvent)
            : undefined;
        // #0799: track the running step from the child's own `◆ <name>`
        // headings, so the heartbeat names the current local gate step instead
        // of the coarse "check" stage while a long step runs. The chunk buffer
        // tolerates a heading split across two stream reads.
        let currentCheckStep = "running check";
        let currentTestProgress: { done: number; total: number } | null = null;
        let checkStepBuffer = "";
        let checkCancelRequested = false;
        // One predicate for "stop this close-out check": the per-check cancel
        // button OR a whole-job Stop MTD. Every post-pass decision below uses
        // it so a cancel can never be dropped between the child exiting and
        // the gate consuming its result (#1313).
        const gateCancelled = (): boolean => checkCancelRequested || this.isCancelled(job.taskId);
        let activeCheck: Promise<ProcessRunResult> | undefined;
        let checkHandleFinished = false;
        const finishCheck = (code: number | null): void => {
          if (checkHandleFinished) return;
          checkHandleFinished = true;
          checkHandle?.done(code);
        };
        checkHandle?.setCancel(async () => {
          checkCancelRequested = true;
          const running = activeCheck;
          const result = running ? await running : null;
          // `TaskCheckManager.cancel` verifies that the check has become
          // terminal before it reports success. Complete the visible run only
          // after its active process (if any) has exited.
          finishCheck(null);
          return result === null || result.cancelled === true;
        });
        const noteCheckStep = (chunk: string): void => {
          checkStepBuffer = (checkStepBuffer + chunk).slice(-2000);
          const heading = parseCheckStepHeading(checkStepBuffer);
          if (heading) currentCheckStep = heading;
          // Local test counts (#1276): show done/total like a remote run does.
          const tests = parseCheckTestProgress(checkStepBuffer);
          if (tests) currentTestProgress = tests;
        };
        const checkLabel = (): string | null => {
          const base =
            currentCheckStep === "running check"
              ? CLOSE_OUT_STEP.checks
              : `${CLOSE_OUT_STEP.checks} · ${currentCheckStep}`;
          this.reportStep(
            currentTestProgress
              ? `${base} · tests ${currentTestProgress.done}/${currentTestProgress.total}`
              : base,
          );
          return currentCheckStep;
        };
        const rawCheck = async (
          cli: string,
          args: string[],
          env: NodeJS.ProcessEnv,
        ): Promise<ProcessRunResult> => {
          if (checkCancelRequested) {
            return Promise.resolve({ status: null, stdout: "", stderr: "", cancelled: true });
          }
          const running = runProcess(cli, args, {
            cwd: wtPath,
            timeout: 600_000,
            env,
            onChunk: (chunk) => {
              noteCheckStep(chunk);
              checkHandle?.chunk(chunk);
            },
            isCancelled: () => checkCancelRequested || this.isCancelled(job.taskId),
            ...(deadlineAt !== undefined ? { deadlineAt } : {}),
          });
          activeCheck = running;
          try {
            const result = await running;
            // A cancel can arrive after the child has exited successfully but
            // before the gate consumes its result. Once requested, that pass
            // must still abort close-out rather than treating the late success
            // as permission to continue validation or start a fallback.
            return checkCancelRequested ? { ...result, cancelled: true } : result;
          } finally {
            if (activeCheck === running) activeCheck = undefined;
          }
        };
        // A check whose ONLY failure is a stale build marker: the same marker the
        // close-out build above should have refreshed. This is the self-resolving
        // staleness pattern (#0276 Flavour B) — refreshing the marker and re-running
        // the identical check on the same tree passes. Cases that are NOT this (a
        // genuine non-staleness failure, or the local CLI being absent entirely) must
        // not be absorbed; see the branching below.
        const isStalenessFailure = (res: ProcessRunResult): boolean =>
          /stale build|no build found|build-info\.json|build is stale|cannot verify build freshness/i.test(
            `${res.stdout}\n${res.stderr}`,
          );

        // Why the check result deviates from a plain local-CLI pass:
        //   'local-ok'     — candidate's own CLI passed (common case)
        //   'absorbed'     — local CLI reported staleness; marker refreshed and
        //                    re-check passed on the same tree (self-resolving)
        //   'fallback'     — local CLI failed for a genuine non-staleness reason;
        //                    fell through to the global CLI fallback
        //   'local-missing'— candidate's own CLI was absent AND this project is
        //                    meant to build one — only the global CLI fallback
        //                    could run (Flavour A, not self-resolving)
        //   'no-cli-expected' — candidate's own CLI was absent, but this project
        //                    never builds a dist/cli/index.js at all (the common
        //                    case for a managed web/backend project) — the
        //                    fallback is expected, not a regression signal
        type CheckOutcome =
          | "local-ok"
          | "absorbed"
          | "fallback"
          | "local-missing"
          | "no-cli-expected";

        // Run the gate once with a specific argv/env. Extracted so the scoped
        // pass (#0724) can fall back to an identical FULL pass on failure
        // without duplicating the CLI-selection and staleness logic.
        const runGatePass = async (
          args: readonly string[],
          env: NodeJS.ProcessEnv,
        ): Promise<{ checkRes: ProcessRunResult; outcome: CheckOutcome }> => {
          let checkRes: ProcessRunResult;
          let outcome: CheckOutcome;
          if (!localCliPresent) {
            // Only a project that is itself meant to build dist/cli/index.js
            // (RepoOS self-hosting, or another project with the same bin target)
            // can suffer the #0213/3fbbd707 CLI-selection regression, where the
            // global CLI fallback compares this candidate's src hash against a
            // DIFFERENT install's marker — a guaranteed "stale" mismatch regardless
            // of how fresh the candidate really is. For every other managed
            // project (the common case) there was never a local CLI to find, so a
            // missing one is expected, not a regression; labelling it as one on
            // every such MTD (#0345) buried the real failure reason behind a false
            // lead.
            // A docs-only candidate deliberately has no build; the installed
            // CLI evaluates the same source without requiring candidate dist/.
            const cliExpected = !docsOnly && expectsOwnCli(wtPath);
            checkRes = await rawCheck("repoos", ["check", ...args], env);
            outcome = cliExpected ? "local-missing" : "no-cli-expected";
            if (cliExpected) {
              this.logger?.integration(
                job.taskId,
                "error",
                "candidate dist/cli/index.js is missing — gate fell back to the globally linked repoos; any 'stale' result here is a CLI-selection regression (#0276 Flavour A), not self-resolving staleness",
              );
            }
          } else {
            checkRes = await rawCheck(process.execPath, [localCli, "check", ...args], env);
            if (checkRes.cancelled || checkCancelRequested) {
              return { checkRes: { ...checkRes, cancelled: true }, outcome: "local-ok" };
            }
            if (checkRes.status === 0) {
              outcome = "local-ok";
            } else if (isStalenessFailure(checkRes)) {
              // Self-resolving build staleness: only the stale-marker report failed,
              // and that same marker is what `bun run build` below refreshes. Refresh
              // it provably for the current source — `bun run build` is
              // staleness-aware (#0377) and rebuilds because the marker is stale —
              // then re-run the SAME check on the same candidate tree. Bounded to
              // this one re-check — it never loops, and it stays inside
              // validateCandidate rather than triggering an extra orchestrator-level
              // retry / re-sync / debugger.
              this.logger?.integration(
                job.taskId,
                "info",
                "check reported self-resolving build staleness — refreshing marker and re-checking the same tree in place (no debugger detour)",
              );
              const recoveryBuild = runProcess("bun", ["run", "build"], {
                cwd: wtPath,
                timeout: 300_000,
                isCancelled: () => checkCancelRequested || this.isCancelled(job.taskId),
                ...(deadlineAt !== undefined ? { deadlineAt } : {}),
              });
              activeCheck = recoveryBuild;
              let recoveryResult: ProcessRunResult;
              try {
                recoveryResult = await recoveryBuild;
              } finally {
                if (activeCheck === recoveryBuild) activeCheck = undefined;
              }
              if (recoveryResult.cancelled || checkCancelRequested) {
                checkRes = { ...recoveryResult, cancelled: true };
                return { checkRes, outcome: "absorbed" };
              }
              checkRes = await rawCheck(process.execPath, [localCli, "check", ...args], env);
              outcome = "absorbed";
            } else {
              // Genuine non-staleness failure from the local CLI: preserve the prior
              // fallback behaviour (retry via the global repoos, then bun run repoos).
              // Skipped when the pipeline budget is already spent (#0573) — a
              // fallback run cannot fit in a budget that has no time left, and the
              // timeout classification below is the real result.
              outcome = "fallback";
              // Each rerun is a new attempt that records why it runs (#1276).
              if (
                !checkCancelRequested &&
                !this.beginRetryAttempt(
                  job,
                  "local check failed — retrying with the globally linked repoos",
                )
              ) {
                return { checkRes: { ...checkRes, cancelled: true }, outcome };
              }
              if (checkCancelRequested) {
                return { checkRes: { ...checkRes, cancelled: true }, outcome };
              }
              checkRes = await rawCheck("repoos", ["check", ...args], env);
              if (checkRes.status !== 0 && !this.pipelineTimedOut(job)) {
                if (
                  !checkCancelRequested &&
                  !this.beginRetryAttempt(
                    job,
                    "global repoos check failed — retrying with bun run repoos",
                  )
                ) {
                  return { checkRes: { ...checkRes, cancelled: true }, outcome };
                }
                if (checkCancelRequested) {
                  return { checkRes: { ...checkRes, cancelled: true }, outcome };
                }
                checkRes = await rawCheck("bun", ["run", "repoos", "check", ...args], env);
              }
            }
          }
          return { checkRes, outcome };
        };

        this.reportStep(CLOSE_OUT_STEP.checks);
        let { checkRes, outcome } = await this.withStageHeartbeat(job.taskId, checkLabel, () =>
          runGatePass(baseCheckArgs, checkEnv),
        );

        // A check killed by Stop MTD (#0459) is not a gate failure — abort.
        if (checkRes.cancelled || gateCancelled()) {
          finishCheck(checkRes.status);
          return { ok: false, cancelled: true, reason: CANCEL_REASON };
        }

        // A check killed (or finished) at the pipeline deadline (#0573) is a
        // timeout, not a gate failure — classify it before the recorder below
        // would blame the branch for the machine's clock.
        if (this.pipelineTimedOut(job)) {
          finishCheck(checkRes.status);
          return this.timeoutResult();
        }

        // #0724 escape hatch: a SCOPED run that fails is not proof the branch is
        // broken — it only says the affected tests failed. Re-run the identical
        // full suite once before failing the close-out, so a scoped miss costs
        // time, never correctness. Bounded to this single retry; the pipeline
        // budget still gates it.
        if (checkRes.status !== 0 && scopedRef && !this.pipelineTimedOut(job) && !gateCancelled()) {
          this.logger?.integration(
            job.taskId,
            "warn",
            "scoped close-out gate failed — re-running the full suite once before failing the close-out",
            { failedAt: checkRes.status },
          );
          const { REPOOS_CHECK_CHANGED: _scoped, ...fullEnv } = checkEnv;
          // The retry runs the WHOLE suite — say so in the retry's own run
          // record rather than repeating the scoped note.
          fullEnv.REPOOS_CHECK_GATE_NOTE =
            "scoped close-out gate failed — re-ran the full suite once before failing the close-out";
          // The full rerun is a new attempt that records why it runs (#1276).
          if (
            !this.beginRetryAttempt(
              job,
              "scoped close-out gate failed — re-running the full suite once",
            )
          ) {
            finishCheck(checkRes.status);
            return { ok: false, cancelled: true, reason: CANCEL_REASON };
          }
          const retry = await this.withStageHeartbeat(job.taskId, checkLabel, () =>
            runGatePass(baseCheckArgs, fullEnv),
          );
          checkRes = retry.checkRes;
          outcome = retry.outcome;
          if (checkRes.cancelled || gateCancelled()) {
            finishCheck(checkRes.status);
            return { ok: false, cancelled: true, reason: CANCEL_REASON };
          }
          if (this.pipelineTimedOut(job)) {
            finishCheck(checkRes.status);
            return this.timeoutResult();
          }
        }
        if (gateCancelled()) {
          finishCheck(checkRes.status);
          return { ok: false, cancelled: true, reason: CANCEL_REASON };
        }
        finishCheck(checkRes.status);

        if (checkRes.status !== 0) {
          const failure = this.recordCheckFailure(job, "check failed", checkRes);
          if (outcome === "local-missing") {
            // Keep the CLI-selection note, but lead with the actual failing
            // checks rather than the output tail.
            failure.reason =
              "check failed: the candidate's own dist/cli/index.js was not used " +
              "(CLI-selection regression — the globally linked repoos evaluates a different install's " +
              `build marker). ${failure.reason.replace(/^check failed:\s*/, "")}`;
          }
          return failure;
        }
      }
    }

    // Candidate is green. Capture its SHA.
    const candidateShaRes = await runGit(wtPath, ["rev-parse", "HEAD"], 4000);
    if (candidateShaRes.status !== 0) {
      return {
        ok: false,
        reason: "could not get candidate SHA after validation",
      };
    }

    // Capture the reviewable source diff before publication removes the task
    // branch/worktree. The candidate is based on the exact main SHA checked
    // above and contains the validated feature merge, so this records the
    // precise change that is about to land (not a later, polluted main diff).
    const snapshotDiff = await getDiff(wtPath, mainBranch);
    const snapshotStats = getDiffStats(wtPath, mainBranch);
    saveDiffSnapshot(root, this.config.cacheDir, job.taskId, snapshotStats, snapshotDiff);

    // #0692: if this candidate resolved an integration conflict, the combined
    // gate above just validated the EXACT resolved tree — record the gate and
    // the resolution-only review against that tree so the resume gate
    // (`canResumeAuthorizedCloseOut`) has real evidence, and so a reviewer sees
    // the resolution separately from the original feature review.
    try {
      const store = createResolutionProvenanceStore(this.config.root, this.config.cacheDir);
      const existing = store.get(job.taskId);
      if (existing && !existing.gate.at) {
        const tree = (await runGit(wtPath, ["rev-parse", "HEAD^{tree}"], 4_000)).stdout.trim();
        const commit = candidateShaRes.stdout.trim();
        store.update(job.taskId, {
          gate: {
            result: "pass",
            validatedTree: tree,
            at: new Date().toISOString(),
            detail: `combined gate on ${commit}`,
          },
        });
      }
    } catch {
      /* provenance recording is best-effort; the gate result is the authority */
    }

    const gateDurationMs = Math.round(Number(process.hrtime.bigint() - gateStartedNs) / 1e6);
    return { ok: true, candidateSha: candidateShaRes.stdout.trim(), gateDurationMs };
  }

  /**
   * #0886: stamp `status: done` (and `merged_commit`) into the task file as
   * part of the publish commit itself, immediately after the merge lands and
   * before the post-merge install/rebuild — the window (up to minutes) in which
   * the board used to show the task as `inbox` and a late engineer write could
   * rewrite it.
   *
   * For a real merge commit the stamp is amended into it (`commit --amend`), so
   * the merge that publishes the code already says `done`. A fast-forward has
   * no RepoOS-created commit to amend, so the stamp is its own commit right
   * after it — still before anything slow runs. Fail-soft: the merge already
   * landed, and `markTaskReleased` in cleanup remains the backstop.
   */
  private async stampPublishedTaskDone(job: IntegrationJob, ff: boolean): Promise<void> {
    const root = this.config.root;
    const absPath =
      this.getTask?.(job.taskId)?.absPath ??
      findTaskFileById(root, this.config.workDir, job.taskId);
    try {
      if (!absPath) return;
      // The publish merge's tip. The amend below must only ever rewrite THIS
      // commit: another bookkeeping commit on main between the merge and here
      // would otherwise be folded into the stamp.
      const headBefore = (await runGit(root, ["rev-parse", "HEAD"], 4_000)).stdout.trim();
      const persistedJob = this.coordinator.getJob(job.taskId);
      const featureBranch = job.branch ?? job.taskId;
      // Same precedence as cleanup's `markTaskReleased` call, so the proof we
      // stamp here is the one the release step would have written.
      const mergedCommit =
        job.branchSha ??
        persistedJob?.branchSha ??
        job.handoffSha ??
        persistedJob?.handoffSha ??
        (await getGitWorker(root).branchCommit(featureBranch));
      const stamped = stampTaskDoneOnPublish(this.config, absPath, mergedCommit);
      if (!stamped?.changed) return;
      const rel = relative(root, absPath).split("\\").join("/");
      const added = await runGit(root, ["add", "--", rel], 10_000);
      if (added.status !== 0) {
        throw new Error(added.stderr.trim() || "could not stage the task file");
      }
      // A real merge commit is amended so the commit that publishes the code
      // already says `done`. A fast-forward has no RepoOS-created commit, and a
      // merge tip that moved (a concurrent bookkeeping commit) must not be
      // rewritten — both get their own stamp commit instead, still before the
      // slow post-merge work.
      const headNow = (await runGit(root, ["rev-parse", "HEAD"], 4_000)).stdout.trim();
      const amend = !ff && headNow === headBefore;
      // Main checkout, not a task worktree (#1076 scope). Left bare: a human's
      // own staged work on main would ride this commit, which is main's
      // existing behaviour, not a task branch's bookkeeping leak.
      const commit = amend
        ? await runGit(root, ["commit", "--amend", "--no-edit"], 30_000)
        : await runGit(root, ["commit", "-m", `docs(${job.taskId}): set status done`], 30_000);
      if (commit.status !== 0) {
        throw new Error(commit.stderr.trim() || "could not commit the task stamp");
      }
      this.publishStampedTasks.add(job.taskId);
      notifyGitMutation(root, "commit");
    } catch (err) {
      // The file may already carry the stamp even though committing it failed.
      // Put it back before recording the failure, or the failure handler would
      // read `done` and drop the job as moot (see publishStampedTasks).
      if (absPath) revertPublishDoneStamp(this.config, absPath);
      this.publishStampedTasks.delete(job.taskId);
      // Never fail a publish that already merged over bookkeeping: the release
      // step still runs and the task file is never left worse than before.
      this.logger?.integration(
        job.taskId,
        "warn",
        "could not stamp the task done into the publish commit — the release step will still mark it",
        { reason: err instanceof Error ? err.message : String(err) },
      );
    }
  }

  /**
   * Undo {@link stampPublishedTaskDone} when a post-merge step fails (#0886).
   * The merge itself cannot be undone, but the task must not read `done`
   * without its release marker: restore `review` so the existing failure path
   * (and a retry) behaves exactly as before. Never touches a task that already
   * recorded a real release marker.
   */
  private revertPublishedTaskDoneStamp(job: IntegrationJob): void {
    if (!this.publishStampedTasks.delete(job.taskId)) return;
    const absPath =
      this.getTask?.(job.taskId)?.absPath ??
      findTaskFileById(this.config.root, this.config.workDir, job.taskId);
    if (!absPath) return;
    const reverted = revertPublishDoneStamp(this.config, absPath);
    if (!reverted) return;
    this.logger?.integration(
      job.taskId,
      "warn",
      "publish merged but a later close-out step failed — restored review status for retry",
    );
  }

  private async publishCandidate(job: IntegrationJob): Promise<{
    ok: boolean;
    reason?: string;
    cancelled?: boolean;
    /** Pipeline budget spent before the irreversible merge (#0573). */
    timedOut?: boolean;
  }> {
    const root = this.config.root;
    const mainBranch = await resolveDefaultBranch(root);

    const branch = candidateBranchName(job.taskId);
    const wtPath = await getGitWorker(root).worktreePath(branch);
    if (!wtPath) {
      return {
        ok: false,
        reason: "candidate worktree missing at publish time",
      };
    }

    // Stop MTD (#0459): never mutate live main for a job the user cancelled.
    if (this.isCancelled(job.taskId)) {
      return { ok: false, cancelled: true, reason: CANCEL_REASON };
    }
    // Budget check (#0573): fail before taking any locks — main is untouched
    // at this point, so the failure is as retryable as any other pre-merge one.
    if (this.pipelineTimedOut(job)) {
      return this.timeoutResult();
    }

    // Acquire the repository lock before publishing.
    if (this.repoLock) {
      let acquireAttempts = 0;
      while (!this.repoLock.acquire(job.taskId) && acquireAttempts < 60) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        acquireAttempts++;
      }
      if (acquireAttempts >= 60) {
        return {
          ok: false,
          reason: "could not acquire publication lock (timeout)",
        };
      }
    }

    // Publishing mutates the live checkout.  It must therefore mutually
    // exclude a hotfix, which also owns that checkout for its entire run.
    // Acquire after the publication lock so concurrent close-outs retain
    // their existing serialization, but before inspecting or merging main.
    if (this.rootLock && !this.rootLock.acquire(job.taskId, "close-out")) {
      const holder = this.rootLock.getHolder();
      this.repoLock?.release(job.taskId);
      return {
        ok: false,
        reason: `main checkout is held by ${holder?.kind ?? "another operation"} (task #${holder?.taskId ?? "unknown"}); wait for it to finish before moving this task to done`,
      };
    }

    // Set once the publish merge actually lands on main. After that the
    // checkout must stay on `main` for cleanup, never be restored.
    let mergedIntoMain = false;
    // The branch the main checkout was on before publish switched it to
    // `main`. For a branch-mode hotfix that is its hotfix branch; a failure
    // before the merge puts it back so the retry finds the branch (#0643).
    let restoreBranch: string | null = null;

    try {
      // Final SHA check: ensure candidate is still based on current main (holding the lock).
      const currentMainRes = await runGit(root, ["rev-parse", `${mainBranch}^{commit}`], 4000);
      if (currentMainRes.status !== 0) {
        return { ok: false, reason: "could not verify main before publish" };
      }
      const currentMainSha = currentMainRes.stdout.trim();

      if (job.baseMainSha !== currentMainSha) {
        // Root-cause escape hatch (#0386): if main only picked up
        // bookkeeping/generated churn since the candidate was validated
        // (typically a burst of `docs(<id>): update task` commits for
        // unrelated tasks), no code the candidate was tested against moved.
        // Resyncing would rebuild a byte-identical tree and throw away a clean
        // validation — the actual driver of #0376/#0382's loops. Publish
        // directly onto the new main instead, recording the new base so the
        // job state matches what was merged.
        const bookkeepingOnly = job.baseMainSha
          ? await mainDriftIsBookkeepingOnly({
              root,
              baseMainSha: job.baseMainSha,
              currentMainSha,
              dirs: this.config,
            })
          : false;

        if (bookkeepingOnly) {
          this.logger?.integration(
            job.taskId,
            "info",
            "main advanced with bookkeeping-only commits — publishing without a resync",
            { from: job.baseMainSha, to: currentMainSha },
          );
          this.coordinator.updateJob(
            job.taskId,
            {
              baseMainSha: currentMainSha,
            },
            this.ownedAttempt,
          );
        } else {
          // Main advanced with a real code change between validation and
          // publishing. Every OTHER retry path in this close-out pipeline is
          // capped (#0216's validate-phase 2-attempt cap; handoff.ts's
          // MAX_*_RETRY_ATTEMPTS for merge-conflict/check-failure/handoff-
          // signal repairs) — this one wasn't, so a task whose
          // sync→validate→publish cycle takes longer than the interval
          // between OTHER tasks landing on main could retry forever, never
          // winning the race. Reproduced live twice in one session (#0376,
          // #0382): 3-4 consecutive resets, ~2 minutes each, on a busy board.
          const driftCount = (job.publishDriftCount ?? 0) + 1;
          if (driftCount > MAX_PUBLISH_DRIFT_RETRIES) {
            // Deliberately do NOT set phase: "syncing" here — leaving it
            // unchanged (still "publishing") means processJob's own existing
            // `currentJob.phase === "syncing"` check below is false, so it
            // falls through to failOrReconcile exactly the way a genuine
            // publish failure already does. No new give-up path needed; this
            // reuses the one that's already there.
            return {
              ok: false,
              reason:
                `main advanced ${driftCount} times in a row while trying to publish — giving up ` +
                "rather than retrying forever. The branch itself is fine, it's just losing the race " +
                "to land; retry Move-to-done once main quiets down.",
            };
          }
          removeWorktree(root, branch, { force: true }); // throwaway candidate, rebuilt below
          this.coordinator.updateJob(
            job.taskId,
            {
              phase: "syncing",
              baseMainSha: null,
              candidateSha: null,
              publishDriftCount: driftCount,
            },
            this.ownedAttempt,
          );
          return { ok: false, reason: "main advanced, revalidating" };
        }
      }

      // Ensure the main checkout is on the actual main branch before merging.
      // A branch-mode hotfix leaves the main checkout on its hotfix branch
      // (ensureHotfix checks it out there). Merging the candidate into the
      // hotfix branch instead of main silently succeeds (FF or no-op) but
      // leaves main unchanged and blocks hotfix-branch cleanup. Switch to
      // main first so the merge, dirty check, and subsequent branch deletion
      // all target the correct branch.
      const currentHead = await getGitWorker(root).currentBranch();
      if (currentHead && currentHead !== mainBranch) {
        restoreBranch = currentHead;
        // A checkout writes the index, so it can lose the same race as the
        // merge below; retry a short-lived lock before giving up (#0643).
        const checkoutRes = await retryOnGitLock(
          () => runGit(root, ["checkout", mainBranch], 10_000),
          gitRunLockContention,
        );
        if (checkoutRes.status !== 0) {
          restoreBranch = null; // never switched — nothing to restore below
          const lockHint = isGitLockContention(checkoutRes.stderr)
            ? " git held a lock through the retry window; the candidate was NOT merged and retrying is safe once the lock clears."
            : " The candidate was NOT merged; retry.";
          return {
            ok: false,
            reason: `could not switch main checkout from ${currentHead} to ${mainBranch} before publishing (${checkoutRes.stderr.trim()}).${lockHint}`,
          };
        }
        // HEAD moved in the main checkout: the sidebar git-state indicator
        // recomputes on this instead of waiting for a watcher event (#0584).
        notifyGitMutation(root, "checkout");
      }

      // Publish-time dirty-main guard (#0211): the main working tree can be
      // dirtied between enqueue and publish (validation runs minutes-long
      // builds in the candidate worktree while `repoos check` regenerates a
      // dirty `dist/` on main). Re-check right before the merge so a dirty
      // main is surfaced as an actionable message instead of git's raw
      // "your local changes would be overwritten" at the tail of a long job.
      // Fails closed: an error/timeout in the check is "unknown", never
      // "clean", so we never merge blindly.
      const settled = await this.settlePublishDirty(job, root, branch);
      if (!settled.ok) {
        return { ok: false, reason: settled.reason };
      }
      const dirtyOnMain = settled.dirty;
      const overwrittenByMerge = settled.overwritten;

      const handoffGuard = await this.assertHandoffWorktreeUnchanged(job);
      if (!handoffGuard.ok) {
        return { ok: false, reason: handoffGuard.reason };
      }
      const publishTask = this.getTask?.(job.taskId);
      const publishFeatureBranch = job.branch ?? job.taskId;
      const publishFeatureWt = await getGitWorker(root).worktreePath(publishFeatureBranch);
      if (publishTask && publishFeatureWt) {
        const mainBranchAtPublish = await resolveDefaultBranch(root);
        const tomlGuard = await guardStrayRepoosTomlOnTaskBranch(
          publishFeatureWt,
          mainBranchAtPublish,
          publishTask,
        );
        if (!tomlGuard.ok) {
          return { ok: false, reason: tomlGuard.detail };
        }
      }

      // #0820: of main's dirty files, only the ones this merge would OVERWRITE
      // have to move out of the way. git refuses such a merge ("Your local
      // changes ... would be overwritten by merge") but merges every other
      // dirty path untouched, so a dirty file the branch does not change needs
      // no action at all. `settlePublishDirty` decided this BEFORE touching
      // anything, with `git merge-tree` (no working-tree side effect):
      //   - untouched dirty files are checkpoint-committed when they are
      //     server-owned bookkeeping; other paths fail closed;
      //   - the overwritten set is stashed immediately before the merge and
      //     always popped after it, so a merge git would have refused still
      //     lands and the local edit is reapplied on top.
      const untouchedDirty = dirtyOnMain.filter((p) => !overwrittenByMerge.includes(p));

      if (untouchedDirty.length > 0) {
        // Auto-checkpoint selected server-owned churn below. Live tasks'
        // markdown (`work/<id>-*.md`) is the biggest source of this churn
        // (#1020): the server rewrites it on main while the gate runs, and the
        // merge leaves it untouched. It is committed here, preserving every
        // byte, rather than aborting a completed gate. Watchdog-only deltas are
        // already omitted upstream by mainDirtyFilesForCloseOut. Everything
        // else still fails closed.
        //
        // `repoos.toml` gets the same treatment: it's always written whole by
        // the settings API (agent config, maxActiveTasks, etc.), never
        // hand-edited mid-change the way a source file might be, so a dirty
        // moment there is the same class of routine churn, not a signal of
        // in-progress human work.
        //
        // Scoped narrowly — and scoped to `untouchedDirty`: only when EVERY
        // path in this set is a live task markdown file, under one of the
        // managed bookkeeping dirs (inputs/, stories/, reminders/, schedules/),
        // or exactly `repoos.toml` — anything else (source, other config, a
        // stray build artifact) still fails closed exactly as before, since
        // that's genuinely ambiguous and worth a human's attention rather than
        // a blind auto-commit. The overwritten set is deliberately EXCLUDED
        // here: `commitFiles` is scoped to just these paths, so a blocker is
        // never swept into a checkpoint commit that the merge then has to
        // reconcile.
        const churnDirs = bookkeepingDirs(this.config);
        const bookkeepingDirsForChurn = [
          churnDirs.inputsDir,
          churnDirs.storiesDir,
          churnDirs.remindersDir,
          churnDirs.schedulesDir,
        ].map(withDirSlash);
        const isSafeChurn = (p: string): boolean =>
          isTaskMarkdownBookkeepingPath(p, churnDirs.workDir) ||
          bookkeepingDirsForChurn.some((prefix) => p.startsWith(prefix)) ||
          p === "repoos.toml";
        if (untouchedDirty.includes(REPOOS_CONFIG_REL) && dirtyRepoosTomlUnparseable(root)) {
          return {
            ok: false,
            reason:
              "repoos.toml has uncommitted changes that do not parse at publish time; the candidate was NOT merged. Fix repoos.toml on main and retry.",
          };
        }
        const onlySafeChurn = untouchedDirty.every(isSafeChurn);
        if (onlySafeChurn) {
          // A live writer can still hold `index.lock` for a moment. Retry this
          // bounded and log why, rather than losing a completed gate to a
          // transient git lock (#1020).
          let committed = false;
          for (let attempt = 1; attempt <= MAX_PUBLISH_DIRTY_RECHECKS + 1; attempt++) {
            committed = commitFiles(
              root,
              untouchedDirty.map((p) => join(root, p)),
              "chore: checkpoint bookkeeping/config before publish",
            );
            if (committed) break;
            if (attempt <= MAX_PUBLISH_DIRTY_RECHECKS) {
              this.logger?.integration(
                job.taskId,
                "warn",
                `checkpoint commit for main's dirty bookkeeping failed — retrying (attempt ${attempt}/${MAX_PUBLISH_DIRTY_RECHECKS})`,
                { paths: untouchedDirty },
              );
              await delay(PUBLISH_DIRTY_RECHECK_DELAY_MS * attempt);
            }
          }
          if (!committed) {
            return {
              ok: false,
              reason: `main has ${untouchedDirty.length} uncommitted file${untouchedDirty.length === 1 ? "" : "s"} at publish time and the automatic checkpoint commit failed: ${untouchedDirty.slice(0, 8).join(", ")}${untouchedDirty.length > 8 ? ", …" : ""}. The candidate was NOT merged; commit or stash those on main and retry.`,
            };
          }
          if (untouchedDirty.includes(REPOOS_CONFIG_REL)) {
            try {
              const absPath =
                this.getTask?.(job.taskId)?.absPath ??
                findTaskFileById(this.config.root, this.config.workDir, job.taskId);
              if (absPath) {
                patchTaskFile(this.config, absPath, {
                  note: "RepoOS checkpoint-committed repoos.toml on main during close-out",
                });
              }
            } catch (err) {
              console.error(`Could not record repoos.toml checkpoint on task ${job.taskId}:`, err);
            }
          }
        } else {
          return {
            ok: false,
            reason: `main has ${untouchedDirty.length} uncommitted file${untouchedDirty.length === 1 ? "" : "s"} at publish time, so the merge would abort: ${untouchedDirty.slice(0, 8).join(", ")}${untouchedDirty.length > 8 ? ", …" : ""}. The candidate was NOT merged; commit or stash those on main (or use "Commit & continue") and retry.`,
          };
        }
      }

      // Merge candidate to live main. Reuses mergeBranch's tested
      // autoResolve semantics (already used above, in the opposite
      // direction, to merge main into the candidate worktree) instead of a
      // hand-rolled ff-only/no-edit pair with no conflict recovery — that
      // older version left a genuine conflict as a dangling, uncommitted
      // `git merge` on the LIVE main checkout (MERGE_HEAD set, conflict
      // markers on disk) rather than aborting it, so every later retry's
      // dirty-main check just re-discovered the same stuck merge and
      // reported it as generic "uncommitted changes" (task #0338's
      // close-out hit exactly this on a task file — main had picked up
      // its own bookkeeping commits for that same task file while the
      // candidate was in flight, a routine, expected divergence that should
      // never have blocked a merge in the first place).
      // Every configured bookkeeping-directory file keeps MAIN's copy — main is
      // authoritative for task/inputs/stories bookkeeping by publish time
      // (routine writes land there throughout the task's lifetime), the reverse
      // of the validate-phase merge above where the candidate's own file is
      // what's being tested in isolation. Project source and generated-output
      // conflicts are not auto-resolved at publish time.
      // Final cancellation checkpoint before the irreversible merge (#0459):
      // Stop MTD is only safe while main has not yet been mutated.
      if (this.isCancelled(job.taskId)) {
        return { ok: false, cancelled: true, reason: CANCEL_REASON };
      }
      // Last budget checkpoint before the irreversible merge (#0573). This is
      // the final timeout check in the pipeline: once the merge below lands,
      // the job must finish as `done` — the post-merge rebuild and cleanup are
      // deliberately never timed out from under a completed publish.
      if (this.pipelineTimedOut(job)) {
        return this.timeoutResult();
      }

      // #0692 resolution lock: when this candidate resolved an integration
      // conflict, the publication must land the EXACT tree the combined gate
      // validated. A rebuilt candidate (a drift resync, a stray write) at a
      // different tree is untested and must never publish on the strength of
      // the earlier gate — refuse and let the caller reclassify/revalidate.
      const resolutionCheck = await this.assertResolvedTreeUnchanged(job, wtPath);
      if (!resolutionCheck.ok) {
        return { ok: false, reason: resolutionCheck.reason };
      }

      // #0820: move the dirty blockers out of the way so a merge git would
      // otherwise refuse can land. `git stash push` is scoped to exactly these
      // paths, so a dirty file the merge does not touch is never stashed; a
      // failure here leaves the tree untouched and the candidate unmerged.
      let publishStashCreated = false;
      if (overwrittenByMerge.length > 0) {
        const stash = await stashPublishPaths(root, overwrittenByMerge, PUBLISH_STASH_MESSAGE);
        if (!stash.ok) {
          return {
            ok: false,
            reason: `could not set aside main's uncommitted changes to ${overwrittenByMerge.slice(0, 8).join(", ")}${overwrittenByMerge.length > 8 ? ", …" : ""} before merging: ${stash.reason ?? "git stash failed"}. The candidate was NOT merged; commit or stash those on main and retry.`,
          };
        }
        publishStashCreated = stash.created;
      }

      let publishMerge: MergeBranchResult | undefined = undefined;
      let mergeError: unknown = undefined;
      try {
        publishMerge = await retryOnGitLock(
          () =>
            mergeBranch(root, branch, {
              autoResolve: [],
              autoResolveOurs: bookkeepingKeepOursPrefixes(this.config),
            }),
          (r) =>
            !r.merged && isGitLockContention(r.reason ?? "") ? (r.reason ?? "index.lock") : null,
          {
            onRetry: (attempt, text) =>
              this.logger?.integration(
                job.taskId,
                "warn",
                `git lock contention while merging candidate to main — retrying (attempt ${attempt})`,
                { detail: text },
              ),
          },
        );
      } catch (err) {
        mergeError = err;
      }
      // A merge that landed has mutated main even if the pop below fails, so
      // record it before anything else: the outer `finally` must not try to
      // put a hotfix branch back on top of it.
      if (publishMerge?.merged) mergedIntoMain = true;

      // The stash is ALWAYS popped — merge landed, failed, or was cancelled —
      // so local edits are never silently stranded in the stash (#0820). On a
      // pop conflict git keeps the stash on its own; report it, name the
      // preserved edit, and leave the resolution to the user/debugger.
      if (publishStashCreated) {
        const pop = await popPublishStash(root, PUBLISH_STASH_MESSAGE);
        if (!pop.ok) {
          const diff = await publishStashDiff(root, PUBLISH_STASH_MESSAGE);
          const detail = diff
            ? `\n\nStashed local edits (kept in ${pop.ref}):\n${diff.slice(0, 4000)}`
            : "";
          if (pop.conflicts.length > 0) {
            return {
              ok: false,
              reason:
                `merge conflict in ${pop.conflicts.slice(0, 8).join(", ")}${pop.conflicts.length > 8 ? ", …" : ""} — ` +
                "main's uncommitted edits were set aside to run the publish merge and could not be reapplied " +
                `cleanly (publish stash pop conflict). They are kept in ${pop.ref}; nothing was committed or ` +
                `discarded. Resolve the conflict markers in main, then \`git stash drop ${pop.ref}\`.` +
                detail,
            };
          }
          return {
            ok: false,
            reason:
              `could not reapply main's local edits after the publish merge (publish stash pop failed: ` +
              `${pop.reason ?? "unknown error"}). They are kept in ${pop.ref}; nothing was committed or discarded.` +
              detail,
          };
        }
      }
      if (mergeError) throw mergeError;
      if (!publishMerge) {
        return { ok: false, reason: "publish merge did not run" };
      }
      if (!publishMerge.merged) {
        if (publishMerge.conflicts.length > 0) {
          return {
            ok: false,
            reason: `main has a genuine merge conflict with the candidate (not auto-resolvable): ${publishMerge.conflicts.slice(0, 8).join(", ")}${publishMerge.conflicts.length > 8 ? ", …" : ""}. The candidate was NOT merged and the attempt was cleanly aborted; resolve this on the branch (merge main into it) and retry.`,
          };
        }
        // A dirty main that slipped in between the check and the merge
        // surfaces as git's raw "would be overwritten" failure with no
        // conflict list — re-frame as an actionable instruction.
        if (/would be overwritten by merge/i.test(publishMerge.reason ?? "")) {
          return {
            ok: false,
            reason: `main has uncommitted files blocking the merge. The candidate was NOT merged; commit or stash those on main (or use "Commit & continue") and retry.`,
          };
        }
        const lockHint = isGitLockContention(publishMerge.reason ?? "")
          ? " — git held a lock on the index through the retry window; the candidate was NOT merged, and retrying Move to done once the lock clears is safe."
          : "";
        return {
          ok: false,
          reason: `could not merge to main: ${publishMerge.reason ?? "unknown error"}${lockHint}`,
        };
      }

      // #0886: the merge that publishes the task stamps `status: done` in the
      // same commit, BEFORE the post-merge install/rebuild below — that slow
      // window is exactly where the board used to show the task as `inbox`.
      await this.stampPublishedTaskDone(job, publishMerge.ff === true);

      // Guard against the same failure class detectDroppedMerge exists for
      // (#0306/#0307/#0309/#0312, see its docstring above): the autoResolve
      // this merge just used is new here (the old ff-only/no-edit pair had
      // none), so confirm it didn't silently discard real candidate content
      // the way conflict auto-resolution has before. Cheap and specific:
      // only fires when the merge produced no change at all AND the branch
      // still genuinely differs from main.
      const postMergeHead = await runGit(root, ["rev-parse", "HEAD"], 4000);
      if (postMergeHead.status === 0) {
        const dropped = await detectDroppedMerge(
          root,
          mainBranch,
          branch,
          postMergeHead.stdout.trim(),
          currentMainSha,
        );
        if (dropped) {
          return { ok: false, reason: dropped };
        }
      }

      // Keep main's install aligned with the lockfile that just landed (#0674).
      // Earlier merges only installed in throwaway candidates, so the next
      // symlink-main candidate would otherwise build against a stale tree.
      const publishDiffRes = await runGit(
        root,
        ["diff", "--name-only", currentMainSha, "HEAD"],
        10_000,
      );
      if (publishDiffRes.status === 0) {
        const publishedPaths = publishDiffRes.stdout
          .split("\n")
          .map((s) => s.trim())
          .filter(Boolean);
        const headSha = postMergeHead.status === 0 ? postMergeHead.stdout.trim() : currentMainSha;
        const installOutcome = await refreshMainInstallAfterPublish(
          this.config,
          currentMainSha,
          headSha,
          publishedPaths,
          { isCancelled: () => this.isCancelled(job.taskId) },
        );
        if ("cancelled" in installOutcome && installOutcome.cancelled) {
          return { ok: false, cancelled: true, reason: CANCEL_REASON };
        }
        if ("timedOut" in installOutcome && installOutcome.timedOut) {
          return this.timeoutResult();
        }
        if (!("kind" in installOutcome) && !installOutcome.ok) {
          const detail = installOutcome.reason ?? "unknown error";
          // #0886: the merge landed, so the publish stamp already says done.
          // This step failed, so that is not the whole story yet — restore
          // `review` and let the normal retry path re-run the install.
          this.revertPublishedTaskDoneStamp(job);
          return {
            ok: false,
            reason:
              `dependency install failed: ${detail} — the merge to main succeeded but the primary ` +
              "checkout was not refreshed. Refresh the install in main and retry Move to done.",
          };
        }
      }

      // Rebuild the live checkout's dist/ so the running `repoos serve`
      // process (which loads compiled JS at boot and never reloads on its
      // own) has something newer to notice. dist/ is gitignored, so the
      // merge above brought in new source but left dist/ exactly as it was.
      // This runs while rootLock/repoLock are still held (released in the
      // `finally` below), so ReloadManager's closingOut() check correctly
      // parks the resulting build for a user-triggered reload instead of
      // restarting the server out from under this still-running publish.
      // Fail-soft: the merge already succeeded, so a failed rebuild here
      // must not fail the whole publish — it just leaves dist/ stale, the
      // same pre-existing failure mode this is fixing, now at least logged.
      //
      // Skip entirely when there's no package.json: neither `bun run build`
      // nor the `npm run build` fallback can ever succeed without one, so
      // attempting them is two guaranteed-useless subprocess spawns every
      // time — real cost under load, and observed contributing to orphaned
      // build processes outliving a fixture test's own vitest timeout
      // (testTimeout: 15_000 vs. up to 300s per attempt here). Root without
      // a package.json only happens in this orchestrator's own unit-test
      // fixtures (bare git repos with no app to build) — a real repo always
      // has one, so this never skips a build that could have mattered.
      const canBuild = existsSync(join(root, "package.json"));
      let rebuildRes: ProcessRunResult | undefined;
      if (canBuild) {
        rebuildRes = await runProcess("bun", ["run", "build"], {
          cwd: root,
          timeout: 300_000,
        });
        if (commandMissing(rebuildRes)) {
          rebuildRes = await runProcess("npm", ["run", "build"], {
            cwd: root,
            timeout: 300_000,
          });
        }
      }
      if (!canBuild) {
        console.error(
          `Post-merge rebuild of ${root} skipped for task ${job.taskId}: no package.json`,
        );
      } else if (rebuildRes && rebuildRes.status !== 0) {
        console.error(
          `Post-merge rebuild of ${root} failed for task ${job.taskId}: ${tailLine(rebuildRes.stdout, rebuildRes.stderr)}`,
        );
      }

      this.onProgress?.("done");
      return { ok: true };
    } finally {
      // A failed publish must not strand the checkout on `main` (#0643). For a
      // branch-mode hotfix the "task worktree" IS this main checkout sitting on
      // the hotfix branch; publish switched it to `main` to merge. If the merge
      // did not land, put the branch back so the retry's sync phase finds its
      // branch again instead of failing "feature branch … worktree not found"
      // forever. The restore checkout can itself hit a transient lock, so it
      // reuses the same bounded retry. Fail-soft: the publish failure reason is
      // what the user sees either way.
      const branchToRestore = restoreBranch;
      if (
        !mergedIntoMain &&
        branchToRestore &&
        (await getGitWorker(root).currentBranch()) === mainBranch
      ) {
        const restore = await retryOnGitLock(
          () => runGit(root, ["checkout", branchToRestore], 10_000),
          gitRunLockContention,
        );
        if (restore.status === 0) notifyGitMutation(root, "checkout");
      }
      // Always release the lock when done publishing.
      this.rootLock?.release(job.taskId);
      if (this.repoLock) {
        this.repoLock.release(job.taskId);
      }
    }
  }

  private async cleanup(job: IntegrationJob): Promise<{ ok: boolean; reason?: string }> {
    const root = this.config.root;
    const featureBranch = job.branch ?? job.taskId;
    // Prefer SHAs recorded at handoff/sync: cleanup deletes the feature branch,
    // and a retry (or a partial run that deleted the branch before
    // markTaskReleased) must still write merged_commit for dependency proof
    // (#0711). Read both the in-flight job and the durable record — they are
    // usually the same, but a reload can hand the orchestrator a job object
    // that predates a persisted `branchSha`.
    const persistedJob = this.coordinator.getJob(job.taskId);
    const mergedCommit =
      job.branchSha ??
      persistedJob?.branchSha ??
      job.handoffSha ??
      persistedJob?.handoffSha ??
      (await getGitWorker(root).branchCommit(featureBranch));

    // Candidate worktree + throwaway branch.
    this.removeCandidate(job.taskId);

    // Task's feature worktree + branch. The branch was just merged into main, so
    // `-d` is correct; a false return means the worktree is still registered
    // (leak) — log the path so a human/gc can see which one.
    //
    // `removeWorktree` is NOT forced (#0512): it used to be `git worktree
    // remove --force`, which deleted whatever the branch had not committed —
    // work no gate had ever tested, in a task whose last handoff commit may be
    // several review-time fixes old. The merge above only ever carried the
    // branch's COMMITS, so a refusal here means real bytes on disk that the
    // merge did not deliver. Keep the worktree, name the files, and ask a
    // human instead of deleting them silently.
    const mainBranch = (await getGitWorker(root).currentBranch()) ?? "main";
    let removed = removeWorktree(root, featureBranch);
    let stuck = removed ? null : await getGitWorker(root).worktreePath(featureBranch);
    let keptDirtyFiles: string[] = [];
    let couldNotReadWorktreeDirty = false;
    if (stuck) {
      try {
        keptDirtyFiles = await uncommittedWorkFiles(stuck, workFileFilter(this.config), {
          omitWorktreeDeletionsPresentAtRef: featureBranch,
          // The inherited `.env` symlink is RepoOS's own provisioning, not work
          // the merge skipped (#1135). Ignore it (and anything else main
          // gitignores) so a Done card is not held for a file nothing lost.
          ignoreProvisionedFromMain: root,
        });
      } catch (err) {
        couldNotReadWorktreeDirty = true;
        // Unknown ≠ clean. Keep the worktree anyway and say we could not read
        // it, rather than deleting it or pretending it was empty.
        this.logger?.integration(
          job.taskId,
          "warn",
          "could not read the feature worktree's dirty state at close-out — keeping it",
          { branch: featureBranch, reason: (err as Error).message },
        );
      }
      // Half-removed worktrees report many ` D` lines for files still at branch
      // HEAD (#0609). After a successful merge that is not uncommitted work —
      // force-remove the registration instead of needs-input.
      if (
        !couldNotReadWorktreeDirty &&
        keptDirtyFiles.length === 0 &&
        (await getGitWorker(root).isAncestor(root, featureBranch, mainBranch)) === true &&
        removeWorktree(root, featureBranch, { force: true })
      ) {
        stuck = null;
      } else {
        const files = keptDirtyFiles.join(", ");
        this.logger?.integration(
          job.taskId,
          "warn",
          keptDirtyFiles.length > 0
            ? "feature worktree kept — it has uncommitted files the merge did not carry"
            : "feature worktree not removed at close-out",
          { branch: featureBranch, path: stuck, files },
        );
        console.warn(
          keptDirtyFiles.length > 0
            ? `Close-out for ${job.taskId}: feature worktree ${stuck} kept — uncommitted files the merge did not carry: ${files}`
            : `Close-out for ${job.taskId}: feature worktree for ${featureBranch} still registered (${stuck})`,
        );
      }
    }
    // git refuses to delete a branch that is still checked out, so skipping this
    // is what keeps the kept worktree attached to its branch and recoverable.
    if (!stuck) deleteBranch(root, featureBranch);
    pruneWorktrees(root);

    // Mark the task as done in the main checkout.
    //
    // The live index can miss a lookup right after a reload (its in-memory
    // rebuild is not instant, and this cleanup step can land in that window —
    // observed live, 2026-08-15, #0195: publish succeeded, main fast-forwarded
    // to the candidate, but this step silently no-op'd — `task` was undefined,
    // the `if (task)` guard skipped markTaskReleased with no error, and the
    // task sat published-but-not-released until a manual retry). Falling back
    // to a direct on-disk lookup by id makes this step independent of index
    // freshness — the file is exactly what markTaskReleased writes to anyway.
    // Only queue the post-merge summary after the release stamp succeeds: an
    // unreleased task has incomplete facts, and the generator refuses it
    // anyway. A failed stamp here never fails cleanup (the merge already
    // succeeded) — it just skips the queue with a retry pointer.
    let releasedOk = false;
    try {
      const absPath =
        this.getTask?.(job.taskId)?.absPath ??
        findTaskFileById(root, this.config.workDir, job.taskId);
      if (absPath) {
        let stamped = false;
        while (!stamped) {
          stamped = await this.withMainCheckout(
            job.taskId,
            async () => {
              await markTaskReleased(this.config, absPath, mergedCommit);
              // A worktree kept above holds uncommitted work the merge did NOT carry
              // (#0512). The close-out itself succeeded, so this is not a failure to
              // retry — it is a decision for a human, and the flag is how the board
              // surfaces it. Written after `markTaskReleased` so the status write
              // cannot clear it. Best-effort: do not fail the release marking if
              // patchTaskFile throws.
              if (keptDirtyFiles.length > 0) {
                try {
                  const shown = keptDirtyFiles.slice(0, 8);
                  patchTaskFile(this.config, absPath, {
                    needsInput: true,
                    needsInputReason: "closeout-worktree-dirty",
                    needsInputDetail:
                      `the worktree for ${featureBranch} was kept because it had uncommitted changes the ` +
                      `merge did not carry: ${shown.join(", ")}${keptDirtyFiles.length > shown.length ? ", …" : ""}`,
                    note: "close-out kept a worktree with uncommitted changes",
                  });
                } catch (err) {
                  console.error(
                    `Could not patch task ${job.taskId} with dirty-worktree flag:`,
                    err,
                  );
                }
              }
            },
            15_000,
          );
          if (!stamped) {
            await new Promise((resolve) => setTimeout(resolve, 5_000));
          }
        }
        releasedOk = true;
      } else {
        console.error(
          `Could not locate task ${job.taskId} on disk to mark it released — publish succeeded but release marking was skipped`,
        );
      }
    } catch (err) {
      console.error(`Failed to mark task ${job.taskId} as done:`, err);
      // Don't fail cleanup - the important part (merge) already succeeded
    }

    // Post-merge summary (#1041): queue the PM-written summary report. It
    // runs in the background and can only record a visible failed state —
    // the landing above already succeeded and must never be disturbed. Falls
    // back to the task file on disk when the live index misses the task
    // (same fallback as the release stamp above); linked tasks come from a
    // best-effort work-dir scan inside queueTaskSummary.
    try {
      if (!releasedOk) {
        console.error(
          `Post-merge summary skipped for ${job.taskId} — release marking did not succeed; retry with \`repoos summary ${job.taskId}\` after release`,
        );
      } else {
        const summaryTask = this.getTask?.(job.taskId) ?? readTaskFromDisk(this.config, job.taskId);
        if (summaryTask) queueTaskSummary(this.config, summaryTask, []);
        else console.error(`Could not locate task ${job.taskId} for post-merge summary — skipping`);
      }
    } catch (err) {
      console.error(`Could not queue post-merge summary for ${job.taskId}:`, err);
      this.logger?.integration(job.taskId, "warn", "post-merge summary not queued", {
        reason: (err as Error).message,
      });
    }

    // Opportunistic GC: every close-out is a natural moment to reclaim
    // `repoos/integrate/*` candidates that failed jobs left behind (this
    // task's own were just removed above), plus resolved feature worktrees
    // whose branch content is provably represented in main (#1004). It still
    // never touches active/review/human work, unmerged changes, unique dirty
    // files, or worktrees outside RepoOS's managed directory. Also logs a
    // warning with candidate/retained/external counts if the worktree count is
    // over the advisory ceiling. The worker keeps its Git reads off the HTTP
    // thread; the result remains fail-soft and not awaited-critical.
    void sweepAndWarnAsync(this.config, {
      activeJobIds: new Set(
        this.coordinator
          .allJobs()
          .filter((j) => j.phase !== "done" && j.phase !== "failed")
          .map((j) => j.taskId),
      ),
      threshold: this.config.worktreeWarnThreshold,
      log: (level, msg, meta) => this.logger?.integration(job.taskId, level, msg, meta),
    });

    clearWorktreeHandoffProtection(root, this.config.cacheDir ?? ".repoos", job.taskId);
    // Released: the stamp belongs to this task now and must never be reverted.
    this.publishStampedTasks.delete(job.taskId);
    return { ok: true };
  }
}
