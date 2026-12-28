import { afterEach, describe, expect, it, vi } from "vitest";
import {
  checkGrokBuildAgentIdle,
  resolveGrokBuildAgentId,
  sendGrokBuildWake,
} from "../../server/driver-wake-grok-build.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setDotEnvSecret } from "../../core/config.js";
import { registerDriver } from "../../server/routes/driver.js";

const id = "bc-00000000-0000-0000-0000-000000000001";
const coordinator = "bc-00000000-0000-0000-0000-000000000002";
const roots: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("Grok Build driver wake API", () => {
  it("resolves a Project to its coordinator after checking project and agent", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ coordinatorAgentId: id }))
      .mockResolvedValueOnce(Response.json({ status: "ACTIVE" }));
    expect(await resolveGrokBuildAgentId(id, "sk-test-fake-1385", fetcher)).toBe(id);
    expect(fetcher).toHaveBeenNthCalledWith(
      1,
      `https://api.cursor.com/v1/projects/${id}`,
      expect.objectContaining({ redirect: "error" }),
    );
    expect(fetcher).toHaveBeenNthCalledWith(
      2,
      `https://api.cursor.com/v1/agents/${id}`,
      expect.anything(),
    );
  });

  it("rejects malformed, inaccessible and archived registrations", async () => {
    await expect(resolveGrokBuildAgentId("bc-nope", "fake", vi.fn())).rejects.toThrow("bc-<uuid>");
    await expect(
      resolveGrokBuildAgentId(
        id,
        "fake",
        vi.fn().mockResolvedValue(new Response(null, { status: 404 })),
      ),
    ).rejects.toThrow("not found");
    await expect(
      resolveGrokBuildAgentId(
        id,
        "fake",
        vi.fn().mockResolvedValue(Response.json({ status: "ARCHIVED" })),
      ),
    ).rejects.toThrow("archived");
  });

  it("refuses a Project without an available coordinator instead of treating the Project id as an agent", async () => {
    const fetcher = vi.fn().mockResolvedValue(Response.json({ status: "ACTIVE" }));
    await expect(resolveGrokBuildAgentId(id, "fake", fetcher)).rejects.toThrow(
      "no available coordinator agent",
    );
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0]?.[0]).toBe(`https://api.cursor.com/v1/projects/${id}`);
  });

  it("steers the coordinator with the saved bearer key and falls back when steering is unavailable", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ code: "feature_unavailable" }), { status: 403 }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 202 }));
    await sendGrokBuildWake(id, "RepoOS batch", "sk-test-fake-1385", fetcher);
    expect(fetcher).toHaveBeenNthCalledWith(
      1,
      `https://api.cursor.com/v1/agents/${id}/runs`,
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({ Authorization: "Bearer sk-test-fake-1385" }),
        body: JSON.stringify({ prompt: { text: "RepoOS batch" }, delivery: "steer" }),
      }),
    );
    expect(fetcher.mock.calls[1]?.[1]).toMatchObject({
      body: JSON.stringify({ prompt: { text: "RepoOS batch" } }),
    });
  });

  it("returns immediately on agent_busy so queue timers own the retry", async () => {
    const busy = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ error: { code: "agent_busy" } }, { status: 409 }));
    await expect(sendGrokBuildWake(id, "batch", "fake", busy)).rejects.toMatchObject({
      retryable: true,
      retryAfterMs: 30_000,
    });
    expect(busy).toHaveBeenCalledTimes(1);
    expect(busy.mock.calls[0]?.[0]).toBe(`https://api.cursor.com/v1/agents/${id}/runs`);
    const limited = vi
      .fn()
      .mockResolvedValue(new Response("", { status: 429, headers: { "Retry-After": "12" } }));
    await expect(sendGrokBuildWake(id, "batch", "fake", limited)).rejects.toMatchObject({
      retryAfterMs: 12_000,
    });
    const expired = vi.fn().mockResolvedValue(new Response("", { status: 401 }));
    await expect(sendGrokBuildWake(id, "batch", "fake", expired)).rejects.toMatchObject({
      retryable: false,
      message: expect.stringContaining("expired"),
    });
  });

  it("classifies a second feature_unavailable from ordinary follow-up without looping", async () => {
    const unavailable = () =>
      Response.json({ error: { code: "feature_unavailable" } }, { status: 403 });
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(unavailable())
      .mockResolvedValueOnce(unavailable());
    await expect(sendGrokBuildWake(id, "batch", "fake", fetcher)).rejects.toMatchObject({
      retryable: false,
      message: expect.stringContaining("denied"),
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[1]?.[1]).toMatchObject({
      body: JSON.stringify({ prompt: { text: "batch" } }),
    });
  });

  it.each([
    ["ACTIVE", true],
    ["IDLE", true],
    ["ARCHIVED", false],
  ] as const)("treats agent status %s as steerable=%s", async (status, steerable) => {
    const root = mkdtempSync(join(tmpdir(), "grok-idle-"));
    roots.push(root);
    setDotEnvSecret(root, "REPOOS_GROK_BUILD_API_KEY", "sk-test-fake-1385");
    const fetcher = vi.fn().mockResolvedValue(Response.json({ status }));
    const check = checkGrokBuildAgentIdle(id, root, fetcher);
    if (steerable) await expect(check).resolves.toBeUndefined();
    else
      await expect(check).rejects.toMatchObject({
        retryable: false,
        message: expect.stringContaining("archived"),
      });
  });

  it("keeps polling when the agent status is missing or unknown", async () => {
    const root = mkdtempSync(join(tmpdir(), "grok-idle-"));
    roots.push(root);
    setDotEnvSecret(root, "REPOOS_GROK_BUILD_API_KEY", "sk-test-fake-1385");
    await expect(
      checkGrokBuildAgentIdle(id, root, vi.fn().mockResolvedValue(Response.json({}))),
    ).rejects.toMatchObject({ retryable: true, retryAfterMs: 30_000, kind: "agent_busy" });
  });

  it.each([
    [400, undefined, false],
    [401, undefined, false],
    [403, undefined, false],
    [404, undefined, false],
    [409, "agent_archived", false],
    [409, "other_conflict", false],
    [422, "invalid_request", false],
    [503, undefined, true],
  ])("classifies HTTP %s (%s)", async (status, code, retryable) => {
    const fetcher = vi
      .fn()
      .mockResolvedValue(Response.json(code ? { error: { code } } : {}, { status }));
    const failure = sendGrokBuildWake(id, "batch", "fake", fetcher);
    await expect(failure).rejects.toMatchObject({ retryable });
    if (status === 409 || status === 422) await expect(failure).rejects.toThrow("register again");
  });

  it("classifies a network failure as retryable", async () => {
    await expect(
      sendGrokBuildWake(id, "batch", "fake", vi.fn().mockRejectedValue(Error("offline"))),
    ).rejects.toMatchObject({ retryable: true });
  });

  it("keeps the timeout active while reading a response body", async () => {
    vi.useFakeTimers();
    let aborted = false;
    const fetcher = vi.fn((...args: Parameters<typeof fetch>) => {
      const init = args[1] ?? {};
      init.signal?.addEventListener("abort", () => {
        aborted = true;
      });
      return Promise.resolve({
        status: 202,
        ok: true,
        statusText: "Accepted",
        headers: new Headers(),
        arrayBuffer: () =>
          new Promise<ArrayBuffer>((_resolve, reject) => {
            init.signal?.addEventListener("abort", () => reject(Error("aborted")));
          }),
      } as Response);
    });
    const sending = sendGrokBuildWake(id, "batch", "fake", fetcher);
    const rejection = expect(sending).rejects.toMatchObject({ retryable: true });
    await vi.advanceTimersByTimeAsync(15_000);
    await rejection;
    expect(aborted).toBe(true);
  });

  it("registers the resolved coordinator and never returns the saved key", async () => {
    const root = mkdtempSync(join(tmpdir(), "grok-route-"));
    roots.push(root);
    setDotEnvSecret(root, "REPOOS_GROK_BUILD_API_KEY", "sk-test-fake-1385");
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ coordinatorAgentId: coordinator }))
      .mockResolvedValueOnce(Response.json({ status: "IDLE" }));
    vi.stubGlobal("fetch", fetcher);
    const call = async (wakeMethod: string) => {
      const req = {
        async *[Symbol.asyncIterator]() {
          yield Buffer.from(JSON.stringify({ wakeMethod }));
        },
      };
      let payload = "";
      let status = 0;
      const res = {
        writeHead: (code: number) => {
          status = code;
        },
        end: (body: string) => {
          payload = body;
        },
      };
      await registerDriver(
        { config: { root, driver: { expected: false } }, reconcileDriverWake: vi.fn() } as never,
        req as never,
        res as never,
        {},
      );
      return { status, body: JSON.parse(payload) as Record<string, unknown> };
    };
    const missingRoot = mkdtempSync(join(tmpdir(), "grok-route-missing-"));
    roots.push(missingRoot);
    let missingPayload = "";
    let missingStatus = 0;
    const missingReq = {
      async *[Symbol.asyncIterator]() {
        yield Buffer.from(JSON.stringify({ wakeMethod: `grok-build:${id}` }));
      },
    };
    await registerDriver(
      { config: { root: missingRoot, driver: { expected: false } } } as never,
      missingReq as never,
      {
        writeHead: (code: number) => {
          missingStatus = code;
        },
        end: (body: string) => {
          missingPayload = body;
        },
      } as never,
      {},
    );
    expect(missingStatus).toBe(400);
    expect(missingPayload).toContain("No Grok Build API key");
    const invalid = await call("grok-build:bc-nope");
    expect(invalid.status).toBe(400);
    const result = await call(`grok-build:${id}`);
    expect(result.status).toBe(200);
    expect(JSON.stringify(result.body)).not.toContain("sk-test-fake-1385");
    expect((result.body.driver as { wakeMethod: string }).wakeMethod).toBe(
      `grok-build:${coordinator}`,
    );
  });

  it("does not resume a failed Grok wake when a watcher only registers its lease", async () => {
    const root = mkdtempSync(join(tmpdir(), "grok-watch-register-"));
    roots.push(root);
    const reconcile = vi.fn();
    const req = {
      async *[Symbol.asyncIterator]() {
        yield Buffer.from(JSON.stringify({ name: "watch" }));
      },
    };
    const res = { writeHead: vi.fn(), end: vi.fn() };
    await registerDriver(
      { config: { root, driver: { expected: false } }, reconcileDriverWake: reconcile } as never,
      req as never,
      res as never,
      {},
    );
    expect(reconcile).toHaveBeenCalledWith(false);
  });
});
