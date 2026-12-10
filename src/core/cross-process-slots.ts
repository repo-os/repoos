import {
  mkdirSync,
  rmSync,
  writeFileSync,
  readFileSync,
  existsSync,
  utimesSync,
  readdirSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { randomBytes } from "node:crypto";
import { execFile, spawnSync } from "node:child_process";
export const STALE_MS = 75 * 1000;
export const WEDGED_AFTER_MS = STALE_MS;
export const WEDGED_RECLAIM_AFTER_MS = 150 * 1000;
const LEGACY_STALE_MS = 30 * 60 * 1000;
const HEARTBEAT_MS = 15_000;

function processIsAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  if (process.platform !== "win32") {
    const result = spawnSync("ps", ["-o", "stat=", "-p", String(pid)], {
      encoding: "utf8",
      timeout: 1_000,
    });
    if (result.status === 0 && result.stdout.trim()) {
      return !result.stdout.trim().startsWith("Z");
    }
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

function processStartToken(pid: number): string | undefined {
  if (process.platform === "win32") return undefined;
  const result = spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], {
    encoding: "utf8",
    timeout: 1_000,
  });
  return result.status === 0 && result.stdout.trim() ? result.stdout.trim() : undefined;
}

/** Exposed for unit tests that build starter JSON fixtures (#1329). */
export function sharedAndroidHolderStartToken(pid: number): string | undefined {
  return processStartToken(pid);
}

function monotonicMs(): number {
  return Number(process.hrtime.bigint() / 1_000_000n);
}

interface SlotTimestamp {
  wallMs?: number;
  monotonicMs?: number;
  /** PID of the process that wrote the timestamp. */
  pid?: number;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/**
 * Read a `.heartbeat.json` / `.started.json` timestamp.
 *
 * The monotonic value is process-relative under Bun and system-uptime under
 * Node, so it must never be compared across processes (#1032). The wall clock
 * is the only cross-process age source.
 */
function readSlotTimestamp(path: string): SlotTimestamp | undefined {
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    const wallMs = finiteNumber(raw.wallMs);
    const monotonicMs = finiteNumber(raw.monotonicMs);
    const pid = typeof raw.pid === "number" && Number.isInteger(raw.pid) ? raw.pid : undefined;
    if (wallMs === undefined && monotonicMs === undefined) return undefined;
    return { wallMs, monotonicMs, pid };
  } catch {
    return undefined;
  }
}

/**
 * Age of a slot timestamp. The writer's monotonic reading is only comparable
 * when this process wrote it; otherwise use its wall clock. An unusable
 * timestamp returns undefined so callers fall back to the directory mtime.
 */
function slotTimestampAgeMs(timestamp: SlotTimestamp | undefined): number | undefined {
  if (!timestamp) return undefined;
  if (timestamp.pid === process.pid && timestamp.monotonicMs !== undefined) {
    return Math.max(0, monotonicMs() - timestamp.monotonicMs);
  }
  if (timestamp.wallMs !== undefined) return Math.max(0, Date.now() - timestamp.wallMs);
  return undefined;
}

function processGroupHasLiveMembers(pgid: number): boolean {
  if (process.platform !== "win32") {
    const result = spawnSync("ps", ["-axo", "pgid=,stat="], {
      encoding: "utf8",
      timeout: 1_000,
    });
    if (result.status === 0) {
      return result.stdout.split(/\r?\n/).some((line) => {
        const [group, state] = line.trim().split(/\s+/, 2);
        return Number(group) === pgid && Boolean(state) && !state.startsWith("Z");
      });
    }
  }
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

function terminateHolder(dir: string): boolean {
  if (process.platform === "win32") return false;
  try {
    const meta = JSON.parse(readFileSync(join(dir, ".meta.json"), "utf8")) as Record<
      string,
      unknown
    >;
    const pid = Number(readFileSync(join(dir, ".holder"), "utf8"));
    if (meta.kind !== "local-check") return true;
    if (!Number.isInteger(pid) || pid <= 0) return false;
    const target = meta.processGroup === true ? -pid : pid;
    const alive = () =>
      meta.processGroup === true ? processGroupHasLiveMembers(pid) : processIsAlive(pid);
    try {
      process.kill(target, "SIGTERM");
    } catch {
      return !alive();
    }
    const wait = new Int32Array(new SharedArrayBuffer(4));
    const deadline = Date.now() + 2_000;
    while (Date.now() < deadline && alive()) Atomics.wait(wait, 0, 0, 100);
    if (alive()) {
      try {
        process.kill(target, "SIGKILL");
      } catch {
        /* group exited */
      }
      const killDeadline = Date.now() + 2_000;
      while (Date.now() < killDeadline && alive()) Atomics.wait(wait, 0, 0, 100);
    }
    return !alive();
  } catch {
    return false;
  }
}

export class SlotQueueTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SlotQueueTimeoutError";
  }
}

