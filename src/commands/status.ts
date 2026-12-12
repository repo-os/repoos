/**
 * `repoos status` — one-screen health/orientation snapshot for the
 * repo-as-OS (#0324). Think `git status`: server, build freshness, board,
 * worktrees, tunnel, git — collapsed into one screen so "what is off right
 * now?" never requires knowing which of five commands to run.
 *
 * Must work with the server STOPPED: the serve lockfile, the build marker,
 * `work/*.md` (via buildIndex), and git are read directly. When the server IS
 * up, the picture is enriched from `/api/health` and `/api/tunnel/readiness`
 * — but those calls are best-effort with tight timeouts, never required, and
 * can never make this command hang.
 *
 * `--json` prints the same snapshot machine-readably (shape documented in
 * docs/architecture.md, "repoos status"). Zero new runtime dependencies.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { execFileSync } from "node:child_process";
import { boardRoot, loadConfig, resolveServePort } from "../core/config.js";
import { buildIndex } from "../core/indexer.js";
import { checkBuildForRoot, readBuildMeta, readBuildStamp } from "../core/build.js";
import { isManagedService } from "../core/service-manager.js";
import { serverRegistrationState, type ServerRegistrationState } from "../core/server-registry.js";
import { readTunnelConfig } from "../core/tunnel.js";
import {
  readRegistry,
  reconcileIdentity,
  syncFromRepo,
  unionApps,
} from "../core/tunnel-registry.js";
import { currentBranch, isGitRepo, runGit } from "../core/git.js";
import { countWorktrees, formatGcEntryDetails, sweepStaleWorktrees } from "../core/worktree-gc.js";
import { isOrphanServeCommand, isPortListening } from "../server/serve-reaper.js";
import { STATUSES, type RepoOSConfig, type Status } from "../core/types.js";
import { driverRegistrationView } from "../server/driver-no-listener.js";
import { c } from "../cli/colors.js";
import { kv } from "../cli/layout.js";

// ── Snapshot shape (the documented, stable --json contract) ─────────────────

export interface StatusServer {
  /** Whether the listener is covered by a serve lock, alive without one, or stopped. */
  lifecycle: "managed" | "unmanaged" | "stopped";
  /**
   * True when a serve process for THIS repo is actually reachable: the
   * lockfile's PID is alive AND names a repoos serve process AND its port is
   * answering (or /api/health answers with this repo's root). A lock whose
   * PID was recycled by an unrelated process is NOT running — "running" is
   * grounded in the port, not just in /proc existence.
   */
  running: boolean;
  /** Port of the primary serve lock (live first, else most recent), else the probed port. */
  port: number | null;
  /** PID recorded in the primary lock — may name a dead process when running is false. */
  pid: number | null;
  host: string | null;
  /** ISO start time — from the lockfile, or /api/health when the lock is thin. */
  startedAt: string | null;
  startedAtSource: "lockfile" | "health" | null;
  uptimeSeconds: number | null;
  /**
   * The running server's OWN RepoOS build, reported by /api/health
   * (`serverVersion` / `serverBuildHash` / `serverBuildAt`) — the install the
   * serve binary was loaded from, NOT this repo's checkout. Null when the
   * server is down or too old to report them (#0701). Compared against the
   * CLI's own build to flag a stale server.
   */
  version: string | null;
  buildHash: string | null;
  buildAt: string | null;
  /**
   * Whether this repo has a RepoOS-managed OS service (`repoos service
   * install`). Distinguishes a managed service from a hand-run `repoos serve`
   * — both write a serve lock, so `lifecycle` alone cannot tell them apart
   * (#0701). Used to pick the restart hint.
   */
  managedService: boolean;
  /**
   * The running server's build vs this CLI's build: `stale` when they differ
   * (a restart would pick up fixes), `same` when they match, `unknown` when the
   * server is down or reports nothing comparable (#0701). Exposed so `--json`
   * scripts can detect a stale server without parsing human output.
   */
  buildState: "stale" | "same" | "unknown";
  /**
   * Result of probing /api/health on the port:
   *   "ok"          — answered and its root matches this repo
   *   "foreign"     — something answered, but it serves a different root
   *   "unreachable" — nothing answered
   */
  health: "ok" | "foreign" | "unreachable";
  /** The root the health probe reported (when it answered), for the mismatch note. */
  healthRoot: string | null;
  /** Number of serve lockfiles present (a repo may run more than one port). */
  locks: number;
  /**
   * Whether this server is discoverable in `~/.repoos/servers` (the source for
   * `repoos servers`, Hub and tailnet discovery). `excluded` means the server
   * deliberately skipped registration (preview, `REPOOS_NO_REGISTRY=1`, …);
   * `unregistered` means it intended to register but no matching entry exists.
   */
  registration: ServerRegistrationState | "not-running";
  /** Plain-language reason for `excluded` / `unregistered`, when known. */
  registrationReason: string | null;
}

