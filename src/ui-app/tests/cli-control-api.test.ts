/**
 * Server-backed CLI commands (#0723).
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, basename, dirname } from "node:path";
import { startServer, type ServerHandle } from "../../server/server";
import { getAuthStore, resetAuthStoreInstance } from "../../core/auth-store";
import { loadConfig } from "../../core/config";
import { clearCliSession } from "../../cli/cli-session";
import { SUMMARY_PENDING_STALE_MS } from "../../core/task-summary";
import {
  cmdAgentsRunning,
  cmdApi,
  cmdConfig,
  cmdDone,
  cmdAttention,
  cmdHandoffStatus,
  cmdIntegration,
  cmdLandable,
  cmdMessage,
  cmdOverride,
  cmdPause,
  cmdPreview,
  cmdReview,
  cmdReviewAgain,
  cmdRunners,
  cmdSendBack,
  cmdStart,
  cmdStats,
  cmdSummary,
  cmdSync,
  cmdVerify,
  controlApiServerDownMessage,
  isSummaryPollTerminal,
  pollSummaryState,
  waitForReviewHandoff,
  type TaskSummaryState,
} from "../../commands/control-api";
import { RepoOsApi, nonJsonResponse } from "../../cli/repoos-api";
import { beginHandoffStatus, finishHandoffStatus } from "../../server/handoff-status";
import type { RepoOSConfig } from "../../core/types";
const tmpRoots: string[] = [];
const FIXTURE_PREFIX = "repoos-cli-api-";

interface Fixture {
  root: string;
  bin: string;
  log: string;
}

function tmpDir(): string {
  const dir = mkdtempSync(join(tmpdir(), FIXTURE_PREFIX));
  tmpRoots.push(dir);
  return dir;
}

function git(root: string, args: string[]): void {
  execFileSync("git", args, { cwd: root, stdio: "ignore" });
}

function makeFixture(liveAgent = false): Fixture {
  const root = mkdtempSync(join(tmpdir(), FIXTURE_PREFIX));
  tmpRoots.push(root);
  const bin = join(root, "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(
    join(bin, "opencode"),
    liveAgent
      ? `#!/usr/bin/env node
const fs = require("fs");
fs.appendFileSync(process.env.REPOOS_FAKEBIN_LOG, JSON.stringify({ pid: process.pid }) + "\\n");
setInterval(() => {}, 1000);
`
      : `#!/usr/bin/env node
process.exit(0);
`,
    { mode: 0o755 },
  );
  writeFileSync(
    join(bin, "repoos"),
    `#!/usr/bin/env node
process.exit(0);
`,
    { mode: 0o755 },
  );
  mkdirSync(join(root, "work"), { recursive: true });
  writeFileSync(
    join(root, "repoos.toml"),
    `[pressureGuard]
enabled = false
[[agents]]
name = "engineer"
cli = "opencode"
model = "deepseek/deepseek-v4.1-flash"
enabled = true

[[preview.targets]]
name = "default"
areas = ["general"]
command = "echo preview"
`,
  );
  git(root, ["init", "-q"]);
  git(root, ["config", "user.email", "t@example.com"]);
  git(root, ["config", "user.name", "Test"]);
  git(root, ["commit", "--allow-empty", "-m", "init"]);
  return {
    root,
    bin,
    log: join(root, "spawns.log"),
  };
}

function killSpawns(fx: Fixture): void {
  try {
    for (const line of readFileSync(fx.log, "utf8").trim().split("\n")) {
      if (!line) continue;
      const rec = JSON.parse(line) as { pid?: number };
      if (typeof rec.pid === "number") process.kill(rec.pid, "SIGKILL");
    }
  } catch {
    /* no log */
  }
  const wtDir = join(dirname(fx.root), `${basename(fx.root)}-worktrees`);
  rmSync(fx.root, { recursive: true, force: true });
  rmSync(wtDir, { recursive: true, force: true });
}

async function api(
  server: ServerHandle,
  method: string,
  path: string,
  body?: Record<string, unknown>,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`${server.url}${path}`, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return {
    status: res.status,
    body: text ? (JSON.parse(text) as Record<string, unknown>) : {},
  };
}

async function withServer(
  root: string,
  fn: (s: ServerHandle) => Promise<void>,
  opts: { auth?: boolean } = {},
): Promise<void> {
  if (opts.auth) {
    writeFileSync(
      join(root, "repoos.toml"),
      `[pressureGuard]
enabled = false
[auth]
enabled = true
bootstrapAdmin = "hello@repoos.org"

[auth.emailProvider]
type = "resend"
apiKey = "re_test"
fromAddress = "noreply@repoos.org"

[[agents]]
name = "engineer"
cli = "opencode"
model = "deepseek/deepseek-v4.1-flash"
enabled = true
`,
      "utf8",
    );
    const store = getAuthStore(root)!;
    store.upsertUser("hello@repoos.org", "admin", null);
  }
  const server = await startServer({ root, host: "127.0.0.1", port: 0 });
  try {
    await fn(server);
  } finally {
    await server.close();
  }
}

