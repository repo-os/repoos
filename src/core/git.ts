/**
 * Best-effort git facts. Everything here degrades gracefully: if git is not
 * installed, or the repo isn't a git repo, callers get safe empty values.
 * We shell out rather than depend on a git library (zero deps).
 */
import { createHash, randomUUID } from "node:crypto";
import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  writeFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  statSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { TaskGitInfo } from "./types.js";
import { isLinkedWorktreeRoot, worktreesDir, worktreesInheritEnv } from "./config.js";
import {
  repoosTomlDiffIsAutomaticPauseOnly,
  repoosTomlHasUnparsedContent,
} from "./repoos-toml-runtime-diff.js";
import { isWatchdogCheckWaitTaskDelta } from "./watchdog-task-diff.js";
import { notifyGitMutation, onGitMutation } from "./git-activity.js";
import { trackGitCall } from "./git-inflight.js";
import { isOwnReportPath } from "./report-paths.js";
import {
  isLockfileOnlyConflicts,
  tryCompleteMergeByRegeneratingLockfile,
} from "./lockfile-conflict.js";

// Status is observational. Its optional index refresh can otherwise hold
// index.lock while a handoff stages/commits the same worktree (#0737).
function observationalGitArgs(args: string[]): string[] {
  return args[0] === "status" ? ["--no-optional-locks", ...args] : args;
}

function git(root: string, args: string[], timeoutMs = 4000): string | null {
  try {
    return execFileSync("git", observationalGitArgs(args), {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: timeoutMs,
    }).trim();
  } catch {
    return null;
  }
}

/**
 * Blocking `git` that also hands back the exit status and stderr — `git()`
 * collapses every failure to `null`, which is fine for reads but loses the
 * information `removeWorktree` needs to tell "already gone" from "refused
 * because the branch is checked out elsewhere".
 */
/**
 * A full checkout of a task worktree can take far longer than the 4 s used for
 * ref reads when the machine is busy; killing it half-way leaves a branch with
 * no worktree. Generous, but still bounded because this call is synchronous.
 */
const WORKTREE_ADD_TIMEOUT_MS = 60_000;
/** Direct ref probe when `localBranches` timed out and returned an empty set (#0994). */
const BRANCH_REF_VERIFY_TIMEOUT_MS = 60_000;
const WORKTREE_ADD_LOCK_WAIT_MS = 120_000;
/** Reclaim a lock held by a live pid if creation has not finished in this long (#0994). */
const WORKTREE_ADD_LOCK_STALE_MS = WORKTREE_ADD_TIMEOUT_MS + 60_000;

export function gitCapture(root: string, args: string[], timeoutMs = 4000): GitRun {
  const blocked = refuseCheckGateGit(root, args);
  if (blocked) return blocked;
  const run = spawnSync("git", observationalGitArgs(args), {
    cwd: root,
    encoding: "utf8",
    timeout: timeoutMs,
  });
  const timedOut =
    run.error != null &&
    "code" in run.error &&
    (run.error as NodeJS.ErrnoException).code === "ETIMEDOUT";
  return {
    status: run.status,
    stdout: run.stdout ?? "",
    stderr: run.stderr ?? (run.error ? `${run.error.message}\n` : ""),
    timedOut,
  };
}

/** Test seam for `ensureWorktree` resilience cases (#0994). */
export interface EnsureWorktreeTestSeam {
  gitCapture?: (root: string, args: string[], timeoutMs: number) => GitRun;
  localBranchExists?: (root: string, branch: string) => boolean;
}

let ensureWorktreeTestSeam: EnsureWorktreeTestSeam | null = null;

export function setEnsureWorktreeTestSeam(seam: EnsureWorktreeTestSeam | null): void {
  ensureWorktreeTestSeam = seam;
}

function captureGitForWorktreeAdd(root: string, args: string[], timeoutMs: number): GitRun {
  return (
    ensureWorktreeTestSeam?.gitCapture?.(root, args, timeoutMs) ?? gitCapture(root, args, timeoutMs)
  );
}

/**
 * Whether `branch` exists locally. An empty `localBranches` set may mean a ref-read
 * timeout, not "no branches" — verify the one ref directly before choosing `-b`.
 */
function localBranchExistsForWorktree(root: string, branch: string): boolean {
  if (ensureWorktreeTestSeam?.localBranchExists) {
    return ensureWorktreeTestSeam.localBranchExists(root, branch);
  }
  const listed = localBranches(root);
  if (listed.has(branch)) return true;
  if (listed.size > 0) return false;
  return (
    git(
      root,
      ["rev-parse", "--verify", `refs/heads/${branch}^{commit}`],
      BRANCH_REF_VERIFY_TIMEOUT_MS,
    ) !== null
  );
}

function worktreeAddArgs(root: string, target: string, branch: string): string[] {
  return localBranchExistsForWorktree(root, branch)
    ? ["worktree", "add", target, branch]
    : ["worktree", "add", "-b", branch, target];
}

function worktreeAddLockPath(root: string, branch: string): string {
  const hash = createHash("sha256").update(branch).digest("hex").slice(0, 16);
  return join(root, ".repoos", "worktree-add-locks", hash);
}

function worktreeAddLockIsStale(lockDir: string): boolean {
  const oldEnoughToBeAbandoned = (): boolean => {
    try {
      return Date.now() - statSync(lockDir).mtimeMs > WORKTREE_ADD_LOCK_STALE_MS;
    } catch {
      // The lock may have been released between existsSync and statSync.
      return false;
    }
  };
  try {
    const pid = Number(readFileSync(join(lockDir, "pid"), "utf8"));
    // mkdir(lockDir) and writing its pid are separate filesystem operations.
    // Treat that brief initialization window as held; otherwise a contender
    // can remove a live process's lock before its owner has recorded the pid.
    if (!Number.isInteger(pid) || pid <= 0) return oldEnoughToBeAbandoned();
    if (process.platform !== "win32") {
      const result = spawnSync("ps", ["-o", "stat=", "-p", String(pid)], {
        encoding: "utf8",
        timeout: 1_000,
      });
      if (result.status === 0 && result.stdout.trim()) {
        return result.stdout.trim().startsWith("Z");
      }
    }
    try {
      process.kill(pid, 0);
      const age = Date.now() - statSync(lockDir).mtimeMs;
      return age > WORKTREE_ADD_LOCK_STALE_MS;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ESRCH";
    }
  } catch {
    return oldEnoughToBeAbandoned();
  }
}

/** Cross-process mutex so two starts for the same branch do not both run `-b` (#0994). */
function tryAcquireWorktreeAddLock(root: string, branch: string): (() => void) | null {
  const lockDir = worktreeAddLockPath(root, branch);
  mkdirSync(dirname(lockDir), { recursive: true });
  if (existsSync(lockDir)) {
    try {
      const holder = Number(readFileSync(join(lockDir, "pid"), "utf8"));
      if (Number.isInteger(holder) && holder === process.pid) {
        return () => {
          /* reentrant: outer ensureWorktree still owns release */
        };
      }
    } catch {
      /* fall through to stale handling */
    }
    if (worktreeAddLockIsStale(lockDir)) {
      try {
        rmSync(lockDir, { recursive: true, force: true });
      } catch {
        /* contested */
      }
    }
  }
  try {
    mkdirSync(lockDir);
    writeFileSync(join(lockDir, "pid"), String(process.pid), "utf8");
    return () => {
      try {
        rmSync(lockDir, { recursive: true, force: true });
      } catch {
        /* already gone */
      }
    };
  } catch {
    return null;
  }
}

type WorktreeAddLockWait =
  | { kind: "held"; release: () => void }
  | { kind: "exists" }
  | { kind: "timeout" };

function waitForWorktreeAddLock(root: string, branch: string): WorktreeAddLockWait {
  const deadline = Date.now() + WORKTREE_ADD_LOCK_WAIT_MS;
  const waitBuf = new Int32Array(new SharedArrayBuffer(4));
  while (Date.now() < deadline) {
    if (worktreePaths(root).has(branch)) return { kind: "exists" };
    const lockDir = worktreeAddLockPath(root, branch);
    if (existsSync(lockDir) && worktreeAddLockIsStale(lockDir)) {
      try {
        rmSync(lockDir, { recursive: true, force: true });
      } catch {
        /* contested */
      }
    }
    const release = tryAcquireWorktreeAddLock(root, branch);
    if (release) return { kind: "held", release };
    Atomics.wait(waitBuf, 0, 0, 50);
  }
  if (worktreePaths(root).has(branch)) return { kind: "exists" };
  return { kind: "timeout" };
}

function branchCommitsAheadOfMain(root: string, branch: string): number | null {
  const base = currentBranch(root);
  if (!base) return null;
  const count = git(root, ["rev-list", "--count", `${base}..${branch}`]);
  if (count === null) return null;
  const n = Number(count);
  return Number.isFinite(n) ? n : null;
}

/** Remove a half-made directory; optionally drop an empty orphan branch (#0994). */
function cleanupFailedWorktreeAdd(
  root: string,
  branch: string,
  target: string,
  opts: { deleteOrphanBranch?: boolean } = {},
): void {
  if (existsSync(target)) {
    try {
      rmSync(target, { recursive: true, force: true });
    } catch {
      /* best-effort */
    }
  }
  pruneWorktrees(root);
  if (!opts.deleteOrphanBranch) return;
  if (worktreePaths(root).has(branch)) return;
  const ahead = branchCommitsAheadOfMain(root, branch);
  if (ahead === null || ahead > 0) return;
  deleteBranch(root, branch);
}

/**
 * One-line explanation of a failed `git worktree add`, for `ensureWorktree`'s
 * `reason`. A bare "could not create worktree" made a real close-out failure
 * (#0584) undiagnosable: git's stderr and the timeout case were both dropped.
 */
function worktreeAddFailure(run: GitRun): string {
  const text = run.stderr.trim().split("\n").filter(Boolean).slice(0, 4).join(" ");
  if (text) return text;
  return run.status === null
    ? "git worktree add timed out or was killed (no exit status)"
    : `git worktree add exited ${run.status} with no output`;
}

/**
 * Non-blocking counterpart of `git()`. Lets a caller enriching many tasks
 * (e.g. `buildIndexAsync`) run their git spawns concurrently instead of
 * one at a time on the main thread — each `execFileSync` call above blocks
 * the event loop for the OS round-trip, so N tasks in a `for` loop costs N
 * full serial round-trips no matter how idle the machine is.
 */
export function gitOutputAsync(
  root: string,
  args: string[],
  timeoutMs = 4000,
): Promise<string | null> {
  return gitAsync(root, args, timeoutMs);
}

function gitAsync(
  root: string,
  args: string[],
  timeoutMs = 4000,
  input?: string,
): Promise<string | null> {
  return new Promise((resolve) => {
    const untrack = trackGitCall(root, args);
    const child = execFile(
      "git",
      observationalGitArgs(args),
      { cwd: root, encoding: "utf8", timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 },
      (error, stdout) => {
        untrack();
        resolve(error ? null : stdout.trim());
      },
    );
    if (input !== undefined) {
      child.stdin?.on("error", () => {});
      child.stdin?.end(input);
    }
  });
}

export interface GitRun {
  status: number | null;
  stdout: string;
  stderr: string;
  /** True when the child was SIGKILLed because it exceeded the timeout. */
  timedOut?: boolean;
}

/**
 * Non-blocking `spawn` that resolves with the exit status and captured output.
 * Never throws; a timeout kills the child. Unlike `spawnSync` this does not
 * freeze the server's event loop, so SSE progress events can flush in real
 * time while a long command (merge, build, check) is in flight.
 */
export function runGit(root: string, args: string[], timeout: number): Promise<GitRun> {
  const blocked = refuseCheckGateGit(root, args);
  if (blocked) return Promise.resolve(blocked);
  return new Promise((resolve) => {
    const untrack = trackGitCall(root, args);
    const child = spawn("git", observationalGitArgs(args), { cwd: root });
    let stdout = "";
    let stderr = "";
    let timer: ReturnType<typeof setTimeout> | undefined;
    let settled = false;
    let timedOut = false;
    const finish = (status: number | null): void => {
      if (settled) return;
      settled = true;
      untrack();
      if (timer) clearTimeout(timer);
      resolve({ status, stdout, stderr, timedOut });
    };
    child.stdout.on("data", (d: Buffer) => (stdout += d.toString("utf8")));
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString("utf8")));
    child.on("error", (err: Error) => {
      stderr += `${err.message}\n`;
      finish(null);
    });
    child.on("close", (code: number | null) => finish(code));
    timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeout);
  });
}

/**
 * Does git's output describe transient lock contention rather than a real
 * failure? `git` refuses to start a write while another process (or a stale
 * fsmonitor/daemon) holds `<gitdir>/index.lock`:
 *
 *   fatal: Unable to create '/repo/.git/index.lock': File exists.
 *
 * A lock is normally held for milliseconds, so the close-out retries briefly
 * instead of failing a whole publish on it (observed on #0642, where the lock
 * was already gone by the time the failure was inspected, leaving only
 * `fsmonitor` daemons running and no known holder).
 */
export function isGitLockContention(text: string): boolean {
  return /Unable to create [^\n]*\.lock|Another git process seems to be running|index\.lock/i.test(
    text,
  );
}

let gitLockFailureSink: ((root: string, message: string, detail: string) => void) | null = null;

/** Install the server's durable logging hook for fail-soft bookkeeping commits. */
export function setGitLockFailureSink(
  sink: ((root: string, message: string, detail: string) => void) | null,
): void {
  gitLockFailureSink = sink;
}

/** Verdict from the check-gate commit hook (#1061). */
export type CheckGateCommitVerdict = "proceed" | "defer" | "refuse";

export type CheckGateCommitHook = (args: {
  boardRoot: string;
  cacheDir: string;
  commitRoot: string;
  relPaths: string[];
  absPaths: string[];
  message: string;
}) => CheckGateCommitVerdict;

let checkGateCommitHook: CheckGateCommitHook | null = null;

/** Server installs this to defer or refuse commits during an active check gate. */
export function setCheckGateCommitHook(hook: CheckGateCommitHook | null): void {
  checkGateCommitHook = hook;
}

/** Refuse selected git commands against a gated worktree (#1061). */
export type CheckGateGitRefusal = (cwd: string, args: readonly string[]) => string | undefined;

let checkGateGitRefusal: CheckGateGitRefusal | null = null;

export function setCheckGateGitRefusal(hook: CheckGateGitRefusal | null): void {
  checkGateGitRefusal = hook;
}

function refuseCheckGateGit(cwd: string, args: string[]): GitRun | null {
  const refusal = checkGateGitRefusal?.(cwd, args);
  if (!refusal) return null;
  return { status: 1, stdout: "", stderr: `${refusal}\n`, timedOut: false };
}

/** `retryOnGitLock` predicate for a raw `runGit` result: the lock text, or null. */
export function gitRunLockContention(r: { status: number | null; stderr: string }): string | null {
  return r.status !== 0 && isGitLockContention(r.stderr) ? r.stderr : null;
}

export interface GitLockRetryOptions {
  /** Total attempts including the first. Default 5. */
  attempts?: number;
  /** Base backoff; retry N waits `baseDelayMs * N`. Default 100ms. */
  baseDelayMs?: number;
  /** Called before each retry with the 1-based retry number and the lock text. */
  onRetry?: (attempt: number, text: string) => void;
}

/**
 * Retry `fn` while it reports git lock contention, with a short bounded
 * backoff. `lockText` returns the lock explanation when the result is a
 * contention failure and `null` for anything else (success, a real error), so
 * this never retries an unrelated failure and never loops forever.
 *
 * Shared by the write operations in the close-out publish path (#0643): the
 * holder is usually a short-lived fsmonitor/task-file commit, so a few hundred
 * milliseconds of patience turns a spurious publish failure into a success.
 */
export async function retryOnGitLock<T>(
  fn: () => Promise<T>,
  lockText: (result: T) => string | null,
  opts: GitLockRetryOptions = {},
): Promise<T> {
  const attempts = Math.max(1, opts.attempts ?? 5);
  const baseDelayMs = Math.max(0, opts.baseDelayMs ?? 100);
  let result = await fn();
  for (let attempt = 1; attempt < attempts; attempt++) {
    const text = lockText(result);
    if (!text) break;
    opts.onRetry?.(attempt, text);
    await new Promise((resolve) => setTimeout(resolve, baseDelayMs * attempt));
    result = await fn();
  }
  return result;
}

export function isGitRepo(root: string): boolean {
  return git(root, ["rev-parse", "--is-inside-work-tree"]) === "true";
}

/** True when `root` is a worktree top-level, not a subdirectory inside one. */
function isGitRepositoryRoot(root: string): boolean {
  if (git(root, ["rev-parse", "--is-inside-work-tree"]) !== "true") return false;
  const top = git(root, ["rev-parse", "--show-toplevel"]);
  if (!top) return false;
  try {
    return realpathSync(root) === realpathSync(top);
  } catch {
    return resolve(root) === resolve(top);
  }
}

export function currentBranch(root: string): string | null {
  if (git(root, ["rev-parse", "--is-inside-work-tree"]) !== "true") return null;
  const abbrev = git(root, ["rev-parse", "--abbrev-ref", "HEAD"]);
  if (abbrev && abbrev !== "HEAD") return abbrev;
  // Unborn branch: rev-parse fails until the first commit; symbolic-ref still
  // names the branch (main/master).
  return git(root, ["symbolic-ref", "--short", "HEAD"]) || null;
}

/** True when git can commit with configured identity (config or env vars). */
export function gitIdentityConfigured(root: string, env: NodeJS.ProcessEnv = process.env): boolean {
  if (gitConfig(root, "user.name") && gitConfig(root, "user.email")) return true;
  const authorName = env.GIT_AUTHOR_NAME?.trim();
  const authorEmail = env.GIT_AUTHOR_EMAIL?.trim();
  const committerName = env.GIT_COMMITTER_NAME?.trim();
  const committerEmail = env.GIT_COMMITTER_EMAIL?.trim();
  return Boolean(authorName && authorEmail && committerName && committerEmail);
}

/** ISO-8601 commit date of HEAD at `root` (a worktree or the main checkout), or null. */
export function headCommitISO(root: string): string | null {
  return git(root, ["log", "-1", "--format=%cI"]) || null;
}

/** All local branch facts needed by the board, from one `for-each-ref` pass. */
export interface BranchRefSnapshot {
  branches: Set<string>;
  heads: Map<string, string>;
  aheadCounts: Map<string, number>;
}

function branchRefArgs(base: string | null): string[] {
  return [
    "for-each-ref",
    `--format=%(refname:short) %(objectname)${base ? ` %(ahead-behind:${base})` : ""}`,
    "refs/heads/",
  ];
}

function parseBranchRefs(out: string | null): BranchRefSnapshot {
  const branches = new Set<string>();
  const heads = new Map<string, string>();
  const aheadCounts = new Map<string, number>();
  if (!out) return { branches, heads, aheadCounts };
  for (const line of out.split("\n")) {
    const parts = line.trim().split(/\s+/);
    const branch = parts[0];
    if (!branch) continue;
    branches.add(branch);
    if (parts[1]) heads.set(branch, parts[1]);
    const ahead = Number(parts[2]);
    if (parts[2] !== undefined && Number.isFinite(ahead)) aheadCounts.set(branch, ahead);
  }
  return { branches, heads, aheadCounts };
}

