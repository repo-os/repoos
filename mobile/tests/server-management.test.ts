import { beforeEach, describe, expect, it, vi } from "vitest";

const storage = vi.hoisted(() => ({
  saveServers: vi.fn(),
  saveSelectedId: vi.fn(),
  saveLock: vi.fn(),
}));
const reachability = vi.hoisted(() => ({
  validateServer: vi.fn(async () => ({ ok: true as const })),
}));

vi.mock("../src/store", () => ({
  saveServers: storage.saveServers,
  saveSelectedId: storage.saveSelectedId,
  saveLock: storage.saveLock,
  loadServers: vi.fn(async () => []),
  loadSelectedId: vi.fn(async () => null),
  loadLock: vi.fn(async () => ({ enabled: false, scope: "reopen" })),
}));

vi.mock("../src/reachability", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/reachability")>()),
  validateServer: reachability.validateServer,
}));

import {
  addServer,
  moveServer,
  removeServer,
  renameServer,
  selectServer,
  servers,
  selectedId,
} from "../src/app-state";

describe("on-device server registry", () => {
  beforeEach(() => {
    servers.value = [];
    selectedId.value = null;
    vi.clearAllMocks();
  });

  it("adds validated HTTPS entries, persists edits and order, and clears selection on removal", async () => {
    const first = await addServer("  Dev  ", "https://dev.example.test");
    const second = await addServer("Staging", "https://staging.example.test");
    expect(first.server?.name).toBe("Dev");
    expect(servers.value.map(({ name }) => name)).toEqual(["Dev", "Staging"]);
    if (!first.server || !second.server) throw new Error("Validated test servers were not added");

    await renameServer(first.server.id, "Development");
    await moveServer(second.server.id, 0);
    await selectServer(first.server.id);
    expect(servers.value.map(({ name, order }) => [name, order])).toEqual([
      ["Staging", 0],
      ["Development", 1],
    ]);

    await removeServer(first.server.id);
    expect(servers.value.map(({ name }) => name)).toEqual(["Staging"]);
    expect(selectedId.value).toBeNull();
    expect(storage.saveSelectedId).toHaveBeenLastCalledWith(null);
    expect(storage.saveServers).toHaveBeenCalledTimes(5);
  });

  it.each(["http://dev.example.test", "file:///tmp/server", "javascript:alert(1)"])(
    "rejects unsafe address %s without contacting or persisting it",
    async (url) => {
      expect(await addServer("Unsafe", url)).toHaveProperty("error");
      expect(reachability.validateServer).not.toHaveBeenCalled();
      expect(storage.saveServers).not.toHaveBeenCalled();
    },
  );
});
