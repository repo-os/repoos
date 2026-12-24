/**
 * #0728 — `repoos watch` reconnect and auth behavior.
 */
import { describe, expect, it, vi } from "vitest";
import { cmdWatch, driverItems, runBoardWatchLoop } from "../../commands/watch.js";
import { RepoOsApi, RepoOsApiError } from "../../cli/repoos-api.js";

function sseBody(frames: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let i = 0;
  return new ReadableStream({
    pull(controller) {
      if (i >= frames.length) {
        controller.close();
        return;
      }
      controller.enqueue(encoder.encode(frames[i++]));
    },
  });
}

describe("runBoardWatchLoop", () => {
  it("reconnects after the SSE stream ends (server reload)", async () => {
    let calls = 0;
    const api = {
      base: "http://127.0.0.1:9",
      async fetchEventStream() {
        calls++;
        const frame =
          'event: hello\ndata: {"type":"hello","taskCount":0,"at":"2026-10-07T10:00:00.000Z"}\n\n';
        return new Response(sseBody([frame]), { status: 200 });
      },
      async reauthenticate() {
        return true;
      },
    } as unknown as RepoOsApi;

    await runBoardWatchLoop(
      api,
      { json: false, shouldContinue: () => calls < 2, reconnectMs: 0 },
      () => {},
    );

    expect(calls).toBe(2);
  });

  it("re-authenticates on HTTP 401 then continues", async () => {
    let calls = 0;
    let relog = 0;
    const api = {
      base: "http://127.0.0.1:9",
      async fetchEventStream() {
        calls++;
        if (calls === 1) return new Response("", { status: 401 });
        const frame =
          'event: attention.updated\ndata: {"type":"attention.updated","at":"2026-10-07T10:00:00.000Z"}\n\n';
        return new Response(sseBody([frame]), { status: 200 });
      },
      async reauthenticate() {
        relog++;
        return true;
      },
    } as unknown as RepoOsApi;

    const seen: string[] = [];
    let done = false;
    await runBoardWatchLoop(
      api,
      {
        json: false,
        shouldContinue: () => {
          if (seen.length) done = true;
          return !done;
        },
      },
      (ev) => seen.push(ev.type),
    );

    expect(relog).toBe(1);
    expect(seen).toContain("attention.updated");
  });

  it("exits non-zero when the server is unreachable", async () => {
    const api = {
      base: "http://127.0.0.1:9",
      async fetchEventStream() {
        throw new RepoOsApiError("down", 0);
      },
      async reauthenticate() {
        return false;
      },
    } as unknown as RepoOsApi;

    await expect(
      runBoardWatchLoop(api, { json: false, shouldContinue: () => true }, () => {}),
    ).rejects.toMatchObject({ status: 0 });
  });
});

it.each([
  ["closeout-repeated-gate-failure", "close-out gate failed the same way twice"],
  ["repeated-engineer-blocker", "same blocker in two consecutive turns"],
])("driver watch reports %s with its actionable detail", async (reason, detail) => {
  const api = {
    requestOk: vi.fn(async () => ({
      root: "/tmp/repoos-watch-needs-input",
      generatedAt: "2026-12-23T00:00:00.000Z",
      tasksByStatus: [
        {
          status: "active",
          tasks: [
            {
              id: "1382",
              needsInputReason: reason,
              needsInputDetail: detail,
            },
          ],
        },
      ],
      crashedEngineers: [],
      failedCloseOuts: [],
      runningAgents: [],
      queuedCloseOuts: [],
      eligibleReadyTaskIds: [],
    })),
  } as unknown as RepoOsApi;
  const items = await driverItems(api);
  expect(items).toContainEqual(
    expect.objectContaining({
      type: "needs-input",
      taskId: "1382",
      cause: `${reason}: ${detail}`,
    }),
  );
});