function cloneBranchRefs(snapshot: BranchRefSnapshot): BranchRefSnapshot {
  return {
    branches: new Set(snapshot.branches),
    heads: new Map(snapshot.heads),
    aheadCounts: new Map(snapshot.aheadCounts),
  };
}

/** Set of local branch names, fetched once and reused across tasks. */
export function localBranches(root: string): Set<string> {
  return branchRefSnapshot(root, null).branches;
}

/** Synchronous CLI counterpart of `branchRefSnapshotAsync`. */
export function branchRefSnapshot(root: string, base: string | null): BranchRefSnapshot {
  return parseBranchRefs(git(root, branchRefArgs(base), base ? 60_000 : 4000));
}

const branchRefsCache = new Map<string, { fingerprint: string; snapshot: BranchRefSnapshot }>();
const mergedBranchesCache = new Map<string, Set<string>>();

/** Invalidate ref-derived reads after a ref/HEAD write. There is deliberately no TTL. */
export function invalidateGitReadCaches(root: string): void {
  const prefix = `${root}\0`;
  for (const key of branchRefsCache.keys()) if (key.startsWith(prefix)) branchRefsCache.delete(key);
  for (const key of mergedBranchesCache.keys())
    if (key.startsWith(prefix)) mergedBranchesCache.delete(key);
}

onGitMutation((root) => invalidateGitReadCaches(root));

/**
 * Non-blocking branch names, object ids and ahead counts in ONE git query.
 * The cache is invalidated by `invalidateGitReadCaches` on ref/HEAD changes;
 * `fingerprint` is an additional caller-supplied worktree-HEAD guard.
 */
export async function branchRefSnapshotAsync(
  root: string,
  base: string | null,
  fingerprint = "",
): Promise<BranchRefSnapshot> {
  const key = `${root}\0${base ?? ""}`;
  const hit = branchRefsCache.get(key);
  if (hit && hit.fingerprint === fingerprint) return cloneBranchRefs(hit.snapshot);
  if (hit) mergedBranchesCache.delete(key);
  const withAhead = await gitAsync(root, branchRefArgs(base), base ? 60_000 : 4000);
  const refs = withAhead ?? (base ? await gitAsync(root, branchRefArgs(null), 4000) : null);
  const snapshot = parseBranchRefs(refs);
  if (base) await fillMissingAheadCounts(root, base, snapshot);
  branchRefsCache.set(key, { fingerprint, snapshot });
  return cloneBranchRefs(snapshot);
}

/**
 * `%(ahead-behind:)` is empty on git before 2.41 and when the merge base cannot
 * be computed. Missing must not become "0 ahead" or a branch with real commits
 * reads clean. The merged-branch query provides the same zero/nonzero
 * information needed by worktree dirtiness without a per-branch process.
 */
async function fillMissingAheadCounts(
  root: string,
  base: string,
  snapshot: BranchRefSnapshot,
): Promise<void> {
  const missing = [...snapshot.branches].filter(
    (branch) => branch !== base && !snapshot.aheadCounts.has(branch),
  );
  if (missing.length === 0) return;
  const merged = await mergedBranchesAsync(root, base);
  for (const branch of missing) snapshot.aheadCounts.set(branch, merged.has(branch) ? 0 : 1);
}

/** Commits-ahead count for every local branch relative to `base`, in one query. */
export function branchAheadCounts(root: string, base: string | null): Map<string, number> {
  return branchRefSnapshot(root, base).aheadCounts;
}

export async function branchAheadCountsAsync(
  root: string,
  base: string | null,
  fingerprint = "",
): Promise<Map<string, number>> {
  if (!base) return new Map();
  return (await branchRefSnapshotAsync(root, base, fingerprint)).aheadCounts;
}

/** Branch tips already merged into `base`, from one `git branch --merged` call. */
export function mergedBranches(root: string, base: string): Set<string> {
  const out = git(root, ["branch", "--merged", base, "--format=%(refname:short)"]);
  return new Set(
    (out ?? "")
      .split("\n")
      .map((branch) => branch.trim())
      .filter(Boolean),
  );
}

export async function mergedBranchesAsync(root: string, base: string): Promise<Set<string>> {
  const key = `${root}\0${base}`;
  const hit = mergedBranchesCache.get(key);
  if (hit) return new Set(hit);
  const out = await gitAsync(root, ["branch", "--merged", base, "--format=%(refname:short)"]);
  const merged = new Set(
    (out ?? "")
      .split("\n")
      .map((branch) => branch.trim())
      .filter(Boolean),
  );
  mergedBranchesCache.set(key, merged);
  return new Set(merged);
}

const reachableCommitsCache = new Map<string, Set<string>>();

/** Batch arbitrary commit checks; no process count depends on the number of tasks. */
export async function commitAncestrySnapshotAsync(
  root: string,
  commits: string[],
  baseCommit: string,
): Promise<Map<string, boolean | null>> {
  const wanted = [...new Set(commits)];
  const result = new Map<string, boolean | null>(wanted.map((sha) => [sha, null]));
  if (!wanted.length) return result;
  const key = `${root}\0${baseCommit}`;
  let reachable = reachableCommitsCache.get(key);
  if (!reachable) {
    const out = await gitAsync(root, ["rev-list", baseCommit, "--"], 60_000);
    if (out === null) return result;
    reachable = new Set(out.split("\n").filter(Boolean));
    // Object ids are immutable: branch-only mutations can reuse this set.
    for (const oldKey of reachableCommitsCache.keys()) {
      if (oldKey.startsWith(`${root}\0`)) reachableCommitsCache.delete(oldKey);
    }
    reachableCommitsCache.set(key, reachable);
  }
  // A missing object is cancelled, while an existing unmerged commit is waiting.
  // Batch-check accepts stdin so the argv size stays bounded on large boards.
  const out = await gitAsync(
    root,
    ["cat-file", "--batch-check=%(objectname) %(objecttype)"],
    60_000,
    `${wanted.join("\n")}\n`,
  );
  if (out === null) return result;
  const rows = out.split("\n");
  wanted.forEach((sha, index) => {
    const [oid, type] = (rows[index] ?? "").split(" ");
    if (type === "commit") result.set(sha, reachable.has(oid));
  });
  return result;
}

/** Last commit subject + ISO date touching a specific file. */
export function lastCommitForFile(
  root: string,
  relPath: string,
): { subject: string | null; date: string | null } {
  const out = git(root, ["log", "-1", "--format=%s%x00%cI", "--", relPath]);
  if (!out) return { subject: null, date: null };
  const [subject, date] = out.split("\u0000");
  return { subject: subject || null, date: date || null };
}

/** Async counterpart of lastCommitForFile - see gitAsync. */
export async function lastCommitForFileAsync(
  root: string,
  relPath: string,
): Promise<{ subject: string | null; date: string | null }> {
  const out = await gitAsync(root, ["log", "-1", "--format=%s%x00%cI", "--", relPath]);
  if (!out) return { subject: null, date: null };
  const [subject, date] = out.split("\u0000");
  return { subject: subject || null, date: date || null };
}

export type LastCommit = { subject: string | null; date: string | null };

const DIR_LOG_REC = "\x1e";
const DIR_LOG_FLD = "\x1f";

/** Args for a single `git log` pass that reports the last commit per file. */
function dirLogArgs(relDir: string, range?: string): string[] {
  return [
    // Unicode-safe paths; never abbreviate task filenames.
    "-c",
    "core.quotePath=false",
    "log",
    // A rename would list only the new path anyway; skip the extra diffing.
    "--no-renames",
    // Print `--name-only` paths relative to cwd (== root) so they match
    // `Task.path`, not relative to the repo toplevel when root is a subdir.
    "--relative",
    `--format=${DIR_LOG_REC}%s${DIR_LOG_FLD}%cI`,
    "--name-only",
    ...(range ? [range] : []),
    "--",
    relDir,
  ];
}

function parseDirLog(out: string | null): Map<string, LastCommit> {
  const map = new Map<string, LastCommit>();
  if (!out) return map;
  // Newest commit first: the first chunk that touches a path wins.
  for (const chunk of out.split(DIR_LOG_REC)) {
    if (!chunk) continue;
    const nl = chunk.indexOf("\n");
    const header = nl === -1 ? chunk : chunk.slice(0, nl);
    const sep = header.indexOf(DIR_LOG_FLD);
    const subject = (sep === -1 ? header : header.slice(0, sep)) || null;
    const date = (sep === -1 ? "" : header.slice(sep + 1)) || null;
    if (nl === -1) continue;
    for (const line of chunk.slice(nl + 1).split("\n")) {
      const path = line.trim();
      if (!path || map.has(path)) continue;
      map.set(path, { subject, date });
    }
  }
  return map;
}

/**
 * A full `git log --name-only -- <dir>` walks every commit that ever touched
 * the directory. For `work/` that is 20k+ bookkeeping commits and takes about
 * 5 s of CPU, which is longer than git()'s 4 s timeout: the walk was killed and
 * returned nothing on EVERY index refresh, burning a core each time (the
 * 2026-10-25 UI stalls). So the result is cached per (root, dir) against HEAD
 * and only the commits since the cached HEAD are walked on later refreshes
 * (milliseconds). The first walk and any non-fast-forward move of HEAD use a
 * long timeout so they can finish once.
 */
const FULL_DIR_LOG_TIMEOUT_MS = 120_000;
const dirLogCache = new Map<string, { head: string; map: Map<string, LastCommit> }>();
const dirLogInflight = new Map<string, Promise<Map<string, LastCommit>>>();

type DirLogEntry = { head: string; map: Map<string, LastCommit> };

function dirLogCachePath(root: string, relDir: string): string {
  const key = createHash("sha256").update(relDir).digest("hex");
  return join(root, ".repoos", "cache", `dir-log-${key}.json`);
}

function loadDirLogCache(root: string, relDir: string): DirLogEntry | undefined {
  try {
    const data = JSON.parse(readFileSync(dirLogCachePath(root, relDir), "utf8"));
    if (data.version !== 1 || typeof data.head !== "string" || !Array.isArray(data.rows)) return;
    if (
      !data.rows.every(
        (row: unknown) =>
          Array.isArray(row) &&
          row.length === 2 &&
          typeof row[0] === "string" &&
          row[1] &&
          (row[1].subject === null || typeof row[1].subject === "string") &&
          (row[1].date === null || typeof row[1].date === "string"),
      )
    )
      return;
    return { head: data.head, map: new Map(data.rows) };
  } catch {
    return undefined;
  }
}

function saveDirLogCache(root: string, relDir: string, entry: DirLogEntry): void {
  const path = dirLogCachePath(root, relDir);
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    mkdirSync(dirname(path), { recursive: true });
    // Cache creation must not dirty a checkout that has no RepoOS ignore rules.
    // Preserve any existing owner-supplied ignore file.
    try {
      writeFileSync(join(dirname(path), ".gitignore"), "*\n", { flag: "wx" });
    } catch {
      /* exists/read-only */
    }
    writeFileSync(
      temporary,
      JSON.stringify({ version: 1, head: entry.head, rows: [...entry.map] }),
    );
    renameSync(temporary, path);
  } catch {
    // Cache persistence is best effort (read-only repos still work).
  } finally {
    try {
      rmSync(temporary, { force: true });
    } catch {
      /* best effort */
    }
  }
}

function mergeDirLog(
  cached: Map<string, LastCommit>,
  newer: Map<string, LastCommit>,
): Map<string, LastCommit> {
  const merged = new Map(cached);
  for (const [path, commit] of newer) merged.set(path, commit);
  return merged;
}

/**
 * Last commit subject + ISO date for EVERY tracked file under `relDir`, in a
 * SINGLE `git log` pass (then incrementally, see above). The indexer needs this
 * for every task file; calling `lastCommitForFile` per task instead runs one
 * full history walk per file, which was a large share of RepoOS's slow index
 * build at 200+ tasks (#0271 follow-up). Keys are paths relative to `root`,
 * matching `Task.path`. Fail-soft: an empty map when git is missing or the walk
 * fails.
 */
export function lastCommitsForDir(root: string, relDir: string): Map<string, LastCommit> {
  const head = git(root, ["rev-parse", "HEAD"]);
  if (!head) return parseDirLog(git(root, dirLogArgs(relDir)));
  const key = `${root}\0${relDir}`;
  const cached = dirLogCache.get(key) ?? loadDirLogCache(root, relDir);
  if (cached) dirLogCache.set(key, cached);
  if (cached && cached.head === head) return new Map(cached.map);
  let map: Map<string, LastCommit> | null = null;
  if (cached && git(root, ["merge-base", "--is-ancestor", cached.head, head]) !== null) {
    const out = git(root, dirLogArgs(relDir, `${cached.head}..${head}`));
    if (out !== null) map = mergeDirLog(cached.map, parseDirLog(out));
  }
  if (!map) {
    const out = git(root, dirLogArgs(relDir, head), FULL_DIR_LOG_TIMEOUT_MS);
    if (out === null) return new Map();
    map = parseDirLog(out);
  }
  dirLogCache.set(key, { head, map });
  saveDirLogCache(root, relDir, { head, map });
  return new Map(map);
}

/** Async counterpart of `lastCommitsForDir` - see `gitAsync`. */
export async function lastCommitsForDirAsync(
  root: string,
  relDir: string,
  sampledHead?: string,
): Promise<Map<string, LastCommit>> {
  // Share one walk between callers that refresh at the same moment, so a burst
  // of index refreshes does not start several multi-second history walks.
  const flightKey = `${root}\0${relDir}`;
  const running = dirLogInflight.get(flightKey);
  if (running) return new Map(await running);
  const walk = lastCommitsForDirAsyncUncoalesced(root, relDir, sampledHead);
  dirLogInflight.set(flightKey, walk);
  try {
    return new Map(await walk);
  } finally {
    if (dirLogInflight.get(flightKey) === walk) dirLogInflight.delete(flightKey);
  }
}

async function lastCommitsForDirAsyncUncoalesced(
  root: string,
  relDir: string,
  sampledHead?: string,
): Promise<Map<string, LastCommit>> {
  const head = sampledHead ?? (await gitAsync(root, ["rev-parse", "HEAD"]));
  if (!head) return parseDirLog(await gitAsync(root, dirLogArgs(relDir)));
  const key = `${root}\0${relDir}`;
  const cached = dirLogCache.get(key) ?? loadDirLogCache(root, relDir);
  if (cached) dirLogCache.set(key, cached);
  if (cached && cached.head === head) return new Map(cached.map);
  let map: Map<string, LastCommit> | null = null;
  if (
    cached &&
    (await gitAsync(root, ["merge-base", "--is-ancestor", cached.head, head])) !== null
  ) {
    const out = await gitAsync(root, dirLogArgs(relDir, `${cached.head}..${head}`));
    if (out !== null) map = mergeDirLog(cached.map, parseDirLog(out));
  }
  if (!map) {
    const out = await gitAsync(root, dirLogArgs(relDir, head), FULL_DIR_LOG_TIMEOUT_MS);
    if (out === null) return new Map();
    map = parseDirLog(out);
  }
  dirLogCache.set(key, { head, map });
  saveDirLogCache(root, relDir, { head, map });
  return new Map(map);
}

/**
 * Turn on git's own fast-status machinery for `root` (and, since worktrees
 * share `.git/config`, every task worktree cut from it). RepoOS runs
 * `git status --porcelain` once per task worktree on every index build; on a
 * large monorepo each of those is a full tree stat-walk. `core.fsmonitor`
 * lets git's builtin file-system-monitor daemon (git ≥ 2.37, macOS/Windows/
 * Linux) skip unchanged directories, and `core.untrackedCache` caches the
 * per-directory untracked-file scan. Both are opt-in per repo and safe:
 * git falls back to a full scan if the daemon is unavailable.
 *
 * Idempotent and best-effort. Existing values, including an explicit false,
 * belong to the repository owner and are never overwritten.
 *
 * Off unless `git.tuneForScale` is true. The 2026-10-25 incident (#0958)
 * showed one fsmonitor daemon per worktree driving `fseventsd` to a full CPU
 * and more than 1 GB of memory; `git status` is already fast enough without
 * the daemon on a typical RepoOS checkout. Callers gate with
 * `shouldTuneRepoForScaleAtStartup` so preview servers and linked worktrees
 * do not rewrite shared `.git/config` or spawn another daemon per checkout.
 */
export interface TuneRepoForScaleStartupOptions {
  root: string;
  tuneForScale?: boolean;
  /** `REPOOS_PREVIEW_CHILD=1` — a managed preview/shot child server. */
  previewChild?: boolean;
  /** `--preview-overrides` (or an applied `[preview.*]` overlay) is active. */
  previewOverrides?: boolean;
}

export function shouldTuneRepoForScaleAtStartup(opts: TuneRepoForScaleStartupOptions): boolean {
  if (opts.tuneForScale !== true) return false;
  if (opts.previewChild) return false;
  if (opts.previewOverrides) return false;
  if (isLinkedWorktreeRoot(opts.root)) return false;
  return true;
}

export function tuneRepoForScale(root: string, enabled = true): void {
  if (!enabled || !isGitRepo(root)) return;
  for (const [key, value] of [
    ["core.fsmonitor", "true"],
    ["core.untrackedCache", "true"],
  ]) {
    try {
      if (git(root, ["config", "--get", key]) !== null) continue;
      git(root, ["config", key, value]);
    } catch {
      /* best-effort: an old git or a read-only .git/config just means no speedup */
    }
  }
}

/** Stop the fsmonitor daemon attached to a checkout before removing it. */
export function stopFsmonitorDaemon(worktree: string, run: typeof spawnSync = spawnSync): void {
  try {
    run("git", ["fsmonitor--daemon", "stop"], {
      cwd: worktree,
      encoding: "utf8",
      stdio: "ignore",
      timeout: 4000,
    });
  } catch {
    /* daemon may be unsupported or already stopped */
  }
}

/**
 * True when git tracks `relPath` in the checkout at `root` and its working
 * copy matches HEAD — i.e. whatever the file currently shows is backed by a
 * commit, not a stray mid-edit. Untracked or dirty files return false.
 * Used to prove a worktree's committed task-file state before trusting it.
 */
export function fileCommittedClean(root: string, relPath: string): boolean {
  const status = git(root, ["status", "--porcelain", "--", relPath]);
  if (status === null || status !== "") return false;
  return lastCommitForFile(root, relPath).subject !== null;
}

export function emptyGitInfo(): TaskGitInfo {
  return {
    branchExists: false,
    worktreeExists: false,
    lastCommit: null,
    lastCommitAt: null,
    worktreePath: null,
    dirty: false,
  };
}

export interface EnsureWorktreeResult {
  ok: boolean;
  /** Absolute path of the working directory the agent should use. */
  path: string;
  /** True when a brand-new worktree was created. */
  created: boolean;
  /** Human-readable failure reason (when not ok). */
  reason?: string;
}

export interface WorktreeEntry {
  /** Absolute path of the linked worktree. */
  path: string;
  /** The commit SHA the worktree currently has checked out. */
  head: string;
}

