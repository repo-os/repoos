import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAttentionEventStore } from "./attention-events.js";
import { DriverRegistrationStore } from "./driver-registration.js";
import { NO_DRIVER_LISTENING_ATTENTION_ID } from "../core/driver-no-listener.js";
import { driverRegistrationView, reconcileNoDriverListening } from "./driver-no-listener.js";
import type { DriverBrief } from "../core/driver-brief.js";

vi.mock("./driver-brief.js", () => ({
  assembleDriverBrief: vi.fn(),
}));

vi.mock("./landable.js", () => ({
  gatherLandable: vi.fn(),
}));

import { assembleDriverBrief } from "./driver-brief.js";
import { gatherLandable } from "./landable.js";

const assembleMock = vi.mocked(assembleDriverBrief);
const gatherLandableMock = vi.mocked(gatherLandable);

function briefFixture(overrides: Partial<DriverBrief> = {}): DriverBrief {
  return {
    generatedAt: "2026-01-01T00:00:00Z",
    root: "/tmp",
    sinceTag: null,
    automationPaused: false,
    approvalEnabled: false,
    mergedSinceTag: [],
    tasksByStatus: [],
    runningAgents: [],
    queuedCloseOuts: [],
    failedCloseOuts: [],
    recentCloseOutOutcomes: [],
    hosts: [],
    blockedValidations: [],
    heldTasks: [],
    pressuredHosts: [],
    runs: { recentRuns: 0, hung: 0, failed: 0, slowRuns: [] },
    configChanges: { baseline: null, changes: [], changedKeys: [] },
    rules: [],
    recommendations: [],
    localCheckSlots: { holders: [], queue: [] },
    ...overrides,
  };
}

