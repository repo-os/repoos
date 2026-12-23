import { stepTimingsFromOutput } from "../core/check-timings.js";
import { TestFileTimingCollector, testFileTimings } from "../core/test-file-timings.js";
import { TestCaseTimingCollector, pushTimingOutputChunk } from "../core/test-case-timings.js";
/**
 * Remote Validation Runner (#RVR).
 *
 * The close-out gate's expensive half — `bun install` + `bun run build` +
 * `bun run test` — is what makes MTD fail on the developer's machine under
 * memory pressure (see docs/remote-validation.md). This module runs that half
 * on a remote machine via one of two providers:
 *
 * **hetzner** (default) — disposable cloud VM, provisioned on demand:
 *   1. ensure a runner VM exists (create from a prebuilt snapshot, or reuse a
 *      still-warm one), one at a time, never more than one
 *   2. `git bundle` the already-merged candidate tree and scp it up
 *   3. ssh in and run `/opt/repoos/validate.sh` inside the `repoos-ci` Docker
 *      image, stream output, pull artifacts, then arm an idle-shutdown timer
 *
 * **tailscale** — persistent machine on your tailnet, no VM lifecycle:
 *   1. `git bundle` the candidate tree and scp it to the tailnet host
 *   2. ssh in and run `docker run --rm` with the gate script — fresh container
 *      every time, persistent bun-cache volume for speed
 *   3. stream output and pull artifacts (same as Hetzner path)
 *
 * The result is shaped as a {@link CheckSummary} so it is a drop-in for
 * `runCloseOutCheck` in both close-out paths (done.ts, integration-
 * orchestrator.ts). Infra failures (provisioning, ssh, an unreachable host)
 * come back with `transient: true` — the caller decides whether to fail
 * retryably or fall back to a local run (`remoteValidation.fallbackToLocal`).
 * A configuration/routing failure (no host provides a required capability)
 * comes back with `transient: false, configError: true` instead: retrying
 * cannot fix a missing host, and letting `fallbackToLocal` swallow it would
 * run macOS-bound work on the wrong machine (#0521 review).
 *
 * Use {@link createRemoteValidator} (called by server.ts) to get the right
 * implementation for the configured provider.
 */

import { spawn } from "node:child_process";
import {
  TIMEOUT_CLEANUP_GRACE_MS,
  processGroupAlive,
  terminateProcessGroupAndWait,
} from "../core/process-group.js";
import { writeChildStdin } from "../core/child-stdin.js";
import {
  bundleUploadLimitsFromConfig,
  estimateCandidateUploadBytes,
  formatLinkProbeFailure,
  formatBundleUploadDetail,
  LINK_THROUGHPUT_FLOOR_BPS,
  linkProbeAcceptable,
  localPressureOkForLocalGate,
  probeHostLink,
  probeLinkWithRetry,
  readLastCloseOutGateMs,
  runSshForProbe,
  shouldPreferLocalGate,
  sshTransferArgs,
  uploadFileOverSsh,
  type BundleUploadLimits,
  type LinkProbeResult,
} from "./bundle-upload.js";
import { createHash, randomBytes } from "node:crypto";
import { createConnection } from "node:net";
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  appendFileSync,
  existsSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { RepoOSConfig, RemoteValidationConfig, RemoteValidationHost } from "../core/types.js";
import {
  describeCapabilities,
  hostRunner,
  hostSatisfies,
  positiveLimit,
  remoteHostLimit,
  remoteHostUser,
  resolveRemoteHosts,
} from "../core/remote-hosts.js";
import type { Logger } from "../core/logger.js";
import { extractFailedTests, remoteRunHistoryMeta } from "../core/check-failure-summary.js";
import {
  getCheckStore,
  resolveCheckStoreRoot,
  validateCheckTaskId,
  type CheckRunOutcome,
  type CheckRunPhase,
} from "../core/check-store.js";
import type { CheckSummary } from "./done.js";
import { redactSecrets, stripAnsi } from "./done.js";
import { runGit } from "../core/git.js";
import { formatRemotePoolQueueMessage } from "../core/remote-pool-queue.js";
import { ConcurrencyGate, QueueDeadlineError } from "../core/concurrency-gate.js";
import {
  evaluateRunnerHealth,
  formatRunnerHealthLine,
  hostPressureProbeCommand,
  parseHostPressureSample,
  runnerHealthNotice,
  type HostPressureSample,
  type RunnerHealth,
  type RunnerHealthNotice,
} from "../core/runner-health.js";
import { pressureThresholds, type PressureThresholds } from "../core/pressure-guard.js";
import { runnerHealthCheckEnabled } from "../core/resource-limits.js";
import {
  offloadBrowserStepsEnabled,
  REPOOS_OFFLOAD_BROWSER_STEPS,
} from "../core/browser-offload.js";
import {
  buildRunnerEngineerHostReport,
  declaredEngineerClis,
  parseRunnerEngineerProbeOutput,
  runnerEngineerProbeCommand,
  type RunnerEngineerHostReport,
} from "../core/runner-engineer-clis.js";

export type { CheckSummary } from "./done.js";
export { ConcurrencyGate, QueueDeadlineError } from "../core/concurrency-gate.js";
import { createHetznerClient, type HetznerClient, type HetznerServer } from "./hetzner.js";

/** Label every runner VM carries, so leaked ones are always findable. */
const RUNNER_LABEL_KEY = "repoos-ci";
const RUNNER_LABEL_SELECTOR = `${RUNNER_LABEL_KEY}=1`;
const SSH_PORT = 22;

export interface RemoteHost {
  ip: string;
  user: string;
  /** Path to the private key. Omit to let SSH use its default resolution (agent, ~/.ssh/config). */
  keyPath?: string;
}

/** Limit from config: a positive integer, default 1 (one run at a time). */
export function remoteConcurrencyLimit(config: RepoOSConfig): number {
  return positiveLimit(config.remoteValidation?.maxConcurrent, 1);
}

/** Per-run remote paths, so overlapping runs never share a bundle or artifacts dir. */
export interface RemoteRunPaths {
  bundle: string;
  artifacts: string;
}

/**
 * Unique per run: two runs for the same task (a retry starting while the last is
 * still going) must not collide either, and the runner script used to `rm -rf` a
 * single fixed artifacts dir at the start of every run, wiping a concurrent
 * run's logs. Task ids come from routes and synthetic ids ("pre-review",
 * "checks-test-suite"); keep the path shell-safe regardless.
 */
export function remoteRunPaths(
  taskId: string,
  runId = randomBytes(4).toString("hex"),
): RemoteRunPaths {
  const safe = taskId.replace(/[^A-Za-z0-9_.-]/g, "_") || "run";
  return {
    // Under the remote user's home, not /tmp or /var/tmp (#0512 follow-up,
    // corrected same-day): a Linux host's /tmp is commonly a RAM-backed
    // tmpfs with a per-user quota shared with the desktop session running on
    // it — repoos's own churn there can hit "disk quota exceeded" for
    // reasons unrelated to the task. /var/tmp dodges that but broke
    // validation on a macOS host running Docker Desktop: its bind-mount
    // file sharing does NOT include /tmp or /var/tmp by default (verified
    // live — a bind-mounted /var/tmp dir showed empty inside the container,
    // "bun could not find a package.json"), only paths under $HOME. `~/` is
    // real disk on Linux too (not the quota-capped tmpfs), so it satisfies
    // both constraints. Resolved remotely (ssh/scp expand `~` server-side),
    // not here — this process doesn't know the remote user's home path.
    bundle: `~/.repoos-${safe}-${runId}.bundle`,
    artifacts: `~/.repoos-artifacts/${safe}-${runId}`,
  };
}

/**
 * A persistent bare mirror the runner keeps per repo, so a run only has to
 * upload the commits the host does not already have (#0717). Its name is
 * derived from the repo's absolute root so two different repos validated by one
 * host never share a mirror — a plain basename would collide (two `opex`
 * checkouts) and fold unrelated histories together.
 */
export function remoteMirrorPath(root: string): string {
  const base = (root.split(/[\\/]/).filter(Boolean).pop() ?? "repo").replace(
    /[^A-Za-z0-9_.-]/g,
    "_",
  );
  const suffix = createHash("sha1").update(root).digest("hex").slice(0, 8);
  return `~/.repoos-cache/${base}-${suffix}.git`;
}

/**
 * Render a remote path as one shell word. Tilde expansion does not happen
 * inside a quoted argument, so preserve the home-relative prefix as an
 * explicit quoted $HOME segment and quote the remainder independently.
 */
function remotePathShellWord(path: string): string {
  if (path.startsWith("~/")) return `"$HOME"/${shellQuote(path.slice(2))}`;
  return shellQuote(path);
}

/** Ref the candidate commit travels under; a stable name validate.sh knows. */
export const MIRROR_CANDIDATE_REF = "refs/repoos/candidate";
/** Ref the validated changed-test base travels under on the host mirror (#1001). */
export const MIRROR_SCOPE_REF = "refs/repoos/scope";
/** Common ancestor between the cached candidate and runner main. */
export const MIRROR_BASE_REF = "refs/repoos/base";
/** Tag validate.sh materializes inside the runner checkout for `--changed`. */
export const RUNNER_CHANGED_BASE_REF = "refs/tags/repoos-changed-base";

/** Bundle work can scale with the local object database, especially on a busy host. */
export const MIN_BUNDLE_TIMEOUT_MS = 120_000;
export const MAX_BUNDLE_TIMEOUT_MS = 30 * 60_000;
const BUNDLE_BYTES_PER_SECOND_BUDGET = 2 * 1024 * 1024;

export function bundleTimeoutMs(objectBytes: number): number {
  const estimate =
    MIN_BUNDLE_TIMEOUT_MS +
    Math.ceil(Math.max(0, objectBytes) / BUNDLE_BYTES_PER_SECOND_BUDGET) * 1000;
  return Math.min(MAX_BUNDLE_TIMEOUT_MS, estimate);
}

export function bundleTimeoutFromCountObjects(result: RemoteExecResult): number {
  if (result.code !== 0 || result.timedOut) return MAX_BUNDLE_TIMEOUT_MS;
  const looseKb = result.output.match(/^size:\s+(\d+)/m)?.[1];
  const packedKb = result.output.match(/^size-pack:\s+(\d+)/m)?.[1];
  if (looseKb === undefined || packedKb === undefined) return MAX_BUNDLE_TIMEOUT_MS;
  return bundleTimeoutMs((Number(looseKb) + Number(packedKb)) * 1024);
}

export function bundleFailureDetail(
  result: RemoteExecResult,
  timeoutMs = MIN_BUNDLE_TIMEOUT_MS,
): string {
  if (result.timedOut) return `git bundle timed out after ${Math.ceil(timeoutMs / 1000)} seconds`;
  if (result.output.trim()) return tail(result.output);
  return `git bundle failed with exit code ${result.code ?? "unknown"} and no output`;
}

export function maintenanceFailureDetail(result: RemoteExecResult, timeoutMs: number): string {
  if (result.timedOut) {
    return `git automatic packing timed out after ${Math.ceil(timeoutMs / 1000)} seconds`;
  }
  if (result.output.trim()) return tail(result.output);
  return `git automatic packing failed with exit code ${result.code ?? "unknown"} and no output`;
}

/** What a host's persistent mirror currently holds (#0717). */
export interface RemoteMirrorState {
  exists: boolean;
  /** ref name → commit sha, for the refs the runner cares about. */
  refs: Record<string, string>;
}

/** Probe result when the host has no mirror yet (full-bundle fallback). */
export const EMPTY_REMOTE_MIRROR: RemoteMirrorState = { exists: false, refs: {} };

/**
 * One ssh command that reports the mirror's refs as `<ref> <sha>` lines, or
 * nothing when the mirror is absent. Kept to a single call so a warm host with
 * a mirror costs one round-trip before bundling.
 */
export function mirrorProbeCommand(mirrorPath: string): string {
  const mirror = remotePathShellWord(mirrorPath);
  const refs = [MIRROR_CANDIDATE_REF, MIRROR_SCOPE_REF];
  const checks = refs
    .map(
      (r) => `(git -C ${mirror} rev-parse --verify --quiet ${shellQuote(r)} 2>/dev/null || echo -)`,
    )
    .join("; ");
  // Older mirrors may have only the candidate ref and the runner's main tip.
  // Return their common ancestor as another candidate base so stale task
  // branches can still send only their missing commits instead of a full
  // history bundle. Fall back to the previous scope ref when main is absent.
  const base =
    `(git -C ${mirror} merge-base ${shellQuote(MIRROR_CANDIDATE_REF)} refs/heads/main 2>/dev/null` +
    ` || git -C ${mirror} merge-base ${shellQuote(MIRROR_CANDIDATE_REF)} ${shellQuote(MIRROR_SCOPE_REF)} 2>/dev/null` +
    " || echo -)";
  return `if [ -d ${mirror} ]; then echo MIRROR=1; ${checks}; ${base}; else echo MIRROR=0; fi`;
}

/** Parse {@link mirrorProbeCommand} output into a {@link RemoteMirrorState}. */
export function parseMirrorProbeOutput(
  output: string,
  refs: string[] = [MIRROR_CANDIDATE_REF, MIRROR_SCOPE_REF, MIRROR_BASE_REF],
): RemoteMirrorState {
  const trimmed = output.trim();
  if (!trimmed.includes("MIRROR=1")) return { exists: false, refs: {} };
  const shas = trimmed
    .split("\n")
    .map((l) => l.trim())
    .filter((line) => line && line !== "MIRROR=1");
  const result: Record<string, string> = {};
  refs.forEach((ref, i) => {
    const sha = shas[i];
    if (sha && /^[0-9a-f]{40}$/.test(sha)) result[ref] = sha;
  });
  return { exists: true, refs: result };
}

export interface RemoteExecResult {
  code: number | null;
  output: string;
  timedOut: boolean;
}

/**
 * The IO surface of the runner, injected so tests can substitute fakes and
 * never touch a real API, network, or subprocess.
 */
export interface RemoteExecDeps {
  /**
   * `git bundle create <outPath> <refs…> [^<exclude>…]` in `cwd`.
   * `refs` are the positive refs the bundle records; `excludeRefs` are
   * prerequisites the host already holds, so the bundle carries only what is
   * new (`<base>..HEAD`) — the whole point of #0717.
   */
  bundleRepo(
    cwd: string,
    outPath: string,
    opts?: { refs?: string[]; excludeRefs?: string[] },
  ): Promise<{ ok: boolean; detail?: string }>;
  /** `ssh <host> cat > <remotePath>` with streaming stdin (#0917). */
  uploadFile(
    host: RemoteHost,
    localPath: string,
    remotePath: string,
    opts?: {
      limits?: BundleUploadLimits;
      onProgress?: (sent: number, total: number, rateBps: number, etaSecs: number | null) => void;
      registerAbort?: (abort: () => void) => void;
      abortWhenEtaExceedsBudget?: boolean;
    },
  ): Promise<{ ok: boolean; detail?: string; bytesSent?: number; aborted?: boolean }>;
  /**
   * Ask whether the host's persistent mirror exists and which refs it holds.
   * Optional: a runner (or test double) that cannot probe simply reports no
   * mirror, so the run falls back to the full-history bundle (#0717).
   */
  probeMirror?(host: RemoteHost, mirrorPath: string): Promise<RemoteMirrorState>;
  /** `scp -r <host>:<remotePath> <localDir>` — best effort, never throws. */
  downloadDir(host: RemoteHost, remotePath: string, localDir: string): Promise<void>;
  /** `ssh <host> <command>`, streaming combined stdout+stderr through `onChunk`. */
  runRemote(
    host: RemoteHost,
    command: string,
    onChunk: (chunk: string) => void,
    timeoutMs: number,
    opts?: {
      registerAbort?: (abort: () => void) => void;
      /** Reset the local SSH deadline when the remote host lock is acquired. */
      lockAwareTimeout?: {
        acquiredMarker: string;
        waitBudgetMs: number;
        runTimeoutMs: number;
      };
      taskId?: string;
    },
  ): Promise<RemoteExecResult>;
  /** TCP connect probe (used to wait for sshd to come up). */
  probeTcp(ip: string, port: number, timeoutMs: number): Promise<boolean>;
}

export interface ValidateOptions {
  taskId: string;
  /** The already-merged candidate worktree (or task worktree). */
  worktreePath: string;
  /** Expected `git rev-parse HEAD` of `worktreePath` — the VM asserts it matches. */
  candidateSha: string;
  /** Clean local git inputs captured before dispatch, for handoff reuse. */
  reuseContext?: { candidateSha: string; mainSha: string; mergeBase: string } | null;
  /** Live output sink (SSE, status bar). The per-task log file is always written. */
  onChunk?: (chunk: string) => void;
  /**
   * Which gate is dispatching this run (#0564) — recorded in the check-run
   * history so a remote run can be told apart from the local one it precedes.
   */
  phase?: CheckRunPhase;
  /** Explicit CLI profile; otherwise inferred from the gate phase (#0970). */
  checkProfile?: string;
  /**
   * What this job belongs to (#0897), for the pool's queue/running display.
   * Derived from {@link phase} when omitted.
   */
  kind?: RemoteRunKind;
  /**
   * Host capabilities this job needs (#0521) — the `runsOn` union of the check
   * plan. The pool only considers hosts providing every one of them; a job with
   * no requirement runs anywhere. Absent means "any host".
   */
  capabilities?: string[];
  /**
   * Epoch ms after which the caller no longer wants this job (#0521): a run
   * still QUEUED at the deadline is cancelled and its slot released instead of
   * outliving the caller that gave up on it (the handoff's 10-minute cap).
   * A run already executing is not interrupted.
   */
  deadlineAt?: number;
  /**
   * When set, the runner bundles this ref alongside HEAD and runs
   * `bun run test -- --changed <ref>` (#0695). Handoff omits it (full suite);
   * default close-out passes the candidate merge base for changed + always-run tests.
   */
  changedRef?: string;
  /**
   * Heartbeat while the bundle upload is in flight (#0782) — fired every few
   * seconds so a slow transfer resets the caller's stall timer instead of
   * reading as a hang. Absent means "no heartbeat" (log lines still stream).
   */
  onUploadProgress?: (info: UploadProgressInfo) => void;
  /** Heartbeat cadence override (tests); defaults to {@link UPLOAD_PROGRESS_INTERVAL_MS}. */
  uploadProgressIntervalMs?: number;
  /**
   * Fired once when the bundle lands (#0782 review) — the caller clears its
   * in-stage upload detail here. Not fired when the upload fails.
   */
  onUploadComplete?: () => void;
  /**
   * Fired when the run starts waiting for a host slot and again once it holds
   * one (#1276). Before this, a run queued for a slot was not registered, so
   * the close-out could not show the wait.
   */
  onSlotState?: (slot: RemoteSlotState) => void;
  /**
   * Fired when a host failover retries the run on another host (#1276), with
   * the failure that caused it. The caller starts a new close-out attempt that
   * records it.
   */
  onRetry?: (reason: string) => void;
  /** Wall-clock / stall caps for bundle upload (#0917). */
  uploadLimits?: BundleUploadLimits;
  /** Host display name for upload progress (#0917). */
  hostLabel?: string;
  /** SIGKILL an in-flight bundle upload (#0917 / #0459 cancel). */
  registerUploadAbort?: (abort: () => void) => void;
  /** Run task screenshots/UI verification on the runner and return bounded artifacts. */
  browserCapture?: {
    operation: "shots" | "verify" | "both" | "single-shot";
    branch: string;
    taskId: string;
    entry?: import("../core/shot-plan.js").CaptureEntry & { route: string };
    /** Canonical task/config/plan the worker uses instead of the bundled copy (#0854). */
    canonical?: import("../core/remote-capture.js").CanonicalCaptureContext;
  };
}

/**
 * What a remote validation job belongs to (#0897). The pool previously knew
 * only a task id; an operator staring at "queued behind 2 runs" could not tell
 * a handoff check from a close-out gate or a screenshot capture. Callers pass
 * their kind in; anything that does not is labelled `checks`.
 */
export type RemoteRunKind =
  | "handoff"
  | "close-out"
  | "self-check"
  | "review"
  | "shot"
  | "release"
  | "checks";

/** One elapsed phase of a remote run (#0897). */
export interface RemoteRunPhaseTiming {
  /** `queued`, `bundle`, `upload`, `queue`, or `run` (build + tests). */
  phase: string;
  startedAt: string;
  endedAt?: string;
  durationMs?: number;
}

/** An in-flight job occupying a slot ahead of a queued validation (#0897). */
export interface RemoteQueueBlocker {
  taskId: string;
  kind: RemoteRunKind;
  host: string;
  startedAt: string;
  elapsedMs: number;
}

/** A validation waiting for a host slot, with its position and blockers (#0897). */
export interface RemoteQueuedRunInfo {
  taskId: string;
  kind: RemoteRunKind;
  /** Host dispatch would hand it next (empty while every eligible host is down). */
  host: string;
  /** 1-based FIFO position among jobs competing for the same hosts. */
  position: number;
  /** In-flight runs on its eligible hosts plus earlier competing waiters. */
  ahead: number;
  /** When it joined the queue (ISO). */
  since: string;
  waitedMs: number;
  /** In-flight jobs currently holding a slot it needs. */
  blockers: RemoteQueueBlocker[];
}

/** Live run + queue detail for one task, for the drawer (#0897). */
export interface RemoteTaskActivity {
  run: {
    taskId: string;
    host: string;
    kind: RemoteRunKind;
    startedAt: string;
    elapsedMs: number;
    /** Last output/progress heartbeat, independent of total run age. */
    lastProgressAt: string;
    stage: string | null;
    phases: RemoteRunPhaseTiming[];
  } | null;
  queue: RemoteQueuedRunInfo | null;
  /** Host-lock vs registry disagreement (#1000). */
  telemetryMismatch?: string | null;
}

/** Derive a job kind from the check-run phase when a caller did not name one. */
export function remoteRunKindForPhase(phase: CheckRunPhase | undefined): RemoteRunKind {
  switch (phase) {
    case "close-out":
      return "close-out";
    case "pre-review":
      return "handoff";
    case "release":
      return "release";
    default:
      return "checks";
  }
}

/** Map a host-lock job's phase to the same job-kind vocabulary (#0897). */
export function remoteRunKindForLockPhase(phase: string | undefined): RemoteRunKind {
  switch (phase) {
    case "close-out":
      return "close-out";
    case "pre-review":
      return "handoff";
    case "self-check":
      return "self-check";
    case "review":
      return "review";
    case "release":
      return "release";
    default:
      return "checks";
  }
}

/** One host's live state, surfaced by `/api/remote-validation/status` (#0521). */
export interface RemoteHostStatus {
  host: string;
  user: string;
  os?: string;
  labels: string[];
  /** Effective per-host in-flight cap (per-host → global → 1). */
  maxConcurrent: number;
  /** Runs this server process currently has in flight on the host. */
  inFlight: number;
  /** Queued runs currently waiting for this host. */
  queued: number;
  /** Whether the prerequisite check (docker/toolchain + validate.sh) ran. */
  probed: boolean;
  /** Result of that check. Only meaningful when `probed`. */
  healthy: boolean;
  /** Why the host is unusable (prereq failure / unreachable), when it is. */
  detail?: string;
  /** Mid-run infra fault — host is skipped until a probe passes (#0745). */
  degraded?: boolean;
  /** Most recent run dispatched here, for the drawer's per-host state. */
  lastRun?: { taskId: string; ok: boolean; at: string; durationMs?: number };
  /**
   * In-flight runs with WHO is running and since when (#0564) — the Remote
   * runners tab shows "#0564 · 2m 10s", not just a count.
   */
  activeRuns?: {
    taskId: string;
    startedAt: string;
    phase?: string;
    label?: string;
    source?: "server" | "host-lock";
    /** What the job belongs to — handoff/close-out/self-check/… (#0897). */
    kind?: RemoteRunKind;
    /** Current stage within the run (`bundle`, `upload`, `queue`, `run`). */
    stage?: string | null;
    /** Live elapsed ms since the host slot was leased (queue wait is its own phase). */
    elapsedMs?: number;
    /** Per-phase timings recorded as the run advanced (#0897). */
    phases?: RemoteRunPhaseTiming[];
    /** True while this run is being killed as hung (#0729). */
    hung?: boolean;
    /** Plain-language condition that triggered the hang kill. */
    hungDetail?: string;
  }[];
  /** Task ids of the queued runs waiting for THIS host, FIFO order (#0564). */
  queuedTasks?: string[];
  /**
   * Queued runs attributed to this host, in FIFO order, each with its position,
   * wait time and the in-flight jobs blocking it (#0897).
   */
  queuedRuns?: RemoteQueuedRunInfo[];
  serverStats?: RemoteServerStats;
  /** Host-side lock holders + waiters sampled over SSH (#0705). */
  hostLock?: HostLockSnapshot;
  /**
   * Runs killed as hung on this host, most recent first (#0729) — the Remote
   * runners tab shows "hung #0693 · killed 2m ago" so a hang is visible, not
   * just a silent retry elsewhere. Bounded to the last few.
   */
  hungRuns?: { taskId: string; at: string; detail?: string }[];
  /**
   * Whether the installed `validate.sh` supports incremental bundle upload
   * (mirror path argument). Set by the prerequisite probe; absent until probed.
   */
  validateScriptMirrorSupported?: boolean;
  /** Cached from the prerequisite probe; project commands require this. */
  validateScriptCommandSupported?: boolean;
  /** One-line install command to refresh `validate.sh` on this host (#0725). */
  validateScriptInstallCommand?: string;
  /**
   * Memory health sampled over SSH (#0901). Present once the host has answered
   * the probe; `state: "pressured"` means dispatch skips it and the UI shows
   * the reason plus the OS-specific fix.
   */
  pressure?: RunnerHealth;
  /** Whether the runner-health check is enabled in config (#0901). */
  pressureCheckEnabled?: boolean;
  /** Per-host thresholds, mirrored from `pressureGuard` for the UI (#0901). */
  pressureThresholds?: PressureThresholds;
  /** Declared engineer CLI install/auth state (#0915). */
  engineerClis?: RunnerEngineerHostReport;
  /** Standalone / host-lock waiters with phase and queue position (#0705). */
  lockWaiters?: {
    taskId: string;
    phase: string;
    label: string;
    queuePosition?: number;
    ageSecs: number;
  }[];
}

export interface RemoteServerStats {
  available: boolean;
  sampledAt?: string;
  loadAverage?: [number, number, number];
  cpuCount?: number;
  memoryUsedBytes?: number;
  memoryTotalBytes?: number;
  diskFreeBytes?: number;
  detail?: string;
}

export interface RemoteValidator {
  validate(opts: ValidateOptions): Promise<CheckSummary>;
  cancelBrowserCaptures?(taskId: string): Promise<void>;
  /** Delete leaked runner VMs. Call at server boot (nothing is validating then). */
  reconcile(): Promise<void>;
  /** Tear down any warm VM and cancel timers. Call on server shutdown. */
  dispose(): Promise<void>;
  /** Absolute path of the per-task log file (may not exist yet). */
  logPath(taskId: string): string;
  /**
   * Structured per-task events for the task's Debug tab (#0568): which host
   * ran, the exit code, and any infra/config error. Optional so a runner that
   * does not record them (or a test double) stays a valid validator.
   */
  remoteEvents?(taskId: string): RemoteValidationEvent[];
  /** Per-host pool state for the status endpoint (#0521). Optional: the
   *  Hetzner runner is a single server-owned VM with no pool to report. */
  hostStatus?(): RemoteHostStatus[];
  /** Start non-blocking, independent SSH sampling for configured pool hosts. */
  refreshHostStats?(): void;
  /** Sample host memory pressure now (or let the pool use its brief cache). */
  refreshHostPressure?(opts?: { force?: boolean }): void;
  /** Sample host-side validate locks for the Remote runners tab (#0705). */
  refreshHostLocks?(): void;
  /**
   * Rebuild dispatch state from the live config after a Settings / raw-TOML
   * save. Without this the pool keeps the boot-time host list until restart
   * (#0521 review). Optional: Hetzner has no pool to rebuild.
   */
  applyConfig?(): void;
  /**
   * In-flight remote runs with their current stage and host, for the
   * slow-run detector (#0720). Optional so a runner that does not track
   * stages (or a test double) stays a valid validator.
   */
  activeRemoteRuns?(): ActiveRemoteRunInfo[];
  /**
   * Kill a hung run's container and record it as hung (#0729) — the CTO
   * `kill-hung-validation` safe action's implementation. Optional: a provider
   * with no host pool (Hetzner) has nothing to target by name.
   */
  killHungValidation?(taskId: string): Promise<{ ok: boolean; detail: string }>;
  /**
   * Every queued remote validation with its position and the jobs blocking it
   * (#0897). Optional: the Hetzner runner is a single gate with no host pool.
   */
  queueStatus?(): RemoteQueuedRunInfo[];
  /** Live run + queue detail for one task, for the task drawer (#0897). */
  taskActivity?(taskId: string): RemoteTaskActivity | null;
}

/** A run's place in the host pool: waiting for a slot, or holding one on a host (#1276). */
export type RemoteSlotState = { state: "queued" } | { state: "acquired"; host: string };

/** One in-flight remote run, as the slow-run detector (#0720) needs it. */
export interface ActiveRemoteRunInfo {
  taskId: string;
  host: string;
  phase: CheckRunPhase;
  scope: string;
  startedAt: string;
  /** Last output/progress heartbeat for the active stage. */
  lastProgressAt?: string;
  /** e.g. `bundle`, `upload`, `queue`, `lock`, `run`, `install`, `test`. */
  stage: string | null;
  /** Live test-file progress parsed from RepoOS check telemetry. */
  testProgress?: { done: number; total: number };
  uploadBytes: number | null;
  uploadSeconds: number | null;
  /** What the job belongs to (#0897). Absent on older callers → `checks`. */
  kind?: RemoteRunKind;
  /** Stage-by-stage timings recorded as the run advanced (#0897). */
  phases?: RemoteRunPhaseTiming[];
}

/**
 * In-flight remote runs keyed by task id — shared by Hetzner and Tailscale
 * runners so the slow-run detector (#0720) sees every provider the same way.
 *
 * It also records stage transitions (#0897): each `set()` with a new stage
 * closes the previous phase and opens the next, so the Runners tab and the
 * task drawer can show where a long validation actually spent its time
 * (queued, uploading, running build + tests) instead of one opaque elapsed
 * number.
 */
export class ActiveRemoteRunRegistry {
  private readonly runs = new Map<string, ActiveRemoteRunInfo>();

  list(): ActiveRemoteRunInfo[] {
    return [...this.runs.values()].map((r) => ({
      ...r,
      phases: r.phases ? r.phases.map((p) => ({ ...p })) : undefined,
    }));
  }

  get(taskId: string): ActiveRemoteRunInfo | null {
    const run = this.runs.get(taskId);
    if (!run) return null;
    return {
      ...run,
      phases: run.phases ? run.phases.map((p) => ({ ...p })) : undefined,
    };
  }

  set(info: ActiveRemoteRunInfo | null, taskId: string): void {
    if (!info) {
      this.runs.delete(taskId);
      return;
    }
    const prev = this.runs.get(taskId);
    const now = Date.now();
    info = { ...info, lastProgressAt: new Date(now).toISOString() };
    const phases = (prev?.phases ?? info.phases ?? []).map((p) => ({ ...p }));
    const stage = info.stage ?? "run";
    const last = phases[phases.length - 1];
    if (last && last.phase === stage) {
      // Same stage: keep the open timing, refresh the rest of the info.
      this.runs.set(taskId, { ...info, kind: info.kind ?? prev?.kind, phases });
      return;
    }
    if (last && !last.endedAt) {
      last.endedAt = new Date(now).toISOString();
      last.durationMs = Math.max(0, now - Date.parse(last.startedAt));
    }
    phases.push({
      phase: stage,
      // The first stage starts when the run did (after the queue wait, which
      // callers may prepend); later stages start at the transition.
      startedAt: prev ? new Date(now).toISOString() : info.startedAt,
    });
    this.runs.set(taskId, { ...info, kind: info.kind ?? prev?.kind, phases });
  }

  /** Refresh the progress heartbeat when remote output advances within a stage. */
  touch(taskId: string): void {
    const run = this.runs.get(taskId);
    if (run) run.lastProgressAt = new Date().toISOString();
  }

  setTestProgress(taskId: string, done: number, total: number): void {
    const run = this.runs.get(taskId);
    if (!run) return;
    // The runner's combined build-and-test command stays in `run` until its
    // first test marker. From there the run is testing, so the phase timing and
    // the close-out step move on to the test stage (#1276 review).
    if (run.stage === "run") {
      this.set({ ...run, stage: "test", testProgress: { done, total } }, taskId);
      return;
    }
    run.testProgress = { done, total };
  }
}

/** Parse the structured progress marker emitted by the RepoOS test wrapper. */
function parseTestProgress(output: string): { done: number; total: number } | null {
  const matches = [...output.matchAll(/::repoos-check-progress::(\{[^\n]+\})/g)];
  const raw = matches.at(-1)?.[1];
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { testsDone?: unknown; testsTotal?: unknown };
    if (typeof parsed.testsDone !== "number" || typeof parsed.testsTotal !== "number") return null;
    return { done: parsed.testsDone, total: parsed.testsTotal };
  } catch {
    return null;
  }
}

/**
 * Live run + queue detail from an active-run registry (#0897). Shared by both
 * runner implementations so the task drawer shows the phase and per-phase
 * elapsed time on a host-pool-less runner (Hetzner) too, where there is no
 * queue to report.
 */
export function taskActivityFromRegistry(
  registry: ActiveRemoteRunRegistry,
  taskId: string,
  queue: RemoteQueuedRunInfo | null = null,
): RemoteTaskActivity | null {
  const info = registry.get(taskId);
  if (!info) return queue ? { run: null, queue } : null;
  return {
    run: {
      taskId,
      host: info.host,
      kind: info.kind ?? remoteRunKindForPhase(info.phase),
      startedAt: info.startedAt,
      elapsedMs: Math.max(0, Date.now() - Date.parse(info.startedAt)),
      lastProgressAt: info.lastProgressAt ?? info.startedAt,
      stage: info.stage,
      phases: info.phases ?? [],
    },
    queue,
  };
}

interface RunnerState {
  serverId: number;
  ip: string;
  createdAt: string;
}

/** Tunable time budgets, overridable in tests so the polling loops don't sleep for real. */
export interface RunnerTimings {
  provisionPollMs: number;
  provisionTimeoutMs: number;
  sshProbeIntervalMs: number;
  sshWaitTimeoutMs: number;
  /** Outer cap on the remote build+test run. Vitest's own testTimeout fails a real hang faster. */
  remoteRunTimeoutMs: number;
  /** Cap on one host's prerequisite probe (a single ssh round trip). */
  probeTimeoutMs: number;
  /** Cooldown before an unreachable/misconfigured host is probed again (#0521). */
  healthRetryMs: number;
  /** Re-probe hosts that are still unprobed or unhealthy (#0683). */
  backgroundProbeIntervalMs: number;
  /** Minutes a run's output may sit unchanged, on an idle host, before it is
   *  called hung and its container killed (#0729). Default 5. */
  hangIdleMinutes: number;
  /** How often the hang watchdog checks a running job (#0729). */
  hangCheckIntervalMs: number;
  /** How often a running job re-samples its host's load (#0729). */
  loadSampleIntervalMs: number;
  /** Cap on the hang-kill SSH (#0739). */
  hangKillTimeoutMs: number;
  /** After `[validate] gate exit N`, cap how long the main SSH may linger (#0739). */
  gateExitLingerTimeoutMs: number;
  /** Poll interval for completed remote browser results. */
  capturePollIntervalMs: number;
}

/** Default minutes with no output before a run is called hung (#0729). */
export const DEFAULT_HANG_IDLE_MINUTES = 5;

/** Default hard run budget; also used to derive the reaper's safe lifetime bound. */
export const REMOTE_RUN_TIMEOUT_MS = 25 * 60_000;
/** Default maximum wait for a remote host slot before the run deadline begins. */
export const DEFAULT_HOST_LOCK_WAIT_SECS = 900;
/** Longest legitimate container lifetime, including the full host-lock wait cap. */
export const MAX_REMOTE_RUN_LIFETIME_MS =
  REMOTE_RUN_TIMEOUT_MS + DEFAULT_HOST_LOCK_WAIT_SECS * 1000;

/** Max wait for the hang-kill SSH before releasing the slot anyway (#0739). */
export const HANG_KILL_TIMEOUT_MS = 30_000;

const DEFAULT_TIMINGS: RunnerTimings = {
  provisionPollMs: 4_000,
  provisionTimeoutMs: 180_000,
  sshProbeIntervalMs: 3_000,
  sshWaitTimeoutMs: 120_000,
  remoteRunTimeoutMs: REMOTE_RUN_TIMEOUT_MS,
  probeTimeoutMs: 20_000,
  healthRetryMs: 30_000,
  backgroundProbeIntervalMs: 60_000,
  hangIdleMinutes: DEFAULT_HANG_IDLE_MINUTES,
  hangCheckIntervalMs: 30_000,
  loadSampleIntervalMs: 45_000,
  hangKillTimeoutMs: HANG_KILL_TIMEOUT_MS,
  gateExitLingerTimeoutMs: HANG_KILL_TIMEOUT_MS,
  capturePollIntervalMs: 5_000,
};

/** Contention-shaped failure text — matches runDoneStep's heuristic in done.ts. */
function looksTransient(output: string): boolean {
  return /(?:timed out waiting for|test timed out|worker .*?(?:timeout|exited)|ETIMEDOUT|Killed|out of memory|Cannot allocate memory)/i.test(
    output,
  );
}

/** Last few non-empty lines, redacted and de-ANSI'd, bounded. */
function tail(output: string, lines = 20, maxChars = 1200): string {
  const cleaned = redactSecrets(stripAnsi(output))
    .split("\n")
    .map((l) => l.trimEnd())
    .filter((l) => l.trim());
  let out = cleaned.slice(-lines).join("\n");
  if (out.length > maxChars) out = `…${out.slice(out.length - maxChars)}`;
  return out || "no output";
}

/** Keep the newest captured lines when one Docker log line is unusually large. */
function newestHangLogOutput(output: string, maxChars = 20_000): string {
  const cleaned = redactSecrets(stripAnsi(output));
  return cleaned.length > maxChars
    ? `[earlier output omitted; showing newest output]\n${cleaned.slice(-maxChars)}`
    : cleaned;
}

