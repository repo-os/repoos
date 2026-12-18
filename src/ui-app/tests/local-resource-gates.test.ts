/**
 * Local check and Playwright caps (#0836): third waiter blocks until a slot frees.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as crossProcessSlots from "../../core/cross-process-slots.js";
import { acquireLocalCheckSlot, acquirePlaywrightSlot } from "../../core/local-gates.js";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import type { RepoOSConfig } from "../../core/types.js";
import {
  acquireCrossProcessSlot,
  clearSharedAndroidProbeCache,
  heavyJobCounts,
  listSlotWaiterPids,
  inspectCrossProcessSlots,
  probeSharedAndroidForStats,
  reapOrphanedLocalCheckGroups,
  localCheckLockRoot,
  localFallbackSerializeLockRoot,
  playwrightLockRoot,
  sharedAndroidCountsTowardBudget,
  sharedAndroidHolderStartToken,
  sharedAndroidRunning,
} from "../../core/cross-process-slots.js";
import { ConcurrencyGate } from "../../core/concurrency-gate.js";
import { pressureReason } from "../../core/pressure-guard.js";
import * as resourceLimits from "../../core/resource-limits.js";
import {
  localCheckLimitForRun,
  localChecksMaxConcurrent,
  playwrightMaxConcurrent,
} from "../../core/resource-limits.js";
import { REPOOS_REMOTE_FALLBACK_DETAIL } from "../../server/pre-review-remote-gate.js";
import {
  currentQueueMarkers,
  readQueueMarkers,
  type LocalQueueMarker,
} from "../../core/local-queue-marker.js";
import { spawnTestProcess } from "./helpers";

const dirs: string[] = [];
let priorSlotHome: string | undefined;
// `localCheckLockRoot` resolves to the real host-wide `~/.repoos/local-check-slots`
// unless this override is set, so slots held by a concurrent `repoos check` on the
// same machine would make these tests time out. Point every test at a private root.
beforeEach(() => {
  priorSlotHome = process.env.REPOOS_LOCAL_CHECK_SLOT_HOME;
  const home = mkdtempSync(join(tmpdir(), "repoos-slot-home-"));
  dirs.push(home);
  process.env.REPOOS_LOCAL_CHECK_SLOT_HOME = home;
});
afterEach(() => {
  if (priorSlotHome === undefined) delete process.env.REPOOS_LOCAL_CHECK_SLOT_HOME;
  else process.env.REPOOS_LOCAL_CHECK_SLOT_HOME = priorSlotHome;
  clearSharedAndroidProbeCache();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function cfg(root: string, max = 2): RepoOSConfig {
  return {
    root,
    workDir: "work",
    docsDir: "docs",
    skillsDir: "skills",
    taskExtensions: [".md"],
    defaultStatus: "inbox",
    defaultAssignee: "unassigned",
    cacheDir: ".repoos",
    localChecks: { maxConcurrent: max },
  };
}

describe("ConcurrencyGate", () => {
  it("with limit 2, a third acquire waits then runs", async () => {
    const gate = new ConcurrencyGate(2);
    const order: string[] = [];
    const r1 = await gate.acquire();
    const r2 = await gate.acquire();
    let thirdStarted = false;
    const third = gate.acquire().then((release) => {
      thirdStarted = true;
      order.push("third");
      release();
    });
    await Promise.resolve();
    expect(thirdStarted).toBe(false);
    r1();
    await third;
    r2();
    expect(order).toEqual(["third"]);
  });
});

describe("acquireLocalCheckSlot shared Android env (#1324)", () => {
  afterEach(() => {
    crossProcessSlots.clearSharedAndroidProbeCache();
    vi.restoreAllMocks();
  });

  it("maps REPOOS_SHARED_ANDROID_CHECK into androidCheck on acquireCrossProcessSlot", async () => {
    const root = mkdtempSync(join(tmpdir(), "repoos-android-local-gate-"));
    dirs.push(root);
    const config = cfg(root);
    config.pressureGuard = { enabled: false };
    config.localChecks = { maxConcurrent: 1 };
    const acquireSpy = vi
      .spyOn(crossProcessSlots, "acquireCrossProcessSlot")
      .mockResolvedValue(() => {});

    await acquireLocalCheckSlot({ repoRoot: root, config, env: {}, skipPressure: true });
    expect(acquireSpy.mock.calls[0]?.[0]?.androidCheck).toBe(false);

    await acquireLocalCheckSlot({
      repoRoot: root,
      config,
      env: { REPOOS_SHARED_ANDROID_CHECK: "1" },
      skipPressure: true,
    });
    expect(acquireSpy.mock.calls[1]?.[0]?.androidCheck).toBe(true);
  });

  it("admits marked env at limit one while an unmarked env times out against the emulator", async () => {
    vi.spyOn(resourceLimits, "localChecksQueueTimeoutMs").mockReturnValue(250);
    const root = mkdtempSync(join(tmpdir(), "repoos-android-local-gate-"));
    dirs.push(root);
    const config = cfg(root);
    config.pressureGuard = { enabled: false };
    config.localChecks = { maxConcurrent: 1 };
    const androidRunning = vi.fn(() => true);

    await expect(
      acquireLocalCheckSlot({
        repoRoot: root,
        config,
        env: {},
        skipPressure: true,
        androidRunning,
      }),
    ).rejects.toThrow(/shared Android emulator|timed out/);

    const release = await acquireLocalCheckSlot({
      repoRoot: root,
      config,
      env: { REPOOS_SHARED_ANDROID_CHECK: "1" },
      skipPressure: true,
      androidRunning,
    });
    release();
  });
});

describe("cross-process local check slots", () => {
  it("caches shared Android probes used for heavyJobCounts stats", () => {
    const probe = vi.fn(() => true);
    clearSharedAndroidProbeCache();
    expect(probeSharedAndroidForStats(probe)).toBe(true);
    expect(probeSharedAndroidForStats(probe)).toBe(true);
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it("never blocks on the default probe: a cold cache answers false at once (#1324)", () => {
    clearSharedAndroidProbeCache();
    const started = Date.now();
    expect(probeSharedAndroidForStats()).toBe(false);
    expect(Date.now() - started).toBeLessThan(500);
  });

  it("discovers the wrapper's emulator status and ignores failed or absent probes", () => {
    const root = mkdtempSync(join(tmpdir(), "repoos-android-status-"));
    dirs.push(root);
    const wrapper = join(root, "emu");
    writeFileSync(wrapper, '#!/bin/sh\nprintf "emulator-5590 offline\\n"\n');
    chmodSync(wrapper, 0o755);
    expect(sharedAndroidRunning(wrapper)).toBe(true);
    writeFileSync(wrapper, '#!/bin/sh\nprintf "not running\\n"\n');
    expect(sharedAndroidRunning(wrapper)).toBe(false);
    writeFileSync(wrapper, '#!/bin/sh\nprintf "emulator-5590 device\\n"\nexit 1\n');
    expect(sharedAndroidRunning(wrapper)).toBe(false);
    expect(sharedAndroidRunning(join(root, "missing"))).toBe(false);
  });

  it("counts an emulator from status alone until emu stop (#1324)", () => {
    const root = mkdtempSync(join(tmpdir(), "repoos-android-orphan-"));
    dirs.push(root);
    const wrapper = join(root, "emu");
    writeFileSync(wrapper, '#!/bin/sh\nprintf "emulator-5590 device\\n"\n');
    chmodSync(wrapper, 0o755);
    expect(sharedAndroidRunning(wrapper)).toBe(true);
    const lockRoot = join(root, "slots");
    expect(heavyJobCounts(lockRoot, () => sharedAndroidRunning(wrapper)).running).toBe(1);
  });

  function fakeEmuWithStarter(root: string): {
    wrapper: string;
    starterPath: string;
    stopFlag: string;
  } {
    const stopFlag = join(root, "emu-stopped");
    const starterPath = join(root, "starter.json");
    const wrapper = join(root, "emu");
    writeFileSync(
      wrapper,
      `#!/bin/sh
case "$1" in
  status) printf "emulator-5590 device\\n" ;;
  stop) touch ${stopFlag} ;;
esac
`,
    );
    chmodSync(wrapper, 0o755);
    return { wrapper, starterPath, stopFlag };
  }

  it("reclaims an orphan emulator when the starter is dead and no marked check runs (#1329)", () => {
    const root = mkdtempSync(join(tmpdir(), "repoos-android-reclaim-"));
    dirs.push(root);
    const lockRoot = join(root, "slots");
    const { wrapper, starterPath, stopFlag } = fakeEmuWithStarter(root);
    writeFileSync(
      starterPath,
      JSON.stringify({ pid: 2_147_483_647, startToken: "gone", project: "demo" }),
    );
    expect(sharedAndroidRunning(wrapper, { starterPath, lockRoot, reclaimOrphan: true })).toBe(
      false,
    );
    expect(existsSync(stopFlag)).toBe(true);
    expect(existsSync(starterPath)).toBe(false);
  });

  it("does not reclaim when the starter pid and token are still live (#1329)", () => {
    const root = mkdtempSync(join(tmpdir(), "repoos-android-live-starter-"));
    dirs.push(root);
    const { wrapper, starterPath, stopFlag } = fakeEmuWithStarter(root);
    const token = sharedAndroidHolderStartToken(process.pid);
    expect(token).toBeTruthy();
    writeFileSync(
      starterPath,
      JSON.stringify({ pid: process.pid, startToken: token, project: "demo" }),
    );
    expect(sharedAndroidRunning(wrapper, { starterPath, reclaimOrphan: true })).toBe(true);
    expect(existsSync(stopFlag)).toBe(false);
  });

  it("does not reclaim an emulator while a marked shared-android check holds a slot (#1329)", async () => {
    const root = mkdtempSync(join(tmpdir(), "repoos-android-marked-check-"));
    dirs.push(root);
    const lockRoot = join(root, "slots");
    const { wrapper, starterPath, stopFlag } = fakeEmuWithStarter(root);
    writeFileSync(
      starterPath,
      JSON.stringify({ pid: 2_147_483_647, startToken: "gone", project: "demo" }),
    );
    const release = await acquireCrossProcessSlot({
      slots: 1,
      lockRoot,
      waitTimeoutMs: 5_000,
      sharedAndroid: true,
      androidCheck: true,
      androidRunning: () => true,
    });
    expect(sharedAndroidRunning(wrapper, { starterPath, lockRoot, reclaimOrphan: true })).toBe(
      true,
    );
    expect(existsSync(stopFlag)).toBe(false);
    release();
  });

  it("keeps counting a dead starter on the stats path until admission reclaims (#1329)", () => {
    const root = mkdtempSync(join(tmpdir(), "repoos-android-stats-dead-"));
    dirs.push(root);
    const lockRoot = join(root, "slots");
    const { wrapper, starterPath } = fakeEmuWithStarter(root);
    writeFileSync(
      starterPath,
      JSON.stringify({ pid: 2_147_483_647, startToken: "gone", project: "demo" }),
    );
    const probe = () =>
      sharedAndroidCountsTowardBudget(true, "emulator-5590 device\n", wrapper, {
        starterPath,
        lockRoot,
        reclaimOrphan: false,
      });
    expect(probe()).toBe(true);
    expect(heavyJobCounts(lockRoot, probe).running).toBe(1);
  });

  it("does not run emu stop when sharedAndroidCountsTowardBudget has reclaimOrphan false (#1329)", () => {
    const root = mkdtempSync(join(tmpdir(), "repoos-android-no-stats-reclaim-"));
    dirs.push(root);
    const { wrapper, starterPath, stopFlag } = fakeEmuWithStarter(root);
    writeFileSync(
      starterPath,
      JSON.stringify({ pid: 2_147_483_647, startToken: "gone", project: "demo" }),
    );
    expect(
      sharedAndroidCountsTowardBudget(true, "emulator-5590 device\n", wrapper, {
        starterPath,
        lockRoot: join(root, "slots"),
        reclaimOrphan: false,
      }),
    ).toBe(true);
    expect(existsSync(stopFlag)).toBe(false);
  });

  it("accounts for one shared emulator across projects and recovers dead holders", async () => {
    const root = mkdtempSync(join(tmpdir(), "repoos-android-budget-"));
    dirs.push(root);
    const lockRoot = join(root, "host-slots");
    let running = true;
    const options = {
      slots: 2,
      lockRoot,
      // Two expected queue timeouts run back to back; keep each short so the
      // pair cannot approach the 5s test budget on a loaded host.
      waitTimeoutMs: 300,
      pollMs: 20,
      sharedAndroid: true,
      androidRunning: () => running,
    };
    const release = await acquireCrossProcessSlot({ ...options, meta: { project: "one" } });
    expect(heavyJobCounts(lockRoot, () => running).running).toBe(2);
    await expect(acquireCrossProcessSlot({ ...options, meta: { project: "two" } })).rejects.toThrow(
      /timed out/,
    );
    release();
    const second = await acquireCrossProcessSlot({ ...options, meta: { project: "two" } });
    expect(heavyJobCounts(lockRoot, () => running).running).toBe(2);
    second();

    const deadSlot = join(lockRoot, "0");
    mkdirSync(deadSlot, { recursive: true });
    writeFileSync(join(deadSlot, ".holder"), "2147483647");
    writeFileSync(join(deadSlot, ".meta.json"), JSON.stringify({ kind: "local-check" }));
    const recovered = await acquireCrossProcessSlot(options);
    recovered();
    running = false;
    expect(heavyJobCounts(lockRoot, () => running).running).toBe(0);
  });

  it("reports the shared emulator in queue ahead counts and timeout errors", async () => {
    const root = mkdtempSync(join(tmpdir(), "repoos-android-wait-msg-"));
    dirs.push(root);
    const lockRoot = join(root, "slots");
    const options = {
      slots: 1,
      lockRoot,
      waitTimeoutMs: 3_000,
      sharedAndroid: true,
      androidRunning: () => true,
    };
    let seenAhead = -1;
    await expect(
      acquireCrossProcessSlot({
        ...options,
        onQueued: (ahead) => {
          seenAhead = ahead;
        },
      }),
    ).rejects.toThrow(/shared Android emulator/);
    expect(seenAhead).toBe(1);
  });

  it("allows one marked emulator check alongside its emulator at limit one", async () => {
    const root = mkdtempSync(join(tmpdir(), "repoos-android-check-"));
    dirs.push(root);
    const options = {
      slots: 1,
      lockRoot: join(root, "slots"),
      // Two expected queue timeouts run back to back; keep them short.
      waitTimeoutMs: 300,
      pollMs: 20,
      sharedAndroid: true,
      androidRunning: () => true,
    };
    await expect(acquireCrossProcessSlot(options)).rejects.toThrow(/timed out/);
    const release = await acquireCrossProcessSlot({ ...options, androidCheck: true });
    await expect(acquireCrossProcessSlot({ ...options, androidCheck: true })).rejects.toThrow(
      /timed out/,
    );
    release();
  });

  it("lists only live queue markers with positions based on live wait order", () => {
    const marker = (taskId: string, pid: number, since: string): LocalQueueMarker => ({
      taskId,
      pid,
      kind: "local-check",
      position: 99,
      ahead: 98,
      message: "waiting",
      since,
    });
    const markers = [
      marker("0971", 301, "2026-10-29T00:00:00.000Z"),
      marker("0972", 302, "2026-10-29T00:00:01.000Z"),
      marker("0973", 303, "2026-10-28T00:00:00.000Z"),
    ];
    expect(currentQueueMarkers(markers, [])).toEqual([]); // acquired or dead waiters
    expect(currentQueueMarkers(markers, [301, 302])).toMatchObject([
      { taskId: "0971", position: 1 },
      { taskId: "0972", position: 2 },
    ]);
  });

  it("ignores a dead PID in the slot queue and keeps the live waiter", () => {
    const root = mkdtempSync(join(tmpdir(), "repoos-queue-pids-"));
    dirs.push(root);
    const lockRoot = localCheckLockRoot(root, ".repoos");
    const queue = join(lockRoot, ".queue");
    mkdirSync(queue, { recursive: true });
    writeFileSync(join(queue, `${process.pid}-live`), String(process.pid));
    writeFileSync(join(queue, "2147483647-dead"), "2147483647");
    expect(listSlotWaiterPids(lockRoot)).toEqual([process.pid]);
    expect(existsSync(join(queue, "2147483647-dead"))).toBe(false);
  });

  it("uses one host-wide root for every checkout", () => {
    const previous = process.env.REPOOS_LOCAL_CHECK_SLOT_HOME;
    try {
      delete process.env.REPOOS_LOCAL_CHECK_SLOT_HOME;
      const expected = join(homedir(), ".repoos", "local-check-slots");
      expect(localCheckLockRoot("/tmp/project-a", ".repoos")).toBe(expected);
      expect(localCheckLockRoot("/tmp/project-b", ".repoos")).toBe(expected);
    } finally {
      if (previous === undefined) delete process.env.REPOOS_LOCAL_CHECK_SLOT_HOME;
      else process.env.REPOOS_LOCAL_CHECK_SLOT_HOME = previous;
    }
  });

  it("reclaims a slot immediately when its recorded holder is dead", async () => {
    const root = mkdtempSync(join(tmpdir(), "repoos-dead-slot-"));
    dirs.push(root);
    const lockRoot = localCheckLockRoot(root, ".repoos");
    const slot = join(lockRoot, "0");
    mkdirSync(slot, { recursive: true });
    writeFileSync(join(slot, ".holder"), "2147483647");
    writeFileSync(join(slot, ".meta.json"), JSON.stringify({ kind: "test" }));
    const holders = inspectCrossProcessSlots(lockRoot);
    expect(holders[0]).toMatchObject({ slot: 0, dead: true, wedged: false });
    const release = await acquireCrossProcessSlot({ slots: 1, lockRoot, waitTimeoutMs: 100 });
    release();
  });

  it("treats a reused PID as dead when the process start token changed", () => {
    const root = mkdtempSync(join(tmpdir(), "repoos-reused-pid-slot-"));
    dirs.push(root);
    const lockRoot = localCheckLockRoot(root, ".repoos");
    const slot = join(lockRoot, "0");
    mkdirSync(slot, { recursive: true });
    writeFileSync(join(slot, ".holder"), String(process.pid));
    writeFileSync(
      join(slot, ".meta.json"),
      JSON.stringify({ processStartToken: "a process incarnation that cannot match" }),
    );
    expect(inspectCrossProcessSlots(lockRoot)[0]).toMatchObject({ dead: true });
  });

  it("recognizes the current live process as a slot holder", () => {
    const root = mkdtempSync(join(tmpdir(), "repoos-live-slot-"));
    dirs.push(root);
    const lockRoot = localCheckLockRoot(root, ".repoos");
    const slot = join(lockRoot, "0");
    mkdirSync(slot, { recursive: true });
    writeFileSync(join(slot, ".holder"), String(process.pid));
    writeFileSync(join(slot, ".meta.json"), JSON.stringify({ processStartToken: "" }));
    expect(inspectCrossProcessSlots(lockRoot)[0]).toMatchObject({ dead: false, wedged: false });
  });

  it("makes a cancelled check release its slot before the queued check acquires it", async () => {
    const root = mkdtempSync(join(tmpdir(), "repoos-cancel-slot-"));
    dirs.push(root);
    const lockRoot = localCheckLockRoot(root, ".repoos");
    const releaseCancelled = await acquireCrossProcessSlot({
      slots: 1,
      lockRoot,
      waitTimeoutMs: 100,
    });
    let acquired = false;
    const waiting = acquireCrossProcessSlot({ slots: 1, lockRoot, waitTimeoutMs: 2_000 }).then(
      (release) => {
        acquired = true;
        release();
      },
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    releaseCancelled();
    await waiting;
    expect(acquired).toBe(true);
  });

  it("uses the monotonic heartbeat when the wall clock and directory time jump", () => {
    const root = mkdtempSync(join(tmpdir(), "repoos-slot-clock-jump-"));
    dirs.push(root);
    const lockRoot = localCheckLockRoot(root, ".repoos");
    const slot = join(lockRoot, "0");
    mkdirSync(slot, { recursive: true });
    writeFileSync(join(slot, ".holder"), String(process.pid));
    writeFileSync(join(slot, ".meta.json"), JSON.stringify({ processStartToken: "" }));
    const monotonicNow = Number(process.hrtime.bigint() / 1_000_000n);
    writeFileSync(
      join(slot, ".heartbeat.json"),
      JSON.stringify({ pid: process.pid, wallMs: 0, monotonicMs: monotonicNow }),
    );
    writeFileSync(
      join(slot, ".started.json"),
      JSON.stringify({ pid: process.pid, wallMs: 0, monotonicMs: monotonicNow }),
    );
    const old = new Date(0);
    utimesSync(slot, old, old);
    expect(inspectCrossProcessSlots(lockRoot)[0]).toMatchObject({ dead: false, wedged: false });
  });

  it("uses the configured silence window when reporting a wedged holder", () => {
    const root = mkdtempSync(join(tmpdir(), "repoos-slot-wedge-window-"));
    dirs.push(root);
    const lockRoot = localCheckLockRoot(root, ".repoos");
    const slot = join(lockRoot, "0");
    mkdirSync(slot, { recursive: true });
    const monotonicNow = Number(process.hrtime.bigint() / 1_000_000n);
    writeFileSync(join(slot, ".holder"), String(process.pid));
    writeFileSync(join(slot, ".meta.json"), JSON.stringify({ processStartToken: "" }));
    writeFileSync(
      join(slot, ".heartbeat.json"),
      JSON.stringify({ pid: process.pid, monotonicMs: monotonicNow - 30_000 }),
    );
    expect(inspectCrossProcessSlots(lockRoot)[0]).toMatchObject({ wedged: false });
    expect(inspectCrossProcessSlots(lockRoot, undefined, 15_000)[0]).toMatchObject({
      wedged: true,
    });
  });

  it("uses the writer's wall clock for a cross-process heartbeat with a tiny monotonic value", () => {
    // Bun's process.hrtime is relative to process start, so a heartbeat written
    // by a fresh process has a tiny monotonic value while an older reader's is
    // large. Comparing them reported the reader's uptime as the heartbeat age
    // (#1032). The reader's monotonic clock is stubbed large here to reproduce
    // that shape deterministically.
    const root = mkdtempSync(join(tmpdir(), "repoos-slot-cross-process-heartbeat-"));
    dirs.push(root);
    const lockRoot = localCheckLockRoot(root, ".repoos");
    const slot = join(lockRoot, "0");
    mkdirSync(slot, { recursive: true });
    writeFileSync(join(slot, ".holder"), String(process.pid));
    writeFileSync(join(slot, ".meta.json"), JSON.stringify({ processStartToken: "" }));
    const writerPid = process.pid + 1;
    const now = Date.now();
    const timestamp = JSON.stringify({ pid: writerPid, wallMs: now, monotonicMs: 1 });
    writeFileSync(join(slot, ".heartbeat.json"), timestamp);
    writeFileSync(join(slot, ".started.json"), timestamp);
    const hrtime = vi.spyOn(process.hrtime, "bigint").mockReturnValue(6_000_000_000_000n);
    try {
      const holder = inspectCrossProcessSlots(lockRoot)[0];
      expect(holder.heartbeatAgeMs).toBeLessThan(5_000);
      expect(holder.ageMs).toBeLessThan(5_000);
      expect(holder.wedged).toBe(false);
      expect(holder.dead).toBe(false);
    } finally {
      hrtime.mockRestore();
    }
  });

  it("reports a stalled cross-process holder from an old wall-clock heartbeat", () => {
    const root = mkdtempSync(join(tmpdir(), "repoos-slot-old-wall-heartbeat-"));
    dirs.push(root);
    const lockRoot = localCheckLockRoot(root, ".repoos");
    const slot = join(lockRoot, "0");
    mkdirSync(slot, { recursive: true });
    writeFileSync(join(slot, ".holder"), String(process.pid));
    writeFileSync(join(slot, ".meta.json"), JSON.stringify({ processStartToken: "" }));
    const writerPid = process.pid + 1;
    const oldWallMs = Date.now() - 31 * 60_000;
    const monotonicNow = Number(process.hrtime.bigint() / 1_000_000n);
    writeFileSync(
      join(slot, ".heartbeat.json"),
      JSON.stringify({ pid: writerPid, wallMs: oldWallMs, monotonicMs: monotonicNow }),
    );
    writeFileSync(
      join(slot, ".started.json"),
      JSON.stringify({ pid: writerPid, wallMs: oldWallMs, monotonicMs: monotonicNow }),
    );
    const holder = inspectCrossProcessSlots(lockRoot)[0];
    expect(holder.heartbeatAgeMs).toBeGreaterThanOrEqual(30 * 60_000);
    expect(holder.ageMs).toBeGreaterThanOrEqual(30 * 60_000);
    expect(holder.wedged).toBe(true);
    expect(holder.dead).toBe(false);
  });

  it("never reclaims a slot with a fresh heartbeat held by a live process", async () => {
    if (process.platform === "win32") return;
    const root = mkdtempSync(join(tmpdir(), "repoos-slot-fresh-live-heartbeat-"));
    dirs.push(root);
    const lockRoot = localCheckLockRoot(root, ".repoos");
    const child = spawnTestProcess("sleep", ["30"], { cwd: root, stdio: "ignore" });
    if (!child.pid) throw new Error("could not start slot holder fixture");
    child.unref();
    const slot = join(lockRoot, "0");
    mkdirSync(slot, { recursive: true });
    writeFileSync(join(slot, ".holder"), String(child.pid));
    writeFileSync(join(slot, ".meta.json"), JSON.stringify({ kind: "local-check" }));
    const now = Date.now();
    const timestamp = JSON.stringify({ pid: child.pid, wallMs: now, monotonicMs: 1 });
    writeFileSync(join(slot, ".heartbeat.json"), timestamp);
    writeFileSync(join(slot, ".started.json"), timestamp);
    const hrtime = vi.spyOn(process.hrtime, "bigint").mockReturnValue(6_000_000_000_000n);
    try {
      await expect(
        acquireCrossProcessSlot({ slots: 1, lockRoot, waitTimeoutMs: 0 }),
      ).rejects.toThrow(/timed out/);
      expect(existsSync(slot)).toBe(true);
      expect(() => process.kill(child.pid!, 0)).not.toThrow();
    } finally {
      hrtime.mockRestore();
      try {
        child.kill("SIGKILL");
      } catch {
        /* already exited */
      }
    }
  });

  it("marks a silent live holder wedged, preserves the grace, then kills its process group", async () => {
    const root = mkdtempSync(join(tmpdir(), "repoos-wedged-slot-"));
    dirs.push(root);
    const lockRoot = localCheckLockRoot(root, ".repoos");
    const candidate = join(root, "candidate");
    mkdirSync(candidate, { recursive: true });
    if (process.platform === "win32") return;
    const child = spawnTestProcess("sh", ["-c", "trap '' TERM; while :; do sleep 1; done"], {
      cwd: root,
      stdio: "ignore",
    });
    if (!child.pid) throw new Error("could not start wedged holder fixture");
    const childExited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    child.unref();
    const slot = join(lockRoot, "0");
    mkdirSync(slot, { recursive: true });
    const monoNow = Number(process.hrtime.bigint() / 1_000_000n);
    writeFileSync(join(slot, ".holder"), String(child.pid));
    writeFileSync(
      join(slot, ".meta.json"),
      JSON.stringify({ kind: "local-check", processGroup: true, worktree: candidate }),
    );
    writeFileSync(
      join(slot, ".heartbeat.json"),
      JSON.stringify({
        pid: child.pid,
        wallMs: Date.now() - 90_000,
        monotonicMs: monoNow - 90_000,
      }),
    );
    try {
      expect(inspectCrossProcessSlots(lockRoot)[0]).toMatchObject({ dead: false, wedged: true });
      await expect(
        acquireCrossProcessSlot({ slots: 1, lockRoot, waitTimeoutMs: 0 }),
      ).rejects.toThrow(/timed out/);
      expect(existsSync(slot)).toBe(true);
      writeFileSync(
        join(slot, ".heartbeat.json"),
        JSON.stringify({
          pid: child.pid,
          wallMs: Date.now() - 240_000,
          monotonicMs: monoNow - 240_000,
        }),
      );
      const release = await acquireCrossProcessSlot({ slots: 1, lockRoot, waitTimeoutMs: 100 });
      release();
      expect(inspectCrossProcessSlots(lockRoot)).toEqual([]);
      await childExited;
      expect(child.signalCode).toBe("SIGKILL");
    } finally {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        /* already exited */
      }
    }
  });

  it("reaps a detached close-out check group after its candidate disappeared", () => {
    if (process.platform === "win32") return;
    const root = mkdtempSync(join(tmpdir(), "repoos-orphan-slot-"));
    dirs.push(root);
    const lockRoot = localCheckLockRoot(root, ".repoos");
    const candidate = join(root, "missing-candidate");
    const child = spawnTestProcess("sh", ["-c", "trap '' TERM; while :; do sleep 1; done"], {
      cwd: root,
      stdio: "ignore",
    });
    if (!child.pid) throw new Error("could not start fixture process");
    child.unref();
    const slot = join(lockRoot, "0");
    mkdirSync(slot, { recursive: true });
    writeFileSync(join(slot, ".holder"), String(child.pid));
    writeFileSync(
      join(slot, ".meta.json"),
      JSON.stringify({ kind: "local-check", worktree: candidate, processGroup: true }),
    );
    const startedAt = Date.now();
    expect(reapOrphanedLocalCheckGroups(lockRoot)).toEqual([child.pid]);
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(1400);
    expect(inspectCrossProcessSlots(lockRoot)).toEqual([]);
  });

  it("never exceeds the configured limit across processes", async () => {
    const root = mkdtempSync(join(tmpdir(), "repoos-local-slots-"));
    dirs.push(root);
    const lockRoot = localCheckLockRoot(root, ".repoos");
    let peak = 0;
    let running = 0;
    const job = async () => {
      const release = await acquireCrossProcessSlot({
        slots: localChecksMaxConcurrent(cfg(root)),
        lockRoot,
        waitTimeoutMs: 30_000,
        pollMs: 50,
      });
      running++;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, 30));
      running--;
      release();
    };
    await Promise.all([job(), job(), job()]);
    expect(peak).toBe(2);
  });

  it("runs at most heavySlots jobs for five engineers and frees a dead holder", async () => {
    const root = mkdtempSync(join(tmpdir(), "repoos-heavy-slots-"));
    dirs.push(root);
    const lockRoot = localCheckLockRoot(root, ".repoos");
    const heavySlots = 2;
    let peak = 0;
    let running = 0;
    let completed = 0;
    const job = async () => {
      const release = await acquireCrossProcessSlot({
        slots: heavySlots,
        lockRoot,
        waitTimeoutMs: 20_000,
        meta: { kind: "local-check" },
        pollMs: 50,
      });
      running++;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, 40));
      running--;
      release();
      completed++;
    };
    const pending = Promise.all([job(), job(), job(), job(), job()]);
    // The first two jobs hold slots; the other three are live waiters. The
    // counts are synchronous, so none of the 40ms jobs can release mid-assert.
    expect(heavyJobCounts(lockRoot)).toEqual({ running: 2, queued: 3 });
    await pending;
    expect(completed).toBe(5);
    expect(peak).toBeLessThanOrEqual(heavySlots);
    expect(peak).toBe(heavySlots);
    expect(heavyJobCounts(lockRoot)).toEqual({ running: 0, queued: 0 });

    const dead = spawn("sleep", ["30"], { stdio: "ignore" });
    if (!dead.pid) throw new Error("sleep failed");
    const slot = join(lockRoot, "0");
    mkdirSync(slot, { recursive: true });
    writeFileSync(join(slot, ".holder"), String(dead.pid));
    writeFileSync(join(slot, ".meta.json"), JSON.stringify({ kind: "local-check" }));
    const exited = new Promise((r) => dead.once("exit", r));
    dead.kill("SIGKILL");
    await exited;
    const release = await acquireCrossProcessSlot({
      slots: 1,
      lockRoot,
      waitTimeoutMs: 2_000,
      meta: { kind: "local-check" },
    });
    release();
    expect(inspectCrossProcessSlots(lockRoot).filter((h) => h.pid && !h.dead)).toEqual([]);
  });
});

