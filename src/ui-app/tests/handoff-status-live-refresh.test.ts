/**
 * #1338: the review card must follow server handoff state without a reload.
 * A terminal handoff SSE step or a finished check re-reads handoff-status, so a
 * stale `running` snapshot cannot linger next to a newer server state.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { useRepoStore } from "../src/stores/repo";

function json(data: unknown) {
  return { ok: true, status: 200, json: async () => data } as Response;
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => setActivePinia(createPinia()));
afterEach(() => vi.unstubAllGlobals());

describe("handoff status follows live events (#1338)", () => {
  it.each(["done", "failed", "superseded", "deferred"])(
    "re-reads handoff status on handoff:%s",
    async (stage) => {
      const fetchMock = vi.fn(async (_url: string) =>
        json({ state: "superseded", step: null, updatedAt: null, attempt: 1 }),
      );
      vi.stubGlobal("fetch", fetchMock);
      const repo = useRepoStore();
      repo.handoffStatuses["1322"] = {
        state: "running",
        step: "check",
        updatedAt: null,
        attempt: 1,
        progress: null,
        machine: null,
      };

      repo.applyEvent({
        type: "task.progress",
        id: "1322",
        step: `handoff:${stage}`,
        at: "2026-12-10T00:00:00Z",
      } as never);
      await flush();

      expect(fetchMock.mock.calls.map((c) => String(c[0]))).toContain(
        "/api/tasks/1322/handoff-status",
      );
      expect(repo.handoffStatuses["1322"]?.state).toBe("superseded");
    },
  );

  it("re-reads handoff status when a check finishes", async () => {
    const fetchMock = vi.fn(async () =>
      json({ state: "passed", step: null, updatedAt: null, attempt: 1 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const repo = useRepoStore();

    repo.applyEvent({
      type: "task-check.done",
      taskId: "1322",
      checkId: "c1",
      at: "2026-12-10T00:00:00Z",
      durationMs: 1,
      code: 0,
      passed: true,
    } as never);
    await flush();

    expect(repo.handoffStatuses["1322"]?.state).toBe("passed");
  });
});
