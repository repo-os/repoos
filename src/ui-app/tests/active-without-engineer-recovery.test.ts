import { describe, expect, it } from "vitest";
import {
  DEFAULT_ACTIVE_WITHOUT_ENGINEER_RECOVER_MS,
  planActiveWithoutEngineerRecovery,
} from "../../core/active-without-engineer-recovery.js";
import { taskCountsTowardEngineerCap, countEngineerCapUsage } from "../../core/engineer-slot.js";
import { clearTerminalStateForDone } from "../../core/done-task-cleanup.js";
import type { Task } from "../../core/types.js";

function baseTask(overrides: Partial<Task> = {}): Task {
  return {
    id: "0001",
    title: "t",
    type: "bug",
    status: "active",
    priority: "p2",
    area: "server",
    assignee: "ai",
    assignedTo: "ai",
    body: "",
    absPath: "/x",
    isArchived: false,
    ...overrides,
  } as Task;
}

describe("planActiveWithoutEngineerRecovery (#0993)", () => {
  it("recovers after the window with no live engineer", () => {
    const plan = planActiveWithoutEngineerRecovery({
      task: baseTask(),
      now: Date.now(),
      windowMs: DEFAULT_ACTIVE_WITHOUT_ENGINEER_RECOVER_MS,
      running: false,
      queued: false,
      handoffInFlight: false,
      pendingHandoff: false,
      paused: false,
      held: false,
      humanAssigned: false,
      closingOut: false,
      stoppedByPerson: false,
      idleMs: DEFAULT_ACTIVE_WITHOUT_ENGINEER_RECOVER_MS + 1,
    });
    expect(plan).toEqual({ action: "recover" });
  });

  it("never restarts a task waiting for a human answer", () => {
    const plan = planActiveWithoutEngineerRecovery({
      task: baseTask({ needsInput: true }),
      now: Date.now(),
      windowMs: DEFAULT_ACTIVE_WITHOUT_ENGINEER_RECOVER_MS,
      running: false,
      queued: false,
      handoffInFlight: false,
      pendingHandoff: false,
      paused: false,
      held: false,
      humanAssigned: false,
      closingOut: false,
      stoppedByPerson: false,
      idleMs: DEFAULT_ACTIVE_WITHOUT_ENGINEER_RECOVER_MS + 1,
    });
    expect(plan).toEqual({ action: "skip", reason: "waiting for human input" });
  });

  it.each([
    ["held", { held: true }],
    ["paused", { paused: true }],
    ["human-assigned", { humanAssigned: true }],
  ])(
    "skips %s tasks even when an overdue queued message would trigger recovery",
    (_name, guard) => {
      expect(
        planActiveWithoutEngineerRecovery({
          task: baseTask(),
          now: Date.now(),
          windowMs: 180_000,
          running: false,
          queued: false,
          handoffInFlight: false,
          pendingHandoff: false,
          paused: false,
          held: false,
          humanAssigned: false,
          closingOut: false,
          stoppedByPerson: false,
          idleMs: 180_001,
          ...guard,
        }).action,
      ).toBe("skip");
    },
  );

  it("recovers a task when its queued message age reaches the shorter recovery window", () => {
    const queuedMessageRecoverMs = 180_000;
    expect(
      planActiveWithoutEngineerRecovery({
        task: baseTask(),
        now: Date.now(),
        windowMs: queuedMessageRecoverMs,
        running: false,
        queued: false,
        handoffInFlight: false,
        pendingHandoff: false,
        paused: false,
        held: false,
        humanAssigned: false,
        closingOut: false,
        stoppedByPerson: false,
        idleMs: queuedMessageRecoverMs,
      }),
    ).toEqual({ action: "recover" });
  });
});

describe("engineer cap (#0993)", () => {
  it("does not count active tasks without a live engineer", () => {
    const signals = { isRunning: () => false, isQueued: () => false };
    expect(taskCountsTowardEngineerCap(baseTask(), signals)).toBe(false);
    expect(countEngineerCapUsage([baseTask()], signals)).toBe(0);
  });

  it("counts a task with a running engineer", () => {
    const signals = { isRunning: (id: string) => id === "0001" };
    expect(countEngineerCapUsage([baseTask()], signals)).toBe(1);
  });
});

describe("clearTerminalStateForDone (#0993)", () => {
  it("clears needs_input, debug tl;dr, and hold fields", () => {
    const task = baseTask({
      status: "done",
      needsInput: true,
      needsInputReason: "dev-error",
      needsInputDetail: "x",
      debugTldr: "y",
      isHeld: true,
      holdReason: "old",
      tags: ["hold"],
    });
    expect(clearTerminalStateForDone(task)).toBe(true);
    expect(task.needsInput).toBe(false);
    expect(task.needsInputDetail).toBeUndefined();
    expect(task.debugTldr).toBeUndefined();
    expect(task.isHeld).toBe(false);
    expect(task.tags).toEqual([]);
  });
});
