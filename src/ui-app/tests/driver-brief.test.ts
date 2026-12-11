/**
 * #0731 — the CTO board brief built from a fixture board.
 *
 * The pure builder is exercised directly (no server, no git): a fixture board
 * of tasks in several states, running agents, close-out jobs, host rows, run
 * history, config changes and AGENTS.md rules. The live collectors are a thin
 * wrapper and are covered by the acceptance smoke of the endpoint.
 */
import { describe, expect, it } from "vitest";
import {
  buildDriverBrief,
  diffConfigKeys,
  extractDriverRules,
  flattenConfig,
  recommendActions,
  taskCause,
  type DriverBriefInput,
} from "../../core/driver-brief.js";
import {
  BLOCKED_VALIDATION_THRESHOLD_MS,
  collectBlockedValidations,
  runningAgentIsStalled,
  latestEngineerCrash,
} from "../../server/driver-brief.js";
import { DEFAULT_CHECK_STALL_MS } from "../../core/active-task-card.js";
import type { RemoteValidator } from "../../server/remote-validation.js";

function baseInput(overrides: Partial<DriverBriefInput> = {}): DriverBriefInput {
  return {
    root: "/tmp/repoos-driver-brief",
    generatedAt: "2026-10-07T12:00:00Z",
    sinceTag: "v1.2.0",
    automationPaused: false,
    approvalEnabled: true,
    mergedSinceTag: [],
    eligibleReadyTaskIds: [],
    tasks: [],
    runningAgents: [],
    closeOutJobs: [],
    closeOutOutcomes: [],
    hosts: [],
    recentRuns: { total: 0, hung: 0, failed: 0 },
    slowRuns: [],
    configChanges: { baseline: "v1.2.0", changes: [], changedKeys: [] },
    rules: [],
    ...overrides,
  };
}

function taskInput(
  partial: Partial<DriverBriefInput["tasks"][number]> & { id: string },
): DriverBriefInput["tasks"][number] {
  return {
    title: partial.title ?? "Example task",
    status: partial.status ?? "active",
    priority: partial.priority ?? "p2",
    area: partial.area ?? "core",
    needsInput: partial.needsInput ?? false,
    needsInputReason: partial.needsInputReason,
    needsMerge: partial.needsMerge ?? false,
    assignee: partial.assignee ?? "ai",
    isArchived: partial.isArchived ?? false,
    updatedAt: partial.updatedAt ?? "2026-10-07T11:00:00Z",
    ...partial,
  };
}

describe("buildDriverBrief — board grouping", () => {
  it("groups tasks by status in lifecycle order and skips archived ones", () => {
    const brief = buildDriverBrief(
      baseInput({
        tasks: [
          taskInput({ id: "0002", status: "review", title: "Second" }),
          taskInput({ id: "0001", status: "active", title: "First" }),
          taskInput({ id: "0003", status: "active", title: "Third" }),
          taskInput({ id: "0004", status: "done", title: "Archived", isArchived: true }),
        ],
      }),
    );
    expect(brief.tasksByStatus.map((g) => g.status)).toEqual(["active", "review"]);
    expect(brief.tasksByStatus[0]!.count).toBe(2);
    expect(brief.tasksByStatus[0]!.tasks.map((t) => t.id)).toEqual(["0001", "0003"]);
    // Archived task is never counted anywhere.
    expect(brief.tasksByStatus.flatMap((g) => g.tasks).some((t) => t.id === "0004")).toBe(false);
  });

  it("carries a human cause per task", () => {
    expect(taskCause(taskInput({ id: "1", status: "active" }))).toBe("In progress");
    expect(taskCause(taskInput({ id: "2", status: "review" }))).toBe("Awaiting sign-off");
    expect(
      taskCause(
        taskInput({ id: "3", needsInput: true, needsInputReason: "check-failed-after-retries" }),
      ),
    ).toContain("check failed after retries");
    expect(taskCause(taskInput({ id: "4", needsMerge: true, status: "review" }))).toBe(
      "Branch has drifted from main",
    );
    // A done task's historical needs-input flag is not a live cause (#1351).
    expect(
      taskCause(
        taskInput({ id: "5", status: "done", needsInput: true, needsInputReason: "dev-error" }),
      ),
    ).toBeNull();
  });

  it("omits stale needsInputReason from tasksByStatus entries for finished work (#1351)", () => {
    const brief = buildDriverBrief(
      baseInput({
        tasks: [
          taskInput({
            id: "0151",
            status: "done",
            needsInput: true,
            needsInputReason: "dev-error",
          }),
          taskInput({
            id: "0200",
            status: "active",
            needsInput: true,
            needsInputReason: "check-failed-after-retries",
          }),
        ],
      }),
    );
    const doneEntry = brief.tasksByStatus
      .find((g) => g.status === "done")
      ?.tasks.find((t) => t.id === "0151");
    expect(doneEntry?.cause).toBeNull();
    expect(doneEntry?.needsInputReason).toBeUndefined();

    const activeEntry = brief.tasksByStatus
      .find((g) => g.status === "active")
      ?.tasks.find((t) => t.id === "0200");
    expect(activeEntry?.needsInputReason).toBe("check-failed-after-retries");

    const serialized = JSON.parse(JSON.stringify(brief)) as typeof brief;
    const serializedDone = serialized.tasksByStatus
      .flatMap((g) => g.tasks)
      .find((t) => t.id === "0151");
    expect(serializedDone?.needsInputReason).toBeUndefined();
    expect(JSON.stringify(serializedDone)).not.toContain("dev-error");
  });
});