/** Human-readable byte count for run logs (e.g. "812 B", "1.1 MB"). */
function formatBytes(bytes: number): string {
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

// ── per-task remote-validation events (#0568) ───────────────────────────────

/**
 * One structured remote-validation event for a task (#0568). The raw log under
 * `.repoos/logs/remote-validation/<taskId>.log` is a human-readable stream
 * (also streamed live to the running check's output); this is the structured
 * mirror the task's Debug tab reads, so an infra failure — an SSH drop, an
 * unreachable host, a cancelled queue wait, missing provider config — is
 * legible without opening the log file. `message` is the whole story; the other
 * fields let the UI badge the event (which host, what exit code, infra vs. a
 * genuine red test gate).
 */
export interface RemoteValidationEvent {
  at: string;
  level: "info" | "warn" | "error";
  /** Where in the run's life the event happened. */
  phase: "queued" | "dispatch" | "run" | "result";
  message: string;
  /** The runner/host this event concerns (ran, or was skipped). */
  host?: string;
  /** Remote process exit code, when the event comes from a finished run. */
  exitCode?: number | null;
  /** The run failed for infra reasons, not because the branch's tests failed. */
  infra?: boolean;
  /** No config change could make this run pass (routing/misconfiguration). */
  configError?: boolean;
  /** Human fix for a memory-pressure skip/failure (#0901). */
  fix?: string;
  /** Evidence captured before killing a hung container (#1049). */
  hangEvidence?: {
    condition: "stream-silent" | "host-idle" | "container-inactive" | "manual-kill";
    containerLogs?: string;
    containerState?: string;
  };
}

/** `<taskId>.events.ndjson` beside the per-task raw remote log. */
export function remoteEventsPath(root: string, taskId: string): string {
  const safe = taskId.replace(/[^A-Za-z0-9_.-]/g, "_") || "run";
  return join(root, ".repoos", "logs", "remote-validation", `${safe}.events.ndjson`);
}

/** Append one structured event; best-effort, never throws (mirrors appendLog). */
export function appendRemoteValidationEvent(
  root: string,
  taskId: string,
  event: Omit<RemoteValidationEvent, "at">,
): void {
  try {
    mkdirSync(join(root, ".repoos", "logs", "remote-validation"), { recursive: true });
    const entry: RemoteValidationEvent = {
      at: new Date().toISOString(),
      ...(redactRemoteEventValue(event) as Omit<RemoteValidationEvent, "at">),
    };
    appendFileSync(remoteEventsPath(root, taskId), JSON.stringify(entry) + "\n", "utf8");
  } catch {
    /* best effort — observability must never fail a run */
  }
}

/** Redact credential-shaped text in every event field before it reaches disk. */
function redactRemoteEventValue(value: unknown): unknown {
  if (typeof value === "string") return redactSecrets(value);
  if (Array.isArray(value)) return value.map(redactRemoteEventValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, nested]) => [key, redactRemoteEventValue(nested)]),
    );
  }
  return value;
}

/**
 * Read a task's structured remote-validation events, oldest first. Bounded like
 * the raw-log read: only the tail of the file is parsed, so a task with a long
 * retry history cannot make the Debug tab fetch unbounded JSON.
 */
export function readRemoteValidationEvents(
  root: string,
  taskId: string,
  limit = 500,
): RemoteValidationEvent[] {
  const p = remoteEventsPath(root, taskId);
  let text = "";
  try {
    if (existsSync(p)) text = readFileSync(p, "utf8").slice(-500_000);
  } catch {
    return [];
  }
  const out: RemoteValidationEvent[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line) as RemoteValidationEvent);
    } catch {
      /* skip a torn/partial trailing line */
    }
  }
  return out.slice(Math.max(0, out.length - limit));
}

/** Fields a failure path supplies so its event is complete. */
/** Surface a missing provider cancellation hook in the task's Debug events. */
export async function cancelRemoteBrowserCaptures(
  config: RepoOSConfig,
  validator: RemoteValidator | undefined,
  taskId: string,
): Promise<void> {
  if (!validator) return;
  if (validator.cancelBrowserCaptures) return validator.cancelBrowserCaptures(taskId);
  appendRemoteValidationEvent(config.root, taskId, {
    level: "warn",
    phase: "run",
    message: "remote provider does not implement browser capture cancellation",
  });
}

interface RemoteEventContext {
  taskId?: string;
  host?: string;
  exitCode?: number | null;
  phase?: RemoteValidationEvent["phase"];
}

// ── host prerequisites + the cross-process host lock (#0521) ────────────────

/** The gate script every host must carry, and the token a passing probe prints. */
export const VALIDATE_SCRIPT = "/opt/repoos/validate.sh";
export const USER_VALIDATE_SCRIPT = "$HOME/.local/bin/repoos-validate";
export const PREREQ_OK_TOKEN = "REPOOS_PREREQ_OK";
/** Printed by {@link prereqProbeCommand} when `validate.sh` supports mirror upload. */
export const RUNNER_SCRIPT_MIRROR_TOKEN = "REPOOS_VALIDATE_MIRROR";
/** Printed by {@link prereqProbeCommand} when `validate.sh` honors project commands. */
export const RUNNER_SCRIPT_COMMAND_TOKEN = "REPOOS_VALIDATE_COMMAND";

/** Select the user install first; keep the sudo-installed path for older setups. */
function selectValidateScriptCommand(): string {
  return (
    `REPOOS_VALIDATE_SCRIPT="${USER_VALIDATE_SCRIPT}"; ` +
    '[ -x "$REPOOS_VALIDATE_SCRIPT" ] || REPOOS_VALIDATE_SCRIPT=' +
    shellQuote(VALIDATE_SCRIPT)
  );
}

/** One-line command an owner can run to install an up-to-date `validate.sh`. */
export function validateScriptInstallCommand(
  user: string,
  host: string,
  runner: "docker" | "native" = "docker",
): string {
  const target = `${user}@${host}`;
  const script = runner === "native" ? "validate-macos.sh" : "validate.sh";
  return (
    `ssh ${target} 'git clone --depth 1 git@github.com:repo-os/repoos.git ~/.repoos-build && ` +
    `mkdir -p ~/.local/bin && ` +
    `cp ~/.repoos-build/scripts/remote-runner/${script} ~/.local/bin/repoos-validate && ` +
    `chmod 755 ~/.local/bin/repoos-validate && ` +
    `rm -rf ~/.repoos-build && echo done'`
  );
}

/** Parse mirror support from a prerequisite-probe transcript (#0725). */
export function parseValidateScriptMirrorSupport(output: string): boolean {
  return output.includes(`${RUNNER_SCRIPT_MIRROR_TOKEN}=1`);
}

export function parseValidateScriptCommandSupport(output: string): boolean {
  return output.includes(`${RUNNER_SCRIPT_COMMAND_TOKEN}=1`);
}

/**
 * True when the runner likely rejected an incremental bundle (old `validate.sh`
 * cloning a HEAD-less bundle, or validate.sh exit 3 transport).
 */
export function isRunnerBundleTransportMismatch(output: string, exitCode: number | null): boolean {
  if (/cloned an empty repository/i.test(output)) return true;
  if (exitCode === 3 || exitCode === 128) {
    return /\[validate\] FATAL:|could not fetch .* into the mirror|carries no refs\/repoos\/candidate/i.test(
      output,
    );
  }
  return false;
}
/** The named Docker volume validate.sh caches bun installs in — must match
 *  `CACHE_VOLUME` in scripts/remote-runner/validate.sh exactly (#0521 review,
 *  third round: a named volume, not a host bind-mount — see that script's
 *  own comment for why). */
export const CACHE_VOLUME_NAME = "repoos-bun-cache";
/**
 * Per-slot cache volume (#0729): concurrent runs on ONE host shared the single
 * `repoos-bun-cache` volume and their `bun install` writers corrupted each
 * other, which surfaced as the host idling at load 0 while the log looped
 * `error: Module not found "/repo/node_modules/vitest/dist/workers/forks.js"`.
 * Isolating the cache per host-lock slot means two runs that may run at once
 * (a host with `maxConcurrent > 1`) never write the same cache directory, so a
 * partial install can no longer be observed by a sibling run. Slot 0 keeps the
 * original name so a host's existing warm cache is reused by the first run.
 */
export function cacheVolumeForSlot(base: string, slotIndex: number): string {
  const slot = Number.isInteger(slotIndex) && slotIndex > 0 ? slotIndex : 0;
  return slot === 0 ? base : `${base}-slot${slot}`;
}

/** Prefix every validation container name carries, so stale ones are findable. */
export const VALIDATE_CONTAINER_PREFIX = "repoos-validate";

export const CONTAINER_REAPER_INTERVAL_MS = 5 * 60_000;
/** A container is created after slot acquisition, so only the 25-minute run cap applies. */
export const CONTAINER_REAPER_RUN_CAP_MS = REMOTE_RUN_TIMEOUT_MS;
/** Recent-log quiet window used to avoid deleting a container that is still writing. */
export const CONTAINER_REAPER_SAFETY_MARGIN_MS = 5 * 60_000;

export function containerReaperDue(lastRunAt: number | undefined, now: number): boolean {
  return lastRunAt === undefined || now - lastRunAt >= CONTAINER_REAPER_INTERVAL_MS;
}

/** Parse Docker inspect's RFC3339 Created timestamp without depending on the runner OS date tool. */
export function parseDockerCreatedTimestamp(created: string): number | undefined {
  const value = created.trim();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?$/i.test(value)) {
    return undefined;
  }
  // Docker emits UTC timestamps with Z. Treat an otherwise valid timestamp
  // without a zone as UTC too, so parsing is stable on macOS and Linux hosts.
  const normalized = /(?:Z|[+-]\d{2}:\d{2})$/i.test(value) ? value : `${value}Z`;
  const parsed = Date.parse(normalized);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export interface ReaperCandidate {
  id: string;
  name: string;
  createdAt: number;
}

export interface ReaperInspection {
  createdAt: number;
  status: string;
  /** Start time for running containers, finish time for stopped containers. */
  lastActivityAt: number;
  recentOutput: boolean;
}

/** Recheck Docker state and recent output immediately before removing a candidate. */
export function reaperInspectionCommand(containerId: string): string {
  if (!/^[a-f\d]{12,64}$/i.test(containerId)) return "false";
  const safetySeconds = Math.ceil(CONTAINER_REAPER_SAFETY_MARGIN_MS / 1000);
  return (
    `state=$(docker inspect --format '{{.Created}}\t{{.State.Status}}\t{{.State.StartedAt}}\t{{.State.FinishedAt}}' ${shellQuote(containerId)}) || exit 1; ` +
    `recent=$(docker logs --since ${safetySeconds}s --tail 1 ${shellQuote(containerId)} 2>/dev/null) || exit 1; ` +
    `if [ -n "$recent" ]; then printf '%s\\tRECENT\\n' "$state"; else printf '%s\\tQUIET\\n' "$state"; fi`
  );
}

export function parseReaperInspection(output: string): ReaperInspection | undefined {
  const [created, status, started, finished, activity] = output.trim().split("\t");
  const createdAt = created ? parseDockerCreatedTimestamp(created) : undefined;
  const lastActivityAt =
    status === "running"
      ? started
        ? parseDockerCreatedTimestamp(started)
        : undefined
      : finished
        ? parseDockerCreatedTimestamp(finished)
        : undefined;
  if (!status || createdAt === undefined || lastActivityAt === undefined) return undefined;
  return { createdAt, status, lastActivityAt, recentOutput: activity === "RECENT" };
}

export function reaperInspectionIsStale(
  inspected: ReaperInspection | undefined,
  now: number,
  maxAgeMs = CONTAINER_REAPER_RUN_CAP_MS,
  safetyMarginMs = CONTAINER_REAPER_SAFETY_MARGIN_MS,
): boolean {
  if (!inspected || inspected.recentOutput) return false;
  // Container creation happens only after slot acquisition, so its maximum
  // legitimate age is the run cap (the host-lock wait is already over).
  void safetyMarginMs;
  const cutoff = now - maxAgeMs;
  return inspected.createdAt < cutoff && inspected.lastActivityAt < cutoff;
}

/** Select old, exactly-prefixed containers from the tab-separated remote listing. */
export function staleReaperCandidates(
  output: string,
  now: number,
  maxAgeMs = CONTAINER_REAPER_RUN_CAP_MS,
  activeContainerNames: ReadonlySet<string> = new Set(),
): ReaperCandidate[] {
  const cutoff = now - maxAgeMs;
  const prefix = `${VALIDATE_CONTAINER_PREFIX}-`;
  return output.split(/\r?\n/).flatMap((line): ReaperCandidate[] => {
    const [id, rawName, rawCreated] = line.split("\t");
    const name = rawName?.replace(/^\//, "");
    const createdAt = rawCreated ? parseDockerCreatedTimestamp(rawCreated) : undefined;
    if (
      !id ||
      !/^[a-f\d]{12,64}$/i.test(id) ||
      !name?.startsWith(prefix) ||
      activeContainerNames.has(name) ||
      createdAt === undefined ||
      createdAt >= cutoff
    ) {
      return [];
    }
    return [{ id, name, createdAt }];
  });
}

/**
 * Name for one run's container, so a hang can `docker rm -f` exactly that run
 * and never a sibling's (#0729). `runId` is unique per run (a random suffix);
 * sanitized to the Docker name charset.
 */
export function validateContainerName(runId: string): string {
  const safe = runId.replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 48) || "run";
  return `${VALIDATE_CONTAINER_PREFIX}-${safe}`;
}