export interface StatusBuild {
  /** Same codes as core/build.ts checkBuildForRoot. */
  code: "fresh" | "stale" | "no-marker" | "no-build" | "corrupt" | "dev-mode" | "published";
  stale: boolean;
  /**
   * Whether RepoOS's build-staleness contract applies to this checkout (see
   * BuildCheckResult.applicable in core/build.ts). `stale` stays true for a
   * non-RepoOS-build checkout so build-triggering callers still work — callers
   * that want to know whether this is a real problem, not just a pipeline that
   * doesn't use RepoOS's marker, should check `applicable` too rather than
   * `stale` alone.
   */
  applicable: boolean;
  message: string | null;
  version: string | null;
  buildAt: string | null;
}

export interface StatusActiveTask {
  id: string;
  title: string;
  branch: string;
  worktreePath: string | null;
  /** Branch exists but no usable worktree — the stuck-task signal. */
  worktreeMissing: boolean;
  updatedAt: string | null;
  needsInput: boolean;
}

export interface StatusDriver {
  expected: boolean;
  registered: boolean;
  name: string | null;
  listeningSince: string | null;
  lastSeen: string | null;
  noDriverListeningWarning: boolean;
}

export interface StatusSnapshot {
  generatedAt: string;
  root: string;
  server: StatusServer;
  driver: StatusDriver;
  /** The CLI's OWN build (this process's install) — the reference for the stale-server check (#0701). */
  cli: {
    version: string | null;
    buildHash: string | null;
    buildAt: string | null;
  };
  build: StatusBuild;
  board: {
    taskCount: number;
    counts: Record<Status, number>;
    active: StatusActiveTask[];
  };
  worktrees: {
    /** Registered worktrees including the main checkout and external ones. */
    count: number;
    /** Registered worktrees RepoOS manages (excludes external ones). */
    managedCount: number;
    warnThreshold: number;
    /** What `repoos gc --dry-run` would collect (same sweep, same inputs). */
    candidates: Array<{
      branch: string;
      path: string;
      reason: string;
      taskId?: string;
      taskStatus?: string;
      commitsAhead?: number;
      dirtyPaths?: string[];
      ignoredPaths?: string[];
      changedSourcePaths?: string[];
    }>;
    /** What gc would keep, with the reason it is kept. */
    retained: Array<{
      branch: string;
      path: string;
      reason: string;
      taskId?: string;
      taskStatus?: string;
      commitsAhead?: number;
      dirtyPaths?: string[];
      ignoredPaths?: string[];
      changedSourcePaths?: string[];
    }>;
    /** Registered worktrees outside RepoOS's managed directory (never touched). */
    external: Array<{ branch: string; path: string; reason: string }>;
    /** Why a sweep could not proceed, e.g. unreadable lifecycle state. */
    errors: string[];
    /** Counts mirror `gc --dry-run`, so the two views agree by construction. */
    counts: { candidates: number; retained: number; external: number };
  };
  tunnel: {
    configured: boolean;
    tunnelName: string | null;
    running: boolean;
    hostnames: string[];
  };
  git: {
    branch: string | null;
    clean: boolean;
    dirtyFiles: number;
    /** True when the reported branch IS `main`. */
    isMainBranch: boolean;
    /** Commits ahead of / behind `main` (null when branch is main or main is missing). */
    ahead: number | null;
    behind: number | null;
  };
}

export interface CollectStatusOptions {
  /** Overrides "now" — for tests. */
  now?: Date;
  /** /api/health fetch timeout in ms (default 800 — a status command must never hang). */
  probeTimeoutMs?: number;
  /** Overrides the probed port (lockfile → default derivation) — for hermetic tests. */
  probePort?: number;
}

export function serverLifecycle(running: boolean, locks: number): StatusServer["lifecycle"] {
  if (!running) return "stopped";
  return locks > 0 ? "managed" : "unmanaged";
}

// ── Collection ───────────────────────────────────────────────────────────────

interface ServeLockEntry {
  file: string;
  pid: number;
  port: number | null;
  host: string | null;
  startedAt: string | null;
  serveFlags: string[];
  alive: boolean;
  /** Registry intent recorded by the serving process (#1140). */
  registry: { state: "registered" | "excluded"; reason?: string } | null;
}