describe("playwright cross-process slots", () => {
  it("clears the task queue marker when a Playwright slot wait times out", async () => {
    const root = mkdtempSync(join(tmpdir(), "repoos-pw-queue-"));
    dirs.push(root);
    const config = cfg(root, 1);
    config.cacheDir = ".repoos";
    config.playwright = { maxConcurrent: 1 };
    const env = { REPOOS_TASK_ID: "1368" };
    const acquireSpy = vi
      .spyOn(crossProcessSlots, "acquireCrossProcessSlot")
      .mockImplementation(async (options) => {
        options.onQueued?.(0, 1);
        throw new Error("wait ended");
      });

    try {
      await expect(acquirePlaywrightSlot(root, config, env)).rejects.toThrow("wait ended");
      expect(readQueueMarkers(root, ".repoos")).toEqual([]);
    } finally {
      acquireSpy.mockRestore();
    }
  });

  it("never exceeds playwright.maxConcurrent", async () => {
    const root = mkdtempSync(join(tmpdir(), "repoos-pw-slots-"));
    dirs.push(root);
    const lockRoot = playwrightLockRoot(root, ".repoos");
    const config = cfg(root);
    config.playwright = { maxConcurrent: 2 };
    const limit = playwrightMaxConcurrent(config);
    let peak = 0;
    let running = 0;
    const job = async () => {
      const release = await acquireCrossProcessSlot({
        slots: limit,
        lockRoot,
        waitTimeoutMs: 30_000,
        pollMs: 50,
      });
      running++;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, 30));
      running--;
      release();
    };
    await Promise.all(Array.from({ length: limit + 2 }, () => job()));
    expect(peak).toBe(limit);
  });
});