describe("recommendActions", () => {
  it("does not treat a heartbeating check as a stalled engineer", () => {
    const now = Date.parse("2026-11-05T00:00:00Z");
    const stalled = runningAgentIsStalled(
      true,
      [{ running: true, lastProgressAt: new Date(now).toISOString() }],
      now,
    );
    expect(stalled).toBe(false);
    const actions = recommendActions(
      baseInput({
        runningAgents: [
          {
            taskId: "1031",
            role: "engineer",
            pid: 1,
            startedAt: "x",
            stalled,
            lastOutputAt: null,
          },
        ],
      }),
    );
    expect(actions.some((a) => a.title.startsWith("Restart the stuck engineer"))).toBe(false);
  });

  it("still flags silence when no check is running or the heartbeat is stale", () => {
    const now = Date.parse("2026-11-05T00:00:00Z");
    expect(runningAgentIsStalled(true, undefined, now)).toBe(true);
    expect(
      runningAgentIsStalled(
        true,
        [{ running: false, lastProgressAt: new Date(now).toISOString() }],
        now,
      ),
    ).toBe(true);
    expect(
      runningAgentIsStalled(
        true,
        [{ running: true, lastProgressAt: new Date(now - DEFAULT_CHECK_STALL_MS).toISOString() }],
        now,
      ),
    ).toBe(true);
    const actions = recommendActions(
      baseInput({
        runningAgents: [
          {
            taskId: "1035",
            role: "engineer",
            pid: 1,
            startedAt: "x",
            stalled: true,
            lastOutputAt: null,
          },
        ],
      }),
    );
    expect(actions[0]?.title).toBe("Restart the stuck engineer on #1035");
  });

  it("puts stalled-run recovery first and marks it CTO-owned", () => {
    const actions = recommendActions(
      baseInput({
        runningAgents: [
          {
            taskId: "0010",
            role: "engineer",
            pid: 1,
            startedAt: "x",
            stalled: true,
            lastOutputAt: null,
          },
        ],
      }),
    );
    expect(actions[0]!.id).toBe("restart-stalled:0010");
    expect(actions[0]!.owner).toBe("cto");
  });

  it("routes a needs-input task to a human and a clean review to the CTO when policy is on", () => {
    const actions = recommendActions(
      baseInput({
        tasks: [
          taskInput({
            id: "0020",
            status: "active",
            needsInput: true,
            needsInputReason: "dev-error",
          }),
          taskInput({ id: "0021", status: "review" }),
        ],
        approvalEnabled: true,
      }),
    );
    const handoff = actions.find((a) => a.id === "handoff-failed:0020");
    const approve = actions.find((a) => a.id === "approve:0021");
    expect(handoff?.owner).toBe("human");
    expect(approve?.owner).toBe("cto");
  });

  it("never flags a needs-input task that is already done or archived", () => {
    const actions = recommendActions(
      baseInput({
        tasks: [
          taskInput({
            id: "0100",
            status: "done",
            needsInput: true,
            needsInputReason: "dev-error",
          }),
          taskInput({ id: "0101", status: "active", needsInput: true, isArchived: true }),
        ],
      }),
    );
    expect(actions.some((a) => a.id.startsWith("handoff-failed:"))).toBe(false);
  });

  it("does not flag human-assigned, held, or unstarted needs-input tasks", () => {
    const actions = recommendActions(
      baseInput({
        tasks: [
          taskInput({ id: "0110", status: "active", needsInput: true, assignee: "human" }),
          taskInput({ id: "0111", status: "active", needsInput: true, isHeld: true }),
          taskInput({ id: "0112", status: "inbox", needsInput: true }),
          taskInput({ id: "0113", status: "ready", needsInput: true }),
        ],
      }),
    );
    expect(actions.some((a) => a.id.startsWith("handoff-failed:"))).toBe(false);
  });

  it("still flags a needs-input task whose engineer is waiting during active or review work", () => {
    const actions = recommendActions(
      baseInput({
        tasks: [
          taskInput({
            id: "0120",
            status: "active",
            needsInput: true,
            needsInputReason: "dev-error",
          }),
          taskInput({
            id: "0121",
            status: "review",
            needsInput: true,
            needsInputReason: "review-failed",
          }),
        ],
      }),
    );
    expect(actions.filter((a) => a.id.startsWith("handoff-failed:")).map((a) => a.taskId)).toEqual([
      "0120",
      "0121",
    ]);
  });

  it("flags an active needs-input task once its hold has expired", () => {
    const actions = recommendActions(
      baseInput({
        tasks: [
          taskInput({
            id: "0130",
            status: "active",
            needsInput: true,
            isHeld: true,
            holdUntil: "2000-01-01T00:00:00Z",
          }),
        ],
      }),
    );
    expect(actions.some((a) => a.id === "handoff-failed:0130")).toBe(true);
  });

  it("asks a human to approve when auto-approval is off", () => {
    const actions = recommendActions(
      baseInput({
        tasks: [taskInput({ id: "0021", status: "review" })],
        approvalEnabled: false,
      }),
    );
    expect(actions.find((a) => a.id === "approve:0021")?.owner).toBe("human");
  });

  it("flags a failed close-out for retry and recent hung runs for a human", () => {
    const actions = recommendActions(
      baseInput({
        tasks: [taskInput({ id: "0030", status: "review" })],
        closeOutJobs: [
          {
            taskId: "0030",
            title: "Broken",
            phase: "failed",
            enqueuedAt: null,
            queuePosition: -1,
            reason: "check failed: tests red",
            failedAt: "2026-10-07T10:00:00Z",
          },
        ],
        recentRuns: { total: 10, hung: 1, failed: 2 },
      }),
    );
    expect(actions.find((a) => a.id === "retry-close-out:0030")?.owner).toBe("cto");
    expect(actions.find((a) => a.id === "hosts:recent-hung")?.owner).toBe("human");
  });

  it.each([
    ["done", "done", false, [], false],
    ["archived", "review", true, [], false],
    [
      "later success",
      "review",
      false,
      [{ taskId: "0030", outcome: "succeeded", at: "2026-10-07T11:00:00Z", reason: "" }],
      false,
    ],
    [
      "earlier success",
      "review",
      false,
      [{ taskId: "0030", outcome: "succeeded", at: "2026-10-07T09:00:00Z", reason: "" }],
      true,
    ],
    ["review failure", "review", false, [], true],
  ] as const)(
    "handles a failed close-out with %s",
    (_label, status, isArchived, outcomes, expected) => {
      const actions = recommendActions(
        baseInput({
          tasks: [taskInput({ id: "0030", status, isArchived })],
          closeOutJobs: [
            {
              taskId: "0030",
              title: "Task",
              phase: "failed",
              enqueuedAt: null,
              queuePosition: -1,
              reason: null,
              failedAt: "2026-10-07T10:00:00Z",
            },
          ],
          closeOutOutcomes: [...outcomes],
        }),
      );
      expect(actions.some((a) => a.id === "retry-close-out:0030")).toBe(expected);
    },
  );

  it.each([
    ["null failedAt", null, "2026-10-07T09:00:00Z", true],
    ["null failedAt", null, "2026-10-07T11:00:00Z", false],
    ["invalid failedAt", "not-a-timestamp", "2026-10-07T09:00:00Z", true],
    ["invalid failedAt", "not-a-timestamp", "2026-10-07T11:00:00Z", false],
    ["no anchor times", null, "2026-10-07T11:00:00Z", true],
  ] as const)(
    "orders outcomes against enqueue when failedAt is unknown (%s, success %s)",
    (_label, failedAt, successAt, expectRetry) => {
      const actions = recommendActions(
        baseInput({
          tasks: [taskInput({ id: "0030", status: "review" })],
          closeOutJobs: [
            {
              taskId: "0030",
              title: "Task",
              phase: "failed",
              enqueuedAt: _label === "no anchor times" ? null : "2026-10-07T10:00:00Z",
              queuePosition: -1,
              reason: null,
              failedAt,
            },
          ],
          closeOutOutcomes: [{ taskId: "0030", outcome: "succeeded", at: successAt, reason: "" }],
        }),
      );
      expect(actions.some((a) => a.id === "retry-close-out:0030")).toBe(expectRetry);
    },
  );

  it("says the board is clear when nothing is waiting", () => {
    const actions = recommendActions(baseInput());
    expect(actions).toHaveLength(1);
    expect(actions[0]!.id).toBe("clear");
  });
});

