import { describe, expect, it } from "vitest";
import { driverItems, runBoardWatchLoop, runDriverWatchLoop } from "../../commands/watch.js";
import { RepoOsApiError, type RepoOsApi } from "../../cli/repoos-api.js";
import { buildDriverBrief, type DriverBriefInput } from "../../core/driver-brief.js";

function fixture() {
  return {
    generatedAt: "2026-01-01T00:00:00Z",
    recommendations: [] as { id: string; title: string; taskId: string }[],
    crashedEngineers: [] as { taskId: string; reason: string }[],
    failedCloseOuts: [] as { taskId: string; reason: string }[],
    tasksByStatus: [] as { status: string; tasks: { id: string }[] }[],
    runningAgents: [] as object[],
    queuedCloseOuts: [] as object[],
    eligibleReadyTaskIds: [] as string[],
  };
}
function apiFor(brief: unknown, landable = false): RepoOsApi {
  return {
    requestOk: async (_method: string, path: string) =>
      path.includes("landable") ? { landable } : brief,
  } as unknown as RepoOsApi;
}

/** Minimal brief input for exercising needs-input filtering end to end (#1351). */
function needsInputBrief(tasks: DriverBriefInput["tasks"]) {
  const input: DriverBriefInput = {
    root: "/tmp/repoos-watch",
    generatedAt: "2026-01-01T00:00:00Z",
    sinceTag: null,
    automationPaused: false,
    approvalEnabled: true,
    mergedSinceTag: [],
    tasks,
    runningAgents: [],
    closeOutJobs: [],
    closeOutOutcomes: [],
    hosts: [],
    recentRuns: { total: 0, hung: 0, failed: 0 },
    slowRuns: [],
    configChanges: { baseline: null, changes: [], changedKeys: [] },
    rules: [],
  };
  return buildDriverBrief(input);
}

