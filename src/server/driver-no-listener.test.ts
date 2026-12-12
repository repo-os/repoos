import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAttentionEventStore } from "./attention-events.js";
import { DriverRegistrationStore } from "./driver-registration.js";
import { NO_DRIVER_LISTENING_ATTENTION_ID } from "../core/driver-no-listener.js";
import { reconcileNoDriverListening } from "./driver-no-listener.js";
import type { DriverBrief } from "../core/driver-brief.js";

vi.mock("./driver-brief.js", () => ({
  assembleDriverBrief: vi.fn(),
}));

import { assembleDriverBrief } from "./driver-brief.js";

const assembleMock = vi.mocked(assembleDriverBrief);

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
});