export interface SlotAcquireOptions {
  slots: number;
  lockRoot: string;
  waitTimeoutMs: number;
  /** Written into the slot dir for debugging and stale recovery. */
  meta?: Record<string, unknown>;
  onQueued?: (ahead: number, position: number, blockedByEmulator?: boolean) => void;
  onWaiterCleared?: () => void;
  onHeartbeat?: () => void;
  staleAfterMs?: number;
  reclaimGraceMs?: number;
  /** Delay between acquire attempts while queued (default 500). Tests shorten it. */
  pollMs?: number;
  /** Account for the host's shared Android emulator in this pool. */
  sharedAndroid?: boolean;
  /** This job uses the shared emulator and may run alongside it at limit one. */
  androidCheck?: boolean;
  /** Injectable for deterministic tests. */
  androidRunning?: () => boolean;
}

const SHARED_ANDROID_EMULATOR_LINE = /^emulator-\d+\s+\S+/m;

/** Written by the reference `emu` wrapper when something calls `emu start`. */
export const SHARED_ANDROID_STARTER_PATH = "/tmp/emu.starter.json";

export interface SharedAndroidStarter {
  pid: number;
  startToken: string;
  project?: string;
}

function sharedAndroidReportedInStatus(stdout: string): boolean {
  return SHARED_ANDROID_EMULATOR_LINE.test(stdout);
}

export function readSharedAndroidStarter(
  path = SHARED_ANDROID_STARTER_PATH,
): SharedAndroidStarter | undefined {
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    const pid = Number(raw.pid);
    const startToken = typeof raw.startToken === "string" ? raw.startToken.trim() : "";
    if (!Number.isInteger(pid) || pid <= 0 || !startToken) return undefined;
    const project = typeof raw.project === "string" ? raw.project : undefined;
    return { pid, startToken, project };
  } catch {
    return undefined;
  }
}

export function sharedAndroidStarterIsLive(starter: SharedAndroidStarter): boolean {
  if (!processIsAlive(starter.pid)) return false;
  const token = processStartToken(starter.pid);
  return Boolean(token && token === starter.startToken);
}

function hasLiveMarkedSharedAndroidCheck(lockRoot: string | undefined): boolean {
  if (!lockRoot) return false;
  return inspectCrossProcessSlots(lockRoot).some(
    (holder) => !holder.dead && holder.meta?.sharedAndroidCheck === true,
  );
}

let sharedAndroidOrphanReclaimAt = 0;
const SHARED_ANDROID_ORPHAN_RECLAIM_COOLDOWN_MS = 30_000;

function tryReclaimOrphanSharedAndroid(
  wrapper: string,
  starterPath = SHARED_ANDROID_STARTER_PATH,
): void {
  const now = Date.now();
  if (now - sharedAndroidOrphanReclaimAt < SHARED_ANDROID_ORPHAN_RECLAIM_COOLDOWN_MS) return;
  sharedAndroidOrphanReclaimAt = now;
  try {
    spawnSync(wrapper, ["stop"], { encoding: "utf8", timeout: 5_000 });
  } catch {
    /* best effort */
  }
  try {
    rmSync(starterPath, { force: true });
  } catch {
    /* best effort */
  }
  clearSharedAndroidProbeCacheForReclaim();
}

function clearSharedAndroidProbeCacheForReclaim(): void {
  sharedAndroidProbeCache = null;
  sharedAndroidAdmissionCache = null;
}

export interface SharedAndroidRunningOptions {
  starterPath?: string;
  /** Host-wide local check slot root; needed to see marked emulator checks. */
  lockRoot?: string;
  /** When true, best-effort `emu stop` for a dead starter with no marked check (#1329). */
  reclaimOrphan?: boolean;
}

/**
 * Whether the emulator reported by `emu status` occupies one heavy-job unit.
 * A dead starter with no live marked check is reclaimed on the admission path only.
 */