/** EPERM means "alive but not ours" — still alive. */
function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
  // kill -0 only proves SOME process owns the PID — after OS PID recycling it
  // may be an unrelated process that has nothing to do with this repo's
  // server. Verify the command line has the repoos serve shape (the same
  // matcher ServeReaper's orphan sweep uses) before trusting it. If `ps`
  // itself fails, keep the existence verdict: collectStatus independently
  // cross-checks the port before believing "running".
  if (process.platform === "win32") return true;
  try {
    const cmdline = execFileSync("ps", ["-p", String(pid), "-o", "command="], {
      encoding: "utf8",
      timeout: 2000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (!cmdline) return false; // gone between kill(0) and ps
    return isOrphanServeCommand(cmdline);
  } catch {
    return true;
  }
}

/** startedAt as a comparable number (missing/unparsable sorts oldest). */
function lockStartedMs(l: ServeLockEntry): number {
  const t = Date.parse(l.startedAt ?? "");
  return Number.isFinite(t) ? t : 0;
}

/**
 * Read every `.repoos/serve[-<port>].lock`. Locks are scoped per port (see
 * ServeReaper), so there can legitimately be more than one; they are ordered
 * live-first, then newest-first by `startedAt`, so the primary is the one
 * that matters. Exported for tests.
 */
export function readServeLocks(root: string, cacheDir: string): ServeLockEntry[] {
  let files: string[];
  try {
    files = readdirSync(join(root, cacheDir)).filter((f) => /^serve(?:-\d+)?\.lock$/.test(f));
  } catch {
    return [];
  }
  const out: ServeLockEntry[] = [];
  for (const file of files) {
    try {
      const raw = JSON.parse(readFileSync(join(root, cacheDir, file), "utf8")) as {
        pid?: unknown;
        port?: unknown;
        host?: unknown;
        startedAt?: unknown;
        serveFlags?: unknown;
        registry?: unknown;
      };
      const pid = typeof raw.pid === "number" && Number.isInteger(raw.pid) ? raw.pid : 0;
      const alive = pid > 0 && pid !== process.pid && pidAlive(pid);
      const serveFlags = Array.isArray(raw.serveFlags)
        ? raw.serveFlags.filter((f): f is string => typeof f === "string")
        : [];
      const rawRegistry =
        raw.registry && typeof raw.registry === "object"
          ? (raw.registry as { state?: unknown; reason?: unknown })
          : null;
      const registryState = rawRegistry?.state;
      const registry: ServeLockEntry["registry"] =
        registryState === "registered" || registryState === "excluded"
          ? {
              state: registryState,
              ...(typeof rawRegistry?.reason === "string" ? { reason: rawRegistry.reason } : {}),
            }
          : null;
      out.push({
        file,
        pid,
        port: typeof raw.port === "number" ? raw.port : null,
        host: typeof raw.host === "string" ? raw.host : null,
        startedAt: typeof raw.startedAt === "string" ? raw.startedAt : null,
        serveFlags,
        alive,
        registry,
      });
    } catch {
      /* corrupt lockfile — ignore; `repoos serve`'s reaper will clean it up */
    }
  }
  out.sort((a, b) => Number(b.alive) - Number(a.alive) || lockStartedMs(b) - lockStartedMs(a));
  return out;
}

interface HealthProbe {
  state: "ok" | "foreign" | "unreachable";
  root: string | null;
  version: string | null;
  buildHash: string | null;
  buildAt: string | null;
  serverStartedAt: string | null;
  driver?: StatusDriver | null;
}

async function probeHealth(port: number, root: string, timeoutMs: number): Promise<HealthProbe> {
  const miss: HealthProbe = {
    state: "unreachable",
    root: null,
    version: null,
    buildHash: null,
    buildAt: null,
    serverStartedAt: null,
  };
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return miss;
    const body = (await res.json()) as {
      ok?: unknown;
      root?: unknown;
      version?: unknown;
      serverVersion?: unknown;
      serverBuildHash?: unknown;
      serverBuildAt?: unknown;
      serverStartedAt?: unknown;
      driver?: unknown;
    };
    if (body.ok !== true || typeof body.root !== "string") return miss;
    const rawDriver = body.driver;
    let driver: StatusDriver | null = null;
    if (rawDriver && typeof rawDriver === "object") {
      const d = rawDriver as Record<string, unknown>;
      driver = {
        expected: d.expected === true,
        registered: d.registered === true,
        name: typeof d.name === "string" ? d.name : null,
        listeningSince: typeof d.listeningSince === "string" ? d.listeningSince : null,
        lastSeen: typeof d.lastSeen === "string" ? d.lastSeen : null,
        noDriverListeningWarning: d.noDriverListeningWarning === true,
      };
    }
    return {
      state: body.root === root ? "ok" : "foreign",
      root: body.root,
      // Prefer the running server's OWN build (serverVersion/serverBuildHash),
      // falling back to `version` for servers too old to report them — the
      // resolved server fields are what the CLI compares against its own build.
      version:
        typeof body.serverVersion === "string"
          ? body.serverVersion
          : typeof body.version === "string"
            ? body.version
            : null,
      buildHash: typeof body.serverBuildHash === "string" ? body.serverBuildHash : null,
      buildAt: typeof body.serverBuildAt === "string" ? body.serverBuildAt : null,
      serverStartedAt: typeof body.serverStartedAt === "string" ? body.serverStartedAt : null,
      driver,
    };
  } catch {
    return miss;
  }
}

/** pgrep for a running cloudflared tunnel process — same shape tunnel status uses. */
function tunnelProcessRunning(): boolean {
  try {
    return (
      execFileSync("pgrep", ["-f", "cloudflared.*tunnel.*run"], {
        encoding: "utf8",
        timeout: 2000,
        stdio: ["ignore", "pipe", "ignore"],
      }).trim() !== ""
    );
  } catch {
    return false;
  }
}

/** launchd/systemd service state for cloudflared — same shape tunnel status uses. */
function tunnelServiceRunning(): boolean {
  try {
    if (process.platform === "darwin") {
      const out = execFileSync("launchctl", ["list"], {
        encoding: "utf8",
        timeout: 2000,
        stdio: ["ignore", "pipe", "ignore"],
      });
      return out
        .split("\n")
        .some((line) => line.includes("com.cloudflare.cloudflared") && /^\s*\d+\s+/.test(line));
    }
    if (process.platform === "linux") {
      return (
        execFileSync("systemctl", ["is-active", "cloudflared"], {
          encoding: "utf8",
          timeout: 2000,
          stdio: ["ignore", "pipe", "ignore"],
        }).trim() === "active"
      );
    }
  } catch {
    /* service manager unavailable */
  }
  return false;
}

