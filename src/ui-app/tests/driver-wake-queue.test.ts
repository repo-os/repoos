import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DriverRegistrationStore } from "../../server/driver-registration.js";
import {
  DriverWakeQueue,
  WakeBusyError,
  grokBuildWakeDisabled,
  type WakeSender,
} from "../../server/driver-wake.js";
import { GrokBuildDeliveryError } from "../../server/driver-wake-grok-build.js";
import type { RepoEvent } from "../../server/live-index.js";
import type { BoardWatchEvent } from "../../server/board-events.js";

const event = (id: string, cause = "status is active"): RepoEvent =>
  ({
    type: "task.updated",
    at: new Date().toISOString(),
    task: { id, status: "active" },
    prev: { status: "ready" },
    cause,
  }) as unknown as RepoEvent;

describe("DriverWakeQueue", () => {
  const roots: string[] = [];
  const root = (withWake = true) => {
    const path = mkdtempSync(join(tmpdir(), "repoos-wake-"));
    roots.push(path);
    new DriverRegistrationStore(path).register(
      "driver",
      Date.now(),
      withWake ? "command:test" : null,
    );
    return path;
  };
  afterEach(() => {
    vi.useRealTimers();
    for (const path of roots.splice(0)) rmSync(path, { recursive: true, force: true });
  });

  it("coalesces duplicate events, flattens causes, and caps a batch at twelve lines", async () => {
    vi.useFakeTimers();
    const sender = vi.fn<WakeSender>(async () => {});
    const queue = new DriverWakeQueue(root(), sender, Date.now, 10, 100);
    queue.onEvent(event("1", "first\nsecond"));
    queue.onEvent(event("1", "first\nsecond"));
    for (let id = 2; id <= 14; id++) queue.onEvent(event(String(id)));
    await vi.advanceTimersByTimeAsync(10);
    expect(sender).toHaveBeenCalledTimes(1);
    const message = sender.mock.calls[0]?.[1] ?? "";
    expect(message.split("\n").slice(1)).toHaveLength(12);
    expect(message).toContain("task.updated #14: status ready → active");
  });

  it("keeps events arriving during delivery for the next batch", async () => {
    vi.useFakeTimers();
    let release!: () => void;
    const sender = vi.fn<WakeSender>(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const queue = new DriverWakeQueue(root(), sender, Date.now, 10, 100);
    queue.onEvent(event("1"));
    await vi.advanceTimersByTimeAsync(10);
    queue.onEvent(event("2"));
    expect(sender).toHaveBeenCalledTimes(1);
    release();
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(100);
    expect(sender).toHaveBeenCalledTimes(2);
    expect(sender.mock.calls[1]?.[1]).toContain("#2");
  });

  it("disables permanent Grok failures, preserves the queued batch, and resumes on reconcile", async () => {
    vi.useFakeTimers();
    const path = root(false);
    new DriverRegistrationStore(path).register(
      "Grok",
      Date.now(),
      "grok-build:bc-00000000-0000-0000-0000-000000000001",
    );
    const attention = vi.fn();
    const sender = vi
      .fn<WakeSender>()
      .mockRejectedValueOnce(new GrokBuildDeliveryError("key expired", false))
      .mockResolvedValue(undefined);
    const queue = new DriverWakeQueue(path, sender, Date.now, 10, 100, undefined, attention);
    queue.onEvent(event("1"));
    await vi.advanceTimersByTimeAsync(10);
    expect(grokBuildWakeDisabled(path)).toBe(true);
    expect(attention).toHaveBeenLastCalledWith("key expired");
    queue.reconcile(false); // watch lease ended; do not clear the provider failure
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sender).toHaveBeenCalledTimes(1);
    queue.reconcile(true); // explicit key or registration change
    await vi.advanceTimersByTimeAsync(0);
    expect(grokBuildWakeDisabled(path)).toBe(false);
    expect(sender).toHaveBeenCalledTimes(2);
    expect(sender.mock.calls[1]?.[1]).toContain("#1");
    expect(attention).toHaveBeenLastCalledWith(null);
    queue.stop();
  });

  it("does not let an in-flight permanent failure undo a successful reconcile", async () => {
    vi.useFakeTimers();
    const path = root(false);
    new DriverRegistrationStore(path).register(
      "Grok",
      Date.now(),
      "grok-build:bc-00000000-0000-0000-0000-000000000001",
    );
    let reject!: (error: Error) => void;
    const sender = vi.fn<WakeSender>(
      () =>
        new Promise((_resolve, fail) => {
          reject = fail;
        }),
    );
    const queue = new DriverWakeQueue(path, sender, Date.now, 10, 100);
    queue.onEvent(event("1"));
    await vi.advanceTimersByTimeAsync(10);
    queue.reconcile(true);
    reject(new GrokBuildDeliveryError("old key expired", false));
    await Promise.resolve();
    await Promise.resolve();
    expect(grokBuildWakeDisabled(path)).toBe(false);
    queue.stop();
  });

  it("retains a failed batch and retries with backoff", async () => {
    vi.useFakeTimers();
    const sender = vi
      .fn<WakeSender>()
      .mockRejectedValueOnce(new Error("socket down"))
      .mockResolvedValue(undefined);
    const queue = new DriverWakeQueue(root(), sender, Date.now, 10, 100);
    queue.onEvent(event("1"));
    await vi.advanceTimersByTimeAsync(10);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(sender).toHaveBeenCalledTimes(2);
    expect(sender.mock.calls[1]?.[1]).toContain("#1");
  });

  it("retries a busy driver quickly without escalating the outage backoff", async () => {
    vi.useFakeTimers();
    const sender = vi
      .fn<WakeSender>()
      .mockRejectedValueOnce(new WakeBusyError("session is busy"))
      .mockResolvedValue(undefined);
    const queue = new DriverWakeQueue(root(), sender, Date.now, 10, 100);
    queue.onEvent(event("1"));
    await vi.advanceTimersByTimeAsync(10);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(sender).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(sender).toHaveBeenCalledTimes(2);
  });

  it("wakes from the actionable driver snapshot instead of raw board updates", async () => {
    vi.useFakeTimers();
    const sender = vi.fn<WakeSender>(async () => {});
    let items: BoardWatchEvent[] = [];
    const getItems = vi.fn(async () => items);
    const queue = new DriverWakeQueue(root(), sender, Date.now, 10, 100, getItems);
    queue.onEvent(event("routine"));
    await vi.advanceTimersByTimeAsync(110);
    expect(getItems).toHaveBeenCalledTimes(1);
    expect(sender).not.toHaveBeenCalled();

    items = [
      {
        type: "landable",
        taskId: "123",
        cause: "review ready to land",
        at: new Date().toISOString(),
        evidence: { task: "/work?task=123" },
      },
    ];
    queue.onEvent(event("review"));
    await vi.advanceTimersByTimeAsync(110);
    await vi.advanceTimersByTimeAsync(10);
    expect(sender).toHaveBeenCalledTimes(1);
    expect(sender.mock.calls[0]?.[1]).toContain("landable #123: review ready to land");
  });

  it("keeps the wake method after the watch lease expires", () => {
    const path = root();
    const store = new DriverRegistrationStore(path);
    const watch = store.register("driver", Date.now());
    expect(watch.wakeMethod).toBe("command:test");
    expect(store.unregister(watch.id, true)).toBe(true);
    expect(store.current()).toBeNull();
    expect(store.currentWake()?.wakeMethod).toBe("command:test");
    expect(store.current(Date.now() + 100_000)).toBeNull();
    expect(store.currentWake()?.wakeMethod).toBe("command:test");
  });

  it("does not reconcile snapshots when no wake method is configured", async () => {
    vi.useFakeTimers();
    const getItems = vi.fn(async () => []);
    const sender = vi.fn<WakeSender>(async () => {});
    const queue = new DriverWakeQueue(root(false), sender, Date.now, 10, 100, getItems);
    queue.start();
    queue.onEvent(event("routine"));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(getItems).not.toHaveBeenCalled();
    expect(sender).not.toHaveBeenCalled();
    queue.stop();
  });

  it("reconciles immediately when a wake registration is added at runtime", async () => {
    vi.useFakeTimers();
    const path = root(false);
    const store = new DriverRegistrationStore(path);
    const getItems = vi.fn(async () => []);
    const sender = vi.fn<WakeSender>(async () => {});
    const queue = new DriverWakeQueue(path, sender, Date.now, 10, 100, getItems);
    queue.start();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(getItems).not.toHaveBeenCalled();

    store.register("driver", Date.now(), "command:test");
    queue.reconcile();
    await vi.advanceTimersByTimeAsync(0);
    expect(getItems).toHaveBeenCalledTimes(1);
    queue.stop();
  });

  it("cancels pending timers when stopped", async () => {
    vi.useFakeTimers();
    const sender = vi.fn<WakeSender>(async () => {});
    const queue = new DriverWakeQueue(root(), sender, Date.now, 10, 100);
    queue.onEvent(event("1"));
    queue.stop();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sender).not.toHaveBeenCalled();
  });

  it("sends no more often than the configured minimum interval", async () => {
    vi.useFakeTimers();
    const sender = vi.fn<WakeSender>(async () => {});
    const queue = new DriverWakeQueue(root(), sender, Date.now, 10, 100);
    queue.onEvent(event("1"));
    await vi.advanceTimersByTimeAsync(10);
    queue.onEvent(event("2"));
    await vi.advanceTimersByTimeAsync(10);
    expect(sender).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(90);
    expect(sender).toHaveBeenCalledTimes(2);
  });

  it("keeps multiline causes within one queue line", async () => {
    vi.useFakeTimers();
    const sender = vi.fn<WakeSender>(async () => {});
    const queue = new DriverWakeQueue(root(), sender, Date.now, 10, 100);
    queue.onEvent({
      type: "board.alert",
      at: new Date().toISOString(),
      taskId: "99",
      cause: "first line\nsecond line",
      evidence: {},
    } as RepoEvent);
    await vi.advanceTimersByTimeAsync(10);
    const lines = (sender.mock.calls[0]?.[1] ?? "").split("\n");
    expect(lines).toContain("board.alert #99: first line second line");
    expect(lines).toHaveLength(2);
  });
});