async function runJsonCmd(
  port: number,
  fn: (args: string[]) => Promise<number>,
  args: string[],
): Promise<unknown> {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const err = vi.spyOn(console, "error").mockImplementation(() => {});
  const code = await fn([...args, "--json", "--port", String(port)]);
  if (code !== 0) {
    const errText = err.mock.calls.map((c) => c.join(" ")).join("\n");
    err.mockRestore();
    log.mockRestore();
    throw new Error(`command failed (exit ${code}): ${errText}`);
  }
  err.mockRestore();
  const printed = log.mock.calls[0]?.[0];
  log.mockRestore();
  return JSON.parse(printed as string);
}

async function createReadyTask(s: ServerHandle): Promise<string> {
  const created = await api(s, "POST", "/api/tasks", {
    title: "CLI control API",
    status: "ready",
  });
  expect(created.status).toBe(201);
  return created.body.id as string;
}

function useAgentPath(fx: Fixture): void {
  const oldPath = process.env.PATH ?? "";
  process.env.PATH = `${fx.bin}:${oldPath}`;
  process.env.REPOOS_FAKEBIN_LOG = fx.log;
}

beforeAll(() => {
  /* reap handled globally in other suites */
});

afterEach(() => {
  resetAuthStoreInstance();
  vi.unstubAllEnvs();
  delete process.env.REPOOS_FAKEBIN_LOG;
  for (const r of tmpRoots) rmSync(r, { recursive: true, force: true });
  tmpRoots.length = 0;
});