/**
 * Branch -> { path, head } for every registered linked worktree, derived from
 * a single `git worktree list --porcelain`. Empty map when git is missing.
 * Callers resolving several branches at once (indexer, live index) MUST call
 * this once and reuse the map — every call shells out to git.
 *
 * `head` lets a caller skip an expensive per-worktree `git status` when the
 * worktree has not moved since a cached check (see the indexer's worktree
 * dirty-status cache).
 */
function parseWorktreeList(out: string | null): Map<string, WorktreeEntry> {
  const map = new Map<string, WorktreeEntry>();
  if (!out) return map;
  let path: string | null = null;
  let head = "";
  for (const line of out.split("\n")) {
    if (line.startsWith("worktree ")) {
      path = line.slice("worktree ".length).trim();
      head = "";
    } else if (line.startsWith("HEAD ")) {
      head = line.slice("HEAD ".length).trim();
    } else if (path && line.startsWith("branch refs/heads/")) {
      map.set(line.slice("branch refs/heads/".length).trim(), { path, head });
      path = null;
      head = "";
    }
  }
  return map;
}

export function worktreeList(root: string): Map<string, WorktreeEntry> {
  return parseWorktreeList(git(root, ["worktree", "list", "--porcelain"]));
}

export async function worktreeListAsync(root: string): Promise<Map<string, WorktreeEntry>> {
  return parseWorktreeList(await gitAsync(root, ["worktree", "list", "--porcelain"]));
}

export interface WorktreeInfo {
  /** Absolute path of the linked worktree (as git reports it). */
  path: string;
  /** Checked-out branch, or null for a detached HEAD. */
  branch: string | null;
  /** The commit SHA the worktree currently has checked out. */
  head: string;
  /** True for the repository's own main checkout (`git worktree list` lists it first). */
  isMain: boolean;
  /** True for a bare repository entry. */
  isBare: boolean;
}

/**
 * Every entry from `git worktree list --porcelain`, including detached-HEAD and
 * bare entries that `worktreeList` (branch-keyed) necessarily drops. The garbage
 * collector needs the full picture so it can also prune worktrees that lost
 * their branch ref. Empty when git is missing.
 */
function parseWorktreeInfos(out: string | null): WorktreeInfo[] {
  const infos: WorktreeInfo[] = [];
  if (!out) return infos;
  let cur: Partial<WorktreeInfo> | null = null;
  const flush = (): void => {
    if (cur?.path) {
      infos.push({
        path: cur.path,
        branch: cur.branch ?? null,
        head: cur.head ?? "",
        isMain: infos.length === 0,
        isBare: cur.isBare ?? false,
      });
    }
    cur = null;
  };
  for (const line of out.split("\n")) {
    if (line.startsWith("worktree ")) {
      flush();
      cur = { path: line.slice("worktree ".length).trim() };
    } else if (!cur) {
      continue;
    } else if (line.startsWith("HEAD ")) {
      cur.head = line.slice("HEAD ".length).trim();
    } else if (line.startsWith("branch refs/heads/")) {
      cur.branch = line.slice("branch refs/heads/".length).trim();
    } else if (line.trim() === "bare") {
      cur.isBare = true;
    }
  }
  flush();
  return infos;
}

export function listWorktrees(root: string): WorktreeInfo[] {
  return parseWorktreeInfos(git(root, ["worktree", "list", "--porcelain"]));
}

export async function listWorktreesAsync(root: string): Promise<WorktreeInfo[]> {
  return parseWorktreeInfos(await gitAsync(root, ["worktree", "list", "--porcelain"]));
}

/**
 * Branch -> worktree path for every registered linked worktree. Thin
 * projection of `worktreeList` kept for the many callers that only need the
 * path; prefer `worktreeList` when you also want the checked-out SHA.
 */
export function worktreePaths(root: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const [branch, entry] of worktreeList(root)) map.set(branch, entry.path);
  return map;
}

/**
 * Absolute path of the worktree that has `branch` checked out, or null when the
 * branch has no linked worktree (or git is missing). The main checkout's own
 * branch resolves to the repo root. Uses `git worktree list --porcelain` —
 * never string concatenation — so branch names with `/` and exotic characters
 * resolve correctly.
 */
export function worktreePathForBranch(root: string, branch: string): string | null {
  return worktreePaths(root).get(branch) ?? null;
}

export async function worktreePathForBranchAsync(
  root: string,
  branch: string,
): Promise<string | null> {
  return (await worktreeListAsync(root)).get(branch)?.path ?? null;
}

export async function currentBranchAsync(root: string): Promise<string | null> {
  return (await listWorktreesAsync(root)).find((worktree) => worktree.isMain)?.branch ?? null;
}

export interface RepoGitOverview {
  useGit: boolean;
  /** HEAD of the queried checkout, including detached linked worktrees. */
  head: string | null;
  baseBranch: string | null;
  branches: Set<string>;
  heads: Map<string, string>;
  aheadCounts: Map<string, number>;
  mergedBranches: Set<string>;
  worktrees: Map<string, WorktreeEntry>;
  fingerprint: string;
}

/** One worktree-list, ref snapshot and merged-branch query shared by board consumers. */
export async function repoGitOverviewAsync(root: string): Promise<RepoGitOverview> {
  const infos = await listWorktreesAsync(root);
  if (infos.length === 0) {
    return {
      useGit: false,
      head: null,
      baseBranch: null,
      branches: new Set(),
      heads: new Map(),
      aheadCounts: new Map(),
      mergedBranches: new Set(),
      worktrees: new Map(),
      fingerprint: "",
    };
  }
  let checkoutRoot = root;
  try {
    checkoutRoot = realpathSync(root);
  } catch {
    /* keep the configured root */
  }
  const head = infos.find((info) => info.path === root || info.path === checkoutRoot)?.head || null;
  const worktrees = new Map<string, WorktreeEntry>();
  for (const info of infos) {
    if (info.branch) worktrees.set(info.branch, { path: info.path, head: info.head });
  }
  const baseBranch = infos.find((info) => info.isMain)?.branch ?? null;
  const fingerprint = infos
    .map((info) => `${info.branch ?? ""}:${info.head}`)
    .sort()
    .join(",");
  const refs = await branchRefSnapshotAsync(root, baseBranch, fingerprint);
  const merged = baseBranch ? await mergedBranchesAsync(root, baseBranch) : new Set<string>();
  return {
    useGit: true,
    head,
    baseBranch,
    worktrees,
    fingerprint,
    ...refs,
    mergedBranches: merged,
  };
}

/**
 * The main checkout's absolute path for the repo containing `root`: `root`
 * itself when it IS the main checkout (or git can't tell us), the main
 * worktree's path when `root` is a linked worktree. `git worktree list`
 * always prints the main worktree (or the bare repo) as its first entry.
 *
 * Used by the check-run history (#0564 review): a standalone `repoos check`
 * inside a task worktree must write its row to the MAIN checkout's
 * `.repoos/checks.db` — the one store the running server reads — not a
 * per-worktree file nobody lists. Fail-soft: any git trouble yields `root`.
 */
export function mainCheckoutRoot(root: string): string {
  const out = git(root, ["worktree", "list", "--porcelain"]);
  if (!out) return root;
  const first = out.split("\n\n")[0] ?? "";
  for (const line of first.split("\n")) {
    if (line.startsWith("worktree ")) {
      const path = line.slice("worktree ".length).trim();
      if (path) return path;
    }
  }
  return root;
}

/**
 * Copy `taskRelPath` from `root` into an already-resolved `worktreePath` and
 * commit it there, ONLY when the worktree is missing it. This heals a
 * specific, narrow race: `ensureWorktree` cuts (or reuses) a worktree from
 * whatever main's HEAD was at that moment, but the task's own file can be
 * absent from that HEAD if its creation commit hadn't landed yet (e.g.
 * `commitTaskFile` silently failed at creation time) or the worktree/branch
 * is a leftover from an earlier start attempt that raced task creation. Once
 * a worktree exists, plain reuse (see `ensureWorktree`) never re-checks
 * freshness, so without this the task is stuck forever: every resume reuses
 * the same file-less worktree and finalization keeps failing validation.
 *
 * Best-effort and narrowly scoped to the ONE file — never touches unrelated
 * in-progress work in the worktree, and never runs when the worktree already
 * has its own copy (including a stale/older one; that is a different,
 * legitimate divergence left to the normal review/merge flow).
 */
function healMissingTaskFile(root: string, worktreePath: string, taskRelPath: string): void {
  if (root === worktreePath) return; // the main checkout is never a task worktree
  const worktreeFile = join(worktreePath, taskRelPath);
  if (existsSync(worktreeFile)) return;
  const mainFile = join(root, taskRelPath);
  if (!existsSync(mainFile)) return; // nothing to heal from
  try {
    mkdirSync(dirname(worktreeFile), { recursive: true });
    copyFileSync(mainFile, worktreeFile);
    if (git(worktreePath, ["add", "--", taskRelPath]) === null) return;
    // Pathspec-scoped: commit ONLY the healed task file, never another task's
    // bookkeeping a board write left staged in this worktree (#1076) — a bare
    // commit would fold it into the branch.
    git(worktreePath, [
      "commit",
      "-m",
      `chore: restore task file missing from worktree (self-heal)`,
      "--",
      taskRelPath,
    ]);
  } catch {
    /* best-effort; handoff validation still catches an unhealed worktree */
  }
}

/**
 * Give a task worktree access to the main checkout's gitignored `.env`, when
 * the repo has opted in via `[worktrees] inheritEnv = true` in `repoos.toml`
 * (#0373). Symlinks the main `.env` into the worktree — the same shape
 * `syncCandidate` uses for `node_modules` — so there is a single source of
 * truth: a secret added to the main file later is immediately visible, nothing
 * extra physically lives on disk, and the worktree's committed `.gitignore`
 * already ignores `.env`.
 *
 * Best-effort and idempotent: an already-valid link, a real `.env` a task made
 * itself, or a main checkout with no `.env` is a silent no-op. A *dangling*
 * symlink left by a later deletion of main's `.env` is dropped and repointed
 * once main's file is back, rather than throwing `EEXIST` forever. Never
 * touches the main checkout.
 *
 * Exported because the preview path (`PreviewManager.doStart`) calls it for an
 * already-existing worktree: a task cut before the repo opted in (or one that
 * lost its link) must be repaired when a preview is requested, not only at the
 * next task start.
 */
export function linkInheritedEnv(root: string, worktreePath: string): void {
  if (root === worktreePath) return; // the main checkout already has the real file
  if (!worktreesInheritEnv(root)) return;
  const mainEnv = join(root, ".env");
  const worktreeEnv = join(worktreePath, ".env");
  if (!existsSync(mainEnv)) return; // nothing worth linking to

  // `lstatSync` (not `existsSync`) so a dangling symlink still counts as
  // present. A real file is the worktree's own and never clobbered; a symlink
  // that already resolves is doing its job; only a dangling one is replaced.
  let entry: ReturnType<typeof lstatSync> | null = null;
  try {
    entry = lstatSync(worktreeEnv);
  } catch {
    /* absent — create below */
  }
  if (entry) {
    if (!entry.isSymbolicLink() || existsSync(worktreeEnv)) return;
    try {
      rmSync(worktreeEnv);
    } catch {
      return; // could not clear it — leave the worktree as it was
    }
  }

  // Never place a secret where git could commit it: only link when the
  // worktree's own ignore rules actually cover `.env`. If the repo opted in but
  // doesn't ignore the file, linking would risk a committed secret, so skip it
  // (`check-ignore` exits non-zero — hence a null from `git()` — when the path
  // is not ignored, and also on any git failure: fail safe either way).
  if (git(worktreePath, ["check-ignore", ".env"]) === null) return;

  try {
    symlinkSync(mainEnv, worktreeEnv, "file");
  } catch {
    /* best-effort: no .env in the worktree, exactly as before the opt-in */
  }
}

/**
 * Make sure the agent for `branch` has a dedicated working directory WITHOUT
 * touching the main worktree's checkout. Three outcomes:
 *
 *  - branch is what the main worktree already has checked out -> use root
 *  - branch already has a linked worktree -> reuse it (idempotent)
 *  - otherwise -> `git worktree add` a sibling directory for it
 *
 * Fail-soft like the branch-switching predecessor: returns `{ ok: false,
 * reason }` when git is missing or the worktree can't be created, so agent
 * launch degrades gracefully instead of crashing the server.
 *
 * `taskRelPath`, when given, is the task's own file path relative to `root`
 * (e.g. `work/0151-....md`). Whichever worktree is resolved — new or reused —
 * is healed if that file is missing from it; see `healMissingTaskFile`.
 * The worktree is likewise given the main `.env` when the repo opted in; see
 * `linkInheritedEnv`.
 */
export function ensureWorktree(
  root: string,
  branch: string,
  taskRelPath?: string,
): EnsureWorktreeResult {
  if (!isGitRepositoryRoot(root)) {
    return {
      ok: false,
      path: "",
      created: false,
      reason: "not a git repository",
    };
  }
  if (currentBranch(root) === branch) {
    return { ok: true, path: root, created: false };
  }
  const existing = worktreePaths(root).get(branch);
  if (existing) {
    if (taskRelPath) healMissingTaskFile(root, existing, taskRelPath);
    linkInheritedEnv(root, existing);
    return { ok: true, path: existing, created: false };
  }

  const lockWait = waitForWorktreeAddLock(root, branch);
  if (lockWait.kind === "exists") {
    const raced = worktreePaths(root).get(branch)!;
    if (taskRelPath) healMissingTaskFile(root, raced, taskRelPath);
    linkInheritedEnv(root, raced);
    return { ok: true, path: raced, created: false };
  }
  if (lockWait.kind === "timeout") {
    const raced = worktreePaths(root).get(branch);
    if (raced) {
      if (taskRelPath) healMissingTaskFile(root, raced, taskRelPath);
      linkInheritedEnv(root, raced);
      return { ok: true, path: raced, created: false };
    }
    return {
      ok: false,
      path: join(worktreesDir(root), branch),
      created: false,
      reason: "could not create worktree: timed out waiting for another start to finish",
    };
  }
  const release = lockWait.release;
  try {
    const afterLock = worktreePaths(root).get(branch);
    if (afterLock) {
      if (taskRelPath) healMissingTaskFile(root, afterLock, taskRelPath);
      linkInheritedEnv(root, afterLock);
      return { ok: true, path: afterLock, created: false };
    }
    return ensureWorktreeUnderLock(root, branch, taskRelPath);
  } finally {
    release();
  }
}

function ensureWorktreeSuccess(
  root: string,
  target: string,
  taskRelPath: string | undefined,
): EnsureWorktreeResult {
  let path = target;
  try {
    path = realpathSync(target);
  } catch {
    /* keep the composed path */
  }
  if (taskRelPath) healMissingTaskFile(root, path, taskRelPath);
  linkInheritedEnv(root, path);
  notifyGitMutation(root, "checkout");
  return { ok: true, path, created: true };
}

function ensureWorktreeUnderLock(
  root: string,
  branch: string,
  taskRelPath?: string,
): EnsureWorktreeResult {
  const target = join(worktreesDir(root), branch);
  let run = captureGitForWorktreeAdd(
    root,
    worktreeAddArgs(root, target, branch),
    WORKTREE_ADD_TIMEOUT_MS,
  );
  if (run.status === 0) {
    return ensureWorktreeSuccess(root, target, taskRelPath);
  }

  let failure = worktreeAddFailure(run);
  cleanupFailedWorktreeAdd(root, branch, target);
  run = captureGitForWorktreeAdd(
    root,
    worktreeAddArgs(root, target, branch),
    WORKTREE_ADD_TIMEOUT_MS,
  );
  if (run.status === 0) {
    return ensureWorktreeSuccess(root, target, taskRelPath);
  }
  failure = worktreeAddFailure(run);
  cleanupFailedWorktreeAdd(root, branch, target, { deleteOrphanBranch: true });
  return {
    ok: false,
    path: target,
    created: false,
    reason: `could not create worktree: ${failure}`,
  };
}

/**
 * Short-lived detached worktree at an exact commit (#0766). Used so command
 * targets can run arbitrary shell during an evidence refresh without writing
 * the reviewed task worktree. Caller must call `removeDetachedWorktree` when
 * done (typically in a `finally`).
 */
export async function addDetachedWorktree(
  root: string,
  parentDir: string,
  commit: string,
  timeout = 60_000,
): Promise<{ ok: true; path: string } | { ok: false; error: string }> {
  mkdirSync(parentDir, { recursive: true });
  const target = join(parentDir, randomUUID());
  if (existsSync(target)) {
    try {
      rmSync(target, { recursive: true, force: true });
    } catch {
      /* best-effort */
    }
  }
  const first = await runGit(root, ["worktree", "add", "--detach", target, commit], timeout);
  if (first.status !== 0) {
    let failure = worktreeAddFailure(first);
    if (existsSync(target)) {
      try {
        rmSync(target, { recursive: true, force: true });
      } catch {
        /* best-effort */
      }
      const retry = await runGit(root, ["worktree", "add", "--detach", target, commit], timeout);
      if (retry.status === 0) {
        let path = target;
        try {
          path = realpathSync(target);
        } catch {
          /* keep */
        }
        return { ok: true, path };
      }
      failure = worktreeAddFailure(retry);
    }
    return { ok: false, error: failure };
  }
  let path = target;
  try {
    path = realpathSync(target);
  } catch {
    /* keep */
  }
  return { ok: true, path };
}

/** Tear down a detached worktree created by `addDetachedWorktree`. */
export async function removeDetachedWorktree(
  root: string,
  path: string,
  timeout = 60_000,
): Promise<void> {
  if (existsSync(path)) stopFsmonitorDaemon(path);
  const run = await runGit(root, ["worktree", "remove", "--force", path], timeout);
  if (run.status !== 0) {
    if (existsSync(path)) {
      try {
        rmSync(path, { recursive: true, force: true });
      } catch {
        /* best-effort */
      }
    }
    pruneWorktrees(root);
  }
}

export interface WorktreeStatus {
  /** Absolute path of the linked worktree for `branch`, or null. */
  path: string | null;
  /**
   * Whether a clean restart would discard prior work: the linked worktree has
   * uncommitted changes, or the branch has commits not in the main checkout's
   * branch. False when no linked worktree exists — the main checkout itself
   * is never a task worktree.
   */
  dirty: boolean;
}

/**
 * Best-effort facts about a task's worktree, derived from `git worktree list`
 * plus a status check inside the worktree. Fail-soft: any git failure yields
 * a safe `{ path: null, dirty: false }`.
 *
 * `opts.worktrees`/`opts.baseBranch` let a caller looping over many tasks
 * against the same repo (e.g. `buildIndex`) pass in a `worktreePaths`/
 * `currentBranch` result it already fetched once, instead of this function
 * re-running those two `git` spawns on every single task (#0271 follow-up:
 * this redundancy was a large share of RepoOS's slow boot with 260+ tasks).
 * Omit them and behavior is unchanged — each call fetches fresh.
 */