/** Parse a RepoOS task id from `repoos-validate-<taskId>-<runSuffix>` (#1060). */
export function parseTaskIdFromValidateContainerName(containerName: string): string | undefined {
  const bare = containerName.replace(/^\//, "");
  const prefix = `${VALIDATE_CONTAINER_PREFIX}-`;
  if (!bare.startsWith(prefix)) return undefined;
  const body = bare.slice(prefix.length);
  const match = body.match(/^(\d+)/);
  return match ? match[1] : undefined;
}

/**
 * Remove containers from finished/killed runs (they still carry the prefix) —
 * a `docker run --rm` that was SIGKILLed leaves its container behind. Run at
 * probe time and before a fresh run so a hung predecessor's leftovers are
 * cleared.
 *
 * Only **not-running** containers are selected: a probe fires on a background
 * timer and can run while a sibling job (a host with `maxConcurrent > 1`) is
 * still executing, so sweeping every prefixed container would kill an
 * in-flight run. `--filter status=created|exited|dead` (Docker OR-combines
 * repeated `status` filters) restricts the sweep to leftovers — plus the
 * fixed name prefix, so a container validate.sh did not create is never
 * touched. `killContainerCommand` above is the only path that removes a
 * *running* container, and only the one run it names.
 */
export function staleContainerCleanupCommand(): string {
  return (
    // Docker's name filter is a substring search unless anchored. Keep the
    // daemon-side candidate set restricted to names with this exact prefix;
    // the inspect/case check below remains a second guard.
    `ids=$(docker ps -aq --filter ${shellQuote(`name=^/${VALIDATE_CONTAINER_PREFIX}-`)} ` +
    '--filter status=created --filter status=exited --filter status=dead 2>/dev/null) || { echo "failed to list stale containers" >&2; ids=""; }; ' +
    `printf '%s\\n' "$ids" | while IFS= read -r id; do [ -n "$id" ] || continue; ` +
    `name=$(docker inspect -f '{{.Name}}' "$id" 2>/dev/null) || { echo "failed to inspect stale container $id" >&2; continue; }; name=\${name#/}; ` +
    `case "$name" in ${VALIDATE_CONTAINER_PREFIX}-*) ;; *) continue ;; esac; ` +
    `out=$(docker rm -f "$id" 2>&1) || { case "$out" in "Error response from daemon: No such container: "*) ;; *) echo "failed to remove stale container $id: $out" >&2 ;; esac; }; done`
  );
}

/**
 * Kill exactly one run's container by name (#0729) — never a blanket
 * `docker kill`. Exit status must propagate (#1060): callers treat a non-zero
 * SSH exit as a failed kill so cancellation and hang recovery do not assume
 * the container is gone when `docker rm` failed.
 */
export function killContainerCommand(containerName: string): string {
  const safe = containerName.replace(/[^A-Za-z0-9_.-]/g, "");
  return (
    `out=$(docker rm -f ${shellQuote(safe)} 2>&1) && exit 0; code=$?; ` +
    `case "$out" in "Error response from daemon: No such container: "*) exit 0 ;; esac; ` +
    `printf '%s\\n' "$out" >&2; exit "$code"`
  );
}

/** True once validate.sh has printed its gate result — not a hang (#0739). */
export function remoteRunHasGateExit(output: string): boolean {
  return /\[validate\] gate exit \d+/.test(output);
}

/** True once the in-container browser capture step has written its summary (#1060). */
export function remoteRunBrowserCaptureFinished(output: string): boolean {
  return /\[browser-capture\] runner browser capture (?:completed|reported failures)/.test(output);
}

/** Gate exit marker or a finished browser-capture step (#1060). */
export function remoteRunHasTerminalOutput(output: string, browserCapture: boolean): boolean {
  return (
    remoteRunHasGateExit(output) || (browserCapture && remoteRunBrowserCaptureFinished(output))
  );
}

/** Parse the gate exit code from streamed output, when present (#0739). */
export function parseRemoteGateExitCode(output: string): number | null {
  const m = output.match(/\[validate\] gate exit (\d+)/);
  if (!m) return null;
  const code = Number(m[1]);
  return Number.isFinite(code) ? code : null;
}

/** Shared copy for periodic and validate.sh startup completed-capture reapers (#1060). */
export const COMPLETED_CAPTURE_REAPER_IDLE_DETAIL = "no output for two minutes and CPU idle";

/** Marker line `validate.sh` prints after successfully removing a quiet completed capture at startup. */
export function formatValidateReapedCaptureMarker(containerName: string, taskId?: string): string {
  const bare = containerName.replace(/^\//, "");
  const task = taskId?.trim() ? ` task=${taskId.trim()}` : "";
  return `[reaper] removed ${bare}${task}: ${COMPLETED_CAPTURE_REAPER_IDLE_DETAIL}`;
}

/** Marker line `validate.sh` prints when startup completed-capture removal fails. */
export function formatValidateFailedReapCaptureMarker(
  containerName: string,
  taskId?: string,
  reason = "exit-1",
): string {
  const bare = containerName.replace(/^\//, "");
  const task = taskId?.trim() ? ` task=${taskId.trim()}` : "";
  return `[reaper] failed to remove ${bare}${task} reason=${reason}`;
}

const VALIDATE_REAPED_CAPTURE_RE =
  /\[reaper\] removed ([^\s\n]+)(?: task=([0-9]+))?: no output for two minutes and CPU idle/g;

const VALIDATE_FAILED_REAP_CAPTURE_RE =
  /\[reaper\] failed to remove ([^\s\n]+)(?: task=([0-9]+))? reason=([^\n]+)/g;

export function newlySeenValidateReapedCaptures(
  output: string,
  seen: ReadonlySet<string>,
): Array<{ containerName: string; taskId?: string; line: string }> {
  const found: Array<{ containerName: string; taskId?: string; line: string }> = [];
  for (const match of output.matchAll(VALIDATE_REAPED_CAPTURE_RE)) {
    const line = match[0];
    if (seen.has(line)) continue;
    found.push({
      line,
      containerName: match[1]!,
      taskId: match[2],
    });
  }
  return found;
}

export function newlySeenValidateFailedReapCaptures(
  output: string,
  seen: ReadonlySet<string>,
): Array<{ containerName: string; taskId?: string; reason: string; line: string }> {
  const found: Array<{ containerName: string; taskId?: string; reason: string; line: string }> = [];
  for (const match of output.matchAll(VALIDATE_FAILED_REAP_CAPTURE_RE)) {
    const line = match[0];
    if (seen.has(line)) continue;
    found.push({
      line,
      containerName: match[1]!,
      taskId: match[2],
      reason: match[3]!.trim(),
    });
  }
  return found;
}

/** Turn startup reaper markers in streamed `validate.sh` output into task events. */
export function recordValidateStartupReapedCaptures(
  root: string,
  output: string,
  seen: Set<string>,
  opts: { host?: string; defaultTaskId?: string; logger?: Logger },
): void {
  for (const { line, containerName, taskId } of newlySeenValidateReapedCaptures(output, seen)) {
    seen.add(line);
    const hostLabel = opts.host ?? "runner";
    const message = `reaped completed browser capture ${containerName} on ${hostLabel}: ${COMPLETED_CAPTURE_REAPER_IDLE_DETAIL}`;
    opts.logger?.system("info", message);
    const recordTask = taskId ?? opts.defaultTaskId;
    if (!recordTask) continue;
    appendRemoteValidationEvent(root, recordTask, {
      level: "info",
      phase: "run",
      message,
      host: opts.host,
    });
  }
  for (const { line, containerName, taskId, reason } of newlySeenValidateFailedReapCaptures(
    output,
    seen,
  )) {
    seen.add(line);
    const hostLabel = opts.host ?? "runner";
    const message = `failed to reap completed browser capture ${containerName} on ${hostLabel}: ${reason}`;
    opts.logger?.system("warn", message);
    const recordTask = taskId ?? opts.defaultTaskId;
    if (!recordTask) continue;
    appendRemoteValidationEvent(root, recordTask, {
      level: "warn",
      phase: "run",
      message,
      host: opts.host,
      infra: true,
    });
  }
}

/** Parse a finished remote run's exit code from streamed output (#1060). */
export function parseRemoteRunExitCode(output: string, browserCapture: boolean): number | null {
  const gate = parseRemoteGateExitCode(output);
  if (gate !== null) return gate;
  if (!browserCapture || !remoteRunBrowserCaptureFinished(output)) return null;
  return /\[browser-capture\] runner browser capture completed/.test(output) ? 0 : 1;
}

/** validate.sh: bundle/mirror transport — never a test result (#0717). */
export const VALIDATE_EXIT_TRANSPORT = 3;
/** validate.sh: clone/install/setup failed before the gate ran (#0745). */
export const VALIDATE_EXIT_SETUP = 4;
/** validate.sh: container could not start (#0745). */
export const VALIDATE_EXIT_CONTAINER = 5;

export type RemoteFailureKind = "test" | "infra" | "unreachable";

export interface RemoteFailureClassification {
  kind: RemoteFailureKind;
  transient: boolean;
  markHostDegraded: boolean;
  cause: string;
}

/**
 * Classify a finished remote exec result (#0745): TEST (gate ran), INFRA
 * (environment never got to a real gate), or UNREACHABLE (ssh/timeout).
 * Uses structured markers and validate.sh exit codes, not exit code alone.
 */
export function classifyRemoteExecFailure(run: {
  code: number | null;
  output: string;
  timedOut: boolean;
}): RemoteFailureClassification {
  const { output, timedOut, code } = run;
  if (timedOut) {
    return {
      kind: "unreachable",
      transient: true,
      markHostDegraded: true,
      cause: "remote validation timed out",
    };
  }
  if (
    code === 255 &&
    /(?:Connection|ssh:|closed by remote host|Broken pipe|timed out)/i.test(output)
  ) {
    return {
      kind: "unreachable",
      transient: true,
      markHostDegraded: true,
      cause: "ssh connection dropped",
    };
  }
  if (
    !remoteRunHasGateExit(output) &&
    (code === VALIDATE_EXIT_SETUP ||
      code === VALIDATE_EXIT_CONTAINER ||
      code === VALIDATE_EXIT_TRANSPORT)
  ) {
    const cause =
      code === VALIDATE_EXIT_SETUP
        ? "install/clone/setup failed"
        : code === VALIDATE_EXIT_CONTAINER
          ? "container could not start"
          : "bundle/transport error";
    return { kind: "infra", transient: true, markHostDegraded: true, cause };
  }
  // Exit 128 is commonly git's fatal transport/ref error. It can occur while
  // preparing a remote bundle, before any test gate has started.
  if (
    !remoteRunHasGateExit(output) &&
    /fatal: (?:could not|unable to|cannot) (?:read|access|connect|fetch|push)|fatal:.*(?:git|repository|remote)/i.test(
      output,
    )
  ) {
    return {
      kind: "infra",
      transient: true,
      markHostDegraded: true,
      cause: "git transport or host error before the gate",
    };
  }
  if (/setup failed/i.test(output) && !remoteRunHasGateExit(output)) {
    return {
      kind: "infra",
      transient: true,
      markHostDegraded: true,
      cause: "setup failed before the gate",
    };
  }
  const infraPattern =
    /EACCES|ENOSPC|no space left|Cannot connect to the Docker daemon|error:.*(?:install|accessing temporary directory)|Module not found.*node_modules/i;
  if (infraPattern.test(output) && !remoteRunHasGateExit(output)) {
    // Keep captured command output in the run event, not in the host-status
    // reason. Test output can contain convincing-looking host diagnostics.
    return {
      kind: "infra",
      transient: true,
      markHostDegraded: true,
      cause: "host environment error before the gate",
    };
  }
  if (remoteRunHasGateExit(output)) {
    const gate = parseRemoteGateExitCode(output);
    return {
      kind: "test",
      transient: false,
      markHostDegraded: false,
      cause: gate != null ? `gate exit ${gate}` : "gate failed",
    };
  }
  if (/^\s*FAIL\s+/m.test(output) || /Tests\s+\d+\s+failed/i.test(output)) {
    return {
      kind: "test",
      transient: false,
      markHostDegraded: false,
      cause: "tests failed",
    };
  }
  if (looksTransient(output)) {
    return {
      kind: "infra",
      transient: true,
      markHostDegraded: true,
      cause: "resource pressure during the run",
    };
  }
  // No positive infra signal: an unrecognised failure is NOT assumed to be the
  // host's fault. Calling it infra would retry real build/test errors on another
  // host and wrongly degrade a healthy runner (the #0737 masking failure mode in
  // reverse); treat it as a failed gate and let the output speak.
  return {
    kind: "test",
    transient: false,
    markHostDegraded: false,
    cause: code != null ? `exit ${code}` : "unknown remote failure",
  };
}

/** Human-facing failure line for tasks, logs, and check-run detail (#0745). */
export function formatRemoteFailureDetail(
  cls: RemoteFailureClassification,
  hostIp: string,
  output: string,
  retryHost?: string,
): string {
  if (cls.kind === "test") {
    const tests = extractFailedTests(output);
    const headline = tests.length > 0 ? tests.slice(0, 3).join(", ") : cls.cause;
    let detail = `test failure: ${headline} on ${hostIp}`;
    if (retryHost) detail += ` (after retry on ${retryHost})`;
    return detail;
  }
  const label = cls.kind === "unreachable" ? "host unreachable" : "host problem";
  let detail = `${label}: ${cls.cause} on ${hostIp}`;
  if (retryHost) detail += `; retried on ${retryHost}`;
  return detail;
}

export function summaryForRemoteExecFailure(
  run: RemoteExecResult,
  hostIp: string,
): { summary: CheckSummary; classification: RemoteFailureClassification } {
  const classification = classifyRemoteExecFailure(run);
  const detail = formatRemoteFailureDetail(classification, hostIp, run.output);
  if (classification.kind === "test") {
    return {
      classification,
      summary: {
        ok: false,
        stage: "check",
        exitCode: run.code,
        transient: false,
        output: tail(run.output, 40, 4000),
        detail,
      },
    };
  }
  return {
    classification,
    summary: {
      ok: false,
      stage: "check",
      exitCode: run.code,
      transient: classification.transient,
      infraFailure: true,
      output: tail(run.output, 40, 4000),
      detail,
    },
  };
}

/**
 * Remove a run's uploaded bundle and artifacts dir after a kill (#0739). The
 * validate.sh EXIT trap normally does this; a SIGKILL'd container never runs it.
 */
export function remoteRunCleanupCommand(paths: RemoteRunPaths): string {
  return (
    `rm -f ${shellQuote(paths.bundle)} 2>/dev/null; ` +
    `rm -rf ${shellQuote(paths.artifacts)} 2>/dev/null || true`
  );
}

/**
 * Prune stale per-run bundles left on a host (#0739). Runs on every probe;
 * only touches `~/.repoos-*-*.bundle` older than one day.
 */
export function staleBundlePruneCommand(): string {
  return "find \"$HOME\" -maxdepth 1 -name '.repoos-*-*.bundle' -mtime +1 -delete 2>/dev/null || true";
}

/**
 * List prefixed containers and their Docker creation timestamps (#1049).
 * Timestamp comparison happens in TypeScript so the reaper is independent of
 * GNU/BSD `date` parsing differences.
 */
export function reaperCommand(): string {
  return (
    `ids=$(docker ps -aq --filter ${shellQuote(`name=^/${VALIDATE_CONTAINER_PREFIX}-`)}) || exit 1; ` +
    `printf '%s\\n' "$ids" | while IFS= read -r id; do [ -n "$id" ] || continue; ` +
    `name=$(docker inspect -f '{{.Name}}' "$id" 2>/dev/null || true); ` +
    `case "$name" in /${VALIDATE_CONTAINER_PREFIX}-*) ;; *) continue ;; esac; ` +
    `created=$(docker inspect -f '{{.Created}}' "$id" 2>/dev/null || true); ` +
    `printf '%s\\t%s\\t%s\\n' "$id" "$name" "$created"; done`
  );
}

/** Remove one stale candidate after rechecking its exact name on the runner. */
export function reaperRemoveCommand(id: string): string {
  if (!/^[a-f\d]{12,64}$/i.test(id)) return "false";
  return (
    // Containers are created only after acquiring a slot and are hard-capped
    // at 25 minutes. A user-scoped lock cannot establish cross-user ownership.
    `name=$(docker inspect -f '{{.Name}}' ${shellQuote(id)} 2>/dev/null || true); ` +
    `case "$name" in /${VALIDATE_CONTAINER_PREFIX}-*) ;; *) exit 1 ;; esac; ` +
    `state=$(docker inspect --format '{{.Created}}\t{{.State.Status}}\t{{.State.StartedAt}}\t{{.State.FinishedAt}}' ${shellQuote(id)}) || exit 1; ` +
    `recent=$(docker logs --since ${Math.ceil(CONTAINER_REAPER_SAFETY_MARGIN_MS / 1000)}s --tail 1 ${shellQuote(id)} 2>/dev/null) || exit 1; ` +
    `if [ -n "$recent" ]; then exit 75; fi; ` +
    `docker rm -f ${shellQuote(id)}`
  );
}

/** Poll for a stable result.json and tear down a hung capture container (#1060). */
export function scheduleBrowserCaptureResultPoll(
  exec: RemoteExecDeps,
  args: {
    host: RemoteHost;
    paths: RemoteRunPaths;
    containerName: string;
    pollIntervalMs: number;
    onForceCollected: (message: string) => void;
    abortMainRemote: () => void;
    getStreamOutput: () => string;
    captureFinishedResolve: (result: RemoteExecResult) => void;
  },
): { stop: () => Promise<void> } {
  let captureProbe: Promise<void> | undefined;
  let stoppedCapturePoll = false;
  const capturePoll = setInterval(() => {
    if (captureProbe || stoppedCapturePoll) return;
    captureProbe = exec
      .runRemote(
        args.host,
        finishedCaptureCollectionCommand(args.paths, args.containerName),
        () => {},
        10_000,
      )
      .then((result) => {
        if (stoppedCapturePoll || result.code !== 0 || result.timedOut) return;
        const message = `force-collected completed browser capture ${args.containerName} on ${args.host.ip}: result.json was present`;
        args.onForceCollected(message);
        args.abortMainRemote();
        args.captureFinishedResolve({
          code: 0,
          output: args.getStreamOutput(),
          timedOut: false,
        });
      })
      .catch(() => {})
      .finally(() => {
        captureProbe = undefined;
      });
  }, args.pollIntervalMs);
  capturePoll.unref?.();
  return {
    async stop() {
      clearInterval(capturePoll);
      stoppedCapturePoll = true;
      if (captureProbe) await captureProbe;
    },
  };
}

/** Force a completed capture to release its exact container; its artifact directory survives. */
export function finishedCaptureCollectionCommand(paths: RemoteRunPaths, container: string): string {
  return (
    `file=${remotePathShellWord(`${paths.artifacts}/browser-capture/result.json`)}; ` +
    `test -s "$file" || exit 1; before=$(cksum < "$file") || exit 1; sleep 1; ` +
    `after=$(cksum < "$file") || exit 1; [ "$before" = "$after" ] || exit 1; ` +
    `docker inspect ${shellQuote(container)} >/dev/null 2>&1 || exit 1; ` +
    `docker exec ${shellQuote(container)} bun -e ${shellQuote('const r = await Bun.file("/artifacts/browser-capture/result.json").json(); if (r.version !== 1 || typeof r.ok !== "boolean" || typeof r.taskId !== "string" || !Array.isArray(r.files)) process.exit(1)')} >/dev/null 2>&1 || exit 1; ` +
    `docker rm -f ${shellQuote(container)} >/dev/null`
  );
}

/** Read `REPOOS_BROWSER_CAPTURE_TASK` from a capture container before reaping it. */
export function completedCaptureTaskIdCommand(containerId: string): string {
  if (!/^[a-f\d]{12,64}$/i.test(containerId)) return "false";
  const target = shellQuote(containerId);
  return (
    `docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' ${target} 2>/dev/null ` +
    `| sed -n 's/^REPOOS_BROWSER_CAPTURE_TASK=//p' | head -1`
  );
}

/** Recheck completion, silence and low CPU at the removal boundary. */
export function completedCaptureReaperCommand(id: string): string {
  if (!/^[a-f\d]{12,64}$/i.test(id)) return "false";
  const target = shellQuote(id);
  return (
    `name=$(docker inspect -f '{{.Name}}' ${target} 2>/dev/null) || exit 1; ` +
    `case "$name" in /${VALIDATE_CONTAINER_PREFIX}-*) ;; *) exit 1 ;; esac; ` +
    `docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' ${target} | grep -q '^REPOOS_BROWSER_CAPTURE_MODE=.' || exit 1; ` +
    `docker logs ${target} 2>&1 | grep -F '[browser-capture] runner browser capture ' | grep -Eq '(completed|reported failures)' || exit 1; ` +
    `recent=$(docker logs --since 120s --tail 1 ${target} 2>&1) || exit 1; [ -z "$recent" ] || exit 1; ` +
    `cpu=$(docker stats --no-stream --format '{{.CPUPerc}}' ${target} 2>/dev/null) || exit 1; ` +
    `printf '%s\n' "$cpu" | awk '/^[0-9]+([.][0-9]+)?%$/ { sub(/%$/, ""); if ($1 < 1) ok=1 } END { exit !ok }' || exit 1; ` +
    `docker rm -f ${target}`
  );
}

const COMPLETED_CAPTURE_REAPER_GRACE_MS = 120_000;

/** Completed-capture and stale-container sweep shared by Tailscale and Hetzner runners. */
export async function runValidationContainerReaper(
  exec: RemoteExecDeps,
  host: RemoteHost,
  opts: {
    liveContainerNames: ReadonlySet<string>;
    logger?: Logger;
    hostLabel: string;
    root?: string;
  },
): Promise<void> {
  const listing = await exec.runRemote(host, reaperCommand(), () => {}, 30_000);
  if (listing.code !== 0 || listing.timedOut) {
    throw new Error("could not list validation containers");
  }
  const now = Date.now();
  const completed = staleReaperCandidates(
    listing.output,
    now,
    COMPLETED_CAPTURE_REAPER_GRACE_MS,
    new Set(),
  );
  for (const candidate of completed) {
    let taskId = parseTaskIdFromValidateContainerName(candidate.name);
    if (!taskId && opts.root) {
      const inspected = await exec.runRemote(
        host,
        completedCaptureTaskIdCommand(candidate.id),
        () => {},
        30_000,
      );
      const raw = inspected.code === 0 && !inspected.timedOut ? inspected.output.trim() : "";
      if (/^\d+$/.test(raw)) taskId = raw;
    }
    const removed = await exec.runRemote(
      host,
      completedCaptureReaperCommand(candidate.id),
      () => {},
      30_000,
    );
    if (removed.code === 0 && !removed.timedOut) {
      const bare = candidate.name.replace(/^\//, "");
      const ageMinutes = Math.max(1, Math.round((now - candidate.createdAt) / 60_000));
      const summary = `${COMPLETED_CAPTURE_REAPER_IDLE_DETAIL} (reason=completed-capture-idle, container=${bare}, age=${ageMinutes}m)`;
      const message = `reaped completed browser capture ${bare} on ${opts.hostLabel}: ${summary}`;
      opts.logger?.system("info", message);
      if (opts.root && taskId) {
        appendRemoteValidationEvent(opts.root, taskId, {
          level: "info",
          phase: "run",
          message,
          host: host.ip,
        });
      }
    }
  }
  const stale = staleReaperCandidates(
    listing.output,
    now,
    CONTAINER_REAPER_RUN_CAP_MS,
    opts.liveContainerNames,
  );
  for (const candidate of stale) {
    if (opts.liveContainerNames.has(candidate.name)) continue;
    const inspected = await exec.runRemote(
      host,
      reaperInspectionCommand(candidate.id),
      () => {},
      30_000,
    );
    if (
      inspected.code !== 0 ||
      inspected.timedOut ||
      !reaperInspectionIsStale(parseReaperInspection(inspected.output), now) ||
      opts.liveContainerNames.has(candidate.name)
    ) {
      continue;
    }
    const removed = await exec.runRemote(host, reaperRemoveCommand(candidate.id), () => {}, 30_000);
    if (removed.code === 0 && !removed.timedOut) {
      opts.logger?.system(
        "info",
        `remote validation Reaping stale validation container ${candidate.name} (older than ${Math.ceil(CONTAINER_REAPER_RUN_CAP_MS / 60_000)} minutes with no recent activity) on ${opts.hostLabel}`,
      );
    } else {
      opts.logger?.system(
        "info",
        `container reaper could not remove ${candidate.name} on ${opts.hostLabel}`,
      );
    }
  }
}

/** Read CPU activity from the runner's Docker daemon for one validation container. */
export function containerCpuCommand(containerName: string): string {
  const safe = containerName.replace(/[^A-Za-z0-9_.-]/g, "");
  return `docker stats --no-stream --format '{{.CPUPerc}}' ${shellQuote(safe)} 2>/dev/null || true`;
}

/** Parse Docker's CPU percentage as active/inactive; malformed or missing is unknown. */
export function parseContainerCpuActive(output: string): boolean | undefined {
  const value = output.match(/([0-9]+(?:\.[0-9]+)?)\s*%/);
  if (!value) return undefined;
  return Number(value[1]) > 0;
}

/**
 * Load average (per CPU) below which the host is "idle" — a run that has gone
 * quiet on a busy host may simply be queued behind real work, but a run quiet
 * while the box does nothing is a hang. 0.5 is deliberately loose: a real
 * build+test pegs multiple cores far above it, and a machine merely idling at
 * its desktop sits well below.
 */
export const HANG_IDLE_LOAD_THRESHOLD = 0.5;

/** Idle-output threshold in ms from a configurable minute count. */
export function hangIdleThresholdMs(minutes?: number): number {
  const m =
    typeof minutes === "number" && Number.isFinite(minutes) && minutes > 0
      ? minutes
      : DEFAULT_HANG_IDLE_MINUTES;
  return Math.round(m * 60_000);
}

/** 1-min `uptime` load average normalised per CPU; Infinity when unknown. */
export function loadPerCpu(
  loadAverage: readonly [number, number, number] | undefined | null,
  cpuCount: number | undefined | null,
): number {
  if (!loadAverage || loadAverage.length < 1 || !Number.isFinite(loadAverage[0])) {
    return Number.POSITIVE_INFINITY;
  }
  const cpus =
    typeof cpuCount === "number" && Number.isFinite(cpuCount) && cpuCount >= 1 ? cpuCount : 1;
  return loadAverage[0] / cpus;
}

/**
 * Whether a running job is hung (#0729): its output has not advanced for at
 * least `thresholdMs` AND the host is idle (load per CPU below
 * {@link HANG_IDLE_LOAD_THRESHOLD}). Pure so the detector is unit-testable;
 * the runner calls it on a timer and, when true, kills that run's container.
 *
 * When load is unknown (`Infinity`), a quiet run is NOT called hung just
 * because the load probe failed: unknown load is treated as "we don't know if
 * it's idle" (#1049), not as "it's idle". Two consecutive inactive-container
 * samples spanning the threshold are independent evidence and still identify
 * a hang, even when the host is busy or its latest load probe failed (#1049).
 */
/** Drop a generation-scoped in-flight control entry without touching a newer run (#0739). */
export function deleteActiveRunControlEntry<T extends { generation: number }>(
  map: Map<string, T>,
  key: string,
  generation: number,
): boolean {
  const entry = map.get(key);
  if (entry?.generation !== generation) return false;
  map.delete(key);
  return true;
}

export function detectHungRun(opts: {
  lastOutputAt: number;
  now: number;
  thresholdMs: number;
  loadPerCpu: number;
  idleLoadThreshold?: number;
  /** Gate already finished — a quiet container is not a hang (#0739). */
  gateFinished?: boolean;
  /** Last successful per-CPU load sample; used when `loadPerCpu` is unknown (#1049). */
  lastKnownLoadPerCpu?: number;
  /** When load became unknown (failed probe); defaults to `lastOutputAt` (#0739). */
  loadUnknownSince?: number;
  /** Duration of consecutive host-side inactive CPU samples (#1049). */
  containerCpuInactiveForMs?: number;
  /** Most recent host-side CPU sample; active progress is always conclusive. */
  containerCpuActive?: boolean;
  /** At least two consecutive idle samples are required to establish inactivity. */
  containerCpuIdleSamples?: number;
  /** A newer unresolved probe invalidates every previous host/container sample. */
  loadProbeInFlight?: boolean;
}): boolean {
  if (opts.gateFinished) return false;
  if (opts.loadProbeInFlight) return false;
  const idleThreshold = opts.idleLoadThreshold ?? HANG_IDLE_LOAD_THRESHOLD;
  const quietMs = opts.now - opts.lastOutputAt;
  if (quietMs < opts.thresholdMs) return false;
  // A single zero-CPU sample can be an I/O wait. Require sustained inactivity
  // for the same duration as stream silence; active CPU protects progress.
  if (opts.containerCpuActive !== undefined) {
    return (
      !opts.containerCpuActive &&
      (opts.containerCpuIdleSamples ?? 0) >= 2 &&
      (opts.containerCpuInactiveForMs ?? 0) >= opts.thresholdMs
    );
  }
  if (opts.loadPerCpu < idleThreshold) return true;
  if (!Number.isFinite(opts.loadPerCpu)) {
    const last = opts.lastKnownLoadPerCpu;
    if (last !== undefined && last >= idleThreshold) return false;
    // A failed or timed-out load probe never by itself marks a run hung (#1049).
    return false;
  }
  return false;
}

/** A cheap `uptime`-only probe for the hang watchdog's idle check (#0729). */
export function hostLoadCommand(containerName?: string): string {
  const containerSample = containerName
    ? `printf '\\n__CONTAINER_CPU__\\n'; docker stats --no-stream --format '{{.CPUPerc}}' ${shellQuote(containerName)} 2>/dev/null || true; `
    : "";
  return (
    "printf '__UPTIME__\\n'; uptime 2>/dev/null || true; " +
    "printf '\\n__CPU__\\n'; (getconf _NPROCESSORS_ONLN 2>/dev/null || nproc 2>/dev/null || " +
    "sysctl -n hw.ncpu 2>/dev/null) || true" +
    `; ${containerSample}`
  );
}

/**
 * Watch one running job for a hang (#0729): `noteOutput()` on every streamed
 * chunk resets the idle clock; a periodic tick calls {@link detectHungRun}
 * using the latest host load and, when it fires, invokes `onHung` exactly once
 * (which kills that run's container). Deliberately tiny and synchronous — the
 * runner supplies `loadPerCpu` from its own sampling timer and `now` so tests
 * drive it deterministically.
 */
export class HangWatchdog {
  private lastOutputAt: number;
  private timer?: ReturnType<typeof setInterval>;
  private fired = false;

  constructor(
    private readonly opts: {
      thresholdMs: number;
      /** Latest per-CPU 1-min load; Infinity when unknown (never "idle"). */
      loadPerCpu: () => number;
      onHung: () => void;
      checkIntervalMs: number;
      now?: () => number;
      /** When true, the gate already exited — never call hung (#0739). */
      gateFinished?: () => boolean;
      lastKnownLoadPerCpu?: () => number | undefined;
      loadUnknownSince?: () => number | undefined;
      containerCpuInactiveForMs?: () => number | undefined;
      containerCpuActive?: () => boolean | undefined;
      containerCpuIdleSamples?: () => number;
      loadProbeInFlight?: () => boolean;
    },
  ) {
    this.lastOutputAt = this.now();
  }

  private now(): number {
    return this.opts.now ? this.opts.now() : Date.now();
  }

  /** Record that output moved — resets the idle clock. */
  noteOutput(): void {
    this.lastOutputAt = this.now();
  }

  /** Start periodic checking. No-op if already started or already fired. */
  start(): void {
    if (this.timer || this.fired) return;
    this.timer = setInterval(() => this.check(), this.opts.checkIntervalMs);
    this.timer.unref?.();
  }

  /** Evaluate once — exposed so tests need no real timers. */
  check(): boolean {
    if (this.fired) return false;
    if (
      !detectHungRun({
        lastOutputAt: this.lastOutputAt,
        now: this.now(),
        thresholdMs: this.opts.thresholdMs,
        loadPerCpu: this.opts.loadPerCpu(),
        gateFinished: this.opts.gateFinished?.(),
        lastKnownLoadPerCpu: this.opts.lastKnownLoadPerCpu?.(),
        loadUnknownSince: this.opts.loadUnknownSince?.(),
        containerCpuInactiveForMs: this.opts.containerCpuInactiveForMs?.(),
        containerCpuActive: this.opts.containerCpuActive?.(),
        containerCpuIdleSamples: this.opts.containerCpuIdleSamples?.(),
        loadProbeInFlight: this.opts.loadProbeInFlight?.(),
      })
    ) {
      return false;
    }
    this.fired = true;
    this.stop();
    this.opts.onHung();
    return true;
  }

  /** Whether the watchdog fired (the run is being killed as hung). */
  get hung(): boolean {
    return this.fired;
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }
}

/** Exit code a host-lock timeout uses — never a test suite's own exit. */
export const HOST_LOCK_TIMEOUT_EXIT = 75;
/**
 * A lock dir whose heartbeat stopped for this long belongs to a killed run;
 * break it. Deliberately SHORTER than {@link DEFAULT_HOST_LOCK_WAIT_SECS}: a
 * waiter only waits that long, so a threshold beyond the wait budget (the old
 * 40 minutes vs a 15-minute wait) meant the next waiter timed out with a
 * misleading "another repoos check is still running" before the orphan dir was
 * even breakable — a wait budget can only ever recover a lock that goes stale
 * inside it (#0521 review). What makes a short threshold safe is the
 * heartbeat: a live holder refreshes its dir every HOST_LOCK_HEARTBEAT_SECS,
 * so staleness now means "holder died", never "holder is merely running" —
 * the run's 25-minute cap no longer has to fit under the stale window.
 */
export const HOST_LOCK_STALE_MINUTES = 10;
/** How often a holder refreshes its lock dir while its suite runs. */
export const HOST_LOCK_HEARTBEAT_SECS = 60;
/**
 * Heartbeat tick cap: an orphaned heartbeat (holder SIGKILLed, subshell
 * survived) stops by itself after this many ticks — at the default 60 s, 30
 * minutes, comfortably past the 25-minute run cap so no LIVE run goes quiet.
 */
export const HOST_LOCK_HEARTBEAT_TICKS = 30;
/** Slot indices 0..N-1 on a host — independent of any one caller's limit (#0521 review). */
export const HOST_LOCK_MAX_SLOTS = 16;

/** One job holding or waiting for a host-side validate lock (#0705). */
export interface HostLockJob {
  state: "holding" | "waiting";
  /** Task id when known; absent for anonymous standalone runs. */
  taskId?: string;
  /** Human label — `#0693` or `standalone check in <worktree>`. */
  label: string;
  /** Gate phase for display: self-check / pre-review / close-out / release. */
  phase: string;
  ageSecs: number;
  /** 1-based position among waiters on this host (waiters only). */
  queuePosition?: number;
  slotIndex?: number;
}

export interface HostLockSnapshot {
  holders: HostLockJob[];
  waiters: HostLockJob[];
  sampledAt?: string;
}

/** Host-lock priority: close-out and release beat engineer self-checks (#0705). */
export function hostLockPriority(
  phase?: CheckRunPhase,
  env: NodeJS.ProcessEnv = process.env,
): number {
  if (phase === "close-out") return 100;
  if (phase === "release") return 90;
  if (phase === "pre-review" && env.REPOOS_AGENT === "1") return 30;
  if (phase === "pre-review") return 60;
  if (phase === "cli") return 40;
  return 40;
}

/** Display phase for the Remote runners tab (#0705). */
export function hostLockPhaseLabel(
  phase?: CheckRunPhase,
  env: NodeJS.ProcessEnv = process.env,
): string {
  if (phase === "pre-review" && env.REPOOS_AGENT === "1") return "self-check";
  if (phase === "cli") return "self-check";
  return phase ?? "self-check";
}

export function hostLockMetaJson(opts: {
  taskId: string;
  phase?: CheckRunPhase;
  worktree?: string;
  priority: number;
  env?: NodeJS.ProcessEnv;
}): string {
  const env = opts.env ?? process.env;
  const phase = hostLockPhaseLabel(opts.phase, env);
  const worktree = opts.worktree?.trim();
  return JSON.stringify({
    taskId: opts.taskId,
    phase,
    priority: opts.priority,
    worktree: worktree || undefined,
  });
}

/** Remote shell: line-oriented lock inspect (no jq) (#0705). */
export function hostLockInspectShell(lockRoot?: string): string {
  const raw = (lockRoot ?? "~/.repoos-validate-locks").replace(/'/g, "");
  const lockLine = raw.startsWith("~/")
    ? `LOCKROOT="$HOME/${raw.slice(2).replace(/["\\$]/g, "")}"`
    : `LOCKROOT='${raw}'`;
  return [
    lockLine,
    "NOW=$(date +%s)",
    'echo "__HOST_LOCK__"',
    'if [ -d "$LOCKROOT" ]; then',
    '  for _d in "$LOCKROOT"/[0-9]*; do',
    '    [ -d "$_d" ] || continue',
    '    _slot=$(basename "$_d")',
    '    _age=$((NOW - $(stat -f %m "$_d" 2>/dev/null || stat -c %Y "$_d" 2>/dev/null || echo "$NOW")))',
    '    echo "hold\t$_slot\t$_age"',
    '    [ -r "$_d/.meta" ] && cat "$_d/.meta"',
    "  done",
    '  if [ -d "$LOCKROOT/wait" ]; then',
    "    _pos=0",
    '    for _wf in "$LOCKROOT/wait"/*; do',
    '      [ -f "$_wf" ] || continue',
    "      _pos=$((_pos+1))",
    '      _age=$((NOW - $(stat -f %m "$_wf" 2>/dev/null || stat -c %Y "$_wf" 2>/dev/null || echo "$NOW")))',
    '      echo "wait\t$_pos\t$_age"',
    '      tail -n +2 "$_wf" 2>/dev/null',
    "    done",
    "  fi",
    "fi",
  ].join("\n");
}

function parseHostLockMeta(raw: string | undefined): {
  taskId?: string;
  phase?: string;
  worktree?: string;
} {
  if (!raw?.trim()) return {};
  try {
    const o = JSON.parse(raw.trim()) as Record<string, unknown>;
    return {
      taskId: typeof o.taskId === "string" ? o.taskId : undefined,
      phase: typeof o.phase === "string" ? o.phase : undefined,
      worktree: typeof o.worktree === "string" ? o.worktree : undefined,
    };
  } catch {
    return {};
  }
}

function hostLockJobLabel(meta: ReturnType<typeof parseHostLockMeta>, taskId?: string): string {
  const id = meta.taskId ?? taskId;
  if (id && id !== "pre-review" && id !== "?") return `#${id}`;
  if (meta.worktree) {
    const parts = meta.worktree.replace(/\\/g, "/").split("/").filter(Boolean);
    const tail = parts.slice(-2).join("/") || meta.worktree;
    return `standalone check in ${tail}`;
  }
  return "standalone check";
}

/** Parse {@link hostLockInspectShell} output into a snapshot (#0705). */
export function parseHostLockInspectOutput(output: string, sampledAt?: string): HostLockSnapshot {
  const holders: HostLockJob[] = [];
  const waiters: HostLockJob[] = [];
  const lines = output.split("\n");
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.startsWith("hold\t") && !line.startsWith("wait\t")) {
      i++;
      continue;
    }
    const [kind, a, b] = line.split("\t");
    const ageSecs = Math.max(0, Number(b) || 0);
    const metaLine = lines[i + 1]?.trim();
    const meta = parseHostLockMeta(metaLine);
    i += metaLine?.startsWith("{") ? 2 : 1;
    if (kind === "hold") {
      holders.push({
        state: "holding",
        slotIndex: Number(a),
        ageSecs,
        phase: meta.phase ?? "self-check",
        label: hostLockJobLabel(meta),
        taskId: meta.taskId,
      });
    } else {
      waiters.push({
        state: "waiting",
        queuePosition: Number(a) || waiters.length + 1,
        ageSecs,
        phase: meta.phase ?? "self-check",
        label: hostLockJobLabel(meta),
        taskId: meta.taskId,
      });
    }
  }
  return { holders, waiters, sampledAt };
}

export function formatHostLockHolderSummary(lock?: HostLockSnapshot): string {
  if (!lock?.holders.length) return "";
  const parts = lock.holders.map((h) => `${h.label} (${h.phase}, ${h.ageSecs}s)`);
  return ` — slot held by ${parts.join("; ")}`;
}

export function mergeHostLockIntoStatus(
  base: RemoteHostStatus,
  lock?: HostLockSnapshot,
): RemoteHostStatus {
  if (!lock) return base;
  const serverTaskIds = new Set((base.activeRuns ?? []).map((r) => r.taskId));
  const extraRuns = lock.holders
    .filter((h) => !h.taskId || !serverTaskIds.has(h.taskId))
    .map((h) => ({
      taskId: h.taskId ?? h.label,
      startedAt: new Date(Date.now() - h.ageSecs * 1000).toISOString(),
      phase: h.phase,
      label: h.label,
      kind: remoteRunKindForLockPhase(h.phase),
      source: "host-lock" as const,
    }));
  const activeRuns = [
    ...(base.activeRuns ?? []).map((r) => ({ ...r, source: "server" as const })),
    ...extraRuns,
  ];
  const lockWaiters = lock.waiters.map((w) => ({
    taskId: w.taskId ?? w.label,
    phase: w.phase,
    label: w.label,
    queuePosition: w.queuePosition,
    ageSecs: w.ageSecs,
  }));
  const holderCount = lock.holders.length;
  const inFlight = Math.max(base.inFlight, holderCount);
  const queued = base.queued + lock.waiters.length;
  const queuedTasks = [
    ...lock.waiters.map((w) => w.taskId ?? w.label),
    ...(base.queuedTasks ?? []),
  ];
  // Surface host-lock waiters in the same queue shape as pool waiters so the
  // Runners tab and driver brief see standalone `repoos check` jobs too (#0897).
  const lockQueuedRuns: RemoteQueuedRunInfo[] = lock.waiters.map((w, i) => {
    const startedAt = new Date(Date.now() - w.ageSecs * 1000).toISOString();
    return {
      taskId: w.taskId ?? w.label,
      kind: remoteRunKindForLockPhase(w.phase),
      host: base.host,
      position: w.queuePosition ?? i + 1,
      ahead: Math.max(0, (w.queuePosition ?? i + 1) - 1),
      since: startedAt,
      waitedMs: w.ageSecs * 1000,
      blockers: lock.holders.map((h) => ({
        taskId: h.taskId ?? h.label,
        kind: remoteRunKindForLockPhase(h.phase),
        host: base.host,
        startedAt: new Date(Date.now() - h.ageSecs * 1000).toISOString(),
        elapsedMs: h.ageSecs * 1000,
      })),
    };
  });
  return {
    ...base,
    inFlight,
    queued,
    activeRuns,
    queuedTasks,
    queuedRuns: [...lockQueuedRuns, ...(base.queuedRuns ?? [])],
    hostLock: lock,
    lockWaiters,
  };
}

/**
 * Per-host prerequisite check (#0521) run over ssh before a host's first job,
 * so a misconfigured host is REPORTED (health + detail in the status endpoint)
 * instead of failing jobs with an opaque error mid-run. Checks the toolchain
 * the host's `validate.sh` needs and that the script is an up-to-date copy
 * accepting the per-run artifacts dir as its third argument (#0520).
 *
 * Branches on `runner`, NOT `os` (#0521 review, twice over): `os` is a job
 * capability ("does this host provide macos/linux for `runsOn`"), entirely
 * orthogonal to HOW a host executes `validate.sh`. Two prior versions of
 * this got it wrong in opposite directions — checking bun/git unconditionally
 * on macOS (fails a real Docker-based macOS host) and checking Docker
 * unconditionally everywhere (fails a real native macOS host) — because both
 * conflated the two concerns into one `os` switch. `runner` says explicitly
 * which toolchain THIS host actually uses (default "docker" — the
 * maintained `just setup-<host>` path; "native" opts in via
 * `just setup-<host>-native`, on Linux or macOS), independent of its `os`.
 *
 * For `runner: "docker"` (the default), also checks the CONFIGURED image
 * (`remoteValidation.containerImage`, default "repoos-ci") actually exists
 * on the host — a reachable Docker daemon with the daemon itself healthy but
 * the image never built/pulled used to be reported healthy anyway, then
 * fail every job it received (#0521 review).
 */
export function prereqProbeCommand(
  runner?: "docker" | "native",
  containerImage = "repoos-ci",
  requiredTools: readonly string[] = [],
  customCommand = false,
): string {
  const image = containerImage.trim().replace(/'/g, "") || "repoos-ci";
  const nativeTools = ["git", ...new Set([...requiredTools, ...(!customCommand ? ["bun"] : [])])];
  const nativeProbe = `bash -lc ${shellQuote(
    `export PATH="/opt/homebrew/bin:$PATH"; missing=; for tool in ${nativeTools.map(shellQuote).join(" ")}; do ` +
      'command -v "$tool" >/dev/null 2>&1 || { echo "$tool not found on login PATH"; missing=1; }; ' +
      'done; [ -z "$missing" ] || exit 1',
  )}`;
  const dockerTools = [...new Set([...requiredTools, ...(!customCommand ? ["bun"] : [])])];
  const lines = [selectValidateScriptCommand()];
  lines.push(
    ...(runner === "native"
      ? [nativeProbe]
      : [
          // git runs on the HOST for every runner, not just native — the
          // clone/checkout step in validate.sh happens before `docker run`
          // is ever invoked, so a Docker host missing git was previously
          // reported healthy and failed at the very first step of every job
          // (#0521 review).
          'command -v git >/dev/null 2>&1 || { echo "git not found on PATH"; exit 1; }',
          'command -v docker >/dev/null 2>&1 || { echo "docker not found on PATH"; exit 1; }',
          'docker info >/dev/null 2>&1 || { echo "docker daemon not reachable (is docker running?)"; exit 1; }',
          `docker image inspect ${shellQuote(image)} >/dev/null 2>&1 || ` +
            `{ echo ${shellQuote(`image '${image}' not found — build it (just setup-<host>) or fix remoteValidation.containerImage`)}; exit 1; }`,
          ...(dockerTools.length
            ? [
                `docker run --rm --entrypoint bash ${shellQuote(image)} -lc ${shellQuote(`missing=; for tool in ${dockerTools.map(shellQuote).join(" ")}; do command -v "$tool" >/dev/null 2>&1 || { echo "$tool not found in runner image login PATH"; missing=1; }; done; [ -z "$missing" ] || exit 1`)} || { echo "one or more required tools are unavailable in runner image"; exit 1; }`,
              ]
            : []),
        ]),
  );
  lines.push(
    ...(runner === "native"
      ? [
          // Native: bun runs directly as this SSH user, no container/uid
          // involved, so a plain write-then-remove of the real cache path
          // is an accurate test. A host that can run bun+git but whose cache
          // dir can't actually be created/written (bad permissions, a stray
          // file, a full/read-only volume) used to be reported healthy and
          // fail its first real job on `bun install` — this probe never
          // touched that path at all (#0521 review, criterion 6).
          ...(customCommand
            ? []
            : [
                '_rvcache="$HOME/.cache/repoos-bun" && ' +
                  'mkdir -p "$_rvcache" 2>/dev/null && ' +
                  'touch "$_rvcache/.repoos-probe" 2>/dev/null && rm -f "$_rvcache/.repoos-probe" 2>/dev/null || ' +
                  '{ echo "bun cache dir $_rvcache is not writable"; exit 1; }',
              ]),
        ]
      : [
          // Reap containers left behind by a killed/hung run (#0729): the
          // Remote runners tab shows the cleanup, and a stale container only
          // wastes the host until it is removed. Name-prefixed so we never
          // touch a container validate.sh did not create, and best-effort so a
          // probe never fails merely because the cleanup could not run.
          staleContainerCleanupCommand(),
          staleBundlePruneCommand(),
          // Docker: the cache is a named volume validate.sh chowns to uid
          // 1000 (the bun base image's user) before every real run — NOT a
          // host bind-mount. An earlier version of this check tested a host
          // directory's writability instead; on a real host that failed in
          // two different ways in two different review rounds (checking the
          // SSH user's own — trivially true — access, then confirmed live
          // that even a permissive host chmod is invisible to the container
          // on macOS/Colima, which maps a bind-mounted dir to root:root
          // 0755 inside the VM regardless of the real host-side
          // permissions). A named volume sidesteps that whole class of
          // host-filesystem-mapping problem, so probe the EXACT sequence
          // validate.sh runs — chown as root, then write as uid 1000 — for
          // ground truth instead of approximating it (#0521 review, third
          // round).
          ...(customCommand
            ? []
            : [
                `docker volume create ${CACHE_VOLUME_NAME} >/dev/null 2>&1 && ` +
                  `docker run --rm -v ${CACHE_VOLUME_NAME}:/bun-cache -u 0 ${shellQuote(image)} ` +
                  `"chown 1000:1000 /bun-cache" >/dev/null 2>&1 && ` +
                  `docker run --rm -v ${CACHE_VOLUME_NAME}:/bun-cache -u 1000 ${shellQuote(image)} ` +
                  `"touch /bun-cache/.repoos-probe && rm -f /bun-cache/.repoos-probe" >/dev/null 2>&1 || ` +
                  `{ echo "bun cache volume ${CACHE_VOLUME_NAME} is not writable by the container even after chown as root"; exit 1; }`,
              ]),
        ]),
    `[ -f "$REPOOS_VALIDATE_SCRIPT" ] || ` +
      `{ echo "missing runner script at ${VALIDATE_SCRIPT} or ~/.local/bin/repoos-validate — run the per-host install (docs/remote-validation.md)"; exit 1; }`,
    // Single-quoted '${3' is a fixed-string grep for the artifacts argument the
    // #0520 validate.sh reads; older copies lack it.
    "grep -qF '${3' \"$REPOOS_VALIDATE_SCRIPT\" || " +
      `{ echo "outdated runner script: it must accept the artifacts dir as its third argument — re-run the per-host install"; exit 1; }`,
    `grep -q MIRROR "$REPOOS_VALIDATE_SCRIPT" && echo ${RUNNER_SCRIPT_MIRROR_TOKEN}=1 || echo ${RUNNER_SCRIPT_MIRROR_TOKEN}=0`,
    `grep -qF '${RUNNER_SCRIPT_COMMAND_TOKEN}' "$REPOOS_VALIDATE_SCRIPT" && echo ${RUNNER_SCRIPT_COMMAND_TOKEN}=1 || echo ${RUNNER_SCRIPT_COMMAND_TOKEN}=0`,
    ...(customCommand
      ? [
          `grep -qF '${RUNNER_SCRIPT_COMMAND_TOKEN}' "$REPOOS_VALIDATE_SCRIPT" || { echo "outdated runner script: project command support is required; re-run the per-host install"; exit 1; }`,
        ]
      : []),
    `echo ${PREREQ_OK_TOKEN}`,
  );
  return lines.join(" &&\n");
}

/**
 * Host-side slot lock (#0521): a portable `mkdir`-based counting semaphore
 * wrapped around `validate.sh`, so a standalone `repoos check` (its own
 * process, its own in-memory gate) and the server's runner can never put two
 * full suites on one host beyond its per-host limit. `mkdir` is atomic
 * everywhere, unlike `flock(1)` which macOS doesn't ship.
 *
 * While the suite runs the holder HEARTBEATS its slot dir (touch every
 * HOST_LOCK_HEARTBEAT_SECS), so a dir untouched for HOST_LOCK_STALE_MINUTES
 * provably belongs to a killed run and is broken by the next waiter — the
 * stale threshold can therefore sit comfortably inside the wait budget, which
 * is what lets a waiter actually recover an orphan within one wait (#0521
 * review: with a static 40-minute threshold and a 15-minute wait, the next
 * waiter always gave up before the orphan was breakable).
 *
 * The lock waits (with a clear streamed line) and exits
 * HOST_LOCK_TIMEOUT_EXIT when it runs out of patience — the runner reports
 * that as a transient "another check is running" infra failure, never as a
 * red gate.
 */
/**
 * Plain-English cause and next step for one host that failed the Test
 * connection probe (#1256). The probe's own fixed messages and ssh's stderr are
 * matched; anything unrecognised falls back to a generic line, and the raw
 * output stays under "Details" so nothing is hidden.
 */
export function describeHostProbeFailure(
  run: { code: number | null; output: string; timedOut?: boolean },
  host: { host: string; user: string },
): { cause: string; next: string } {
  const { output } = run;
  const name = host.host;
  if (run.timedOut) {
    return {
      cause: `${name} did not answer within 15 seconds.`,
      next: "Check the machine is awake and connected to Tailscale, then Test again.",
    };
  }
  // The probe's own fixed messages come first: they are printed by commands on
  // the host after ssh has logged in, so a stray "Permission denied" from a
  // remote command (e.g. an unwritable cache) must not be read as a login failure.
  if (/docker daemon not reachable/i.test(output)) {
    return {
      cause: `Docker is installed on ${name} but is not running.`,
      next: "Start Docker on that machine, then Test again.",
    };
  }
  const missingOnPath = output.match(/([\w.-]+) not found on (?:login )?PATH/);
  if (missingOnPath) {
    const tool = missingOnPath[1];
    return {
      cause:
        tool === "docker"
          ? `Docker is not installed on ${name}.`
          : `${tool} is not installed on ${name}, or is not on its login PATH.`,
      next: `Install ${tool} on that machine (or add its folder to the login PATH), then Test again.`,
    };
  }
  if (/image '.*' not found/.test(output)) {
    return {
      cause: `The runner image is not on ${name}.`,
      next: "Build the runner image on that machine, or point remoteValidation.containerImage at an image it has. Then Test again.",
    };
  }
  if (/runner image login PATH|unavailable in runner image/.test(output)) {
    return {
      cause: `The runner image on ${name} is missing a required tool.`,
      next: "Rebuild the runner image with that tool included, then Test again.",
    };
  }
  if (/is not writable/.test(output)) {
    return {
      cause: `The Bun cache on ${name} is not writable.`,
      next: "Fix the permissions on that machine's ~/.cache or free up its disk, then Test again.",
    };
  }
  if (/missing runner script/.test(output)) {
    return {
      cause: `The runner script is not installed on ${name}.`,
      next: "Run the per-host install for the runner script (docs/remote-validation.md), then Test again.",
    };
  }
  if (/outdated runner script/.test(output)) {
    return {
      cause: `The runner script on ${name} is out of date.`,
      next: "Re-run the per-host install to update the runner script, then Test again.",
    };
  }
  // ssh's own login refusal has the shape `user@host: Permission denied (publickey,…)`.
  // Anchored to that shape so remote-side "Permission denied" output is not
  // mistaken for a login failure.
  if (
    /(?:^|\n)\S+@\S+: Permission denied \((?:publickey|password|keyboard-interactive)/.test(output)
  ) {
    return {
      cause: `SSH refused the login as ${host.user}@${name}.`,
      next: `Check the SSH user for ${name} in repoos.toml, and that its public key is in that user's authorized_keys on the machine. Then Test again.`,
    };
  }
  if (/Could not resolve hostname/i.test(output)) {
    return {
      cause: `${name} is not a name this machine can resolve.`,
      next: "Check the spelling in Host pool, or use the host's 100.x.x.x Tailscale address. Then Test again.",
    };
  }
  if (
    /Connection (?:refused|timed out|closed)|timed out|No route to host|Network is unreachable|kex_exchange_identification/i.test(
      output,
    )
  ) {
    return {
      cause: `${name} did not accept an SSH connection.`,
      next: "Check the machine is on, connected to Tailscale, and running SSH. Then Test again.",
    };
  }
  if (run.code === 255) {
    return {
      cause: `SSH to ${name} failed.`,
      next: "Check the machine is on, reachable over Tailscale, and that the SSH user is right. Then Test again.",
    };
  }
  return {
    cause: `The setup check failed on ${name}.`,
    next: "Read the details below. Each line names the missing piece. Then Test again.",
  };
}

export function hostLockShell(opts: {
  slots: number;
  waitSecs: number;
  /**
   * Lock root on the host. Deliberately HOST-GLOBAL (default
   * `~/.repoos-validate-locks` — under the remote user's home like every
   * other repoos scratch path, never `/tmp`/`/var/tmp`, per the #0528/#0544
   * runner-scratch fixes), not per-repo: the cap exists because of machine
   * load, so two different repos validated on the same host share its slots —
   * one machine = one suite, whoever asked for it (#0521 review).
   *
   * KNOWN LIMIT, not fixed here (#0521 review, second round): two different
   * SSH users on the same host get separate `$HOME`s, hence separate lock
   * namespaces, so the "one machine, one shared cap" intent only holds
   * within one SSH user. Moving the lock root to a genuinely shared path
   * like `/var/tmp` would restore that, but it isn't a safe swap: unlike the
   * validate WORK dir (large, one-shot, never touched by another user),
   * this lock's stale-slot cleanup removes directories a DIFFERENT user's
   * run may have created — `/tmp`/`/var/tmp`'s sticky bit (mode 1777) blocks
   * exactly that unless the cleanup runs as that directory's owner or root.
   * Fixing this for real needs either a shared, non-sticky lock directory
   * provisioned once during host setup (owned by a group both SSH users
   * belong to) or accepting per-user caps as the documented behavior.
   * Left as a real, open limitation for a single-SSH-user host pool (the
   * only configuration this repo's own `just setup-<host>` recipes ever
   * produce) rather than guessed at here.
   */
  lockRoot?: string;
  /** Stale threshold in minutes (tests shrink this). */
  staleMinutes?: number;
  /** Heartbeat interval in seconds (tests shrink this). */
  heartbeatSecs?: number;
  /** Heartbeat tick cap (tests shrink this). */
  heartbeatTicks?: number;
  /**
   * The caller's ABSOLUTE deadline (unix epoch seconds), when it has one.
   * `waitSecs` alone is a budget computed and fixed on the LOCAL side before
   * this command is even sent over SSH — connection time then silently eats
   * into it with the remote shell none the wiser, so a slow SSH handshake
   * could let a run start well past the caller's real deadline (#0521
   * review). When set, the remote script self-clocks against its OWN
   * `date +%s` compared to this absolute value instead of counting elapsed
   * sleeps from zero, which is immune to however long it took to get here —
   * and it refuses to even attempt the FIRST acquisition once already past
   * it, rather than opportunistically grabbing a slot that happens to be
   * free the instant it starts (`waitSecs: 0` alone did not prevent that:
   * the acquire attempt ran before the wait-loop's own timeout check).
   * Absent: falls back to today's `waitSecs`-only relative counting (a
   * caller with no deadline, e.g. a standalone `repoos check`).
   */
  deadlineAtEpochSecs?: number;
  /** JSON metadata written to the slot's `.meta` file (#0705). */
  metaJson?: string;
  /** Wait-queue priority — close-out beats self-check (#0705). */
  priority?: number;
  inner: string;
}): string {
  // `~` would NOT expand inside the single-quoted LOCKROOT assignment below,
  // so the home-relative default is emitted as $HOME/… explicitly; any
  // caller-provided absolute root stays single-quoted (and quote-stripped).
  const raw = (opts.lockRoot ?? "~/.repoos-validate-locks").replace(/'/g, "");
  const lockLine = raw.startsWith("~/")
    ? `LOCKROOT="$HOME/${raw.slice(2).replace(/["\\$]/g, "")}"`
    : `LOCKROOT='${raw}'`;
  const slots = Math.max(1, Math.floor(opts.slots));
  const wait = Math.max(0, Math.floor(opts.waitSecs));
  const deadline =
    opts.deadlineAtEpochSecs !== undefined ? Math.floor(opts.deadlineAtEpochSecs) : undefined;
  // Floor of 1: `-mmin +0` would break even a fresh dir the moment it ages
  // past one truncated minute, which a live holder only notices too late.
  const stale = Math.max(1, Math.floor(opts.staleMinutes ?? HOST_LOCK_STALE_MINUTES));
  const beat = Math.max(1, Math.floor(opts.heartbeatSecs ?? HOST_LOCK_HEARTBEAT_SECS));
  const ticks = Math.max(1, Math.floor(opts.heartbeatTicks ?? HOST_LOCK_HEARTBEAT_TICKS));
  const priority = Math.max(0, Math.floor(opts.priority ?? 40));
  const metaShell = opts.metaJson ? shellQuote(opts.metaJson) : "";
  const script = [
    lockLine,
    `SLOTS=${slots}`,
    `HOSTMAX=${HOST_LOCK_MAX_SLOTS}`,
    `TIMEOUT_EXIT=${HOST_LOCK_TIMEOUT_EXIT}`,
    `WAIT=${wait}`,
    `PRIORITY=${priority}`,
    `DEADLINE=${deadline !== undefined ? deadline : ""}`,
    'WAITDIR="$LOCKROOT/wait"',
    'mkdir -p "$WAITDIR" 2>/dev/null || true',
    '_rvslot=""',
    "_rvparent=$PPID",
    '_rvcleanup() { _rc=$?; trap - EXIT; [ -n "$_rvslot" ] && { kill "$_rvhb" 2>/dev/null; rm -f "$LOCKROOT/$_rvslot/.limit" "$LOCKROOT/$_rvslot/.meta"; rmdir "$LOCKROOT/$_rvslot" 2>/dev/null; }; rm -f "$WAITDIR/$$" 2>/dev/null; exit "$_rc"; }',
    "trap _rvcleanup EXIT",
    "trap 'exit 129' HUP",
    "trap 'exit 130' INT",
    "trap 'exit 143' TERM",
    '[ "$WAIT" -gt 0 ] || [ -n "$DEADLINE" ] && {',
    metaShell
      ? `  printf '%s\\n' "$PRIORITY" > "$WAITDIR/$$" && printf '%s\\n' ${metaShell} >> "$WAITDIR/$$"`
      : `  printf '%s\\n' "$PRIORITY" > "$WAITDIR/$$"`,
    "}",
    // zsh throws "no matches found" when a glob expands to nothing (unlike bash/sh
    // which pass the literal string — caught by the `[ -d ]` guard below).
    // nullglob makes unmatched globs expand to nothing instead of erroring.
    "setopt nullglob 2>/dev/null; shopt -s nullglob 2>/dev/null; true",
    'mkdir -p "$LOCKROOT" 2>/dev/null || true',
    // Refuse to even ATTEMPT the first acquisition once already past the
    // caller's absolute deadline — self-clocked on this host's own `date`,
    // so however long SSH took to get here is already accounted for. A
    // free slot happening to be available right now must not be grabbed for
    // a caller that has already given up (#0521 review).
    '[ -n "$DEADLINE" ] && [ "$(date +%s)" -ge "$DEADLINE" ] && {',
    '  echo "[lock] the deadline had already passed before this host could attempt to acquire a slot"',
    `  exit ${HOST_LOCK_TIMEOUT_EXIT}`,
    "}",
    "_rvwaited=0",
    'while [ -z "$_rvslot" ]; do',
    // A remote shell whose ssh/session parent vanished is reparented (usually
    // to pid 1). Checking the live PPID catches that even when HUP is ignored.
    '  _rvactual_parent=$(ps -o ppid= -p "$$" 2>/dev/null | tr -d " ")',
    '  [ -n "$_rvactual_parent" ] && [ "$_rvactual_parent" = "$_rvparent" ] || { echo "[lock] parent session ended while waiting"; exit 143; }',
    '  if { [ -n "$DEADLINE" ] && [ "$(date +%s)" -ge "$DEADLINE" ]; } || { [ -z "$DEADLINE" ] && [ "$WAIT" -gt 0 ] && [ "$_rvwaited" -ge "$WAIT" ]; }; then echo "[lock] timed out after ${_rvwaited}s waiting for a free slot on this host — another repoos check is still running"; exit "$TIMEOUT_EXIT"; fi',
    "  _defer=0",
    '  if [ "$WAIT" -gt 0 ] || [ -n "$DEADLINE" ]; then',
    '  for _wf in "$WAITDIR"/*; do',
    '    [ -f "$_wf" ] || continue',
    '    _wpid=$(basename "$_wf")',
    '    [ "$_wpid" = "$$" ] && continue',
    '    case "$_wpid" in ""|*[!0-9]*) continue ;; esac',
    '    if ! kill -0 "$_wpid" 2>/dev/null; then rm -f "$_wf" 2>/dev/null || true; continue; fi',
    "    _opri=0",
    '    IFS= read -r _opri < "$_wf" || _opri=0',
    '    case "$_opri" in ""|*[!0-9]*) _opri=0 ;; esac',
    '    if [ "$_opri" -gt "$PRIORITY" ] || { [ "$_opri" -eq "$PRIORITY" ] && [ "$_wpid" -lt "$$" ]; }; then',
    "      _defer=1",
    "    fi",
    "  done",
    '  if [ "$_defer" -eq 1 ]; then',
    "    _rvsleep=5",
    '    if [ -n "$DEADLINE" ]; then _rvnow=$(date +%s); _rvleft=$((DEADLINE-_rvnow)); else _rvleft=$((WAIT-_rvwaited)); fi',
    '    [ "$_rvleft" -lt "$_rvsleep" ] && _rvsleep=$_rvleft',
    '    [ "$_rvsleep" -gt 0 ] && sleep "$_rvsleep"',
    "    _rvwaited=$((_rvwaited+_rvsleep))",
    "    continue",
    "  fi",
    "  fi",
    // Coordinate slot creation with the reaper's short host-wide lease.
    '  while ! mkdir "$LOCKROOT/.acquire-gate" 2>/dev/null; do',
    '    _rvactual_parent=$(ps -o ppid= -p "$$" 2>/dev/null | tr -d " ")',
    '    [ -n "$_rvactual_parent" ] && [ "$_rvactual_parent" = "$_rvparent" ] || exit 143',
    '    if { [ -n "$DEADLINE" ] && [ "$(date +%s)" -ge "$DEADLINE" ]; } || { [ -z "$DEADLINE" ] && [ "$_rvwaited" -ge "$WAIT" ]; }; then exit "$TIMEOUT_EXIT"; fi',
    "    sleep 1; _rvwaited=$((_rvwaited+1))",
    "  done",
    '  if [ -d "$LOCKROOT/.reaping" ]; then rmdir "$LOCKROOT/.acquire-gate" 2>/dev/null || true; sleep 1; continue; fi',
    // Host-wide cap = min(this caller's limit, every occupied slot's limit).
    // Scan all slot indices (HOSTMAX), not just 0..SLOTS-1, so a caller with
    // a lower limit cannot grab a free high index while another run holds a
    // different index (#0521 review).
    "  _rvoccupied=0",
    "  _rvcap=$SLOTS",
    '  for _rvdir in "$LOCKROOT"/[0-9]*; do',
    '    [ -d "$_rvdir" ] || continue',
    "    _rvoccupied=$((_rvoccupied+1))",
    "    _rvother=1",
    '    [ -r "$_rvdir/.limit" ] && IFS= read -r _rvother < "$_rvdir/.limit"',
    '    case "$_rvother" in ""|*[!0-9]*) _rvother=1 ;; esac',
    '    [ "$_rvother" -ge 1 ] || _rvother=1',
    '    [ "$_rvother" -lt "$_rvcap" ] && _rvcap=$_rvother',
    "  done",
    '  if [ "$_rvoccupied" -lt "$_rvcap" ]; then',
    "    _i=0",
    '    while [ "$_i" -lt "$HOSTMAX" ]; do',
    '      if mkdir "$LOCKROOT/$_i" 2>/dev/null; then',
    '        if ! printf "%s\\n" "$SLOTS" > "$LOCKROOT/$_i/.limit"; then rmdir "$LOCKROOT/$_i" 2>/dev/null; _i=$((_i+1)); continue; fi',
    "        _rvcount=0",
    "        _rvcap2=$SLOTS",
    '        for _rvdir in "$LOCKROOT"/[0-9]*; do',
    '          [ -d "$_rvdir" ] || continue',
    "          _rvcount=$((_rvcount+1))",
    "          _rvother=1",
    '          [ -r "$_rvdir/.limit" ] && IFS= read -r _rvother < "$_rvdir/.limit"',
    '          case "$_rvother" in ""|*[!0-9]*) _rvother=1 ;; esac',
    '          [ "$_rvother" -ge 1 ] || _rvother=1',
    '          [ "$_rvother" -lt "$_rvcap2" ] && _rvcap2=$_rvother',
    "        done",
    '        if [ "$_rvcount" -le "$_rvcap2" ]; then _rvslot=$_i;',
    ...(metaShell
      ? [`          printf '%s\\n' ${metaShell} > "$LOCKROOT/$_rvslot/.meta" 2>/dev/null || true`]
      : []),
    '          rm -f "$WAITDIR/$$" 2>/dev/null || true',
    "          break; fi",
    '        rm -f "$LOCKROOT/$_i/.limit"; rmdir "$LOCKROOT/$_i" 2>/dev/null',
    "      fi",
    "      _i=$((_i+1))",
    "    done",
    "  fi",
    '  rmdir "$LOCKROOT/.acquire-gate" 2>/dev/null || true',
    '  [ -n "$_rvslot" ] && break',
    // Self-clocked against the absolute deadline when there is one (immune
    // to setup delay); otherwise the original relative-elapsed counter.
    '  if { [ -n "$DEADLINE" ] && [ "$(date +%s)" -ge "$DEADLINE" ]; } || ' +
      '{ [ -z "$DEADLINE" ] && [ "$_rvwaited" -ge "$WAIT" ]; }; then',
    '    echo "[lock] timed out after ${_rvwaited}s waiting for a free slot on this host — another repoos check is still running"',
    `    exit ${HOST_LOCK_TIMEOUT_EXIT}`,
    "  fi",
    '  [ "$_rvwaited" -eq 0 ] && echo "[lock] waiting for a free slot on this host (up to ${WAIT}s)"',
    // Orphan recovery: a dir (or stray file a crashed touch once left) with no
    // heartbeat for ${stale} minutes belongs to a dead holder — break it.
    `  find "$LOCKROOT" -mindepth 1 -maxdepth 1 -type d -mmin +${stale} -exec rm -rf {} + 2>/dev/null || true`,
    `  find "$LOCKROOT" -mindepth 1 -maxdepth 1 -type f -mmin +${stale} -exec rm -f {} + 2>/dev/null || true`,
    "  _rvsleep=5",
    '  if [ -n "$DEADLINE" ]; then _rvnow=$(date +%s); _rvleft=$((DEADLINE-_rvnow)); else _rvleft=$((WAIT-_rvwaited)); fi',
    '  [ "$_rvleft" -lt "$_rvsleep" ] && _rvsleep=$_rvleft',
    '  [ "$_rvsleep" -gt 0 ] && sleep "$_rvsleep"',
    "  _rvwaited=$((_rvwaited+_rvsleep))",
    "done",
    'echo "[lock] slot $_rvslot acquired after ${_rvwaited}s"',
    // Heartbeat: refresh this slot's dir while we live, so staleness means
    // "holder died", never "holder is slow". Stops at our pid's death (a
    // waiter can then break the dir) or the tick cap (an orphaned heartbeat
    // can't outlive a normal run's whole window). The `[ -d ]` guard keeps a
    // heartbeat that lost the race with a stale-break from resurrecting the
    // dir as a plain file that would jam `mkdir` forever.
    "_rvpid=$$",
    "_rvbeat() {",
    "  _n=0",
    `  while [ "$_n" -lt ${ticks} ] && kill -0 "$_rvpid" 2>/dev/null; do`,
    `    sleep ${beat}`,
    '    [ -d "$LOCKROOT/$_rvslot" ] || break',
    '    touch "$LOCKROOT/$_rvslot" 2>/dev/null || break',
    "    _n=$((_n+1))",
    "  done",
    "}",
    // Redirect the heartbeat's own fds to /dev/null: cleanup kills the
    // subshell mid-`sleep`, and that orphaned sleep must NOT inherit the
    // command's stdout/stderr — doing so held the ssh (and test) pipe open
    // for up to a full heartbeat interval after every run.
    "_rvbeat >/dev/null 2>&1 &",
    "_rvhb=$!",
    opts.inner,
  ];
  return script.join("\n");
}

/** Quote one value for a POSIX shell word (including embedded single quotes). */
function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * Lock wait budget for a run carrying the caller's deadline — never past it
 * (#0521 spec item 5). `hostLockShell` checks its budget in 5-second steps and
 * tries the slot BEFORE checking it, so the budget is rounded down to a whole
 * number of steps: every acquisition attempt then lands at or before the
 * deadline. `0` still takes a free slot immediately; it just never sleeps (the
 * old `Math.max(10, …)` floor let a run whose caller had already given up
 * enter the lock up to 10 s late and run a full suite holding the slot).
 */
export function deadlineLockWaitSecs(deadlineAt: number, now = Date.now()): number {
  const remainSecs = Math.floor((deadlineAt - now) / 1000);
  return Math.max(0, Math.min(DEFAULT_HOST_LOCK_WAIT_SECS, 5 * Math.floor(remainSecs / 5)));
}

/** Remaining SSH budget: lock waiting gets its own allowance; run time starts at acquisition. */
export function lockAwareRemoteTimeoutRemainingMs(opts: {
  startedAt: number;
  lockAcquiredAt?: number;
  now: number;
  waitBudgetMs: number;
  runTimeoutMs: number;
}): number {
  const deadline =
    opts.lockAcquiredAt === undefined
      ? opts.startedAt + opts.waitBudgetMs + opts.runTimeoutMs
      : opts.lockAcquiredAt + opts.runTimeoutMs;
  return Math.max(0, deadline - opts.now);
}

// ── default IO implementation ────────────────────────────────────────────────

function sshArgs(host: RemoteHost): string[] {
  return sshTransferArgs(host);
}

function runLocalWithStdin(
  cmd: string,
  args: string[],
  stdin: Buffer,
  opts: { timeoutMs: number },
): Promise<RemoteExecResult> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: ["pipe", "pipe", "pipe"] });
    let output = "";
    let timedOut = false;
    let settled = false;
    const done = (code: number | null): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve({ code, output, timedOut });
    };
    child.stdout?.on("data", (b: Buffer) => {
      output += b.toString("utf8");
    });
    child.stderr?.on("data", (b: Buffer) => {
      output += b.toString("utf8");
    });
    child.on("error", (e) => {
      output += `\n[spawn error: ${(e as Error).message}]\n`;
      done(null);
    });
    child.on("close", (code) => done(code));
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, opts.timeoutMs);
    writeChildStdin(child, stdin, {
      command: cmd,
      end: true,
      onError: (e) => {
        output += `\n[stdin error: ${e.message}]\n`;
        done(null);
      },
    });
  });
}