function readVersionFromMarker(root: string): string | null {
  try {
    const info = JSON.parse(readFileSync(join(root, "dist", ".build-info.json"), "utf8")) as {
      version?: unknown;
    };
    return typeof info.version === "string" && info.version ? info.version : null;
  } catch {
    return null;
  }
}

/**
 * Build the full snapshot. Everything is fail-soft: a missing lockfile, a dead
 * server, an unreadable marker, or absent git degrade the matching section —
 * never crash the command.
 */
export async function collectStatus(
  config: RepoOSConfig,
  opts: CollectStatusOptions = {},
): Promise<StatusSnapshot> {
  const now = opts.now ?? new Date();
  const root = config.root;
  const timeoutMs = opts.probeTimeoutMs ?? 800;

  // ── server ──
  const locks = readServeLocks(root, config.cacheDir);
  // The primary lock is live-first, then most recent — its facts are reported
  // even when dead, because "lockfile names pid X, which is gone" is exactly
  // the diagnostic a stopped-but-should-be-running repo needs.
  const primary = locks[0] ?? null;
  const primaryAlive = primary?.alive ?? false;
  // Probe the live lock's port; else a stale lock's port (the "lock is dead —
  // is anything still on it?" diagnostic); else this repo's default port.
  const probePort = opts.probePort ?? primary?.port ?? resolveServePort(root, config);
  const health = await probeHealth(probePort, root, timeoutMs);
  // Ground "running" in the port: when /api/health is unreachable, check
  // whether anything is actually listening before trusting the lock's
  // (possibly recycled) live PID.
  const portActive =
    health.state !== "unreachable" || (await isPortListening(probePort, "127.0.0.1"));
  const running = primaryAlive ? portActive : health.state === "ok";
  const lifecycle = serverLifecycle(running, locks.length);

  let startedAt = primary?.startedAt ?? null;
  let startedAtSource: "lockfile" | "health" | null = startedAt ? "lockfile" : null;
  if (!startedAt && health.state === "ok" && health.serverStartedAt) {
    // Thin lockfile — fall back to /api/health, as the spec asks.
    startedAt = health.serverStartedAt;
    startedAtSource = "health";
  }
  const uptimeMs = startedAt !== null ? Math.max(0, now.getTime() - Date.parse(startedAt)) : null;

  // ── cli (this process's own build — the stale-server reference) ──
  const cliMeta = readBuildMeta();
  const cli = {
    version: cliMeta.version,
    buildHash: cliMeta.hash,
    buildAt: cliMeta.buildAt,
  };

  // A running server that is intentionally absent from the registry is the
  // ThinkPad mismatch (#1140): status trusted the serve lock while
  // `repoos servers`/tailnet discovery read `~/.repoos/servers` and saw
  // nothing. Reconcile both and name the reason instead of hiding it.
  const registration = running
    ? serverRegistrationState({
        root,
        // Probe port is the port health answered on (primary's port by
        // default). Using it also covers a stale lock whose PID is dead while
        // a healthy server answers on `opts.probePort`.
        port: probePort,
        pid: primaryAlive ? (primary?.pid ?? null) : null,
        // A stale lock for a different endpoint must not label a healthy
        // server discovered on another port. Same-port intent is kept even
        // when `readServeLocks` cannot call the PID alive (in-process servers
        // share the caller's PID).
        lockRegistry: primary?.port === probePort ? (primary.registry ?? null) : null,
      })
    : { state: "not-running" as const, reason: null };

  const server: StatusServer = {
    lifecycle,
    running,
    // Report the port the server actually answered on; a stale primary lock
    // for another endpoint must not be printed as the running server's port
    // (#1140 review). With no health answer, keep the lock's diagnostic port.
    port: health.state === "ok" ? probePort : (primary?.port ?? probePort),
    pid: primary?.pid ?? null,
    host: primary?.host ?? null,
    startedAt,
    startedAtSource,
    uptimeSeconds: uptimeMs !== null && Number.isFinite(uptimeMs) ? uptimeMs / 1000 : null,
    // The running server's OWN build, from /api/health — only meaningful when
    // the probe reached this repo's server.
    version: health.state === "ok" ? health.version : null,
    buildHash: health.state === "ok" ? health.buildHash : null,
    buildAt: health.state === "ok" ? health.buildAt : null,
    managedService: isManagedService(root),
    buildState: "unknown",
    health: health.state,
    healthRoot: health.root,
    locks: locks.length,
    registration: registration.state,
    registrationReason: registration.reason,
  };
  // Fill in the comparison now that both sides exist — the same pure function
  // `renderStatus` warns with, exposed raw for `--json` scripts (#0701).
  server.buildState = serverBuildState(server, cli);

  // ── build (of THIS repo's checkout — not the running RepoOS install) ──
  const check = checkBuildForRoot(root);
  const build: StatusBuild = {
    code: check.code,
    stale: check.stale,
    applicable: check.applicable,
    message: check.message,
    // The project root's own marker version. Deliberately NOT falling back to
    // the server's RepoOS version: for a project repo (no marker) the build
    // line must say so, and the server line carries the RepoOS version (#0701).
    version: readVersionFromMarker(root),
    buildAt: readBuildStamp(root),
  };

  // ── board ──
  const idx = buildIndex(config);
  const active: StatusActiveTask[] = idx.tasks
    .filter((t) => t.status === "active")
    .map((t) => {
      const wt = t.git.worktreePath;
      const missing = !!t.branch && (!wt || !existsSync(wt));
      return {
        id: t.id,
        title: t.title,
        branch: t.branch,
        worktreePath: wt,
        worktreeMissing: missing,
        updatedAt: t.updated_at,
        needsInput: t.needsInput,
      };
    });

  // ── worktrees ──
  // Same sweep `repoos gc --dry-run` runs, fed the index we already built so
  // the board is only walked once. The counts therefore match gc by
  // construction, not by coincidence.
  const gc = sweepStaleWorktrees(config, { mode: "full", dryRun: true, tasks: idx.tasks });
  const registered = countWorktrees(root);
  const worktrees = {
    count: registered,
    managedCount: registered - gc.external.length,
    warnThreshold: config.worktreeWarnThreshold ?? 20,
    candidates: gc.removedWorktrees.map((w) => ({
      branch: w.branch,
      path: w.path,
      reason: w.reason,
      ...(w.taskId ? { taskId: w.taskId } : {}),
      ...(w.taskStatus ? { taskStatus: w.taskStatus } : {}),
      ...(w.commitsAhead !== undefined ? { commitsAhead: w.commitsAhead } : {}),
      ...(w.dirtyPaths ? { dirtyPaths: w.dirtyPaths } : {}),
      ...(w.ignoredPaths ? { ignoredPaths: w.ignoredPaths } : {}),
      ...(w.changedSourcePaths ? { changedSourcePaths: w.changedSourcePaths } : {}),
    })),
    retained: gc.retained.map((k) => ({
      branch: k.branch,
      path: k.path,
      reason: k.reason,
      ...(k.taskId ? { taskId: k.taskId } : {}),
      ...(k.taskStatus ? { taskStatus: k.taskStatus } : {}),
      ...(k.commitsAhead !== undefined ? { commitsAhead: k.commitsAhead } : {}),
      ...(k.dirtyPaths ? { dirtyPaths: k.dirtyPaths } : {}),
      ...(k.ignoredPaths ? { ignoredPaths: k.ignoredPaths } : {}),
      ...(k.changedSourcePaths ? { changedSourcePaths: k.changedSourcePaths } : {}),
    })),
    external: gc.external.map((e) => ({ branch: e.branch, path: e.path, reason: e.reason })),
    errors: gc.errors,
    counts: gc.summary,
  };

  // ── tunnel ──
  const tunnelCfg = readTunnelConfig(root);
  const configured = !!tunnelCfg.tunnelId;
  let tunnelRunning = false;
  // Machine-wide view (any repo's apps, from the registry), same merge
  // `/api/tunnel/readiness` does — falls back to this repo's own apps when
  // the registry hasn't been seeded yet.
  const registry = readRegistry();
  reconcileIdentity(registry, tunnelCfg);
  syncFromRepo(registry, tunnelCfg, root);
  let hostnames = Object.values({ ...tunnelCfg.apps, ...unionApps(registry) })
    .map((a) => a.hostname)
    .sort();
  if (configured) {
    tunnelRunning = tunnelProcessRunning() || tunnelServiceRunning();
    if (health.state === "ok") {
      // Server is up — prefer its readiness view (same data, live). Best
      // effort only: on auth-protected servers this endpoint 401s (the CLI
      // has no session), and the local answer below is identical to what
      // `repoos tunnel status` computes, so nothing is lost.
      try {
        const res = await fetch(`http://127.0.0.1:${probePort}/api/tunnel/readiness`, {
          signal: AbortSignal.timeout(Math.max(timeoutMs, 2000)),
        });
        if (res.ok) {
          const body = (await res.json()) as {
            running?: unknown;
            publishedHostnames?: unknown;
          };
          if (typeof body.running === "boolean") tunnelRunning = body.running;
          if (Array.isArray(body.publishedHostnames)) {
            hostnames = body.publishedHostnames
              .filter((h): h is string => typeof h === "string")
              .sort();
          }
        }
      } catch {
        /* readiness is enrichment only — local answer stands */
      }
    }
  }

  // ── git (the main checkout — the repo-as-OS itself) ──
  const branch = currentBranch(root);
  let clean = true;
  let dirtyFiles = 0;
  let ahead: number | null = null;
  let behind: number | null = null;
  if (branch) {
    const st = await runGit(root, ["status", "--porcelain"], 4000);
    if (st.status === 0) {
      dirtyFiles = st.stdout.split("\n").filter((l) => l.trim() !== "").length;
      clean = dirtyFiles === 0;
    }
    if (branch !== "main") {
      const [a, b] = await Promise.all([
        runGit(root, ["rev-list", "--count", `main..${branch}`], 4000),
        runGit(root, ["rev-list", "--count", `${branch}..main`], 4000),
      ]);
      ahead = a.status === 0 ? Number(a.stdout.trim()) || 0 : null;
      behind = b.status === 0 ? Number(b.stdout.trim()) || 0 : null;
    }
  }

  const localDriver = driverRegistrationView(config);
  const driverFromHealth = health.state === "ok" ? (health.driver ?? null) : null;
  const driver: StatusDriver = driverFromHealth ?? {
    expected: localDriver.expected,
    registered: localDriver.registered,
    name: localDriver.name,
    listeningSince: localDriver.listeningSince,
    lastSeen: localDriver.lastSeen,
    noDriverListeningWarning: false,
  };

  return {
    generatedAt: now.toISOString(),
    root,
    server,
    driver,
    cli,
    build,
    board: {
      taskCount: idx.taskCount,
      counts: idx.counts,
      active,
    },
    worktrees,
    tunnel: {
      configured,
      tunnelName: configured ? tunnelCfg.name : null,
      running: tunnelRunning,
      hostnames,
    },
    git: {
      branch,
      clean,
      dirtyFiles,
      isMainBranch: branch === "main",
      ahead,
      behind,
    },
  };
}