export function sharedAndroidCountsTowardBudget(
  statusOk: boolean,
  stdout: string,
  wrapper: string,
  opts?: SharedAndroidRunningOptions,
): boolean {
  if (!statusOk || !sharedAndroidReportedInStatus(stdout ?? "")) return false;
  const starterPath = opts?.starterPath ?? SHARED_ANDROID_STARTER_PATH;
  const starter = readSharedAndroidStarter(starterPath);
  if (!starter) return true;
  if (sharedAndroidStarterIsLive(starter)) return true;
  if (hasLiveMarkedSharedAndroidCheck(opts?.lockRoot)) return true;
  if (opts?.reclaimOrphan) {
    tryReclaimOrphanSharedAndroid(wrapper, starterPath);
    return false;
  }
  // Stats and other read paths keep counting until admission reclaims (#1329).
  return true;
}

/** The reference host wrapper reports its single configured emulator via ADB. */
export function sharedAndroidRunning(
  wrapper = join(homedir(), "bin", "emu"),
  opts?: SharedAndroidRunningOptions,
): boolean {
  const result = spawnSync(wrapper, ["status"], {
    encoding: "utf8",
    timeout: 2_000,
  });
  return sharedAndroidCountsTowardBudget(
    result.status === 0,
    result.stdout ?? "",
    wrapper,
    { ...opts, reclaimOrphan: opts?.reclaimOrphan ?? Boolean(opts?.lockRoot) },
  );
}

const SHARED_ANDROID_STATS_PROBE_TTL_MS = 5_000;
let sharedAndroidProbeCache: { at: number; value: boolean } | null = null;
let sharedAndroidProbeInFlight = false;
let sharedAndroidAdmissionCache: { at: number; value: boolean } | null = null;

function probeSharedAndroidForAdmission(probe: () => boolean): boolean {
  const now = Date.now();
  if (
    sharedAndroidAdmissionCache &&
    now - sharedAndroidAdmissionCache.at < SHARED_ANDROID_STATS_PROBE_TTL_MS
  ) {
    return sharedAndroidAdmissionCache.value;
  }
  const value = probe();
  sharedAndroidAdmissionCache = { at: now, value };
  return value;
}

/**
 * Cached host probe for stats and other read-mostly callers (avoids adb per
 * SSE tick). With no injected probe it NEVER blocks: stats run on the git
 * worker, where a hung adb would stall every response (#0962). A stale cache
 * returns the last known value at once and refreshes in the background with an
 * async spawn; before the first refresh completes it reports "not running".
 * An injected probe (tests) is called synchronously.
 */
export function probeSharedAndroidForStats(probe?: () => boolean): boolean {
  const now = Date.now();
  const fresh =
    sharedAndroidProbeCache && now - sharedAndroidProbeCache.at < SHARED_ANDROID_STATS_PROBE_TTL_MS;
  if (fresh) return sharedAndroidProbeCache!.value;
  if (probe) {
    const value = probe();
    sharedAndroidProbeCache = { at: now, value };
    return value;
  }
  if (!sharedAndroidProbeInFlight) {
    sharedAndroidProbeInFlight = true;
    const wrapper = join(homedir(), "bin", "emu");
    const done = (value: boolean): void => {
      sharedAndroidProbeCache = { at: Date.now(), value };
      sharedAndroidProbeInFlight = false;
    };
    try {
      const lockRoot = localCheckLockRoot("", "");
      execFile(wrapper, ["status"], { encoding: "utf8", timeout: 2_000 }, (err, stdout) =>
        done(
          sharedAndroidCountsTowardBudget(!err, stdout ?? "", wrapper, {
            lockRoot,
            reclaimOrphan: false,
          }),
        ),
      );
    } catch {
      done(false);
    }
  }
  return sharedAndroidProbeCache?.value ?? false;
}

/** Clear the stats probe cache (unit tests). */
export function clearSharedAndroidProbeCache(): void {
  sharedAndroidProbeCache = null;
  sharedAndroidProbeInFlight = false;
  sharedAndroidAdmissionCache = null;
  sharedAndroidOrphanReclaimAt = 0;
}

function slotDirs(lockRoot: string): string[] {
  try {
    return readdirSync(lockRoot)
      .filter((n) => /^\d+$/.test(n))
      .map((n) => join(lockRoot, String(n)));
  } catch {
    return [];
  }
}

