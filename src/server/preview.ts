/**
 * Read-only preview servers for review/active tasks.
 *
 * How a task is previewed is pluggable per project (#0362): a repo declares a
 * command and/or named targets in `repoos.toml`'s `[preview]` section, selected
 * by the task's `area`. There is no implicit default (#0370): a project with no
 * `[preview]` config at all gets the same clean "no preview configured" result
 * as one whose config has no target for the task's area.
 *
 * Each preview is a separate process rooted at the task's own git worktree,
 * bound to an OS-assigned ephemeral port (never a hardcoded range). The main
 * server keeps a registry — in memory plus persisted to
 * `<cacheDir>/previews.json` — so previews can be stopped on demand, reaped
 * when a task leaves active/review, torn down on shutdown, and cleaned up at
 * boot when a crashed main server left orphans behind.
 *
 * Zero runtime deps: node:child_process / node:net / node:fs only.
 */
import { spawn, execFile, type ChildProcess } from "node:child_process";
import { createServer as createTcpServer } from "node:net";
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import type { NativeLaunchMode, RepoOSConfig, Status, Task } from "../core/types.js";
import {
  buildProjectConsumerEnv,
  projectEnvironmentConsumer,
} from "../core/project-environments.js";
import { TIMEOUT_CLEANUP_GRACE_MS, terminateProcessGroupAndWait } from "../core/process-group.js";
import { parseTaskAreas } from "../core/areas.js";
import { readPreviewOverlayKeys } from "../core/config.js";
import { servicePortToken, expandServiceRefs } from "../core/dev-targets.js";
import { linkInheritedEnv } from "../core/git.js";
import { getGitWorker } from "./git-worker.js";
import { targetsForPaths } from "../core/shot-targets.js";
import type { RepoEvent } from "./live-index.js";

export interface PreviewInfo {
  port: number;
  url: string;
  startedAt: string;
  pid: number;
  /**
   * Path polled on the preview URL for readiness (#0362): `/` (or the target's
   * override). Always a project-declared path since #0370 removed the implicit
   * `repoos serve` target.
   */
  readyPath?: string;
  /**
   * Resolved custom command the preview child was started with (#0362), used to
   * identify the process during boot-time orphan cleanup. Every preview now
   * carries one — the implicit `repoos serve` fallback was removed (#0370).
   */
  command?: string;
  /**
   * Human label for which preview target ran (#0362 review): the matched
   * `[[preview.targets]]` name, or "default" for the bare `[preview] command`.
   * Aids debugging on a foreign repo with several configured targets.
   */
  label?: string;
  /**
   * True when the preview child leads its own process group (POSIX custom
   * commands), so stop/reap signals must target the group (`-pid`) to take the
   * shell's whole tree down with it.
   */
  processGroup?: boolean;
  /**
   * Preview-only config override keys (#0464) the worktree's `repoos.toml`
   * declares, as sorted dotted base-key paths (e.g. `["auth.enabled"]`). The
   * child applies them because PreviewManager spawns it with
   * REPOOS_PREVIEW_CHILD=1; empty/absent means the preview runs the base config.
   */
  overrides?: string[];
  /**
   * Every process PID this preview owns (#0681): the main command plus each
   * companion service. `pid` remains the main process for `isPreviewProcess`
   * and legacy registries; stop/reap signal the whole set.
   */
  pids?: number[];
  /**
   * Companion services that booted for this preview (#0681), each with its
   * name and OS-assigned port, so the drawer can show what is running behind
   * the main URL. Absent for a single-process preview.
   */
  services?: { name: string; port: number }[];
  /**
   * The child is spawned but has not answered its readiness probe yet
   * (#0853). Recorded + persisted immediately so a server reload during the
   * (expensive) build can neither lose track of it nor spawn a second one.
   * Not surfaced as a running preview until it becomes ready.
   */
  starting?: boolean;
  /** Native app target metadata; native previews intentionally have no URL. */
  native?: { platform: "macos" | "ios" | "android"; device?: string; stop?: string; cwd: string };
}

export interface PreviewResult {
  ok: boolean;
  port?: number;
  url?: string;
  /** Readiness path for the started preview, so callers probe the right endpoint. */
  readyPath?: string;
  /** Which preview target ran (#0362 review) — see `PreviewInfo.label`. */
  label?: string;
  /** Preview-only config override keys this preview applied (#0464). */
  overrides?: string[];
  /** Companion services that booted, with their ports (#0681). */
  services?: { name: string; port: number }[];
  error?: string;
  /** True when the refusal is the one-preview cap (`noEvict`), not a failure (#0627). */
  busy?: boolean;
}

/** Result of a trusted server-side health/static probe of a preview URL (#0121). */
export interface PreviewProbe {
  ok: boolean;
  detail?: string;
  error?: string;
}

/**
 * Task state used to decide whether a recorded preview may keep running
 * (#0853). A preview is only valid while its task is active or in review and
 * not archived; everything else must be torn down.
 */
export interface PreviewReconcileOptions {
  /** Task ids allowed to hold a preview right now (active/review, not archived). */
  liveTaskIds?: ReadonlySet<string>;
  /** Current status per task, for the human-readable teardown reason. */
  taskStatuses?: ReadonlyMap<string, Status>;
  /** Tasks that are shelved; their previews stop even if status looks live. */
  archivedTaskIds?: ReadonlySet<string>;
}

/** Human reason used in the teardown log line. */
function stopReason(taskId: string, opts: PreviewReconcileOptions = {}): string {
  if (opts.archivedTaskIds?.has(taskId)) return "task archived";
  const status = opts.taskStatuses?.get(taskId);
  return status ? `task ${status}` : "task finished";
}