// ── Formatting helpers ───────────────────────────────────────────────────────

/** "42s" | "5m 07s" | "3h 42m" | "2d 4h" */
export function formatUptime(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, "0")}s`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${String(m % 60).padStart(2, "0")}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Local "14:02" on the same day, else "Sep 2 14:02". */
export function formatSince(iso: string, now: Date): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "?";
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  return sameDay ? hm : `${MONTHS[d.getMonth()]} ${d.getDate()} ${hm}`;
}

/** "41s ago" | "5m ago" | "3h 02m ago" | "2d ago" — for last-activity stamps. */
export function formatRel(iso: string | null, now: Date): string {
  if (!iso) return "?";
  const ms = now.getTime() - Date.parse(iso);
  if (!Number.isFinite(ms)) return "?";
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${String(m % 60).padStart(2, "0")}m ago`;
  return `${Math.floor(h / 24)}d ago`;
}

function truncate(s: string, n: number): string {
  return s.length <= n ? s : s.slice(0, n - 1) + "…";
}

/** First 7 chars of a build hash, or null. A hash is a sha256 hex digest. */
export function shortHash(hash: string | null): string | null {
  if (!hash) return null;
  return hash.slice(0, 7);
}

/**
 * Is the running server's build different from this CLI's own build? `true`
 * means the server predates (or otherwise diverges from) the installed CLI, so
 * a restart would pick up fixes (#0701). `"unknown"` when neither a hash nor a
 * timestamp is comparable — we never warn on a guess.
 *
 * Build hash is the precise signal; when a server is too old to report one we
 * fall back to the build timestamp, then to the version.
 */