function isStaleSlot(
  dir: string,
  staleAfterMs = WEDGED_AFTER_MS,
  reclaimGraceMs = WEDGED_RECLAIM_AFTER_MS,
): boolean {
  // A slot's recorded owner is authoritative when its process has exited;
  // heartbeat timestamps alone can leave a dead close-out blocking for 30m.
  let kind: unknown;
  try {
    const rawPid = readFileSync(join(dir, ".holder"), "utf8").trim();
    if (/^\d+$/.test(rawPid)) {
      const pid = Number(rawPid);
      if (!processIsAlive(pid)) return true;
      try {
        const meta = JSON.parse(readFileSync(join(dir, ".meta.json"), "utf8")) as Record<
          string,
          unknown
        >;
        kind = meta.kind;
        const recorded =
          typeof meta.processStartToken === "string" ? meta.processStartToken : undefined;
        const current = processStartToken(pid);
        if (recorded && current && recorded !== current) return true;
      } catch {
        /* identity metadata may be absent in older slot dirs */
      }
    }
  } catch {
    // A slot without holder metadata may be mid-creation; use its age below.
  }
  try {
    const st = statSync(dir);
    let age = Date.now() - st.mtimeMs;
    const heartbeatAge = slotTimestampAgeMs(readSlotTimestamp(join(dir, ".heartbeat.json")));
    if (heartbeatAge !== undefined) age = heartbeatAge;
    if (age > staleAfterMs) {
      if (kind !== "local-check") return age > LEGACY_STALE_MS;
      return age >= staleAfterMs + reclaimGraceMs ? terminateHolder(dir) : false;
    }
    return false;
  } catch {
    return true;
  }
}

export interface LocalSlotHolder {
  slot: number;
  pid?: number;
  ageMs: number;
  heartbeatAgeMs: number;
  wedged: boolean;
  dead: boolean;
  meta?: Record<string, unknown>;
}

function holderIsDead(pid: number | undefined): boolean {
  if (!pid || !Number.isInteger(pid) || pid <= 0) return false;
  return !processIsAlive(pid);
}

/** Read local slot ownership for the Checks surface and CLI diagnostics. */
export function inspectCrossProcessSlots(
  lockRoot: string,
  slots?: number,
  staleAfterMs = WEDGED_AFTER_MS,
): LocalSlotHolder[] {
  const dirs = new Map(
    slotDirs(lockRoot).map((dir) => [Number(dir.slice(dir.lastIndexOf("/") + 1)), dir]),
  );
  const indexes =
    slots == null
      ? [...dirs.keys()].sort((a, b) => a - b)
      : Array.from({ length: slots }, (_, i) => i);
  return indexes.map((slot) => {
    const dir = dirs.get(slot);
    if (!dir) return { slot, ageMs: 0, heartbeatAgeMs: 0, wedged: false, dead: false };
    let pid: number | undefined;
    let meta: Record<string, unknown> | undefined;
    let ageMs = 0;
    let heartbeatAgeMs = 0;
    try {
      pid = Number(readFileSync(join(dir, ".holder"), "utf8")) || undefined;
      meta = JSON.parse(readFileSync(join(dir, ".meta.json"), "utf8")) as Record<string, unknown>;
      ageMs = Math.max(0, Date.now() - statSync(dir).mtimeMs);
      heartbeatAgeMs = ageMs;
      const heartbeatAge = slotTimestampAgeMs(readSlotTimestamp(join(dir, ".heartbeat.json")));
      if (heartbeatAge !== undefined) heartbeatAgeMs = heartbeatAge;
      const startedAge = slotTimestampAgeMs(readSlotTimestamp(join(dir, ".started.json")));
      if (startedAge !== undefined) ageMs = startedAge;
    } catch {
      try {
        ageMs = Math.max(0, Date.now() - statSync(dir).mtimeMs);
      } catch {
        /* disappeared during inspection */
      }
    }
    return {
      slot: Number(dir.slice(dir.lastIndexOf("/") + 1)),
      pid,
      ageMs,
      heartbeatAgeMs,
      dead:
        holderIsDead(pid) ||
        Boolean(
          meta?.processStartToken &&
          processStartToken(pid ?? -1) &&
          meta.processStartToken !== processStartToken(pid ?? -1),
        ),
      wedged: !holderIsDead(pid) && heartbeatAgeMs > staleAfterMs,
      meta,
    };
  });
}