/** Cheap liveness probe for a recorded PID. */
function pidAlive(pid: number): boolean {
  if (!Number.isFinite(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Registry persisted between main-server runs (for orphan cleanup at boot). */
interface RegistryFile {
  mainPid: number;
  previews: Record<string, PreviewInfo>;
}

const PREVIEW_STATES: readonly Status[] = ["active", "review"];
const HOST = "127.0.0.1";
const HEALTH_TIMEOUT_MS = 10_000;
/**
 * Hard cap on concurrently running preview servers (#0198). Lowered to 1
 * (#0271 follow-up) now that previews are on-demand only, not auto-launched:
 * a human starting a second preview means they're done with the first, so
 * FIFO-evicting it is the right behavior, and one process is one fewer thing
 * competing with the control plane (and any reload replacement) for CPU.
 */
const MAX_PREVIEWS = 1;
/** Marks a spawned child so it skips its own boot-time orphan cleanup. */
const CHILD_ENV = "REPOOS_PREVIEW_CHILD";

/**
 * Who holds the one preview slot when `startingTaskId` asks for it without
 * eviction rights (#0627, review round 2): a REGISTERED preview or a start
 * still in flight. A preview joins the registry only after port reservation,
 * spawn and readiness, so counting the registry alone would let concurrent
 * starts for different tasks all pass the check and exceed the cap. Pure so
 * the concurrency contract is testable without spawning processes. Returns
 * null when the start may proceed (slot free, or the task already holds it).
 */
export function previewCapacityHolder(
  registryKeys: readonly string[],
  inflightKeys: readonly string[],
  startingTaskId: string,
  max: number,
): string | null {
  if (registryKeys.includes(startingTaskId)) return null;
  // An in-flight start for the SAME task cannot exist here (start returns the
  // shared inflight promise instead of reaching doStart again) — excluded
  // defensively. Registered holders come first: they are the oldest.
  const holders = [
    ...registryKeys,
    ...inflightKeys.filter((id) => id !== startingTaskId && !registryKeys.includes(id)),
  ];
  return holders.length >= max ? (holders[0] ?? null) : null;
}

const now = (): string => new Date().toISOString();

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Give a native launcher a moment to report an immediate spawn/exit failure. */
const NATIVE_LAUNCH_STARTUP_GRACE_MS = 150;

/**
 * Track a native launcher's fate through the startup grace under its DECLARED
 * lifetime (`launch_mode`, #0943).
 *
 * A launcher's exit code alone cannot say what happened, because the same
 * event — "the launcher exited 0 after the 150ms grace" — legitimately means
 * two different things and no code can tell them apart:
 *
 * - `launch_mode = "foreground"` (the default): the launcher's lifetime IS
 *   the app's lifetime (`open -W`, an `adb … && adb logcat` shell). ANY exit
 *   during the grace is a launch failure — including exit 0, because a
 *   foreground launcher returning immediately never proved the app is up —
 *   and ANY exit after it (code 0, non-zero or signal, e.g. the user quit the
 *   app) removes the preview from the registry and SSE, exactly like a web
 *   preview whose server process exits.
 * - `launch_mode = "handoff"`: the launcher is a one-shot that starts the app
 *   and exits (the documented iOS `bootstatus && install && launch` shell).
 *   Exit 0 at ANY time — during or after the grace — means "launched": the
 *   preview stays `running` until the user presses Stop. A non-zero exit or a
 *   spawn error (during or after the grace) is a failure that cleans up.
 *
 * The row declares the mode; this function never guesses from the code (#0943
 * review rounds 3 and 4 each guessed one reading and were refuted by the
 * other).
 *
 * Exported so the state machine can be driven directly in tests with fake
 * children (spawn errors, exits before/after the grace, both modes).
 */
export async function awaitNativeLaunch(
  child: ChildProcess,
  onExit: () => void,
  opts: { mode?: NativeLaunchMode } = {},
): Promise<{ error?: string }> {
  const mode: NativeLaunchMode = opts.mode ?? "foreground";
  return await new Promise((resolveResult) => {
    let graceOver = false;
    let tail = "";
    const timer = setTimeout(() => {
      graceOver = true;
      resolveResult({});
    }, NATIVE_LAUNCH_STARTUP_GRACE_MS);
    const collect = (chunk: Buffer) => {
      tail = `${tail}${chunk.toString("utf8")}`.slice(-4000).trim();
    };
    /**
     * A failure DURING the startup grace: the start itself fails, so report
     * it to the caller — `doStart` clears the building entry and kills the
     * group itself, and the preview was never registered as running.
     */
    const failDuringGrace = (message: string): void => {
      clearTimeout(timer);
      resolveResult({ error: `${message}${tail ? ` — ${tail}` : ""}` });
    };
    /**
     * The launcher is gone AFTER the grace and the preview must go with it
     * (any foreground exit; a handoff failure): drop registry + SSE through
     * the caller's `onExit`, the same cleanup a web preview's `exit` handler
     * runs.
     */
    const dropAfterGrace = (): void => {
      onExit();
    };
    child.stdout?.on("data", collect);
    child.stderr?.on("data", collect);
    child.once("error", (error) => {
      const message = `could not spawn launch command: ${error.message}`;
      if (graceOver) dropAfterGrace();
      else failDuringGrace(message);
    });
    child.once("exit", (code, signal) => {
      const exited = `launch command exited${
        code === null ? ` (${signal ?? "signal"})` : ` with code ${code}`
      }`;
      const failed = (message: string): void => {
        if (graceOver) dropAfterGrace();
        else failDuringGrace(message);
      };
      if (mode === "handoff") {
        // A one-shot handoff succeeds by exiting 0 — at any time. Before the
        // grace it completes the start; after it, the app was already
        // launched and keeps the preview running until Stop. Anything else
        // (non-zero exit, signal) means the launch failed.
        if (code === 0) {
          if (!graceOver) {
            clearTimeout(timer);
            resolveResult({});
          }
          return;
        }
        failed(
          `${exited} — launch_mode = "handoff" expects the launcher to exit 0 once the app has launched`,
        );
        return;
      }
      // foreground: the launcher owns the preview, so its end is the app's end
      // (after the grace) or a launch that never proved the app is up (during
      // it) — either way the preview must not stay registered as running.
      failed(
        graceOver
          ? exited
          : `${exited} — launch_mode = "foreground" needs a launcher that stays alive while the app runs; use launch_mode = "handoff" for a one-shot launcher`,
      );
    });
  });
}

/**
 * Run a native build as a bounded task-worktree command and retain its stderr
 * tail. The child leads its own process group (like the launcher) so a stop
 * during a long build can take the whole build tree down, not just the shell.
 * `onSpawn` reports the group-leader pid so the caller can record it in the
 * building registry entry while the build runs.
 */
async function runNativeCommand(
  command: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  timeoutMs = 20 * 60_000,
  onSpawn?: (child: ChildProcess) => void,
): Promise<{ ok: boolean; error?: string }> {
  return await new Promise((resolveResult) => {
    const processGroup = process.platform !== "win32";
    let child: ChildProcess;
    try {
      child = spawn(command, {
        cwd,
        shell: true,
        detached: processGroup,
        stdio: ["ignore", "pipe", "pipe"],
        env,
      });
    } catch (err) {
      resolveResult({
        ok: false,
        error: `could not start build command: ${(err as Error).message}`,
      });
      return;
    }
    let tail = "";
    let finished = false;
    const timer = setTimeout(() => {
      if (finished) return;
      finished = true;
      const finishTimeout = () =>
        resolveResult({
          ok: false,
          error: `build timed out after ${timeoutMs}ms${tail ? ` — ${tail}` : ""}`,
        });
      if (processGroup && child.pid) {
        void terminateProcessGroupAndWait(child.pid, { graceMs: TIMEOUT_CLEANUP_GRACE_MS }).then(
          finishTimeout,
          finishTimeout,
        );
      } else {
        child.kill("SIGKILL");
        finishTimeout();
      }
    }, timeoutMs);
    onSpawn?.(child);
    const collect = (chunk: Buffer) => {
      tail = `${tail}${chunk.toString("utf8")}`.slice(-4000).trim();
    };
    child.stderr?.on("data", collect);
    child.stdout?.on("data", collect);
    child.on("error", (err) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolveResult({ ok: false, error: `${err.message}${tail ? ` — ${tail}` : ""}` });
    });
    child.on("exit", (code) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolveResult(
        code === 0
          ? { ok: true }
          : { ok: false, error: `exit code ${code}${tail ? ` — ${tail}` : ""}` },
      );
    });
  });
}

/** Default readiness path for a project-declared preview command. */
const DEFAULT_READY_PATH = "/";

/** Readiness timeout for a companion service, when it declares none. */
const DEFAULT_SERVICE_READY_TIMEOUT_MS = 20_000;

/**
 * A companion process resolved for a target (#0681): an API a full-stack
 * preview's web command proxies to. Each gets its own OS-assigned port; the
 * port/URL is passed to every sibling command by placeholder and env var.
 */
export interface ResolvedPreviewService {
  /** Sanitized token used in placeholders/env (`{api.port}`, `..._API_PORT`). */
  token: string;
  /** Original configured name, for diagnostics. */
  name: string;
  command: string;
  cwd?: string;
  readyPath: string;
  readyTimeoutMs: number;
}

/** Turn a service name into a placeholder/env token: lowercase, `_`-joined.
 *  Shared with `[[dev.services]]` (#0843) — one sanitization rule for both
 *  supervisors; the node-free implementation lives in `core/dev-targets.ts`. */
export function serviceToken(name: string): string {
  return servicePortToken(name);
}

/** The preview target resolved for one task (#0362): a project-declared
 *  shell command selected by the task's `area`. */
export type PreviewTarget = {
  kind: "command";
  /** Human label for diagnostics: the target name, or "default". */
  label: string;
  command: string;
  cwd?: string;
  readyPath: string;
  /** How long to wait for this target before giving up (ms). See PreviewTargetConfig.readyTimeoutMs. */
  readyTimeoutMs: number;
  /**
   * Companion processes booted alongside the main command (#0681), each on its
   * own OS-assigned port. Empty for a single-process target, which keeps every
   * existing target behaving exactly as before.
   */
  services: ResolvedPreviewService[];
  /**
   * Names the target listed in `services` that no `[[preview.services]]` block
   * defines (#0681). Start fails with a clear error rather than silently
   * booting a partial preview.
   */
  unresolvedServices: string[];
  native?: {
    platform: "macos" | "ios" | "android";
    buildCommand: string;
    launchCommand: string;
    /** See PreviewTargetConfig.launchMode — the declared launcher lifetime. */
    launchMode?: NativeLaunchMode;
    stop?: string;
    cwd?: string;
    device?: string;
    env?: Record<string, string>;
    timeoutMs?: number;
    requires?: string;
  };
};

/** Resolution result: a runnable target, or a clean "nothing configured". */
export type PreviewTargetResolution = PreviewTarget | { kind: "none"; reason: string };

/**
 * A selectable preview target for the UI (#0379). Every configured target whose
 * `areas` include the task's `area` is a candidate; when more than one matches,
 * the drawer must let the user choose rather than silently previewing the first.
 */
export interface PreviewTargetOption {
  /** Human label shown in the drawer and recorded on the run: the target's
   *  `name`, or "default" for the bare `[preview] command`. */
  name: string;
  /** Task areas this target declared (empty for the default command). */
  areas: string[];
  platform?: "macos" | "ios" | "android";
}

/** A runnable target plus the `areas` it declared, for candidate listing. */
interface PreviewCandidate {
  target: PreviewTarget;
  areas: string[];
  /** An area match or the default command: servable without an explicit pick. */
  implicit?: boolean;
}

/** Options for `PreviewManager.start` (#0379). */
export interface PreviewStartOptions {
  /**
   * Permit starting the config-order first match when the task's area resolves
   * to more than one target. The UI never sets this — it must make the user
   * choose — so an ambiguous start with no `targetName` is rejected. The
   * agent-request path has no picker, so it opts in and reports the chosen
   * label in its transcript instead of claiming a choice was made.
   */
  allowAmbiguous?: boolean;
  /**
   * Refuse with a busy result instead of FIFO-evicting the oldest preview when
   * the single slot is taken (#0627). The manual single-entry shot capture
   * sets this so a preview a human is viewing can never be evicted by a
   * capture that started in the gap between its own snapshot check and
   * `start` — the capacity decision is made HERE, atomically with the start.
   * The automatic handoff capture keeps the default (evicting) behavior.
   */
  noEvict?: boolean;
}

/**
 * The task's canonical area list, from the shared parser (#0583). Reads the
 * parsed `areas` when present, else the raw `area` (string or list) — so
 * partially-constructed Task objects in tests keep working.
 */
function taskAreasOf(task: Task): string[] {
  return parseTaskAreas((task.areas?.length ? task.areas : task.area) as unknown);
}

/** One same area: case-insensitive, whitespace-trimmed equality. */
const sameArea = (a: string, b: string): boolean =>
  a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * The actionable message shown when nothing resolves for a task (#0370). Both
 * "no `[preview]` section at all" and "section present but no area match" reach
 * here, so the user gets the same guidance either way: the task's own `area`
 * (each value quoted, or the literal `"(none)"` — the shape #0370 documented),
 * and the minimal `repoos.toml` that would make it resolve. #0583: a
 * multi-area task names its whole list; the snippet still suggestions one
 * target for the FIRST area, because the suggestion has to be valid TOML.
 */
function noPreviewReason(task: Task, lead: string): string {
  const taskAreas = taskAreasOf(task);
  const label = taskAreas.map((a) => `"${a}"`).join(", ") || '"(none)"';
  // TOML basic-string escape, so an area containing a backslash or quote can't
  // produce a malformed suggested snippet. Message-only; Vue escapes the text.
  const first = taskAreas[0] ?? "";
  const quoted = first.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
  const snippet = first
    ? [
        "[[preview.targets]]",
        `name = "${quoted}"`,
        `areas = ["${quoted}"]`,
        'command = "bun run dev --port {port} --host {host}"',
      ].join("\n")
    : ["[preview]", 'command = "bun run dev --port {port} --host {host}"'].join("\n");
  return (
    `${lead ? `${lead} ` : ""}No preview configured for area ${label} (#${task.id}). ` +
    `Add this to repoos.toml:\n\n${snippet}`
  );
}

/**
 * Every runnable target for `task`, ranked so task-area matches stay at the top,
 * then the remaining configured targets (for out-of-area recovery), and finally
 * the default `[preview] command` as a last-resort fallback. Returning the
 * whole list — not just the first match — is what lets #0379 surface a
 * ranked picker instead of silently choosing.
 *
 * #0583: a task can declare several areas; matching compares the task's
 * canonical area LIST (`task.areas`, from the shared parser) against each
 * target area case-insensitively, so one hit routes the task. The whole-string
 * compare this replaces silently matched nothing for multi-area tasks.
 */
function previewCandidates(
  config: RepoOSConfig,
  task: Task,
  changedPaths: string[] = [],
): PreviewCandidate[] {
  const preview = config.preview;
  const taskAreas = taskAreasOf(task);
  const namedTargets = preview?.targets ?? [];
  const serviceDefs = new Map((preview?.services ?? []).map((s) => [s.name, s] as const));
  const pathMatchedCandidates: PreviewCandidate[] = [];
  const areaMatches: PreviewCandidate[] = [];
  const otherTargets: PreviewCandidate[] = [];
  const pathMatchNames = new Set(targetsForPaths(preview, changedPaths));

  /** Resolve a target's `services` names against the declared service blocks. */
  const resolveServices = (
    names: string[] | undefined,
  ): {
    services: ResolvedPreviewService[];
    unresolvedServices: string[];
  } => {
    const services: ResolvedPreviewService[] = [];
    const unresolvedServices: string[] = [];
    for (const name of names ?? []) {
      const def = serviceDefs.get(name);
      if (!def) {
        unresolvedServices.push(name);
        continue;
      }
      const token = serviceToken(def.name);
      // Two services whose names sanitize to the same token would collide in
      // placeholders/env; disambiguate deterministically like target names.
      const taken = new Set(services.map((s) => s.token));
      let unique = token || "service";
      for (let n = 2; taken.has(unique); n++) unique = `${token || "service"}_${n}`;
      services.push({
        token: unique,
        name: def.name,
        command: def.command,
        cwd: def.cwd,
        readyPath: def.readyPath ?? DEFAULT_READY_PATH,
        readyTimeoutMs: def.readyTimeoutMs ?? DEFAULT_SERVICE_READY_TIMEOUT_MS,
      });
    }
    return { services, unresolvedServices };
  };

  for (const t of namedTargets) {
    const { services, unresolvedServices } = resolveServices(t.services);
    const candidate: PreviewCandidate = {
      areas: [...t.areas],
      target: {
        kind: "command",
        label: t.name,
        command: t.command,
        cwd: t.cwd,
        readyPath: t.readyPath ?? DEFAULT_READY_PATH,
        readyTimeoutMs: t.readyTimeoutMs ?? HEALTH_TIMEOUT_MS,
        services,
        unresolvedServices,
        ...(t.kind === "native" && t.platform && t.buildCommand && t.launchCommand
          ? {
              native: {
                platform: t.platform,
                buildCommand: t.buildCommand,
                launchCommand: t.launchCommand,
                launchMode: t.launchMode,
                stop: t.stop,
                cwd: t.cwd,
                device: t.device,
                env: t.env,
                timeoutMs: t.timeoutMs,
                requires: t.requires,
              },
            }
          : {}),
      },
    };
    if (pathMatchNames.has(t.name)) {
      pathMatchedCandidates.push(candidate);
      candidate.implicit = true;
    } else if (taskAreas.some((a) => t.areas.some((b) => sameArea(a, b)))) {
      areaMatches.push(candidate);
    } else {
      otherTargets.push(candidate);
    }
  }

  // Rank: area matches, then the default command, then every other target.
  // The default must beat unrelated targets, or a task whose area matches
  // nothing (most tasks: "web", "server", …) would preview e.g. the landing
  // page instead of the app. Other targets stay listed for explicit recovery
  // from a wrong area (#0409), but are never picked implicitly.
  const candidates: PreviewCandidate[] = [...pathMatchedCandidates, ...areaMatches];
  const defaultCommand = preview?.command?.trim();
  if (defaultCommand) {
    candidates.push({
      areas: [],
      target: {
        kind: "command",
        label: "default",
        command: defaultCommand,
        cwd: preview?.cwd,
        readyPath: preview?.readyPath ?? DEFAULT_READY_PATH,
        readyTimeoutMs: preview?.readyTimeoutMs ?? HEALTH_TIMEOUT_MS,
        // Services attach to named targets only: the default `[preview]` block
        // shares its key namespace with `[[preview.services]]` in the flat
        // parser, so a `services` key there would be ambiguous.
        services: [],
        unresolvedServices: [],
      },
      implicit: true,
    });
  }
  for (const c of areaMatches) c.implicit = true;
  candidates.push(...otherTargets);
  return candidates;
}

/**
 * The preview targets the UI can offer for `task` (#0379). All configured
 * targets are listed, ranked with area matches first and the default command
 * last, so the user can recover from a wrong `area` without losing the usual
 * area-aware default behavior.
 * Exported for the board/task routes and tests.
 */
export function previewTargetOptions(
  config: RepoOSConfig,
  task: Task,
  changedPaths: string[] = [],
): PreviewTargetOption[] {
  return previewCandidates(config, task, changedPaths).map((c) => ({
    name: c.target.label,
    areas: c.areas,
    ...(c.target.native ? { platform: c.target.native.platform } : {}),
  }));
}

/**
 * Decide how to preview `task` from the repo's `[preview]` config (#0362).
 *
 * Ranking: area-matching named targets first, then any remaining named targets,
 * then the default `[preview] command`, then a clean `none` result with an
 * actionable message (never a spawn failure). A project with no `[preview]`
 * config at all is the same clean `none`, not an implicit RepoOS-board preview
 * (#0370). When `targetName` is given — the UI's picker choice (#0379) — that
 * exact target is used even if it is outside the task's area; an unknown name
 * is a clean `none`, never a silent fallback to a different target. Exported
 * for tests.
 */
export function resolvePreviewTarget(
  config: RepoOSConfig,
  task: Task,
  targetName?: string,
  changedPaths: string[] = [],
): PreviewTargetResolution {
  const preview = config.preview;
  const hasTargets = Boolean(preview?.targets?.length);
  const defaultCommand = preview?.command?.trim();
  if (!hasTargets && !defaultCommand) {
    return {
      kind: "none",
      reason: noPreviewReason(task, "This project has no usable [preview] config in repoos.toml."),
    };
  }

  const candidates = previewCandidates(config, task, changedPaths);
  if (targetName) {
    const chosen = candidates.find((c) => c.target.label === targetName);
    if (chosen) return chosen.target;
    const area = taskAreasOf(task).join(", ") || "(none)";
    const names = candidates.map((c) => `"${c.target.label}"`).join(", ");
    return {
      kind: "none",
      reason:
        `No preview target named "${targetName}" is configured for area "${area}" (#${task.id}).` +
        (names ? ` Available targets: ${names}.` : ""),
    };
  }

  // Without an explicit pick, serve only an area match or the default — never
  // an unrelated target just because it's configured.
  const implicit = candidates.find((c) => c.implicit);
  if (implicit) return implicit.target;
  return { kind: "none", reason: noPreviewReason(task, "") };
}

/**
 * Resolve a target's `cwd` to an absolute path inside the worktree, or null
 * when it escapes it (absolute, `..`, or otherwise outside `root`). Config is
 * git-tracked and trusted, but a preview must never be spawned outside the
 * task's own worktree.
 */
function resolvePreviewCwd(root: string, sub: string | undefined): string | null {
  if (!sub || !sub.trim()) return root;
  const rel = sub.trim();
  if (isAbsolute(rel)) return null;
  const resolved = resolve(root, rel);
  if (resolved === root) return root;
  const prefix = root.endsWith(sep) ? root : root + sep;
  return resolved.startsWith(prefix) ? resolved : null;
}

/** A fresh OS-assigned port, released just before the preview child binds. */
function reservePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createTcpServer();
    srv.once("error", reject);
    srv.listen(0, HOST, () => {
      const port = (srv.address() as { port: number }).port;
      srv.close(() => resolve(port));
    });
  });
}

