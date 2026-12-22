// @vitest-environment jsdom
/** A reachability check that finishes after the form moved on saves nothing (#1379). */
import { afterEach, describe, expect, it, vi } from "vitest";
import { addServer, servers } from "../../../mobile/src/app-state";

const healthy = async () =>
  new Response(JSON.stringify({ ok: true }), { headers: { "Content-Type": "application/json" } });

describe("add server while the form changes", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    servers.value = [];
  });

  it("saves nothing once the attempt is out of date", async () => {
    vi.stubGlobal("fetch", vi.fn(healthy));
    let current = true;
    const pending = addServer("", "https://old.example.test", false, () => current);
    current = false;
    await expect(pending).resolves.toEqual({});
    expect(servers.value).toEqual([]);
  });

  it("saves when the attempt is still current", async () => {
    vi.stubGlobal("fetch", vi.fn(healthy));
    const result = await addServer("", "https://new.example.test", false, () => true);
    expect(result.server?.url).toBe("https://new.example.test");
  });
});