describe("reconcileNoDriverListening", () => {
  let root: string;

  afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true });
    assembleMock.mockReset();
    gatherLandableMock.mockReset();
  });

  it("records once and clears on driver registration", async () => {
    root = mkdtempSync(join(tmpdir(), "driver-no-listener-"));
    const attentionEvents = createAttentionEventStore(root);
    const config = {
      root,
      workDir: "work",
      driver: { expected: true, noListenerThresholdMinutes: 0 },
    } as never;
    assembleMock.mockResolvedValue(
      briefFixture({
        failedCloseOuts: [
          {
            taskId: "9",
            title: "t",
            phase: "failed",
            reason: "x",
            failedAt: "2025-12-01T00:00:00Z",
            enqueuedAt: "2025-12-01T00:00:00Z",
            queuePosition: 1,
          },
        ],
      }),
    );
    const bump = vi.fn();
    const baseDeps = {
      config,
      index: { getTask: () => undefined } as never,
      runner: { running: () => [] } as never,
      jobCoordinator: {} as never,
      reviews: { read: () => null } as never,
      attentionEvents,
      bumpAttention: bump,
    };
    await reconcileNoDriverListening(baseDeps);
    expect(attentionEvents.list().some((e) => e.id === NO_DRIVER_LISTENING_ATTENTION_ID)).toBe(
      true,
    );
    expect(bump).toHaveBeenCalledTimes(1);

    bump.mockClear();
    await reconcileNoDriverListening(baseDeps);
    expect(bump).not.toHaveBeenCalled();

    new DriverRegistrationStore(root).register("nick");
    await reconcileNoDriverListening(baseDeps);
    expect(attentionEvents.list().some((e) => e.id === NO_DRIVER_LISTENING_ATTENTION_ID)).toBe(
      false,
    );
  });

  it("clears instead of raising when a driver registers during anchor collection", async () => {
    root = mkdtempSync(join(tmpdir(), "driver-no-listener-"));
    const attentionEvents = createAttentionEventStore(root);
    const config = {
      root,
      workDir: "work",
      driver: { expected: true, noListenerThresholdMinutes: 0 },
    } as never;
    assembleMock.mockResolvedValue(
      briefFixture({
        tasksByStatus: [
          {
            status: "review",
            count: 1,
            tasks: [
              {
                id: "42",
                title: "t",
                status: "review",
                priority: "p2",
                area: "core",
                cause: null,
                at: "2025-12-01T00:00:00Z",
              },
            ],
          },
        ],
      }),
    );
    gatherLandableMock.mockImplementation(async () => {
      new DriverRegistrationStore(root).register("nick");
      return { landable: true } as never;
    });
    await reconcileNoDriverListening({
      config,
      index: {
        getTask: () =>
          ({
            id: "42",
            updated_at: "2025-12-01T00:00:00Z",
          }) as never,
      } as never,
      runner: { running: () => [] } as never,
      jobCoordinator: {} as never,
      reviews: { read: () => null } as never,
      attentionEvents,
      bumpAttention: vi.fn(),
    });
    expect(attentionEvents.list()).toEqual([]);
  });

  it("clears instead of raising when a driver registers during brief assembly", async () => {
    root = mkdtempSync(join(tmpdir(), "driver-no-listener-"));
    const attentionEvents = createAttentionEventStore(root);
    const config = {
      root,
      workDir: "work",
      driver: { expected: true, noListenerThresholdMinutes: 0 },
    } as never;
    assembleMock.mockImplementation(async () => {
      new DriverRegistrationStore(root).register("nick");
      return briefFixture({
        failedCloseOuts: [
          {
            taskId: "9",
            title: "t",
            phase: "failed",
            reason: "x",
            failedAt: "2025-12-01T00:00:00Z",
            enqueuedAt: "2025-12-01T00:00:00Z",
            queuePosition: 1,
          },
        ],
      });
    });
    await reconcileNoDriverListening({
      config,
      index: { getTask: () => undefined } as never,
      runner: { running: () => [] } as never,
      jobCoordinator: {} as never,
      reviews: { read: () => null } as never,
      attentionEvents,
      bumpAttention: vi.fn(),
    });
    expect(attentionEvents.list()).toEqual([]);
  });

  it("does nothing when driver is not expected", async () => {
    root = mkdtempSync(join(tmpdir(), "driver-no-listener-"));
    const attentionEvents = createAttentionEventStore(root);
    assembleMock.mockResolvedValue(briefFixture());
    await reconcileNoDriverListening({
      config: { root, workDir: "work", driver: { expected: false } } as never,
      index: { getTask: () => undefined } as never,
      runner: { running: () => [] } as never,
      jobCoordinator: {} as never,
      reviews: { read: () => null } as never,
      attentionEvents,
      bumpAttention: vi.fn(),
    });
    expect(attentionEvents.list()).toEqual([]);
  });

  it("treats a healthy durable wake as a driver after its listening lease expires", async () => {
    root = mkdtempSync(join(tmpdir(), "driver-no-listener-"));
    const attentionEvents = createAttentionEventStore(root);
    new DriverRegistrationStore(root).register(
      "Grok",
      Date.now() - 120_000,
      "grok-build:bc-00000000-0000-0000-0000-000000000001",
    );
    const config = {
      root,
      workDir: "work",
      driver: { expected: true, noListenerThresholdMinutes: 0 },
    } as never;
    assembleMock.mockResolvedValue(
      briefFixture({
        failedCloseOuts: [
          {
            taskId: "9",
            title: "t",
            phase: "failed",
            reason: "x",
            failedAt: "2025-12-01T00:00:00Z",
            enqueuedAt: "2025-12-01T00:00:00Z",
            queuePosition: 1,
          },
        ],
      }),
    );
    await reconcileNoDriverListening({
      config,
      index: { getTask: () => undefined } as never,
      runner: { running: () => [] } as never,
      jobCoordinator: {} as never,
      reviews: { read: () => null } as never,
      attentionEvents,
    });
    expect(attentionEvents.list()).toEqual([]);
    expect(driverRegistrationView(config).wakeActive).toBe(true);
  });

  it("does not count a permanently failed Grok wake as a listening driver", async () => {
    root = mkdtempSync(join(tmpdir(), "driver-no-listener-"));
    const attentionEvents = createAttentionEventStore(root);
    new DriverRegistrationStore(root).register(
      "Grok",
      Date.now() - 120_000,
      "grok-build:bc-00000000-0000-0000-0000-000000000001",
    );
    mkdirSync(join(root, ".repoos"), { recursive: true });
    writeFileSync(
      join(root, ".repoos/grok-build-wake-disabled.json"),
      JSON.stringify({ disabled: true }),
    );
    const config = {
      root,
      workDir: "work",
      driver: { expected: true, noListenerThresholdMinutes: 0 },
    } as never;
    assembleMock.mockResolvedValue(
      briefFixture({
        failedCloseOuts: [
          {
            taskId: "9",
            title: "t",
            phase: "failed",
            reason: "x",
            failedAt: "2025-12-01T00:00:00Z",
            enqueuedAt: "2025-12-01T00:00:00Z",
            queuePosition: 1,
          },
        ],
      }),
    );
    await reconcileNoDriverListening({
      config,
      index: { getTask: () => undefined } as never,
      runner: { running: () => [] } as never,
      jobCoordinator: {} as never,
      reviews: { read: () => null } as never,
      attentionEvents,
    });
    expect(
      attentionEvents.list().some((event) => event.id === NO_DRIVER_LISTENING_ATTENTION_ID),
    ).toBe(true);
    expect(driverRegistrationView(config).wakeActive).toBe(false);
  });

  it("keeps an active watch lease listening when its Grok wake is disabled", async () => {
    root = mkdtempSync(join(tmpdir(), "driver-no-listener-"));
    const attentionEvents = createAttentionEventStore(root);
    new DriverRegistrationStore(root).register(
      "Grok",
      Date.now(),
      "grok-build:bc-00000000-0000-0000-0000-000000000001",
    );
    mkdirSync(join(root, ".repoos"), { recursive: true });
    writeFileSync(
      join(root, ".repoos/grok-build-wake-disabled.json"),
      JSON.stringify({ disabled: true, message: "key expired" }),
    );
    const config = {
      root,
      workDir: "work",
      driver: { expected: true, noListenerThresholdMinutes: 0 },
    } as never;
    await reconcileNoDriverListening({
      config,
      index: { getTask: () => undefined } as never,
      runner: { running: () => [] } as never,
      jobCoordinator: {} as never,
      reviews: { read: () => null } as never,
      attentionEvents,
    });
    expect(attentionEvents.list()).toEqual([]);
    expect(driverRegistrationView(config).registered).toBe(true);
    expect(driverRegistrationView(config).wakeActive).toBe(false);
  });
});