export function serverBuildState(
  server: StatusServer,
  cli: StatusSnapshot["cli"],
): "stale" | "same" | "unknown" {
  if (!server.running) return "unknown";
  if (server.buildHash && cli.buildHash) {
    return server.buildHash === cli.buildHash ? "same" : "stale";
  }
  const sAt = server.buildAt ? Date.parse(server.buildAt) : NaN;
  const cAt = cli.buildAt ? Date.parse(cli.buildAt) : NaN;
  if (Number.isFinite(sAt) && Number.isFinite(cAt)) {
    return sAt < cAt ? "stale" : "same";
  }
  if (server.version && cli.version) {
    return server.version === cli.version ? "same" : "stale";
  }
  return "unknown";
}

/** The command that restarts this repo's server — matches how it is running. */
export function restartHint(_server: StatusServer): string {
  return "repoos restart";
}

/** `v0.5.66 (build abc123)` for the running server, degrading gracefully. */
export function serverIdentity(server: StatusServer): string {
  const hash = shortHash(server.buildHash);
  if (!server.version && !hash) return "version unknown";
  const ver = server.version ? `v${server.version}` : "version unknown";
  return hash ? `${ver} (build ${hash})` : ver;
}

// ── Rendering ────────────────────────────────────────────────────────────────

const LABEL = 10;

function row(label: string, text: string): void {
  // Shared label/value layout (#0591): values wrap at the terminal width with a
  // hanging indent instead of running past the edge.
  console.log(kv([{ label: c.dim(label), value: text }], { indent: 2, gap: 0, labelWidth: LABEL }));
}

function sub(text: string): void {
  console.log("  " + " ".repeat(LABEL) + text);
}

