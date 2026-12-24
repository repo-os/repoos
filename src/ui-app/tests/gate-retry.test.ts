/**
 * 0216 — the close-out gate retries once before failing, and classifies the
 * failure it ends up reporting.
 *
 * A false gate failure is expensive: the branch is green but the task strands
 * in review, and the reason alone cannot tell the user whether their code broke
 * or the machine was busy. The retry supplies that signal — a real defect
 * reproduces with the same reason, contention lands somewhere else.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execSync } from "node:child_process";
import { loadConfig } from "../../core/config.js";
import { createJobCoordinator } from "../../server/integration-job.js";
import {
  CloseOutOrchestrator,
  repeatedGateFailureSignature,
  tailLine,
} from "../../server/integration-orchestrator.js";

describe("close-out gate retry (0216)", () => {
  it("recognizes a repeated gate failure across the first attempt's explanatory suffix", () => {
    const raw = "repoos check failed: check-secrets:check";
    const first = `${raw} — reproduced identically on retry, so this is a real failure in the branch, not machine load`;
    expect(repeatedGateFailureSignature(first)).toBe(repeatedGateFailureSignature(raw));
    expect(repeatedGateFailureSignature("repoos check failed: check-format:check")).not.toBe(
      repeatedGateFailureSignature(raw),
    );
  });
  it("normalizes real check output and leaves environment retry advice out of gate identity", () => {
    const first =
      "repoos check failed: Results:\n  ✗ check-secrets — secret scan rejected\nFull check output: .repoos/logs/checks/one.log";
    const second =
      "repoos check failed: Results:\n  ✗ check-secrets — secret scan rejected\nFull check output: .repoos/logs/checks/two.log";
    expect(repeatedGateFailureSignature(first)).toBe(repeatedGateFailureSignature(second));
    expect(
      repeatedGateFailureSignature(
        `${second} — this looks like a stale or incomplete dependency install in the primary checkout, not a regression in the branch. Refresh the install in main and retry Move to done.`,
      ),
    ).toBe(repeatedGateFailureSignature(second));
  });
  it("uses failed check names when the failure detail changes between attempts", () => {
    const first =
      "repoos check failed: Results:\n  ✗ check-secrets — secret scan rejected value A\nFull check output: .repoos/logs/checks/one.log";
    const second =
      "repoos check failed: Results:\n  ✗ check-secrets — secret scan rejected value B\nFull check output: .repoos/logs/checks/two.log";
    expect(repeatedGateFailureSignature(first)).toBe(repeatedGateFailureSignature(second));
  });
  let repo: string;

  beforeEach(() => {
    repo = join(tmpdir(), `repoos-gate-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`);
    mkdirSync(repo, { recursive: true });
    const git = `git -C ${repo}`;
    execSync(`${git} init`, { stdio: "ignore" });
    execSync(`${git} config user.email "t@e.com"`, { stdio: "ignore" });
    execSync(`${git} config user.name "T"`, { stdio: "ignore" });
    writeFileSync(join(repo, "README.md"), "# t\n");
    execSync(`${git} add README.md`, { stdio: "ignore" });
    execSync(`${git} commit -m init`, { stdio: "ignore" });
  });

  afterEach(() => {
    try {
      rmSync(repo, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  });

  it("stores ANSI-free, whole-line command diagnostics", () => {
    const reason = tailLine(
      "noise\n\u001b[31m+ Received\u001b[39m\n\u001b[32m- 1\u001b[39m\n\u001b[31m+ 2\u001b[39m\n",
      "\u001b[36m ❯ tests/handoff.test.ts:221:73\u001b[39m\nerror: script failed\n",
    );

    expect(reason).toContain("+ Received");
    expect(reason).toContain("tests/handoff.test.ts:221:73");
    expect(reason).not.toContain("\u001b[");
  });

  /** An orchestrator whose sync/validate/publish steps are stubbed. */
  function orchestrator(
    validateResults: {
      ok: boolean;
      reason?: string;
      candidateSha?: string;
      retryable?: boolean;
      resynced?: boolean;
      failedChecks?: string[];
    }[],
  ) {
    const coordinator = createJobCoordinator(repo);
    coordinator.enqueue({ id: "0001", branch: "feat/x" } as never);
    coordinator.updateJob("0001", { phase: "validating" });
    const orch = new CloseOutOrchestrator({ root: repo } as never, coordinator);
    const calls: number[] = [];
    // Private methods; shadowed on the instance so the phase machine is exercised.
    (orch as never as Record<string, unknown>).validateCandidate = async () => {
      calls.push(1);
      return validateResults[calls.length - 1] ?? { ok: false, reason: "exhausted" };
    };
    (orch as never as Record<string, unknown>).publishCandidate = async () => ({ ok: true });
    (orch as never as Record<string, unknown>).cleanupCandidate = async () => undefined;
    return { orch, coordinator, calls };
  }

  it("retries once, so a single transient failure does not fail the job", async () => {
    const { orch, coordinator, calls } = orchestrator([
      { ok: false, reason: "check failed: waitFor timed out" },
      { ok: true, candidateSha: "abc123" },
    ]);
    await orch.processNext();
    expect(calls).toHaveLength(2);
    expect(coordinator.getJob("0001")?.phase).not.toBe("failed");
  });

  it("flags the task once the same gate fails in two close-outs, despite retry markers", async () => {
    const taskFile = join(repo, "work", "0001-t.md");
    mkdirSync(join(repo, "work"), { recursive: true });
    writeFileSync(taskFile, '---\nid: "0001"\ntitle: T\nstatus: review\n---\n\n## Activity\n');
    const coordinator = createJobCoordinator(repo);
    const failure = "repoos check failed: Results:\n  ✗ check-secrets — rejected";
    const closeOut = async () => {
      coordinator.enqueue({ id: "0001", branch: "feat/x", status: "review" } as never);
      coordinator.updateJob("0001", { phase: "validating" });
      const orch = new CloseOutOrchestrator(loadConfig(repo), coordinator);
      (orch as never as Record<string, unknown>).validateCandidate = async () => ({
        ok: false,
        reason: failure,
      });
      (orch as never as Record<string, unknown>).cleanupCandidate = async () => undefined;
      await orch.processNext();
    };

    await closeOut();
    expect(coordinator.getJob("0001")?.phase).toBe("failed");
    expect(readFileSync(taskFile, "utf8")).not.toContain("needs_input");

    await closeOut();
    expect(readFileSync(taskFile, "utf8")).toContain(
      "needs_input_reason: closeout-repeated-gate-failure",
    );
  });

  it("clears an earlier failure when validation passes before publish fails", async () => {
    const failure = "check failed: check-secrets rejected";
    const { orch, coordinator } = orchestrator([{ ok: true, candidateSha: "abc" }]);
    coordinator.updateJob("0001", { gateFailure: repeatedGateFailureSignature(failure) });
    (orch as never as Record<string, unknown>).publishCandidate = async () => ({
      ok: false,
      reason: "publish failed",
    });
    await orch.processNext();
    expect(coordinator.getJob("0001")?.gateFailure).toBeUndefined();
    expect(coordinator.getJob("0001")?.phase).toBe("failed");
  });

  it.each([
    ["dependency install failed", "check failed: check-secrets rejected", true],
    ["check failed: check-secrets rejected", "dependency install failed", false],
  ])(
    "classifies the final attempt independently of the first: %s / %s",
    async (first, second, storesGate) => {
      const { orch, coordinator } = orchestrator([
        { ok: false, reason: first },
        { ok: false, reason: second },
      ]);
      await orch.processNext();
      expect(Boolean(coordinator.getJob("0001")?.gateFailure)).toBe(storesGate);
    },
  );

  it("does not flag a task after its failed job has been superseded or its status changed", async () => {
    const taskFile = join(repo, "work", "0001-t.md");
    mkdirSync(join(repo, "work"), { recursive: true });
    const task = (status: string) =>
      `---\nid: "0001"\ntitle: T\nstatus: ${status}\n---\n\n## Activity\n`;
    writeFileSync(taskFile, task("review"));
    const { orch, coordinator } = orchestrator([]);
    const signature = "check failed: broken";
    const failed = coordinator.updateJob("0001", { phase: "failed", gateFailure: signature })!;
    const flag = (
      orch as never as {
        flagRepeatedGate: (
          id: string,
          reason: string,
          attempt: number | undefined,
          sig: string,
        ) => Promise<void>;
      }
    ).flagRepeatedGate.bind(orch);
    await flag("0001", signature, (failed.attempt ?? 0) + 1, signature);
    expect(readFileSync(taskFile, "utf8")).not.toContain("needs_input");
    writeFileSync(taskFile, task("done"));
    await flag("0001", signature, failed.attempt, signature);
    expect(readFileSync(taskFile, "utf8")).not.toContain("needs_input");
  });

  it("does not retry when the gate passes first time", async () => {
    const { orch, calls } = orchestrator([{ ok: true, candidateSha: "abc123" }]);
    await orch.processNext();
    expect(calls).toHaveLength(1);
  });

  it("calls an identically-reproducing failure a real one", async () => {
    const same = "check failed: TypeError: Cannot read properties of undefined";
    const { orch, coordinator } = orchestrator([
      { ok: false, reason: same },
      { ok: false, reason: same },
    ]);
    const res = await orch.processNext();
    expect(res.ok).toBe(false);
    const reason = coordinator.getJob("0001")?.reason ?? "";
    expect(reason).toContain("reproduced identically on retry");
    expect(reason).toContain("real failure");
    expect(reason).not.toContain("first attempt failed differently");
  });

  it("flags two different failures as infrastructure, not a regression", async () => {
    const { orch, coordinator } = orchestrator([
      { ok: false, reason: "check failed: watcher.test.ts timed out" },
      { ok: false, reason: "check failed: repo-store.test.ts localStorage" },
    ]);
    const res = await orch.processNext();
    expect(res.ok).toBe(false);
    const reason = coordinator.getJob("0001")?.reason ?? "";
    expect(reason).toContain("first attempt failed differently");
    expect(reason).toContain("machine load");
    expect(reason).not.toContain("reproduced identically");
  });

  it("calls a deterministic failing check a real failure despite per-attempt log paths (#0428)", async () => {
    // The durable log path differs every attempt, so comparing the raw reason
    // strings would wrongly call this "two unrelated failures". The failed
    // CHECK LIST is the signal: identical both times = a real defect.
    const { orch, coordinator } = orchestrator([
      {
        ok: false,
        failedChecks: ["check-fmt:check"],
        reason:
          "check failed: Results:\n  ✗ check-fmt:check\nFull check output: .repoos/logs/integration/0428-1.log",
      },
      {
        ok: false,
        failedChecks: ["check-fmt:check"],
        reason:
          "check failed: Results:\n  ✗ check-fmt:check\nFull check output: .repoos/logs/integration/0428-2.log",
      },
    ]);
    const res = await orch.processNext();
    expect(res.ok).toBe(false);
    const reason = coordinator.getJob("0001")?.reason ?? "";
    expect(reason).toContain("reproduced identically");
    expect(reason).toContain("real failure");
    expect(reason).not.toContain("first attempt failed differently");
  });

  it("flags a genuine change of failing checks as machine load (#0428)", async () => {
    const { orch, coordinator } = orchestrator([
      {
        ok: false,
        failedChecks: ["tests"],
        reason: "check failed: watcher.test.ts timed out",
      },
      {
        ok: false,
        failedChecks: ["check-fmt:check"],
        reason: "check failed: repo-store.test.ts localStorage",
      },
    ]);
    const res = await orch.processNext();
    expect(res.ok).toBe(false);
    const reason = coordinator.getJob("0001")?.reason ?? "";
    expect(reason).toContain("machine load");
    expect(reason).not.toContain("reproduced identically");
  });

  it("does not retry a merge conflict — it is the same conflict every time", async () => {
    const { orch, coordinator, calls } = orchestrator([
      {
        ok: false,
        retryable: false,
        reason:
          "merge conflict in src/server/done.ts — resolve it in the feature branch's own worktree (merge main into the branch), then retry",
      },
    ]);
    const res = await orch.processNext();
    expect(res.ok).toBe(false);
    expect(calls).toHaveLength(1); // no second gate cycle spent proving the point
    const reason = coordinator.getJob("0001")?.reason ?? "";
    expect(reason).toContain("merge conflict");
    expect(reason).toContain("feature branch's own worktree");
    expect(reason).not.toContain("reproduced identically");
  });

  it("caps at two attempts — the gate must never loop", async () => {
    const { orch, calls } = orchestrator([
      { ok: false, reason: "a" },
      { ok: false, reason: "b" },
      { ok: false, reason: "c" },
    ]);
    await orch.processNext();
    expect(calls).toHaveLength(2);
  });

  it("treats a resync discovered on the retry as a retry, not a gate failure (#0399)", async () => {
    // The first call fails retryably (gate flake); before the second runs, main
    // advances, so the retry discovers drift and returns `resynced`. That must
    // be checked before the retry-failure classification, or the job is failed
    // with a misleading "main advanced … revalidating" reason.
    const { orch, coordinator, calls } = orchestrator([
      { ok: false, reason: "check failed: waitFor timed out" },
      {
        ok: false,
        resynced: true,
        reason: "main advanced during validation (abc → def); revalidating from the new tip",
      },
    ]);
    const res = await orch.processNext();
    expect(calls).toHaveLength(2);
    const job = coordinator.getJob("0001");
    expect(job?.phase).not.toBe("failed");
    expect(job?.reason).toBeUndefined();
    expect(res.reason).toContain("main advanced");
  });
});
