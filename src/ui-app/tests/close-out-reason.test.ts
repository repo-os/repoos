/**
 * 0215 — how the close-out failure reason is captured and recorded.
 *
 * The reason persisted on `.repoos/integration-jobs/<id>.json` used to carry
 * raw ANSI escapes and to truncate mid-word at the front (`check failed:
 * …eletion detected by…`). These tests pin the capture-side hygiene (ANSI
 * stripped, secrets redacted, whole-word truncation) and the recording of the
 * failing phase so the UI can tell a check failure from a conflict.
 */
import { describe, expect, it } from "vitest";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execSync } from "node:child_process";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { RouteContext } from "../../server/routes/types.js";
import { getIntegrationJobs } from "../../server/routes/tasks.js";
import { createJobCoordinator } from "../../server/integration-job.js";
import {
  CloseOutOrchestrator,
  formatMainShaFailureReason,
  tailLine,
} from "../../server/integration-orchestrator.js";

describe("tailLine (reason capture)", () => {
  it("includes git failure diagnostics when the default branch SHA cannot be read", () => {
    const reason = formatMainShaFailureReason("/repo", "main", {
      status: 128,
      timedOut: false,
      stderr: "fatal: bad revision 'main^{commit}'\n",
    });
    expect(reason).toContain("branch: main");
    expect(reason).toContain("root: /repo");
    expect(reason).toContain("exit status: 128");
    expect(reason).toContain("timedOut: false");
    expect(reason).toContain("fatal: bad revision");
  });

  it("strips ANSI escapes so the stored reason renders as plain text", () => {
    const out = tailLine("\u001b[31merror\u001b[0m: boom\n\u001b[1m✗\u001b[0m", "");
    expect(out).toContain("error: boom");
    expect(out).not.toContain("\u001b[");
  });

  it("keeps the tail of the output, not the head", () => {
    const noise = Array.from({ length: 30 }, (_, i) => `noise ${i}`).join("\n");
    const out = tailLine(noise + "\nError: the real cause", "");
    expect(out).toContain("Error: the real cause");
    expect(out).not.toContain("noise 0");
  });

  it("redacts credential-shaped values from the stored reason", () => {
    const out = tailLine("check failed: token=ghu_1234567890abcdef", "");
    expect(out).not.toMatch(/ghp_/);
    expect(out).toContain("***");
  });

  it("never starts the excerpt mid-word when truncating (0215 regression)", () => {
    const chunk = "deletion detected by watcher ";
    const out = tailLine(chunk.repeat(200), "");
    expect(out.startsWith("…")).toBe(true);
    // The old code sliced 800 chars straight from the front, landing mid-word
    // (`…eletion detected by…`). The first word shown must be a whole word.
    const firstWord = out.slice(1).split(" ")[0]!;
    expect(chunk.trim().split(" ")).toContain(firstWord);
    expect(out).toContain("deletion detected by watcher");
  });

  it("uses the named Vitest failure instead of a trailing assertion diff", () => {
    const output = [
      "FAIL  src/ui-app/tests/session-persistence.test.ts > agent session persistence > loads a cold session for start and preserves its earlier lines",
      "AssertionError: expected output to contain the persisted line",
      '+ { "at": "2026-08-31T03:31:34.955Z", "d": "persisted output" }',
      "❯ src/ui-app/tests/session-persistence.test.ts:161:46",
      "Test Files  1 failed",
    ].join("\n");

    const out = tailLine(output, "");

    expect(out).toContain("session persistence");
    expect(out).toContain("session-persistence.test.ts:161:46");
    expect(out).toContain("AssertionError");
    expect(out).not.toContain('"at":');
  });
});