function runLocal(
  cmd: string,
  args: string[],
  opts: {
    cwd?: string;
    timeoutMs: number;
    taskId?: string;
    onChunk?: (c: string) => void;
    registerAbort?: (abort: () => void) => void;
    lockAwareTimeout?: {
      acquiredMarker: string;
      waitBudgetMs: number;
      runTimeoutMs: number;
    };
  },
): Promise<RemoteExecResult> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd: opts.cwd, detached: process.platform !== "win32" });
    let output = "";
    let timedOut = false;
    let settled = false;
    let termination: Promise<void> | undefined;
    const startedAt = Date.now();
    let lockAcquiredAt: number | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stopProcess = (): void => {
      timedOut = true;
      if (child.pid && process.platform !== "win32") {
        termination ??= terminateProcessGroupAndWait(child.pid, {
          taskId: opts.taskId,
          graceMs: TIMEOUT_CLEANUP_GRACE_MS,
        });
      } else {
        child.kill("SIGKILL");
      }
    };
    const armTimer = (durationMs: number): void => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(stopProcess, Math.max(0, durationMs));
    };
    const armConfiguredTimer = (): void => {
      const lockAware = opts.lockAwareTimeout;
      armTimer(
        lockAware
          ? lockAwareRemoteTimeoutRemainingMs({
              startedAt,
              lockAcquiredAt,
              now: Date.now(),
              waitBudgetMs: lockAware.waitBudgetMs,
              runTimeoutMs: lockAware.runTimeoutMs,
            })
          : opts.timeoutMs,
      );
    };
    const done = (code: number | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, output, timedOut });
    };
    opts.registerAbort?.(() => {
      if (settled) return;
      if (child.pid && process.platform !== "win32") {
        termination ??= terminateProcessGroupAndWait(child.pid, { taskId: opts.taskId });
      } else {
        child.kill("SIGKILL");
      }
    });
    const onData = (b: Buffer): void => {
      const s = b.toString("utf8");
      output += s;
      const lockAware = opts.lockAwareTimeout;
      if (lockAware && lockAcquiredAt === undefined && output.includes(lockAware.acquiredMarker)) {
        lockAcquiredAt = Date.now();
        armConfiguredTimer();
      }
      opts.onChunk?.(s);
    };
    child.stdout?.on("data", onData);
    child.stderr?.on("data", onData);
    child.on("error", (e) => {
      output += `\n[could not spawn ${cmd}: ${(e as Error).message}]\n`;
      done(null);
    });
    child.on("close", (code) => {
      void (async () => {
        if (
          child.pid &&
          process.platform !== "win32" &&
          (termination || processGroupAlive(child.pid))
        ) {
          termination ??= terminateProcessGroupAndWait(child.pid, { taskId: opts.taskId });
          await termination;
        }
        done(code);
      })();
    });
    armConfiguredTimer();
  });
}

/**
 * `runRemote` with a local hard deadline (#0739). Injected test doubles may
 * ignore `timeoutMs` and never resolve; the pool still releases its slot.
 */
export async function execRemoteWithHardDeadline(
  exec: RemoteExecDeps,
  host: RemoteHost,
  command: string,
  onChunk: (c: string) => void,
  timeoutMs: number,
): Promise<RemoteExecResult> {
  const hard = new Promise<RemoteExecResult>((resolve) => {
    const t = setTimeout(() => resolve({ code: null, output: "", timedOut: true }), timeoutMs);
    t.unref?.();
  });
  return Promise.race([exec.runRemote(host, command, onChunk, timeoutMs), hard]);
}

/** How engineer self-checks scope remote vitest (#0695). */
export type RemoteChangedTestScope =
  | { scoped: false; warning?: string }
  | { scoped: true; ref: string; baseSha: string };

/**
 * Resolve `--changed` / `REPOOS_CHECK_CHANGED` for the remote runner. Uses the
 * same merge-base as `scripts/select-test-files.mjs` (HEAD vs the requested
 * ref). When the base cannot be verified, returns full-suite mode and a warning.
 */
export async function remoteChangedTestScope(
  worktreePath: string,
  changedRef?: string,
  candidateSha?: string,
): Promise<RemoteChangedTestScope> {
  const ref = changedRef?.trim();
  if (!ref) return { scoped: false };
  const verify = await runGit(worktreePath, ["rev-parse", "--verify", ref], 15_000);
  if (verify.status !== 0) {
    return {
      scoped: false,
      warning: `could not resolve changed ref "${ref}" for remote tests — running the full suite on the runner, not a scoped self-check`,
    };
  }
  let head = candidateSha?.trim();
  if (!head) {
    const headRes = await runGit(worktreePath, ["rev-parse", "HEAD"], 15_000);
    if (headRes.status !== 0) {
      return {
        scoped: false,
        warning:
          "could not resolve worktree HEAD before scoping remote tests — running the full suite on the runner",
      };
    }
    head = headRes.stdout.trim();
  }
  const mergeBase = await runGit(worktreePath, ["merge-base", head, ref], 15_000);
  const baseSha = mergeBase.stdout.trim();
  if (mergeBase.status !== 0 || !/^[0-9a-f]{40}$/.test(baseSha)) {
    return {
      scoped: false,
      warning: `could not compute merge-base between HEAD and "${ref}" for remote tests — running the full suite on the runner`,
    };
  }
  const ancestor = await runGit(
    worktreePath,
    ["merge-base", "--is-ancestor", baseSha, head],
    15_000,
  );
  if (ancestor.status !== 0) {
    return {
      scoped: false,
      warning: `changed-test base ${baseSha.slice(0, 12)} is not an ancestor of the candidate — running the full suite on the runner`,
    };
  }
  return { scoped: true, ref: baseSha, baseSha };
}

async function prepareRemoteTestBundle(
  worktreePath: string,
  changedRef: string | undefined,
  candidateSha: string,
  emit: (line: string) => void,
): Promise<{ remoteTestRef: string | null; changedBaseSha: string | null }> {
  const testScope = await remoteChangedTestScope(worktreePath, changedRef, candidateSha);
  if (!testScope.scoped && testScope.warning) {
    emit(`[remote validation] WARNING: ${testScope.warning}\n`);
  }
  if (!testScope.scoped) {
    return { remoteTestRef: null, changedBaseSha: null };
  }
  // The verified merge-base sha travels to validate.sh as $4 and is bundled as
  // `refs/repoos/scope` so a sparse checkout can still resolve `--changed`.
  return { remoteTestRef: testScope.ref, changedBaseSha: testScope.baseSha };
}

export function validateScriptArgs(
  remoteBundle: string,
  candidateSha: string,
  artifactsDir: string,
  changedRef?: string,
  mirrorPath?: string,
  browserCapture?: ValidateOptions["browserCapture"],
): string {
  const args = [remoteBundle, candidateSha, artifactsDir];
  const ref = changedRef?.trim();
  // $4 is the changed ref and $5 the mirror path. When a mirror is passed
  // without a changed ref (handoff and close-out run the full suite), $4 must
  // still be present as an empty placeholder: otherwise the mirror path lands
  // in $4, the script sees no mirror and clones the mirror-ref bundle directly
  // ("cloned an empty repository") — the 2026-10-07 regression after #0717.
  if (ref || mirrorPath) args.push(ref ? shellQuote(ref) : "''");
  // Mirror path is appended last so an older installed validate.sh (which reads
  // only $4 as the changed ref) still receives a valid positional layout.
  if (mirrorPath) args.push(remotePathShellWord(mirrorPath));
  const captureEnv = browserCapture
    ? `export REPOOS_BROWSER_CAPTURE_MODE=${shellQuote(browserCapture.operation)} ` +
      `REPOOS_BROWSER_CAPTURE_TASK=${shellQuote(browserCapture.taskId)} ` +
      `REPOOS_BROWSER_CAPTURE_BRANCH=${shellQuote(browserCapture.branch)} ` +
      (browserCapture.entry
        ? `REPOOS_BROWSER_CAPTURE_ENTRY=${shellQuote(JSON.stringify(browserCapture.entry))} `
        : "") +
      // The canonical task/config/plan travels as one JSON blob; the worker uses
      // it instead of planning from the (possibly stale) bundled branch (#0854).
      (browserCapture.canonical
        ? `REPOOS_BROWSER_CAPTURE_CANONICAL=${shellQuote(JSON.stringify(browserCapture.canonical))} `
        : "") +
      "; "
    : "";
  return `${captureEnv}${selectValidateScriptCommand()}; "$REPOOS_VALIDATE_SCRIPT" ${args.join(" ")}`;
}

/** Export remote-run context before the script selector starts a new shell statement. */
export function exportRemoteEnvironment(assignments: readonly string[], command: string): string {
  return assignments.length ? `export ${assignments.join(" ")}; ${command}` : command;
}

export function defaultRemoteExec(): RemoteExecDeps {
  return {
    async bundleRepo(cwd, outPath, opts) {
      const refs = [...(opts?.refs ?? ["HEAD"])];
      // `^<base>` prerequisites: the host already holds these commits, so only
      // the commits after them travel (#0717).
      const excludes = (opts?.excludeRefs ?? []).map((r) => `^${r}`);
      // `git bundle` does not trigger Git's automatic gc. Run its normal
      // threshold check first so repositories with accumulated loose objects
      // pack them before compression. Pass --no-prune because validation must never remove unreachable
      // objects, and --no-detach so maintenance completes before bundling.
      const count = await runLocal("git", ["count-objects", "-v"], { cwd, timeoutMs: 30_000 });
      const timeoutMs = bundleTimeoutFromCountObjects(count);
      const maintenance = await runLocal(
        "git",
        ["gc", "--auto", "--no-detach", "--quiet", "--no-prune"],
        { cwd, timeoutMs },
      );
      if (maintenance.code !== 0 || maintenance.timedOut) {
        return { ok: false, detail: maintenanceFailureDetail(maintenance, timeoutMs) };
      }
      const res = await runLocal("git", ["bundle", "create", outPath, ...refs, ...excludes], {
        cwd,
        timeoutMs,
      });
      return res.code === 0
        ? { ok: true }
        : { ok: false, detail: bundleFailureDetail(res, timeoutMs) };
    },
    async uploadFile(host, localPath, remotePath, uploadOpts) {
      const limits = uploadOpts?.limits ?? bundleUploadLimitsFromConfig(undefined);
      const res = await uploadFileOverSsh(host, localPath, remotePath, {
        limits,
        abortWhenEtaExceedsBudget: uploadOpts?.abortWhenEtaExceedsBudget ?? true,
        registerAbort: uploadOpts?.registerAbort,
        onProgress: (p) =>
          uploadOpts?.onProgress?.(
            p.bytesSent,
            p.totalBytes,
            p.rateBps,
            p.etaMs !== null ? Math.round(p.etaMs / 1000) : null,
          ),
      });
      return res.ok
        ? { ok: true, bytesSent: res.bytesSent }
        : {
            ok: false,
            detail: res.detail,
            bytesSent: res.bytesSent,
            aborted: res.aborted,
          };
    },
    async probeMirror(host, mirrorPath) {
      const res = await runLocal(
        "ssh",
        [...sshArgs(host), `${host.user}@${host.ip}`, mirrorProbeCommand(mirrorPath)],
        { timeoutMs: 20_000 },
      ).catch(() => undefined);
      if (!res || res.code !== 0) return { exists: false, refs: {} };
      return parseMirrorProbeOutput(res.output);
    },
    async downloadDir(host, remotePath, localDir) {
      mkdirSync(localDir, { recursive: true });
      await runLocal(
        "scp",
        [...sshArgs(host), "-r", `${host.user}@${host.ip}:${remotePath}`, localDir],
        { timeoutMs: 120_000 },
      ).catch(() => undefined);
    },
    async runRemote(host, command, onChunk, timeoutMs, opts) {
      return runLocal("ssh", [...sshArgs(host), `${host.user}@${host.ip}`, command], {
        timeoutMs,
        taskId: opts?.taskId,
        onChunk,
        registerAbort: opts?.registerAbort,
        lockAwareTimeout: opts?.lockAwareTimeout,
      });
    },
    probeTcp(ip, port, timeoutMs) {
      return new Promise((resolve) => {
        const socket = createConnection({ host: ip, port });
        const done = (ok: boolean): void => {
          socket.destroy();
          resolve(ok);
        };
        socket.setTimeout(timeoutMs);
        socket.once("connect", () => done(true));
        socket.once("timeout", () => done(false));
        socket.once("error", () => done(false));
      });
    },
  };
}

// ── incremental candidate upload (#0717) ─────────────────────────────────────

/** Result of bundling + uploading the candidate tree to a host. */
export type PreparedUpload =
  | {
      ok: true;
      bundlePath: string;
      bundleBytes: number;
      uploadSecs: number;
      /** True when only `<base>..HEAD` was uploaded (host held the base). */
      partial: boolean;
      baseSha: string | null;
      mirrorPath: string;
    }
  | { ok: false; stage: "bundle" | "upload"; detail: string; hostGone: boolean };

const UPLOAD_ATTEMPTS = 3;

/**
 * Periodic progress while a bundle upload is in flight (#0782). `scp` is a
 * single opaque promise — without a heartbeat the close-out card labels a
 * slow-but-moving upload "stalled · no progress" after 3 minutes. The
 * interval fires every few seconds with the known bundle size and elapsed
 * time so the caller can reset its stall timer and show the upload moving.
 */
export interface UploadProgressInfo {
  /** Total bundle size in bytes (known before the transfer starts). */
  bundleBytes: number;
  /** Bytes written to the SSH stdin stream so far (#0917). */
  bytesSent: number;
  /** Seconds since this upload attempt started. */
  elapsedSecs: number;
  /** Seconds since the upload stage began (all attempts) (#0917). */
  stageElapsedSecs: number;
  /** 1-based attempt number within the retry loop. */
  attempt: number;
  /** Display host name (#0917). */
  hostLabel?: string;
  /** Current throughput in bytes per second (#0917). */
  rateBps?: number;
  /** Estimated seconds remaining (#0917). */
  etaSecs?: number | null;
  /** True when only new commits are shipped (#0717). */
  partial?: boolean;
  /** Why a full bundle is being sent (#0917). */
  fullBundleNote?: string;
}

/** Default heartbeat cadence for a slow bundle upload (#0782). */
export const UPLOAD_PROGRESS_INTERVAL_MS = 5_000;

/**
 * One `scp` attempt with a progress heartbeat (#0782). The transfer itself
 * reports no bytes, so the heartbeat re-announces the known bundle size plus
 * elapsed time on an interval — the log line keeps the run visibly moving
 * and `onUploadProgress` lets the caller reset its stall timer.
 */
async function uploadFileWithProgress(
  exec: RemoteExecDeps,
  host: RemoteHost,
  bundlePath: string,
  remoteBundle: string,
  bundleBytes: number,
  attempt: number,
  emit: (s: string) => void,
  ctx: {
    onUploadProgress?: (info: UploadProgressInfo) => void;
    uploadProgressIntervalMs?: number;
    uploadLimits?: BundleUploadLimits;
    registerUploadAbort?: (abort: () => void) => void;
    stageStartedAt: number;
    hostLabel?: string;
    partial?: boolean;
    fullBundleNote?: string;
  },
): Promise<{ ok: boolean; detail?: string }> {
  const intervalMs =
    Number.isFinite(ctx.uploadProgressIntervalMs) && ctx.uploadProgressIntervalMs! > 0
      ? ctx.uploadProgressIntervalMs!
      : UPLOAD_PROGRESS_INTERVAL_MS;
  const startedAt = Date.now();
  let lastSent = 0;
  let lastRate = 0;
  let lastEta: number | null = null;
  const report = (force = false): void => {
    const elapsedSecs = Math.round((Date.now() - startedAt) / 1000);
    const stageElapsedSecs = Math.round((Date.now() - ctx.stageStartedAt) / 1000);
    const info: UploadProgressInfo = {
      bundleBytes,
      bytesSent: lastSent,
      elapsedSecs,
      stageElapsedSecs,
      attempt,
      hostLabel: ctx.hostLabel ?? host.ip,
      rateBps: lastRate,
      etaSecs: lastEta,
      partial: ctx.partial,
      fullBundleNote: ctx.fullBundleNote,
    };
    if (force || lastSent > 0) {
      const line = formatBundleUploadDetail({
        hostLabel: info.hostLabel ?? host.ip,
        bytesSent: info.bytesSent,
        totalBytes: bundleBytes,
        rateBps: lastRate,
        etaSecs: lastEta,
        attempt,
        stageElapsedSecs,
        partial: ctx.partial,
        fullBundleNote: ctx.fullBundleNote,
      });
      emit(`[${line}]\n`);
      ctx.onUploadProgress?.(info);
    }
  };
  const timer = setInterval(() => report(true), intervalMs);
  timer?.unref?.();
  try {
    return await exec.uploadFile(host, bundlePath, remoteBundle, {
      limits: ctx.uploadLimits,
      abortWhenEtaExceedsBudget: true,
      registerAbort: ctx.registerUploadAbort,
      onProgress: (sent, _total, rateBps, etaSecs) => {
        lastSent = sent;
        lastRate = rateBps;
        lastEta = etaSecs;
        report();
      },
    });
  } finally {
    clearInterval(timer);
  }
}

/**
 * Bundle the candidate tree and upload it to a host, transferring only commits
 * the host does not already have (#0717).
 *
 * A persistent bare mirror on the host (`~/.repoos-cache/<repo>.git`) holds the
 * last candidate it validated. When the host reports a commit the candidate
 * descends from, the bundle excludes it (`<base>..HEAD`) and is a few KB instead
 * of the full ~100 MB history. On the first run, or when the host has no mirror
 * or lacks a usable base, it falls back to the full bundle. The upload is
 * retried a few times instead of restarting the whole run.
 */
export async function prepareCandidateUpload(
  exec: RemoteExecDeps,
  opts: {
    host: RemoteHost;
    /** Local path to write the bundle to (owned by the caller's tmp dir). */
    bundlePath: string;
    /** Where the bundle lands on the host. */
    remoteBundle: string;
    worktreePath: string;
    candidateSha: string;
    changedRef?: string;
    /** The changed-ref base sha, when the run is scoped (#0695). */
    changedBaseSha?: string | null;
    mirrorPath: string;
    /** When false, ship a full `HEAD` bundle and omit the mirror arg (#0725). */
    incrementalUpload?: boolean;
    emit: (s: string) => void;
    /**
     * Heartbeat while each upload attempt is in flight (#0782) — fired every
     * `uploadProgressIntervalMs` so a slow transfer resets the close-out
     * stall timer instead of reading as a hang.
     */
    onUploadProgress?: (info: UploadProgressInfo) => void;
    /** Heartbeat cadence; defaults to {@link UPLOAD_PROGRESS_INTERVAL_MS}. */
    uploadProgressIntervalMs?: number;
    /**
     * Fired once when the bundle lands (#0782 review) — the caller clears its
     * in-stage upload detail here, so the card stops saying "uploading" the
     * moment the transfer finishes instead of lingering into the test run.
     * Not fired when the upload fails.
     */
    onUploadComplete?: () => void;
    uploadLimits?: BundleUploadLimits;
    hostLabel?: string;
    registerUploadAbort?: (abort: () => void) => void;
  },
): Promise<PreparedUpload> {
  const { host, bundlePath, remoteBundle, worktreePath, candidateSha, mirrorPath, emit } = opts;
  const incrementalUpload = opts.incrementalUpload !== false;
  const stageStartedAt = Date.now();
  const uploadCtx = (): {
    onUploadProgress?: (info: UploadProgressInfo) => void;
    uploadProgressIntervalMs?: number;
    uploadLimits?: BundleUploadLimits;
    registerUploadAbort?: (abort: () => void) => void;
    stageStartedAt: number;
    hostLabel?: string;
    partial?: boolean;
    fullBundleNote?: string;
  } => ({
    onUploadProgress: opts.onUploadProgress,
    uploadProgressIntervalMs: opts.uploadProgressIntervalMs,
    uploadLimits: opts.uploadLimits,
    registerUploadAbort: opts.registerUploadAbort,
    stageStartedAt,
    hostLabel: opts.hostLabel,
    partial: undefined,
    fullBundleNote: undefined,
  });

  if (!incrementalUpload) {
    emit(
      "[runner script is old: using full bundle; update /opt/repoos/validate.sh to enable incremental uploads]\n",
    );
    const bundle = await exec.bundleRepo(worktreePath, bundlePath, {
      refs: ["HEAD"],
      excludeRefs: [],
    });
    if (!bundle.ok) {
      return { ok: false, stage: "bundle", detail: bundle.detail ?? "unknown", hostGone: false };
    }
    let bundleBytes = 0;
    try {
      bundleBytes = statSync(bundlePath).size;
    } catch {
      /* size is observability only */
    }
    const uploadStartedAt = Date.now();
    let lastDetail = "";
    const fullNote = "full bundle (runner script legacy)";
    for (let attempt = 1; attempt <= UPLOAD_ATTEMPTS; attempt++) {
      const up = await uploadFileWithProgress(
        exec,
        host,
        bundlePath,
        remoteBundle,
        bundleBytes,
        attempt,
        emit,
        { ...uploadCtx(), fullBundleNote: fullNote },
      );
      if (up.ok) {
        const uploadSecs = Math.round((Date.now() - uploadStartedAt) / 100) / 10;
        opts.onUploadComplete?.();
        return {
          ok: true,
          bundlePath,
          bundleBytes,
          uploadSecs,
          partial: false,
          baseSha: null,
          mirrorPath: "",
        };
      }
      lastDetail = up.detail ?? "unknown";
      if (attempt < UPLOAD_ATTEMPTS) {
        emit(`[upload attempt ${attempt} failed (${lastDetail}) — retrying]\n`);
        await new Promise((r) => setTimeout(r, 1000 * attempt));
      }
    }
    return { ok: false, stage: "upload", detail: lastDetail, hostGone: true };
  }

  // 1. Ask the host what its mirror already holds (one round-trip). A failed
  //    probe, or a runner with no probe at all, is not fatal: treat it as "no
  //    mirror" and send the full bundle.
  const mirror = exec.probeMirror
    ? await exec.probeMirror(host, mirrorPath).catch(() => EMPTY_REMOTE_MIRROR)
    : EMPTY_REMOTE_MIRROR;
  const hostShas = mirror.exists ? Object.values(mirror.refs) : [];

  // 2. Pick a base the host holds that the candidate is built on. Prefer the
  //    newest such base so the bundle is smallest; never pick the candidate
  //    itself. For a scoped run the base must be a STRICT ancestor of the scope
  //    ref's tip: excluding the base also excludes the scope tip itself when
  //    they are equal, which would drop the `refs/repoos/scope` ref the runner
  //    needs to run `--changed <ref>` (validate.sh re-fetches it from the
  //    bundle). Base == scope tip is therefore not usable for a partial bundle.
  const scopeBase = opts.changedBaseSha ?? null;
  let baseSha: string | null = null;
  for (const sha of hostShas) {
    if (!sha || sha === candidateSha) continue;
    if (!(await isAncestor(worktreePath, sha, candidateSha))) continue;
    if (scopeBase) {
      if (sha === scopeBase) continue;
      if (!(await isAncestor(worktreePath, sha, scopeBase))) continue;
    }
    if (baseSha === null || (await isAncestor(worktreePath, baseSha, sha))) baseSha = sha;
  }

  // 3. Stage the refs the bundle must record, under per-run names so concurrent
  //    runs in one repo never race on a shared ref. validate.sh re-fetches them
  //    into the mirror under the stable names it knows. If the refs cannot be
  //    staged (not a git worktree, a read-only git dir, an exotic checkout) the
  //    mirror cannot be used at all — fall back to the legacy full `HEAD`
  //    bundle and tell the runner to clone it directly (`mirrorPath: ""`).
  const runTag = randomBytes(4).toString("hex");
  const candidateRef = `refs/repoos/candidate-${runTag}`;
  const staged = await updateRef(worktreePath, candidateRef, candidateSha);
  let refs: string[] = ["HEAD"];
  let excludeRefs: string[] = [];
  let effectiveMirror = "";
  if (staged) {
    refs = [candidateRef];
    effectiveMirror = mirrorPath;
    excludeRefs = baseSha ? [baseSha] : [];
    if (scopeBase) {
      const scopeRef = `refs/repoos/scope-${runTag}`;
      if (await updateRef(worktreePath, scopeRef, scopeBase)) refs.push(scopeRef);
    }
  }

  const bundle = await exec.bundleRepo(worktreePath, bundlePath, { refs, excludeRefs });
  if (!bundle.ok) {
    return { ok: false, stage: "bundle", detail: bundle.detail ?? "unknown", hostGone: false };
  }
  if (!staged) baseSha = null;
  let bundleBytes = 0;
  try {
    bundleBytes = statSync(bundlePath).size;
  } catch {
    /* size is observability only */
  }

  // 4. Upload, retrying a failed transfer instead of losing the whole run. The
  //    bundle is already local, so a retry re-sends it (a partial bundle is
  //    small; a full one is the case this feature is meant to avoid repeating).
  const uploadStartedAt = Date.now();
  let lastDetail = "";
  const fullBundleNote =
    baseSha === null
      ? mirror.exists
        ? "full bundle (no usable mirror base)"
        : "full bundle (mirror empty)"
      : undefined;
  for (let attempt = 1; attempt <= UPLOAD_ATTEMPTS; attempt++) {
    const up = await uploadFileWithProgress(
      exec,
      host,
      bundlePath,
      remoteBundle,
      bundleBytes,
      attempt,
      emit,
      {
        ...uploadCtx(),
        partial: baseSha !== null,
        fullBundleNote: fullBundleNote,
      },
    );
    if (up.ok) {
      const uploadSecs = Math.round((Date.now() - uploadStartedAt) / 100) / 10;
      opts.onUploadComplete?.();
      return {
        ok: true,
        bundlePath,
        bundleBytes,
        uploadSecs,
        partial: baseSha !== null,
        baseSha,
        mirrorPath: effectiveMirror,
      };
    }
    lastDetail = up.detail ?? "unknown";
    if (attempt < UPLOAD_ATTEMPTS) {
      emit(`[upload attempt ${attempt} failed (${lastDetail}) — retrying]\n`);
      await new Promise((r) => setTimeout(r, 1000 * attempt));
    }
  }
  return { ok: false, stage: "upload", detail: lastDetail, hostGone: true };
}

async function isAncestor(cwd: string, ancestor: string, descendant: string): Promise<boolean> {
  const res = await runGit(cwd, ["merge-base", "--is-ancestor", ancestor, descendant], 15_000);
  return res.status === 0;
}

async function updateRef(cwd: string, ref: string, sha: string): Promise<boolean> {
  const res = await runGit(cwd, ["update-ref", ref, sha], 15_000);
  return res.status === 0;
}

type SuccessfulUpload = Extract<PreparedUpload, { ok: true }>;

function logUploadedBundle(
  upload: SuccessfulUpload,
  emit: (s: string) => void,
  record?: (message: string) => void,
): void {
  emit(
    `[uploaded bundle ${formatBytes(upload.bundleBytes)}${upload.partial ? ` (only new commits since ${upload.baseSha?.slice(0, 12)})` : " (full history — host had no usable base)"} in ${upload.uploadSecs}s]\n`,
  );
  record?.(
    `uploaded bundle ${formatBytes(upload.bundleBytes)} in ${upload.uploadSecs}s${upload.partial ? " (incremental)" : " (full)"}`,
  );
}

// ── the runner ──────────────────────────────────────────────────────────────

interface HetznerCaptureControl {
  controller: AbortController;
  host?: RemoteHost;
  container: string;
  abortRun?: () => void;
  abortUpload?: () => void;
}

export class RemoteValidationRunner implements RemoteValidator {
  private readonly captureControls = new Map<string, Set<HetznerCaptureControl>>();
  private readonly liveContainerNames = new Set<string>();
  private lastReaperAt: number | undefined;
  private reaping = false;
  private backgroundReaperTimer: ReturnType<typeof setInterval> | null = null;
  /** Warm VM ssh target; set after provisioning or reuse. */
  private runnerHost: RemoteHost | null = null;

  async cancelBrowserCaptures(taskId: string): Promise<void> {
    const controls = [...(this.captureControls.get(taskId) ?? [])];
    const killFailures: string[] = [];
    await Promise.all(
      controls.map(async (control) => {
        control.abortUpload?.();
        if (!control.host) {
          // No remote container has been assigned yet; stop provisioning or
          // upload work while there is nothing to remove.
          control.controller.abort();
          control.abortRun?.();
          return;
        }
        const killRes = await execRemoteWithHardDeadline(
          this.exec,
          control.host,
          killContainerCommand(control.container),
          () => {},
          HANG_KILL_TIMEOUT_MS,
        ).catch(() => ({ code: null, output: "", timedOut: true }));
        if (killRes.timedOut || killRes.code !== 0) {
          const why = killRes.timedOut
            ? "remote kill ssh timed out"
            : tail(killRes.output, 1, 200) || `exit ${killRes.code}`;
          killFailures.push(`${control.container} on ${control.host.ip}: ${why}`);
        } else {
          control.controller.abort();
          control.abortRun?.();
        }
      }),
    );
    if (controls.length === 0) return;
    const killFailed = killFailures.length > 0;
    const message = killFailed
      ? `browser capture cancellation failed after handoff failure — ${killFailures.join("; ")}`
      : "cancelled outstanding Hetzner browser captures after handoff failure";
    appendRemoteValidationEvent(this.config.root, taskId, {
      level: "warn",
      phase: "run",
      message,
      ...(killFailed ? { infra: true } : {}),
    });
    this.logger?.integration(taskId, "warn", message, killFailed ? { transient: true } : undefined);
  }

  private readonly hetzner: HetznerClient;
  private readonly exec: RemoteExecDeps;
  private readonly timings: RunnerTimings;
  private readonly keyPath: string;
  private readonly gate: ConcurrencyGate;
  private readonly sshUser = "root";
  private state: RunnerState | null = null;
  /**
   * Server id this process adopted from the shared state file at construction,
   * i.e. a VM ANOTHER process (the server) provisioned. `dispose()` must not
   * delete it: a short-lived `repoos check` adopting the server's warm VM would
   * otherwise kill a close-out that is validating on it, or force the next one
   * to pay a fresh provisioning delay.
   */
  private adoptedServerId: number | null = null;
  /** In-flight provisioning, so concurrent validate() calls share one VM. */
  private provisioning: Promise<RemoteHost> | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  /** Per-VM cache of whether `validate.sh` supports mirror upload (#0725). */
  private readonly validateScriptMirrorByIp = new Map<string, boolean>();
  /** Per-VM cache of whether the installed script supports project commands. */
  private readonly validateScriptCommandByIp = new Map<string, boolean>();
  private lifetimeTimer: ReturnType<typeof setTimeout> | null = null;
  private activeJobs = 0;
  private readonly activeRunRegistry = new ActiveRemoteRunRegistry();