/**
 * Whether the child responds at `readyPath` within the window. A 2xx/3xx there
 * means it has bound and is serving; the path is `/` by default and can be
 * overridden per target (#0362).
 */
async function waitForReady(url: string, readyPath: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${url}${readyPath}`);
      if (r.status >= 200 && r.status < 400) return true;
    } catch {
      /* not up yet */
    }
    await sleep(150);
  }
  return false;
}

/**
 * Probe a live preview URL from the trusted server side (#0121): the target's
 * configured readiness path (`/` by default — #0362). A healthy readiness
 * endpoint is enough for a pass. Used when a sandboxed agent cannot open the
 * returned URL itself.
 */
export async function probePreview(
  url: string,
  readyPath: string = DEFAULT_READY_PATH,
): Promise<PreviewProbe> {
  const deadline = Date.now() + HEALTH_TIMEOUT_MS;
  let lastError = "preview did not respond";
  while (Date.now() < deadline) {
    let readyStatus = 0;
    try {
      const r = await fetch(`${url}${readyPath}`);
      readyStatus = r.status;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
    if (readyStatus >= 200 && readyStatus < 400) {
      return {
        ok: true,
        detail: `readiness endpoint ${readyPath} responds (HTTP ${readyStatus})`,
      };
    }
    if (readyStatus > 0) {
      return {
        ok: false,
        error: `preview readiness endpoint ${readyPath} returned HTTP ${readyStatus}`,
      };
    }
    await sleep(150);
  }
  return { ok: false, error: lastError };
}

/**
 * True when `info.pid` is a live process that is serving this preview. Every
 * preview is a project-declared command (#0362/#0370), so the recorded resolved
 * command is matched by its binary token and port binding — there is no fixed
 * shape to key on. A registry entry persisted before #0370 has no `command`
 * (it was the removed `repoos serve` fallback); those are matched structurally
 * so a crash across the upgrade still reaps them.
 */
function execFileOutput(
  command: string,
  args: string[],
  opts: { cwd?: string; env?: NodeJS.ProcessEnv; timeout?: number } = {},
): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(command, args, { ...opts, encoding: "utf8" }, (error, stdout) => {
      resolve(error ? null : stdout);
    });
  });
}

async function isPreviewProcess(info: PreviewInfo): Promise<boolean> {
  const { pid, port } = info;
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
  } catch {
    return false; // no such process
  }
  if (process.platform === "win32") return true; // no portable cmdline inspection
  try {
    const cmd = await execFileOutput("ps", ["-p", String(pid), "-o", "command="], {
      timeout: 4000,
    });
    if (!cmd) return false;
    if (!info.command) {
      return (
        /cli[/\\]index\.(js|ts)/.test(cmd) &&
        cmd.includes("serve") &&
        cmd.includes(`--port ${port}`)
      );
    }
    // With shell:true the child pid is the shell/exec'd command depending on
    // platform. `ps` removes shell quotes, so compare the executable basename
    // and (when no port is visible) a complete argument token from the launch
    // command. A bare basename can match an unrelated process after PID reuse.
    const commandTokens =
      info.command
        .trim()
        .match(/'[^']*'|"[^"]*"|\S+/g)
        ?.map((token) => token.replace(/^['"]|['"]$/g, "")) ?? [];
    const first = commandTokens[0] ?? "";
    const binary = basename(first);
    if (cmd.includes(`--port ${port}`)) return true;
    const argument = commandTokens[1];
    if (!binary || !argument || !cmd.includes(binary)) return false;
    const escapedArgument = argument.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(?:^|\\s)${escapedArgument}(?:\\s|$)`).test(cmd);
  } catch {
    return false;
  }
}