/** Release a named wedged slot only when the operator confirms its current PID. */
export function releaseLocalCheckSlot(
  lockRoot: string,
  slot: number,
  confirmedPid: number,
  staleAfterMs = WEDGED_AFTER_MS,
): LocalSlotHolder {
  const holder = inspectCrossProcessSlots(lockRoot, slot + 1, staleAfterMs).find(
    (item) => item.slot === slot,
  );
  if (!holder?.pid || holder.pid !== confirmedPid)
    throw new Error("slot holder changed; inspect slots and retry");
  if (!holder.dead && !holder.wedged)
    throw new Error(`slot ${slot} is held by live PID ${holder.pid} and is not wedged`);
  const dir = join(lockRoot, String(slot));
  if (holder.dead) {
    rmSync(dir, { recursive: true, force: true });
    return holder;
  }
  if (!terminateHolder(dir))
    throw new Error("holder did not exit after SIGTERM/SIGKILL; slot retained");
  rmSync(dir, { recursive: true, force: true });
  return holder;
}

/** Reap close-out check groups left behind after their candidate worktree vanished. */
export function reapOrphanedLocalCheckGroups(lockRoot: string): number[] {
  if (process.platform === "win32") return [];
  const reaped: number[] = [];
  for (const dir of slotDirs(lockRoot)) {
    try {
      const meta = JSON.parse(readFileSync(join(dir, ".meta.json"), "utf8")) as Record<
        string,
        unknown
      >;
      if (meta.kind !== "local-check" || meta.processGroup !== true) continue;
      const worktree = typeof meta.worktree === "string" ? meta.worktree : "";
      const pid = Number(readFileSync(join(dir, ".holder"), "utf8"));
      if (!worktree || existsSync(worktree) || !Number.isInteger(pid) || pid <= 0) continue;
      try {
        process.kill(-pid, "SIGTERM");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ESRCH") {
          rmSync(dir, { recursive: true, force: true });
          continue;
        }
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500);
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        /* the group exited during the grace period */
      }
      // Do not release the slot while any member of the old check group can
      // still be running. In particular, SIGKILL delivery is asynchronous;
      // deleting the lock immediately lets a retry overlap the orphan briefly.
      const waitArray = new Int32Array(new SharedArrayBuffer(4));
      const killDeadline = Date.now() + 2_000;
      let groupAlive = true;
      while (Date.now() < killDeadline) {
        if (!processGroupHasLiveMembers(pid)) {
          groupAlive = false;
          break;
        }
        Atomics.wait(waitArray, 0, 0, 100);
      }
      if (groupAlive) continue;
      rmSync(dir, { recursive: true, force: true });
      reaped.push(pid);
    } catch {
      /* malformed or concurrently released slot */
    }
  }
  return reaped;
}

function tryTakeSlot(
  lockRoot: string,
  slots: number,
  meta?: Record<string, unknown>,
  staleAfterMs?: number,
  reclaimGraceMs?: number,
): string | null {
  mkdirSync(lockRoot, { recursive: true });
  for (let i = 0; i < slots; i++) {
    const dir = join(lockRoot, String(i));
    if (existsSync(dir)) {
      if (isStaleSlot(dir, staleAfterMs, reclaimGraceMs)) {
        try {
          rmSync(dir, { recursive: true, force: true });
        } catch {
          continue;
        }
      } else {
        continue;
      }
    }
    try {
      mkdirSync(dir);
      if (meta) {
        writeFileSync(
          join(dir, ".meta.json"),
          JSON.stringify({ ...meta, processStartToken: processStartToken(process.pid) }),
          "utf8",
        );
      }
      writeFileSync(join(dir, ".holder"), String(process.pid), "utf8");
      const now = Date.now();
      const timestamp = JSON.stringify({
        wallMs: now,
        monotonicMs: monotonicMs(),
        pid: process.pid,
      });
      writeFileSync(join(dir, ".heartbeat.json"), timestamp, "utf8");
      writeFileSync(join(dir, ".started.json"), timestamp, "utf8");
      return dir;
    } catch {
      /* contested */
    }
  }
  return null;
}