export function worktreeStatus(
  root: string,
  branch: string,
  opts: { worktrees?: Map<string, string>; baseBranch?: string | null } = {},
): WorktreeStatus {
  const worktrees = opts.worktrees ?? worktreePaths(root);
  const path = worktrees.get(branch) ?? null;
  if (!path) return { path: null, dirty: false };
  // git reports the main checkout as a worktree too; only a LINKED worktree
  // counts, otherwise the whole repo's dirt would mark tasks dirty.
  let realRoot = root;
  let realPath = path;
  try {
    realRoot = realpathSync(root);
  } catch {
    /* keep the composed path */
  }
  try {
    realPath = realpathSync(path);
  } catch {
    /* keep the reported path */
  }
  if (realPath === realRoot) return { path: null, dirty: false };

  const status = git(path, ["status", "--porcelain"]);
  const uncommitted = status !== null && status !== "";
  const base = opts.baseBranch !== undefined ? opts.baseBranch : currentBranch(root);
  const count =
    base && base !== branch ? git(root, ["rev-list", "--count", `${base}..${branch}`]) : null;
  const ahead = count !== null && Number(count) > 0;
  return { path, dirty: uncommitted || ahead };
}

/** Async counterpart of `worktreeStatus` — see `gitAsync`. */
export async function worktreeStatusAsync(
  root: string,
  branch: string,
  opts: { worktrees?: Map<string, string>; baseBranch?: string | null } = {},
): Promise<WorktreeStatus> {
  const overview = opts.worktrees ? null : await repoGitOverviewAsync(root);
  const worktrees =
    opts.worktrees ??
    new Map([...overview!.worktrees].map(([name, entry]) => [name, entry.path] as const));
  const path = worktrees.get(branch) ?? null;
  if (!path) return { path: null, dirty: false };
  let realRoot = root;
  let realPath = path;
  try {
    realRoot = realpathSync(root);
  } catch {
    /* keep the composed path */
  }
  try {
    realPath = realpathSync(path);
  } catch {
    /* keep the reported path */
  }
  if (realPath === realRoot) return { path: null, dirty: false };

  const base = opts.baseBranch !== undefined ? opts.baseBranch : (overview?.baseBranch ?? null);
  const aheadCounts =
    overview?.aheadCounts ?? (base ? await branchAheadCountsAsync(root, base) : new Map());
  const status = await gitAsync(path, ["status", "--porcelain"]);
  const uncommitted = status !== null && status !== "";
  const ahead = base !== branch && (aheadCounts.get(branch) ?? 0) > 0;
  return { path, dirty: uncommitted || ahead };
}

/** Per-branch working-tree dirtiness, keyed to the SHA it was checked at. */
export interface WorktreeDirtyEntry {
  /** The worktree HEAD SHA this `uncommitted` value was computed against. */
  head: string;
  /** True when `git status --porcelain` in the worktree was non-empty. */
  uncommitted: boolean;
}
export type WorktreeDirtyCache = Map<string, WorktreeDirtyEntry>;

const WORKTREE_STATUS_CONCURRENCY = 12;

/**
 * Resolve `WorktreeStatus` for MANY branches with a bounded number of git
 * spawns instead of three per branch:
 *
 *  - one `git worktree list --porcelain` (paths + HEAD SHAs)
 *  - one `git for-each-ref` for every branch's ahead count
 *  - one `git status --porcelain` per worktree WHOSE HEAD MOVED since `cache`
 *    (all of them on a cold cache; usually none on a server reload)
 *
 * `opts.cache` is consulted and updated in place; `changed` says whether it
 * needs persisting. `opts.skipStatus` returns the cached dirtiness verbatim
 * and never runs `git status` — the fast boot path, paired with a later
 * reconcile sweep. Fail-soft throughout: a git failure yields
 * `{ path: null, dirty: false }` for that branch, matching `worktreeStatus`.
 */
export async function resolveWorktreeStatuses(
  root: string,
  branches: Iterable<string>,
  opts: {
    baseBranch: string | null;
    cache?: WorktreeDirtyCache;
    skipStatus?: boolean;
    forceStatus?: boolean;
    /** Batched facts from `repoGitOverviewAsync`; avoids repeating either query. */
    worktrees?: Map<string, WorktreeEntry>;
    aheadCounts?: Map<string, number>;
  },
): Promise<{
  statuses: Map<string, WorktreeStatus>;
  cache: WorktreeDirtyCache;
  changed: boolean;
}> {
  const cache: WorktreeDirtyCache = opts.cache ?? new Map();
  const statuses = new Map<string, WorktreeStatus>();
  const wanted = new Set(branches);
  if (wanted.size === 0) return { statuses, cache, changed: false };

  const worktrees = opts.worktrees ?? (await worktreeListAsync(root));
  const fingerprint = [...worktrees]
    .map(([branch, entry]) => `${branch}:${entry.head}`)
    .sort()
    .join(",");
  const aheadCounts =
    opts.aheadCounts ?? (await branchAheadCountsAsync(root, opts.baseBranch, fingerprint));

  let realRoot = root;
  try {
    realRoot = realpathSync(root);
  } catch {
    /* keep root */
  }

  // Branches that need a fresh `git status`: HEAD moved (or not cached).
  const toCheck: { branch: string; path: string; head: string }[] = [];
  const seenBranches = new Set<string>();

  for (const branch of wanted) {
    const entry = worktrees.get(branch);
    if (!entry) {
      statuses.set(branch, { path: null, dirty: false });
      continue;
    }
    seenBranches.add(branch);
    let realPath = entry.path;
    try {
      realPath = realpathSync(entry.path);
    } catch {
      /* keep the reported path */
    }
    // git lists the main checkout as a worktree too; it is never a task worktree.
    if (realPath === realRoot) {
      statuses.set(branch, { path: null, dirty: false });
      continue;
    }

    const ahead = (aheadCounts.get(branch) ?? 0) > 0;
    const cached = cache.get(branch);
    if (opts.skipStatus || (!opts.forceStatus && cached && cached.head === entry.head)) {
      const uncommitted = cached && cached.head === entry.head ? cached.uncommitted : false;
      statuses.set(branch, { path: entry.path, dirty: uncommitted || ahead });
    } else {
      toCheck.push({ branch, path: entry.path, head: entry.head });
      // provisional: reflect `ahead` now, refine once status returns
      statuses.set(branch, { path: entry.path, dirty: ahead });
    }
  }

  let changed = false;
  // Prune cache entries for branches we looked for that no longer have a
  // worktree (collect first — don't delete while iterating the Map).
  const stale: string[] = [];
  for (const branch of cache.keys()) {
    if (!seenBranches.has(branch) && wanted.has(branch)) stale.push(branch);
  }
  for (const branch of stale) {
    cache.delete(branch);
    changed = true;
  }

  const queue = [...toCheck];
  const workers = Array.from(
    { length: Math.min(WORKTREE_STATUS_CONCURRENCY, queue.length) },
    async () => {
      for (let job = queue.shift(); job; job = queue.shift()) {
        const status = await gitAsync(job.path, ["status", "--porcelain"]);
        const uncommitted = status !== null && status !== "";
        const ahead = (aheadCounts.get(job.branch) ?? 0) > 0;
        statuses.set(job.branch, {
          path: job.path,
          dirty: uncommitted || ahead,
        });
        cache.set(job.branch, { head: job.head, uncommitted });
        changed = true;
      }
    },
  );
  await Promise.all(workers);

  return { statuses, cache, changed };
}

/**
 * Discard a task's worktree AND its branch so the next `ensureWorktree`
 * re-creates both from the main checkout's HEAD — a clean restart. The main
 * checkout itself is never touched. Fail-soft: false when git is missing,
 * the branch is the main checkout, or a removal step failed.
 *
 * This is the ONE caller that discards uncommitted work on purpose, so it
 * forces the worktree removal (#0512). "Start clean" is an explicit human
 * choice — the UI's restart dialog says what will be lost and lists the
 * uncommitted files — which is the bar every other `removeWorktree` caller
 * now has to clear.
 */
export function resetWorktree(root: string, branch: string): boolean {
  const path = worktreePaths(root).get(branch);
  if (path) {
    let realRoot = root;
    let realPath = path;
    try {
      realRoot = realpathSync(root);
    } catch {
      /* keep the composed path */
    }
    try {
      realPath = realpathSync(path);
    } catch {
      /* keep the reported path */
    }
    if (realPath === realRoot) return false;
    if (!removeWorktree(root, branch, { force: true })) return false;
  }
  if (localBranches(root).has(branch)) {
    // Force: the branch may carry commits a clean restart is meant to discard.
    if (git(root, ["branch", "-D", branch]) === null) return false;
  }
  return true;
}

export interface BranchChangesSinceBase {
  /** Short ref of the branch point (merge-base), or null when undeterminable. */
  base: string | null;
  /** Paths that differ from the branch point, committed or uncommitted. */
  paths: string[];
}

/**
 * What the branch checked out in `worktree` has changed relative to its branch
 * point — the merge-base with `baseBranch` — combining already-committed
 * changes with the current uncommitted working-tree diff. This is the correct
 * base for "did the agent implement anything": diffing against `baseBranch`
 * itself would count unrelated main drift as the branch's own work. When the
 * base cannot be resolved (no git, or the two branches share no ancestor)
 * returns `{ base: null, paths: [] }` so callers can fail soft rather than
 * block on a false positive.
 */
export function branchChangesSinceBase(
  worktree: string,
  baseBranch: string,
): BranchChangesSinceBase {
  const baseFull = git(worktree, ["merge-base", baseBranch, "HEAD"]);
  if (!baseFull) return { base: null, paths: [] };
  const base = git(worktree, ["rev-parse", "--short", baseFull]) ?? baseFull;
  const committed =
    git(worktree, ["diff", "--no-renames", "--name-only", baseFull, "HEAD"])
      ?.split("\n")
      .map((s) => s.trim())
      .filter(Boolean) ?? [];
  const uncommitted =
    git(worktree, ["diff", "--no-renames", "--cached", "--name-only"])
      ?.split("\n")
      .map((s) => s.trim())
      .filter(Boolean) ?? [];
  return { base, paths: [...new Set([...committed, ...uncommitted])] };
}

/**
 * Paths the branch in `worktree` changed relative to `baseBranch`, matching the
 * `repoos check --changed <ref>` semantics: the merge-base commit range plus
 * staged, unstaged, and untracked files — so work not yet committed is
 * included. This is the shared definition `repoos shot` and the drawer's
 * area/target warning both use, so they can never disagree about what changed.
 *
 * Returns `null` when `baseBranch` does not resolve to a commit. Callers MUST
 * treat that as an error, not an empty diff: a typo'd `--base` would otherwise
 * silently look like "nothing changed" and fall back to area resolution.
 */
export function changedPathsVsBase(worktree: string, baseBranch: string): string[] | null {
  const verify = gitCapture(worktree, [
    "rev-parse",
    "--verify",
    "--quiet",
    `${baseBranch}^{commit}`,
  ]);
  if (verify.status !== 0) return null;
  const baseFull = git(worktree, ["merge-base", baseBranch, "HEAD"]);
  const run = (args: string[]): string[] =>
    (git(worktree, args) ?? "")
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
  const paths = new Set<string>();
  if (baseFull)
    for (const p of run(["diff", "--no-renames", "--name-only", baseFull, "HEAD"])) paths.add(p);
  for (const p of run(["diff", "--no-renames", "--cached", "--name-only"])) paths.add(p);
  for (const p of run(["diff", "--name-only"])) paths.add(p);
  for (const p of run(["ls-files", "--others", "--exclude-standard"])) paths.add(p);
  return [...paths];
}

/**
 * Paths newly introduced on this branch relative to `baseBranch`: committed
 * additions since the merge-base plus untracked files (#0697). Returns `null`
 * when `baseBranch` does not resolve.
 */
export function addedPathsVsBase(worktree: string, baseBranch: string): string[] | null {
  const verify = gitCapture(worktree, [
    "rev-parse",
    "--verify",
    "--quiet",
    `${baseBranch}^{commit}`,
  ]);
  if (verify.status !== 0) return null;
  const baseFull = git(worktree, ["merge-base", baseBranch, "HEAD"]);
  const run = (args: string[]): string[] =>
    (git(worktree, args) ?? "")
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
  const paths = new Set<string>();
  if (baseFull) {
    for (const p of run(["diff", "--diff-filter=A", "--name-only", baseFull, "HEAD"])) {
      paths.add(p);
    }
  }
  for (const p of run(["ls-files", "--others", "--exclude-standard"])) paths.add(p);
  return [...paths];
}

export interface DiffStats {
  filesChanged: number;
  additions: number;
  deletions: number;
}
export interface DiffResult {
  patch: string;
  truncated: boolean;
}

const MAX_DIFF_BYTES = 256_000;
const DIFF_SOURCE_PATHS = ["--", ".", ":(exclude)dist"];

/** Parse `git diff --numstat` output into file/line counts (shared by the sync and async variants below). */
function parseNumstat(statOutput: string): DiffStats {
  let filesChanged = 0;
  let additions = 0;
  let deletions = 0;

  // Parse output like: "278\t7\tsrc/file.ts" ("-\t-\tpath" for binary files)
  for (const line of statOutput.split("\n")) {
    const match = line.match(/^(\d+|-)\t(\d+|-)\t/);
    if (match) {
      filesChanged++;
      if (match[1] !== "-") additions += parseInt(match[1]!, 10);
      if (match[2] !== "-") deletions += parseInt(match[2]!, 10);
    }
  }

  return { filesChanged, additions, deletions };
}

/** One file's added/removed line counts from `git diff --numstat`. */
export interface NumstatEntry {
  path: string;
  added: number;
  removed: number;
  /** git reported `-` for a count because the content is binary. */
  binary?: boolean;
}

/**
 * Parse `git diff --numstat -z` output into per-file entries. With `-z` each
 * record is `added<TAB>removed<TAB>path` NUL-terminated, so paths holding
 * spaces, tabs or quotes arrive verbatim instead of C-quoted.
 */
export function parseNumstatEntries(output: string): NumstatEntry[] {
  const out: NumstatEntry[] = [];
  for (const record of output.split("\0")) {
    if (!record) continue;
    const match = record.match(/^(\d+|-)\t(\d+|-)\t([\s\S]*)$/);
    if (!match) continue;
    const binary = match[1] === "-" || match[2] === "-";
    out.push({
      path: match[3]!,
      added: match[1] === "-" ? 0 : parseInt(match[1]!, 10),
      removed: match[2] === "-" ? 0 : parseInt(match[2]!, 10),
      ...(binary ? { binary: true } : {}),
    });
  }
  return out;
}

/**
 * Per-file added/removed line counts from `git diff --numstat`. `args` are the
 * revision and pathspec arguments that follow the diff flags, so the caller
 * chooses the comparison (e.g. one commit against the working tree). Returns
 * null when git cannot produce the diff, so callers fail closed rather than
 * showing an incomplete list.
 */
export async function diffNumstat(
  worktree: string,
  args: string[],
  timeoutMs = 15_000,
): Promise<NumstatEntry[] | null> {
  const res = await runGit(
    worktree,
    ["-c", "core.quotepath=false", "diff", "--numstat", "--no-renames", "-z", ...args],
    timeoutMs,
  );
  if (res.status !== 0) return null;
  return parseNumstatEntries(res.stdout);
}

/**
 * Get diff statistics comparing a branch point to the current worktree.
 * This deliberately includes committed, staged, and unstaged source edits so
 * the task drawer can show an agent's work before its handoff commit.
 * Generated build output is excluded because it is not task source.
 * Returns file count and line additions/deletions.
 */
export function getDiffStats(worktree: string, baseBranch: string): DiffStats {
  const baseFull = git(worktree, ["merge-base", baseBranch, "HEAD"]);
  if (!baseFull) return { filesChanged: 0, additions: 0, deletions: 0 };

  // --numstat gives exact per-file added/removed line counts, unlike --stat's
  // ASCII bar (which git scales/truncates to fit terminal width and which
  // this code previously had to reverse-engineer by proportional guessing —
  // lossy and prone to drifting from the real totals, see 0248).
  const statOutput = git(worktree, ["diff", "--numstat", baseFull, ...DIFF_SOURCE_PATHS]);
  if (!statOutput) return { filesChanged: 0, additions: 0, deletions: 0 };
  return parseNumstat(statOutput);
}

/**
 * Non-blocking counterpart to `getDiffStats`, built on `runGit` (`spawn`)
 * instead of `git`'s `execFileSync`. Every task card on the Work board fetches
 * its diff stats on mount (`TaskCard.vue`), so a board with N cards fires N
 * of these on every reload/tab-switch; the synchronous version froze the
 * entire server's event loop for the duration of all of them serially —
 * including whatever `GET /api/tasks/:id` a drawer-opening click was waiting
 * on — which is what made the drawer take several seconds to appear.
 */
export async function getDiffStatsAsync(worktree: string, baseBranch: string): Promise<DiffStats> {
  const base = await runGit(worktree, ["merge-base", baseBranch, "HEAD"], 4000);
  const baseFull = base.status === 0 && !base.timedOut ? base.stdout.trim() : null;
  if (!baseFull) return { filesChanged: 0, additions: 0, deletions: 0 };

  const diff = await runGit(worktree, ["diff", "--numstat", baseFull, ...DIFF_SOURCE_PATHS], 4000);
  const statOutput = diff.status === 0 && !diff.timedOut ? diff.stdout.trim() : null;
  if (!statOutput) return { filesChanged: 0, additions: 0, deletions: 0 };
  return parseNumstat(statOutput);
}

/**
 * Get the full patch diff from a branch point to the current worktree.
 * This includes committed, staged, and unstaged source edits, while leaving
 * generated build output out of the task-facing code review view.
 * Bounded at MAX_DIFF_BYTES to avoid sending giant payloads.
 */
export async function getDiff(worktree: string, baseBranch: string): Promise<DiffResult> {
  const baseFull = git(worktree, ["merge-base", baseBranch, "HEAD"]);
  if (!baseFull) return { patch: "", truncated: false };

  const run = await runGit(worktree, ["diff", "--patch", baseFull, ...DIFF_SOURCE_PATHS], 15000);
  if (run.status !== 0 && run.stdout === "") return { patch: "", truncated: false };

  const buf = Buffer.from(run.stdout, "utf8");
  if (buf.byteLength <= MAX_DIFF_BYTES) return { patch: run.stdout, truncated: false };

  let truncated = run.stdout;
  while (Buffer.from(truncated, "utf8").byteLength > MAX_DIFF_BYTES) {
    truncated = truncated.slice(0, -1024);
  }
  truncated += `\n\n--- diff truncated (${(buf.byteLength / 1024).toFixed(0)} kB total) ---`;
  return { patch: truncated, truncated: true };
}

/**
 * The paths changed between `baseBranch` and the current worktree HEAD
 * (`git diff --name-only <baseBranch> HEAD`), used by the close-out gate's
 * docs-only fast path (#0355) to decide whether the full build/check gate can
 * be skipped.
 *
 * Unlike `getDiff`/`getDiffStats`, this deliberately does NOT go through
 * `merge-base`: the caller wants the cumulative difference between the base
 * branch tip and the candidate commit (which already contains the merge), not
 * the branch's own commits. Returns `null` — never `[]` — when git errors or
 * times out, so a caller can distinguish "no changes" from "could not tell"
 * and fail safe by running the full gate.
 */
export async function getChangedFilePaths(
  worktree: string,
  baseBranch: string,
  timeout = 10_000,
): Promise<string[] | null> {
  const run = await runGit(
    worktree,
    ["diff", "--no-renames", "--name-only", "-z", baseBranch, "HEAD"],
    timeout,
  );
  if (run.status !== 0 || run.timedOut) return null;
  return run.stdout.split("\0").filter(Boolean);
}