export class PreviewManager {
  private registry = new Map<string, PreviewInfo>();
  private readonly file: string;
  private readonly config: RepoOSConfig;
  private readonly emit: (e: RepoEvent) => void;
  /** Task activity sink (#0853) — teardown/eviction leaves an audit line. */
  private readonly logTask?: (taskId: string, level: "info", message: string) => void;
  /** Last stderr lines from a still-booting preview, for diagnostics. */
  private bootErrors = new Map<string, string>();
  /** Starts still in flight per task, so concurrent calls never double-spawn. */
  private inflight = new Map<string, Promise<PreviewResult>>();
  /** The target each in-flight start was asked for (undefined = unpicked). */
  private inflightTargets = new Map<string, string | undefined>();
  /** Previews adopted from a previous server (#0853): no ChildProcess handle. */
  private adopted = new Set<string>();
  /** In-flight starts a stop/reload asked to abort before they register. */
  private cancelled = new Set<string>();
  /** Serializes capacity decisions so two concurrent starts can't both win. */
  private capacityLock: Promise<void> = Promise.resolve();
  /** The manager is shutting down; no new child may spawn. */
  private shuttingDown = false;

  constructor(
    config: RepoOSConfig,
    emit: (e: RepoEvent) => void,
    logTask?: (taskId: string, level: "info", message: string) => void,
  ) {
    this.config = config;
    this.emit = emit;
    this.logTask = logTask;
    this.file = join(config.root, config.cacheDir, "previews.json");
  }

  /**
   * PIDs of preview servers this manager started (including starts still
   * booting). Used by the serve-process census (#0216) so a legitimate preview
   * is never counted as a stray.
   */
  knownPids(): number[] {
    return [...this.registry.values()].map((i) => i.pid).filter((p) => p > 0);
  }

  get(taskId: string): PreviewInfo | null {
    const info = this.registry.get(taskId);
    if (!info) return null;
    // A start still booting is not a usable preview (its URL may not answer).
    if (info.starting) return null;
    // Adopted entries have no exit handler; a dead PID is the only truth.
    if (this.adopted.has(taskId) && !pidAlive(info.pid)) {
      this.drop(taskId);
      return null;
    }
    return info;
  }

  /**
   * Every running preview, keyed by task id. The single-entry shot capture
   * (#0627) reads this to fail BUSY instead of silently evicting a preview a
   * human is viewing — the automatic capture evicts, by design; a manual one
   * asks.
   */
  runningPreviews(): { taskId: string; info: PreviewInfo }[] {
    this.pruneAdopted();
    return [...this.registry.entries()]
      .filter(([, info]) => !info.starting)
      .map(([taskId, info]) => ({ taskId, info }));
  }

  /**
   * The building entry for a task (a start currently building/starting), if
   * any. The task routes surface it so a long native build reads as a visible
   * `building` state instead of nothing (#0943) — `get` still returns only a
   * usable, running preview.
   */
  startingInfo(taskId: string): PreviewInfo | null {
    const info = this.registry.get(taskId);
    return info?.starting ? info : null;
  }