function countActiveSlots(
  lockRoot: string,
  staleAfterMs?: number,
  reclaimGraceMs?: number,
): number {
  return slotDirs(lockRoot).filter(
    (d) => existsSync(d) && !isStaleSlot(d, staleAfterMs, reclaimGraceMs),
  ).length;
}

function slotMetaForAcquire(opts: SlotAcquireOptions): Record<string, unknown> | undefined {
  if (!opts.meta && !opts.androidCheck) return undefined;
  return {
    ...opts.meta,
    ...(opts.androidCheck ? { sharedAndroidCheck: true } : {}),
  };
}

/**
 * Portable counting semaphore using atomic `mkdir` (#0521 pattern, #0836).
 * Works across processes on one machine (standalone `repoos check` + server).
 */
export async function acquireCrossProcessSlot(opts: SlotAcquireOptions): Promise<() => void> {
  const slots = Math.max(1, Math.floor(opts.slots));
  if (slots <= 0) {
    throw new Error("local fallback is disabled (remoteValidation.localFallback = off)");
  }
  const started = Date.now();
  const deadline = started + Math.max(0, opts.waitTimeoutMs);
  let held: string | null = null;
  let waiterPath: string | null = null;
  const clearWaiter = (): void => {
    if (!waiterPath) return;
    try {
      rmSync(waiterPath, { force: true });
    } catch {
      /* already gone */
    }
    waiterPath = null;
    opts.onWaiterCleared?.();
  };
  const markWaiting = (): void => {
    if (waiterPath) return;
    const dir = join(opts.lockRoot, ".queue");
    mkdirSync(dir, { recursive: true });
    waiterPath = join(dir, `${process.pid}-${randomBytes(3).toString("hex")}`);
    writeFileSync(waiterPath, String(process.pid), "utf8");
  };
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  const signalHandlers = new Map<NodeJS.Signals, () => void>();

  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    const handler = () => {
      clearWaiter();
      process.off(signal, handler);
      process.kill(process.pid, signal);
    };
    signalHandlers.set(signal, handler);
    process.once(signal, handler);
  }

  const release = (): void => {
    if (heartbeat) clearInterval(heartbeat);
    for (const [signal, handler] of signalHandlers) process.off(signal, handler);
    signalHandlers.clear();
    if (held) {
      try {
        rmSync(held, { recursive: true, force: true });
      } catch {
        /* best effort */
      }
      held = null;
    }
  };

  const slotMeta = slotMetaForAcquire(opts);
  const defaultAndroidProbe = (): boolean =>
    sharedAndroidRunning(join(homedir(), "bin", "emu"), {
      lockRoot: opts.lockRoot,
      reclaimOrphan: true,
    });
  const androidProbe = opts.androidRunning ?? defaultAndroidProbe;
  while (!held) {
    const observedEmulator =
      opts.sharedAndroid === true
        ? opts.androidRunning
          ? androidProbe()
          : probeSharedAndroidForAdmission(androidProbe)
        : false;
    const emulatorBlocks = Boolean(observedEmulator && !opts.androidCheck);
    if (opts.sharedAndroid) {
      // Serialize the capacity check and allocation across checkouts. The guard
      // is itself a recoverable process-owned slot in a separate directory.
      // Probe the emulator outside the allocation lock so slow status checks
      // do not hold the global admission mutex.
      let unlock: (() => void) | undefined;
      try {
        unlock = await acquireCrossProcessSlot({
          lockRoot: join(opts.lockRoot, ".allocation"),
          slots: 1,
          waitTimeoutMs: Math.max(0, Math.min(1000, deadline - Date.now())),
        });
        const capacity = Math.max(
          observedEmulator && opts.androidCheck ? 1 : 0,
          slots - Number(observedEmulator),
        );
        if (countActiveSlots(opts.lockRoot, opts.staleAfterMs, opts.reclaimGraceMs) < capacity) {
          held = tryTakeSlot(
            opts.lockRoot,
            slots,
            slotMeta,
            opts.staleAfterMs,
            opts.reclaimGraceMs,
          );
        }
      } catch (error) {
        if (!(error instanceof SlotQueueTimeoutError)) throw error;
      } finally {
        unlock?.();
      }
    } else {
      held = tryTakeSlot(opts.lockRoot, slots, slotMeta, opts.staleAfterMs, opts.reclaimGraceMs);
    }
    if (held) {
      clearWaiter();
      for (const [signal, handler] of signalHandlers) process.off(signal, handler);
      signalHandlers.clear();
      for (const signal of ["SIGTERM", "SIGINT"] as const) {
        const handler = () => {
          release();
          process.off(signal, handler);
          process.kill(process.pid, signal);
        };
        signalHandlers.set(signal, handler);
        process.once(signal, handler);
      }
      heartbeat = setInterval(() => {
        try {
          const now = new Date();
          utimesSync(held!, now, now);
          writeFileSync(
            join(held!, ".heartbeat.json"),
            JSON.stringify({
              wallMs: Date.now(),
              monotonicMs: monotonicMs(),
              pid: process.pid,
            }),
            "utf8",
          );
          opts.onHeartbeat?.();
        } catch {
          /* slot gone */
        }
      }, HEARTBEAT_MS);
      heartbeat.unref?.();
      return release;
    }
    markWaiting();
    const active = countActiveSlots(opts.lockRoot, opts.staleAfterMs, opts.reclaimGraceMs);
    const ahead = Math.max(0, active) + (emulatorBlocks ? 1 : 0);
    const position = ahead + 1;
    opts.onQueued?.(ahead, position, emulatorBlocks);
    if (Date.now() >= deadline) {
      clearWaiter();
      const emulatorHint = emulatorBlocks
        ? " — the shared Android emulator is running and counts toward the host heavy-job limit"
        : "";
      throw new SlotQueueTimeoutError(
        `timed out after ${Math.round((Date.now() - started) / 1000)}s waiting for a free slot ` +
          `(limit ${slots})${emulatorHint} — another check or Playwright run may be stuck. ` +
          "Inspect running `repoos check` / Playwright processes, or raise localChecks / playwright limits in Settings.",
      );
    }
    await new Promise((r) => setTimeout(r, opts.pollMs ?? 500));
  }
  return release;
}