describe("buildDriverBrief — close-out split", () => {
  it("splits queued jobs from failed ones", () => {
    const brief = buildDriverBrief(
      baseInput({
        tasks: [taskInput({ id: "0041", status: "review" })],
        closeOutJobs: [
          {
            taskId: "0040",
            title: "Queued one",
            phase: "validating",
            enqueuedAt: "2026-10-07T09:00:00Z",
            queuePosition: 0,
            reason: null,
            failedAt: null,
          },
          {
            taskId: "0041",
            title: "Failed one",
            phase: "failed",
            enqueuedAt: "2026-10-07T08:00:00Z",
            queuePosition: -1,
            reason: "conflict",
            failedAt: "2026-10-07T08:05:00Z",
          },
        ],
      }),
    );
    expect(brief.queuedCloseOuts.map((j) => j.taskId)).toEqual(["0040"]);
    expect(brief.failedCloseOuts.map((j) => j.taskId)).toEqual(["0041"]);
  });
});

describe("buildDriverBrief — blocked validations (#0897)", () => {
  it("names the blocking job for a validation waiting more than two minutes", () => {
    const validator = {
      queueStatus: () => [
        {
          taskId: "0900",
          kind: "handoff",
          host: "bee",
          position: 2,
          ahead: 1,
          since: "2026-10-21T12:30:00Z",
          waitedMs: BLOCKED_VALIDATION_THRESHOLD_MS + 60_000,
          blockers: [
            {
              taskId: "0892",
              kind: "close-out",
              host: "bee",
              startedAt: "2026-10-21T12:24:00Z",
              elapsedMs: 6 * 60_000,
            },
            {
              taskId: "0893",
              kind: "review",
              host: "mini",
              startedAt: "2026-10-21T12:35:00Z",
              elapsedMs: 2 * 60_000,
            },
          ],
        },
        {
          taskId: "0901",
          kind: "shot",
          host: "mini",
          position: 1,
          ahead: 0,
          since: "2026-10-21T12:39:00Z",
          waitedMs: 30_000,
          blockers: [],
        },
      ],
    } as unknown as RemoteValidator;

    const blocked = collectBlockedValidations(validator);
    expect(blocked).toHaveLength(1);
    // Longest-held slot wins, not the first entry in the array.
    expect(blocked[0]).toMatchObject({
      taskId: "0900",
      kind: "handoff",
      host: "bee",
      position: 2,
      blocking: { taskId: "0892", kind: "close-out", host: "bee", elapsedMs: 6 * 60_000 },
    });
    expect(blocked[0]?.blockers).toHaveLength(2);

    // The pure builder carries it through to the --json payload.
    const brief = buildDriverBrief(baseInput({ blockedValidations: blocked }));
    expect(brief.blockedValidations).toEqual(blocked);
  });
});