  constructor(
    private readonly config: RepoOSConfig,
    private readonly logger?: Logger,
    deps?: { hetzner?: HetznerClient; exec?: RemoteExecDeps; timings?: Partial<RunnerTimings> },
  ) {
    const token = process.env.HETZNER_API_TOKEN ?? "";
    this.hetzner = deps?.hetzner ?? createHetznerClient(token);
    this.exec = deps?.exec ?? defaultRemoteExec();
    this.timings = { ...DEFAULT_TIMINGS, ...deps?.timings };
    this.keyPath = process.env.REPOOS_REMOTE_SSH_KEY ?? "";
    this.gate = new ConcurrencyGate(remoteConcurrencyLimit(config));
    this.loadState();
    if (config.remoteValidation?.enabled) this.startBackgroundReaper();
  }

  startBackgroundReaper(): void {
    if (this.backgroundReaperTimer || this.timings.backgroundProbeIntervalMs <= 0) return;
    this.backgroundReaperTimer = setInterval(
      () => this.maybeRunReaper(),
      this.timings.backgroundProbeIntervalMs,
    );
    this.backgroundReaperTimer.unref?.();
  }

  private maybeRunReaper(): void {
    const host = this.runnerHost;
    if (!host || this.reaping || !containerReaperDue(this.lastReaperAt, Date.now())) {
      return;
    }
    this.lastReaperAt = Date.now();
    this.reaping = true;
    void runValidationContainerReaper(this.exec, host, {
      liveContainerNames: this.liveContainerNames,
      logger: this.logger,
      hostLabel: host.ip,
      root: this.config.root,
    })
      .catch(() => {
        this.logger?.system(
          "info",
          `container reaper on Hetzner runner ${host.ip} failed or timed out`,
        );
      })
      .finally(() => {
        this.reaping = false;
      });
  }

  logPath(taskId: string): string {
    return join(this.config.root, ".repoos", "logs", "remote-validation", `${taskId}.log`);
  }

  /** Structured events for the Debug tab (#0568). */
  remoteEvents(taskId: string): RemoteValidationEvent[] {
    return readRemoteValidationEvents(this.config.root, taskId);
  }

  private stateFile(): string {
    return join(this.config.root, ".repoos", "remote-runner.json");
  }

  private loadState(): void {
    try {
      const raw = readFileSync(this.stateFile(), "utf8");
      const parsed = JSON.parse(raw) as RunnerState;
      if (parsed && typeof parsed.serverId === "number") {
        this.state = parsed;
        this.adoptedServerId = parsed.serverId;
      }
    } catch {
      this.state = null;
    }
  }

  private saveState(): void {
    try {
      mkdirSync(join(this.config.root, ".repoos"), { recursive: true });
      if (this.state) writeFileSync(this.stateFile(), JSON.stringify(this.state, null, 2));
      else if (existsSync(this.stateFile())) rmSync(this.stateFile(), { force: true });
    } catch {
      /* state file is a convenience, not a source of truth */
    }
  }

  private appendLog(taskId: string, text: string): void {
    try {
      const p = this.logPath(taskId);
      mkdirSync(join(this.config.root, ".repoos", "logs", "remote-validation"), {
        recursive: true,
      });
      appendFileSync(p, redactSecrets(text));
    } catch {
      /* best effort */
    }
  }

  private maxLifetimeMs(): number {
    return (this.config.remoteValidation?.maxServerLifetimeMinutes ?? 120) * 60_000;
  }

  private idleMs(): number {
    return (this.config.remoteValidation?.idleShutdownMinutes ?? 8) * 60_000;
  }

  /** Infra failure → transient CheckSummary the caller can retry or fall back on. */
  private infraFail(detail: string, ctx: RemoteEventContext = {}): CheckSummary {
    this.logger?.system("warn", `remote validation unavailable: ${detail}`);
    this.record(ctx, {
      level: "warn",
      phase: ctx.phase ?? "result",
      message: `remote validation unavailable: ${detail}`,
      infra: true,
    });
    return {
      ok: false,
      stage: "check",
      transient: true,
      infraFailure: true,
      detail: `remote validation unavailable: ${detail}`,
    };
  }

  /**
   * Configuration/routing failure → NON-retryable CheckSummary (#0521 review):
   * no host provides a capability this job needs. Retrying without a config
   * change cannot succeed, and letting `fallbackToLocal` swallow it would run
   * e.g. macOS-bound work on the wrong machine instead of failing clearly.
   */
  private configFail(detail: string, ctx: RemoteEventContext = {}): CheckSummary {
    this.logger?.system("error", `remote validation cannot run: ${detail}`);
    this.record(ctx, {
      level: "error",
      phase: ctx.phase ?? "dispatch",
      message: `remote validation cannot run: ${detail}`,
      infra: false,
      configError: true,
    });
    return {
      ok: false,
      stage: "check",
      transient: false,
      configError: true,
      detail: `remote validation cannot run: ${detail}`,
    };
  }

  /** Append a structured event when a task id is known (best-effort). */
  private record(ctx: RemoteEventContext, event: Omit<RemoteValidationEvent, "at">): void {
    if (!ctx.taskId) return;
    appendRemoteValidationEvent(this.config.root, ctx.taskId, {
      ...event,
      host: event.host ?? ctx.host,
      exitCode: event.exitCode ?? ctx.exitCode,
    });
  }

  /** In-flight runs with stage metadata, for the slow-run detector (#0720). */
  activeRemoteRuns(): ActiveRemoteRunInfo[] {
    return this.activeRunRegistry.list();
  }

  /**
   * The Hetzner runner is one shared gate with no host pool, so no run is ever
   * queued behind a host slot — an in-process concurrency wait is not a
   * per-host queue and has no position to report (#0897).
   */
  queueStatus(): RemoteQueuedRunInfo[] {
    return [];
  }

  /** Live run detail for the task drawer — phases work without a host pool (#0897). */
  taskActivity(taskId: string): RemoteTaskActivity | null {
    return taskActivityFromRegistry(this.activeRunRegistry, taskId);
  }

  private setActiveRunStage(info: ActiveRemoteRunInfo | null, taskId: string): void {
    this.activeRunRegistry.set(info, taskId);
  }

  private async probeValidateScriptFeatures(
    host: RemoteHost,
  ): Promise<{ mirror: boolean; command: boolean }> {
    const cmd =
      `${selectValidateScriptCommand()}; ` +
      `(grep -q MIRROR "$REPOOS_VALIDATE_SCRIPT" && echo ${RUNNER_SCRIPT_MIRROR_TOKEN}=1 || echo ${RUNNER_SCRIPT_MIRROR_TOKEN}=0); ` +
      `(grep -qF '${RUNNER_SCRIPT_COMMAND_TOKEN}' "$REPOOS_VALIDATE_SCRIPT" && echo ${RUNNER_SCRIPT_COMMAND_TOKEN}=1 || echo ${RUNNER_SCRIPT_COMMAND_TOKEN}=0)`;
    const res = await this.exec.runRemote(host, cmd, () => {}, this.timings.probeTimeoutMs);
    return {
      mirror: parseValidateScriptMirrorSupport(res.output),
      command: parseValidateScriptCommandSupport(res.output),
    };
  }

  async validate(opts: ValidateOptions): Promise<CheckSummary> {
    if (!opts.browserCapture) return this.validateWithCaptureControl(opts);
    const control: HetznerCaptureControl = {
      controller: new AbortController(),
      container: validateContainerName(
        remoteRunPaths(opts.taskId).artifacts.split("/").pop() ?? opts.taskId,
      ),
    };
    const controls = this.captureControls.get(opts.taskId) ?? new Set<HetznerCaptureControl>();
    controls.add(control);
    this.captureControls.set(opts.taskId, controls);
    this.liveContainerNames.add(control.container);
    try {
      return await this.validateWithCaptureControl(opts, control);
    } finally {
      this.liveContainerNames.delete(control.container);
      controls.delete(control);
      if (controls.size === 0 && this.captureControls.get(opts.taskId) === controls)
        this.captureControls.delete(opts.taskId);
    }
  }

  private async validateWithCaptureControl(
    opts: ValidateOptions,
    control?: HetznerCaptureControl,
  ): Promise<CheckSummary> {
    const cancelled = (): CheckSummary => ({
      ...this.infraFail("browser capture cancelled after handoff failure", {
        taskId: opts.taskId,
        phase: "dispatch",
      }),
      cancelled: true,
    });
    // Routing (#0521): the Hetzner runner is always one Linux/docker VM. A job
    // requiring anything else must fail here, clearly, not run in the wrong OS
    // — and as a CONFIG error, never as transient infra a caller could retry
    // away or paper over with `fallbackToLocal`.
    const unmet = (opts.capabilities ?? [])
      .map((c) => c.trim())
      .filter((c) => c && c.toLowerCase() !== "linux");
    if (unmet.length > 0) {
      return this.configFail(
        `the Hetzner runner provides only "linux" — cannot satisfy ${unmet.join(", ")}; ` +
          "configure a [[remoteValidation.tailscaleHosts]] host that provides it (docs/remote-validation.md)",
        { taskId: opts.taskId },
      );
    }
    // Queue deadline (#0521 spec item 5): a run still queued when its caller
    // gives up is cancelled and never holds a slot — the same promise the
    // Tailscale pool's queue timer makes (this path used to ignore
    // `deadlineAt` entirely, so a queued Hetzner run could outlive the
    // handoff's 10-minute deadline).
    let release: () => void;
    const startedAt = Date.now();
    try {
      release = await this.gate.acquire(
        (ahead) => {
          const note =
            `[queued behind ${ahead} other remote run(s) — remoteValidation.maxConcurrent = ` +
            `${this.gate.limit}; starts when a slot frees]\n`;
          this.appendLog(opts.taskId, note);
          opts.onChunk?.(note);
          appendRemoteValidationEvent(this.config.root, opts.taskId, {
            level: "info",
            phase: "queued",
            message: note.trim(),
          });
        },
        { deadlineAt: opts.deadlineAt, signal: control?.controller.signal },
      );
    } catch (e) {
      if (control?.controller.signal.aborted) return cancelled();
      const detail = e instanceof QueueDeadlineError ? e.message : `remote slot wait failed: ${e}`;
      const note = `[remote validation not started: ${detail}]\n`;
      this.appendLog(opts.taskId, note);
      opts.onChunk?.(note);
      recordRemoteRunHistory(
        this.config,
        opts,
        startedAt,
        null,
        e instanceof QueueDeadlineError ? "cancelled" : "fail",
        detail,
      );
      return this.infraFail(detail, { taskId: opts.taskId, phase: "dispatch" });
    }
    // Which machine ends up running the suite is known only after provisioning
    // inside runValidation — captured here so the history row can name it.
    const runMeta: { machine: string | null; remoteTestRef: string | null } = {
      machine: null,
      remoteTestRef: null,
    };
    try {
      if (control?.controller.signal.aborted) return cancelled();
      // Dispatch can hand over a free slot in the same tick the deadline
      // passes — cancel here rather than start a suite nobody waits for.
      if (opts.deadlineAt !== undefined && Date.now() >= opts.deadlineAt) {
        recordRemoteRunHistory(
          this.config,
          opts,
          startedAt,
          null,
          "cancelled",
          "the caller's deadline passed before the run could start on the Hetzner runner",
        );
        return this.infraFail(
          "the caller's deadline passed before the run could start on the Hetzner runner — " +
            "the run was cancelled (retry once a slot is free)",
          { taskId: opts.taskId, phase: "dispatch" },
        );
      }
      const summary = await this.runValidation(opts, remoteRunPaths(opts.taskId), runMeta, control);
      if (control?.controller.signal.aborted) return cancelled();
      recordRemoteRunHistory(
        this.config,
        opts,
        startedAt,
        runMeta.machine,
        classifyRunOutcome(summary),
        summary.detail,
        summary,
      );
      return summary;
    } finally {
      release();
    }
  }

  private async runValidation(
    opts: ValidateOptions,
    paths: RemoteRunPaths,
    /** Set once a runner VM is actually chosen — the history row's machine (#0564). */
    runMeta: { machine: string | null; remoteTestRef?: string | null },
    control?: HetznerCaptureControl,
  ): Promise<CheckSummary> {
    const rv = this.config.remoteValidation ?? {};
    const dispatch = { taskId: opts.taskId, phase: "dispatch" as const };
    let remoteTestRef: string | null = null;
    const fileTimingCollector = new TestFileTimingCollector();
    const caseTimingCollector = new TestCaseTimingCollector();
    const withScope = (summary: CheckSummary): CheckSummary => ({
      ...summary,
      ...(fileTimingCollector.values().length
        ? { testFileTimings: fileTimingCollector.values() }
        : {}),
      ...(caseTimingCollector.values().length
        ? { testCaseTimings: caseTimingCollector.values() }
        : {}),
      ...(remoteTestRef != null ? { remoteTestScopeRef: remoteTestRef } : {}),
    });
    if (!rv.enabled) return withScope(this.infraFail("remote validation is disabled", dispatch));
    if (!process.env.HETZNER_API_TOKEN)
      return withScope(this.infraFail("HETZNER_API_TOKEN is not set", dispatch));
    if (!this.keyPath || !existsSync(this.keyPath)) {
      return withScope(
        this.infraFail("REPOOS_REMOTE_SSH_KEY is not set or the key file is missing", dispatch),
      );
    }
    if (!rv.snapshotId)
      return withScope(this.infraFail("remoteValidation.snapshotId is not configured", dispatch));
    if (!rv.sshKeyName)
      return withScope(this.infraFail("remoteValidation.sshKeyName is not configured", dispatch));

    this.activeJobs++;
    this.clearIdleTimer();
    const startedAt = Date.now();
    const validateReapSeen = new Set<string>();
    let validateStreamBuf = "";
    const emitHost = { ip: "" };
    const emit = (s: string): void => {
      this.activeRunRegistry.touch(opts.taskId);
      pushTimingOutputChunk(s, fileTimingCollector, caseTimingCollector);
      validateStreamBuf += s;
      const testProgress = parseTestProgress(validateStreamBuf);
      if (testProgress)
        this.activeRunRegistry.setTestProgress(opts.taskId, testProgress.done, testProgress.total);
      recordValidateStartupReapedCaptures(this.config.root, validateStreamBuf, validateReapSeen, {
        host: emitHost.ip || undefined,
        defaultTaskId: opts.taskId,
        logger: this.logger,
      });
      this.appendLog(opts.taskId, s);
      opts.onChunk?.(s);
    };
    emit(`\n── remote validation for #${opts.taskId} @ ${opts.candidateSha.slice(0, 12)} ──\n`);

    let tmp: string | null = null;
    try {
      const host = await this.ensureRunner();
      this.runnerHost = host;
      runMeta.machine = host.ip;
      emitHost.ip = host.ip;
      if (control) control.host = host;
      emit(`[runner ${host.ip} ready in ${Math.round((Date.now() - startedAt) / 1000)}s]\n`);
      this.record(
        { taskId: opts.taskId, host: host.ip, phase: "run" },
        { level: "info", phase: "run", message: `runner ${host.ip} ready` },
      );

      const runScope = opts.changedRef ? `changed:${opts.changedRef}` : "full";
      const runStartedIso = new Date(startedAt).toISOString();
      this.setActiveRunStage(
        {
          taskId: opts.taskId,
          host: host.ip,
          phase: opts.phase ?? "pre-review",
          scope: runScope,
          startedAt: runStartedIso,
          stage: "bundle",
          uploadBytes: null,
          uploadSeconds: null,
          kind: opts.kind ?? remoteRunKindForPhase(opts.phase),
        },
        opts.taskId,
      );

      // 1. bundle the candidate tree + 2. upload it, transferring only commits
      //    the host does not already have (#0717).
      tmp = mkdtempSync(join(tmpdir(), "repoos-rvr-"));
      const bundlePath = join(tmp, "candidate.bundle");
      const prepared = await prepareRemoteTestBundle(
        opts.worktreePath,
        opts.changedRef,
        opts.candidateSha,
        emit,
      );
      remoteTestRef = prepared.remoteTestRef;
      runMeta.remoteTestRef = remoteTestRef;
      const remoteBundle = paths.bundle;
      this.setActiveRunStage(
        {
          taskId: opts.taskId,
          host: host.ip,
          phase: opts.phase ?? "pre-review",
          scope: runScope,
          startedAt: runStartedIso,
          stage: "upload",
          uploadBytes: null,
          uploadSeconds: null,
        },
        opts.taskId,
      );
      let incrementalUpload = this.validateScriptMirrorByIp.get(host.ip);
      let scriptSupportsCommand = this.validateScriptCommandByIp.get(host.ip);
      if (incrementalUpload === undefined || (rv.command && scriptSupportsCommand === undefined)) {
        const features = await this.probeValidateScriptFeatures(host);
        if (incrementalUpload === undefined) {
          incrementalUpload = features.mirror;
          this.validateScriptMirrorByIp.set(host.ip, incrementalUpload);
        }
        if (scriptSupportsCommand === undefined) {
          scriptSupportsCommand = features.command;
          this.validateScriptCommandByIp.set(host.ip, scriptSupportsCommand);
        }
      }
      if (rv.command && !scriptSupportsCommand) {
        const detail =
          `installed runner script on ${host.ip} does not support remoteValidation.command; update it with ` +
          validateScriptInstallCommand(this.sshUser, host.ip, "docker");
        return withScope(this.infraFail(detail, { taskId: opts.taskId, host: host.ip }));
      }
      let upload: SuccessfulUpload | null = null;
      let run: RemoteExecResult | null = null;
      for (let transportAttempt = 0; transportAttempt < 2; transportAttempt++) {
        const preparedUpload = await prepareCandidateUpload(this.exec, {
          host,
          bundlePath,
          remoteBundle,
          worktreePath: opts.worktreePath,
          candidateSha: opts.candidateSha,
          changedRef: opts.changedRef,
          changedBaseSha: prepared.changedBaseSha,
          mirrorPath: remoteMirrorPath(this.config.root),
          incrementalUpload,
          emit,
          ...(control
            ? {
                registerUploadAbort: (abort: () => void) => {
                  control.abortUpload = abort;
                  if (control.controller.signal.aborted) abort();
                },
              }
            : {}),
          ...(opts.onUploadProgress ? { onUploadProgress: opts.onUploadProgress } : {}),
          ...(opts.uploadProgressIntervalMs !== undefined
            ? { uploadProgressIntervalMs: opts.uploadProgressIntervalMs }
            : {}),
          ...(opts.onUploadComplete ? { onUploadComplete: opts.onUploadComplete } : {}),
        });
        if (!preparedUpload.ok) {
          const what =
            preparedUpload.stage === "bundle"
              ? `git bundle failed: ${preparedUpload.detail}`
              : `upload of candidate bundle failed: ${preparedUpload.detail}`;
          return withScope(this.infraFail(what, { taskId: opts.taskId, host: host.ip }));
        }
        upload = preparedUpload;
        logUploadedBundle(upload, emit, (message) =>
          this.record(
            { taskId: opts.taskId, host: host.ip, phase: "run" },
            { level: "info", phase: "run", message },
          ),
        );
        const uploadSeconds = Math.round(upload.uploadSecs);
        this.setActiveRunStage(
          {
            taskId: opts.taskId,
            host: host.ip,
            phase: opts.phase ?? "pre-review",
            scope: runScope,
            startedAt: runStartedIso,
            stage: "run",
            uploadBytes: upload.bundleBytes,
            uploadSeconds,
          },
          opts.taskId,
        );

        if (control?.controller.signal.aborted)
          return withScope({
            ...this.infraFail("browser capture cancelled after handoff failure", {
              taskId: opts.taskId,
            }),
            cancelled: true,
          });

        // Provisioning + bundling can outlast the caller's deadline (#0521 spec
        // item 5) — never start a suite for a caller that already gave up.
        if (opts.deadlineAt !== undefined && Date.now() >= opts.deadlineAt) {
          return withScope({
            ...this.infraFail(
              `the caller's deadline passed before the run could start on ${host.ip} — the run was cancelled`,
              { taskId: opts.taskId, host: host.ip, phase: "dispatch" },
            ),
            cancelled: true,
          });
        }

        const changedNote = remoteTestRef ? ` (tests scoped to changed vs ${remoteTestRef})` : "";
        emit(`[running build + test on ${host.ip}${changedNote}]\n`);
        this.record(
          { taskId: opts.taskId, host: host.ip, phase: "run" },
          {
            level: "info",
            phase: "run",
            message: `running build + test on ${host.ip}${changedNote}`,
          },
        );
        const commandEnv = [
          ...(rv.command ? [`REPOOS_VALIDATION_COMMAND=${shellQuote(rv.command)}`] : []),
          ...(control ? [`REPOOS_CONTAINER=${shellQuote(control.container)}`] : []),
        ];
        const cmd = exportRemoteEnvironment(
          commandEnv,
          validateScriptArgs(
            remoteBundle,
            opts.candidateSha,
            paths.artifacts,
            remoteTestRef ?? undefined,
            upload.mirrorPath || undefined,
            opts.browserCapture,
          ),
        );
        if (opts.browserCapture && control) {
          const signal = control.controller.signal;
          const containerName = control.container;
          let streamBuf = "";
          const emitStream = (s: string): void => {
            streamBuf += s;
            emit(s);
          };
          const cancelledRun = new Promise<RemoteExecResult>((resolve) => {
            const finish = (): void => resolve({ code: null, output: streamBuf, timedOut: false });
            if (signal.aborted) finish();
            else signal.addEventListener("abort", finish, { once: true });
          });
          let captureCollected = false;
          let captureResolve: ((result: RemoteExecResult) => void) | undefined;
          const captureFinished = new Promise<RemoteExecResult>((resolve) => {
            captureResolve = resolve;
          });
          const capturePoll = scheduleBrowserCaptureResultPoll(this.exec, {
            host,
            paths,
            containerName,
            pollIntervalMs: this.timings.capturePollIntervalMs,
            getStreamOutput: () => streamBuf,
            captureFinishedResolve: (result) => captureResolve?.(result),
            abortMainRemote: () => control.abortRun?.(),
            onForceCollected: (message) => {
              captureCollected = true;
              emit(`\n[${message}]\n`);
              this.record(
                { taskId: opts.taskId, host: host.ip, phase: "run" },
                { level: "info", phase: "run", message, host: host.ip },
              );
            },
          });
          try {
            run = await Promise.race([
              captureFinished,
              this.exec.runRemote(host, cmd, emitStream, this.timings.remoteRunTimeoutMs, {
                taskId: opts.taskId,
                registerAbort: (abort) => {
                  control.abortRun = abort;
                  if (signal.aborted) abort();
                },
              }),
              cancelledRun,
            ]);
          } finally {
            await capturePoll.stop();
            if (captureCollected) run = { code: 0, output: streamBuf, timedOut: false };
          }
          if (signal.aborted)
            return withScope({
              ...this.infraFail("browser capture cancelled after handoff failure", {
                taskId: opts.taskId,
              }),
              cancelled: true,
            });
        } else {
          run = await this.exec.runRemote(host, cmd, emit, this.timings.remoteRunTimeoutMs);
        }
        if (
          incrementalUpload &&
          transportAttempt === 0 &&
          isRunnerBundleTransportMismatch(run.output, run.code)
        ) {
          this.validateScriptMirrorByIp.set(host.ip, false);
          incrementalUpload = false;
          emit("[bundle transport mismatch — retrying once with full HEAD bundle for this host]\n");
          continue;
        }
        break;
      }
      if (!upload || !run) {
        return withScope(
          this.infraFail("remote validation did not start", { taskId: opts.taskId, host: host.ip }),
        );
      }

      // 4. pull artifacts (best effort)
      await this.exec.downloadDir(
        host,
        `${paths.artifacts}/*`,
        join(this.config.root, ".repoos", "logs", "remote-validation", opts.taskId),
      );

      const elapsed = Math.round((Date.now() - startedAt) / 1000);
      if (run.timedOut) {
        emit(
          `\n[remote run SIGKILLed after ${Math.round(this.timings.remoteRunTimeoutMs / 60000)}m]\n`,
        );
        this.logger?.integration(
          opts.taskId,
          "warn",
          `remote validation timed out after ${elapsed}s`,
        );
        const detail = `remote validation timed out after ${elapsed}s (the runner VM may be overloaded) — retrying resumes from the check step`;
        this.record(
          { taskId: opts.taskId, host: host.ip, phase: "result" },
          {
            level: "warn",
            phase: "result",
            message: detail,
            host: host.ip,
            exitCode: null,
            infra: true,
          },
        );
        return withScope({
          ok: false,
          stage: "check",
          transient: true,
          infraFailure: true,
          exitCode: null,
          output: tail(run.output, 40, 4000),
          detail,
        });
      }
      if (run.code === 0) {
        emit(`\n[remote validation PASSED in ${elapsed}s]\n`);
        this.logger?.integration(opts.taskId, "info", `remote validation passed in ${elapsed}s`);
        this.record(
          { taskId: opts.taskId, host: host.ip, phase: "result" },
          {
            level: "info",
            phase: "result",
            message: `remote validation passed in ${elapsed}s on ${host.ip}`,
            host: host.ip,
            exitCode: 0,
          },
        );
        return withScope({ ok: true, stage: "check" });
      }

      const { summary, classification } = summaryForRemoteExecFailure(run, host.ip);
      emit(
        `\n[remote validation FAILED (${classification.kind}, exit ${run.code}) in ${elapsed}s]\n`,
      );
      this.logger?.integration(opts.taskId, "warn", summary.detail ?? "remote validation failed", {
        transient: summary.transient,
      });
      this.record(
        { taskId: opts.taskId, host: host.ip, phase: "result" },
        {
          level: summary.transient ? "warn" : "error",
          phase: "result",
          message: summary.detail ?? `remote validation failed (exit ${run.code}) on ${host.ip}`,
          host: host.ip,
          exitCode: run.code,
          infra: !!summary.infraFailure,
        },
      );
      return withScope(summary);
    } catch (e) {
      return withScope(this.infraFail((e as Error).message, { taskId: opts.taskId }));
    } finally {
      if (tmp) rmSync(tmp, { recursive: true, force: true });
      this.setActiveRunStage(null, opts.taskId);
      this.activeJobs = Math.max(0, this.activeJobs - 1);
      if (this.activeJobs === 0) this.armIdleTimer();
    }
  }

  // ── VM lifecycle ──────────────────────────────────────────────────────────

  /** Reuse a warm VM, or provision one. Serialised: never creates two. */
  private async ensureRunner(): Promise<RemoteHost> {
    if (this.provisioning) return this.provisioning;
    this.provisioning = this.doEnsureRunner().finally(() => {
      this.provisioning = null;
    });
    return this.provisioning;
  }

  private async doEnsureRunner(): Promise<RemoteHost> {
    const rv = this.config.remoteValidation ?? {};

    // Warm reuse: tracked server still running and within its lifetime cap.
    if (this.state) {
      const ageMs = Date.now() - new Date(this.state.createdAt).getTime();
      if (ageMs < this.maxLifetimeMs()) {
        const existing = await this.hetzner.getServer(this.state.serverId).catch(() => null);
        if (existing && existing.status === "running" && existing.ipv4) {
          return { ip: existing.ipv4, user: this.sshUser, keyPath: this.keyPath };
        }
      }
      // Stale/gone/expired — drop it and clean up below.
      await this.hetzner.deleteServer(this.state.serverId).catch(() => undefined);
      this.state = null;
      this.saveState();
    }

    // Single-server invariant: delete any other labelled server before creating.
    await this.deleteLeaked();

    const name = `repoos-ci-${Date.now().toString(36)}`;
    this.logger?.system("info", `provisioning remote validation runner (${rv.serverType})`);
    const server = await this.hetzner.createServer({
      name,
      serverType: rv.serverType ?? "cpx41",
      location: rv.location ?? "hil",
      image: String(rv.snapshotId),
      sshKeyNames: [String(rv.sshKeyName)],
      labels: { [RUNNER_LABEL_KEY]: "1" },
    });

    const ip = await this.waitForRunning(server);
    this.state = { serverId: server.id, ip, createdAt: new Date().toISOString() };
    this.saveState();
    this.armLifetimeTimer();

    const reachable = await this.waitForSsh(ip);
    if (!reachable) {
      await this.hetzner.deleteServer(server.id).catch(() => undefined);
      this.state = null;
      this.saveState();
      if (this.lifetimeTimer) clearTimeout(this.lifetimeTimer);
      throw new Error(
        `runner ${ip} never accepted SSH within ${this.timings.sshWaitTimeoutMs / 1000}s`,
      );
    }
    return { ip, user: this.sshUser, keyPath: this.keyPath };
  }

  private async waitForRunning(server: HetznerServer): Promise<string> {
    const deadline = Date.now() + this.timings.provisionTimeoutMs;
    let current = server;
    while (Date.now() < deadline) {
      if (current.status === "running" && current.ipv4) return current.ipv4;
      await new Promise((r) => setTimeout(r, this.timings.provisionPollMs));
      const next = await this.hetzner.getServer(server.id);
      if (!next) throw new Error(`runner ${server.id} vanished during provisioning`);
      current = next;
    }
    // Give up: delete the half-born server so it never leaks.
    await this.hetzner.deleteServer(server.id).catch(() => undefined);
    this.state = null;
    this.saveState();
    throw new Error(
      `runner ${server.id} did not reach "running" within ${this.timings.provisionTimeoutMs / 1000}s`,
    );
  }

  private async waitForSsh(ip: string): Promise<boolean> {
    const deadline = Date.now() + this.timings.sshWaitTimeoutMs;
    while (Date.now() < deadline) {
      if (await this.exec.probeTcp(ip, SSH_PORT, 5_000)) return true;
      await new Promise((r) => setTimeout(r, this.timings.sshProbeIntervalMs));
    }
    return false;
  }

  /** Delete every labelled runner VM except the one we currently track. */
  private async deleteLeaked(): Promise<void> {
    let servers: HetznerServer[];
    try {
      servers = await this.hetzner.listServers(RUNNER_LABEL_SELECTOR);
    } catch {
      return; // API list failed — nothing safe to do here
    }
    for (const s of servers) {
      if (this.state && s.id === this.state.serverId) continue;
      await this.hetzner.deleteServer(s.id).catch(() => undefined);
      this.logger?.system("info", `deleted leaked remote validation runner ${s.id} (${s.name})`);
    }
  }

  async reconcile(): Promise<void> {
    // Called at boot: nothing is validating, so every labelled server is a leak.
    this.state = null;
    let servers: HetznerServer[];
    try {
      servers = await this.hetzner.listServers(RUNNER_LABEL_SELECTOR);
    } catch (e) {
      this.logger?.system("warn", `remote runner reconcile skipped: ${(e as Error).message}`);
      return;
    }
    for (const s of servers) {
      await this.hetzner.deleteServer(s.id).catch(() => undefined);
      this.logger?.system(
        "info",
        `reconcile: deleted stray remote validation runner ${s.id} (${s.name})`,
      );
    }
    this.saveState();
  }

  async dispose(): Promise<void> {
    if (this.backgroundReaperTimer) {
      clearInterval(this.backgroundReaperTimer);
      this.backgroundReaperTimer = null;
    }
    this.clearIdleTimer();
    if (this.lifetimeTimer) clearTimeout(this.lifetimeTimer);
    // An adopted VM belongs to whoever provisioned it; only clear our timers.
    if (this.state && this.state.serverId === this.adoptedServerId) return;
    if (this.state) {
      await this.hetzner.deleteServer(this.state.serverId).catch(() => undefined);
      this.state = null;
      this.saveState();
    }
  }

  private armIdleTimer(): void {
    this.clearIdleTimer();
    if (!this.state) return;
    this.idleTimer = setTimeout(() => {
      void this.teardown("idle");
    }, this.idleMs());
    this.idleTimer.unref?.();
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private armLifetimeTimer(): void {
    if (this.lifetimeTimer) clearTimeout(this.lifetimeTimer);
    this.lifetimeTimer = setTimeout(() => {
      void this.teardown("lifetime cap");
    }, this.maxLifetimeMs());
    this.lifetimeTimer.unref?.();
  }

  private async teardown(why: string): Promise<void> {
    if (!this.state) return;
    if (why === "idle" && this.activeJobs > 0) {
      this.armIdleTimer();
      return;
    }
    const id = this.state.serverId;
    this.state = null;
    this.saveState();
    this.clearIdleTimer();
    if (this.lifetimeTimer) clearTimeout(this.lifetimeTimer);
    await this.hetzner.deleteServer(id).catch(() => undefined);
    this.logger?.system("info", `remote validation runner ${id} deleted (${why})`);
  }
}

// ── Tailscale runner ─────────────────────────────────────────────────────────

/** No configured host provides a required capability (or none are configured). */
export class NoEligibleHostError extends Error {}
/** Every eligible host failed its prerequisite/reachability probe. */
export class HostsUnavailableError extends Error {}

/** A leased host slot: release() hands it to the next compatible waiter. */
export interface HostSlot {
  host: RemoteValidationHost;
  ssh: RemoteHost;
  /** Effective per-host cap in THIS process (the host lock enforces it across processes). */
  limit: number;
  release(): void;
  /**
   * Register this run's container name once it is known (#0729), so the pool's
   * status and the CTO `kill-hung-validation` action can name exactly this
   * run's container. Optional so a test double/older caller stays valid.
   */
  setContainer?(name: string): void;
  /** Remember bundle/artifacts paths for post-kill cleanup (#0739). */
  setRunPaths?(paths: RemoteRunPaths): void;
}

interface PoolHostState {
  spec: RemoteValidationHost;
  ssh: RemoteHost;
  limit: number;
  active: number;
  /** Runs in flight right now, oldest first (#0564) — task id + start time. */
  activeRuns: ActiveRemoteRun[];
  /** Container names owned by this process, updated at run start and release. */
  liveContainerNames: Set<string>;
  /** Dropped from config; kept only until in-flight slots release. */
  removed?: boolean;
  probed: boolean;
  healthy: boolean;
  detail?: string;
  /** Earliest time a probe retry may run. */
  retryAt: number;
  /** Consecutive probe failures, capped so retries can't loop forever. */
  healthFails: number;
  /** Cached from the prerequisite probe (#0725). */
  validateScriptMirrorSupported?: boolean;
  /** Cached from the prerequisite probe; project commands require this. */
  validateScriptCommandSupported?: boolean;
  probing?: Promise<void>;
  /** Temporarily blocks dispatch while the periodic reaper mutates Docker state. */
  reaping?: boolean;
  retryTimer?: ReturnType<typeof setTimeout>;
  lastRun?: { taskId: string; ok: boolean; at: string; durationMs?: number };
  /**
   * Monotonic sequence of this host's last start/finish, for the
   * least-recently-used tie-break (#0890). 0/undefined means never used, so a
   * fresh pool still dispatches in configured order. A counter rather than a
   * timestamp keeps ordering exact when two dispatches share a millisecond.
   */
  lastUsedSeq?: number;
  serverStats?: RemoteServerStats;
  statsRequestedAt?: number;
  statsSampling?: Promise<void>;
  hostLock?: HostLockSnapshot;
  hostLockRequestedAt?: number;
  hostLockSampling?: Promise<void>;
  /** Recent hung-run records for the Remote runners tab (#0729). */
  hungRuns?: { taskId: string; at: string; detail?: string }[];
  /** Latest memory-health sample from SSH (#0901). */
  pressure?: RunnerHealth;
  /** When `pressure` was sampled, for the brief cache. */
  pressureSampledAt?: number;
  /** In-flight pressure probe; repeated callers share it. */
  pressureSampling?: Promise<void>;
  /** Latest engineer-CLI check (#0915). */
  engineerClis?: RunnerEngineerHostReport;
  engineerClisSampledAt?: number;
  engineerClisSampling?: Promise<void>;
}

/** One in-flight remote run, attributed to the host executing it (#0564). */
export interface ActiveRemoteRun {
  taskId: string;
  startedAt: string;
  /** What the job belongs to (#0897); `checks` when the caller did not say. */
  kind?: RemoteRunKind;
  /** Set while this run is being killed as hung (#0729). */
  hung?: boolean;
  /** Plain-language condition that triggered the hang kill. */
  hungDetail?: string;
  /** This run's container name, once known (#0729) — how a hang is killed. */
  container?: string;
  bundle?: string;
  artifacts?: string;
  /** Release this run's pool slot (#0739 manual kill / bounded hang recovery). */
  releaseSlot?: () => void;
}

interface PoolWaiter {
  capabilities: string[];
  /**
   * Hosts this waiter must never be assigned — failover already tried them
   * this run (#0632). Enforced by dispatch() so a queued retry can't be
   * handed the very host that just failed it.
   */
  excludeHosts?: ReadonlySet<string>;
  resolve: (slot: HostSlot) => void;
  reject: (err: Error) => void;
  onQueue?: (info: { ahead: number; host: string; reason?: string }) => void;
  /** Which run is waiting — surfaced as the queue's next-up tasks (#0564). */
  taskId?: string;
  /** What the waiting job belongs to, for queue/blocker display (#0897). */
  kind?: RemoteRunKind;
  /** When it joined the FIFO queue (epoch ms), for its wait time (#0897). */
  enqueuedAt: number;
  /** Set while every eligible host is pressured (#0901) — shown in the queue. */
  pressureReason?: string;
  timer?: ReturnType<typeof setTimeout>;
  /** Re-stream queue position while blocked (#0706 — long waits are not "stuck"). */
  queueHeartbeat?: ReturnType<typeof setInterval>;
  /** Last measured wait, for the heartbeat/debug copy (#0897). */
  lastAhead?: number;
}

/** How often a queued run re-emits its pool position to stdout / transcripts. */
const POOL_QUEUE_HEARTBEAT_MS = 30_000;

/** How long an unhealthy host waits before a probe may retry it. */
const HEALTH_RETRY_MS = 30_000;

/** Actionable hint when SSH cannot reach a tailnet host (#0683). */
function formatProbeReachabilityDetail(detail: string): string {
  const lower = detail.toLowerCase();
  if (
    lower.includes("connection timed out") ||
    lower.includes("connection refused") ||
    lower.includes("no route to host") ||
    lower.includes("network is unreachable")
  ) {
    return `${detail} — host unreachable: is Tailscale connected and logged in on that machine?`;
  }
  if (lower.includes("tailscale") && (lower.includes("login") || lower.includes("logged out"))) {
    return `${detail} — host unreachable: Tailscale login may have expired on that machine`;
  }
  return detail;
}
const SERVER_STATS_REFRESH_MS = 15_000;
const SERVER_STATS_TIMEOUT_MS = 5_000;
const HOST_LOCK_REFRESH_MS = 3_000;
const HOST_LOCK_INSPECT_TIMEOUT_MS = 4_000;
/**
 * Consecutive failed probes before a host stops being retried. Hitting the cap
 * must not strand queued runs: callers with no `deadlineAt` of their own
 * (release, and close-out when `closeOut.timeoutMs = 0`) would otherwise leave
 * a waiter behind by the stopped retry chain awaiting a slot forever (#0521
 * review). {@link TailscaleHostPool.settleHopelessWaiters} rejects waiters
 * whose eligible hosts have ALL hit this cap.
 */
const MAX_HEALTH_RETRIES = 10;

/** How long a per-host memory-pressure sample stays valid (#0901). */
const PRESSURE_CACHE_MS = 30_000;
/** Bounded SSH budget for the pressure probe — it runs before dispatch. */
const PRESSURE_PROBE_TIMEOUT_MS = 8_000;
/** Engineer CLI probe may run several CLIs sequentially (#0915). */
const ENGINEER_CLI_PROBE_TIMEOUT_MS = 45_000;

/** Effective runner-health config for the pool (read live, so Settings applies). */
export interface HostPressureOptions {
  enabled: boolean;
  thresholds: PressureThresholds;
}

/** Injectable host pressure sampler (tests supply fixed samples). */
export type HostPressureProbe = (
  host: RemoteValidationHost,
  ssh: RemoteHost,
  containerImage: string,
) => Promise<HostPressureSample | null>;

/** Default SSH probe: read the host's (or macOS Docker VM's) pressure. */
export function defaultHostPressureProbe(exec: RemoteExecDeps): HostPressureProbe {
  return async (host, ssh, containerImage) => {
    const res = await exec.runRemote(
      ssh,
      hostPressureProbeCommand(host, containerImage),
      () => {},
      PRESSURE_PROBE_TIMEOUT_MS,
    );
    if (res.code !== 0 || res.timedOut) return null;
    return parseHostPressureSample(res.output, {
      runner: hostRunner(host),
      declaredOs: host.os,
      sampledAt: new Date().toISOString(),
    });
  };
}

const SERVER_STATS_COMMAND =
  "printf '__UPTIME__\\n'; uptime 2>/dev/null || true; " +
  "printf '\\n__CPU__\\n'; (getconf _NPROCESSORS_ONLN 2>/dev/null || nproc 2>/dev/null || " +
  "sysctl -n hw.ncpu 2>/dev/null) || true; " +
  "printf '\\n__MEMORY__\\n'; " +
  "if command -v free >/dev/null 2>&1; then free -b; " +
  "else vm_stat 2>/dev/null || true; printf '\\n'; " +
  "sysctl -n hw.pagesize 2>/dev/null || true; " +
  "sysctl -n hw.memsize 2>/dev/null || true; fi; " +
  "printf '\\n__DISK__\\n'; df -Pk \"$HOME\" 2>/dev/null || true";

/** Parse the portable, labelled output of SERVER_STATS_COMMAND. */
export function parseRemoteServerStats(
  output: string,
  sampledAt = new Date().toISOString(),
): RemoteServerStats {
  const sections = new Map<string, string>();
  const marker = /(?:^|\n)__([A-Z_]+)__\n/g;
  let current = "";
  let previous = 0;
  for (const match of output.matchAll(marker)) {
    if (current) sections.set(current, output.slice(previous, match.index).trim());
    current = match[1]!;
    previous = match.index! + match[0].length;
  }
  if (current) sections.set(current, output.slice(previous).trim());

  const stats: RemoteServerStats = { available: false, sampledAt };
  const loadText = sections.get("UPTIME") ?? "";
  const loadMatch = loadText.match(/load averages?:\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i);
  if (loadMatch) {
    stats.loadAverage = [Number(loadMatch[1]), Number(loadMatch[2]), Number(loadMatch[3])];
  }

  const cpu = Number((sections.get("CPU") ?? "").match(/\d+/)?.[0]);
  if (Number.isSafeInteger(cpu) && cpu > 0) stats.cpuCount = cpu;

  const memory = sections.get("MEMORY") ?? "";
  const freeMemory = memory.match(/^\s*Mem:\s+(\d+)\s+(\d+)/m);
  if (freeMemory) {
    stats.memoryTotalBytes = Number(freeMemory[1]);
    stats.memoryUsedBytes = Number(freeMemory[2]);
  } else {
    const pageSize = Number(memory.match(/(?:^|\n)(\d+)\s*(?:\n|$)/)?.[1]);
    const totalBytes = Number(memory.match(/(?:^|\n)(\d{7,})\s*(?:\n|$)/)?.[1]);
    const pageCount = (label: string): number =>
      Number(memory.match(new RegExp(`Pages ${label}:\\s*(\\d+)`))?.[1] ?? 0);
    if (pageSize > 0 && totalBytes > 0) {
      const availablePages = pageCount("free") + pageCount("inactive") + pageCount("speculative");
      stats.memoryTotalBytes = totalBytes;
      stats.memoryUsedBytes = Math.max(0, totalBytes - availablePages * pageSize);
    }
  }

  const diskLines = (sections.get("DISK") ?? "").split("\n").slice(1);
  for (const line of diskLines) {
    const columns = line.trim().split(/\s+/);
    if (columns.length >= 6 && /^\d+$/.test(columns[3]!)) {
      stats.diskFreeBytes = Number(columns[3]) * 1024;
      break;
    }
  }

  stats.available = Boolean(
    stats.loadAverage || stats.cpuCount || stats.memoryTotalBytes || stats.diskFreeBytes,
  );
  if (!stats.available) stats.detail = "No server statistics could be parsed.";
  return stats;
}

/**
 * Dispatches remote validation jobs across a pool of tailnet hosts (#0521).
 *
 * - Each host carries its own FIFO cap (`maxConcurrent` per host → global → 1),
 *   so two jobs run on two hosts while a third queues.
 * - Ties on active-run count go to the least recently used host (#0890), then
 *   configured order, so short sequential checks rotate across the pool.
 * - A job only ever goes to a host providing its capabilities (`runsOn`); if
 *   none does it fails immediately with the mismatch spelled out.
 * - Every host is probed once before its first job (docker/toolchain +
 *   an up-to-date `validate.sh`); a failing host is skipped and re-probed later,
 *   so one dead box doesn't fail jobs while others are idle. Probe retries are
 *   capped — once every eligible host hits the cap, queued runs fail transiently
 *   instead of waiting forever (close-out passes its pipeline deadline when
 *   `closeOut.timeoutMs` is non-zero — #0573; release and a disabled budget
 *   still pass none).
 * - Queue waits honour the caller's deadline: a job that can't start in time
 *   is cancelled and its slot released, and a run that reaches its host after
 *   the deadline cancels instead of starting.
 *
 * The in-process cap covers one server process; the host-side lock inside the
 * remote command (`hostLockShell`) enforces the same cap across processes.
 */
export class TailscaleHostPool {
  private readonly hosts: PoolHostState[] = [];
  private readonly waiters: PoolWaiter[] = [];
  private readonly exec: RemoteExecDeps;
  private readonly probeTimeoutMs: number;
  private readonly healthRetryMs: number;
  private readonly backgroundProbeIntervalMs: number;
  private readonly keyPath?: string;
  private readonly logger?: Logger;
  private readonly root?: string;
  /** The image every host's Docker prerequisite probe must find (#0521 review). */
  private containerImage: string;
  /** Changes to a project's native toolchain invalidate each cached host probe. */
  private toolchainSignature: string;
  private requiredTools: string[];
  private customCommand: boolean;
  /** Monotonic counter behind the least-recently-used tie-break (#0890). */
  private useSeq = 0;
  private backgroundProbeTimer?: ReturnType<typeof setInterval>;
  private readonly lastReaperAt = new Map<string, number>();
  /** Default 30s cache for per-host memory pressure (#0901). */
  private readonly pressureCacheMs: number;
  private readonly pressureProbe: HostPressureProbe;
  private readonly pressureOptions: () => HostPressureOptions;
  /** Re-samples pressured hosts while runs are queued (#0901). */
  private pressureRetryTimer?: ReturnType<typeof setTimeout>;

