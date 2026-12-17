import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DRIVER_LEASE_MS, DriverRegistrationStore } from "./driver-registration.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("driver registration", () => {
  it("replaces a lease, rejects stale heartbeats and expires missed heartbeats", () => {
    const root = mkdtempSync(join(tmpdir(), "repoos-driver-"));
    roots.push(root);
    const store = new DriverRegistrationStore(root);
    expect(store.current(1000)).toBeNull();
    const first = store.register("first", 1000);
    const second = store.register("second", 2000);
    expect(store.heartbeat(first.id, 3000)).toBeNull();
    expect(store.unregister(first.id)).toBe(false);
    expect(store.unregister("")).toBe(false);
    expect(store.current(3000)?.name).toBe("second");
    expect(store.current(3000)?.name).toBe("second");
    expect(store.heartbeat(second.id, 4000)?.lastSeen).toBe(new Date(4000).toISOString());
    expect(store.current(4000 + DRIVER_LEASE_MS)).toBeNull();
    expect(store.heartbeat(second.id, 4000 + DRIVER_LEASE_MS)).toBeNull();
    expect(store.heartbeat(second.id, 4000 + DRIVER_LEASE_MS, true)?.listeningSince).toBe(
      new Date(4000 + DRIVER_LEASE_MS).toISOString(),
    );
    const third = store.register("third", 100_000);
    expect(store.heartbeat(second.id, 101_000, true)).toBeNull();
    expect(store.current(101_000)?.id).toBe(third.id);
    expect(store.unregister()).toBe(true);
    expect(store.current(5000)).toBeNull();
  });

  it("persists an optional wake method", () => {
    const root = mkdtempSync(join(tmpdir(), "repoos-driver-wake-"));
    roots.push(root);
    const store = new DriverRegistrationStore(root);
    store.register("chat", 1000, "command:echo");
    expect(store.current(1000)?.wakeMethod).toBe("command:echo");
    expect(store.currentWake()?.wakeMethod).toBe("command:echo");
    const watch = store.register("chat", 2000);
    expect(watch.wakeMethod).toBe("command:echo");
    expect(store.unregister(watch.id, true)).toBe(true);
    expect(store.current(2000 + DRIVER_LEASE_MS)?.wakeMethod).toBe("command:echo");
    expect(store.currentWake()?.wakeMethod).toBe("command:echo");
  });
});