  /**
   * Start a preview for a task: resolve its preview target from `[preview]`
   * config (#0362), allocate an ephemeral port, spawn the project-declared
   * command rooted at the worktree, and wait for it to come up. Returns
   * `{ ok, port, url }` or a human-readable error.
   *
   * Every check happens BEFORE anything starts: the task id must resolve, the
   * task must be in an allowed state (active/review), it must carry a
   * registered branch, and that branch must have a real linked worktree. The
   * worktree path is resolved from the task's own branch — never an
   * agent-supplied path (ADR-0005). Repeated requests are idempotent and
   * return the existing healthy preview.
   *
   * When the task's area matches more than one target (#0379), `targetName`
   * picks the one the user chose in the drawer. Starting without a choice is
   * rejected (never a silent first pick) unless the caller is the agent-request
   * path, which opts in via `allowAmbiguous` and reports the label it got.
   */
  async start(
    task: Task,
    targetName?: string,
    opts: PreviewStartOptions = {},
  ): Promise<PreviewResult> {
    // A preview is a read-only leaf in the process tree. It still hosts the
    // normal API for static rendering, but it must never become an authority
    // that can create another preview (which otherwise permits recursive
    // preview trees when a request reaches a preview's API port).
    if (process.env[CHILD_ENV] === "1") {
      return {
        ok: false,
        error:
          "Preview servers are read-only; only the main RepoOS control plane can start previews",
      };
    }
    if (!task.id) {
      return { ok: false, error: "A task id is required to start a preview" };
    }
    // A fresh request supersedes any earlier stop request for this task.
    this.cancelled.delete(task.id);
    if (!PREVIEW_STATES.includes(task.status)) {
      return {
        ok: false,
        error: `Only active or review tasks can be previewed (#${task.id} is ${task.status})`,
      };
    }
    if (task.isArchived) {
      return { ok: false, error: `Archived tasks do not support previews (#${task.id})` };
    }
    const existing = this.registry.get(task.id);
    // A provisional entry for a start that is no longer in flight is stale
    // (the server restarted mid-spawn): tear it down rather than spawn a
    // second child for the same task.
    if (existing?.starting && !this.inflight.has(task.id)) {
      await this.stop(task.id, "stale start");
    } else if (existing && !existing.starting) {
      // A request for a DIFFERENT target while one runs is not the idempotent
      // repeat it looks like: returning the running preview would hand back a
      // target the caller didn't ask for. Make the mismatch explicit (#0379).
      if (targetName && existing.label && existing.label !== targetName) {
        return {
          ok: false,
          error:
            `Task #${task.id} already has a preview running (target: ${existing.label}). ` +
            `Stop it before starting "${targetName}".`,
        };
      }
      return {
        ok: true,
        port: existing.port,
        url: existing.url,
        readyPath: existing.readyPath,
        label: existing.label,
        ...(existing.overrides?.length ? { overrides: existing.overrides } : {}),
      };
    }
    // Concurrent starts for the same task (e.g. duplicate transition events)
    // must share one spawn — never double-spawn a process and leak one.
    const inflight = this.inflight.get(task.id);
    if (inflight) {
      // Joining is only right for the same request. A manual shot capture
      // (`noEvict`) must not adopt a start it didn't make — it would capture
      // from whatever target that start serves and then stop a preview
      // someone else asked for — and a different explicit target is the same
      // mismatch the registered-preview branch above refuses.
      const startingTarget = this.inflightTargets.get(task.id);
      if (opts.noEvict) {
        return {
          ok: false,
          busy: true,
          error:
            `a preview for task #${task.id} is already starting` +
            `${startingTarget ? ` (target: ${startingTarget})` : ""} — wait for it to finish, then retry`,
        };
      }
      if (targetName && startingTarget && startingTarget !== targetName) {
        return {
          ok: false,
          error:
            `Task #${task.id} already has a preview starting (target: ${startingTarget}). ` +
            `Stop it before starting "${targetName}".`,
        };
      }
      return inflight;
    }
    // Enforce the pick server-side, not just by disabling the drawer's button:
    // an ambiguous area with no explicit choice is never resolved to the first
    // target silently (#0379).
    if (!targetName && !opts.allowAmbiguous) {
      // Ambiguous = several targets claim this task's area. Out-of-area
      // targets are listed for explicit recovery (#0411) but don't make a
      // start ambiguous; without a pick the area match or default is served.
      const candidates = previewCandidates(this.config, task).filter(
        (c) => c.implicit && c.areas.length > 0,
      );
      if (candidates.length > 1) {
        const names = candidates.map((c) => c.target.label).join(", ");
        const error =
          `Task #${task.id} matches more than one preview target (${names}). ` +
          `Choose one to preview.`;
        this.logLifecycle("start-skipped", task.id, error);
        return { ok: false, error };
      }
    }
    const p = this.doStart(task, targetName, opts);
    this.inflight.set(task.id, p);
    this.inflightTargets.set(task.id, targetName);
    p.finally(() => {
      this.inflight.delete(task.id);
      this.inflightTargets.delete(task.id);
      this.cancelled.delete(task.id);
    }).catch(() => {
      /* handled by caller */
    });
    return p;
  }