it.each([401, 403, 500])(
  "reports a startup brief HTTP %s error and exits cleanly",
  async (status) => {
    const health = vi.spyOn(RepoOsApi.prototype, "health").mockResolvedValue(true);
    const request = vi
      .spyOn(RepoOsApi.prototype, "requestOk")
      .mockRejectedValue(new RepoOsApiError(`brief failed: ${status}`, status));
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const beforeInt = process.listenerCount("SIGINT");
    const beforeTerm = process.listenerCount("SIGTERM");
    try {
      await expect(cmdWatch(["--needs-driver", "--once"])).resolves.toBe(1);
      expect(error).toHaveBeenCalledOnce();
      expect(error.mock.calls[0][0]).toContain(`brief failed: ${status}`);
      expect(request).toHaveBeenCalledWith("GET", "/api/driver/brief");
      expect(process.listenerCount("SIGINT")).toBe(beforeInt);
      expect(process.listenerCount("SIGTERM")).toBe(beforeTerm);
    } finally {
      health.mockRestore();
      request.mockRestore();
      error.mockRestore();
    }
  },
);

it("registers a named listener only after connecting and unregisters on exit", async () => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const root = await mkdtemp(join(tmpdir(), "driver-watch-cli-"));
  const brief = {
    root,
    generatedAt: new Date().toISOString(),
    tasksByStatus: [],
    crashedEngineers: [],
    failedCloseOuts: [],
    runningAgents: [],
    queuedCloseOuts: [],
    eligibleReadyTaskIds: ["1"],
  };
  const health = vi.spyOn(RepoOsApi.prototype, "health").mockResolvedValue(true);
  const stream = vi
    .spyOn(RepoOsApi.prototype, "fetchEventStream")
    .mockResolvedValue(new Response(sseBody([])));
  const request = vi
    .spyOn(RepoOsApi.prototype, "requestOk")
    .mockImplementation(async (_method, path) => {
      if (path === "/api/driver/brief") return brief as never;
      if (path === "/api/driver/register") return { driver: { id: "lease" } } as never;
      return {};
    });
  const output = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    expect(await cmdWatch(["--needs-driver", "--as", "test driver", "--once"])).toBe(0);
    expect(request).toHaveBeenCalledWith("POST", "/api/driver/register", { name: "test driver" });
    expect(stream.mock.invocationCallOrder[0]).toBeLessThan(request.mock.invocationCallOrder[1]!);
    expect(request).toHaveBeenCalledWith("POST", "/api/driver/heartbeat", {
      id: "lease",
      resume: true,
    });
    expect(request).toHaveBeenCalledWith("POST", "/api/driver/unregister", {
      id: "lease",
      preserveWake: true,
    });
  } finally {
    vi.restoreAllMocks();
    await rm(root, { recursive: true, force: true });
  }
});

it("retries driver registration after a reconnect when the first request fails", async () => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const root = await mkdtemp(join(tmpdir(), "driver-watch-retry-"));
  const brief = (eligibleReadyTaskIds: string[]) => ({
    root,
    generatedAt: new Date().toISOString(),
    tasksByStatus: [],
    crashedEngineers: [],
    failedCloseOuts: [],
    runningAgents: [],
    queuedCloseOuts: [],
    eligibleReadyTaskIds,
  });
  let briefCalls = 0;
  const health = vi.spyOn(RepoOsApi.prototype, "health").mockResolvedValue(true);
  const stream = vi
    .spyOn(RepoOsApi.prototype, "fetchEventStream")
    .mockImplementation(async () => new Response(sseBody([])));
  const request = vi
    .spyOn(RepoOsApi.prototype, "requestOk")
    .mockImplementation(async (_method, path) => {
      if (path === "/api/driver/brief") return brief(briefCalls++ < 2 ? [] : ["1"]) as never;
      if (path === "/api/driver/register") {
        if (request.mock.calls.filter((call) => call[1] === path).length === 1)
          throw new Error("temporary registration failure");
        return { driver: { id: "lease" } } as never;
      }
      return {};
    });
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    expect(await cmdWatch(["--needs-driver", "--once"])).toBe(0);
    expect(request.mock.calls.filter((call) => call[1] === "/api/driver/register")).toHaveLength(2);
    expect(request).toHaveBeenCalledWith("POST", "/api/driver/unregister", {
      id: "lease",
      preserveWake: true,
    });
    expect(stream).toHaveBeenCalledTimes(2);
  } finally {
    vi.restoreAllMocks();
    await rm(root, { recursive: true, force: true });
  }
});
