import { describe, expect, it, vi } from "vitest";
import { resolveGrokBuildAgentId, sendGrokBuildWake } from "../../server/driver-wake-grok-build.js";

const id = "bc-00000000-0000-0000-0000-000000000001";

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

  it("maps busy and rate-limit responses to queue delays and permanent errors to actionable stops", async () => {
    const busy = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ code: "agent_busy" }), { status: 409 }));
    await expect(sendGrokBuildWake(id, "batch", "fake", busy)).rejects.toMatchObject({
      retryable: true,
      retryAfterMs: 30_000,
    });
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
});