describe("control API CLI", () => {
  it("reports a clear error when the server is down", async () => {
    const msg = await controlApiServerDownMessage(59999);
    expect(msg).toMatch(/Can't reach the RepoOS server/);
  });

  it("stats --json hits /api/stats/board", async () => {
    const root = tmpDir();
    await withServer(root, async (s) => {
      const port = Number(new URL(s.url).port);
      const printed = await runJsonCmd(port, cmdStats, []);
      expect(printed).toHaveProperty("ok", true);
    });
  });

  it("re-authenticates on 401 via dev backdoor without printing the code", async () => {
    const root = tmpDir();
    vi.stubEnv("REPOOS_AUTH_DEV_BACKDOOR_CODE", "test-backdoor-secret");
    vi.stubEnv("NODE_ENV", "development");
    await withServer(
      root,
      async (s) => {
        const port = Number(new URL(s.url).port);
        writeFileSync(join(root, ".repoos", "local-cli-token"), "deadbeef\n", { mode: 0o600 });
        clearCliSession(root, ".repoos");
        const log = vi.spyOn(console, "log").mockImplementation(() => {});
        const err = vi.spyOn(console, "error").mockImplementation(() => {});
        const code = await cmdStats(["--json", "--port", String(port)]);
        expect(code).toBe(0);
        const output = log.mock.calls.map((c) => c[0]).join("\n");
        expect(output).not.toContain("test-backdoor-secret");
        err.mockRestore();
        log.mockRestore();
      },
      { auth: true },
    );
  });

  it("start --json", async () => {
    const fx = makeFixture(false);
    useAgentPath(fx);
    await withServer(fx.root, async (s) => {
      const port = Number(new URL(s.url).port);
      const id = await createReadyTask(s);
      await runJsonCmd(port, cmdStart, [id]);
    });
    killSpawns(fx);
  }, 30_000);

  it("send-back --message-file runs the sequence and returns JSON", async () => {
    const fx = makeFixture(true);
    useAgentPath(fx);
    const brief = join(fx.root, "review-brief.txt");
    writeFileSync(brief, "  fix the failing check\n");
    await withServer(fx.root, async (s) => {
      const port = Number(new URL(s.url).port);
      const id = await createReadyTask(s);
      const result = await runJsonCmd(port, cmdSendBack, [id, "--message-file", brief]);
      expect(result).toMatchObject({ ok: true, moved: true, started: true, messageQueued: true });
    });
    killSpawns(fx);
  }, 30_000);

  it("pause and message --json", async () => {
    const fx = makeFixture(true);
    useAgentPath(fx);
    await withServer(fx.root, async (s) => {
      const port = Number(new URL(s.url).port);
      const id = await createReadyTask(s);
      await runJsonCmd(port, cmdStart, [id]);
      await runJsonCmd(port, cmdPause, [id]);
      await runJsonCmd(port, cmdMessage, [id, "continue"]);
    });
    killSpawns(fx);
  }, 20_000);

  it("preview --stop --json", async () => {
    const fx = makeFixture(false);
    await withServer(fx.root, async (s) => {
      const port = Number(new URL(s.url).port);
      const id = await createReadyTask(s);
      await runJsonCmd(port, cmdPreview, [id, "--stop"]);
    });
    killSpawns(fx);
  });

  it("review --json (no wait)", async () => {
    const fx = makeFixture(false);
    useAgentPath(fx);
    await withServer(fx.root, async (s) => {
      const port = Number(new URL(s.url).port);
      const id = await createReadyTask(s);
      await runJsonCmd(port, cmdStart, [id]);
      const reviewed = await runJsonCmd(port, cmdReview, [id]);
      expect(reviewed).toMatchObject({ ok: true, pendingHandoff: true });
    });
  }, 30_000);

  it("waits through a long finalization check and follows progress", async () => {
    let elapsed = 0;
    const progress: string[] = [];
    const fakeServer = {
      async requestOk(_method: string, path: string) {
        if (path.endsWith("/logs")) {
          return { logs: [{ message: "Server finalization: check" }] };
        }
        elapsed += 1;
        return { status: elapsed >= 4 ? "review" : "active", pendingHandoff: elapsed < 4 };
      },
    };
    const outcome = await waitForReviewHandoff(fakeServer, "0982", {
      timeoutMs: 15_000,
      intervalMs: 2,
      onProgress: (step) => progress.push(step),
    });
    expect(outcome.kind).toBe("success");
    expect(progress).toContain("check");
    expect(elapsed).toBeGreaterThanOrEqual(4);
  });

  it("reports the failed finalization step and reason", async () => {
    const fakeServer = {
      async requestOk(_method: string, path: string) {
        return path.endsWith("/logs")
          ? {
              logs: [
                {
                  message:
                    "✗ Server finalization stopped at check: repoos check failed: type error. The task stays active — fix the failure.",
                },
              ],
            }
          : { status: "active", pendingHandoff: false };
      },
    };
    await expect(waitForReviewHandoff(fakeServer, "0982", { timeoutMs: 100 })).resolves.toEqual({
      kind: "failure",
      step: "check",
      reason: "repoos check failed: type error",
    });
  });

  it("returns a clear timeout while finalization is still running", async () => {
    const fakeServer = {
      async requestOk(_method: string, path: string) {
        return path.endsWith("/logs")
          ? { logs: [{ message: "Server finalization: check" }] }
          : { status: "active", pendingHandoff: true };
      },
    };
    const outcome = await waitForReviewHandoff(fakeServer, "0982", { timeoutMs: 5, intervalMs: 1 });
    expect(outcome).toEqual({ kind: "timeout" });
  });

  it("override --json resolves effective engineer from server config", async () => {
    const fx = makeFixture(false);
    await withServer(fx.root, async (s) => {
      const port = Number(new URL(s.url).port);
      const id = await createReadyTask(s);
      const overridden = (await runJsonCmd(port, cmdOverride, [
        id,
        "--cli",
        "opencode",
        "--model",
        "gpt-5",
      ])) as { effective?: { cli: string; model: string } };
      expect(overridden.effective?.cli).toBe("opencode");
      expect(overridden.effective?.model).toBe("gpt-5");
    });
  });

  it("config get --json", async () => {
    const root = tmpDir();
    await withServer(root, async (s) => {
      const port = Number(new URL(s.url).port);
      const cfg = await runJsonCmd(port, cmdConfig, ["get", "agents"]);
      expect(cfg).toHaveProperty("key", "agents");
    });
  });

  it("config set accepts a numeric enum and persists it as an integer", async () => {
    const root = tmpDir();
    await withServer(root, async (s) => {
      const port = Number(new URL(s.url).port);
      await runJsonCmd(port, cmdConfig, ["set", "maxConcurrentAgents", "4"]);
      expect(loadConfig(root).maxConcurrentAgents).toBe(4);
      expect(readFileSync(join(root, "repoos.toml"), "utf8")).toContain("maxConcurrentAgents = 4");
    });
  });

  it("config set on an unknown key names the key instead of the server's generic reply", async () => {
    const root = tmpDir();
    await withServer(root, async (s) => {
      const port = Number(new URL(s.url).port);
      const err = vi.spyOn(console, "error").mockImplementation(() => {});
      const log = vi.spyOn(console, "log").mockImplementation(() => {});
      const code = await cmdConfig(["set", "bogus.key", "1", "--port", String(port)]);
      expect(code).toBe(1);
      const lines = err.mock.calls.map((c) => String(c[0])).join("\n");
      expect(lines).toContain('Unknown setting "bogus.key"');
      expect(lines).toContain("Settings");
      expect(lines).not.toContain("No valid fields to update");
      err.mockRestore();
      log.mockRestore();
    });
  });

  it("api on a non-JSON HTML reply reports the failure in plain English", async () => {
    const health = vi.spyOn(RepoOsApi.prototype, "health").mockResolvedValue(true);
    const request = vi.spyOn(RepoOsApi.prototype, "request").mockResolvedValue({
      status: 200,
      body: nonJsonResponse(
        "/api/definitely-not-a-route",
        "<!DOCTYPE html><html><body>x</body></html>",
      ),
    });
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const code = await cmdApi(["GET", "/api/definitely-not-a-route"]);
    expect(code).toBe(1);
    const lines = err.mock.calls.map((c) => String(c[0])).join("\n");
    expect(lines).toContain("/api/definitely-not-a-route");
    expect(lines).toContain("not a RepoOS API route");
    expect(lines).not.toContain("<!DOCTYPE");
    expect(log.mock.calls.length).toBe(0);
    err.mockRestore();
    log.mockRestore();
    health.mockRestore();
    request.mockRestore();
  });

  it("requestOk refuses an SPA-catch-all HTML body even with a 2xx status", async () => {
    const api = new RepoOsApi();
    const request = vi.spyOn(RepoOsApi.prototype, "request").mockResolvedValue({
      status: 200,
      body: nonJsonResponse("/api/typo", "<!DOCTYPE html><html><body>shell</body></html>"),
    });
    await expect(api.requestOk("GET", "/api/typo")).rejects.toThrow(/not a RepoOS API route/);
    request.mockRestore();
  });

  // Class: a 200 HTML body (SPA fallback on a route the running server does
  // not register) must never read as success. Fixed for cmdApi in #1228; these
  // siblings classify by HTTP status alone, so they share the guard.
  it("treats the SPA-catch-all 200 HTML body as a failure in every status-only consumer", async () => {
    const cases: Array<[string, (args: string[]) => Promise<number>]> = [
      ["review keep", (args) => cmdReview(["keep", "9999", ...args])],
      ["review followup", (args) => cmdReview(["followup", "9999", ...args])],
      ["integration list", (args) => cmdIntegration(["list", ...args])],
      ["attention list", (args) => cmdAttention(["list", ...args])],
      ["verify", (args) => cmdVerify(["9999", ...args])],
      ["done --cancel", (args) => cmdDone(["9999", "--cancel", ...args])],
    ];
    for (const [label, run] of cases) {
      const health = vi.spyOn(RepoOsApi.prototype, "health").mockResolvedValue(true);
      const request = vi.spyOn(RepoOsApi.prototype, "request").mockResolvedValue({
        status: 200,
        body: nonJsonResponse("/api/typo", "<!DOCTYPE html><html><body>shell</body></html>"),
      });
      const err = vi.spyOn(console, "error").mockImplementation(() => {});
      const log = vi.spyOn(console, "log").mockImplementation(() => {});
      const code = await run([]);
      const lines = err.mock.calls.map((c) => String(c[0])).join("\n");
      const out = log.mock.calls.map((c) => String(c[0])).join("\n");
      expect(code, `${label} must exit 1 on the HTML catch-all`).toBe(1);
      expect(lines + out, `${label} must name the route, not print success`).toMatch(
        /not a RepoOS API route/,
      );
      expect(out, `${label} must not print a green success line`).not.toMatch(/✓/);
      err.mockRestore();
      log.mockRestore();
      health.mockRestore();
      request.mockRestore();
    }
  });

  it("api still prints the JSON body for real API replies", async () => {
    const health = vi.spyOn(RepoOsApi.prototype, "health").mockResolvedValue(true);
    const request = vi.spyOn(RepoOsApi.prototype, "request").mockResolvedValue({
      status: 400,
      body: { error: "title is required" },
    });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const code = await cmdApi(["POST", "/api/tasks"]);
    expect(code).toBe(1);
    const printed = JSON.parse(String(log.mock.calls[0]?.[0]));
    expect(printed).toEqual({ status: 400, error: "title is required" });
    log.mockRestore();
    err.mockRestore();
    health.mockRestore();
    request.mockRestore();
  });

  it("runners --json", async () => {
    const fx = makeFixture(false);
    await withServer(fx.root, async (s) => {
      const port = Number(new URL(s.url).port);
      await runJsonCmd(port, cmdRunners, []);
    });
    killSpawns(fx);
  });

  it("agents --json", async () => {
    const fx = makeFixture(false);
    await withServer(fx.root, async (s) => {
      const port = Number(new URL(s.url).port);
      await runJsonCmd(port, cmdAgentsRunning, []);
    });
    killSpawns(fx);
  });

  it("agents pause/resume writes the allowlist config (#0850)", async () => {
    const fx = makeFixture(false);
    await withServer(fx.root, async (s) => {
      const port = Number(new URL(s.url).port);
      const put = await api(s, "PATCH", "/api/config", {
        "budget.allowlist": [{ cli: "opencode", models: ["big pickle", "deepseek v4"] }],
      });
      expect(put.status).toBe(200);

      const paused = (await runJsonCmd(port, cmdAgentsRunning, [
        "pause",
        "opencode",
        "--model",
        "big pickle",
        "--reason",
        "credits",
        "--until",
        "2099-01-01T00:00:00Z",
      ])) as { action: string; rows: Array<Record<string, unknown>> };
      expect(paused.action).toBe("pause");
      expect(paused.rows[0]?.pausedModels).toMatchObject([
        { model: "big pickle", pausedReason: "credits" },
      ]);
      const text = readFileSync(join(fx.root, "repoos.toml"), "utf8");
      expect(text).toContain("pausedModels");
      expect(text).toContain("credits");

      const resumed = (await runJsonCmd(port, cmdAgentsRunning, [
        "resume",
        "opencode",
        "--model",
        "big pickle",
      ])) as { rows: Array<Record<string, unknown>> };
      expect(resumed.rows[0]?.pausedModels).toBeUndefined();
    });
    killSpawns(fx);
  }, 30_000);

  it("sync --json on an active task with a worktree", async () => {
    const fx = makeFixture(false);
    useAgentPath(fx);
    await withServer(fx.root, async (s) => {
      const port = Number(new URL(s.url).port);
      const id = await createReadyTask(s);
      await runJsonCmd(port, cmdStart, [id]);
      await runJsonCmd(port, cmdPause, [id]);
      const synced = await runJsonCmd(port, cmdSync, [id]);
      expect(synced).toMatchObject({ ok: true });
    });
    killSpawns(fx);
  }, 30_000);

  it("sync exits 1 without throwing when the API reports merge conflicts", async () => {
    const health = vi.spyOn(RepoOsApi.prototype, "health").mockResolvedValue(true);
    const request = vi.spyOn(RepoOsApi.prototype, "request").mockResolvedValue({
      status: 409,
      body: {
        ok: false,
        conflicts: ["src/core/git.ts", "src/foo.ts"],
        error: "merge conflict",
      },
    });
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const code = await cmdSync(["0826"]);
    expect(code).toBe(1);
    expect(request).toHaveBeenCalledWith("POST", "/api/tasks/0826/sync", {});
    const lines = err.mock.calls.map((c) => String(c[0]));
    expect(lines.some((l) => l.includes("merge conflict"))).toBe(true);
    expect(lines.some((l) => l.includes("src/core/git.ts"))).toBe(true);
    err.mockRestore();
    health.mockRestore();
    request.mockRestore();
  });

  it("sync renders API errors (no branch, no worktree) and exits 1", async () => {
    const health = vi.spyOn(RepoOsApi.prototype, "health").mockResolvedValue(true);
    const request = vi.spyOn(RepoOsApi.prototype, "request");
    const err = vi.spyOn(console, "error").mockImplementation(() => {});

    request.mockResolvedValueOnce({
      status: 400,
      body: { error: "Task #0826 has no branch to sync" },
    });
    expect(await cmdSync(["0826"])).toBe(1);
    expect(err.mock.calls.map((c) => String(c[0])).join("\n")).toMatch(/no branch to sync/i);

    request.mockResolvedValueOnce({
      status: 409,
      body: { ok: false, conflicts: [], error: "no worktree for branch" },
    });
    expect(await cmdSync(["0826"])).toBe(1);
    expect(err.mock.calls.map((c) => String(c[0])).join("\n")).toMatch(/no worktree for branch/i);

    err.mockRestore();
    health.mockRestore();
    request.mockRestore();
  });

  it("sync --json prints success body", async () => {
    const health = vi.spyOn(RepoOsApi.prototype, "health").mockResolvedValue(true);
    const request = vi.spyOn(RepoOsApi.prototype, "request").mockResolvedValue({
      status: 200,
      body: { ok: true, conflicts: [] },
    });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const code = await cmdSync(["--json", "0826"]);
    expect(code).toBe(0);
    expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toEqual({ ok: true, conflicts: [] });
    log.mockRestore();
    health.mockRestore();
    request.mockRestore();
  });

  it("review again posts to the API and prints success", async () => {
    const health = vi.spyOn(RepoOsApi.prototype, "health").mockResolvedValue(true);
    const request = vi.spyOn(RepoOsApi.prototype, "request").mockResolvedValue({
      status: 200,
      body: { ok: true, task: { id: "0832", status: "review" } },
    });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const code = await cmdReviewAgain(["0832"]);
    expect(code).toBe(0);
    expect(request).toHaveBeenCalledWith("POST", "/api/tasks/0832/review/again", {});
    expect(log.mock.calls.map((c) => String(c[0])).join("\n")).toMatch(/review started/i);
    log.mockRestore();
    health.mockRestore();
    request.mockRestore();
  });

  it("review again renders refusal reasons and exits 1", async () => {
    const health = vi.spyOn(RepoOsApi.prototype, "health").mockResolvedValue(true);
    const request = vi.spyOn(RepoOsApi.prototype, "request").mockResolvedValue({
      status: 409,
      body: { error: "Task #0832 has an agent turn in progress — wait for it to finish" },
    });
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const code = await cmdReviewAgain(["0832"]);
    expect(code).toBe(1);
    expect(err.mock.calls.map((c) => String(c[0])).join("\n")).toMatch(/agent turn in progress/i);
    err.mockRestore();
    health.mockRestore();
    request.mockRestore();
  });

  it("review again --json prints refusal body", async () => {
    const health = vi.spyOn(RepoOsApi.prototype, "health").mockResolvedValue(true);
    const request = vi.spyOn(RepoOsApi.prototype, "request").mockResolvedValue({
      status: 400,
      body: { error: "Only review tasks can be re-reviewed (#0832 is active)" },
    });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const code = await cmdReviewAgain(["--json", "0832"]);
    expect(code).toBe(1);
    const parsed = JSON.parse(String(log.mock.calls[0]?.[0])) as { ok: boolean; error: string };
    expect(parsed.ok).toBe(false);
    expect(parsed.error).toMatch(/Only review tasks/i);
    log.mockRestore();
    health.mockRestore();
    request.mockRestore();
  });

  it("verify exits 1 without throwing when verification issues arrive in a 200 body", async () => {
    const health = vi.spyOn(RepoOsApi.prototype, "health").mockResolvedValue(true);
    const requestOk = vi.spyOn(RepoOsApi.prototype, "requestOk").mockResolvedValue({
      ok: false,
      headIdentity: "abc1234",
      detail: "ui verification failed (1 issue(s)): boom",
      issues: [{ message: "boom" }],
    });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const code = await cmdVerify(["0766"]);
    expect(code).toBe(1);
    expect(requestOk).toHaveBeenCalledWith("POST", "/api/tasks/0766/verify", {});
    const lines = log.mock.calls.map((c) => String(c[0]));
    expect(lines.some((l) => l.includes("verification issues"))).toBe(true);
    expect(lines.some((l) => l.includes("evidence refreshed"))).toBe(false);
    log.mockRestore();
    health.mockRestore();
    requestOk.mockRestore();
  });

  it("done --json refuses when the task is not in review", async () => {
    const fx = makeFixture(false);
    useAgentPath(fx);
    await withServer(fx.root, async (s) => {
      const port = Number(new URL(s.url).port);
      const id = await createReadyTask(s);
      await runJsonCmd(port, cmdStart, [id]);
      const err = vi.spyOn(console, "error").mockImplementation(() => {});
      const code = await cmdDone(["--json", "--port", String(port), id]);
      expect(code).toBe(1);
      err.mockRestore();
    });
    killSpawns(fx);
  }, 30_000);

  it("does not time out the branch-less done request", async () => {
    const health = vi.spyOn(RepoOsApi.prototype, "health").mockResolvedValue(true);
    const request = vi.spyOn(RepoOsApi.prototype, "request").mockResolvedValue({
      status: 400,
      body: { error: "check failed" },
    });
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await cmdDone(["--json", "1009"])).toBe(1);
    expect(request).toHaveBeenCalledWith(
      "POST",
      "/api/tasks/1009/done",
      { commitDirty: false },
      { timeoutMs: 0 },
    );
    err.mockRestore();
    health.mockRestore();
    request.mockRestore();
  });

  it.each([
    ["done", 0],
    ["failed", 1],
  ])("waits beyond the old close-out deadline and reports %s", async (phase, expected) => {
    vi.useFakeTimers();
    const health = vi.spyOn(RepoOsApi.prototype, "health").mockResolvedValue(true);
    const request = vi.spyOn(RepoOsApi.prototype, "request");
    request.mockResolvedValueOnce({ status: 200, body: { ok: true } });
    request.mockImplementationOnce(async () => {
      vi.setSystemTime(Date.now() + 900_001);
      return { status: 200, body: { job: { phase: "validating" } } };
    });
    request.mockResolvedValueOnce({
      status: 200,
      body: { job: { phase, reason: "validation failed" } },
    });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const result = cmdDone(["--json", "--wait", "1009"]);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(await result).toBe(expected);
      expect(request).toHaveBeenCalledTimes(3);
      if (phase === "failed")
        expect(err.mock.calls.flat().join(" ")).toContain("validation failed");
    } finally {
      vi.useRealTimers();
      health.mockRestore();
      request.mockRestore();
      log.mockRestore();
      err.mockRestore();
    }
  });

  it("landable API serves the checklist for a task", async () => {
    const fx = makeFixture(false);
    await withServer(fx.root, async (s) => {
      const id = await createReadyTask(s);
      const r = await api(s, "GET", `/api/tasks/${id}/landable`);
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ taskId: id, landable: false });
      expect(Array.isArray(r.body.checks)).toBe(true);
    });
    killSpawns(fx);
  });

  it("landable --json prints the preflight and exits 0 when landable", async () => {
    const health = vi.spyOn(RepoOsApi.prototype, "health").mockResolvedValue(true);
    const requestOk = vi.spyOn(RepoOsApi.prototype, "requestOk").mockResolvedValue({
      taskId: "0867",
      branch: "feat/x",
      headSha: "a".repeat(40),
      lockSha: "a".repeat(40),
      landable: true,
      checks: [
        { id: "review-verdict", label: "Review verdict", status: "pass", detail: "good to go" },
      ],
      summary: { pass: 6, warn: 0, fail: 0 },
    });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const code = await cmdLandable(["0867", "--json"]);
    expect(code).toBe(0);
    expect(requestOk).toHaveBeenCalledWith("GET", "/api/tasks/0867/landable");
    expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toMatchObject({ landable: true });
    log.mockRestore();
    health.mockRestore();
    requestOk.mockRestore();
  });

  it("landable exits 1 and names the failing check and next step", async () => {
    const health = vi.spyOn(RepoOsApi.prototype, "health").mockResolvedValue(true);
    const requestOk = vi.spyOn(RepoOsApi.prototype, "requestOk").mockResolvedValue({
      taskId: "0867",
      branch: "feat/x",
      headSha: "a".repeat(40),
      lockSha: "a".repeat(40),
      landable: false,
      checks: [
        {
          id: "merge-conflicts",
          label: "Merge with main",
          status: "fail",
          detail:
            "src/core/types.ts conflicts with main: merge main into the branch, keep both sides",
          nextStep:
            "Merge main into the branch (repoos sync <id>), keep both sides, then re-request review",
        },
      ],
      summary: { pass: 5, warn: 0, fail: 1 },
    });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const code = await cmdLandable(["0867"]);
    expect(code).toBe(1);
    const out = log.mock.calls.map((c) => String(c[0])).join("\n");
    expect(out).toMatch(/src\/core\/types\.ts conflicts with main/);
    expect(out).toMatch(/next: Merge main into the branch/);
    log.mockRestore();
    health.mockRestore();
    requestOk.mockRestore();
  });

  it("handoff-status API serves the latest attempt without blocking", async () => {
    const fx = makeFixture(false);
    await withServer(fx.root, async (s) => {
      const id = await createReadyTask(s);
      const config = { root: fx.root, cacheDir: ".repoos" } as RepoOSConfig;
      beginHandoffStatus(config, id, { attemptKey: "run-api", origin: "agent" });
      finishHandoffStatus(config, id, "run-api", {
        ok: false,
        step: "check",
        detail: "repoos check failed: test failure",
      });
      const r = await api(s, "GET", `/api/tasks/${id}/handoff-status`);
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({
        ok: true,
        state: "failed",
        step: "check",
        reason: "repoos check failed: test failure",
      });
    });
    killSpawns(fx);
  });

  it("handoff-status --json prints the state and exits 0", async () => {
    const health = vi.spyOn(RepoOsApi.prototype, "health").mockResolvedValue(true);
    const requestOk = vi.spyOn(RepoOsApi.prototype, "requestOk").mockResolvedValue({
      taskId: "1028",
      state: "not_requested",
      step: null,
      reason: null,
      origin: null,
      attempt: 0,
      attemptKey: null,
      outcomeQueued: false,
      updatedAt: null,
    });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const code = await cmdHandoffStatus(["1028", "--json"]);
    expect(code).toBe(0);
    expect(requestOk).toHaveBeenCalledWith("GET", "/api/tasks/1028/handoff-status");
    expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toMatchObject({ state: "not_requested" });
    log.mockRestore();
    health.mockRestore();
    requestOk.mockRestore();
  });

  it("handoff-status prints superseded instead of not requested (#1085)", async () => {
    const health = vi.spyOn(RepoOsApi.prototype, "health").mockResolvedValue(true);
    const requestOk = vi.spyOn(RepoOsApi.prototype, "requestOk").mockResolvedValue({
      taskId: "1085",
      state: "superseded",
      step: "validate",
      reason: "task is already in review",
      origin: null,
      attempt: 2,
      attemptKey: "run-old",
      outcomeQueued: false,
      updatedAt: "2026-11-10T06:05:00.000Z",
    });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const code = await cmdHandoffStatus(["1085"]);
    expect(code).toBe(0);
    const printed = log.mock.calls.map((c) => String(c[0])).join("\n");
    expect(printed).toContain("superseded");
    expect(printed).not.toContain("not requested");
    log.mockRestore();
    health.mockRestore();
    requestOk.mockRestore();
  });
});