  constructor(rv: RemoteValidationConfig | undefined, opts: HostPoolOptions) {
    this.exec = opts.exec;
    this.logger = opts.logger;
    this.root = opts.root;
    this.probeTimeoutMs = opts.probeTimeoutMs ?? 20_000;
    this.healthRetryMs = opts.healthRetryMs ?? HEALTH_RETRY_MS;
    this.backgroundProbeIntervalMs =
      opts.backgroundProbeIntervalMs ?? DEFAULT_TIMINGS.backgroundProbeIntervalMs;
    this.pressureCacheMs = opts.pressureCacheMs ?? PRESSURE_CACHE_MS;
    this.pressureProbe = opts.pressureProbe ?? defaultHostPressureProbe(opts.exec);
    this.pressureOptions =
      opts.pressureOptions ??
      (() => ({ enabled: true, thresholds: pressureThresholds(undefined) }));
    this.containerImage = rv?.containerImage ?? "repoos-ci";
    this.toolchainSignature = JSON.stringify([rv?.command ?? "", rv?.requiredTools ?? []]);
    this.requiredTools = rv?.requiredTools ?? [];
    this.customCommand = Boolean(rv?.command);
    const key = opts.keyPath ?? "";
    this.keyPath = key && existsSync(key) ? key : undefined;
    for (const spec of resolveRemoteHosts(rv)) {
      this.hosts.push({
        spec,
        ssh: { ip: spec.host, user: rv ? remoteHostUser(rv, spec) : "root", keyPath: this.keyPath },
        limit: rv ? remoteHostLimit(rv, spec) : 1,
        active: 0,
        activeRuns: [],
        liveContainerNames: new Set(),
        probed: false,
        healthy: false,
        retryAt: 0,
        healthFails: 0,
      });
    }
  }

  /**
   * Apply a live `[remoteValidation]` change without replacing the pool
   * object (in-flight `HostSlot.release()` closures stay valid). Hosts still
   * in the list keep in-flight / health / last-run; new hosts are added
   * unprobed; removed hosts stop receiving work and drop once idle.
   */
  sync(rv: RemoteValidationConfig | undefined): void {
    const nextContainerImage = rv?.containerImage ?? "repoos-ci";
    const imageChanged = this.containerImage !== nextContainerImage;
    this.containerImage = nextContainerImage;
    const nextToolchainSignature = JSON.stringify([rv?.command ?? "", rv?.requiredTools ?? []]);
    const toolchainChanged = this.toolchainSignature !== nextToolchainSignature;
    this.toolchainSignature = nextToolchainSignature;
    this.requiredTools = rv?.requiredTools ?? [];
    this.customCommand = Boolean(rv?.command);
    const wanted = resolveRemoteHosts(rv);
    const wantedByHost = new Map(wanted.map((h) => [h.host, h]));

    for (const spec of wanted) {
      const existing = this.hosts.find((s) => s.spec.host === spec.host);
      if (!existing) {
        this.hosts.push({
          spec,
          ssh: {
            ip: spec.host,
            user: rv ? remoteHostUser(rv, spec) : "root",
            keyPath: this.keyPath,
          },
          limit: rv ? remoteHostLimit(rv, spec) : 1,
          active: 0,
          activeRuns: [],
          liveContainerNames: new Set(),
          probed: false,
          healthy: false,
          retryAt: 0,
          healthFails: 0,
        });
        continue;
      }
      const nextUser = rv ? remoteHostUser(rv, spec) : "root";
      const reprobe =
        imageChanged ||
        toolchainChanged ||
        hostRunner(existing.spec) !== hostRunner(spec) ||
        existing.ssh.user !== nextUser;
      existing.removed = undefined;
      existing.spec = spec;
      existing.ssh = { ip: spec.host, user: nextUser, keyPath: this.keyPath };
      existing.limit = rv ? remoteHostLimit(rv, spec) : 1;
      if (reprobe) {
        existing.probed = false;
        existing.healthy = false;
        existing.healthFails = 0;
        existing.detail = undefined;
        existing.retryAt = 0;
        existing.pressure = undefined;
        existing.pressureSampledAt = undefined;
        if (existing.retryTimer) {
          clearTimeout(existing.retryTimer);
          existing.retryTimer = undefined;
        }
      }
    }

    for (let i = this.hosts.length - 1; i >= 0; i--) {
      const s = this.hosts[i]!;
      if (wantedByHost.has(s.spec.host)) continue;
      s.removed = true;
      if (s.active > 0) continue;
      if (s.retryTimer) {
        clearTimeout(s.retryTimer);
        s.retryTimer = undefined;
      }
      this.hosts.splice(i, 1);
    }

    const ordered = wanted
      .map((spec) => this.hosts.find((host) => host.spec.host === spec.host))
      .filter((host): host is PoolHostState => host !== undefined);
    const activeRemoved = this.hosts.filter((host) => host.removed && host.active > 0);
    this.hosts.splice(0, this.hosts.length, ...ordered, ...activeRemoved);

    this.settleIneligibleWaiters();
    if (this.waiters.length) {
      for (const s of this.hosts) {
        if (s.removed || s.probed) continue;
        void this.probe(s).then(() => {
          if (s.healthy) this.dispatch();
          else if (!s.removed && this.waiters.length) this.armHealthRetry(s);
        });
      }
    }
    this.dispatch();
    this.probeDueHosts();
  }

  /**
   * Probe every configured host on server boot and on a timer (#0683), so
   * close-out can dispatch without waiting for the Checks UI tab and
   * `GET /api/remote-validation/status` reflects real health while idle.
   */
  startBackgroundProbing(): void {
    this.probeDueHosts();
    if (this.backgroundProbeTimer || this.backgroundProbeIntervalMs <= 0) return;
    this.backgroundProbeTimer = setInterval(
      () => this.probeDueHosts(),
      this.backgroundProbeIntervalMs,
    );
    this.backgroundProbeTimer.unref?.();
  }

  /** Probe hosts that have never been checked or are due for a health retry. */
  probeDueHosts(): void {
    const now = Date.now();
    for (const s of this.liveHosts()) {
      const lastReaperAt = this.lastReaperAt.get(s.spec.host);
      if (s.probed && !s.reaping && containerReaperDue(lastReaperAt, now)) {
        this.lastReaperAt.set(s.spec.host, now);
        s.reaping = true;
        void runValidationContainerReaper(this.exec, s.ssh, {
          liveContainerNames: s.liveContainerNames,
          logger: this.logger,
          hostLabel: s.spec.host,
          root: this.root,
        })
          .catch(() => {
            this.logger?.system("info", `container reaper on ${s.spec.host} failed or timed out`);
          })
          .finally(() => {
            s.reaping = false;
            this.dispatch();
          });
      }
      if (s.probing) continue;
      const due =
        !s.probed || (!s.healthy && Date.now() >= s.retryAt && s.healthFails < MAX_HEALTH_RETRIES);
      if (due) void this.probe(s);
    }
  }

  get size(): number {
    return this.hosts.filter((s) => !s.removed).length;
  }

  /** Cancel only this task's capture waiters and return its leased capture runs. */
  cancelCaptureRuns(taskId: string): { host: RemoteHost; run: ActiveRemoteRun }[] {
    for (const waiter of [...this.waiters]) {
      if (waiter.taskId === taskId && waiter.kind === "shot" && this.settle(waiter)) {
        waiter.reject(new QueueDeadlineError("browser capture cancelled after handoff failure"));
      }
    }
    return this.hosts.flatMap((host) =>
      host.activeRuns
        .filter((run) => run.taskId === taskId && run.kind === "shot")
        .map((run) => ({ host: host.ssh, run })),
    );
  }

  /** Queued runs, for the status endpoint. */
  get queuedCount(): number {
    return this.waiters.length;
  }

  /**
   * Lease a host providing every capability. Throws {@link NoEligibleHostError}
   * (nobody provides them / no hosts configured), {@link HostsUnavailableError}
   * (all eligible hosts failed their probe, or every one of them is in
   * `excludeHosts`), or {@link QueueDeadlineError} (still queued when
   * `deadlineAt` passed).
   */
  async acquire(
    capabilities: string[],
    opts: {
      /** Fired once this run joins the FIFO queue (#0706: host + position too). */
      onQueue?: (info: { ahead: number; host: string; reason?: string }) => void;
      deadlineAt?: number;
      isCancelled?: () => boolean;
      taskId?: string;
      /** What the job belongs to — handoff/close-out/self-check/… (#0897). */
      kind?: RemoteRunKind;
      /**
       * Hosts to skip — failover already tried them this run and they failed
       * transiently (#0632). Guarantees every attempt lands on a distinct
       * host while one remains; throws once all eligible hosts are spent.
       */
      excludeHosts?: readonly string[];
      /**
       * Fired for every healthy host excluded from THIS lease because it is
       * over the memory-pressure thresholds (#0901), so the caller can put the
       * skip, its numbers and the human fix on the task.
       */
      onPressureSkip?: (notice: RunnerHealthNotice) => void;
    } = {},
  ): Promise<HostSlot> {
    const excluded = new Set(opts.excludeHosts ?? []);
    const live = this.liveHosts();
    if (live.length === 0) {
      throw new NoEligibleHostError("remoteValidation.tailscaleHost is not configured");
    }
    const eligible = live.filter((s) => hostSatisfies(s.spec, capabilities));
    if (eligible.length === 0) {
      throw new NoEligibleHostError(
        `no remote host provides ${describeCapabilities(capabilities)} ` +
          `(configured: ${live.map((s) => this.describe(s)).join(", ")}) — ` +
          "add a [[remoteValidation.tailscaleHosts]] row whose `os` or `labels` provide it",
      );
    }
    const candidates = eligible.filter((s) => !excluded.has(s.spec.host));
    if (candidates.length === 0) {
      // Every host that could run this job was already tried (and failed
      // transiently) on an earlier attempt (#0632). HostsUnavailableError, not
      // NoEligibleHostError: the hosts DO provide the capabilities — they are
      // merely spent for this run — so the caller's transient/retryable
      // handling applies rather than a config-error gate.
      throw new HostsUnavailableError(
        `every host that can run ${describeCapabilities(capabilities)} was already ` +
          `tried this run (excluded: ${eligible.map((s) => s.spec.host).join(", ")})`,
      );
    }

    // First contact probes; a previously-failed host is re-probed once its
    // cooldown elapsed, so an unreachable host recovers without a restart.
    // Captured first: a candidate STILL inside its cooldown was not probed
    // again below, and its pending retry is what a queued run is waiting on.
    const inCooldown = candidates.some((s) => s.probed && !s.healthy && Date.now() < s.retryAt);
    await Promise.all(
      candidates.map((s) =>
        !s.probed || (!s.healthy && Date.now() >= s.retryAt) ? this.probe(s) : undefined,
      ),
    );

    let healthy = candidates.filter((s) => s.healthy);
    if (healthy.length === 0 && inCooldown) {
      // Nobody is usable and a recovery probe is pending or due: sleep out the
      // same cooldown, re-probe, then decide — wait-vs-fail must not depend on
      // arrival order (#0521 review: a FIRST arrival used to fail instantly
      // while a later one, joining an armed retry, waited for recovery).
      // Bounded by the caller's deadline.
      const cooldown = Math.max(0, Math.min(...candidates.map((s) => s.retryAt)) - Date.now());
      const budget =
        opts.deadlineAt !== undefined ? opts.deadlineAt - Date.now() : Number.POSITIVE_INFINITY;
      if (cooldown > 0) {
        if (budget <= 0) {
          throw new QueueDeadlineError("the caller's deadline passed before any host recovered");
        }
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, Math.min(cooldown, budget));
          t.unref?.();
        });
      }
      if (opts.deadlineAt !== undefined && Date.now() >= opts.deadlineAt) {
        throw new QueueDeadlineError(
          "no usable host when the caller's deadline passed — the run was cancelled",
        );
      }
      // After sleeping for the cooldown we already waited past `retryAt`, so
      // probe every unhealthy candidate regardless of the exact timestamp —
      // skipping the `Date.now() >= s.retryAt` guard here avoids a 1–2 ms
      // timer-resolution race where the setTimeout fires fractionally early and
      // the guard falsely bails, leaving healthy=[]) → HostsUnavailableError.
      await Promise.all(candidates.map((s) => (!s.healthy ? this.probe(s) : undefined)));
      healthy = candidates.filter((s) => s.healthy);
    }
    if (healthy.length === 0) {
      throw new HostsUnavailableError(
        `no usable remote host for ${describeCapabilities(capabilities)} — ` +
          candidates.map((s) => `${s.spec.host}: ${s.detail ?? "unreachable"}`).join("; "),
      );
    }

    // Memory-health gate (#0901): read each healthy host's pressure (briefly
    // cached) and never lease a host over the pressureGuard thresholds. A
    // pressured host is SKIPPED, not marked unhealthy — it is fine again as
    // soon as swap drains, and this run may need it later.
    let dispatchable = healthy;
    let pressureReason: string | undefined;
    if (this.pressureEnabled()) {
      await Promise.all(healthy.map((s) => this.ensurePressure(s)));
      const pressured = healthy.filter((s) => this.isPressured(s));
      dispatchable = healthy.filter((s) => !this.isPressured(s));
      for (const s of pressured) {
        if (!s.pressure) continue;
        this.onPressureSkipped(s, opts);
      }
      if (dispatchable.length === 0 && pressured.length > 0) {
        // Every eligible host is pressured: queue with a visible reason rather
        // than failing the branch's tests on a thrashing machine. The retry
        // timer re-samples and dispatches as soon as one recovers.
        pressureReason = pressured
          .map((s) => this.pressureMessage(s))
          .filter((m): m is string => !!m)
          .join(" | ");
        this.logger?.system(
          "warn",
          `remote validation: every eligible host is under memory pressure — ${pressureReason}`,
        );
      }
    }
    await Promise.all(dispatchable.map((s) => this.refreshHostLockFor(s)));
    if (opts.isCancelled?.())
      throw new QueueDeadlineError("browser capture cancelled after handoff failure");
    const free = dispatchable.filter((s) => this.hostHasCapacity(s));
    if (free.length > 0) {
      // Somebody already queued may be ahead of this arrival for that slot
      // (#0521 review: e.g. a host recovering while a waiter holds the queue).
      // Dispatch first, then re-check — a late arrival never jumps the queue.
      if (this.waiters.length > 0) this.dispatch();
      const nowFree = dispatchable
        .filter((s) => this.hostHasCapacity(s))
        .sort((a, b) => this.compareHosts(a, b));
      if (nowFree.length > 0) return this.assign(nowFree[0]!, opts.taskId, opts.kind ?? "checks");
    }

    // Every eligible host is at its cap (or all are pressured) — queue, FIFO,
    // and only until one of THEM frees (a later-arriving compatible job never
    // jumps the queue).
    return this.queueWaiter(capabilities, opts, excluded, pressureReason);
  }

  /** Join the FIFO queue, honouring the caller's deadline. */
  private queueWaiter(
    capabilities: string[],
    opts: {
      onQueue?: (info: { ahead: number; host: string; reason?: string }) => void;
      deadlineAt?: number;
      taskId?: string;
      /** What the job belongs to — handoff/close-out/self-check/… (#0897). */
      kind?: RemoteRunKind;
    },
    excluded: Set<string>,
    pressureReason?: string,
  ): Promise<HostSlot> {
    return new Promise<HostSlot>((resolve, reject) => {
      const waiter: PoolWaiter = {
        capabilities,
        excludeHosts: excluded,
        resolve,
        reject,
        onQueue: opts.onQueue,
        taskId: opts.taskId,
        kind: opts.kind ?? "checks",
        enqueuedAt: Date.now(),
        pressureReason,
      };
      this.waiters.push(waiter);
      if (opts.deadlineAt !== undefined) {
        const ms = opts.deadlineAt - Date.now();
        if (ms <= 0) {
          this.waiters.pop();
          reject(new QueueDeadlineError("the caller's deadline passed before a host slot freed"));
          return;
        }
        waiter.timer = setTimeout(() => {
          if (!this.settle(waiter)) return;
          reject(
            new QueueDeadlineError(
              `still queued after ${Math.round(ms / 1000)}s — the caller's deadline passed, ` +
                "so the run was cancelled and its slot released (retry once a host is free)",
            ),
          );
        }, ms);
        waiter.timer.unref?.();
      }
      this.notifyWaiterQueue(waiter);
      waiter.queueHeartbeat = setInterval(
        () => this.notifyWaiterQueue(waiter),
        POOL_QUEUE_HEARTBEAT_MS,
      );
      waiter.queueHeartbeat.unref?.();
      // A run queued because every host is pressured needs a re-sample timer;
      // arming after the waiter exists is what lets the timer find it (#0901).
      if (pressureReason) this.armPressureRetry();
      // Opportunistic recovery while queued: re-probe dead candidates so the
      // job can move to one the moment it comes back.
      for (const s of this.hostsEligibleFor(capabilities, excluded)) {
        if (!s.healthy) this.armHealthRetry(s);
      }
    });
  }

  /** Mark a host unreachable/misconfigured after a mid-run failure (#0521). */
  markUnhealthy(host: string, detail: string): void {
    const s = this.hosts.find((c) => c.spec.host === host);
    if (!s) return;
    s.probed = true;
    s.healthy = false;
    s.detail = detail;
    s.retryAt = Date.now() + this.healthRetryMs;
    s.healthFails = Math.min(s.healthFails + 1, MAX_HEALTH_RETRIES);
    this.logger?.system("warn", `remote validation host ${host} marked unavailable: ${detail}`);
    if (this.waiters.length) this.armHealthRetry(s);
  }

  /** Infra fault on a host that may recover after probe (#0745). */
  markDegraded(host: string, cause: string): void {
    this.markUnhealthy(host, `degraded: ${cause}`);
  }

  /** Record which host ran a job, for the status endpoint (#0521). */
  recordRun(host: string, taskId: string, ok: boolean, durationMs?: number): void {
    const s = this.hosts.find((c) => c.spec.host === host);
    if (s) {
      s.lastRun = { taskId, ok, at: new Date().toISOString(), durationMs };
      this.markUsed(s);
    }
  }

  /**
   * Record that a run on this host was killed as hung (#0729). Flags the
   * in-flight run so the Remote runners tab can badge it while the kill lands,
   * and keeps a bounded recent-hung list so the cleanup is visible after the
   * retry moved elsewhere.
   */
  markHung(host: string, detail?: string, opts?: { history?: boolean; taskId?: string }): void {
    const s = this.hosts.find((c) => c.spec.host === host);
    if (!s) return;
    const at = new Date().toISOString();
    const active = s.activeRuns[s.activeRuns.length - 1];
    const taskId = opts?.taskId ?? active?.taskId ?? "?";
    if (active) {
      active.hung = true;
      active.hungDetail = detail;
    }
    if (opts?.history === false) return;
    s.hungRuns = [{ taskId, at, detail }, ...(s.hungRuns ?? [])].slice(0, 5);
  }

  /**
   * Human/CTO-driven recovery for a hung run (#0729): find the in-flight run
   * for `taskId`, remove its container by name, and record it as hung. Returns
   * what happened so the action can report it. `docker rm -f` is scoped to the
   * recorded container name — never a blanket kill of the host.
   */
  async killHungRun(
    taskId: string,
    beforeRemove?: (host: RemoteHost, container: string) => Promise<void>,
  ): Promise<{ ok: boolean; detail: string; container?: string }> {
    for (const s of this.hosts) {
      const run = [...s.activeRuns].reverse().find((r) => r.taskId === taskId);
      if (!run) continue;
      if (!run.container) {
        return {
          ok: false,
          detail: `#${taskId} is running on ${s.spec.host} but its container is not known yet`,
        };
      }
      const container = run.container;
      const releaseSlot = run.releaseSlot;
      this.markHung(s.spec.host, `removal requested (#${taskId})`, { taskId });
      // The operator/CTO kill path removes the same evidence-bearing run as
      // the watchdog path. Capture before `docker rm -f` while the container
      // still exists; evidence collection is fail-soft so a broken SSH link
      // never prevents an explicit kill.
      try {
        await beforeRemove?.(s.ssh, container);
      } catch {
        /* best effort — the requested removal must still proceed */
      }
      let killTimedOut = false;
      let killCode: number | null = 0;
      let killErr: string | undefined;
      try {
        const killRes = await execRemoteWithHardDeadline(
          this.exec,
          s.ssh,
          killContainerCommand(container),
          () => {},
          HANG_KILL_TIMEOUT_MS,
        );
        killTimedOut = killRes.timedOut;
        killCode = killRes.code;
      } catch (e) {
        killErr = (e as Error).message;
      }
      if (killErr || killTimedOut || killCode !== 0) {
        this.markUnhealthy(
          s.spec.host,
          `hang removal for #${taskId} failed; container may still be running`,
        );
      }
      if (killErr) {
        return {
          ok: false,
          detail: `could not kill ${container} on ${s.spec.host}: ${killErr}`,
          container,
        };
      }
      if (killTimedOut) {
        return {
          ok: false,
          detail: `could not kill ${container} on ${s.spec.host}: removal timed out; container may still be running`,
          container,
        };
      }
      if (killCode !== 0) {
        return {
          ok: false,
          detail: `could not kill ${container} on ${s.spec.host}: docker rm exited ${killCode ?? "?"}`,
          container,
        };
      }
      releaseSlot?.();
      if (run.bundle && run.artifacts) {
        void execRemoteWithHardDeadline(
          this.exec,
          s.ssh,
          remoteRunCleanupCommand({ bundle: run.bundle, artifacts: run.artifacts }),
          () => {},
          HANG_KILL_TIMEOUT_MS,
        ).catch(() => undefined);
      }
      return {
        ok: true,
        detail: `Removed container ${container} for #${taskId} on ${s.spec.host}`,
        container,
      };
    }
    return { ok: false, detail: `no in-flight remote validation run for #${taskId}` };
  }

  /** Whether incremental bundle upload is safe for this host (#0725). */
  validateScriptMirrorSupported(host: string): boolean {
    const s = this.hosts.find((c) => c.spec.host === host);
    return s?.validateScriptMirrorSupported === true;
  }

  /** Remember a host only accepts the legacy full bundle (#0725). */
  markValidateScriptLegacy(host: string): void {
    const s = this.hosts.find((c) => c.spec.host === host);
    if (s) s.validateScriptMirrorSupported = false;
  }

  /** Per-host state for `/api/remote-validation/status`. */
  status(): RemoteHostStatus[] {
    // Each queued run counts against exactly ONE host — the one dispatch would
    // hand it next (eligible, preferring a healthy host, then least loaded) —
    // so per-host `queued` totals sum to the real queue length instead of
    // counting one waiter once per compatible host (#0521 review).
    const queuedOn = new Map<
      PoolHostState,
      { count: number; taskIds: string[]; runs: RemoteQueuedRunInfo[] }
    >();
    const now = Date.now();
    for (const w of this.waiters) {
      const next = this.dispatchTargetFor(w.capabilities, w.excludeHosts);
      if (next) {
        const entry = queuedOn.get(next) ?? { count: 0, taskIds: [], runs: [] };
        // Every waiter counts toward `queued`; next-up task ids surface only
        // for waiters that carry one (direct pool.acquires may not).
        entry.count++;
        if (w.taskId) entry.taskIds.push(w.taskId);
        entry.runs.push({ ...this.queueInfoFor(w, now), host: next.spec.host });
        queuedOn.set(next, entry);
      }
    }
    return this.hosts.map((s) =>
      mergeHostLockIntoStatus(
        {
          host: s.spec.host,
          user: s.ssh.user,
          os: s.spec.os,
          labels: s.spec.labels ?? [],
          maxConcurrent: s.limit,
          inFlight: s.active,
          queued: queuedOn.get(s)?.count ?? 0,
          probed: s.probed,
          healthy: s.healthy,
          detail: s.detail,
          degraded: !!s.detail?.startsWith("degraded:"),
          lastRun: s.lastRun,
          activeRuns: s.activeRuns.map((r) => ({ ...r })),
          queuedTasks: [...(queuedOn.get(s)?.taskIds ?? [])],
          queuedRuns: queuedOn.get(s)?.runs ?? [],
          serverStats: s.serverStats ?? { available: false },
          hungRuns: s.hungRuns ? s.hungRuns.map((r) => ({ ...r })) : undefined,
          validateScriptMirrorSupported: s.validateScriptMirrorSupported,
          validateScriptCommandSupported: s.validateScriptCommandSupported,
          validateScriptInstallCommand: validateScriptInstallCommand(
            s.ssh.user,
            s.spec.host,
            hostRunner(s.spec),
          ),
          pressure: s.pressure,
          pressureCheckEnabled: this.pressureEnabled(),
          pressureThresholds: this.pressureOptions().thresholds,
          engineerClis: s.engineerClis,
        },
        s.hostLock,
      ),
    );
  }

  /** Request stats without acquiring a run slot or entering the run queue. */
  /** Sample host-side lock holders/waiters without taking a run slot (#0705). */
  refreshHostLocks(): void {
    const now = Date.now();
    for (const host of this.liveHosts()) {
      if (
        host.hostLockSampling ||
        (host.hostLockRequestedAt && now - host.hostLockRequestedAt < HOST_LOCK_REFRESH_MS)
      ) {
        continue;
      }
      if (!host.probed || !host.healthy) continue;
      host.hostLockRequestedAt = now;
      host.hostLockSampling = Promise.resolve()
        .then(() =>
          this.exec.runRemote(
            host.ssh,
            hostLockInspectShell(),
            () => {},
            HOST_LOCK_INSPECT_TIMEOUT_MS,
          ),
        )
        .then((result) => {
          const sampledAt = new Date().toISOString();
          if (result.code === 0 && !result.timedOut && result.output.includes("__HOST_LOCK__")) {
            host.hostLock = parseHostLockInspectOutput(result.output, sampledAt);
          }
        })
        .catch(() => {
          /* best effort */
        })
        .finally(() => {
          host.hostLockSampling = undefined;
        });
    }
  }

  refreshServerStats(): void {
    const now = Date.now();
    for (const host of this.liveHosts()) {
      if (
        host.statsSampling ||
        (host.statsRequestedAt && now - host.statsRequestedAt < SERVER_STATS_REFRESH_MS)
      ) {
        continue;
      }
      host.statsRequestedAt = now;
      host.statsSampling = Promise.resolve()
        .then(() =>
          this.exec.runRemote(host.ssh, SERVER_STATS_COMMAND, () => {}, SERVER_STATS_TIMEOUT_MS),
        )
        .then((result) => {
          const sampledAt = new Date().toISOString();
          if (result.code === 0 && !result.timedOut) {
            host.serverStats = parseRemoteServerStats(result.output, sampledAt);
          } else {
            host.serverStats = {
              available: false,
              sampledAt,
              detail: result.timedOut
                ? "Statistics request timed out."
                : "Statistics request failed.",
            };
          }
        })
        .catch((error: unknown) => {
          host.serverStats = {
            available: false,
            sampledAt: new Date().toISOString(),
            detail: error instanceof Error ? error.message : "Statistics request failed.",
          };
        })
        .finally(() => {
          host.statsSampling = undefined;
        });
    }
  }

  /**
   * Shut the pool down: clear timers AND reject every queued waiter (#0521
   * review) — a `validate()` awaiting a slot must fail promptly with a
   * transient infra summary, not hang forever after a restart/dispose.
   */
  dispose(): void {
    if (this.backgroundProbeTimer) {
      clearInterval(this.backgroundProbeTimer);
      this.backgroundProbeTimer = undefined;
    }
    for (const s of this.hosts) {
      if (s.retryTimer) {
        clearTimeout(s.retryTimer);
        s.retryTimer = undefined;
      }
    }
    if (this.pressureRetryTimer) {
      clearTimeout(this.pressureRetryTimer);
      this.pressureRetryTimer = undefined;
    }
    const waiting = this.waiters.splice(0, this.waiters.length);
    for (const w of waiting) {
      if (w.timer) clearTimeout(w.timer);
      w.reject(new Error("the remote validation pool shut down while this run was queued"));
    }
  }

  private liveHosts(): PoolHostState[] {
    return this.hosts.filter((s) => !s.removed);
  }

  /** Host-side slots in use (standalone + server), for dispatch (#0705). */
  private lockOccupancy(s: PoolHostState): number {
    return s.hostLock?.holders.length ?? 0;
  }

  private effectiveActive(s: PoolHostState): number {
    return Math.max(s.active, this.lockOccupancy(s));
  }

  private hostHasCapacity(s: PoolHostState): boolean {
    return !s.reaping && s.healthy && !this.isPressured(s) && this.effectiveActive(s) < s.limit;
  }

  /** Whether the runner-health check is enabled in the live config (#0901). */
  private pressureEnabled(): boolean {
    return this.pressureOptions().enabled;
  }

  private isPressured(s: PoolHostState): boolean {
    return this.pressureEnabled() && s.pressure?.state === "pressured";
  }

  /** One host's pressure reason + fix, for queue copy and logs. */
  private pressureMessage(s: PoolHostState): string | null {
    if (!s.pressure) return null;
    const notice = runnerHealthNotice(s.spec.host, s.pressure, "skipped");
    return notice?.message ?? `${s.spec.host}: ${formatRunnerHealthLine(s.pressure)}`;
  }

  /** Fire the caller's skip callback once per host per acquire attempt. */
  private onPressureSkipped(
    s: PoolHostState,
    opts: { onPressureSkip?: (notice: RunnerHealthNotice) => void },
  ): void {
    if (!s.pressure || !opts.onPressureSkip) return;
    const notice = runnerHealthNotice(s.spec.host, s.pressure, "skipped");
    if (notice) opts.onPressureSkip(notice);
  }

  /**
   * Refresh one host's pressure sample, honouring the brief cache. Failures
   * degrade to "unknown" (never block dispatch): a transient SSH hiccup must
   * not look like a pressured host.
   */
  private async ensurePressure(s: PoolHostState, force = false): Promise<void> {
    if (!this.pressureEnabled()) return;
    if (
      !force &&
      s.pressureSampledAt !== undefined &&
      Date.now() - s.pressureSampledAt < this.pressureCacheMs
    ) {
      return;
    }
    if (s.pressureSampling) return s.pressureSampling;
    s.pressureSampling = (async () => {
      try {
        const sample = await this.pressureProbe(s.spec, s.ssh, this.containerImage);
        const thresholds = this.pressureOptions().thresholds;
        s.pressure = sample ? evaluateRunnerHealth(sample, thresholds) : undefined;
        s.pressureSampledAt = Date.now();
        if (s.pressure?.state === "pressured") {
          this.logger?.system(
            "warn",
            `remote validation host ${s.spec.host} is under memory pressure ` +
              `(${formatRunnerHealthLine(s.pressure)}) — skipping it until it recovers`,
          );
        }
      } catch (e) {
        s.pressure = undefined;
        s.pressureSampledAt = Date.now();
        this.logger?.system(
          "info",
          `remote validation host ${s.spec.host}: memory pressure probe failed (${(e as Error).message})`,
        );
      }
    })().finally(() => {
      s.pressureSampling = undefined;
    });
    return s.pressureSampling;
  }

  /** Sample every live host's pressure now (status endpoint / re-check command). */
  refreshHostPressure(opts: { force?: boolean } = {}): void {
    for (const s of this.liveHosts()) {
      if (!s.probed || !s.healthy) continue;
      void this.ensurePressure(s, opts.force === true);
      void this.ensureEngineerClis(s, opts.force === true);
    }
  }

  private async ensureEngineerClis(s: PoolHostState, force = false): Promise<void> {
    const declared = declaredEngineerClis(s.spec);
    if (!declared.length) {
      s.engineerClis = undefined;
      return;
    }
    if (
      !force &&
      s.engineerClisSampledAt !== undefined &&
      Date.now() - s.engineerClisSampledAt < this.pressureCacheMs
    ) {
      return;
    }
    if (s.engineerClisSampling) return s.engineerClisSampling;
    s.engineerClisSampling = (async () => {
      try {
        const res = await this.exec.runRemote(
          s.ssh,
          runnerEngineerProbeCommand(declared),
          () => {},
          ENGINEER_CLI_PROBE_TIMEOUT_MS,
        );
        const lines =
          res.code === 0 && !res.timedOut ? parseRunnerEngineerProbeOutput(res.output) : [];
        s.engineerClis = buildRunnerEngineerHostReport(
          { ...s.spec, user: s.ssh.user },
          undefined,
          lines,
          new Date().toISOString(),
        );
        s.engineerClisSampledAt = Date.now();
      } catch {
        s.engineerClisSampledAt = Date.now();
      }
    })().finally(() => {
      s.engineerClisSampling = undefined;
    });
    return s.engineerClisSampling;
  }

  /** Latest pressure verdict for one host (tests and failure correlation). */
  pressureFor(host: string): RunnerHealth | undefined {
    return this.hosts.find((s) => s.spec.host === host)?.pressure;
  }

  /** Force a fresh sample for one host (post-run failure correlation). */
  async refreshPressureFor(host: string, force = true): Promise<RunnerHealth | undefined> {
    if (!this.pressureEnabled()) return undefined;
    const s = this.hosts.find((c) => c.spec.host === host);
    if (!s) return undefined;
    await this.ensurePressure(s, force);
    return s.pressure;
  }

  /** Re-sample every healthy host while a run is queued on pressure, then dispatch. */
  private armPressureRetry(): void {
    if (this.pressureRetryTimer || !this.pressureEnabled()) return;
    if (
      !this.waiters.some(
        (w) => w.pressureReason || this.liveHosts().some((s) => this.isPressured(s)),
      )
    ) {
      return;
    }
    this.pressureRetryTimer = setTimeout(() => {
      this.pressureRetryTimer = undefined;
      if (!this.waiters.length) return;
      const hosts = this.liveHosts().filter((s) => s.healthy);
      void Promise.all(hosts.map((s) => this.ensurePressure(s, true))).then(() => {
        this.dispatch();
        if (this.waiters.length && hosts.some((s) => this.isPressured(s))) {
          this.armPressureRetry();
        }
      });
    }, this.pressureCacheMs);
    this.pressureRetryTimer.unref?.();
  }

  /**
   * Load, then least-recently-used, then configured order (#0890). Among hosts
   * with the same number of active runs this rotates sequential short checks
   * across the pool instead of pinning them to the first healthy host; a host
   * that has never run sorts as oldest, so configured order still decides a
   * fresh pool (and any tie between never-used hosts).
   */
  private compareHosts(a: PoolHostState, b: PoolHostState): number {
    return (
      this.effectiveActive(a) - this.effectiveActive(b) ||
      (a.lastUsedSeq ?? 0) - (b.lastUsedSeq ?? 0) ||
      this.hosts.indexOf(a) - this.hosts.indexOf(b)
    );
  }

  /** Stamp a host as the most recently used for the LRU tie-break (#0890). */
  private markUsed(s: PoolHostState): void {
    s.lastUsedSeq = ++this.useSeq;
  }

  hostLockFor(host: string): HostLockSnapshot | undefined {
    return this.hosts.find((s) => s.spec.host === host)?.hostLock;
  }

  private async refreshHostLockFor(s: PoolHostState): Promise<void> {
    try {
      const result = await this.exec.runRemote(
        s.ssh,
        hostLockInspectShell(),
        () => {},
        HOST_LOCK_INSPECT_TIMEOUT_MS,
      );
      if (result.code === 0 && !result.timedOut && result.output.includes("__HOST_LOCK__")) {
        s.hostLock = parseHostLockInspectOutput(result.output, new Date().toISOString());
        s.hostLockRequestedAt = Date.now();
      }
    } catch {
      /* best effort */
    }
  }

  /** Hosts that could take a job with these capabilities. */
  private hostsEligibleFor(
    capabilities: string[],
    excludeHosts?: ReadonlySet<string>,
  ): PoolHostState[] {
    return this.liveHosts().filter(
      (s) => hostSatisfies(s.spec, capabilities) && !(excludeHosts?.has(s.spec.host) ?? false),
    );
  }

  /**
   * Which host dispatch would hand the next compatible job (#0706) — healthy
   * first, then load, least recently used, configured order (#0890).
   */
  private dispatchTargetFor(
    capabilities: string[],
    excludeHosts?: ReadonlySet<string>,
  ): PoolHostState | undefined {
    const eligible = this.hostsEligibleFor(capabilities, excludeHosts);
    // Never advertise a pressured host as "next" while a healthy one exists;
    // when every host is pressured the queue copy says so explicitly.
    const usable = eligible.filter((s) => !this.isPressured(s));
    return (usable.length ? usable : eligible).sort(
      (a, b) => Number(b.healthy) - Number(a.healthy) || this.compareHosts(a, b),
    )[0];
  }

  /** Host named in queue copy — only healthy, unpressured targets; omit otherwise. */
  private dispatchTargetHostForQueue(
    capabilities: string[],
    excludeHosts?: ReadonlySet<string>,
  ): string {
    const healthy = this.hostsEligibleFor(capabilities, excludeHosts).filter(
      (s) => s.healthy && !this.isPressured(s),
    );
    if (healthy.length === 0) return "";
    return healthy.sort((a, b) => this.compareHosts(a, b))[0]?.spec.host ?? "";
  }

  private notifyWaiterQueue(waiter: PoolWaiter): void {
    const idx = this.waiters.indexOf(waiter);
    if (idx === -1) return;
    const host = this.dispatchTargetHostForQueue(waiter.capabilities, waiter.excludeHosts);
    const ahead = this.queueAheadCount(waiter.capabilities, idx, waiter.excludeHosts);
    waiter.lastAhead = ahead;
    waiter.onQueue?.({
      ahead,
      host,
      ...(waiter.pressureReason ? { reason: waiter.pressureReason } : {}),
    });
  }

  /** True when two jobs could be assigned to the same host. */
  private waitersCompete(
    a: { capabilities: string[]; excludeHosts?: ReadonlySet<string> },
    b: { capabilities: string[]; excludeHosts?: ReadonlySet<string> },
  ): boolean {
    const hostsA = new Set(
      this.hostsEligibleFor(a.capabilities, a.excludeHosts).map((s) => s.spec.host),
    );
    return this.hostsEligibleFor(b.capabilities, b.excludeHosts).some((s) =>
      hostsA.has(s.spec.host),
    );
  }

  /**
   * How many runs are ahead of a queued waiter: in-flight on its eligible
   * hosts plus earlier FIFO waiters that compete for the same hosts — not
   * waiters that only need a different host (#0521 review).
   */
  private queueAheadCount(
    capabilities: string[],
    waiterIndex: number,
    excludeHosts?: ReadonlySet<string>,
  ): number {
    const active = this.hostsEligibleFor(capabilities, excludeHosts).reduce(
      (n, s) => n + this.effectiveActive(s),
      0,
    );
    let aheadWaiters = 0;
    for (let i = 0; i < waiterIndex; i++) {
      const w = this.waiters[i]!;
      if (this.waitersCompete(w, { capabilities, excludeHosts })) aheadWaiters++;
    }
    return active + aheadWaiters;
  }

  /**
   * The in-flight jobs currently holding a slot a queued waiter needs (#0897).
   * Includes host-lock holders from other processes (a standalone `repoos
   * check`) so the blocker list is complete, deduped per host + task.
   */
  private queueBlockers(waiter: PoolWaiter, now = Date.now()): RemoteQueueBlocker[] {
    const blockers: RemoteQueueBlocker[] = [];
    const seen = new Set<string>();
    for (const s of this.hostsEligibleFor(waiter.capabilities, waiter.excludeHosts)) {
      for (const run of s.activeRuns) {
        const key = `${s.spec.host}:${run.taskId}`;
        if (seen.has(key)) continue;
        seen.add(key);
        blockers.push({
          taskId: run.taskId,
          kind: run.kind ?? "checks",
          host: s.spec.host,
          startedAt: run.startedAt,
          elapsedMs: Math.max(0, now - Date.parse(run.startedAt)),
        });
      }
      for (const holder of s.hostLock?.holders ?? []) {
        const taskId = holder.taskId ?? holder.label;
        const key = `${s.spec.host}:${taskId}`;
        if (seen.has(key)) continue;
        seen.add(key);
        blockers.push({
          taskId,
          kind: remoteRunKindForLockPhase(holder.phase),
          host: s.spec.host,
          startedAt: new Date(now - holder.ageSecs * 1000).toISOString(),
          elapsedMs: holder.ageSecs * 1000,
        });
      }
    }
    return blockers.sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
  }

  /** Full queue detail for one waiter — position, wait time and blockers (#0897). */
  private queueInfoFor(waiter: PoolWaiter, now = Date.now()): RemoteQueuedRunInfo {
    const idx = this.waiters.indexOf(waiter);
    const ahead =
      idx === -1 ? 0 : this.queueAheadCount(waiter.capabilities, idx, waiter.excludeHosts);
    return {
      taskId: waiter.taskId ?? "?",
      kind: waiter.kind ?? "checks",
      host: this.dispatchTargetHostForQueue(waiter.capabilities, waiter.excludeHosts),
      position: ahead + 1,
      ahead,
      since: new Date(waiter.enqueuedAt).toISOString(),
      waitedMs: Math.max(0, now - waiter.enqueuedAt),
      blockers: this.queueBlockers(waiter, now),
    };
  }

  /** Every queued run with its position and blockers (#0897). */
  queueStatus(): RemoteQueuedRunInfo[] {
    const now = Date.now();
    return this.waiters.map((waiter) => {
      const info = this.queueInfoFor(waiter, now);
      const target = this.dispatchTargetFor(waiter.capabilities, waiter.excludeHosts);
      return { ...info, host: target?.spec.host ?? info.host };
    });
  }

  private dropIfIdle(s: PoolHostState): void {
    if (!s.removed || s.active > 0) return;
    const i = this.hosts.indexOf(s);
    if (i === -1) return;
    if (s.retryTimer) {
      clearTimeout(s.retryTimer);
      s.retryTimer = undefined;
    }
    this.hosts.splice(i, 1);
  }

  private describe(s: PoolHostState): string {
    const caps = [s.spec.os, ...(s.spec.labels ?? [])].filter(Boolean);
    return `${s.spec.host}${caps.length ? ` [${caps.join(", ")}]` : ""}`;
  }

  /** Remove a waiter (timer included); false when it already settled. */
  private settle(w: PoolWaiter): boolean {
    const i = this.waiters.indexOf(w);
    if (i === -1) return false;
    this.waiters.splice(i, 1);
    if (w.timer) clearTimeout(w.timer);
    if (w.queueHeartbeat) clearInterval(w.queueHeartbeat);
    return true;
  }

  private assign(s: PoolHostState, taskId?: string, kind?: RemoteRunKind): HostSlot {
    s.active++;
    // Starting a run counts as use for the LRU tie-break (#0890) even before it
    // finishes, so sequential short checks rotate immediately.
    this.markUsed(s);
    // Attribute the run to this host with its start time (#0564): the Remote
    // runners tab shows "#0564 · 2m 10s", and release() removes exactly this
    // entry (a host may run several jobs at once).
    const run: ActiveRemoteRun = {
      taskId: taskId ?? "?",
      startedAt: new Date().toISOString(),
      kind: kind ?? "checks",
    };
    s.activeRuns.push(run);
    let released = false;
    const releaseSlot = (): void => {
      if (released) return;
      released = true;
      s.active = Math.max(0, s.active - 1);
      const i = s.activeRuns.indexOf(run);
      if (i !== -1) s.activeRuns.splice(i, 1);
      if (run.container) s.liveContainerNames.delete(run.container);
      this.dropIfIdle(s);
      this.dispatch();
    };
    run.releaseSlot = releaseSlot;
    return {
      host: s.spec,
      ssh: s.ssh,
      limit: s.limit,
      setContainer: (name: string) => {
        if (run.container && run.container !== name) s.liveContainerNames.delete(run.container);
        run.container = name;
        s.liveContainerNames.add(name);
      },
      setRunPaths: (paths: RemoteRunPaths) => {
        run.bundle = paths.bundle;
        run.artifacts = paths.artifacts;
      },
      release: releaseSlot,
    };
  }

  /** Hand freed slots to the earliest compatible waiter (FIFO, skipping none
   *  that cannot run yet — a macos-only waiter never blocks a linux job). */
  private dispatch(): void {
    for (let i = 0; i < this.waiters.length;) {
      const w = this.waiters[i]!;
      const free = this.liveHosts()
        .filter(
          (s) =>
            this.hostHasCapacity(s) &&
            hostSatisfies(s.spec, w.capabilities) &&
            !(w.excludeHosts?.has(s.spec.host) ?? false),
        )
        .sort((a, b) => this.compareHosts(a, b))[0];
      if (!free) {
        i++;
        continue;
      }
      this.settle(w);
      w.resolve(this.assign(free, w.taskId, w.kind));
    }
    if (this.waiters.length > 0 && this.liveHosts().some((s) => s.healthy && this.isPressured(s))) {
      this.armPressureRetry();
    }
  }

  /** Single-flight prerequisite probe; sets health + detail on the host. */
  private async probe(s: PoolHostState): Promise<void> {
    if (s.probing) return s.probing;
    s.probing = this.doProbe(s)
      .finally(() => {
        s.probing = undefined;
      })
      .then(() => {
        // This probe's result is now final and `probing` no longer masks the
        // host: if it exhausted the retry cap, queued runs waiting only on
        // dead hosts must be settled now (#0521 review — without this they
        // hang forever once the retry chain stops).
        if (!s.healthy && s.healthFails >= MAX_HEALTH_RETRIES) this.settleHopelessWaiters();
      });
    return s.probing;
  }

  private async doProbe(s: PoolHostState): Promise<void> {
    let ok = false;
    let detail = "";
    try {
      const res = await this.exec.runRemote(
        s.ssh,
        prereqProbeCommand(
          hostRunner(s.spec),
          this.containerImage,
          this.requiredTools,
          this.customCommand,
        ),
        () => {},
        this.probeTimeoutMs,
      );
      s.validateScriptMirrorSupported = parseValidateScriptMirrorSupport(res.output);
      s.validateScriptCommandSupported = parseValidateScriptCommandSupport(res.output);
      ok =
        res.code === 0 &&
        res.output.includes(PREREQ_OK_TOKEN) &&
        (!this.customCommand || s.validateScriptCommandSupported);
      if (ok) {
        if (!s.validateScriptMirrorSupported) {
          this.logger?.system(
            "info",
            `remote validation host ${s.spec.host}: runner script is old (no mirror upload); using full bundles until ${VALIDATE_SCRIPT} is updated`,
          );
        }
      }
      if (!ok) {
        const why = tail(res.output, 5, 600);
        detail =
          this.customCommand && !s.validateScriptCommandSupported
            ? `installed runner script does not support remoteValidation.command; update it with ${validateScriptInstallCommand(s.ssh.user, s.spec.host, hostRunner(s.spec))}`
            : formatProbeReachabilityDetail(
                `prerequisite check failed (exit ${res.code ?? "signal"}): ${why}`,
              );
      }
    } catch (e) {
      detail = formatProbeReachabilityDetail(`prerequisite check failed: ${(e as Error).message}`);
    }
    s.probed = true;
    if (ok) {
      s.healthy = true;
      s.detail = undefined;
      s.healthFails = 0;
      s.retryAt = 0;
      this.logger?.system("info", `remote validation host ${s.spec.host} is ready`);
    } else {
      s.healthy = false;
      s.detail = detail;
      s.healthFails++;
      s.retryAt = Date.now() + this.healthRetryMs;
      this.logger?.system("warn", `remote validation host ${s.spec.host}: ${detail}`);
    }
  }

  /**
   * One more probe for a dead host while somebody is waiting on it. Once the
   * retry cap is hit, no timer will ever fire for this host again — settle any
   * queued run left with no recoverable host at all (#0521 review).
   */
  private armHealthRetry(s: PoolHostState): void {
    if (s.healthy) return;
    if (s.healthFails >= MAX_HEALTH_RETRIES) {
      this.settleHopelessWaiters();
      return;
    }
    if (s.retryTimer) return;
    const delay = Math.max(0, s.retryAt - Date.now());
    s.retryTimer = setTimeout(() => {
      s.retryTimer = undefined;
      if (s.healthy || this.waiters.length === 0) return;
      void this.probe(s).then(() => {
        if (s.healthy) this.dispatch();
        else this.armHealthRetry(s);
      });
    }, delay);
    s.retryTimer.unref?.();
  }

  /**
   * Reject queued runs that can never start (#0521 review): every host
   * eligible for them has exhausted its probe retries, so nothing will ever
   * dispatch them. They fail transiently with {@link HostsUnavailableError} —
   * callers with no deadline of their own (`release.ts`, and close-out in
   * `integration-orchestrator.ts` when `closeOut.timeoutMs = 0`; close-out
   * otherwise passes its pipeline deadline, #0573) would otherwise await a
   * slot forever. A waiter with ANY still-recoverable eligible host — healthy,
   * still inside its retry budget, or mid-probe — stays queued.
   */
  private settleHopelessWaiters(): void {
    for (const w of [...this.waiters]) {
      // Usable = eligible AND not excluded by this waiter (#0632): a queued
      // failover retry can never be served from a host it was told to skip,
      // so exhaustion of its usable hosts settles it even if excluded hosts
      // are still healthy.
      const eligible = this.hostsEligibleFor(w.capabilities, w.excludeHosts);
      const hopeless =
        eligible.length > 0 &&
        eligible.every((s) => !s.healthy && !s.probing && s.healthFails >= MAX_HEALTH_RETRIES);
      if (!hopeless) continue;
      if (!this.settle(w)) continue;
      this.logger?.system(
        "warn",
        `remote validation: cancelling a queued run — every eligible host ` +
          `(${eligible.map((s) => s.spec.host).join(", ")}) exhausted its ` +
          `${MAX_HEALTH_RETRIES} probe retries`,
      );
      w.reject(
        new HostsUnavailableError(
          `no usable remote host for ${describeCapabilities(w.capabilities)} — ` +
            `${eligible.map((s) => `${s.spec.host}: ${s.detail ?? "unreachable"}`).join("; ")} ` +
            `(gave up after ${MAX_HEALTH_RETRIES} failed probes — retry once a host is back)`,
        ),
      );
    }
  }

  /**
   * After a live host-list change, fail waiters that no remaining host can
   * satisfy (same non-retryable error as acquire-time mismatch).
   */
  private settleIneligibleWaiters(): void {
    for (const w of [...this.waiters]) {
      const live = this.liveHosts();
      if (live.length === 0) {
        if (!this.settle(w)) continue;
        w.reject(new NoEligibleHostError("remoteValidation.tailscaleHost is not configured"));
        continue;
      }
      // Exclusions count (#0632): if a queued failover retry's usable hosts
      // were all removed from config, no remaining host can ever serve it —
      // the capability check alone would leave it waiting on a host it must
      // not be assigned.
      if (this.hostsEligibleFor(w.capabilities, w.excludeHosts).length > 0) continue;
      if (!this.settle(w)) continue;
      w.reject(
        new NoEligibleHostError(
          `no remote host provides ${describeCapabilities(w.capabilities)} ` +
            `(configured: ${live.map((s) => this.describe(s)).join(", ")}) — ` +
            "add a [[remoteValidation.tailscaleHosts]] row whose `os` or `labels` provide it",
        ),
      );
    }
  }
}