  private async doStart(
    task: Task,
    targetName?: string,
    opts: PreviewStartOptions = {},
  ): Promise<PreviewResult> {
    if (!task.branch) {
      return { ok: false, error: `Task #${task.id} has no branch to preview` };
    }
    if (task.hotfix) {
      return { ok: false, error: `Hotfix tasks do not support previews` };
    }
    const root = await getGitWorker(this.config.root).worktreePath(task.branch);
    if (!root) {
      return { ok: false, error: `No git worktree exists for branch "${task.branch}"` };
    }

    // A preview is the thing that needs the repo's local secrets, so make sure
    // an opted-in worktree has its `.env` link (#0373) even when it was created
    // before the repo opted in, or lost the link since. Idempotent and
    // fail-soft; on a worktree that already has it (or a repo that didn't opt
    // in) this is a no-op.
    linkInheritedEnv(this.config.root, root);

    // Preview-only config overrides (#0464): the worktree's own `[preview.*]`
    // keys. The child is spawned with REPOOS_PREVIEW_CHILD=1 below, so a
    // `repoos serve` preview applies them; reporting them here makes the
    // deliberate divergence from base config visible even though the child's
    // console is not attached.
    const overrides = readPreviewOverlayKeys(root);

    // Decide how to preview this task (#0362): a project-declared command
    // selected by area. A task whose area matches no configured target — or a
    // project with no `[preview]` config at all (#0370) — returns a clear
    // "nothing configured" result instead of spawning (and failing) something.
    let changedPaths: string[] = [];
    try {
      const base = (await getGitWorker(this.config.root).currentBranch()) ?? "main";
      changedPaths = (await getGitWorker(this.config.root).changedPathsVsBase(root, base)) ?? [];
    } catch {
      // Best-effort path resolution falls back to the task's declared area.
    }
    const target = resolvePreviewTarget(this.config, task, targetName, changedPaths);
    if (target.kind === "none") {
      this.logLifecycle("start-skipped", task.id, target.reason);
      return { ok: false, error: target.reason };
    }

    // Enforce the concurrent-preview cap (#0198): before launching a new
    // preview, free a slot if at capacity by terminating the oldest running
    // preview (FIFO). A task that already has a preview is a no-op elsewhere.
    // With `noEvict`, the check-and-evict becomes a check-and-refuse — the
    // manual shot capture (#0627) must never evict a preview a human is
    // viewing, and doing the check HERE (not in the caller beforehand) closes
    // the race where another preview starts between the two. In-flight starts
    // count too (#0853): a preview is only usable after readiness, so the
    // registry alone would let concurrent starts for different tasks all pass
    // and exceed the cap. The capacity decision is serialized so two starts
    // arriving together cannot each evict the other and leave nothing running.
    const capacityRefusal = await this.withCapacityLock(async (): Promise<PreviewResult | null> => {
      if (opts.noEvict) {
        const holder = previewCapacityHolder(
          [...this.registry.keys()],
          [...this.inflight.keys()],
          task.id,
          MAX_PREVIEWS,
        );
        if (!holder) return null;
        return {
          ok: false,
          busy: true,
          error:
            `the one preview slot is busy: task #${holder} has a preview running — ` +
            "stop it (or wait for it to be evicted), then retry",
        };
      }
      await this.evictIfAtCapacity(task.id);
      return null;
    });
    if (capacityRefusal) return capacityRefusal;
    // A stop/eviction/reload may have given this start the boot while it was
    // waiting for the capacity lock.
    if (this.cancelled.has(task.id) || this.shuttingDown) {
      this.cancelled.delete(task.id);
      this.logLifecycle("start-skipped", task.id, "cancelled before spawning");
      return { ok: false, error: `preview start for #${task.id} was cancelled` };
    }

    if (target.native) {
      const outputDir = join(root, ".repoos", "preview-output", task.id);
      mkdirSync(outputDir, { recursive: true });
      const cwd = resolvePreviewCwd(root, target.native.cwd);
      if (!cwd)
        return {
          ok: false,
          error: `native preview cwd "${target.native.cwd}" is not inside the task's worktree`,
        };
      const env = buildProjectConsumerEnv(
        this.config.root,
        projectEnvironmentConsumer("preview", target.label),
        {
          ...process.env,
          ...target.native.env,
          REPOOS_WORKTREE: root,
          REPOOS_TASK_ID: task.id,
          REPOOS_OUTPUT_DIR: outputDir,
          REPOOS_PREVIEW_OUTPUT_DIR: outputDir,
        },
      );
      const expand = (value: string) =>
        value
          .replaceAll("{worktree}", root)
          .replaceAll("{taskId}", task.id)
          .replaceAll("{outputDir}", outputDir);
      if (target.native.requires) {
        const binary = target.native.requires.trim();
        try {
          if (
            (await execFileOutput(
              "sh",
              ["-lc", `command -v '${binary.replaceAll("'", "'\\''")}'`],
              { cwd, env, timeout: 5_000 },
            )) === null
          ) {
            throw new Error("required executable is unavailable");
          }
        } catch {
          return {
            ok: false,
            error: `native preview requires "${binary}" on the control-plane host; install the platform tools (Xcode command line tools for xcodebuild/xcrun, Android platform-tools for adb), then retry`,
          };
        }
      }
      const processGroup = process.platform !== "win32";
      const nativeState = {
        platform: target.native.platform,
        device: target.native.device,
        stop: target.native.stop ? expand(target.native.stop) : undefined,
        cwd,
      };

      // Record the `building` state BEFORE the (possibly minutes-long) build:
      // a long native build must show a visible building state instead of
      // nothing, a reload mid-build must still see it, and a stop or task
      // teardown during the build must find an entry to tear down (#0943).
      // Not surfaced as a running preview (`get`/`runningPreviews` filter it).
      const building: PreviewInfo = {
        port: 0,
        url: "",
        startedAt: now(),
        pid: 0,
        command: expand(target.native.buildCommand),
        label: target.label,
        ...(processGroup ? { processGroup: true } : {}),
        native: nativeState,
        starting: true,
      };
      this.registry.set(task.id, building);
      this.persist();
      this.emit({
        type: "preview",
        id: task.id,
        preview: {
          port: 0,
          url: "",
          startedAt: building.startedAt,
          label: target.label,
          native: { platform: nativeState.platform, device: nativeState.device },
          starting: true,
        },
        at: now(),
      });
      /** Drop the building entry unless a stop/eviction already removed it. */
      const clearBuilding = (): void => {
        if (this.registry.get(task.id)?.starting) {
          this.registry.delete(task.id);
          this.persistOrDrop();
          this.emit({ type: "preview", id: task.id, preview: null, at: now() });
        }
      };

      if (this.cancelled.has(task.id) || this.shuttingDown) {
        this.cancelled.delete(task.id);
        clearBuilding();
        this.logLifecycle("start-skipped", task.id, "cancelled before spawning");
        return { ok: false, error: `preview start for #${task.id} was cancelled` };
      }
      const build = await runNativeCommand(
        expand(target.native.buildCommand),
        cwd,
        env,
        target.native.timeoutMs,
        (child) => {
          // Record the build's group leader so a stop mid-build takes the
          // whole build tree down instead of leaving xcodebuild/gradle burning.
          const current = this.registry.get(task.id);
          if (current?.starting && child.pid) {
            this.registry.set(task.id, { ...current, pid: child.pid });
            this.persist();
          }
        },
      );
      // A stop/eviction/task-teardown during the build must win: it removed
      // the building entry and flagged `cancelled`, so report the
      // cancellation instead of launching an app nobody owns.
      if (this.cancelled.has(task.id) || this.shuttingDown) {
        this.cancelled.delete(task.id);
        clearBuilding();
        this.logLifecycle("start-skipped", task.id, "cancelled during native build");
        return { ok: false, error: `preview start for #${task.id} was cancelled` };
      }
      if (!build.ok) {
        clearBuilding();
        this.logLifecycle("start-failed", task.id, build.error);
        return {
          ok: false,
          error: `native ${target.native.platform} build failed${build.error ? ` — ${build.error}` : ""}`,
        };
      }
      let launch: ChildProcess;
      try {
        launch = spawn(expand(target.native.launchCommand), {
          cwd,
          shell: true,
          detached: processGroup,
          stdio: ["ignore", "ignore", "pipe"],
          env,
        });
      } catch (err) {
        clearBuilding();
        this.logLifecycle("start-failed", task.id, (err as Error).message);
        return {
          ok: false,
          error: `native ${target.native.platform} launch could not start — ${(err as Error).message}`,
        };
      }
      if (!launch.pid) {
        launch.kill();
        clearBuilding();
        return { ok: false, error: `native ${target.native.platform} launch did not start` };
      }
      const launchCommand = expand(target.native.launchCommand);
      const info: PreviewInfo = {
        port: 0,
        url: "",
        startedAt: now(),
        pid: launch.pid,
        command: launchCommand,
        label: target.label,
        ...(processGroup ? { processGroup: true } : {}),
        native: nativeState,
      };
      const onExit = () => {
        if (this.registry.get(task.id)?.pid === launch.pid) {
          this.registry.delete(task.id);
          this.persistOrDrop();
          this.logLifecycle("exited", task.id, `native launcher ${launch.pid} exited on its own`);
          this.emit({ type: "preview", id: task.id, preview: null, at: now() });
        }
      };
      const launchHealth = await awaitNativeLaunch(launch, onExit, {
        mode: target.native.launchMode ?? "foreground",
      });
      if (launchHealth.error) {
        if (processGroup) {
          try {
            process.kill(-launch.pid, "SIGTERM");
          } catch {
            /* already exited */
          }
        } else {
          launch.kill("SIGTERM");
        }
        clearBuilding();
        this.logLifecycle("start-failed", task.id, launchHealth.error);
        return {
          ok: false,
          error: `native ${target.native.platform} launch failed — ${launchHealth.error}`,
        };
      }
      // Flip building → running in one atomic replace (the exit handler keys
      // on this pid, and any pending exit event runs only after this sync
      // block, so a launcher that died at the grace boundary still drops).
      this.registry.set(task.id, info);
      this.persist();
      this.emit({
        type: "preview",
        id: task.id,
        preview: {
          port: 0,
          url: "",
          startedAt: info.startedAt,
          label: info.label,
          native: info.native,
        },
        at: now(),
      });
      return { ok: true, port: 0, url: "", label: target.label };
    }

    // A service name the target references but no `[[preview.services]]` block
    // defines is a config error, never a silently partial preview (#0681).
    if (target.unresolvedServices.length) {
      const error =
        `preview target "${target.label}" references unknown service(s) ` +
        `${target.unresolvedServices.map((n) => `"${n}"`).join(", ")} — ` +
        `declare each with a [[preview.services]] block in repoos.toml`;
      this.logLifecycle("start-skipped", task.id, error);
      return { ok: false, error };
    }

    let port: number;
    try {
      port = await reservePort();
    } catch {
      this.logLifecycle(
        "start-failed",
        task.id,
        "could not allocate an ephemeral port for the preview",
      );
      return { ok: false, error: "could not allocate an ephemeral port for the preview" };
    }

    // Reserve one OS-assigned port per companion service (#0681), then spawn
    // services BEFORE the main command so the main command's env already names
    // a live API port to proxy to.
    const servicePorts: { service: ResolvedPreviewService; port: number }[] = [];
    for (const service of target.services) {
      try {
        servicePorts.push({ service, port: await reservePort() });
      } catch {
        const error = `could not allocate an ephemeral port for preview service "${service.name}"`;
        this.logLifecycle("start-failed", task.id, error);
        return { ok: false, error };
      }
    }
    const portVars: Record<string, number> = {};
    for (const { service, port: servicePort } of servicePorts) {
      portVars[service.token] = servicePort;
    }

    const spawned = this.spawnPreview(root, port, task.id, target, portVars);
    if (!spawned.ok) {
      this.logLifecycle("start-failed", task.id, spawned.error);
      return { ok: false, error: spawned.error };
    }
    const { pid, servicePids, resolvedServices, processGroup } = spawned;

    // Record + persist the child BEFORE waiting for readiness (#0853). The
    // project's preview command may spend minutes building, and a server
    // reload/stop in that window must still be able to find and tear down this
    // process instead of orphaning it. A `starting` entry is not surfaced as
    // a running preview (`get`/`runningPreviews` filter it).
    const allPids = [pid, ...servicePids];
    const partial: PreviewInfo = {
      port,
      url: `http://${HOST}:${port}`,
      startedAt: now(),
      pid,
      readyPath: target.readyPath,
      label: target.label,
      starting: true,
      ...(spawned.command ? { command: spawned.command } : {}),
      ...(processGroup ? { processGroup: true } : {}),
      ...(servicePids.length ? { pids: allPids } : {}),
      ...(resolvedServices.length ? { services: resolvedServices } : {}),
    };
    this.registry.set(task.id, partial);
    this.persist();
    const abortStart = async (why: string): Promise<PreviewResult> => {
      await this.killMany(allPids, processGroup);
      this.drop(task.id, pid);
      this.logLifecycle("start-failed", task.id, why);
      return { ok: false, error: why };
    };

    // A service that never becomes ready is reported by name and the whole
    // preview is torn down — the main command would otherwise start, proxy to a
    // dead API, and fail with an opaque error.
    for (const { service, port: servicePort } of servicePorts) {
      const serviceUrl = `http://${HOST}:${servicePort}`;
      if (!(await waitForReady(serviceUrl, service.readyPath, service.readyTimeoutMs))) {
        const diag = this.bootErrors.get(task.id);
        this.bootErrors.delete(task.id);
        return abortStart(
          `preview service "${service.name}" for #${task.id} did not become ready` +
            `${diag ? ` — ${diag}` : ""}`,
        );
      }
    }

    const url = `http://${HOST}:${port}`;
    if (!(await waitForReady(url, target.readyPath, target.readyTimeoutMs))) {
      const diag = this.bootErrors.get(task.id);
      this.bootErrors.delete(task.id);
      return abortStart(
        `preview server for #${task.id} did not become ready${diag ? ` — ${diag}` : ""}`,
      );
    }

    // A stop that arrived while the child was building/starting must win: the
    // task may have left active/review, or a newer preview may have taken the
    // slot. Kill what we spawned instead of registering a preview nobody owns.
    if (this.cancelled.has(task.id) || this.shuttingDown) {
      this.cancelled.delete(task.id);
      return abortStart(`preview start for #${task.id} was cancelled`);
    }

    const info: PreviewInfo = {
      ...partial,
      starting: undefined,
      ...(overrides.length ? { overrides } : {}),
    };
    this.registry.set(task.id, info);
    this.persist();
    this.logLifecycle(
      "started",
      task.id,
      `target=${info.label} url=${info.url} pid=${info.pid} port=${info.port}` +
        (resolvedServices.length
          ? ` services=${resolvedServices.map((s) => `${s.name}:${s.port}`).join(",")}`
          : "") +
        (overrides.length ? ` overrides=${overrides.join(",")}` : ""),
    );
    this.emit({
      type: "preview",
      id: task.id,
      preview: { port: info.port, url: info.url, startedAt: info.startedAt, label: info.label },
      at: now(),
    });
    return {
      ok: true,
      port: info.port,
      url: info.url,
      readyPath: target.readyPath,
      label: info.label,
      ...(overrides.length ? { overrides } : {}),
      ...(resolvedServices.length ? { services: resolvedServices } : {}),
    };
  }