describe("repoos summary polling", () => {
  it.each([
    ["done reports terminal", "done", false, "", true],
    ["failed reports terminal", "failed", false, "", true],
    ["a committed report keeps polling while status is still pending", "pending", true, "", false],
    ["stale pending with report is terminal (lost done write)", "pending", true, "stale", true],
    ["a committed report is terminal when idle (lost status write)", "idle", true, "", true],
    ["pending without a report keeps polling", "pending", false, "", false],
    ["idle without a report keeps polling", "idle", false, "", false],
  ])("%s", (_name, status, exists, statusAtKind, expected) => {
    const statusAt =
      statusAtKind === "stale"
        ? new Date(Date.now() - SUMMARY_PENDING_STALE_MS - 60_000).toISOString()
        : "";
    expect(
      isSummaryPollTerminal({
        status: status as TaskSummaryState["status"],
        exists: exists as boolean,
        statusAt,
        pendingSince: null,
        reportMtimeMs: null,
      }),
    ).toBe(expected as boolean);
  });

  it("stale pending with an older report than this run is terminal (failed)", () => {
    const staleAt = new Date(Date.now() - SUMMARY_PENDING_STALE_MS - 60_000).toISOString();
    const anchor = Date.parse(staleAt);
    expect(
      isSummaryPollTerminal({
        status: "failed",
        exists: true,
        statusAt: staleAt,
        pendingSince: staleAt,
        reportMtimeMs: anchor - 60_000,
      }),
    ).toBe(true);
  });

  it.each(["idle", "done"] as const)(
    "does not accept an unchanged %s state and old report for a new retry",
    (status) => {
      const expectedRunAt = new Date().toISOString();
      expect(
        isSummaryPollTerminal(
          {
            status,
            exists: true,
            statusAt: new Date(Date.now() - 60_000).toISOString(),
            pendingSince: null,
            reportMtimeMs: Date.now() - 60_000,
          },
          expectedRunAt,
        ),
      ).toBe(false);
    },
  );

  it("resolves once the report commits, without waiting for the status file", async () => {
    const staleAt = new Date(Date.now() - SUMMARY_PENDING_STALE_MS - 60_000).toISOString();
    const staleMs = Date.parse(staleAt);
    const states: TaskSummaryState[] = [
      {
        ok: true,
        exists: false,
        markdown: null,
        status: "pending",
        statusAt: "",
        pendingSince: null,
        reportMtimeMs: null,
        error: null,
      },
      {
        ok: true,
        exists: true,
        markdown: "## TL;DR",
        status: "pending",
        statusAt: staleAt,
        pendingSince: staleAt,
        reportMtimeMs: staleMs + 1,
        error: null,
      },
    ];
    const seen = await pollSummaryState(async () => states.shift()!, {
      intervalMs: 1,
      timeoutMs: 5_000,
    });
    expect(seen.exists).toBe(true);
  });

  it("fails fast after persistent fetch errors instead of hanging", async () => {
    let calls = 0;
    await expect(
      pollSummaryState(
        async () => {
          calls += 1;
          throw new Error("connection reset");
        },
        { intervalMs: 1, timeoutMs: 5_000, maxConsecutiveErrors: 3 },
      ),
    ).rejects.toThrow(/summary status unreachable/);
    expect(calls).toBe(3);
  });

  it("refuses an unreleased task without polling", async () => {
    const root = tmpDir();
    await withServer(root, async (s) => {
      const port = Number(new URL(s.url).port);
      const id = await createReadyTask(s);
      const log = vi.spyOn(console, "log").mockImplementation(() => {});
      const err = vi.spyOn(console, "error").mockImplementation(() => {});
      const started = Date.now();
      const code = await cmdSummary([id, "--port", String(port)]);
      expect(code).toBe(1);
      expect(Date.now() - started).toBeLessThan(20_000);
      expect(err.mock.calls.map((c) => String(c[0])).join("\n")).toMatch(/not released/);
      log.mockRestore();
      err.mockRestore();
    });
  });

  it("reports a failed generation with its error", async () => {
    const root = tmpDir();
    await withServer(root, async (s) => {
      const port = Number(new URL(s.url).port);
      const id = await createReadyTask(s);
      // Release the task on disk so the retry gate lets the poll through;
      // the seeded failed state is what the CLI must report.
      const [file] = readdirSync(join(root, "work")).filter((f) => f.startsWith(`${id}-`));
      const body = readFileSync(join(root, "work", file), "utf8")
        .split("---\n")
        .slice(2)
        .join("---\n");
      writeFileSync(
        join(root, "work", file),
        `---\nid: '${id}'\ntitle: CLI control API\nstatus: done\n---\n${body}`,
      );
      mkdirSync(join(root, ".repoos", "task-summary"), { recursive: true });
      writeFileSync(
        join(root, ".repoos", "task-summary", `${id}.json`),
        JSON.stringify({
          taskId: id,
          status: "failed",
          at: new Date().toISOString(),
          error: "seeded failure",
        }),
      );
      const log = vi.spyOn(console, "log").mockImplementation(() => {});
      const err = vi.spyOn(console, "error").mockImplementation(() => {});
      const code = await cmdSummary([id, "--port", String(port)]);
      expect(code).toBe(1);
      log.mockRestore();
      err.mockRestore();
    });
  });
});