describe("buildDriverBrief — merged since tag + config changes", () => {
  it("passes through merged commits and config-change keys", () => {
    const brief = buildDriverBrief(
      baseInput({
        mergedSinceTag: [
          {
            taskId: "0050",
            sha: "abc1234",
            shortSha: "abc1234",
            subject: "feat(0050): ship",
            paths: ["src/x.ts"],
          },
        ],
        configChanges: {
          baseline: "v1.2.0",
          changes: [
            {
              sha: "def5678",
              shortSha: "def5678",
              subject: "chore(config): update repoos.toml",
              date: "2026-10-06T00:00:00Z",
            },
          ],
          changedKeys: ["approval.enabled", "cto.actions"],
        },
      }),
    );
    expect(brief.sinceTag).toBe("v1.2.0");
    expect(brief.mergedSinceTag[0]!.taskId).toBe("0050");
    expect(brief.configChanges.changedKeys).toContain("approval.enabled");
  });
});

describe("extractDriverRules", () => {
  const agents = [
    "# AGENTS.md",
    "",
    "## Who this file is for",
    "Intro text that is not a rule.",
    "- **RepoOS task-runner agents** — spawned by the server. Never move your own task out of active.",
    "  This continues on a wrapped line.",
    "",
    "## Operating loop (managed task-runner agents)",
    "1. A numbered step is not a bullet rule.",
    "- Run `repoos check` once before handoff.",
    "",
    "## Unrelated section",
    "- This bullet must not surface.",
  ].join("\n");

  it("pulls bullets from driver-relevant sections only, keeping wrapped lines", () => {
    const rules = extractDriverRules(agents);
    const texts = rules.map((r) => r.text);
    expect(texts.some((t) => t.includes("Never move your own task out of active"))).toBe(true);
    expect(texts.some((t) => t.includes("continues on a wrapped line"))).toBe(true);
    expect(texts.some((t) => t.includes("Run `repoos check` once before handoff"))).toBe(true);
    expect(texts.some((t) => t.includes("must not surface"))).toBe(false);
  });

  it("returns nothing for an empty document", () => {
    expect(extractDriverRules("")).toEqual([]);
  });

  it("surfaces the pressureGuard start-gate rule from Rules (#0940)", () => {
    const rules = extractDriverRules(
      [
        "## Rules",
        "- **Resource pressure: use RepoOS's `pressureGuard`** — never self-chosen swap floors.",
      ].join("\n"),
    );
    expect(rules.some((r) => r.text.includes("pressureGuard"))).toBe(true);
  });
});