describe("localFallback serialize", () => {
  it("clears the local-check marker when waiting for the serialize slot rejects", async () => {
    const root = mkdtempSync(join(tmpdir(), "repoos-serialize-queue-"));
    dirs.push(root);
    const config = cfg(root, 1);
    config.cacheDir = ".repoos";
    config.remoteValidation = { localFallback: "serialize" };
    const env = { REPOOS_TASK_ID: "1368", REPOOS_LOCAL_FALLBACK_RUN: "1" };
    const acquireSpy = vi
      .spyOn(crossProcessSlots, "acquireLocalFallbackSerializeSlot")
      .mockImplementation(async (_repoRoot, _cacheDir, _waitMs, onQueued) => {
        onQueued?.(0);
        throw new Error("serialize wait ended");
      });

    try {
      await expect(
        acquireLocalCheckSlot({ repoRoot: root, config, env, skipPressure: true }),
      ).rejects.toThrow("serialize wait ended");
      expect(readQueueMarkers(root, ".repoos")).toEqual([]);
    } finally {
      acquireSpy.mockRestore();
    }
  });

  it("caps local check concurrency at 1 during remote fallback", () => {
    const root = mkdtempSync(join(tmpdir(), "repoos-serialize-"));
    dirs.push(root);
    const config = cfg(root, 3);
    config.remoteValidation = { localFallback: "serialize" };
    const env = { [REPOOS_REMOTE_FALLBACK_DETAIL]: "no healthy runner" };
    expect(localCheckLimitForRun(config, env)).toBe(1);
  });

  it("never exceeds one global serialize slot across processes", async () => {
    const root = mkdtempSync(join(tmpdir(), "repoos-serialize-slots-"));
    dirs.push(root);
    const lockRoot = localFallbackSerializeLockRoot(root, ".repoos");
    let peak = 0;
    let running = 0;
    const job = async () => {
      const release = await acquireCrossProcessSlot({
        slots: 1,
        lockRoot,
        waitTimeoutMs: 30_000,
        pollMs: 50,
      });
      running++;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, 30));
      running--;
      release();
    };
    await Promise.all([job(), job(), job()]);
    expect(peak).toBe(1);
  });
});

describe("pressure guard", () => {
  it("records a reason when load exceeds the threshold", () => {
    const root = mkdtempSync(join(tmpdir(), "repoos-pressure-"));
    dirs.push(root);
    const config = cfg(root);
    config.pressureGuard = { enabled: true, maxLoadPerCpu: 0.01 };
    const reason = pressureReason(config, { loadPerCpu: 99, availableMemRatio: 1 });
    expect(reason).toMatch(/load is high/i);
  });
});