/** Live waiters parked on this slot root (dead pids are ignored). */
export function countSlotWaiters(lockRoot: string): number {
  return listSlotWaiterPids(lockRoot).length;
}

/** PIDs that still have a live waiter entry in this slot queue. */
export function listSlotWaiterPids(lockRoot: string): number[] {
  const dir = join(lockRoot, ".queue");
  let names: string[] = [];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const pids: number[] = [];
  for (const name of names) {
    try {
      const pid = Number(readFileSync(join(dir, name), "utf8").trim());
      if (processIsAlive(pid)) pids.push(pid);
      else rmSync(join(dir, name), { force: true });
    } catch {
      /* raced */
    }
  }
  return pids;
}

export function heavyJobCounts(
  lockRoot: string,
  androidRunning: () => boolean = () => probeSharedAndroidForStats(),
): { running: number; queued: number } {
  const holders = inspectCrossProcessSlots(lockRoot);
  return {
    running: holders.filter((h) => h.pid && !h.dead).length + Number(androidRunning()),
    queued: countSlotWaiters(lockRoot),
  };
}

/**
 * One heavy-job pool per host, shared by every RepoOS checkout and worktree.
 * The repository arguments remain for call-site compatibility, but deliberately
 * do not shard the pool. Tests override the host state home for isolation.
 */
export function localCheckLockRoot(_repoRoot: string, _cacheDir: string): string {
  const stateHome = process.env.REPOOS_LOCAL_CHECK_SLOT_HOME?.trim() || join(homedir(), ".repoos");
  return join(stateHome, "local-check-slots");
}

export function playwrightLockRoot(repoRoot: string, cacheDir: string): string {
  return join(repoRoot, cacheDir, "playwright-slots");
}

export function localFallbackSerializeLockRoot(repoRoot: string, cacheDir: string): string {
  return join(repoRoot, cacheDir, "local-fallback-serialize");
}

/** One global serialize slot for remote local-fallback runs. */
export async function acquireLocalFallbackSerializeSlot(
  repoRoot: string,
  cacheDir: string,
  waitTimeoutMs: number,
  onQueued?: (ahead: number) => void,
): Promise<() => void> {
  return acquireCrossProcessSlot({
    slots: 1,
    lockRoot: localFallbackSerializeLockRoot(repoRoot, cacheDir),
    waitTimeoutMs,
    meta: {
      kind: "local-fallback-serialize",
      pid: process.pid,
      id: randomBytes(4).toString("hex"),
    },
    onQueued: (ahead) => onQueued?.(ahead),
  });
}