describe("flattenConfig + diffConfigKeys", () => {
  it("flattens nested config to dotted keys and reports changed keys", () => {
    const baseline = flattenConfig({ approval: { enabled: false }, cto: { actions: ["a"] } });
    const live = flattenConfig({ approval: { enabled: true }, cto: { actions: ["a", "b"] } });
    expect(baseline["approval.enabled"]).toBe("false");
    const changed = diffConfigKeys(baseline, live);
    expect(changed).toEqual(["approval.enabled", "cto.actions"]);
  });

  it("treats a key present on only one side as changed", () => {
    expect(diffConfigKeys({ a: "1" }, { a: "1", b: "2" })).toEqual(["b"]);
  });
});

describe("pressured runner hosts (#0901)", () => {
  const host = (over: Partial<DriverBriefInput["hosts"][number]>) =>
    ({
      host: "thinkpad",
      healthy: true,
      probed: true,
      inFlight: 0,
      queued: 0,
      maxConcurrent: 1,
      detail: null,
      hungRuns: [],
      loadAverage: null,
      pressureState: "healthy" as const,
      ...over,
    }) satisfies DriverBriefInput["hosts"][number];

  it("lists pressured hosts with the reason, fix and re-check command in --json", () => {
    const brief = buildDriverBrief(
      baseInput({
        hosts: [
          host({
            pressureState: "pressured",
            pressureReason: "swap is nearly full (3.0 GB of 4.0 GB swap, 75%)",
            pressureFix: "run `sudo swapoff -a && sudo swapon -a` on the runner",
            pressureRecheck: "repoos runners --probe",
            swapUsedRatio: 0.75,
            availableMemRatio: 0.03,
          }),
          host({ host: "mini" }),
        ],
      }),
    );
    expect(brief.pressuredHosts).toEqual([
      {
        host: "thinkpad",
        reason: "swap is nearly full (3.0 GB of 4.0 GB swap, 75%)",
        fix: "run `sudo swapoff -a && sudo swapon -a` on the runner",
        recheckCommand: "repoos runners --probe",
        swapUsedRatio: 0.75,
        availableMemRatio: 0.03,
      },
    ]);
  });

  it("recommends the human fix for a pressured runner", () => {
    const actions = recommendActions(
      baseInput({
        hosts: [
          host({
            pressureState: "pressured",
            pressureReason: "swap is nearly full",
            pressureFix: "run `sudo swapoff -a && sudo swapon -a`",
            pressureRecheck: "repoos runners --probe",
          }),
        ],
      }),
    );
    const action = actions.find((a) => a.id === "runner-pressure:thinkpad");
    expect(action).toMatchObject({ owner: "human", taskId: null });
    expect(action!.detail).toContain("swapoff -a");
    expect(action!.detail).toContain("repoos runners --probe");
  });
});