/**
 * The paths a feature branch changes against its own merge-base with the base
 * branch (`git diff --name-only <merge-base> HEAD`) — the branch's own work,
 * not whatever main moved on to since (#0727). Returns `null` when git errors
 * or times out so a caller can fail closed rather than read "no changes". The
 * worktree for `branch` is used when present, else the repo root.
 */
export async function branchChangedPaths(
  root: string,
  branch: string,
  baseBranch = "main",
  timeout = 8_000,
): Promise<string[] | null> {
  const worktree = worktreePathForBranch(root, branch) ?? root;
  const base = await runGit(worktree, ["merge-base", baseBranch, branch], timeout);
  if (base.status !== 0 || base.timedOut) return null;
  const baseSha = base.stdout.trim();
  if (!baseSha) return null;
  const run = await runGit(worktree, ["diff", "--name-only", baseSha, branch], timeout);
  if (run.status !== 0 || run.timedOut) return null;
  return run.stdout
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Drop foreign bookkeeping paths from a branch's changed-path list when the
 * branch tip already matches main (#1086). The merge-base..HEAD diff can still
 * name a path another task landed on main while this branch was open even though
 * HEAD's blob matches main — that must not fail the Task scope check.
 */
export async function dropForeignBookkeepingPathsMatchingMain(
  root: string,
  branch: string,
  baseBranch: string,
  paths: string[],
  isForeign: (path: string) => boolean,
  timeout = 8_000,
): Promise<string[]> {
  if (paths.length === 0) return paths;
  const worktree = worktreePathForBranch(root, branch) ?? root;
  const baseSha = (
    await runGit(worktree, ["rev-parse", "--verify", `${baseBranch}^{commit}`], timeout)
  ).stdout.trim();
  if (!baseSha) return paths;
  const kept: string[] = [];
  for (const p of paths) {
    if (p === "repoos.toml") {
      kept.push(p);
      continue;
    }
    if (!isForeign(p)) {
      kept.push(p);
      continue;
    }
    const same = await runGit(worktree, ["diff", "--quiet", baseSha, branch, "--", p], timeout);
    if (same.status === 0) continue;
    kept.push(p);
  }
  return kept;
}

/** Whether git is installed at all (independent of being inside a repo). */
export function gitAvailable(root: string): boolean {
  return git(root, ["--version"]) !== null;
}

/** `git config --get <key>` value, or null when unset or git is missing. */
export function gitConfig(root: string, key: string): string | null {
  const out = git(root, ["config", "--get", key]);
  return out || null;
}

/** Run `git init` in root. True on success. */
export function gitInit(root: string): boolean {
  return git(root, ["init"]) !== null;
}

/**
 * Commit the ENTIRE working tree. Only for a freshly scaffolded repo where
 * nothing else is pre-staged (the guided `repoos init` flow) — do NOT use this
 * where 0023's surgical `commitNewFile` applies. Fail-soft: null on failure.
 */
export function gitCommitAll(root: string, message: string): string | null {
  if (git(root, ["add", "-A"]) === null) return null;
  // Pathspec `.` scopes the commit to the whole worktree (this is the scaffold
  // flow, everything is being committed) while still excluding anything staged
  // outside the working tree (#1076).
  if (git(root, ["commit", "-m", message, "--", "."]) === null) return null;
  notifyGitMutation(root, "commit");
  return git(root, ["rev-parse", "--short", "HEAD"]);
}

/**
 * The short HEAD sha of `root`, or null when git is unavailable or the path is
 * not a repository (#0755). Used to tie handoff UI evidence to the exact tree
 * it captured, so a later commit can be flagged as a stale capture.
 */
export function shortHeadOf(root: string): string | null {
  const sha = git(root, ["rev-parse", "--short", "HEAD"]);
  return sha ? sha.trim() || null : null;
}

export interface CommitNewFileResult {
  ok: boolean;
  /** Short commit hash (when committed). */
  hash?: string;
  /** Human-readable failure reason (when not committed). */
  reason?: string;
}

/**
 * Surgically commit a single new file with the user's own git identity.
 *
 * `git commit --only` refuses paths git doesn't know, so we first run
 * `git add -N` (intent-to-add): it registers the path WITHOUT staging any
 * content, then `git commit -o -m <msg> -- <file>` commits only that file's
 * working-tree content and IGNORES whatever else is staged or dirty. Never
 * `git add -A`, never a plain `git commit`, never amend/force, hooks run.
 *
 * Fail-soft: never throws, never leaves content partially staged. On any
 * problem it returns `{ ok: false, reason }` and the caller keeps the file.
 */
export function commitNewFile(root: string, absPath: string, message: string): CommitNewFileResult {
  const relPath = relative(root, absPath).split("\\").join("/");
  if (isAbsolute(relPath) || relPath.startsWith("..")) {
    return { ok: false, reason: `path is outside the repository: ${absPath}` };
  }
  if (!isGitRepo(root)) {
    return { ok: false, reason: "not a git repository (is git installed?)" };
  }
  if (git(root, ["add", "-N", "--", relPath]) === null) {
    return {
      ok: false,
      reason: "could not stage the file (mid-merge conflict?)",
    };
  }
  if (git(root, ["commit", "-o", "-m", message, "--", relPath]) === null) {
    return {
      ok: false,
      reason: "commit failed (unconfigured identity, conflicts, or a hook)",
    };
  }
  const hash = git(root, ["rev-parse", "--short", "HEAD"]);
  notifyGitMutation(root, "commit");
  return hash ? { ok: true, hash } : { ok: true };
}

/**
 * Whether `ancestor` is an ancestor of `descendant` (i.e. a fast-forward merge
 * of `descendant` into a checkout on `ancestor` is possible). Uses
 * `git merge-base --is-ancestor` exit codes; null when git is missing or the
 * refs are invalid.
 */
export function isAncestor(root: string, ancestor: string, descendant: string): boolean | null {
  const run = spawnSync("git", ["merge-base", "--is-ancestor", ancestor, descendant], {
    cwd: root,
    timeout: 4000,
  });
  if (run.status === 0) return true;
  if (run.status === 1) return false;
  return null;
}

/** Non-blocking ancestry check for arbitrary commits (handoff/close-out guards). */
export async function isAncestorAsync(
  root: string,
  ancestor: string,
  descendant: string,
): Promise<boolean | null> {
  const run = await runGit(root, ["merge-base", "--is-ancestor", ancestor, descendant], 4000);
  if (run.status === 0) return true;
  if (run.status === 1) return false;
  return null;
}

/** Full commit id at a local branch ref, or null when it is unavailable. */
export function branchCommit(root: string, branch: string): string | null {
  return git(root, ["rev-parse", "--verify", `refs/heads/${branch}^{commit}`]);
}

/** Whether a commit object is available locally for ancestry verification. */
export function commitExists(root: string, commit: string): boolean {
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(commit)) return false;
  return git(root, ["cat-file", "-e", `${commit}^{commit}`]) !== null;
}

export interface MergeBranchResult {
  /** Whether the branch was merged into the current checkout. */
  merged: boolean;
  /** Whether the merge was a fast-forward (or the branch was already in). */
  ff: boolean;
  /** Files with merge conflicts when the merge aborted. */
  conflicts: string[];
  /** Human-readable failure reason (not merged and not a conflict). */
  reason?: string;
}

export interface PreflightMergeResult {
  /** True when the merge would complete without source conflicts. */
  ok: boolean;
  /** True when main is not an ancestor of the branch (a merge commit would be required). */
  drifted: boolean;
  /** Conflicted source file paths when `ok` is false. */
  conflicts: string[];
  /** Human-readable failure reason. */
  reason?: string;
}

/**
 * Read-only pre-flight for merging `branch` into the current committed tree.
 * Uses `git merge-tree` without changing working files, the index, or refs.
 *
 * Returns `ok: true` for a clean merge (fast-forward or merge commit), and
 * `ok: false` with the conflict file list when source files would conflict.
 * `drifted` is true whenever main is not an ancestor of the branch.
 */
export async function preflightMerge(
  root: string,
  branch: string,
  opts: { autoResolve?: string[] } = {},
): Promise<PreflightMergeResult> {
  const head = currentBranch(root);
  const drifted = head !== null && branch !== head && isAncestor(root, head, branch) !== true;

  // A missing branch used to "pass" pre-flight (a `git merge` of a nonexistent
  // ref fails without producing conflicts), so a branch that was already
  // merged and cleaned up was mislabelled as a fresh failed merge. Fail fast
  // with an explicit reason instead — the close-out's `alreadyMerged` handling
  // resumes those retries before this is ever reached (#0130).
  if (!localBranches(root).has(branch)) {
    return {
      ok: false,
      drifted,
      conflicts: [],
      reason: `branch \`${branch}\` does not exist`,
    };
  }

  // Analyze committed trees without touching main's working tree or index.
  // A clean-review policy preflight runs in the background: merge/abort here
  // could overwrite a concurrent human task PATCH (#0737).
  const run = await runGit(
    root,
    ["merge-tree", "--write-tree", "--name-only", "-z", "HEAD", branch],
    60_000,
  );
  if (run.status === 0) return { ok: true, drifted, conflicts: [] };
  if (run.status !== 1) {
    return {
      ok: false,
      drifted,
      conflicts: [],
      reason: `merge analysis failed: ${run.stderr.trim()}`,
    };
  }
  // -z emits the merged tree, conflict paths, an empty separator, then
  // structured conflict messages. Do not parse filenames out of git prose.
  const fields = run.stdout.split("\0");
  const separator = fields.indexOf("", 1);
  const conflicts = fields.slice(1, separator === -1 ? fields.length : separator);
  const unresolved = conflicts.filter(
    (p) =>
      !(opts.autoResolve ?? []).some((r) => p === r || p.startsWith(r.endsWith("/") ? r : r + "/")),
  );
  if (unresolved.length) {
    return {
      ok: false,
      drifted,
      conflicts: unresolved,
      reason: `merge conflict: ${unresolved.join(", ")}`,
    };
  }
  return { ok: true, drifted, conflicts: [] };
}

/**
 * The subset of `dirty` (repo-relative paths already dirty in `root`'s working
 * tree) that merging `branch` into the current HEAD would OVERWRITE — exactly
 * the paths for which `git merge` aborts with "Your local changes to the
 * following files would be overwritten by merge". A dirty path the merge leaves
 * untouched is never returned, so a caller can stash only the blockers and let
 * the merge keep every other local edit (#0820).
 *
 * The result tree is computed non-destructively with `git merge-tree
 * --write-tree` — the same primitive `preflightMerge` uses — and diffed against
 * HEAD; nothing in the working tree, index, or refs is touched. FAILS CLOSED:
 * when the analysis cannot be computed the whole `dirty` list is returned,
 * because stashing a superset is recoverable (the caller always pops the stash)
 * whereas missing a blocker would still abort the merge.
 */
export async function dirtyPathsOverwrittenByMerge(
  root: string,
  branch: string,
  dirty: string[],
): Promise<string[]> {
  if (dirty.length === 0) return [];
  const analyzed = await runGit(root, ["merge-tree", "--write-tree", "HEAD", branch], 30_000);
  // Exit 0 is a clean merge; exit 1 still writes the merged tree (with conflict
  // markers where both sides changed a path), which is what we want to diff.
  // Any other status means the analysis itself failed — fail closed below.
  if (analyzed.status !== 0 && analyzed.status !== 1) return [...dirty];
  const tree = analyzed.stdout
    .split("\n")
    .map((l) => l.trim())
    .find((l) => /^[0-9a-f]{40}$|^[0-9a-f]{64}$/.test(l));
  if (!tree) return [...dirty];
  const changed = await runGit(
    root,
    ["-c", "core.quotepath=false", "diff", "--name-only", "HEAD", tree],
    15_000,
  );
  if (changed.status !== 0) return [...dirty];
  const touched = new Set(
    changed.stdout
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean),
  );
  return dirty.filter((p) => touched.has(p));
}

/**
 * Commit a single task file in the main checkout, tracking it first when it is
 * untracked. Task files are the one path that is routinely edited on both sides
 * of a close-out merge: an untracked file aborts `git merge` outright, and a
 * dirty one aborts it with "local changes would be overwritten". Committing the
 * main copy up front (fail-soft) removes both failure modes — the content is
 * preserved in history either way. Returns false when git failed and the file
 * is not clean; callers should treat that as a merge blocker.
 */
export function commitTaskFile(root: string, absPath: string, message: string): boolean {
  return commitFiles(root, [absPath], message);
}

/**
 * `commitTaskFile` for several paths in one commit — e.g. a story definition
 * renamed on disk, where both the removed old path and the new one must land
 * together. A path may be deleted from the working tree; `git add` stages the
 * removal. Same fail-soft contract and `--only` scoping as `commitTaskFile`.
 */
export function commitFiles(root: string, absPaths: string[], message: string): boolean {
  // A preview child is rooted in a task worktree. It serves a read-only UI
  // snapshot and must never create commits there, even if a caller forgets
  // its own preview-mode guard.
  if (process.env.REPOOS_PREVIEW_CHILD === "1") return false;
  const rels = absPaths.map((p) => relative(root, p));
  if (rels.length === 0 || rels.some((rel) => rel.startsWith("..") || isAbsolute(rel))) {
    return false;
  }
  const boardRoot =
    process.env.REPOOS_BOARD_ROOT?.trim() || process.env.REPOOS_CHECK_STORE_ROOT?.trim() || root;
  const cacheDir = process.env.REPOOS_CACHE_DIR?.trim() || ".repoos";
  if (checkGateCommitHook) {
    const verdict = checkGateCommitHook({
      boardRoot,
      cacheDir,
      commitRoot: root,
      relPaths: rels,
      absPaths,
      message,
    });
    if (verdict === "refuse") return false;
    if (verdict === "defer") return true;
  }
  const status = git(root, ["status", "--porcelain", "--", ...rels]);
  if (status === null) return false;
  if (status.trim() === "") return true;
  const add = gitCapture(root, ["add", "-A", "--", ...rels]);
  if (add.status !== 0) {
    if (isGitLockContention(add.stderr)) gitLockFailureSink?.(root, message, add.stderr.trim());
    return false;
  }
  // `--only` with a pathspec commits just these files and leaves everything
  // else already in the index staged (#0353): a plain `git commit` would sweep
  // in whatever a human or agent had staged in the checkout under our message.
  const commit = gitCapture(root, ["commit", "-o", "-m", message, "--", ...rels]);
  const committed = commit.status === 0;
  if (!committed && isGitLockContention(commit.stderr))
    gitLockFailureSink?.(root, message, commit.stderr.trim());
  // RepoOS's own bookkeeping commits are the main reason the sidebar git-state
  // indicator would otherwise flicker stale — tell it to recompute (#0584).
  if (committed) notifyGitMutation(root, "commit");
  return committed;
}

/**
 * The dirty/uncommitted file paths in a checkout (`git status --porcelain`),
 * including tracked modifications and untracked files, in repo-relative form.
 * Used by the close-out flow to check `main` before merging: a dirty tree
 * aborts `git merge`, so the UI surfaces these so it can offer to commit them.
 *
 * FAILS CLOSED: the answer `[]` means a genuinely clean tree (git exit 0 with
 * empty output) and nothing else. Any git failure — a non-zero exit, a
 * timeout, or git being unavailable — surfaces as {@link GitDirtyCheckError}
 * instead, so a caller cannot mistake an unknown state for a clean tree and
 * silently proceed into a merge that git will abort. This is the fix for
 * #0211, where the old fail-open behaved that way under load.
 */
export class GitDirtyCheckError extends Error {
  readonly causeKind: "timeout" | "git-error" | "no-repo";
  constructor(causeKind: "timeout" | "git-error" | "no-repo", detail?: string) {
    super(`could not determine the dirty state of the checkout${detail ? `: ${detail}` : ""}`);
    this.name = "GitDirtyCheckError";
    this.causeKind = causeKind;
  }
}

/**
 * One entry of `git status --porcelain`: the repo-relative path plus the
 * two-column status code git printed for it (`XY`, e.g. `" M"` modified,
 * `"A "` added, `"??"` untracked). Renames carry the destination path, which
 * is the path that exists in the tree afterwards.
 */
export interface DirtyFileEntry {
  path: string;
  status: string;
}

/**
 * Parse porcelain v1 output into entries. Exported so the sidebar git-state
 * indicator (#0584) reuses this parser instead of growing a second one: it
 * needs the status column, `dirtyFiles` only needs the paths.
 *
 * We read raw stdout (not the shared `git()` helper, whose `.trim()` eats the
 * first line's leading status column) so the fixed-width parse stays
 * column-accurate.
 */
export function parsePorcelainStatus(stdout: string): DirtyFileEntry[] {
  const out: DirtyFileEntry[] = [];
  for (const raw of stdout.split("\n")) {
    const l = raw.replace(/\r$/, "");
    if (!l.trim()) continue;
    // Porcelain v1 short format is two status columns, a separator space,
    // then the repo-relative path (`XY path`).
    const status = l.slice(0, 2);
    let path = l.slice(3).trim();
    // Renames/renames-with-changes encode the old path before the new one.
    const arrow = path.indexOf(" -> ");
    if (arrow !== -1) path = path.slice(arrow + 4);
    if (path) out.push({ path, status });
  }
  return out;
}

/**
 * The dirty/uncommitted files in a checkout with their status column —
 * `dirtyFiles` plus the porcelain `XY` code the sidebar git-state indicator
 * renders (#0584). `dirtyFiles` is this with the status dropped; there is one
 * parser, not two.
 *
 * FAILS CLOSED exactly as documented on {@link GitDirtyCheckError}: `[]` only
 * for a genuinely clean tree, a throw for anything git could not answer.
 */
export interface DirtyFilesOptions {
  /**
   * `all` lists every untracked file (git `-uall`). Close-out guards on `main`
   * use this so shot captures under an otherwise-untracked `work/` tree are
   * visible as `work/.attachments/...` paths instead of a single `work/`
   * directory entry that would bypass attachment filtering (#0713).
   */
  untrackedFiles?: "normal" | "all";
}

export async function dirtyFilesDetailed(
  root: string,
  opts: DirtyFilesOptions = {},
): Promise<DirtyFileEntry[]> {
  const statusArgs = ["status", "--porcelain"];
  if (opts.untrackedFiles === "all") statusArgs.push("-uall");
  const out = await runGit(root, statusArgs, 4000);
  // A genuinely clean tree is git exit 0 with empty output.
  if (out.status === 0 && (!out.stdout || out.stdout.trim() === "")) return [];
  // Fail closed: a timeout, a spawn failure (status null), or a non-zero exit
  // all mean "unknown", not "clean". Surface which so the caller can explain.
  if (out.timedOut) {
    throw new GitDirtyCheckError("timeout", "git status exceeded its time budget");
  }
  if (out.status === 0) {
    // Exit 0 with non-empty output: genuinely dirty files to list.
    return parsePorcelainStatus(out.stdout);
  }
  const detail =
    out.stderr.split("\n").filter(Boolean).slice(0, 2).join(" ").trim() ||
    (out.status === null ? "git did not run" : `git exited ${out.status}`);
  throw new GitDirtyCheckError(out.status === null ? "no-repo" : "git-error", detail);
}