function needsInputTask(
  id: string,
  overrides: Partial<DriverBriefInput["tasks"][number]> = {},
): DriverBriefInput["tasks"][number] {
  return {
    id,
    title: "Example task",
    status: "active",
    priority: "p2",
    area: "core",
    needsInput: true,
    needsInputReason: "dev-error",
    needsMerge: false,
    assignee: "ai",
    isArchived: false,
    updatedAt: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

describe("driver watch snapshots", () => {
  it("selects stalled and input recommendations, failed close-outs, landable reviews and eligible idle work", async () => {
    const brief = fixture();
    brief.recommendations = [
      { id: "restart-stalled:1", title: "stuck", taskId: "1" },
      { id: "handoff-failed:2", title: "needs input", taskId: "2" },
      { id: "approve:3", title: "review", taskId: "3" },
    ];
    brief.crashedEngineers = [{ taskId: "6", reason: "crashed" }];
    brief.failedCloseOuts = [{ taskId: "4", reason: "timed out" }];
    brief.tasksByStatus = [{ status: "review", tasks: [{ id: "3" }] }];
    brief.eligibleReadyTaskIds = ["5"];
    expect((await driverItems(apiFor(brief, true))).map((i) => i.type)).toEqual([
      "restart-stalled",
      "handoff-failed",
      "engineer-crashed",
      "close-out-failed",
      "landable",
      "start",
    ]);
    expect((await driverItems(apiFor(brief, false))).map((i) => i.type)).not.toContain("landable");
    brief.runningAgents = [{}];
    expect((await driverItems(apiFor(brief, true))).map((i) => i.type)).not.toContain("start");
    expect(await driverItems(apiFor(fixture()))).toEqual([]);
  });

  it("does not alert for needs-input tasks a driver cannot act on (#1351)", async () => {
    const brief = needsInputBrief([
      needsInputTask("1", { status: "done" }),
      needsInputTask("2", { status: "active", isArchived: true }),
      needsInputTask("3", { status: "active", assignee: "human" }),
      needsInputTask("4", { status: "active", isHeld: true }),
      needsInputTask("5", { status: "inbox" }),
      needsInputTask("6", { status: "ready" }),
    ]);
    expect(await driverItems(apiFor(brief))).toEqual([]);
  });

  it("still alerts for an engineer waiting on active or review work (#1351)", async () => {
    const brief = needsInputBrief([
      needsInputTask("10", { status: "active" }),
      needsInputTask("11", { status: "review", needsInputReason: "review-failed" }),
    ]);
    const items = await driverItems(apiFor(brief));
    expect(items.filter((i) => i.type === "handoff-failed").map((i) => i.taskId)).toEqual([
      "10",
      "11",
    ]);
  });
  it("prints a waiting item once across events and exits once on an initial batch", async () => {
    const brief = fixture();
    brief.eligibleReadyTaskIds = ["5"];
    const encoder = new TextEncoder();
    let streams = 0;
    const api = {
      ...apiFor(brief),
      fetchEventStream: async () => {
        streams++;
        return new Response(
          new ReadableStream({
            start(c) {
              c.enqueue(
                encoder.encode('data: {"type":"task.updated"}\n\ndata: {"type":"agent.stats"}\n\n'),
              );
              c.close();
            },
          }),
        );
      },
    } as unknown as RepoOsApi;
    const seen: string[] = [];
    await runDriverWatchLoop(api, { json: false, shouldContinue: () => streams < 2 }, (item) =>
      seen.push(item.type),
    );
    expect(seen).toEqual(["start"]);
    streams = 0;
    await runDriverWatchLoop(api, { json: true, once: true, shouldContinue: () => true }, (item) =>
      seen.push(item.type),
    );
    expect(streams).toBe(1);
    expect(seen).toEqual(["start", "start"]);
  });
});

it.each(["brief", "landable"])(
  "reconnects after a transient %s snapshot error without losing deduplication",
  async (failure) => {
    const brief = fixture();
    brief.eligibleReadyTaskIds = ["5"];
    if (failure === "landable") brief.tasksByStatus = [{ status: "review", tasks: [{ id: "3" }] }];
    let streams = 0;
    let attempts = 0;
    const api = {
      fetchEventStream: async () => {
        streams++;
        return new Response(
          new ReadableStream({
            start(c) {
              c.enqueue(new TextEncoder().encode('data: {"type":"task.updated"}\n\n'));
              c.close();
            },
          }),
        );
      },
      requestOk: async (_method: string, path: string) => {
        if (
          (failure === "brief" ? path.includes("brief") : path.includes("landable")) &&
          ++attempts === 2
        )
          throw new Error("transient");
        return path.includes("landable") ? { landable: false } : brief;
      },
    } as unknown as RepoOsApi;
    const seen: string[] = [];
    await runDriverWatchLoop(
      api,
      { json: false, reconnectMs: 0, shouldContinue: () => streams < 3 },
      (item) => seen.push(item.type),
    );
    expect(streams).toBe(3);
    expect(seen).toEqual(["start"]);
  },
);

it.each(["board", "driver"])("cancels a blocked %s stream on abort", async (mode) => {
  const controller = new AbortController();
  let cancelled = false;
  let ready!: () => void;
  const reading = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const api = {
    ...apiFor(fixture()),
    fetchEventStream: async () =>
      new Response(
        new ReadableStream({
          pull() {
            ready();
          },
          cancel() {
            cancelled = true;
          },
        }),
      ),
  } as unknown as RepoOsApi;
  const loop = mode === "board" ? runBoardWatchLoop : runDriverWatchLoop;
  const done = loop(
    api,
    { json: false, signal: controller.signal, shouldContinue: () => !controller.signal.aborted },
    () => {},
  );
  await reading;
  controller.abort();
  await done;
  expect(cancelled).toBe(true);
});

it.each(["brief", "landable"])(
  "reauthenticates after a %s snapshot 401 and preserves deduplication",
  async (failure) => {
    const brief = fixture();
    brief.eligibleReadyTaskIds = ["5"];
    if (failure === "landable") brief.tasksByStatus = [{ status: "review", tasks: [{ id: "3" }] }];
    let streams = 0;
    let attempts = 0;
    let relogins = 0;
    const api = {
      fetchEventStream: async () => {
        streams++;
        return new Response(
          new ReadableStream({
            start(c) {
              c.enqueue(new TextEncoder().encode('data: {"type":"task.updated"}\n\n'));
              c.close();
            },
          }),
        );
      },
      reauthenticate: async () => {
        relogins++;
        return true;
      },
      requestOk: async (_method: string, path: string) => {
        if (
          (failure === "brief" ? path.includes("brief") : path.includes("landable")) &&
          ++attempts === 2
        )
          throw new RepoOsApiError("expired", 401);
        return path.includes("landable") ? { landable: false } : brief;
      },
    } as unknown as RepoOsApi;
    const seen: string[] = [];
    await runDriverWatchLoop(
      api,
      { json: false, reconnectMs: 0, shouldContinue: () => streams < 3 },
      (item) => seen.push(item.type),
    );
    expect(relogins).toBe(1);
    expect(seen).toEqual(["start"]);
  },
);