  /**
   * Stop a task's preview. Idempotent: stopping nothing is a no-op success.
   * A start still in flight for the same task is cancelled too, so a status
   * transition (or a newer preview taking the slot) can never leave a child
   * that finished booting after the stop.
   */
  async stop(taskId: string, reason?: string): Promise<void> {
    if (this.inflight.has(taskId)) this.cancelled.add(taskId);
    const info = this.registry.get(taskId);
    if (!info) return;
    this.registry.delete(taskId);
    this.adopted.delete(taskId);
    this.persistOrDrop();
    this.logStop(taskId, reason, info);
    this.emit({ type: "preview", id: taskId, preview: null, at: now() });
    // While a native preview is still building there is no launched app to
    // stop — only the build process to kill below, so skip the app stop
    // command (it could otherwise signal an unrelated app the human runs).
    if (info.native?.stop && !info.starting) {
      try {
        await execFileOutput("sh", ["-lc", info.native.stop], {
          cwd: info.native.cwd,
          timeout: 30_000,
        });
      } catch {
        /* best effort; terminate owned launcher below */
      }
    }
    await this.killMany(info.pids?.length ? info.pids : [info.pid], info.processGroup ?? false);
  }

  /** Stop every preview — used on a real main-server shutdown. */
  async stopAll(): Promise<void> {
    this.shuttingDown = true;
    for (const taskId of this.inflight.keys()) this.cancelled.add(taskId);
    const entries = [...this.registry.entries()];
    this.registry.clear();
    this.adopted.clear();
    try {
      unlinkSync(this.file);
    } catch {
      /* nothing persisted */
    }
    for (const [taskId, info] of entries) {
      this.logStop(taskId, "server shutdown", info);
      await this.killMany(info.pids?.length ? info.pids : [info.pid], info.processGroup ?? false);
    }
  }

  /**
   * A reload handover must not kill previews (the replacement adopts them,
   * #0853), but a start still building here must not spawn a child the
   * replacement has no record of. Cancel those; their provisional record (if
   * they already spawned) is left in `previews.json` for the replacement.
   */
  cancelInflight(): void {
    for (const taskId of this.inflight.keys()) this.cancelled.add(taskId);
  }

  /**
   * Boot/reload reconciliation of the durable registry (#0853):
   * - previews whose task is still active/review are ADOPTED in place, so the
   *   one-preview cap and the status-teardown hook keep applying to them;
   * - previews for finished/archived/missing tasks are STOPPED;
   * - more than one survivor is trimmed back to `MAX_PREVIEWS`.
   *
   * Only recorded PIDs / process groups are signalled — never a process name.
   * An entry whose main PID no longer matches its recorded command is dropped,
   * never killed (the PID may have been reused).
   */
  async cleanupOrphans(opts: PreviewReconcileOptions = {}): Promise<void> {
    if (process.env[CHILD_ENV] === "1") return;
    if (!existsSync(this.file)) return;
    let payload: RegistryFile | null = null;
    try {
      payload = JSON.parse(readFileSync(this.file, "utf8")) as RegistryFile;
    } catch {
      /* corrupt registry — drop it */
    }
    for (const [taskId, info] of Object.entries(payload?.previews ?? {})) {
      if (!(await isPreviewProcess(info))) continue; // already gone, or PID reused
      if (!opts.liveTaskIds?.has(taskId)) {
        await this.stopRecorded(taskId, info, stopReason(taskId, opts));
        continue;
      }
      // A provisional entry survived the reload: adopt it only if the child
      // actually answers now. Otherwise it is a dead start, not a preview.
      // A native building entry has no URL to probe — its start died with the
      // previous server, so it is always torn down (#0943).
      if (info.starting) {
        const ready =
          !info.native &&
          (await waitForReady(info.url, info.readyPath ?? DEFAULT_READY_PATH, 2_000));
        if (!ready) {
          await this.stopRecorded(taskId, info, stopReason(taskId, opts));
          continue;
        }
      }
      this.registry.set(taskId, { ...info, starting: undefined });
      this.adopted.add(taskId);
      this.logLifecycle("adopted", taskId, `pid=${info.pid} port=${info.port}`);
    }
    await this.enforceCap("boot cleanup");
    this.persistOrDrop();
  }

  /**
   * Reconcile live previews against the tasks that may hold one (#0853). Used
   * on every status change and periodically as a safety net: a preview whose
   * task is done/archived/ready (or vanished) is stopped within the sweep.
   * Live-task previews are untouched.
   */
  async reconcile(opts: PreviewReconcileOptions = {}): Promise<{ stopped: string[] }> {
    this.pruneAdopted();
    const stopped: string[] = [];
    for (const taskId of [...this.registry.keys()]) {
      if (opts.liveTaskIds?.has(taskId)) continue;
      const reason = stopReason(taskId, opts);
      await this.stop(taskId, reason);
      stopped.push(taskId);
    }
    return { stopped };
  }

  // ---- internals ----