/**
 * The dirty/uncommitted file paths in a checkout — `dirtyFilesDetailed` with
 * the status column dropped. See that function for the fail-closed contract
 * this also inherits (empty means clean, never "git failed").
 */
export async function dirtyFiles(root: string, opts: DirtyFilesOptions = {}): Promise<string[]> {
  return (await dirtyFilesDetailed(root, opts)).map((f) => f.path);
}

/**
 * Stage and commit every dirty/uncommitted file in a checkout with a single
 * checkpoint commit so the tree is left clean and mergeable. Used before a
 * close-out merge when the user opts in ("Commit & continue"). Returns the
 * list of committed dirty files on success (matching `dirtyFiles`), or an
 * empty array when the tree was clean or the commit failed.
 */
export async function commitDirtyFiles(root: string, message: string): Promise<string[]> {
  // A pathspec commit cannot finish a merge, and staging here would mutate its
  // conflict state. Refuse explicitly so callers cannot mistake this for a
  // successful clean checkpoint.
  if (hasInProgressGitOperation(root)) {
    throw new GitDirtyCheckError(
      "git-error",
      "a merge, rebase, cherry-pick, or revert is in progress; resolve and commit it before checkpointing",
    );
  }
  const files = await dirtyFiles(root);
  if (files.length === 0) return [];
  // Stage and commit exactly the dirty paths: the pathspec on BOTH commands
  // means a path that was already staged by someone else (#0353) — or another
  // task's bookkeeping a board write left staged (#1076) — cannot be swept into
  // this commit under our message.
  const add = await runGit(root, ["add", "-A", "--", ...files], 15_000);
  if (add.status !== 0) return [];
  const commit = await runGit(root, ["commit", "-m", message, "--", ...files], 15_000);
  if (commit.status !== 0) return [];
  notifyGitMutation(root, "commit");
  return files;
}

/** Which repo-relative paths count as a task's own work rather than churn. */
export interface WorkFileFilter {
  /** Task dir (`config.workDir`). Its `.md` files are board bookkeeping. */
  workDir?: string;
  /** Runtime cache dir (`config.cacheDir`) — locks, logs, local database. */
  cacheDir?: string;
  /**
   * When set, that task's own report files under `<workDir>/reports/<id>/`
   * are bookkeeping too (#1013). Another task's reports are not.
   */
  taskId?: string;
}

const withTrailingSlash = (dir: string): string => `${dir.replace(/\/+$/, "")}/`;

/**
 * `loadConfig` always fills `workDir`/`cacheDir`, but a hand-built config (a
 * test fixture, a partial object threaded through a route) may not — and
 * silently losing the exclusions would make every task file in a worktree look
 * like uncommitted work. These are the documented defaults.
 */
export function workFileFilter(config: { workDir?: string; cacheDir?: string }): WorkFileFilter {
  return { workDir: config.workDir ?? "work", cacheDir: config.cacheDir ?? ".repoos" };
}

/**
 * True for a repo-relative path that is RepoOS's own churn rather than a
 * task's implementation: generated `dist/` output, the runtime cache dir, and
 * the task dir. The same three classes every close-out guard has learned to
 * discount — `repoos check` runs inside a task worktree and writes into
 * `dist/` and the cache dir, so a guard that counted them would fire on its own
 * gate. `dist` is excluded from the review diff for the same reason
 * (`DIFF_SOURCE_PATHS`).
 */
export function isGeneratedOrRuntimePath(path: string, filter: WorkFileFilter = {}): boolean {
  if (path === "dist" || path.startsWith("dist/")) return true;
  if (filter.cacheDir && path.startsWith(withTrailingSlash(filter.cacheDir))) return true;
  if (filter.workDir && path.startsWith(withTrailingSlash(filter.workDir))) return true;
  return false;
}

/** Dirs needed to recognize gitignored attachment trees on the primary checkout. */
export interface MainDirtyPathFilter {
  workDir?: string;
  inputsDir?: string;
  cacheDir?: string;
}

/**
 * True for repo-relative paths under the gitignored `.attachments/` trees
 * where shot captures, PM uploads, and input screenshots are stored locally.
 * These must not block close-out when they appear as untracked files (#0713).
 */
export function isLocalAttachmentPath(path: string, dirs: MainDirtyPathFilter = {}): boolean {
  const workDir = dirs.workDir ?? "work";
  const inputsDir = dirs.inputsDir ?? "inputs";
  const workAtt = `${withTrailingSlash(workDir)}.attachments`;
  const inputsAtt = `${withTrailingSlash(inputsDir)}.attachments`;
  const norm = path.replace(/\/+$/, "");
  if (norm === workAtt || norm === inputsAtt) return true;
  return path.startsWith(`${workAtt}/`) || path.startsWith(`${inputsAtt}/`);
}

/**
 * Paths on the primary checkout that must not block close-out: the RepoOS
 * runtime cache dir and local attachment bytes (see {@link isLocalAttachmentPath}).
 * The raw `dirtyFiles` list still includes them when git does not ignore them
 * yet; this filter is applied at every close-out guard on `main`.
 */
export function filterIgnorableMainDirtyPaths(
  paths: string[],
  dirs: MainDirtyPathFilter = {},
): string[] {
  const cachePrefix = `${(dirs.cacheDir ?? ".repoos").replace(/\/+$/, "")}/`;
  return paths.filter((p) => !p.startsWith(cachePrefix) && !isLocalAttachmentPath(p, dirs));
}

/**
 * `dirtyFiles` on the primary checkout, minus ignorable runtime/attachment churn.
 * A `repoos.toml` whose only uncommitted change is automatic quota/pause
 * bookkeeping is omitted too (#0998): it must not block enqueue, landability,
 * or publication, and it is not checkpoint-committed.
 */
export async function mainDirtyFilesForCloseOut(
  root: string,
  dirs: MainDirtyPathFilter = {},
): Promise<string[]> {
  const files = filterIgnorableMainDirtyPaths(
    await dirtyFiles(root, { untrackedFiles: "all" }),
    dirs,
  );
  const workDir = dirs.workDir ?? "work";
  const taskPrefix = `${workDir.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "")}/`;
  const taskFiles = files.filter((path) => isTaskBookkeepingPath(path, { workDir }));
  const generatedTaskFiles: string[] = [];
  for (const path of taskFiles) {
    const head = await runGit(root, ["show", `HEAD:${path}`], 10_000);
    if (head.status !== 0 || !path.startsWith(taskPrefix)) continue;
    let current: string;
    try {
      current = readFileSync(join(root, path), "utf8");
    } catch {
      continue;
    }
    if (isWatchdogCheckWaitTaskDelta(head.stdout, current, path)) generatedTaskFiles.push(path);
  }
  const remaining = files.filter((path) => !generatedTaskFiles.includes(path));
  if (!remaining.includes("repoos.toml")) return remaining;
  const head = await runGit(root, ["show", "HEAD:repoos.toml"], 10_000);
  if (head.status !== 0) return remaining;
  let work: string;
  try {
    work = readFileSync(join(root, "repoos.toml"), "utf8");
  } catch {
    return remaining;
  }
  if (!repoosTomlDiffIsAutomaticPauseOnly(head.stdout, work)) return remaining;
  return remaining.filter((path) => path !== "repoos.toml");
}

/**
 * True for the board's task markdown under `workDir` — `work/<id>-*.md`, never
 * a report under `work/reports/`. The server rewrites these files continuously
 * for every live task (status, activity, body), so a dirty one on `main` is
 * routine bookkeeping churn rather than a signal of in-progress human work
 * (#1020).
 */
export function isTaskMarkdownBookkeepingPath(path: string, workDir = "work"): boolean {
  const prefix = withTrailingSlash(workDir);
  const reportsPrefix = `${prefix}reports/`;
  return path.startsWith(prefix) && path.endsWith(".md") && !path.startsWith(reportsPrefix);
}

/**
 * Repo-relative path is a committed task markdown file under `workDir` (board
 * bookkeeping), or — when the filter names a task — one of that task's own
 * report files under `<workDir>/reports/<task-id>/` (#1013).
 */
export function isTaskBookkeepingPath(path: string, filter: WorkFileFilter = {}): boolean {
  const workDir = filter.workDir ?? "work";
  // Task markdown is board bookkeeping, but reports are not "any other task's
  // markdown": only this task's own report directory is bookkeeping (#1013).
  if (isTaskMarkdownBookkeepingPath(path, workDir)) return true;
  return filter.taskId !== undefined && isOwnReportPath(path, { workDir }, filter.taskId);
}

/**
 * The paths in `paths` that are ANOTHER task's board bookkeeping — a
 * `work/<other-id>-*.md` task file, or a `work/reports/<other-id>/**` file
 * (#1076). These are written into a task worktree by the server (activity/CTO
 * notes, task sync, merges of main) and must never ride a commit made in that
 * worktree: a bare `git commit` folds whatever is staged into the branch, so a
 * checkpoint that only meant to capture the engineer's own work re-commits a
 * sibling task's file, and the branch then fails the landing preflight
 * ("the diff changes another task's bookkeeping").
 *
 * This task's own markdown (`work/<taskId>-*.md`) and its own report directory
 * (`work/reports/<taskId>/**`) are NOT foreign and are never returned.
 * `taskId` is required: without it the caller cannot tell its own file from a
 * sibling's, and every `work/*.md` would look foreign.
 */
export function foreignTaskBookkeepingPaths(
  paths: string[],
  filter: WorkFileFilter & { taskId: string },
): string[] {
  const workDir = filter.workDir ?? "work";
  const ownTaskPrefix = `${withTrailingSlash(workDir)}${filter.taskId}-`;
  const reportsPrefixes = [
    `${withTrailingSlash(workDir)}reports/`,
    `${withTrailingSlash(workDir)}engineering-reports/`,
  ];
  const isUnderReports = (path: string): boolean =>
    reportsPrefixes.some((prefix) => path.startsWith(prefix));
  return paths.filter((path) => {
    const isOwnTaskFile = path.startsWith(ownTaskPrefix) && path.endsWith(".md");
    if (isOwnTaskFile) return false;
    if (isOwnReportPath(path, { workDir }, filter.taskId)) return false;
    // Another task's report lives under the reports dir but is not ours; the
    // task markdown case is any `work/<other-id>-*.md`.
    if (isUnderReports(path)) return true;
    return isTaskMarkdownBookkeepingPath(path, workDir);
  });
}

/**
 * Another task's bookkeeping paths already STAGED in `worktree`'s index (#1076).
 *
 * The dirty-file list (`uncommittedWorkFiles`) discounts every `work/` path as
 * generated/runtime, so a foreign `work/<other-id>-*.md` left staged by an
 * earlier `git add -A` is invisible there and survives into the next bare
 * commit. This reads the index directly (`git diff --cached --name-only`), so a
 * commit boundary can reset exactly the foreign paths the index holds.
 */
export async function stagedForeignBookkeepingPaths(
  worktree: string,
  filter: WorkFileFilter & { taskId: string },
): Promise<string[]> {
  const res = await runGit(worktree, ["diff", "--no-renames", "--cached", "--name-only"], 15_000);
  if (res.status !== 0) return [];
  const staged = res.stdout
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
  return foreignTaskBookkeepingPaths(staged, filter);
}

const REPOOS_CONFIG_PATH = "repoos.toml";

/**
 * Paths under managed bookkeeping dirs that a task branch must not carry — the
 * same set `isForbiddenTaskScopePath` flags for landing, except `repoos.toml`
 * (handled by `guardStrayRepoosTomlOnTaskBranch`). Covers `work/`, `inputs/`,
 * and `stories/` (#1086).
 */
export function foreignScopeDriftPaths(
  paths: string[],
  opts: {
    taskId: string;
    ownTaskFile: string | null;
    workDir?: string;
    inputsDir?: string;
    storiesDir?: string;
  },
): string[] {
  const workDir = opts.workDir ?? "work";
  const inputsDir = opts.inputsDir ?? "inputs";
  const storiesDir = opts.storiesDir ?? "stories";
  const inputsPrefix = withTrailingSlash(inputsDir);
  const storiesPrefix = withTrailingSlash(storiesDir);
  const workPrefix = withTrailingSlash(workDir);
  const workForeign = new Set(
    foreignTaskBookkeepingPaths(
      paths.filter((p) => p.startsWith(workPrefix)),
      { workDir, taskId: opts.taskId },
    ),
  );
  return paths.filter((p) => {
    if (p === REPOOS_CONFIG_PATH || p === opts.ownTaskFile) return false;
    if (p.startsWith(workPrefix)) return workForeign.has(p);
    if (p.startsWith(inputsPrefix) || p.startsWith(storiesPrefix)) return true;
    return false;
  });
}

async function foreignBookkeepingHealCandidates(
  worktree: string,
  baseFull: string,
  dirPrefixes: string[],
): Promise<string[] | null> {
  const paths = new Set<string>();
  const addLines = (stdout: string): void => {
    for (const p of stdout
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean)) {
      paths.add(p);
    }
  };
  const committed = await runGit(
    worktree,
    ["diff", "--name-only", `${baseFull}..HEAD`, "--", ...dirPrefixes],
    15_000,
  );
  if (committed.status !== 0) return null;
  addLines(committed.stdout);
  for (const args of [
    ["diff", "--cached", "--name-only", "--", ...dirPrefixes],
    ["diff", "--name-only", "--", ...dirPrefixes],
    ["ls-files", "--others", "--exclude-standard", "--", ...dirPrefixes],
  ] as const) {
    const run = await runGit(worktree, [...args], 15_000);
    if (run.status !== 0) return null;
    addLines(run.stdout);
  }
  return [...paths];
}

/**
 * Restore main's copy of foreign bookkeeping under `work/`, `inputs/`, and
 * `stories/` on a task branch (#1076, #1086). Candidates come from committed
 * drift, the index, the working tree, and untracked files so handoff does not
 * leave the reporter's "modified + untracked" siblings behind.
 *
 * Same rule close-out applies (`resetForeignWorkFiles`), with one nuance (#1086):
 * siblings present at the merge-base get main's current tip; post-merge siblings
 * that only exist on main after the branch point are dropped from the branch
 * entirely rather than copied in.
 *
 * Changed paths are still graded over `merge-base..HEAD`; restoring main's
 * bytes removes the foreign path from that diff (or matches main so scope can
 * pass). `baseBranch` is the integration branch (normally `main`), resolved by
 * the caller via `resolveDefaultBranch`, not the main checkout's
 * `currentBranch()` (#1076).
 *
 * Returns the repo-relative foreign paths it touched, empty when there were
 * none. Fails soft (`[]`) when the branch point or base tip cannot be resolved.
 * Throws on git failures; handoff fails closed on those errors, while sync's
 * `healForeignBookkeepingAfterSync` swallows them as best-effort.
 */
export async function restoreForeignTaskBookkeepingFromMain(opts: {
  worktree: string;
  baseBranch: string;
  taskId: string;
  /** This task's own task file (repo-relative) — never restored or removed. */
  ownTaskFile: string | null;
  workDir?: string;
  inputsDir?: string;
  storiesDir?: string;
}): Promise<string[]> {
  const workDir = opts.workDir ?? "work";
  const inputsDir = opts.inputsDir ?? "inputs";
  const storiesDir = opts.storiesDir ?? "stories";
  const dirPrefixes = [workDir, inputsDir, storiesDir].map(withTrailingSlash);
  const mainSha = (
    await runGit(opts.worktree, ["rev-parse", "--verify", `${opts.baseBranch}^{commit}`], 15_000)
  ).stdout.trim();
  if (!mainSha) return [];
  const baseFull = (
    await runGit(opts.worktree, ["merge-base", opts.baseBranch, "HEAD"], 15_000)
  ).stdout.trim();
  if (!baseFull) return [];
  const candidates = await foreignBookkeepingHealCandidates(opts.worktree, baseFull, dirPrefixes);
  if (candidates === null) return [];
  const foreign = foreignScopeDriftPaths(candidates, {
    taskId: opts.taskId,
    ownTaskFile: opts.ownTaskFile,
    workDir,
    inputsDir,
    storiesDir,
  });
  if (foreign.length === 0) return [];

  // Foreign bookkeeping the branch touched is healed in two classes (#1076, #1086):
  // - At the merge-base: take main's tip (not the stale merge-base bytes) so a
  //   modified sibling matches what main legitimately has.
  // - Main gained the file only after the branch point: drop it from the branch
  //   entirely — the branch must not carry another task's post-merge files.
  // - Not on main: drop the stray branch addition.
  const restoreFromMain: string[] = [];
  const dropFromBranch: string[] = [];
  for (const p of foreign) {
    const onMain = await runGit(opts.worktree, ["cat-file", "-e", `${mainSha}:${p}`], 5_000);
    if (onMain.status !== 0) {
      dropFromBranch.push(p);
      continue;
    }
    const atBase = await runGit(opts.worktree, ["cat-file", "-e", `${baseFull}:${p}`], 5_000);
    if (atBase.status === 0) restoreFromMain.push(p);
    else dropFromBranch.push(p);
  }
  if (restoreFromMain.length > 0) {
    const restore = await runGit(
      opts.worktree,
      ["checkout", mainSha, "--", ...restoreFromMain],
      15_000,
    );
    if (restore.status !== 0) {
      throw new Error(
        `could not restore main's copy of another task's bookkeeping: ${restore.stderr.trim()}`,
      );
    }
    await runGit(opts.worktree, ["add", "--", ...restoreFromMain], 10_000);
  }
  if (dropFromBranch.length > 0) {
    const trackedDrop: string[] = [];
    const untrackedDrop: string[] = [];
    for (const p of dropFromBranch) {
      const listed = await runGit(opts.worktree, ["ls-files", "--", p], 5_000);
      if (listed.status === 0 && listed.stdout.trim()) trackedDrop.push(p);
      else untrackedDrop.push(p);
    }
    // `-f`: a branch-added sibling can also have a dirty working-tree copy (a
    // board write lands after the branch added it). Plain `git rm` refuses
    // ("has local modifications") and would abort the handoff on the very drift
    // this restores — force it, since a task never keeps another task's
    // bookkeeping anyway.
    if (trackedDrop.length > 0) {
      const removed = await runGit(opts.worktree, ["rm", "-qf", "--", ...trackedDrop], 10_000);
      if (removed.status !== 0) {
        throw new Error(`could not drop stray bookkeeping files: ${removed.stderr.trim()}`);
      }
    }
    if (untrackedDrop.length > 0) {
      const cleaned = await runGit(opts.worktree, ["clean", "-f", "--", ...untrackedDrop], 10_000);
      if (cleaned.status !== 0) {
        throw new Error(`could not remove untracked bookkeeping: ${cleaned.stderr.trim()}`);
      }
    }
  }
  const stagedList = await runGit(
    opts.worktree,
    ["diff", "--cached", "--name-only", "--", ...foreign],
    10_000,
  );
  if (stagedList.status !== 0) {
    throw new Error(
      `could not list staged bookkeeping restore: ${stagedList.stderr.trim() || stagedList.stdout.trim()}`,
    );
  }
  const toCommit = stagedList.stdout
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
  if (toCommit.length === 0) return foreign;
  const staged = await runGit(
    opts.worktree,
    ["diff", "--cached", "--quiet", "--", ...toCommit],
    10_000,
  );
  if (staged.status === 0) return foreign;
  if (staged.status !== 1) {
    throw new Error(
      `could not verify staged bookkeeping restore: ${staged.stderr.trim() || staged.stdout.trim()}`,
    );
  }
  // Pathspec-scoped commit: only paths that are actually staged are committed,
  // so an index-only drop (staged sibling removed, never on HEAD) needs no commit.
  const commit = await runGit(
    opts.worktree,
    [
      "commit",
      "-m",
      `chore(#${opts.taskId}): restore or drop ${toCommit.length} other task's bookkeeping file(s) from main`,
      "--",
      ...toCommit,
    ],
    20_000,
  );
  if (commit.status !== 0) {
    throw new Error(`could not commit bookkeeping restore: ${commit.stderr.trim()}`);
  }
  notifyGitMutation(opts.worktree, "commit");
  return foreign;
}