/** Knobs the pool takes from the runner (tests shrink these). */
export interface HostPoolOptions {
  exec: RemoteExecDeps;
  logger?: Logger;
  /** Repo root for task remote-event recording during background reaps. */
  root?: string;
  /** SSH key path; omitted → SSH default resolution (agent, ~/.ssh/config). */
  keyPath?: string;
  probeTimeoutMs?: number;
  healthRetryMs?: number;
  /** Periodic re-probe of unhealthy hosts; 0 disables the timer (#0683). */
  backgroundProbeIntervalMs?: number;
  /** How long a memory-pressure sample stays valid (#0901). Default 30s. */
  pressureCacheMs?: number;
  /** Injected pressure sampler (tests); default SSH probe (#0901). */
  pressureProbe?: HostPressureProbe;
  /** Live runner-health enablement + thresholds (#0901). */
  pressureOptions?: () => HostPressureOptions;
}

/**
 * The history outcome for a validate() summary (#0564 review): a deadline
 * that passed mid-dispatch marks its summary `cancelled`, and the row must
 * say `cancelled` — the Runs tab exists to tell "the gate was cancelled"
 * apart from "the gate caught something".
 */
function classifyRunOutcome(summary: CheckSummary): CheckRunOutcome {
  if (summary.ok) return "pass";
  if (summary.hung) return "hung";
  if (summary.cancelled) return "cancelled";
  if (summary.infraFailure) return "infra";
  return "fail";
}

/** True when validate()'s host-retry loop may lease another runner (#0917). */
export function remoteValidationMayRetryOnAnotherHost(summary: CheckSummary): boolean {
  if (summary.ok || summary.cancelled || summary.preferLocalGate) return false;
  return summary.transient === true;
}

/**
 * Record one remote validation run in the durable check-run history (#0564).
 *
 * One row per `validate()` invocation — dispatch failures included, with a
 * null machine when the run never reached a host. Pseudo task ids ("release",
 * "checks-test-suite") record task-less; their phase tells the story. The
 * scope is 'full' unless the run used changed-path tests (#0695). Fail-soft:
 * history is observability, never a gate input.
 *
 * The store root is derived from this project (config.root), never from an
 * inherited `REPOOS_CHECK_STORE_ROOT` that names another checkout (#0870) — a
 * standalone `repoos check` dispatching its remote half resolves to the MAIN
 * checkout before dispatching, so the row lands in the history the server
 * reads instead of the worktree's own file.
 */
function recordRemoteRunHistory(
  config: RepoOSConfig,
  opts: ValidateOptions,
  startedAt: number,
  machine: string | null,
  outcome: CheckRunOutcome,
  detail?: string | null,
  summary?: CheckSummary,
): void {
  try {
    const storeRoot = resolveCheckStoreRoot(config.root, process.env);
    // #0870: a remote row's task id comes from task metadata, not a process
    // env, so validate it against the project's own task files. A polluted id
    // (or one from another project) is recorded task-less, never as this
    // project's task.
    const taskId = validateCheckTaskId(
      {},
      storeRoot,
      config.workDir,
      /^\d+$/.test(opts.taskId) ? opts.taskId : null,
    );
    const meta = summary
      ? remoteRunHistoryMeta(outcome, {
          output: summary.output,
          detail: detail ?? summary.detail,
          transient: summary.transient,
          configError: summary.configError,
          cancelled: summary.cancelled,
          infraFailure: summary.infraFailure,
        })
      : remoteRunHistoryMeta(outcome, { detail: detail ?? null });
    getCheckStore(storeRoot, config.cacheDir).record({
      taskId,
      phase: opts.phase ?? "pre-review",
      candidateSha: opts.candidateSha,
      worktree: opts.worktreePath,
      reuseContext:
        opts.reuseContext?.candidateSha === opts.candidateSha
          ? { mainSha: opts.reuseContext.mainSha, mergeBase: opts.reuseContext.mergeBase }
          : null,
      machine,
      remote: true,
      scope:
        summary?.remoteTestScopeRef != null && summary.remoteTestScopeRef !== ""
          ? `changed:${summary.remoteTestScopeRef}`
          : "full",
      startedAt: new Date(startedAt).toISOString(),
      durationMs:
        outcome === "cancelled" || outcome === "hung" ? null : Math.max(0, Date.now() - startedAt),
      outcome,
      failedStep: meta.failedStep,
      skippedSteps: [],
      detail: detail ?? null,
      failedTests: meta.failedTests,
      steps: stepTimingsFromOutput(summary?.output ?? ""),
      testFileTimings: summary?.testFileTimings ?? testFileTimings(summary?.output ?? ""),
      // Case timings arrive as structured reporter events on the live stream;
      // never reconstruct them from the bounded human-readable output tail.
      testCaseTimings: summary?.testCaseTimings ?? [],
    });
  } catch {
    /* never fail the gate on a history write */
  }
}

/**
 * Runs the validation gate on one or more persistent machines reachable via
 * Tailscale (#0521). No VM provisioning — the hosts are always there. Each job
 * runs inside a fresh Docker/Podman container (`docker run --rm`, Linux) or
 * natively (macOS `validate.sh`), with a persistent bun-cache for speed.
 *
 * Dispatch goes through {@link TailscaleHostPool}: every eligible host gets its
 * own cap, jobs queue only when all of them are busy, an unreachable or
 * misconfigured host is skipped (and re-probed later) instead of failing jobs,
 * and a job's `runsOn` capabilities decide which hosts may take it. The
 * host-side lock in the remote command enforces the same cap across processes
 * (standalone `repoos check` vs the server), and a queued job cancels itself
 * at the caller's deadline rather than holding its slot.
 */
export class TailscaleRunner implements RemoteValidator {
  private readonly captureCancelGeneration = new Map<string, number>();

  async cancelBrowserCaptures(taskId: string): Promise<void> {
    this.captureCancelGeneration.set(taskId, (this.captureCancelGeneration.get(taskId) ?? 0) + 1);
    const runs = this.pool.cancelCaptureRuns(taskId);
    const killFailures: string[] = [];
    for (const { host, run } of runs) {
      if (!run.container) continue;
      const container = run.container;
      this.captureUploadAbort.get(container)?.();
      const killRes = await execRemoteWithHardDeadline(
        this.exec,
        host,
        killContainerCommand(container),
        () => {},
        HANG_KILL_TIMEOUT_MS,
      ).catch(() => ({ code: null, output: "", timedOut: true }));
      if (killRes.timedOut || killRes.code !== 0) {
        const why = killRes.timedOut
          ? "remote kill ssh timed out"
          : tail(killRes.output, 1, 200) || `exit ${killRes.code}`;
        killFailures.push(`${container} on ${host.ip}: ${why}`);
      } else {
        this.activeRunAbort.get(container)?.abort();
        this.activeRunSettle.get(container)?.settle({ code: null, output: "", timedOut: false });
      }
    }
    if (runs.length === 0) return;
    const killFailed = killFailures.length > 0;
    const message = killFailed
      ? `browser capture cancellation failed after handoff failure — ${killFailures.join("; ")}`
      : "cancelled outstanding browser captures after handoff failure";
    appendRemoteValidationEvent(this.config.root, taskId, {
      level: "warn",
      phase: "run",
      message,
      ...(killFailed ? { infra: true } : {}),
    });
    this.logger?.integration(taskId, "warn", message, killFailed ? { transient: true } : undefined);
  }

  private readonly exec: RemoteExecDeps;
  private readonly timings: RunnerTimings;
  private readonly keyPath: string;
  private readonly pool: TailscaleHostPool;
  /** SIGKILL the in-flight validate SSH, keyed by container name + generation (#0739). */
  private readonly activeRunAbort = new Map<string, { generation: number; abort: () => void }>();
  /** In-flight bundle upload abort, keyed by task id (#0917). */
  private readonly uploadAbortByTask = new Map<string, () => void>();
  private readonly captureUploadAbort = new Map<string, () => void>();
  private readonly linkProbe?: (host: RemoteHost) => Promise<LinkProbeResult>;
  /** Resolve the validate() transport race after hang recovery (#0739). */
  private readonly activeRunSettle = new Map<
    string,
    { generation: number; settle: (r: RemoteExecResult) => void }
  >();
  private runAbortGeneration = 0;
  private readonly activeRunRegistry = new ActiveRemoteRunRegistry();

  constructor(
    private readonly config: RepoOSConfig,
    private readonly logger?: Logger,
    deps?: {
      exec?: RemoteExecDeps;
      timings?: Partial<RunnerTimings>;
      /** Injected host pressure sampler (tests) (#0901). */
      pressureProbe?: HostPressureProbe;
      /** Override the pressure sample cache for tests (#0901). */
      pressureCacheMs?: number;
      /** Override enablement/thresholds (tests); defaults to live config. */
      pressureOptions?: () => HostPressureOptions;
      /** Override link probe (tests) (#0917). */
      linkProbe?: (host: RemoteHost) => Promise<LinkProbeResult>;
    },
  ) {
    this.exec = deps?.exec ?? defaultRemoteExec();
    // Injected exec doubles cannot reach a real host — stub a fast link (#0917).
    this.linkProbe =
      deps?.linkProbe ??
      (deps?.exec ? async () => ({ ok: true, rttMs: 5, throughputBps: 5_000_000 }) : undefined);
    this.timings = { ...DEFAULT_TIMINGS, ...deps?.timings };
    this.keyPath = process.env.REPOOS_REMOTE_SSH_KEY ?? "";
    this.pool = new TailscaleHostPool(config.remoteValidation, {
      exec: this.exec,
      logger,
      root: config.root,
      keyPath: this.keyPath,
      probeTimeoutMs: this.timings.probeTimeoutMs,
      healthRetryMs: this.timings.healthRetryMs,
      backgroundProbeIntervalMs: this.timings.backgroundProbeIntervalMs,
      pressureProbe: deps?.pressureProbe,
      pressureCacheMs: deps?.pressureCacheMs,
      pressureOptions:
        deps?.pressureOptions ??
        (() => ({
          enabled: runnerHealthCheckEnabled(this.config),
          thresholds: pressureThresholds(this.config),
        })),
    });
    if (config.remoteValidation?.enabled) {
      this.pool.startBackgroundProbing();
    }
  }

  logPath(taskId: string): string {
    return join(this.config.root, ".repoos", "logs", "remote-validation", `${taskId}.log`);
  }

  /** Structured events for the Debug tab (#0568). */
  remoteEvents(taskId: string): RemoteValidationEvent[] {
    return readRemoteValidationEvents(this.config.root, taskId);
  }

  private appendLog(taskId: string, text: string): void {
    try {
      const p = this.logPath(taskId);
      mkdirSync(join(this.config.root, ".repoos", "logs", "remote-validation"), {
        recursive: true,
      });
      appendFileSync(p, redactSecrets(text));
    } catch {
      /* best effort */
    }
  }

  /** Append a structured event when a task id is known (best-effort). */
  private record(ctx: RemoteEventContext, event: Omit<RemoteValidationEvent, "at">): void {
    if (!ctx.taskId) return;
    appendRemoteValidationEvent(this.config.root, ctx.taskId, {
      ...event,
      host: event.host ?? ctx.host,
      exitCode: event.exitCode ?? ctx.exitCode,
    });
  }

  private infraFail(detail: string, ctx: RemoteEventContext = {}): CheckSummary {
    this.logger?.system("warn", `remote validation unavailable: ${detail}`);
    this.record(ctx, {
      level: "warn",
      phase: ctx.phase ?? "result",
      message: `remote validation unavailable: ${detail}`,
      infra: true,
    });
    return {
      ok: false,
      stage: "check",
      transient: true,
      infraFailure: true,
      detail: `remote validation unavailable: ${detail}`,
    };
  }

  /**
   * Deliberate skip of remote upload/run — fall back locally without trying
   * other hosts (#0917).
   */
  private preferLocalGateFail(detail: string, ctx: RemoteEventContext = {}): CheckSummary {
    this.logger?.system("info", detail);
    this.record(ctx, {
      level: "info",
      phase: ctx.phase ?? "dispatch",
      message: detail,
      infra: false,
    });
    return {
      ok: false,
      stage: "check",
      transient: true,
      infraFailure: true,
      preferLocalGate: true,
      detail,
    };
  }

  /**
   * Configuration/routing failure → NON-retryable CheckSummary (#0521 review).
   * `NoEligibleHostError` means no configured host provides a capability the
   * job requires — a misconfiguration, not transient infra: retrying cannot
   * fix it, and with `fallbackToLocal = true` a transient summary made the
   * pre-review gate silently run the FULL gate locally instead of failing
   * clearly on the wrong machine. An UNREACHABLE host stays transient
   * (`infraFail`): that genuinely can recover on its own.
   */
  private configFail(detail: string, ctx: RemoteEventContext = {}): CheckSummary {
    this.logger?.system("error", `remote validation cannot run: ${detail}`);
    this.record(ctx, {
      level: "error",
      phase: ctx.phase ?? "dispatch",
      message: `remote validation cannot run: ${detail}`,
      infra: false,
      configError: true,
    });
    return {
      ok: false,
      stage: "check",
      transient: false,
      configError: true,
      detail: `remote validation cannot run: ${detail}`,
    };
  }

  /** Per-host pool state for the status endpoint (#0521). */
  hostStatus(): RemoteHostStatus[] {
    const status = this.pool.status();
    const runs = this.activeRunRegistry.list();
    if (runs.length === 0) return status;
    const now = Date.now();
    for (const host of status) {
      for (const run of host.activeRuns ?? []) {
        const info =
          runs.find((r) => r.taskId === run.taskId && r.startedAt === run.startedAt) ??
          runs.find((r) => r.taskId === run.taskId);
        if (!info) continue;
        run.kind = info.kind ?? run.kind;
        run.stage = info.stage;
        run.elapsedMs = Math.max(0, now - Date.parse(info.startedAt));
        run.phases = info.phases;
      }
    }
    return status;
  }

  /** Every queued validation with its position and blockers (#0897). */
  queueStatus(): RemoteQueuedRunInfo[] {
    return this.pool.queueStatus();
  }

  /** Live run + queue detail for one task, for the task drawer (#0897). */
  taskActivity(taskId: string): RemoteTaskActivity | null {
    const queue = this.pool.queueStatus().find((q) => q.taskId === taskId) ?? null;
    return taskActivityFromRegistry(this.activeRunRegistry, taskId, queue);
  }

  /** Sample runner memory pressure for the Runners tab / `repoos runners` (#0901). */
  refreshHostPressure(opts: { force?: boolean } = {}): void {
    this.pool.refreshHostPressure(opts);
  }

  /** In-flight runs with their current stage, for the slow-run detector (#0720). */
  activeRemoteRuns(): ActiveRemoteRunInfo[] {
    return this.activeRunRegistry.list();
  }

  /**
   * Record/advance the stage of one in-flight remote run. `null` clears the
   * entry when the run finishes (or its host slot is released without a result).
   */
  private setActiveRunStage(info: ActiveRemoteRunInfo | null, taskId: string): void {
    this.activeRunRegistry.set(info, taskId);
  }

  refreshHostStats(): void {
    this.pool.refreshServerStats();
  }

  refreshHostLocks(): void {
    this.pool.refreshHostLocks();
  }

  /** Kill a hung run's container on its host (#0729). */
  async killHungValidation(taskId: string): Promise<{ ok: boolean; detail: string }> {
    this.uploadAbortByTask.get(taskId)?.();
    this.uploadAbortByTask.delete(taskId);
    const result = await this.pool.killHungRun(taskId, async (host, container) => {
      const evidence = await this.captureHangEvidence(host, container).catch(() => ({
        logs: "(capture failed)",
        state: "(capture failed)",
      }));
      appendRemoteValidationEvent(this.config.root, taskId, {
        level: "warn",
        phase: "run",
        message: `operator requested removal of hung container ${container} on ${host.ip}`,
        host: host.ip,
        infra: true,
        hangEvidence: {
          condition: "manual-kill",
          containerLogs: newestHangLogOutput(evidence.logs),
          containerState: evidence.state,
        },
      });
    });
    if (result.ok && result.container) {
      const container = result.container;
      if (result.ok) {
        this.activeRunAbort.get(container)?.abort();
        this.activeRunSettle.get(container)?.settle({ code: null, output: "", timedOut: false });
      }
    }
    return result;
  }

  /**
   * Bounded hang recovery: kill the container, scrub bundle/artifacts, abort the
   * main SSH, and release the pool slot (#0739).
   */
  private async captureHangEvidence(
    host: RemoteHost,
    containerName: string,
  ): Promise<{ logs: string; state: string }> {
    const logsCmd = `docker logs --tail 100 ${shellQuote(containerName)} 2>&1 || echo "(logs unavailable)"`;
    // State-only output keeps the evidence legible and bounded without
    // truncating the JSON header that explains the fields.
    const stateCmd = `docker inspect --format '{{json .State}}' ${shellQuote(containerName)} 2>&1 || echo "(state unavailable)"`;

    const logsRes = await execRemoteWithHardDeadline(
      this.exec,
      host,
      logsCmd,
      () => {},
      5000, // short deadline for capture
    ).catch(() => ({ timedOut: false, output: "(logs timed out)" }));

    const stateRes = await execRemoteWithHardDeadline(
      this.exec,
      host,
      stateCmd,
      () => {},
      5000, // short deadline for capture
    ).catch(() => ({ timedOut: false, output: "(state timed out)" }));

    return {
      logs: logsRes.output || "(no logs)",
      state: stateRes.output || "(no state)",
    };
  }

  private async finalizeHungKill(opts: {
    host: RemoteHost;
    containerName: string;
    paths: RemoteRunPaths;
    taskId: string;
    abortMain: () => void;
    releaseSlot: () => void;
    settleMain: (removed: boolean) => void;
    hangCondition?: "stream-silent" | "host-idle" | "container-inactive";
  }): Promise<void> {
    // Capture evidence before killing (#1049)
    const evidence = await this.captureHangEvidence(opts.host, opts.containerName).catch(() => ({
      logs: "(capture failed)",
      state: "(capture failed)",
    }));

    let killTimedOut = false;
    let killCode: number | null = null;
    try {
      const killRes = await execRemoteWithHardDeadline(
        this.exec,
        opts.host,
        killContainerCommand(opts.containerName),
        () => {},
        this.timings.hangKillTimeoutMs,
      );
      killTimedOut = killRes.timedOut;
      killCode = killRes.code;
    } catch {
      // A failed SSH call is not evidence that Docker removed the container.
      killCode = null;
    }
    const removed = !killTimedOut && killCode === 0;
    if (removed) {
      void execRemoteWithHardDeadline(
        this.exec,
        opts.host,
        remoteRunCleanupCommand(opts.paths),
        () => {},
        this.timings.hangKillTimeoutMs,
      ).catch(() => undefined);
    }

    // Record hang event with evidence (#1049)
    const condition = opts.hangCondition ?? "stream-silent";
    const conditionLabel =
      condition === "host-idle"
        ? "host idle"
        : condition === "container-inactive"
          ? "container inactive"
          : "stream silent";
    appendRemoteValidationEvent(this.config.root, opts.taskId, {
      level: "warn",
      phase: "run",
      message: `${killTimedOut || killCode !== 0 ? "failed to kill" : "killed"} as hung (output stream silent; ${conditionLabel}) on ${opts.host.ip}`,
      host: opts.host.ip,
      infra: true,
      hangEvidence: {
        condition,
        // `docker logs --tail 100` already bounds the captured lines. Keep its
        // end so a long line cannot hide the most recent output; State is
        // formatted to a compact object above and kept intact.
        containerLogs: newestHangLogOutput(evidence.logs),
        containerState: evidence.state,
      },
    });

    if (killTimedOut) {
      this.pool.markUnhealthy(
        opts.host.ip,
        `hang kill for #${opts.taskId} timed out after ${this.timings.hangKillTimeoutMs / 1000}s`,
      );
      this.logger?.system(
        "warn",
        `remote validation hang kill for #${opts.taskId} on ${opts.host.ip} timed out`,
      );
    } else if (killCode !== 0) {
      this.pool.markUnhealthy(
        opts.host.ip,
        `hang kill for #${opts.taskId} failed: docker rm exited ${killCode ?? "?"}`,
      );
      this.logger?.system(
        "warn",
        `remote validation hang kill for #${opts.taskId} on ${opts.host.ip} failed (exit ${killCode})`,
      );
    }
    if (!removed) return;
    opts.abortMain();
    opts.releaseSlot();
    opts.settleMain(true);
  }

  /**
   * Rebuild the dispatch pool from the (already mutated) config object so a
   * Settings save takes effect without restarting the server (#0521 review).
   */
  applyConfig(): void {
    this.pool.sync(this.config.remoteValidation);
    this.pool.startBackgroundProbing();
  }