  /** Run a capacity decision under a mutex (concurrent starts must not race). */
  private async withCapacityLock<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.capacityLock.then(fn, fn);
    this.capacityLock = run.then(
      () => {},
      () => {},
    );
    return run;
  }

  /**
   * Enforce the concurrent cap (#0198/#0853): when a new preview starts,
   * terminate the OLDEST holder — a registered preview or a start still in
   * flight — so at most `MAX_PREVIEWS` ever run. In-flight starts count,
   * otherwise two concurrent starts for different tasks both pass and exceed
   * the cap. Logs the eviction with task id + timestamp.
   */
  private async evictIfAtCapacity(startingTaskId: string): Promise<void> {
    const holders: { id: string; at: string }[] = [];
    for (const [id, info] of this.registry) {
      if (id !== startingTaskId) holders.push({ id, at: info.startedAt });
    }
    for (const id of this.inflight.keys()) {
      if (id !== startingTaskId && !this.registry.has(id)) holders.push({ id, at: "" });
    }
    const excess = holders.length - (MAX_PREVIEWS - 1);
    if (excess <= 0) return;
    // Oldest first: registered previews carry their start time; in-flight
    // starts (no time yet) sort ahead of them.
    holders.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
    for (const holder of holders.slice(0, excess)) {
      this.logLifecycle(
        "evicted",
        holder.id,
        `terminated to keep concurrent previews at ${MAX_PREVIEWS}`,
      );
      await this.stop(holder.id, `evicted to keep concurrent previews at ${MAX_PREVIEWS}`);
    }
  }

  /** Trim adopted/live entries down to `MAX_PREVIEWS`, oldest first. */
  private async enforceCap(reason: string): Promise<void> {
    const excess = this.registry.size - MAX_PREVIEWS;
    if (excess <= 0) return;
    const oldest = [...this.registry.entries()]
      .sort((a, b) => (a[1].startedAt < b[1].startedAt ? -1 : 1))
      .slice(0, excess);
    for (const [taskId] of oldest) await this.stop(taskId, reason);
  }

  /** Stop a preview read from the persisted registry (not yet adopted). */
  private async stopRecorded(taskId: string, info: PreviewInfo, reason: string): Promise<void> {
    this.logStop(taskId, reason, info);
    // While a native preview is still building there is no launched app to
    // stop — only the build process to kill below, so skip the app stop
    // command (it could otherwise signal an unrelated app the human runs).
    if (info.native?.stop && !info.starting) {
      try {
        await execFileOutput("sh", ["-lc", info.native.stop], {
          cwd: info.native.cwd,
          timeout: 30_000,
        });
      } catch {
        /* best effort */
      }
    }
    await this.killMany(info.pids?.length ? info.pids : [info.pid], info.processGroup ?? false);
  }

  /** Remove a registry entry and persist the result. */
  private drop(taskId: string, expectedPid?: number): void {
    const info = this.registry.get(taskId);
    if (!info) return;
    if (expectedPid !== undefined && info.pid !== expectedPid) return;
    this.registry.delete(taskId);
    this.adopted.delete(taskId);
    this.persistOrDrop();
  }

  /** Drop adopted previews whose recorded main process has died. */
  private pruneAdopted(): void {
    let changed = false;
    for (const taskId of [...this.adopted]) {
      const info = this.registry.get(taskId);
      if (!info) {
        this.adopted.delete(taskId);
        continue;
      }
      if (!pidAlive(info.pid)) {
        // The main process is gone; tear down any companion services the
        // recorded preview owned, exactly as the live exit handler does.
        if (info.pids?.length) void this.killMany(info.pids, info.processGroup ?? false);
        this.registry.delete(taskId);
        this.adopted.delete(taskId);
        this.logLifecycle("exited", taskId, `preview process ${info.pid} is gone`);
        this.emit({ type: "preview", id: taskId, preview: null, at: now() });
        changed = true;
      }
    }
    if (changed) this.persistOrDrop();
  }

  /** The log line reviewers look for: `preview for #id stopped (task done)`. */
  private logStop(taskId: string, reason: string | undefined, info: PreviewInfo): void {
    const detail = `pid=${info.pid} port=${info.port}`;
    if (process.env[CHILD_ENV] !== "1") {
      console.error(
        `[preview] ${now()} preview for #${taskId} stopped${reason ? ` (${reason})` : ""} — ${detail}`,
      );
      this.logTask?.(
        taskId,
        "info",
        `preview for #${taskId} stopped${reason ? ` (${reason})` : ""} — ${detail}`,
      );
    }
  }

  /** Best-effort lifecycle log — task id and an ISO-8601 timestamp (#0198). */
  private logLifecycle(action: string, taskId: string, detail?: string): void {
    try {
      const line = `[preview] ${now()} #${taskId} ${action}${detail ? ` — ${detail}` : ""}`;
      if (process.env[CHILD_ENV] === "1") return;
      // Previews are server-owned long-lived children; always mirror to the
      // main server's stderr so lifecycle lands in the server log.
      console.error(line);
    } catch {
      /* logging is best-effort and must never crash the system (#0198) */
    }
  }

  /**
   * Expand a command template: `{port}`/`{host}` for the process's OWN port,
   * plus `{<token>.port}`/`{<token>.url}` for every companion service (#0681),
   * and the equivalent env vars. Split out so services and the main command
   * share exactly one expansion rule — and so preview and dev targets keep
   * substituting identically (#0843 reuses the same shared helper).
   */
  private commandParts(
    template: string,
    port: number,
    portVars: Record<string, number>,
  ): { command: string; env: Record<string, string> } {
    const command = expandServiceRefs(template, port, portVars).replaceAll("{host}", HOST);
    const env: Record<string, string> = { [CHILD_ENV]: "1", PORT: String(port), HOST };
    for (const [token, servicePort] of Object.entries(portVars)) {
      const upper = token.toUpperCase();
      env[`REPOOS_PREVIEW_${upper}_PORT`] = String(servicePort);
      env[`REPOOS_PREVIEW_${upper}_URL`] = `http://${HOST}:${servicePort}`;
    }
    return { command, env };
  }

  private spawnPreview(
    root: string,
    port: number,
    taskId: string,
    target: PreviewTarget,
    portVars: Record<string, number>,
  ):
    | {
        ok: true;
        pid: number;
        command?: string;
        processGroup: boolean;
        servicePids: number[];
        resolvedServices: { name: string; port: number }[];
      }
    | { ok: false; error: string } {
    const cwd = resolvePreviewCwd(root, target.cwd);
    if (!cwd) {
      return {
        ok: false,
        error: `preview target cwd "${target.cwd}" is not inside the task's worktree`,
      };
    }
    // Own process group (POSIX) so a shell command's whole tree — the shell
    // plus whatever it spawns — can be torn down with one signal.
    const processGroup = process.platform !== "win32";

    // Companion services first (#0681): the main command's env names a live
    // API port, and each service's own cwd is validated the same way.
    const servicePids: number[] = [];
    const resolvedServices: { name: string; port: number }[] = [];
    for (const service of target.services) {
      const servicePort = portVars[service.token];
      if (servicePort === undefined) {
        return { ok: false, error: `preview service "${service.name}" has no reserved port` };
      }
      const serviceCwd = resolvePreviewCwd(root, service.cwd);
      if (!serviceCwd) {
        void this.killMany(servicePids, processGroup);
        return {
          ok: false,
          error: `preview service "${service.name}" cwd "${service.cwd}" is not inside the task's worktree`,
        };
      }
      const parts = this.commandParts(service.command, servicePort, portVars);
      let child: ChildProcess;
      try {
        child = spawn(parts.command, {
          cwd: serviceCwd,
          shell: true,
          detached: processGroup,
          stdio: ["ignore", "ignore", "pipe"],
          env: buildProjectConsumerEnv(
            this.config.root,
            projectEnvironmentConsumer("preview", target.label),
            {
              ...process.env,
              ...parts.env,
            },
          ),
        });
      } catch (err) {
        void this.killMany(servicePids, processGroup);
        return {
          ok: false,
          error: `could not launch preview service "${service.name}": ${(err as Error).message}`,
        };
      }
      if (!child.pid) {
        void this.killMany(servicePids, processGroup);
        return { ok: false, error: `could not launch preview service "${service.name}" (no pid)` };
      }
      servicePids.push(child.pid);
      resolvedServices.push({ name: service.name, port: servicePort });
      this.pipeBootErrors(child, taskId, `service "${service.name}"`);
      child.on("error", () => {
        this.bootErrors.delete(taskId);
      });
    }

    const parts = this.commandParts(target.command, port, portVars);
    let child: ChildProcess;
    try {
      child = spawn(parts.command, {
        cwd,
        shell: true,
        detached: processGroup,
        stdio: ["ignore", "ignore", "pipe"],
        env: buildProjectConsumerEnv(
          this.config.root,
          projectEnvironmentConsumer("preview", target.label),
          {
            ...process.env,
            ...parts.env,
          },
        ),
      });
    } catch (err) {
      void this.killMany(servicePids, processGroup);
      return { ok: false, error: `could not launch preview command: ${(err as Error).message}` };
    }
    const pid = child.pid;
    if (!pid) {
      void this.killMany(servicePids, processGroup);
      return { ok: false, error: "could not launch preview server (no pid)" };
    }

    this.pipeBootErrors(child, taskId, "");
    child.on("error", () => {
      this.bootErrors.delete(taskId);
    });
    child.on("exit", () => {
      this.bootErrors.delete(taskId);
      // A preview that dies on its own (crash, external kill) must drop out of
      // the registry so the drawer's Stop control and the SSE state stay true.
      const info = this.registry.get(taskId);
      if (info && info.pid === pid) {
        // The main process died: tear down any surviving companion services and
        // drop the entry, so a dead preview never leaves an orphan API behind.
        if (info.pids?.length) void this.killMany(info.pids, info.processGroup ?? false);
        this.registry.delete(taskId);
        this.adopted.delete(taskId);
        this.persistOrDrop();
        this.logLifecycle("exited", taskId, `preview process ${pid} exited on its own`);
        this.emit({ type: "preview", id: taskId, preview: null, at: now() });
      }
    });
    return { ok: true, pid, command: parts.command, processGroup, servicePids, resolvedServices };
  }

  /** Forward a child's stderr lines into the per-task boot-error buffer. */
  private pipeBootErrors(child: ChildProcess, taskId: string, prefix: string): void {
    child.stderr?.on("data", (c: Buffer) => {
      for (const line of c.toString("utf8").split("\n")) {
        const l = line.trim();
        if (l) this.bootErrors.set(taskId, prefix ? `[${prefix}] ${l}` : l);
      }
    });
  }

  /**
   * Kill a set of PIDs sharing one process group (#0681). Used to tear down a
   * whole multi-process preview atomically.
   */
  private async killMany(pids: number[], processGroup: boolean): Promise<void> {
    await Promise.all(pids.map((p) => this.kill(p, processGroup)));
  }

  /** Graceful SIGTERM, then SIGKILL after a short grace period. */
  private async kill(pid: number, processGroup = false): Promise<void> {
    // A building entry can carry pid 0 before its child spawned; signalling
    // pid 0/-0 would target OUR OWN process group — never do that.
    if (!Number.isInteger(pid) || pid <= 0) return;
    const signal = (sig: NodeJS.Signals): boolean => {
      try {
        process.kill(processGroup ? -pid : pid, sig);
        return true;
      } catch {
        return false;
      }
    };
    if (!signal("SIGTERM")) return; // already gone
    await sleep(400);
    try {
      process.kill(processGroup ? -pid : pid, 0);
    } catch {
      return; // exited on SIGTERM
    }
    signal("SIGKILL");
  }

  /** Persist the registry so a crashed main server's previews can be reaped. */
  private persist(): void {
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const payload: RegistryFile = {
        mainPid: process.pid,
        previews: Object.fromEntries(this.registry),
      };
      writeFileSync(this.file, JSON.stringify(payload, null, 2));
    } catch {
      /* persistence is best-effort */
    }
  }

  /** Persist, or remove the registry file once nothing is tracked. */
  private persistOrDrop(): void {
    if (this.registry.size > 0) {
      this.persist();
      return;
    }
    try {
      unlinkSync(this.file);
    } catch {
      /* already absent */
    }
  }
}