/**
 * Drop the tracked `dist/` from a task worktree's branch, as one bookkeeping
 * commit, without letting any OTHER task's `work/` bookkeeping ride along
 * (#1076). `dist/` is regenerated from source on main right after the close-out
 * merge, and leaving it tracked makes hashed Vite asset filenames conflict
 * artificially.
 *
 * The commit must stay bare: after `git rm -r --cached -- dist/`, the deletion
 * is untracked in the working tree, so a pathspec commit (`git commit -- dist/`)
 * sees nothing to commit and leaves `dist/` tracked in HEAD (a silent no-op).
 * A bare commit would otherwise fold in whatever the index holds — including a
 * sibling's `work/<other-id>-*.md` staged by a concurrent board write — so the
 * foreign paths are unstaged first. Returns true when a commit was made.
 */
export async function dropDistBeforeMerge(
  worktree: string,
  filter: WorkFileFilter & { taskId: string },
): Promise<boolean> {
  const tracked = await runGit(worktree, ["ls-files", "dist/"], 5000);
  if (tracked.status !== 0 || tracked.stdout.trim().length === 0) return false;
  await runGit(worktree, ["rm", "-r", "--cached", "--", "dist/"], 15_000);
  const foreign = await stagedForeignBookkeepingPaths(worktree, filter);
  if (foreign.length > 0) {
    await runGit(worktree, ["reset", "--quiet", "HEAD", "--", ...foreign], 15_000);
  }
  const commit = await runGit(worktree, ["commit", "-m", "chore: drop dist before merge"], 15_000);
  if (commit.status === 0) notifyGitMutation(worktree, "commit");
  return commit.status === 0;
}

/** Repo-relative path of the project config file on the primary checkout. */
export const REPOOS_CONFIG_REL = "repoos.toml";

/** True when dirty `repoos.toml` on disk has content the forgiving parser skipped. */
export function dirtyRepoosTomlUnparseable(root: string): boolean {
  const path = join(root, REPOOS_CONFIG_REL);
  if (!existsSync(path)) return false;
  const work = readFileSync(path, "utf8");
  return repoosTomlHasUnparsedContent(work);
}

export interface BlockingMainDirtyPathsOpts {
  /** When true, a dirty `repoos.toml` still blocks; when false it is publish checkpoint churn (#1362). */
  repoosTomlUnparseable?: boolean;
}

/**
 * The dirty paths on `main` that must block close-out. Task markdown under the
 * work dir is excluded: the publish step checkpoint-commits it when the merge
 * leaves it untouched, and stashes/pops it when the merge would overwrite it,
 * so it can never abort a publish or lose an edit (#1020). A dirty, parseable
 * `repoos.toml` is excluded too (#1362): publish checkpoint-commits it the same
 * way. Everything else — a source file, a report, a reminder/schedule/input, or
 * an unparseable `repoos.toml` — still blocks exactly as before.
 */
export function blockingMainDirtyPaths(
  paths: string[],
  dirs: { workDir?: string } = {},
  opts: BlockingMainDirtyPathsOpts = {},
): string[] {
  const workDir = dirs.workDir ?? "work";
  const repoosTomlUnparseable = opts.repoosTomlUnparseable === true;
  return paths.filter((path) => {
    if (isTaskMarkdownBookkeepingPath(path, workDir)) return false;
    if (path === REPOOS_CONFIG_REL && !repoosTomlUnparseable) return false;
    return true;
  });
}

/**
 * Repo-relative paths that differ between the trees at `fromSha` and `toSha`
 * (two-commit diff, either order). Renames are reported as delete + add
 * (`--no-renames`) so a source file moved into `work/*.md` cannot masquerade as
 * bookkeeping-only drift. Returns null when git could not produce the diff.
 */