describe("failing phase recording (0215)", () => {
  let repo: string;

  const makeRepo = (): void => {
    repo = join(tmpdir(), `repoos-phase-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`);
    mkdirSync(repo, { recursive: true });
    const git = `git -C ${repo}`;
    execSync(`${git} init`, { stdio: "ignore" });
    execSync(`${git} config user.email "t@e.com"`, { stdio: "ignore" });
    execSync(`${git} config user.name "T"`, { stdio: "ignore" });
    writeFileSync(join(repo, "README.md"), "# t\n");
    execSync(`${git} add README.md`, { stdio: "ignore" });
    execSync(`${git} commit -m init`, { stdio: "ignore" });
  };

  const cleanup = (): void => {
    try {
      rmSync(repo, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  };

  it("records the failing phase (validating) alongside the failed status", async () => {
    makeRepo();
    try {
      const coordinator = createJobCoordinator(repo);
      coordinator.enqueue({ id: "0001", branch: "feat/x" } as never);
      coordinator.updateJob("0001", { phase: "validating" });

      const orch = new CloseOutOrchestrator({ root: repo } as never, coordinator);
      // Both gate attempts fail identically → a real failure, not machine load.
      (orch as never as Record<string, unknown>).validateCandidate = async () => ({
        ok: false,
        reason: "check failed: TypeError: boom",
      });
      (orch as never as Record<string, unknown>).publishCandidate = async () => ({ ok: true });

      const res = await orch.processNext();
      expect(res.ok).toBe(false);

      const job = coordinator.getJob("0001");
      expect(job?.phase).toBe("failed");
      expect(job?.failedPhase).toBe("validating");
      expect(job?.reason).toContain("check failed: TypeError: boom");
      const failureSha = execSync(`git -C ${repo} rev-parse HEAD`, { encoding: "utf8" }).trim();
      expect(job?.failureMainSha).toBe(failureSha);
      const list = async () => {
        let body = "";
        const response = {
          writeHead() {
            return this;
          },
          end(value: string) {
            body = value;
            return this;
          },
        } as unknown as ServerResponse;
        await getIntegrationJobs(
          { config: { root: repo }, jobCoordinator: coordinator } as unknown as RouteContext,
          {} as IncomingMessage,
          response,
          {},
        );
        return JSON.parse(body).jobs[0] as { mainChangedSinceFailure: boolean };
      };
      expect((await list()).mainChangedSinceFailure).toBe(false);
      execSync(`git -C ${repo} commit --allow-empty -m advance`, { stdio: "ignore" });
      expect((await list()).mainChangedSinceFailure).toBe(true);
      coordinator.updateJob("0001", { failureMainSha: undefined });
      expect((await list()).mainChangedSinceFailure).toBe(false);
    } finally {
      cleanup();
    }
  });

  it("records the failing phase as publishing for a publish-time failure", async () => {
    makeRepo();
    try {
      const coordinator = createJobCoordinator(repo);
      coordinator.enqueue({ id: "0001", branch: "feat/x" } as never);
      coordinator.updateJob("0001", { phase: "publishing" });

      const orch = new CloseOutOrchestrator({ root: repo } as never, coordinator);
      (orch as never as Record<string, unknown>).publishCandidate = async () => ({
        ok: false,
        reason: "main has 1 uncommitted file at publish time",
      });

      const res = await orch.processNext();
      expect(res.ok).toBe(false);

      const job = coordinator.getJob("0001");
      expect(job?.phase).toBe("failed");
      expect(job?.failedPhase).toBe("publishing");
    } finally {
      cleanup();
    }
  });

  it("records the failing checks, a durable log path, and the redacted log (#0428)", () => {
    makeRepo();
    try {
      const coordinator = createJobCoordinator(repo);
      coordinator.enqueue({ id: "0001", branch: "feat/x" } as never);
      coordinator.updateJob("0001", { phase: "validating" });
      const orch = new CloseOutOrchestrator({ root: repo } as never, coordinator);

      const fmtOutput = [
        "  ── Results ──",
        "  ✔ staleness",
        "  ✗ check-fmt:check  — Formatting check failed — run `bun run fmt` to fix:",
        "Checking formatting...",
        "src/ui-app/src/style.css (12ms)",
        "  ✔ build  — skipped — formatting/lint failed, fix and rerun",
        "  1 check(s) failed.",
      ].join("\n");

      const failure = (
        orch as unknown as {
          recordCheckFailure: (
            job: { taskId: string },
            label: string,
            res: { status: number; stdout: string; stderr: string },
          ) => { ok: false; reason: string; failedChecks: string[] };
        }
      ).recordCheckFailure({ taskId: "0001" }, "check failed", {
        status: 1,
        stdout: fmtOutput,
        stderr: "token=ghu_1234567890abcdef",
      });

      expect(failure.failedChecks).toEqual(["check-fmt:check"]);
      expect(failure.reason).toContain("check-fmt:check");
      expect(failure.reason).toContain("src/ui-app/src/style.css");
      expect(failure.reason).not.toContain("ghp_");

      // The complete output lands in a durable, redacted log the job references.
      const job = coordinator.getJob("0001");
      expect(job?.logPath).toBe(join(".repoos", "logs", "integration", "0001-1.log"));
      const content = readFileSync(join(repo, job!.logPath!), "utf8");
      expect(content).toContain("src/ui-app/src/style.css");
      expect(content).not.toContain("ghp_");
    } finally {
      cleanup();
    }
  });
});