export function renderStatus(s: StatusSnapshot, now: Date = new Date()): void {
  console.log("");
  console.log("  " + c.bold(c.cyan("RepoOS status")) + c.dim(" — " + basename(s.root)));
  console.log(c.dim("  " + s.root));

  // Stale build FIRST and loud — per AGENTS.md it is the #1 time-waster in
  // this repo; it must never read as a quiet footnote.
  // Only when the RepoOS build contract applies: no dist/ or no marker means
  // this checkout isn't using our build pipeline, so the "skip" message isn't a
  // warning (#0349).
  const buildCheckApplicable = s.build.code !== "no-build" && s.build.code !== "no-marker";
  if (s.build.stale && buildCheckApplicable && s.build.message) {
    console.log("");
    for (const line of s.build.message.split("\n")) {
      console.log(c.bold(c.yellow("  ⚠ " + line.trim())));
    }
  }

  const driverLine = s.driver.registered
    ? `${s.driver.name || "unnamed"} · last seen ${s.driver.lastSeen ?? "?"}`
    : "no driver";
  row("driver", driverLine);
  if (s.driver.noDriverListeningWarning) {
    sub(c.yellow("⚠ no driver is listening — driver-needed work is waiting"));
  }

  // A running server older than the installed CLI is the tuk-private failure
  // (#0701): it kept serving five-day-old code and nothing said so. Warn
  // before the server line, with the restart that actually applies.
  const serverState = serverBuildState(s.server, s.cli);
  if (serverState === "stale") {
    const from = s.server.version ? `v${s.server.version}` : "an older build";
    const to = s.cli.version ? `v${s.cli.version}` : "the installed CLI";
    console.log("");
    console.log(
      c.bold(c.yellow("  ⚠ server is older than the installed CLI")) +
        c.dim(` (${from} → ${to}) — restart to pick up fixes`),
    );
    console.log(c.dim("    restart with ") + c.cyan(restartHint(s.server)));
  }

  console.log("");

  // server
  const sv = s.server;
  if (sv.running) {
    const bits: string[] = [];
    if (sv.port !== null) bits.push(`port ${sv.port}`);
    if (sv.pid !== null) bits.push(`pid ${sv.pid}`);
    bits.push(serverIdentity(sv));
    if (sv.startedAt) {
      bits.push(
        `up ${formatUptime((sv.uptimeSeconds ?? 0) * 1000)} (since ${formatSince(sv.startedAt, now)})`,
      );
    } else {
      bits.push("start time unknown");
    }
    row(
      "server",
      c.green("● running") +
        c.dim(
          sv.managedService
            ? " · managed service"
            : sv.lifecycle === "unmanaged"
              ? " · outside serve-lock lifecycle"
              : " · hand-run serve",
        ) +
        c.dim(" · ") +
        bits.join(c.dim(" · ")),
    );
    if (sv.health === "foreign") {
      sub(
        c.yellow(
          `⚠ port ${sv.port} answers, but it serves ${sv.healthRoot ?? "a different repo"} — wrong port?`,
        ),
      );
    } else if (sv.health === "unreachable") {
      sub(
        c.yellow(
          `⚠ port ${sv.port} is listening but /api/health is not answering — the server may be hung`,
        ),
      );
    } else if (sv.pid === null) {
      sub(c.dim("no serve lockfile — live via /api/health; restart `repoos serve` to restore it"));
    }
    if (sv.registration === "excluded") {
      sub(
        c.yellow(
          `⚠ not in the running-server registry (${sv.registrationReason ?? "intentionally excluded"}) — ` +
            "`repoos servers` and tailnet discovery will not list this server",
        ),
      );
    } else if (sv.registration === "unregistered") {
      sub(
        c.yellow(
          "⚠ running but missing from ~/.repoos/servers" +
            (sv.registrationReason ? ` (${sv.registrationReason})` : "") +
            " — `repoos servers` and tailnet discovery will not list it; restart `repoos serve` to republish",
        ),
      );
    }
    if (sv.locks > 1) sub(c.dim(`+ ${sv.locks - 1} more serve lock(s) — check other ports`));
  } else {
    let line = c.red("○ stopped") + c.dim(" — no live serve process for this repo");
    if (sv.pid !== null) {
      line +=
        "\n" +
        " ".repeat(LABEL) +
        c.dim(
          `last lock: pid ${sv.pid}` +
            (sv.port !== null ? ` · port ${sv.port}` : "") +
            (sv.startedAt ? ` · started ${formatSince(sv.startedAt, now)}` : ""),
        );
    }
    if (sv.health === "foreign") {
      line +=
        "\n" +
        " ".repeat(LABEL) +
        c.yellow(
          `⚠ but port ${sv.port} is answering for ${sv.healthRoot ?? "another repo"} — wrong port?`,
        );
    }
    row("server", line);
  }

  // build (of THIS checkout — for a project repo there is no RepoOS marker, so
  // say that plainly instead of the old "(no dist build — source checkout)",
  // which read as if every project were a RepoOS source checkout. #0701)
  const buildBits = [
    s.build.applicable
      ? s.build.stale
        ? c.yellow("● stale")
        : c.green("● fresh")
      : c.dim("● n/a"),
    s.build.version ? c.dim("v" + s.build.version) : c.dim("no RepoOS build"),
    s.build.buildAt
      ? c.dim("built " + formatSince(s.build.buildAt, now))
      : c.dim("build time unknown"),
  ];
  row("build", buildBits.join(c.dim(" · ")));
  if (!s.build.applicable) {
    sub(
      c.dim(
        "(this checkout isn't a RepoOS build — the server line shows the running RepoOS build)",
      ),
    );
  }

  // board
  const counts = STATUSES.map((st) => `${st} ${s.board.counts[st] ?? 0}`).join(c.dim(" · "));
  row("board", c.bold(String(s.board.taskCount)) + c.dim(" tasks · ") + counts);
  for (const t of s.board.active) {
    const flags: string[] = [];
    if (t.needsInput) flags.push(c.yellow("waiting for you"));
    if (t.worktreeMissing) flags.push(c.red("⚠ worktree missing"));
    console.log(
      "\n" +
        "    " +
        c.dim("#" + t.id) +
        "  " +
        truncate(t.title, 60) +
        c.dim("  · updated " + formatRel(t.updatedAt, now)) +
        (flags.length ? "  " + flags.join(c.dim(" · ")) : ""),
    );
    sub(c.dim("branch   ") + (t.branch ? c.cyan(truncate(t.branch, 80)) : c.dim("— none yet")));
    sub(
      c.dim("worktree ") +
        (t.worktreePath && !t.worktreeMissing
          ? c.dim(truncate(t.worktreePath, 100))
          : t.worktreeMissing
            ? c.red("missing")
            : c.dim("none")),
    );
  }
  if (s.board.active.length === 0) sub(c.dim("nothing active"));

  // worktrees
  const threshold = s.worktrees.warnThreshold;
  const ws = s.worktrees;
  const wtCounts = ws.counts;
  const wtBits = [`${ws.count} registered`];
  if (ws.managedCount !== ws.count) {
    wtBits.push(`${ws.managedCount} managed`);
  }
  if (threshold > 0) wtBits.push(`advisory ceiling ${threshold}`);
  wtBits.push(`${wtCounts.candidates} safe candidate${wtCounts.candidates === 1 ? "" : "s"}`);
  wtBits.push(`${wtCounts.retained} retained`);
  wtBits.push(`${wtCounts.external} external`);
  row("worktrees", wtBits.join(c.dim(" · ")));
  for (const w of ws.candidates) {
    sub(
      c.yellow("candidate ") +
        c.cyan(w.branch || "(detached)") +
        c.dim(` — ${w.reason}`) +
        c.dim("  " + w.path),
    );
  }
  for (const k of ws.retained) {
    sub(c.dim("kept      ") + c.cyan(k.branch || "(detached)") + c.dim(`  — ${k.reason}`));
    const detail = formatGcEntryDetails(k);
    if (detail) sub(c.dim(`            ${detail}`));
  }
  for (const e of ws.external) {
    sub(c.dim("external  ") + c.dim(e.branch || "(detached)") + c.dim(`  — ${e.reason}`));
  }
  for (const e of ws.errors) {
    sub(c.red("error     ") + c.red(e));
  }
  if (wtCounts.candidates > 0) {
    sub(c.dim("          run ") + c.cyan("repoos gc") + c.dim(" to reclaim the candidates"));
  }

  // tunnel
  if (!s.tunnel.configured) {
    row(
      "tunnel",
      c.dim("not configured") + c.dim("  (") + c.cyan("repoos tunnel setup") + c.dim(")"),
    );
  } else {
    const state = s.tunnel.running ? c.green("running") : c.yellow("not running");
    const hosts = s.tunnel.hostnames.length
      ? `${s.tunnel.hostnames.length} published: ${s.tunnel.hostnames.join(", ")}`
      : "no hostnames published";
    row(
      "tunnel",
      c.cyan(s.tunnel.tunnelName ?? "tunnel") + c.dim(" · ") + state + c.dim(" · " + hosts),
    );
  }

  // git
  if (!s.git.branch) {
    row("git", c.dim(isGitRepo(s.root) ? "unknown branch" : "not a git repository"));
  } else {
    const bits = [c.cyan(s.git.branch)];
    bits.push(
      s.git.clean
        ? c.green("clean")
        : c.yellow(`dirty (${s.git.dirtyFiles} file${s.git.dirtyFiles === 1 ? "" : "s"})`),
    );
    if (!s.git.isMainBranch && (s.git.ahead !== null || s.git.behind !== null)) {
      bits.push(c.dim(`↑${s.git.ahead ?? "?"} ↓${s.git.behind ?? "?"} vs main`));
    }
    row("git", bits.join(c.dim(" · ")));
  }

  console.log("");
}

// ── Command entry ────────────────────────────────────────────────────────────

/** `repoos status [--json]` */
export async function cmdStatus(argv: string[]): Promise<void> {
  const asJson = argv.includes("--json");
  try {
    const { root, fromWorktree } = boardRoot();
    if (fromWorktree) {
      // stderr so `--json` stdout stays machine-clean — same note list/gc print.
      console.error(
        c.yellow("  ⚠ ") +
          c.dim("running from inside a linked worktree — reporting the MAIN checkout (") +
          c.cyan(root) +
          c.dim(")"),
      );
    }
    const config = loadConfig(root);
    const snapshot = await collectStatus(config);
    if (asJson) {
      console.log(JSON.stringify(snapshot, null, 2));
    } else {
      renderStatus(snapshot);
    }
  } catch (e) {
    console.error(c.red("  repoos status failed: ") + (e as Error).message);
    process.exitCode = 1;
  }
}