export async function pathsChangedBetweenCommits(
  root: string,
  fromSha: string,
  toSha: string,
): Promise<string[] | null> {
  if (fromSha === toSha) return [];
  const res = await runGit(
    root,
    ["-c", "core.quotepath=false", "diff", "--name-only", "--no-renames", fromSha, toSha],
    15_000,
  );
  if (res.status !== 0) return null;
  return res.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

/**
 * Porcelain ` D`: deleted in the working tree, unchanged in the index. Shows up
 * when tracked files vanish from disk without a `git rm` — including a worktree
 * directory half-deleted during `git worktree remove`.
 */
function isWorktreeOnlyDeletion(status: string): boolean {
  return status.length >= 2 && status[0] === " " && status[1] === "D";
}

/**
 * True when `candidate` is strictly inside `dir`, comparing normalised
 * (not realpath'd) paths. Callers canonicalise the side that needs it.
 */
function isInsideDir(dir: string, candidate: string): boolean {
  const rel = relative(dir, candidate);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

/** `realpathSync` with a lexical fallback for paths that do not resolve. */
function canonicalPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

/**
 * True when `relPath` is a symlink in the worktree pointing into `mainRoot`.
 * RepoOS provisions the main checkout's gitignored `.env` this way
 * ({@link linkInheritedEnv}), so deleting the worktree deletes only the link —
 * the target survives. A symlink to anywhere else is the task's own file.
 *
 * Both the resolved target and the link's literal destination are checked, so
 * a dangling `.env` link (main's file was deleted after linking) still counts.
 */
function isSymlinkIntoMain(worktreePath: string, relPath: string, mainRoot: string): boolean {
  const trimmed = relPath.replace(/\/+$/, "");
  if (!trimmed) return false;
  const absolute = join(worktreePath, trimmed);
  let entry: ReturnType<typeof lstatSync>;
  try {
    entry = lstatSync(absolute);
  } catch {
    return false;
  }
  if (!entry.isSymbolicLink()) return false;
  const targets = new Set<string>();
  try {
    targets.add(realpathSync(absolute));
  } catch {
    /* dangling — fall back to the literal destination below */
  }
  try {
    const literal = resolve(dirname(absolute), readlinkSync(absolute));
    targets.add(literal);
    // Canonicalise the parent so a dangling target still lines up with a main
    // root reached through a symlink (macOS `/var` -> `/private/var`).
    targets.add(join(canonicalPath(dirname(literal)), basename(literal)));
  } catch {
    /* unreadable link — not provably provisioned */
  }
  const roots = [resolve(mainRoot), canonicalPath(mainRoot)];
  for (const target of targets) {
    for (const root of roots) {
      if (isInsideDir(root, target)) return true;
    }
  }
  return false;
}

/**
 * The subset of `paths` that git ignores in the main checkout. Uses
 * `check-ignore`, so it honours `.gitignore`, `.git/info/exclude` and the
 * global excludes file. Any failure yields an empty set: counting a path as
 * work is the safe answer, never assuming it is disposable.
 */
function gitIgnoredInMain(mainRoot: string, paths: string[]): Set<string> {
  if (paths.length === 0) return new Set();
  // `-z` needs `--stdin`; this call passes pathspecs, so newline output is the
  // machine format. A path git has to C-quote simply won't match, and a path
  // that doesn't match stays counted as work — the safe direction.
  const run = gitCapture(mainRoot, ["check-ignore", "--", ...paths]);
  if (run.status !== 0) return new Set();
  return new Set(
    run.stdout
      .split("\n")
      .map((p) => p.replace(/\r$/, "").replace(/\/+$/, ""))
      .filter(Boolean),
  );
}

export interface UncommittedWorkFilesOptions {
  /**
   * When set, ` D` entries for paths that still exist at this ref are omitted.
   * Missing on disk but present at the ref is not uncommitted *content* work
   * (#0609) — close-out uses this after a merged branch when removal stalled.
   */
  omitWorktreeDeletionsPresentAtRef?: string;
  /** Passed through to `git status` for untracked directory expansion (#1096). */
  untrackedFiles?: DirtyFilesOptions["untrackedFiles"];
  /**
   * Main checkout root. When set, untracked (`??`) paths that RepoOS
   * provisioned into the worktree are not task work: a symlink resolving into
   * the main checkout (the inherited `.env`, #1135) or a path main's ignore
   * rules already cover. Without this a half-removed worktree reports the
   * RepoOS-created `.env` symlink as leftover work and close-out keeps the
   * worktree for a file the merge never carried anyway.
   *
   * Only `??` entries are eligible — a tracked file's modification is real
   * work whatever the ignore rules say.
   */
  ignoreProvisionedFromMain?: string;
}

/**
 * The uncommitted files in a checkout that represent a task's OWN work —
 * `dirtyFiles` minus {@link isGeneratedOrRuntimePath}. Used for the task
 * worktree, where the question is "is there untested work a close-out would
 * silently delete" rather than "will git abort this merge" (the main checkout
 * needs that stricter, whole-tree answer, which is why it stays on
 * `dirtyFiles`).
 *
 * Fails closed exactly like `dirtyFiles`: an unreadable status throws
 * `GitDirtyCheckError` rather than reporting an empty list, so a caller cannot
 * treat "could not tell" as "nothing to lose".
 *
 * {@link UncommittedWorkFilesOptions.omitWorktreeDeletionsPresentAtRef} is
 * close-out only: it discounts half-removed worktree artifacts without changing
 * the default answer for handoff and pre-merge guards.
 */
export async function uncommittedWorkFiles(
  root: string,
  filter: WorkFileFilter = {},
  opts: UncommittedWorkFilesOptions = {},
): Promise<string[]> {
  const ref = opts.omitWorktreeDeletionsPresentAtRef;
  const statusOpts: DirtyFilesOptions = {};
  if (opts.untrackedFiles) statusOpts.untrackedFiles = opts.untrackedFiles;
  const entries = await dirtyFilesDetailed(root, statusOpts);

  // RepoOS-provisioned untracked paths are not work: the inherited `.env`
  // symlink points at the main checkout, and anything main's ignore rules
  // cover was never going to be carried by the merge either (#1135).
  const provisioned = new Set<string>();
  const mainRoot = opts.ignoreProvisionedFromMain;
  if (mainRoot) {
    const untracked = entries.filter((e) => e.status === "??").map((e) => e.path);
    const ignoredInMain = gitIgnoredInMain(mainRoot, untracked);
    for (const path of untracked) {
      if (ignoredInMain.has(path.replace(/\/+$/, "")) || isSymlinkIntoMain(root, path, mainRoot)) {
        provisioned.add(path);
      }
    }
  }

  const out: string[] = [];
  for (const e of entries) {
    if (provisioned.has(e.path)) continue;
    if (isWorktreeOnlyDeletion(e.status)) {
      if (ref) {
        const atRef = gitCapture(root, ["cat-file", "-e", `${ref}:${e.path}`]);
        if (atRef.status === 0) continue;
      }
    }
    if (!isGeneratedOrRuntimePath(e.path, filter)) out.push(e.path);
  }
  return out;
}

/**
 * The tab-indented paths git lists when a merge aborts because a dirty or
 * untracked working-tree file would be overwritten, e.g.:
 *
 *   error: Your local changes to the following files would be overwritten by
 *   merge:
 *   	dist/.build-info.json
 *   Please commit your changes or stash them before you merge. Aborting
 */
function blockingFiles(stderr: string): string[] {
  return stderr
    .split("\n")
    .map((l) => l.replace(/\r$/, ""))
    .filter((l) => l.startsWith("\t") && l.trim() !== "")
    .map((l) => l.trim());
}

/**
 * Whether a path that conflicted between two sides is one the merge is allowed
 * to resolve on its own: it matches an `autoResolve` entry (generated output,
 * the closing task's own file) or an `autoResolveOurs` entry (unrelated task
 * files, where main's copy wins). A conflicted path matching neither is a REAL
 * conflict. This is the single definition of "a real conflict" shared by the
 * real merge and `mergeBranch`'s dry-run pre-flight, so the two can never drift.
 */
export function isResolvableConflict(
  path: string,
  opts: { autoResolve?: string[]; autoResolveOurs?: string[] },
): boolean {
  const matches = (rule: string, p: string): boolean =>
    p === rule || p.startsWith(rule.endsWith("/") ? rule : rule + "/");
  return [...(opts.autoResolve ?? []), ...(opts.autoResolveOurs ?? [])].some((r) =>
    matches(r, path),
  );
}

/**
 * Whether `root`'s checkout is mid-operation (merge, rebase, cherry-pick,
 * revert). Used by `dryRunMergeBranch` to refuse a merge it could not cleanly
 * back out of. `git rev-parse --git-path` resolves the per-worktree location.
 */
function hasInProgressGitOperation(root: string): boolean {
  for (const name of [
    "MERGE_HEAD",
    "CHERRY_PICK_HEAD",
    "REVERT_HEAD",
    "rebase-merge",
    "rebase-apply",
  ]) {
    const path = git(root, ["rev-parse", "--git-path", name]);
    if (!path) continue;
    if (existsSync(isAbsolute(path) ? path : join(root, path))) return true;
  }
  return false;
}

/**
 * The dry-run half of `mergeBranch` (#0358): answer "would this merge hit a
 * real, non-auto-resolvable conflict?" without leaving any trace. Runs
 * `git merge --no-commit --no-ff` in the given checkout (the task's own
 * worktree for the close-out pre-flight) and ALWAYS aborts, so the working
 * tree, index and branch ref are exactly as found. `--no-ff` is required:
 * without it a fast-forward would move the branch ref and `--no-commit` would
 * not stop it.
 *
 * Classification reuses `isResolvableConflict`, the same predicate the real
 * merge uses. A merge that cannot run cleanly at all (a dirty checkout git
 * refuses to touch, unrelated histories, git missing) is reported as a
 * non-conflict failure so the caller can fail open into the normal flow.
 */
async function dryRunMergeBranch(
  root: string,
  branch: string,
  opts: { autoResolve?: string[]; autoResolveOurs?: string[] },
): Promise<MergeBranchResult> {
  // A checkout already mid-merge/rebase is not a state this check may touch:
  // its unmerged paths are not a property of the branch-vs-main merge, and
  // `merge --abort` would destroy the user's in-progress operation. Fail open.
  if (hasInProgressGitOperation(root)) {
    return {
      merged: false,
      ff: false,
      conflicts: [],
      reason: "pre-flight skipped: a merge or rebase is already in progress",
    };
  }
  const run = await runGit(root, ["merge", "--no-commit", "--no-ff", branch], 60_000);
  if (run.status === 0) {
    // A merge that makes no changes (branch already an ancestor of the
    // checkout) is reported as a clean, no-op success WITHOUT ever setting
    // MERGE_HEAD — there is nothing to abort, and calling `merge --abort`
    // anyway would itself fail ("MERGE_HEAD not found"). Only abort when
    // there is actually a merge in progress to undo.
    if (hasInProgressGitOperation(root)) {
      const abort = await runGit(root, ["merge", "--abort"], 4000);
      if (abort.status !== 0) {
        // The merge itself succeeded, but the checkout is now mid-merge and
        // we failed to undo it: the "clean merge" verdict is no longer
        // trustworthy and the caller must not act on it. Fail open.
        return {
          merged: false,
          ff: false,
          conflicts: [],
          reason: "pre-flight skipped: merge --abort failed, checkout left mid-merge",
        };
      }
    }
    return { merged: true, ff: false, conflicts: [] };
  }
  if (/would be overwritten by merge/.test(run.stderr)) {
    // Do NOT commit the blocking files here the way the real merge does: this
    // checkout belongs to the task's own worktree, so writing to its history
    // would be a side effect the pre-flight must never have. Fail open.
    return {
      merged: false,
      ff: false,
      conflicts: [],
      reason: "pre-flight skipped: working tree not clean",
    };
  }
  const conflicts =
    git(root, ["diff", "--name-only", "--diff-filter=U"])?.split("\n").filter(Boolean) ?? [];
  const blocking = conflicts.filter((p) => !isResolvableConflict(p, opts));
  const abort = await runGit(root, ["merge", "--abort"], 4000);
  if (abort.status !== 0) {
    // Same reasoning as above: the checkout's merge state is no longer known,
    // so a "conflict" verdict here would risk sending a repair engineer into
    // a worktree that is not actually mid-merge on the branch it expects, or
    // still mid-merge with conflicts unresolved.
    return {
      merged: false,
      ff: false,
      conflicts: [],
      reason: "pre-flight skipped: merge --abort failed, checkout left mid-merge",
    };
  }
  if (blocking.length > 0) {
    return {
      merged: false,
      ff: false,
      conflicts: blocking,
      reason: "merge conflict",
    };
  }
  if (conflicts.length > 0) {
    // Every conflicted path auto-resolves, so the real merge completes cleanly.
    return { merged: true, ff: false, conflicts: [] };
  }
  return {
    merged: false,
    ff: false,
    conflicts: [],
    reason:
      `${run.stderr}\n${run.stdout}`.trim().split("\n").filter(Boolean).slice(0, 4).join(" ") ||
      "pre-flight merge failed",
  };
}

/**
 * Merge `branch` into the CURRENT checkout — the main worktree, never the
 * task's worktree. Default merge semantics: fast-forward when main is an
 * ancestor of the branch, otherwise a merge commit (`--no-edit` so we never
 * block on an editor). Longer timeout than `git()`: real merges are slow.
 *
 * A dirty working tree aborts `git merge` outright (e.g. the build marker that
 * `repoos check` regenerates on every run). Rather than fail, the exact files
 * git refuses to overwrite are committed and the merge is retried once.
 *
 * On a conflict the merge is aborted (`git merge --abort`) so nothing is left
 * half-applied; the conflicted file list is returned and the branch stays
 * untouched. The exception: when every conflicted path is listed in
 * `opts.autoResolve`, the branch's version is taken (`--theirs`) and the merge
 * is completed — used for the task file, which always changes on both sides of
 * a close-out merge and whose branch version is authoritative for the task's
 * final state.
 *
 * `opts.dryRun` answers the same conflict question non-destructively (see
 * `dryRunMergeBranch`) — no commit, no branch move, the checkout restored.
 */
export async function mergeBranch(
  root: string,
  branch: string,
  opts: {
    autoResolve?: string[];
    autoResolveOurs?: string[];
    dryRun?: boolean;
    /** When true, lockfile-only conflicts are resolved by regenerating the lockfile (#0679). */
    regenerateLockfileConflicts?: boolean;
    /**
     * The task id whose branch is merging. When set, a lockfile-regeneration
     * merge commit unstages any other task's `work/` bookkeeping the index may
     * hold, so a sibling's file can never ride the merge commit (#1076).
     */
    taskId?: string;
    /** Work/cache dirs for the foreign-bookkeeping filter (#1076). */
    workFileFilter?: { workDir?: string; cacheDir?: string };
  } = {},
): Promise<MergeBranchResult> {
  if (opts.dryRun) return dryRunMergeBranch(root, branch, opts);
  const head = currentBranch(root);
  let ff = head !== null && branch !== head && isAncestor(root, head, branch) === true;
  let run = await runGit(root, ["merge", "--no-edit", branch], 60_000);
  if (run.status !== 0 && /would be overwritten by merge/.test(run.stderr)) {
    const blocking = blockingFiles(run.stderr);
    if (blocking.length > 0) {
      for (const p of blocking) git(root, ["add", "--", p]);
      // Main checkout, not a task worktree: the human may have other staged
      // work here, so this bare commit is left as-is by design (#1076 scope).
      if (git(root, ["commit", "-m", "chore: sync working tree before merge"]) !== null) {
        notifyGitMutation(root, "commit");
        ff = false;
        run = await runGit(root, ["merge", "--no-edit", branch], 60_000);
      }
    }
  }
  const stderr = `${run.stderr}\n${run.stdout}`;
  if (run.status === 0) {
    // The close-out publish merge lands straight on the main checkout — the
    // sidebar git-state indicator must see the new head (#0584).
    notifyGitMutation(root, "merge");
    return { merged: true, ff, conflicts: [] };
  }
  // Authoritative conflicted paths come from the merge-in-progress index, not
  // from parsing git's prose (modify/delete and rename messages mangle easily).
  const conflicts =
    git(root, ["diff", "--name-only", "--diff-filter=U"])?.split("\n").filter(Boolean) ?? [];
  if (conflicts.length > 0) {
    // A conflicted path is auto-resolvable when it matches an `autoResolve`
    // entry exactly or sits under a directory entry (e.g. "dist/").
    const autoResolvable = (p: string): boolean =>
      (opts.autoResolve ?? []).some((r) => p === r || p.startsWith(r.endsWith("/") ? r : r + "/"));
    const keepOurs = (p: string): boolean =>
      (opts.autoResolveOurs ?? []).some(
        (r) => p === r || p.startsWith(r.endsWith("/") ? r : r + "/"),
      );
    const blocking = conflicts.filter((p) => !isResolvableConflict(p, opts));
    if (conflicts.every((p) => autoResolvable(p) || keepOurs(p))) {
      // Task metadata may be updated concurrently. The closing task's branch
      // copy is authoritative, while unrelated task files must retain main's
      // newer activity/status. Resolve each direction explicitly rather than
      // applying `-X theirs` to every task file wholesale.
      for (const p of conflicts) {
        const side = autoResolvable(p) ? "--theirs" : "--ours";
        const resolved = await runGit(root, ["checkout", side, "--", p], 10_000);
        if (resolved.status !== 0) break;
      }
      const staged = await runGit(root, ["add", "-A", "--", ...conflicts], 10_000);
      // Mid-merge on the main checkout, not a task worktree: git refuses a
      // pathspec commit here, so the bare merge commit stays (#1076 scope).
      const commit =
        staged.status === 0 ? await runGit(root, ["commit", "--no-edit"], 15_000) : null;
      if (commit?.status === 0) {
        notifyGitMutation(root, "merge");
        return { merged: true, ff: false, conflicts: [] };
      }
      await runGit(root, ["merge", "--abort"], 4000);
      // Every conflicted path was auto-resolvable, but the resolution itself
      // failed to commit. Report that explicitly rather than a generic failure —
      // the auto-resolvable paths are not the real culprit, so they are excluded
      // from `conflicts` (nothing there genuinely blocks a hand-led resolution).
      return {
        merged: false,
        ff: false,
        conflicts: [],
        reason:
          `auto-resolve failed for ${conflicts.join(", ")}` +
          (commit && commit.stderr.trim() ? `: ${commit.stderr.trim()}` : ""),
      };
    }
    // A genuine, non-auto-resolvable conflict (or a mix of one with auto-
    // resolvable bookkeeping, e.g. the task's own file). Return ONLY the paths
    // that genuinely block the merge so a hand-led resolution — and the debugger
    // the user is routed to — sees the real culprit, never the task-file
    // bookkeeping that the close-out is supposed to auto-resolve anyway (#0271).
    // This is consistent with `preflightMerge`, which already filters to the
    // unresolved (non-auto-resolvable) paths.
    // Lockfile-only conflicts: regenerate instead of failing (#0679).
    if (opts.regenerateLockfileConflicts && isLockfileOnlyConflicts(blocking)) {
      const regen = await tryCompleteMergeByRegeneratingLockfile(root, {
        taskId: opts.taskId,
        filter: opts.workFileFilter ? workFileFilter(opts.workFileFilter) : undefined,
      });
      if (regen.ok) {
        notifyGitMutation(root, "merge");
        return { merged: true, ff: false, conflicts: [] };
      }
    }
    // Nothing may be left half-applied: back out of the merge entirely.
    await runGit(root, ["merge", "--abort"], 4000);
    return {
      merged: false,
      ff: false,
      conflicts: blocking,
      reason: "merge conflict",
    };
  }
  return {
    merged: false,
    ff: false,
    conflicts: [],
    reason: stderr.trim().split("\n").filter(Boolean).slice(0, 4).join(" ") || "merge failed",
  };
}

/**
 * Marker RepoOS tags its own publish-time stash with, so `popPublishStash`
 * always finds that entry and never touches a stash the human created (#0820).
 */
export const PUBLISH_STASH_MESSAGE = "repoos: publish stash";

export interface StashPublishPathsResult {
  /** True when the stash entry was created (nothing to stash → false). */
  created: boolean;
  /** False when `git stash push` itself failed; no entry was created then. */
  ok: boolean;
  reason?: string;
}

/**
 * Stash exactly `paths` so a subsequent merge may overwrite them, tagging the
 * entry with `message` so `popPublishStash` finds it again (#0820). Untracked
 * files are included: a branch that adds a path already present untracked aborts
 * the merge the same way a modified tracked file does. Fail-soft — `ok` is false
 * and no entry is created when git refuses.
 */
export async function stashPublishPaths(
  root: string,
  paths: string[],
  message: string = PUBLISH_STASH_MESSAGE,
): Promise<StashPublishPathsResult> {
  if (paths.length === 0) return { ok: true, created: false };
  const before = (
    await runGit(root, ["rev-parse", "-q", "--verify", "refs/stash"], 4000)
  ).stdout.trim();
  const run = await runGit(
    root,
    ["stash", "push", "--include-untracked", "-m", message, "--", ...paths],
    60_000,
  );
  if (run.status !== 0) {
    return {
      ok: false,
      created: false,
      reason: run.stderr.trim() || run.stdout.trim() || "git stash failed",
    };
  }
  // `git stash push` exits 0 even when a pathspec matched nothing to save
  // ("No local changes to save"), so confirm an entry actually landed.
  const after = (
    await runGit(root, ["rev-parse", "-q", "--verify", "refs/stash"], 4000)
  ).stdout.trim();
  return { ok: true, created: after !== before };
}

export interface PopPublishStashResult {
  ok: boolean;
  /** Unmerged paths left in the working tree when the pop conflicted. */
  conflicts: string[];
  /** The stash ref that was popped (or attempted). */
  ref: string;
  reason?: string;
}

/**
 * Pop RepoOS's publish stash — the topmost entry tagged `message` — reapplying
 * the local edits on top of the merged tree (#0820). On conflict git KEEPS the
 * stash on its own; this never drops it on failure, so the user's edit is never
 * discarded, and `conflicts` names the unmerged paths for the caller to report.
 */
export async function popPublishStash(
  root: string,
  message: string = PUBLISH_STASH_MESSAGE,
): Promise<PopPublishStashResult> {
  const list = await runGit(root, ["stash", "list", "--format=%gd%x09%s"], 10_000);
  const match = list.stdout
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .find((l) => l.includes(message));
  const ref = (match?.split("\t")[0] || "stash@{0}").trim();
  const run = await runGit(root, ["stash", "pop", ref], 60_000);
  if (run.status === 0) return { ok: true, conflicts: [], ref };
  const conflicts = (await runGit(root, ["diff", "--name-only", "--diff-filter=U"], 10_000)).stdout
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  return {
    ok: false,
    conflicts,
    ref,
    reason:
      `${run.stderr}\n${run.stdout}`.trim().split("\n").filter(Boolean).slice(0, 4).join(" ") ||
      "git stash pop failed",
  };
}

/**
 * The diff a publish stash holds, for the error card's detail panel so a user
 * sees exactly what is preserved when the pop conflicts (#0820). Empty when the
 * stash cannot be found or shown.
 */
export async function publishStashDiff(
  root: string,
  message: string = PUBLISH_STASH_MESSAGE,
): Promise<string> {
  const list = await runGit(root, ["stash", "list", "--format=%gd%x09%s"], 10_000);
  const match = list.stdout
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .find((l) => l.includes(message));
  const ref = (match?.split("\t")[0] || "stash@{0}").trim();
  const run = await runGit(root, ["stash", "show", "-p", "--include-untracked", ref], 10_000);
  if (run.status !== 0) return "";
  return run.stdout.trim();
}

export interface SyncBranchResult {
  /** Whether the branch was synced (main merged into its worktree). */
  ok: boolean;
  /** Files that conflicted when the sync merge was aborted. */
  conflicts: string[];
  /** Human-readable failure reason (when not ok). */
  reason?: string;
}

/**
 * Sync `branch` with main: merge the main checkout's current branch into
 * `branch`'s linked worktree. This is the repository's existing "sync with
 * main" operation — the same `mergeBranch` semantics the review-transition
 * auto-sync uses, so the automatic done-flow fallback and the manual route
 * never diverge. On conflict the merge is aborted (nothing half-applied) and
 * the conflict list is returned. Fail-soft: false when the branch has no
 * linked worktree or git is missing.
 */
export async function syncBranchWithMain(
  root: string,
  branch: string,
  opts: { autoResolve?: string[] } = {},
): Promise<SyncBranchResult> {
  const wtPath = worktreePathForBranch(root, branch);
  if (!wtPath) {
    return { ok: false, conflicts: [], reason: "no worktree for branch" };
  }
  const baseBranch = currentBranch(root) ?? "main";
  const result = await mergeBranch(wtPath, baseBranch, opts);
  if (result.merged) return { ok: true, conflicts: [] };
  return {
    ok: false,
    conflicts: result.conflicts,
    reason: result.conflicts.length
      ? `merge conflict: ${result.conflicts.join(", ")}`
      : (result.reason ?? "sync failed"),
  };
}

/**
 * Delete a local branch. The close-out flow only ever deletes a branch that
 * was just merged into main, so `-d` (refuses unless fully merged) is the
 * default. Pass `force: true` for a throwaway branch (a `repoos/integrate/*`
 * candidate) that git will not see as merged.
 * Fail-soft: false when the branch is gone, not merged, or git is missing —
 * the caller treats it as best-effort cleanup.
 */
export function deleteBranch(
  root: string,
  branch: string,
  opts: { force?: boolean } = {},
): boolean {
  return git(root, ["branch", opts.force ? "-D" : "-d", branch]) !== null;
}

/** `git worktree prune` — clears metadata for worktrees whose directory is gone. */
export function pruneWorktrees(root: string): void {
  git(root, ["worktree", "prune"]);
}

/** `git worktree remove`'s refusal text for a tree with uncommitted work. */
const DIRTY_WORKTREE_REFUSAL = /contains modified or untracked files/i;

export interface RemoveWorktreeOptions {
  /**
   * Discard a worktree that has uncommitted work. OFF by default (#0512):
   * plain `git worktree remove` (no `--force`) removes a worktree holding only
   * ignored files — `dist/`, `node_modules/` — but refuses one with modified
   * or untracked files, so not forcing is the guard and costs normal cleanup
   * nothing. Close-out used to force unconditionally and so deleted work no
   * gate had ever tested. Only a caller that has decided the work may be lost
   * passes this: a restart/reset, a throwaway `repoos/integrate/<id>`
   * candidate, or GC of a tree it has already established is merged and clean.
   */
  force?: boolean;
  /** Test seam for verifying daemon teardown without starting Git daemons. */
  stopFsmonitor?: (worktree: string) => void;
}

/**
 * Remove the linked worktree for `branch` and make sure it is really gone.
 * Not forced by default: a worktree with uncommitted work is KEPT and the call
 * returns false (see {@link RemoveWorktreeOptions.force}).
 *
 * Handles the two states a leak actually shows up in:
 *  - directory + metadata present   -> `git worktree remove`
 *  - directory gone, metadata stale -> `remove` fails ("is not a working
 *    tree"), so fall back to `git worktree prune`, then `rm -rf` any leftover
 *    directory and prune once more.
 *
 * Returns false (without removing anything) when `branch` is checked out in a
 * DIFFERENT worktree than expected, is the main checkout — the caller asked to
 * remove the wrong thing — or, unless forced, holds uncommitted work.
 */
export function removeWorktree(
  root: string,
  branch: string,
  opts: RemoveWorktreeOptions = {},
): boolean {
  const force = opts.force === true;
  const path = worktreePaths(root).get(branch);
  if (!path) return true;
  let realRoot = root;
  try {
    realRoot = realpathSync(root);
  } catch {
    /* keep */
  }
  try {
    if (realpathSync(path) === realRoot) return false;
  } catch {
    /* dir gone — safe to continue */
  }

  const removeArgs = (): string[] =>
    force ? ["worktree", "remove", "--force", path] : ["worktree", "remove", path];

  // Stop only after confirming removal is permitted. The daemon may have been
  // started before a human disabled fsmonitor in the shared config, so always
  // ask Git to stop it. A failed dirty-worktree removal must leave its active
  // checkout and daemon alone.
  if (existsSync(path) && (force || worktreeHasNoUncommittedWork(path)))
    (opts.stopFsmonitor ?? stopFsmonitorDaemon)(path);
  const first = gitCapture(root, removeArgs());
  if (first.status === 0) return true;
  if (/is a main working tree|checked out at/i.test(first.stderr)) return false;
  // Uncommitted work: keep the worktree AND its directory. Every fallback
  // below (prune, --force, `rm -rf`) exists for stale metadata and would
  // destroy exactly the work this refusal is protecting (#0512).
  if (!force && DIRTY_WORKTREE_REFUSAL.test(first.stderr)) return false;

  pruneWorktrees(root);
  const second = gitCapture(root, removeArgs());
  if (second.status === 0) return true;
  if (!force && DIRTY_WORKTREE_REFUSAL.test(second.stderr)) return false;

  // Last resort: the registration is stale AND a directory is in the way.
  if (existsSync(path)) {
    // A non-forced removal only gets here when git refused for some reason
    // OTHER than uncommitted work, so the directory is (in principle) junk.
    // Ask git rather than trust that: a checkout we cannot read is not ours
    // to delete.
    if (!force && !worktreeHasNoUncommittedWork(path)) return false;
    try {
      rmSync(path, { recursive: true, force: true });
    } catch {
      /* best-effort */
    }
  }
  pruneWorktrees(root);
  // Success == the branch no longer resolves to any registered worktree.
  return !worktreePaths(root).has(branch);
}

/**
 * Whether `path` is a checkout git reports as clean, used only to decide
 * whether a stale worktree registration's directory is safe to `rm -rf`.
 * Conservative in both directions: a missing directory and a clean one are
 * both "nothing to lose", an unreadable or dirty one is not.
 */
function worktreeHasNoUncommittedWork(path: string): boolean {
  if (!existsSync(path)) return true;
  const status = gitCapture(path, ["status", "--porcelain"]);
  // A non-zero exit means we could not tell — never delete on "unknown".
  if (status.status !== 0) return false;
  const entries = parsePorcelainStatus(status.stdout);
  if (entries.length === 0) return true;
  const head = gitCapture(path, ["rev-parse", "HEAD"]);
  const headRef = head.status === 0 ? head.stdout.trim() : "";
  if (!headRef) return false;
  for (const e of entries) {
    if (isWorktreeOnlyDeletion(e.status)) {
      const atHead = gitCapture(path, ["cat-file", "-e", `${headRef}:${e.path}`]);
      if (atHead.status === 0) continue;
    }
    return false;
  }
  return true;
}

export interface EnsureHotfixResult {
  ok: boolean;
  /** Always config.root — the hotfix runs in the main checkout. */
  path: string;
  /** The branch created or reused. */
  branch: string;
  /** Human-readable failure reason. */
  reason?: string;
}

/**
 * Prepare the main checkout for a hotfix task.
 *
 * 1. Create a `hotfix/<id>-<slug>` branch from main (when hotfixTarget is
 *    "branch") or stay on main (when target is "main").
 * 2. Refuse if the main checkout is dirty.
 * 3. Return config.root as the working directory — the agent runs here.
 */
export function ensureHotfix(
  root: string,
  branch: string,
  hotfixTarget: "branch" | "main",
): EnsureHotfixResult {
  if (!isGitRepositoryRoot(root)) {
    return { ok: false, path: root, branch, reason: "not a git repository" };
  }
  const head = currentBranch(root);
  if (!head) {
    return {
      ok: false,
      path: root,
      branch,
      reason: "could not determine current branch",
    };
  }

  // For branch-mode hotfixes: create the hotfix branch if it doesn't exist,
  // then check it out. For main-mode: verify we're already on main.
  if (hotfixTarget === "branch") {
    if (head !== branch) {
      if (!localBranches(root).has(branch)) {
        if (git(root, ["checkout", "-b", branch]) === null) {
          return {
            ok: false,
            path: root,
            branch,
            reason: `could not create branch ${branch}`,
          };
        }
      } else {
        if (git(root, ["checkout", branch]) === null) {
          return {
            ok: false,
            path: root,
            branch,
            reason: `could not checkout branch ${branch}`,
          };
        }
      }
      // HEAD moved in `root` — the sidebar git-state indicator recomputes on
      // this rather than waiting for a file event or the fallback interval.
      notifyGitMutation(root, "checkout");
    }
  } else {
    if (head !== "main") {
      return {
        ok: false,
        path: root,
        branch,
        reason: "main-mode hotfix requires the main checkout to be on main",
      };
    }
  }

  return { ok: true, path: root, branch };
}

/**
 * Reset the main checkout back to `main` after a hotfix, discarding any
 * in-flight work. Only touches root when it's on a hotfix branch.
 */
export function resetHotfix(root: string, branch: string): boolean {
  // Only safe to reset if we're on the hotfix branch and it's not main.
  const head = currentBranch(root);
  if (!head || head === "main") return false;
  if (head !== branch) return false;
  const back = git(root, ["checkout", "main"]) !== null;
  if (back) notifyGitMutation(root, "checkout");
  return back;
}

/**
 * Get agent-touched files in the working directory: the union of tracked
 * worktree-changed files and newly-added files since the last ref, excluding
 * dist/. Returns an empty list on git failure.
 */
export function agentTouchedFiles(root: string, sinceRef: string): string[] {
  // Staged + unstaged changes (tracked files)
  const diff =
    git(root, ["diff", "--name-only", sinceRef, "--", "."])
      ?.split("\n")
      .map((s) => s.trim())
      .filter(Boolean) ?? [];
  // Untracked files that aren't in dist/
  const untracked =
    git(root, ["ls-files", "--others", "--exclude-standard"])
      ?.split("\n")
      .map((s) => s.trim())
      .filter(Boolean)
      .filter((p) => !p.startsWith("dist/")) ?? [];
  return [...new Set([...diff, ...untracked])];
}