  async validate(opts: ValidateOptions): Promise<CheckSummary> {
    const generation = this.captureCancelGeneration.get(opts.taskId) ?? 0;
    const captureCancelled = (): boolean =>
      !!opts.browserCapture && (this.captureCancelGeneration.get(opts.taskId) ?? 0) !== generation;
    const cancelled = (): CheckSummary => ({
      ...this.infraFail("browser capture cancelled after handoff failure", {
        taskId: opts.taskId,
        phase: "dispatch",
      }),
      cancelled: true,
    });
    const rv = this.config.remoteValidation ?? {};
    const startedAt = Date.now();
    const dispatch = { taskId: opts.taskId, phase: "dispatch" as const };
    if (!rv.enabled) {
      // The Hetzner runner records an infra row for this same condition
      // (validate() falls through to runValidation, which fails on the
      // disabled config) — record one here too, with no machine, instead of
      // returning before anything is written (0564 review: keep the two
      // providers consistent so a dispatch attempt never vanishes).
      recordRemoteRunHistory(
        this.config,
        opts,
        startedAt,
        null,
        "infra",
        "remote validation is disabled",
      );
      return this.infraFail("remote validation is disabled", dispatch);
    }
    const capabilities = (opts.capabilities ?? []).map((c) => c.trim()).filter(Boolean);
    const emit = (s: string): void => {
      this.appendLog(opts.taskId, s);
      opts.onChunk?.(s);
    };

    // Dispatch: an idle eligible host, or a FIFO queue that respects the
    // caller's deadline. Pool failures split two ways (#0521 review): a
    // MISCONFIGURATION (no host provides what the job needs) is non-retryable
    // so `fallbackToLocal` can't swallow it; a dead host or an expired deadline
    // is transient infra — never a red gate.
    const hostCount = resolveRemoteHosts(rv).length;
    const retryEnabled =
      rv.retryOtherHosts === true && rv.provider === "tailscale" && hostCount >= 2;
    // One attempt per configured host: acquire() excludes every host this run
    // already tried (#0632), so each iteration leases a host that has not run
    // yet, and the pool's HostsUnavailableError ends the loop early when the
    // capability-eligible pool is smaller than the configured one.
    const maxAttempts = retryEnabled ? Math.max(1, hostCount) : 1;
    const triedHosts = new Set<string>();
    let lastSummary: CheckSummary | null = null;
    // Memory-pressure notices from skips/failed hosts (#0901). Carried on the
    // final summary even when another host passes, so the task activity and the
    // drawer can show why a host was skipped and how a human fixes it.
    const notices: RunnerHealthNotice[] = [];
    const noticedHosts = new Set<string>();
    const notePressure = (notice: RunnerHealthNotice | null): void => {
      if (!notice || noticedHosts.has(notice.host)) return;
      noticedHosts.add(notice.host);
      notices.push(notice);
      emit(`\n[${notice.message}]\n`);
      appendRemoteValidationEvent(this.config.root, opts.taskId, {
        level: "warn",
        phase: "dispatch",
        message: notice.message,
        host: notice.host,
        fix: notice.fix,
      });
    };
    const withNotices = (summary: CheckSummary): CheckSummary =>
      notices.length
        ? { ...summary, runnerNotices: [...(summary.runnerNotices ?? []), ...notices] }
        : summary;

    // Slot-wait observation (#1276): an observer that throws never changes the run.
    const notifySlot = (state: RemoteSlotState): void => {
      try {
        opts.onSlotState?.(state);
      } catch {
        /* observation only */
      }
    };

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      let slot: HostSlot;
      try {
        slot = await this.pool.acquire(capabilities, {
          taskId: opts.taskId,
          kind: opts.kind ?? remoteRunKindForPhase(opts.phase),
          deadlineAt: opts.deadlineAt,
          isCancelled: captureCancelled,
          // Failover guarantee: the pool never hands back a host this run
          // already tried, so a retry cannot re-run the failed host.
          excludeHosts: [...triedHosts],
          // A healthy host skipped for memory pressure is a visible event,
          // never a silent choice that leaves a branch test red.
          onPressureSkip: notePressure,
          onQueue: ({ ahead, host, reason }) => {
            const base = formatRemotePoolQueueMessage(
              { ahead, host, position: ahead + 1 },
              capabilities,
            );
            const note = reason ? `${base}\n[waiting: ${reason}]\n` : base;
            emit(note);
            appendRemoteValidationEvent(this.config.root, opts.taskId, {
              level: "info",
              phase: "queued",
              message: note.trim(),
            });
            notifySlot({ state: "queued" });
          },
        });
        notifySlot({ state: "acquired", host: slot.host.host });
      } catch (e) {
        if (captureCancelled()) return cancelled();
        const detail = e instanceof Error ? e.message : String(e);
        emit(`[remote validation not started: ${detail}]\n`);
        const outcome = e instanceof QueueDeadlineError ? "cancelled" : "fail";
        if (lastSummary) {
          // A retry could not start — every other eligible host is spent
          // (HostsUnavailableError), unreachable, or the caller's deadline
          // expired while the retry queued. Deliberate (#0632 review): the
          // run's result stays the last attempt's real summary — a transient
          // failure the caller's fallback/retryable handling understands —
          // rather than a fresh synthesized infra error discarding what
          // actually happened. The failed dispatch still gets its history row.
          recordRemoteRunHistory(this.config, opts, startedAt, null, outcome, detail);
          appendRemoteValidationEvent(this.config.root, opts.taskId, {
            level: "warn",
            phase: "dispatch",
            message: detail,
          });
          return withNotices(lastSummary);
        }
        recordRemoteRunHistory(this.config, opts, startedAt, null, outcome, detail);
        if (e instanceof NoEligibleHostError) {
          return withNotices(this.configFail(detail, dispatch));
        }
        return withNotices(this.infraFail(detail, dispatch));
      }

      try {
        if (captureCancelled()) return cancelled();
        // The pool's exclusion guarantees a host this run has not tried yet.
        triedHosts.add(slot.host.host);
        let summary = await this.runValidation(
          opts,
          slot,
          capabilities,
          startedAt,
          captureCancelled,
        );
        if (captureCancelled()) return cancelled();
        // A gate failure while the host was thrashing is infra, not a branch
        // test failure (#0901): re-sample pressure and, when it matches the
        // signature, mark the run transient so it retries on another healthy
        // host (or falls back) instead of reporting red tests.
        if (!summary.ok && !summary.cancelled) {
          const health = await this.pool.refreshPressureFor(slot.host.host, true);
          const failureNotice = health
            ? runnerHealthNotice(slot.host.host, health, "failed")
            : null;
          if (failureNotice) {
            notePressure(failureNotice);
            summary = {
              ...summary,
              transient: true,
              infraFailure: true,
              detail:
                `${summary.detail ?? "the remote run failed"} — NOT a branch test failure: ` +
                `${failureNotice.reason}. Fix: ${failureNotice.fix}.`,
            };
          }
        }
        summary = withNotices(summary);
        recordRemoteRunHistory(
          this.config,
          opts,
          startedAt,
          slot.host.host,
          classifyRunOutcome(summary),
          summary.detail,
          summary,
        );
        lastSummary = summary;
        // Retry only on a transient failure with untried hosts left, and never
        // after a deadline cancellation — the caller has no time budget for
        // another host anyway. Non-transient results (a real red gate,
        // configError) are the branch's fault, not infra, and never retry.
        if (
          remoteValidationMayRetryOnAnotherHost(summary) &&
          retryEnabled &&
          triedHosts.size < maxAttempts
        ) {
          const retryNote = summary.infraFailure
            ? `retrying on another host after host problem on ${slot.host.host}`
            : `retrying on another host after transient failure on ${slot.host.host}`;
          emit(`\n[${retryNote}]\n`);
          appendRemoteValidationEvent(this.config.root, opts.taskId, {
            level: "warn",
            phase: "run",
            message: retryNote,
            host: slot.host.host,
          });
          // The failure is what the next attempt's record shows as the reason
          // it is running again (#1276); the retry note alone says nothing about it.
          try {
            opts.onRetry?.(summary.detail ?? retryNote);
          } catch {
            /* observation only */
          }
          continue; // the slot releases in `finally`
        }
        return summary;
      } finally {
        // Try to release; the guard inside release() prevents double-release.
        try {
          slot.release();
        } catch {
          /* best effort */
        }
      }
    }
    // Unreachable while exclusion holds (the final attempt always returns) —
    // kept as a backstop so the loop can never fall through without a result.
    return withNotices(
      lastSummary ??
        this.infraFail("remote validation retry loop exhausted", {
          taskId: opts.taskId,
          phase: "result",
        }),
    );
  }

  private async runValidation(
    opts: ValidateOptions,
    slot: HostSlot,
    capabilities: string[],
    queueStartedAt?: number,
    captureCancelled: () => boolean = () => false,
  ): Promise<CheckSummary> {
    const rv = this.config.remoteValidation ?? {};
    const host = slot.ssh;
    const paths = remoteRunPaths(opts.taskId);
    // Unique per run so a hang kills exactly this run's container (#0729).
    const containerName = validateContainerName(paths.artifacts.split("/").pop() ?? opts.taskId);
    slot.setContainer?.(containerName);
    slot.setRunPaths?.(paths);
    // Config `remoteValidation.hangIdleMinutes` wins; the injectable timing is
    // the test/fallback knob (#0729).
    const hangIdleMinutes = rv.hangIdleMinutes ?? this.timings.hangIdleMinutes;
    const startedAt = Date.now();
    let remoteTestRef: string | null = null;
    const fileTimingCollector = new TestFileTimingCollector();
    const caseTimingCollector = new TestCaseTimingCollector();
    const withScope = (summary: CheckSummary): CheckSummary => ({
      ...summary,
      ...(fileTimingCollector.values().length
        ? { testFileTimings: fileTimingCollector.values() }
        : {}),
      ...(caseTimingCollector.values().length
        ? { testCaseTimings: caseTimingCollector.values() }
        : {}),
      ...(remoteTestRef != null ? { remoteTestScopeRef: remoteTestRef } : {}),
    });
    const validateReapSeen = new Set<string>();
    const emit = (s: string): void => {
      pushTimingOutputChunk(s, fileTimingCollector, caseTimingCollector);
      this.appendLog(opts.taskId, s);
      opts.onChunk?.(s);
    };
    emit(
      `\n── remote validation (tailscale) for #${opts.taskId} @ ${opts.candidateSha.slice(0, 12)} ──\n`,
    );
    // Which host ran this job — the record the per-task log keeps (#0521).
    const runnerNote =
      `[runner ${host.user}@${host.ip}${slot.host.os ? ` (${slot.host.os})` : ""}]` +
      `${capabilities.length ? ` [requires ${describeCapabilities(capabilities)}]` : ""}\n`;
    emit(runnerNote);
    this.record(
      { taskId: opts.taskId, host: host.ip, phase: "run" },
      { level: "info", phase: "run", message: runnerNote.trim(), host: host.ip },
    );

    let tmp: string | null = null;
    // Register this run so the slow-run detector (#0720) can watch its stage
    // and elapsed time while it is still in flight.
    const runScope = opts.changedRef ? `changed:${opts.changedRef}` : "full";
    const runStartedIso = new Date(startedAt).toISOString();
    const queuedAt = queueStartedAt ?? startedAt;
    const queuedPhase: RemoteRunPhaseTiming[] =
      startedAt > queuedAt
        ? [
            {
              phase: "queued",
              startedAt: new Date(queuedAt).toISOString(),
              endedAt: runStartedIso,
              durationMs: startedAt - queuedAt,
            },
          ]
        : [];
    this.setActiveRunStage(
      {
        taskId: opts.taskId,
        host: host.ip,
        phase: opts.phase ?? "pre-review",
        scope: runScope,
        startedAt: runStartedIso,
        stage: "bundle",
        uploadBytes: null,
        uploadSeconds: null,
        kind: opts.kind ?? remoteRunKindForPhase(opts.phase),
        phases: queuedPhase,
      },
      opts.taskId,
    );
    try {
      // 1. bundle the candidate tree + 2. upload it, transferring only commits
      //    the host does not already have (#0717). A persistent bare mirror on
      //    the host holds the last candidate, so a normal run ships a few KB
      //    instead of the full ~100 MB history.
      tmp = mkdtempSync(join(tmpdir(), "repoos-rvr-"));
      const bundlePath = join(tmp, "candidate.bundle");
      const prepared = await prepareRemoteTestBundle(
        opts.worktreePath,
        opts.changedRef,
        opts.candidateSha,
        emit,
      );
      remoteTestRef = prepared.remoteTestRef;
      const remoteBundle = paths.bundle;
      this.setActiveRunStage(
        {
          taskId: opts.taskId,
          host: host.ip,
          phase: opts.phase ?? "pre-review",
          scope: runScope,
          startedAt: runStartedIso,
          stage: "upload",
          uploadBytes: null,
          uploadSeconds: null,
        },
        opts.taskId,
      );
      // 3. run build + test via validate.sh on the host (which calls docker run
      //    itself), wrapped in the host-side slot lock so this process's gate
      //    and every other repoos process share ONE per-host limit (#0521).
      const image = rv.containerImage ?? "repoos-ci";
      let incrementalUpload = this.pool.validateScriptMirrorSupported(host.ip);
      const hostLabel = slot.host.host ?? host.ip;
      const throughputFloorBps = rv.linkThroughputFloorBps ?? LINK_THROUGHPUT_FLOOR_BPS;
      const runProbe = () =>
        this.linkProbe
          ? this.linkProbe(host)
          : probeHostLink(host, runSshForProbe, { payloadBytes: rv.linkProbeBytes });
      const link = await probeLinkWithRetry(runProbe, throughputFloorBps);
      if (!link.ok || !linkProbeAcceptable(link, throughputFloorBps)) {
        const detail = formatLinkProbeFailure(hostLabel, link, throughputFloorBps);
        emit(`[${detail}]\n`);
        return withScope(this.infraFail(detail, { taskId: opts.taskId, host: host.ip }));
      }
      emit(
        `[link probe ${hostLabel}: ${link.rttMs} ms RTT, ${Math.round(link.throughputBps / 1024)} KB/s]\n`,
      );
      const preferLocal = shouldPreferLocalGate({
        forceMeteredLocal: rv.forceLocalOnMeteredLink === true,
        probe: link,
        bundleBytes: estimateCandidateUploadBytes(incrementalUpload),
        localGateMs: readLastCloseOutGateMs(this.config.root, this.config.workDir, opts.taskId),
        remoteGateMs: readLastCloseOutGateMs(this.config.root, this.config.workDir, opts.taskId),
        localPressureOk: localPressureOkForLocalGate(this.config),
      });
      if (preferLocal.prefer) {
        const detail = preferLocal.detail ?? "running locally";
        emit(`[${detail}]\n`);
        return withScope(
          this.preferLocalGateFail(detail, {
            taskId: opts.taskId,
            host: host.ip,
            phase: "dispatch",
          }),
        );
      }
      const uploadLimits = opts.uploadLimits ?? bundleUploadLimitsFromConfig(rv);
      let upload: SuccessfulUpload | null = null;
      let run: RemoteExecResult | null = null;
      let outerTimeoutMs = this.timings.remoteRunTimeoutMs;
      for (let transportAttempt = 0; transportAttempt < 2; transportAttempt++) {
        const preparedUpload = await prepareCandidateUpload(this.exec, {
          host,
          bundlePath,
          remoteBundle,
          worktreePath: opts.worktreePath,
          candidateSha: opts.candidateSha,
          changedRef: opts.changedRef,
          changedBaseSha: prepared.changedBaseSha,
          mirrorPath: remoteMirrorPath(this.config.root),
          incrementalUpload,
          emit,
          uploadLimits,
          hostLabel,
          registerUploadAbort: (abort) => {
            this.uploadAbortByTask.set(opts.taskId, abort);
            if (opts.browserCapture) {
              this.captureUploadAbort.set(containerName, abort);
              if (captureCancelled()) abort();
            }
            opts.registerUploadAbort?.(abort);
          },
          ...(opts.onUploadProgress ? { onUploadProgress: opts.onUploadProgress } : {}),
          ...(opts.uploadProgressIntervalMs !== undefined
            ? { uploadProgressIntervalMs: opts.uploadProgressIntervalMs }
            : {}),
          onUploadComplete: () => {
            this.captureUploadAbort.delete(containerName);
            this.uploadAbortByTask.delete(opts.taskId);
            opts.onUploadComplete?.();
          },
        });
        if (!preparedUpload.ok) {
          this.captureUploadAbort.delete(containerName);
          this.uploadAbortByTask.delete(opts.taskId);
          const detail =
            preparedUpload.stage === "bundle"
              ? `git bundle failed: ${preparedUpload.detail}`
              : `ssh upload of candidate bundle to ${host.ip} failed: ${preparedUpload.detail}`;
          if (preparedUpload.hostGone) {
            this.pool.markUnhealthy(host.ip, detail);
            this.pool.recordRun(host.ip, opts.taskId, false, Date.now() - startedAt);
          }
          return withScope(this.infraFail(detail, { taskId: opts.taskId, host: host.ip }));
        }
        upload = preparedUpload;
        logUploadedBundle(upload, emit, (message) =>
          this.record(
            { taskId: opts.taskId, host: host.ip, phase: "run" },
            { level: "info", phase: "run", message },
          ),
        );
        const uploadSeconds = Math.round(upload.uploadSecs);
        // Upload finished — from here the run may wait for the host lock.
        this.setActiveRunStage(
          {
            taskId: opts.taskId,
            host: host.ip,
            phase: opts.phase ?? "pre-review",
            scope: runScope,
            startedAt: runStartedIso,
            stage: "queue",
            uploadBytes: upload.bundleBytes,
            uploadSeconds,
          },
          opts.taskId,
        );

        if (captureCancelled())
          return withScope({
            ...this.infraFail("browser capture cancelled after handoff failure", {
              taskId: opts.taskId,
              host: host.ip,
            }),
            cancelled: true,
          });
        if (opts.deadlineAt !== undefined && Date.now() >= opts.deadlineAt) {
          return withScope({
            ...this.infraFail(
              `the caller's deadline passed before the run could start on ${host.ip} — the run was cancelled`,
              { taskId: opts.taskId, host: host.ip, phase: "dispatch" },
            ),
            cancelled: true,
          });
        }
        const changedNote = remoteTestRef ? ` (tests scoped to changed vs ${remoteTestRef})` : "";
        emit(`[running build + test in ${image} on ${host.ip}${changedNote}]\n`);
        this.record(
          { taskId: opts.taskId, host: host.ip, phase: "run" },
          {
            level: "info",
            phase: "run",
            message: `running build + test in ${image} on ${host.ip}${changedNote}`,
          },
        );
        const offloadBrowser = offloadBrowserStepsEnabled(this.config) ? "1" : "0";
        const innerEnv = [
          ...(rv.command
            ? [
                `REPOOS_VALIDATION_COMMAND=${shellQuote(rv.command)}`,
                `REPOOS_ARTIFACTS_DIR=${shellQuote(paths.artifacts)}`,
              ]
            : []),
          `REPOOS_SLOT="$_rvslot"`,
          `REPOOS_CONTAINER=${shellQuote(containerName)}`,
          `REPOOS_CACHE_VOLUME=${shellQuote(CACHE_VOLUME_NAME)}`,
          `REPOOS_CI_IMAGE=${shellQuote(image)}`,
          `${REPOOS_OFFLOAD_BROWSER_STEPS}=${offloadBrowser}`,
          `REPOOS_CHECK_PROFILE=${shellQuote(opts.checkProfile ?? (opts.phase === "close-out" || opts.phase === "release" ? "full" : "default"))}`,
        ];
        const inner = exportRemoteEnvironment(
          innerEnv,
          validateScriptArgs(
            remoteBundle,
            opts.candidateSha,
            paths.artifacts,
            remoteTestRef ?? undefined,
            upload.mirrorPath || undefined,
            opts.browserCapture,
          ),
        );
        const waitSecs =
          opts.deadlineAt !== undefined
            ? deadlineLockWaitSecs(opts.deadlineAt)
            : DEFAULT_HOST_LOCK_WAIT_SECS;
        const deadlineAtEpochSecs =
          opts.deadlineAt !== undefined ? Math.floor(opts.deadlineAt / 1000) : undefined;
        const lockPriority = hostLockPriority(opts.phase);
        const metaJson = hostLockMetaJson({
          taskId: opts.taskId,
          phase: opts.phase,
          worktree: opts.worktreePath,
          priority: lockPriority,
        });
        const cmd = hostLockShell({
          slots: slot.limit,
          waitSecs,
          deadlineAtEpochSecs,
          inner,
          metaJson,
          priority: lockPriority,
        });
        outerTimeoutMs = this.timings.remoteRunTimeoutMs + waitSecs * 1000;
        // Live run info, kept mutable so a check step boundary can advance the
        // stage (#0897) without losing upload stats.
        const runInfo: ActiveRemoteRunInfo = {
          taskId: opts.taskId,
          host: host.ip,
          phase: opts.phase ?? "pre-review",
          scope: runScope,
          startedAt: runStartedIso,
          stage: "run",
          uploadBytes: upload.bundleBytes,
          uploadSeconds,
          kind: opts.kind ?? remoteRunKindForPhase(opts.phase),
        };
        this.setActiveRunStage(runInfo, opts.taskId);

        // Hang watchdog (#0729): require stream silence and evidence that the
        // host/container is inactive. Failed host probes are unknown, and live
        // container CPU protects a progressing run from a stalled SSH stream.
        let loadNow = Number.POSITIVE_INFINITY;
        let lastKnownLoadPerCpu: number | undefined;
        let containerCpuInactiveSince: number | undefined;
        let containerCpuLastSampleAt: number | undefined;
        let containerCpuIdleSamples = 0;
        let containerCpuActive: boolean | undefined;
        let loadProbeInFlight = false;
        let loadUnknownSince: number | undefined = Date.now();
        let gateFinished = false;
        let streamBuf = "";
        let abortMainRemote: (() => void) | undefined;
        let hangCondition: "stream-silent" | "host-idle" | "container-inactive" = "stream-silent";
        let runAbortGen: number | undefined;
        let hangRecovery: Promise<void> | undefined;
        let hungContainerRemoved = false;
        let endedByHangRecovery = false;
        let hangRecoveryResolve: ((r: RemoteExecResult) => void) | undefined;
        const settleHangRecovery = (r: RemoteExecResult): void => {
          endedByHangRecovery = true;
          hangRecoveryResolve?.(r);
        };
        const hangRecoveryPromise = new Promise<RemoteExecResult>((resolve) => {
          hangRecoveryResolve = resolve;
        });
        let gateLingerTimer: ReturnType<typeof setTimeout> | undefined;
        let gateLingerResolve: ((r: RemoteExecResult) => void) | undefined;
        const gateLingerPromise = new Promise<RemoteExecResult>((resolve) => {
          gateLingerResolve = resolve;
        });
        const scheduleGateLingerAbort = (): void => {
          if (gateLingerTimer) return;
          gateLingerTimer = setTimeout(() => {
            abortMainRemote?.();
            const gateCode = parseRemoteRunExitCode(streamBuf, !!opts.browserCapture);
            gateLingerResolve?.({
              code: gateCode ?? 1,
              output: streamBuf,
              timedOut: false,
            });
          }, this.timings.gateExitLingerTimeoutMs);
          gateLingerTimer.unref?.();
        };
        const loadTimer = setInterval(() => {
          if (loadProbeInFlight) return;
          // An in-flight probe makes the previous sample stale: don't let it
          // remain eligible to declare this run idle while SSH is slow.
          loadProbeInFlight = true;
          loadNow = Number.POSITIVE_INFINITY;
          containerCpuActive = undefined;
          loadUnknownSince = Date.now();
          void this.exec
            .runRemote(host, hostLoadCommand(containerName), () => {}, this.timings.probeTimeoutMs)
            .then((stats) => {
              if (stats.code === 0 && !stats.timedOut) {
                const parsed = parseRemoteServerStats(stats.output);
                const sampledLoad = loadPerCpu(parsed.loadAverage, parsed.cpuCount);
                loadNow = sampledLoad;
                if (Number.isFinite(sampledLoad)) {
                  lastKnownLoadPerCpu = sampledLoad;
                  loadUnknownSince = undefined;
                } else if (loadUnknownSince === undefined) {
                  // A successful SSH command can still omit a parseable load
                  // average. Keep the prior finite sample, if any; Infinity
                  // means unknown and must not masquerade as a busy host.
                  loadUnknownSince = Date.now();
                }
                const cpuMarker = stats.output.split("__CONTAINER_CPU__").at(-1) ?? "";
                const cpuActive = parseContainerCpuActive(cpuMarker);
                containerCpuActive = cpuActive;
                if (cpuActive === false) {
                  const sampledAt = Date.now();
                  if (
                    containerCpuInactiveSince === undefined ||
                    containerCpuLastSampleAt === undefined ||
                    sampledAt - containerCpuLastSampleAt > this.timings.loadSampleIntervalMs * 2
                  ) {
                    containerCpuInactiveSince = sampledAt;
                    containerCpuIdleSamples = 1;
                  } else {
                    containerCpuIdleSamples += 1;
                  }
                  containerCpuLastSampleAt = sampledAt;
                } else {
                  containerCpuInactiveSince = undefined;
                  containerCpuLastSampleAt = cpuActive === true ? Date.now() : undefined;
                  containerCpuIdleSamples = 0;
                }
              }
            })
            .catch(() => {
              loadNow = Number.POSITIVE_INFINITY;
              containerCpuInactiveSince = undefined;
              containerCpuLastSampleAt = undefined;
              containerCpuActive = undefined;
              containerCpuIdleSamples = 0;
            })
            .finally(() => {
              loadProbeInFlight = false;
            });
        }, this.timings.loadSampleIntervalMs);
        loadTimer.unref?.();

        const watchdog = new HangWatchdog({
          thresholdMs: hangIdleThresholdMs(hangIdleMinutes),
          checkIntervalMs: this.timings.hangCheckIntervalMs,
          loadPerCpu: () => loadNow,
          gateFinished: () => gateFinished,
          lastKnownLoadPerCpu: () => lastKnownLoadPerCpu,
          loadUnknownSince: () => loadUnknownSince,
          loadProbeInFlight: () => loadProbeInFlight,
          containerCpuInactiveForMs: () =>
            containerCpuInactiveSince === undefined || containerCpuIdleSamples < 2
              ? undefined
              : Date.now() - containerCpuInactiveSince,
          containerCpuActive: () => containerCpuActive,
          containerCpuIdleSamples: () => containerCpuIdleSamples,
          onHung: () => {
            const inactiveLongEnough =
              containerCpuActive === false &&
              containerCpuIdleSamples >= 2 &&
              containerCpuInactiveSince !== undefined &&
              Date.now() - containerCpuInactiveSince >= hangIdleThresholdMs(hangIdleMinutes);
            hangCondition = inactiveLongEnough ? "container-inactive" : "host-idle";
            const conditionLabel =
              hangCondition === "host-idle" ? "host idle" : "container inactive";
            this.logger?.system(
              "warn",
              `remote validation run for #${opts.taskId} looks hung (${conditionLabel}) on ${host.ip} — killing ${containerName}`,
            );
            this.pool.markHung(host.ip, `killing: ${conditionLabel}`, {
              history: false,
              taskId: opts.taskId,
            });
            hangRecovery = this.finalizeHungKill({
              host,
              containerName,
              paths,
              taskId: opts.taskId,
              hangCondition,
              abortMain: () => abortMainRemote?.(),
              releaseSlot: () => slot.release(),
              settleMain: (removed) => {
                hungContainerRemoved = removed;
                settleHangRecovery({
                  code: null,
                  output: streamBuf,
                  timedOut: false,
                });
              },
            });
          },
        });
        watchdog.start();
        // `repoos check` prints each step as `  ◆ <name>` on stdout. The two
        // long steps get their own phase (#0897) so "build + tests 6m" in the
        // Runners tab means what it says instead of one opaque `run` block.
        let stepScanOffset = 0;
        const advanceStepStage = (): void => {
          const re = /◆\s+([^\n]+)/g;
          re.lastIndex = stepScanOffset;
          let match: RegExpExecArray | null;
          while ((match = re.exec(streamBuf))) {
            stepScanOffset = re.lastIndex;
            const label = match[1]!.trim();
            const stage = /^build\b/i.test(label)
              ? "build"
              : /^tests?\b/i.test(label)
                ? "tests"
                : null;
            if (stage && runInfo.stage !== stage) {
              runInfo.stage = stage;
              this.setActiveRunStage({ ...runInfo }, opts.taskId);
            }
          }
        };
        const emitStream = (s: string): void => {
          this.activeRunRegistry.touch(opts.taskId);
          streamBuf += s;
          const testProgress = parseTestProgress(streamBuf);
          if (testProgress)
            this.activeRunRegistry.setTestProgress(
              opts.taskId,
              testProgress.done,
              testProgress.total,
            );
          recordValidateStartupReapedCaptures(this.config.root, streamBuf, validateReapSeen, {
            host: host.ip,
            defaultTaskId: opts.taskId,
            logger: this.logger,
          });
          if (streamBuf.includes("[lock] slot ")) {
            outerTimeoutMs = this.timings.remoteRunTimeoutMs;
          }
          advanceStepStage();
          if (!gateFinished && remoteRunHasTerminalOutput(streamBuf, !!opts.browserCapture)) {
            gateFinished = true;
            watchdog.stop();
            scheduleGateLingerAbort();
          }
          watchdog.noteOutput();
          emit(s);
        };
        let captureCollected = false;
        let captureResolve: ((result: RemoteExecResult) => void) | undefined;
        const captureFinished = new Promise<RemoteExecResult>((resolve) => {
          captureResolve = resolve;
        });
        const capturePoll =
          opts.browserCapture && slot.host.runner !== "native"
            ? scheduleBrowserCaptureResultPoll(this.exec, {
                host,
                paths,
                containerName,
                pollIntervalMs: this.timings.capturePollIntervalMs,
                getStreamOutput: () => streamBuf,
                captureFinishedResolve: (result) => captureResolve?.(result),
                abortMainRemote: () => abortMainRemote?.(),
                onForceCollected: (message) => {
                  captureCollected = true;
                  emit(`\n[${message}]\n`);
                  this.record(
                    { taskId: opts.taskId, host: host.ip, phase: "run" },
                    { level: "info", phase: "run", message, host: host.ip },
                  );
                },
              })
            : null;
        try {
          run = await Promise.race([
            captureFinished,
            this.exec.runRemote(host, cmd, emitStream, outerTimeoutMs, {
              taskId: opts.taskId,
              lockAwareTimeout: {
                acquiredMarker: "[lock] slot ",
                waitBudgetMs: waitSecs * 1000,
                runTimeoutMs: this.timings.remoteRunTimeoutMs,
              },
              registerAbort: (abort) => {
                abortMainRemote = abort;
                runAbortGen = ++this.runAbortGeneration;
                this.activeRunAbort.set(containerName, {
                  generation: runAbortGen,
                  abort,
                });
                this.activeRunSettle.set(containerName, {
                  generation: runAbortGen,
                  settle: settleHangRecovery,
                });
              },
            }),
            gateLingerPromise,
            hangRecoveryPromise,
          ]);
        } finally {
          if (capturePoll) await capturePoll.stop();
          if (captureCollected) run = { code: 0, output: streamBuf, timedOut: false };
          watchdog.stop();
          clearInterval(loadTimer);
          if (gateLingerTimer) clearTimeout(gateLingerTimer);
          if (runAbortGen !== undefined) {
            deleteActiveRunControlEntry(this.activeRunAbort, containerName, runAbortGen);
            deleteActiveRunControlEntry(this.activeRunSettle, containerName, runAbortGen);
          }
          if (hangRecovery) await hangRecovery;
          // Server-side container cleanup on cancel/timeout (#0729 review): a
          // run the outer timeout SIGKILLs (or the caller's deadline cancels)
          // may leave its container running if the SSH channel that carried
          // `docker run --rm` is gone before validate.sh's EXIT trap can fire.
          // The watchdog already kills a hung run by name; this covers the
          // deadline/cancel case with a fresh SSH attempt while we still know
          // the exact container name — never a blanket kill.
          if ((!run || run.timedOut) && !gateFinished) {
            void this.exec
              .runRemote(host, killContainerCommand(containerName), () => {}, 15_000)
              .catch(() => {
                /* the next probe's stale sweep reaps an exited leftover */
              });
          }
        }
        if (captureCancelled())
          return withScope({
            ...this.infraFail("browser capture cancelled after handoff failure", {
              taskId: opts.taskId,
              host: host.ip,
            }),
            cancelled: true,
          });
        if (gateFinished && !captureCollected) {
          const gateCode = parseRemoteRunExitCode(streamBuf, !!opts.browserCapture);
          if (gateCode !== null) {
            run = {
              code: gateCode,
              output: streamBuf,
              timedOut: run?.timedOut ?? false,
            };
          }
        }
        if (watchdog.hung || endedByHangRecovery) {
          // Killed as a hang: no test result exists. Transient so the caller
          // retries on another host (the pool excludes this one, #0632).
          this.pool.recordRun(host.ip, opts.taskId, false, Date.now() - startedAt);
          emit(
            `\n[remote validation HUNG on ${host.ip} — container ${containerName} ` +
              (hungContainerRemoved
                ? "removed"
                : "removal failed; container may still be running") +
              "]\n",
          );
          const detectedCondition = hangCondition as
            | "stream-silent"
            | "host-idle"
            | "container-inactive";
          const conditionDescription =
            detectedCondition === "host-idle"
              ? "the host was idle"
              : detectedCondition === "container-inactive"
                ? "the container was inactive"
                : "the output stream was silent";
          const detail =
            `remote validation hung on ${host.ip} — no output for ` +
            `${hangIdleMinutes}m while ${conditionDescription}; the run's container ` +
            `(${containerName}) ` +
            (hungContainerRemoved
              ? "was removed"
              : "could not be confirmed removed and may still be running");
          this.record(
            { taskId: opts.taskId, host: host.ip, phase: "result" },
            {
              level: "warn",
              phase: "result",
              message: detail,
              host: host.ip,
              exitCode: null,
              infra: true,
            },
          );
          this.pool.markHung(host.ip, detail, { taskId: opts.taskId });
          return withScope({
            ok: false,
            stage: "check",
            transient: true,
            hung: true,
            exitCode: null,
            output: tail(run.output, 40, 4000),
            detail,
          });
        }
        if (
          incrementalUpload &&
          transportAttempt === 0 &&
          isRunnerBundleTransportMismatch(run.output, run.code)
        ) {
          this.pool.markValidateScriptLegacy(host.ip);
          incrementalUpload = false;
          emit("[bundle transport mismatch — retrying once with full HEAD bundle for this host]\n");
          continue;
        }
        break;
      }
      if (!upload || !run) {
        return withScope(
          this.infraFail("remote validation did not start", { taskId: opts.taskId, host: host.ip }),
        );
      }

      // 4. pull artifacts (best effort)
      await this.exec.downloadDir(
        host,
        `${paths.artifacts}/*`,
        join(this.config.root, ".repoos", "logs", "remote-validation", opts.taskId),
      );

      const elapsed = Math.round((Date.now() - startedAt) / 1000);
      if (run.timedOut) {
        emit(`\n[remote run SIGKILLed after ${Math.round(outerTimeoutMs / 60000)}m]\n`);
        this.logger?.integration(
          opts.taskId,
          "warn",
          `remote validation timed out after ${elapsed}s`,
        );
        this.pool.recordRun(host.ip, opts.taskId, false, Date.now() - startedAt);
        const detail = `remote validation timed out after ${elapsed}s — retrying resumes from the check step`;
        this.record(
          { taskId: opts.taskId, host: host.ip, phase: "result" },
          {
            level: "warn",
            phase: "result",
            message: detail,
            host: host.ip,
            exitCode: null,
            infra: true,
          },
        );
        return withScope({
          ok: false,
          stage: "check",
          transient: true,
          infraFailure: true,
          exitCode: null,
          output: tail(run.output, 40, 4000),
          detail,
        });
      }
      if (run.code === HOST_LOCK_TIMEOUT_EXIT && run.output.includes("[lock]")) {
        // Another repoos process held the host past our wait — the cap did its
        // job; this run gives its slot back and retries later.
        emit(`\n[host busy — another repoos check held ${host.ip}]\n`);
        this.pool.recordRun(host.ip, opts.taskId, false, Date.now() - startedAt);
        const holderNote = formatHostLockHolderSummary(this.pool.hostLockFor(host.ip));
        return withScope(
          this.infraFail(
            `another repoos check is already running on ${host.ip} — waited ${elapsed}s for a free host slot ` +
              "(the per-host limit is shared by the server and standalone `repoos check`)" +
              holderNote,
            { taskId: opts.taskId, host: host.ip, exitCode: run.code },
          ),
        );
      }
      if (run.code === 0) {
        emit(`\n[remote validation PASSED in ${elapsed}s on ${host.ip}]\n`);
        this.logger?.integration(opts.taskId, "info", `remote validation passed in ${elapsed}s`);
        this.pool.recordRun(host.ip, opts.taskId, true, Date.now() - startedAt);
        this.record(
          { taskId: opts.taskId, host: host.ip, phase: "result" },
          {
            level: "info",
            phase: "result",
            message: `remote validation passed in ${elapsed}s on ${host.ip}`,
            host: host.ip,
            exitCode: 0,
          },
        );
        return withScope({ ok: true, stage: "check" });
      }

      const { summary, classification } = summaryForRemoteExecFailure(run, host.ip);
      if (classification.markHostDegraded) {
        this.pool.markDegraded(host.ip, classification.cause);
      }
      emit(
        `\n[remote validation FAILED (${classification.kind}, exit ${run.code}) in ${elapsed}s on ${host.ip}]\n`,
      );
      this.logger?.integration(opts.taskId, "warn", summary.detail ?? "remote validation failed", {
        transient: summary.transient,
      });
      this.pool.recordRun(host.ip, opts.taskId, false, Date.now() - startedAt);
      this.record(
        { taskId: opts.taskId, host: host.ip, phase: "result" },
        {
          level: summary.transient ? "warn" : "error",
          phase: "result",
          message: summary.detail ?? `remote validation failed (exit ${run.code}) on ${host.ip}`,
          host: host.ip,
          exitCode: run.code,
          infra: !!summary.infraFailure,
        },
      );
      return withScope(summary);
    } catch (e) {
      return withScope(
        this.infraFail((e as Error).message, { taskId: opts.taskId, host: host.ip }),
      );
    } finally {
      this.captureUploadAbort.delete(containerName);
      if (tmp) rmSync(tmp, { recursive: true, force: true });
      this.setActiveRunStage(null, opts.taskId);
    }
  }

  // The tailscale runner has no VMs to reconcile; dispose clears queue timers.
  async reconcile(): Promise<void> {}
  async dispose(): Promise<void> {
    this.pool.dispose();
  }
}

// ── factory ──────────────────────────────────────────────────────────────────

/**
 * Returns the right RemoteValidator for the configured provider, or undefined
 * if remote validation is disabled. Constructed at server boot; a later
 * Settings save calls {@link TailscaleRunner.applyConfig} on the same instance
 * so the live host pool matches the saved list without a restart.
 */
export function createRemoteValidator(
  config: RepoOSConfig,
  logger?: Logger,
): RemoteValidator | undefined {
  if (!config.remoteValidation?.enabled) return undefined;
  const provider = config.remoteValidation.provider ?? "hetzner";
  if (provider === "tailscale") {
    return new TailscaleRunner(config, logger);
  }
  return new RemoteValidationRunner(config, logger);
}