describe("buildDriverBrief — held tasks (#0960)", () => {
  it("surfaces held (non-archived, unexpired) tasks with their reason", () => {
    const brief = buildDriverBrief(
      baseInput({
        tasks: [
          taskInput({ id: "0001", status: "active", isHeld: true, holdReason: "design sign-off" }),
          taskInput({
            id: "0002",
            status: "ready",
            isHeld: true,
            holdUntil: "2000-01-01T00:00:00Z",
          }),
          taskInput({ id: "0003", status: "active", isHeld: true, isArchived: true }),
          taskInput({ id: "0004", status: "active" }),
          taskInput({ id: "0007", status: "done", isHeld: true }),
        ],
      }),
    );
    expect(brief.heldTasks.map((t) => t.id)).toEqual(["0001"]);
    expect(brief.heldTasks[0]).toMatchObject({
      id: "0001",
      reason: "design sign-off",
    });
  });

  it("surfaces a task held only by a `hold` tag (no reason/until metadata)", () => {
    // #0960 bug: a `hold` tag is an equivalent spelling of the hold flag. The
    // collector passes `isHeld: taskIsHeld(t)` (tag-aware), so a tag-held task
    // must appear here with a null reason — not be invisible.
    const brief = buildDriverBrief(
      baseInput({
        tasks: [
          taskInput({ id: "0005", status: "ready", isHeld: true }),
          taskInput({ id: "0006", status: "active" }),
        ],
      }),
    );
    expect(brief.heldTasks.map((t) => t.id)).toEqual(["0005"]);
    expect(brief.heldTasks[0]).toMatchObject({ id: "0005", reason: null, until: null });
  });
});

describe("driver wake-up state", () => {
  it.each([
    ["active failed", "review", false, "failed", "2026-10-07T08:05:00Z", true],
    ["done", "done", false, "failed", "2026-10-07T08:05:00Z", false],
    ["archived", "review", true, "failed", "2026-10-07T08:05:00Z", false],
    ["later success", "review", false, "succeeded", "2026-10-07T09:00:00Z", false],
    ["older success", "review", false, "succeeded", "2026-10-07T08:00:00Z", true],
    ["timeout", "review", false, "timedOut", "2026-10-07T08:05:00Z", true],
  ] as const)("filters %s close-out", (_label, status, isArchived, outcome, at, expected) => {
    const brief = buildDriverBrief(
      baseInput({
        tasks: [taskInput({ id: "1", status, isArchived })],
        closeOutJobs: [
          {
            taskId: "1",
            title: "x",
            phase: "failed",
            enqueuedAt: null,
            queuePosition: -1,
            reason: "failed",
            failedAt: "2026-10-07T08:05:00Z",
          },
        ],
        closeOutOutcomes: [{ taskId: "1", outcome, at, reason: "" }],
      }),
    );
    expect(brief.failedCloseOuts.length > 0).toBe(expected);
    expect(brief.recommendations.some((r) => r.id === "retry-close-out:1")).toBe(expected);
  });
  it("reports only the latest crashed engineer in the current active episode", () => {
    const failed = {
      sessionType: "engineer",
      status: "errored",
      sessionId: "crashed-session",
      endedAt: "2026-10-07T10:00:00Z",
      errorReason: "process crashed",
    };
    expect(latestEngineerCrash([failed], Date.parse("2026-10-07T09:00:00Z"))).toEqual({
      reason: "process crashed",
      occurrence: "crashed-session",
    });
    expect(
      latestEngineerCrash(
        [failed, { ...failed, sessionId: "retried-session", endedAt: "2026-10-07T10:01:00Z" }],
        null,
      ),
    ).toEqual({ reason: "process crashed", occurrence: "retried-session" });
    expect(latestEngineerCrash([failed], Date.parse("2026-10-07T11:00:00Z"))).toBeNull();
    expect(
      latestEngineerCrash(
        [failed, { ...failed, status: "finished", endedAt: "2026-10-07T11:00:00Z" }],
        null,
      ),
    ).toBeNull();
    expect(latestEngineerCrash([{ ...failed, sessionType: "reviewer" }], null)).toBeNull();
  });
});

describe("buildDriverBrief — needs-input questions", () => {
  it("uses blocking questions as the detail when no detail is set", () => {
    const brief = buildDriverBrief(
      baseInput({
        tasks: [
          taskInput({ id: "7", needsInput: true, questions: ["Which API?", "Keep old flag?"] }),
        ],
      }),
    );
    const t = brief.tasksByStatus.flatMap((g) => g.tasks).find((x) => x.id === "7");
    expect(t?.needsInputDetail).toBe("Which API? / Keep old flag?");
  });
});
