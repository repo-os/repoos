/**
 * Remote Validation Runner (#RVR) — unit coverage for the risky bits that have
 * no other test: VM provisioning, the single-server invariant, leak
 * reconciliation, and how a remote result maps onto a CheckSummary (real test
 * failure vs. transient infra trouble).
 *
 * Everything IO is injected (fake Hetzner client, fake ssh/scp/bundle), so
 * nothing here touches a real API, network, or subprocess.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  existsSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { RepoOSConfig } from "../../core/types.js";
import { getCheckStore, resetCheckStore } from "../../core/check-store.js";
import {
  RemoteValidationRunner,
  cancelRemoteBrowserCaptures,
  readRemoteValidationEvents,
  classifyRemoteExecFailure,
  EMPTY_REMOTE_MIRROR,
  prepareCandidateUpload,
  parseMirrorProbeOutput,
  mirrorProbeCommand,
  MIRROR_BASE_REF,
  parseValidateScriptMirrorSupport,
  parseValidateScriptCommandSupport,
  isRunnerBundleTransportMismatch,
  validateScriptArgs,
  exportRemoteEnvironment,
  validateScriptInstallCommand,
  remoteChangedTestScope,
  RUNNER_SCRIPT_MIRROR_TOKEN,
  RUNNER_SCRIPT_COMMAND_TOKEN,
  PREREQ_OK_TOKEN,
  VALIDATE_SCRIPT,
  defaultRemoteExec,
  bundleTimeoutMs,
  bundleTimeoutFromCountObjects,
  bundleFailureDetail,
  maintenanceFailureDetail,
  remoteMirrorPath,
  type RemoteExecDeps,
  type RemoteExecResult,
  type RemoteHost,
  type UploadProgressInfo,
} from "../../server/remote-validation.js";
import type { HetznerClient, HetznerServer } from "../../server/hetzner.js";

interface FakeHetznerOpts {
  /** Status sequence returned by getServer for the created server. Last value repeats. */
  statuses?: string[];
}

function fakeHetzner(opts: FakeHetznerOpts = {}) {
  const calls: string[] = [];
  let nextId = 1000;
  const servers = new Map<number, HetznerServer>();
  const statusQueue = [...(opts.statuses ?? ["running"])];

  const client: HetznerClient = {
    async createServer(o) {
      calls.push(`create:${o.name}`);
      const id = ++nextId;
      const s: HetznerServer = {
        id,
        name: o.name,
        status: "initializing",
        ipv4: "203.0.113." + (id % 250),
        created: new Date().toISOString(),
        labels: o.labels ?? {},
      };
      servers.set(id, s);
      return { ...s };
    },
    async getServer(id) {
      calls.push(`get:${id}`);
      const s = servers.get(id);
      if (!s) return null;
      const status = statusQueue.length > 1 ? statusQueue.shift()! : (statusQueue[0] ?? "running");
      s.status = status;
      return { ...s };
    },
    async deleteServer(id) {
      calls.push(`delete:${id}`);
      servers.delete(id);
    },
    async listServers() {
      calls.push("list");
      return [...servers.values()].map((s) => ({ ...s }));
    },
  };
  return { client, calls, servers };
}

function isValidateScriptMirrorProbe(cmd: string): boolean {
  return cmd.includes("grep -q MIRROR") && cmd.includes(VALIDATE_SCRIPT);
}

function fakeExec(over: Partial<RemoteExecDeps> = {}): RemoteExecDeps {
  const baseRunRemote = vi.fn(async (_h, cmd, onChunk): Promise<RemoteExecResult> => {
    if (isValidateScriptMirrorProbe(cmd)) {
      return {
        code: 0,
        output: `${RUNNER_SCRIPT_MIRROR_TOKEN}=1\n${RUNNER_SCRIPT_COMMAND_TOKEN}=1\n`,
        timedOut: false,
      };
    }
    onChunk("build ok\ntest ok\n");
    return { code: 0, output: "build ok\ntest ok\n", timedOut: false };
  });
  return {
    bundleRepo: vi.fn(async () => ({ ok: true })),
    uploadFile: vi.fn(async () => ({ ok: true })),
    probeMirror: vi.fn(async () => EMPTY_REMOTE_MIRROR),
    downloadDir: vi.fn(async () => undefined),
    runRemote: baseRunRemote,
    probeTcp: vi.fn(async () => true),
    ...over,
  };
}

/** Suite ssh calls only — excludes the validate.sh mirror capability probe (#0725). */
function remoteSuiteCalls(exec: RemoteExecDeps): unknown[][] {
  return (exec.runRemote as ReturnType<typeof vi.fn>).mock.calls.filter(
    (c) => !isValidateScriptMirrorProbe(String(c[1])),
  );
}

const FAST = {
  provisionPollMs: 1,
  provisionTimeoutMs: 50,
  sshProbeIntervalMs: 1,
  sshWaitTimeoutMs: 50,
  remoteRunTimeoutMs: 5_000,
  capturePollIntervalMs: 20,
};

describe("classifyRemoteExecFailure (#0745)", () => {
  it("classifies git exit 128 as a host problem, not a test failure", () => {
    const cls = classifyRemoteExecFailure({
      code: 128,
      output: "fatal: could not read from remote repository",
      timedOut: false,
    });
    expect(cls.kind).toBe("infra");
    expect(cls.transient).toBe(true);
  });

  it("treats EACCES during install as infra without a gate exit marker", () => {
    const cls = classifyRemoteExecFailure({
      code: 4,
      timedOut: false,
      output: "error: EACCES accessing temporary directory\n",
    });
    expect(cls).toMatchObject({ kind: "infra", transient: true, markHostDegraded: true });
  });

  it.each([3, 4, 5])("treats project gate exit %i as a test failure", (code) => {
    const cls = classifyRemoteExecFailure({
      code,
      timedOut: false,
      output: `[validate] gate exit ${code}\nproject command failed\n`,
    });
    expect(cls).toMatchObject({ kind: "test", transient: false, markHostDegraded: false });
  });

  it("treats gate exit plus failures as test (no retry)", () => {
    const cls = classifyRemoteExecFailure({
      code: 1,
      timedOut: false,
      output: "[validate] gate exit 1\nFAIL src/a.test.ts > x\n",
    });
    expect(cls).toMatchObject({ kind: "test", transient: false, markHostDegraded: false });
  });

  it("keeps a gate failure classified as test when output also contains a git fatal", () => {
    const cls = classifyRemoteExecFailure({
      code: 128,
      timedOut: false,
      output: "fatal: could not read from remote repository\n[validate] gate exit 128\n",
    });
    expect(cls).toMatchObject({ kind: "test", transient: false, markHostDegraded: false });
  });

  it("treats ssh timeout as unreachable infra", () => {
    const cls = classifyRemoteExecFailure({
      code: 255,
      timedOut: false,
      output: "ssh: connect to host port 22: Connection timed out\n",
    });
    expect(cls).toMatchObject({ kind: "unreachable", transient: true, markHostDegraded: true });
  });
});

describe("RemoteValidationRunner", () => {
  let root: string;
  let config: RepoOSConfig;
  /** HEAD of the throwaway repo at `root`, the real sha runs are bundled from (#0717). */
  let headSha: string;

  beforeEach(() => {
    root = join(tmpdir(), `repoos-rvr-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
    mkdirSync(join(root, ".repoos"), { recursive: true });
    // #0717: a run stages the candidate under a per-run ref in the worktree and
    // bundles it, so the worktree must be a real git repo with that commit.
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: root, stdio: "ignore" });
    execFileSync("git", ["config", "user.email", "t@example.com"], { cwd: root, stdio: "ignore" });
    execFileSync("git", ["config", "user.name", "T"], { cwd: root, stdio: "ignore" });
    writeFileSync(join(root, "f.txt"), "one\n");
    execFileSync("git", ["add", "."], { cwd: root, stdio: "ignore" });
    execFileSync("git", ["commit", "-qm", "init"], { cwd: root, stdio: "ignore" });
    headSha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
    process.env.HETZNER_API_TOKEN = "test-token";
    process.env.REPOOS_REMOTE_SSH_KEY = join(root, "key");
    // These fixtures assert on their own tmp-root store; an inherited
    // REPOOS_CHECK_STORE_ROOT (a `repoos check` parent exports it) would
    // silently redirect the history rows.
    delete process.env.REPOOS_CHECK_STORE_ROOT;
    writeFileSync(join(root, "key"), "PRIVATE");
    config = {
      root,
      workDir: "work",
      docsDir: "docs",
      skillsDir: "skills",
      taskExtensions: [".md"],
      defaultStatus: "inbox",
      defaultAssignee: "unassigned",
      cacheDir: ".repoos",
      remoteValidation: {
        enabled: true,
        provider: "hetzner",
        serverType: "cpx41",
        location: "hil",
        snapshotId: "snap-123",
        sshKeyName: "k",
        idleShutdownMinutes: 999,
        maxServerLifetimeMinutes: 999,
        fallbackToLocal: false,
      },
    } as RepoOSConfig;
  });

  afterEach(async () => {
    delete process.env.HETZNER_API_TOKEN;
    delete process.env.REPOOS_REMOTE_SSH_KEY;
    delete process.env.REPOOS_CHECK_STORE_ROOT;
    resetCheckStore();
    try {
      rmSync(root, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  });

  const mkOpts = (taskId = "0999") => ({
    taskId,
    worktreePath: root,
    candidateSha: headSha,
  });
  const opts = () => mkOpts();

  it("cancels queued and running Hetzner captures without stopping other tasks", async () => {
    const h = fakeHetzner();
    let started = false;
    const commands: string[] = [];
    const exec = fakeExec({
      runRemote: vi.fn(async (_host, cmd, _out, _timeout, options) => {
        commands.push(cmd);
        if (isValidateScriptMirrorProbe(cmd))
          return { code: 0, output: `${RUNNER_SCRIPT_MIRROR_TOKEN}=1`, timedOut: false };
        if (cmd.includes("/browser-capture/result.json"))
          return { code: 1, output: "", timedOut: false };
        if (cmd.startsWith("out=$(docker rm -f")) return { code: 0, output: "", timedOut: false };
        if (!cmd.includes("REPOOS_CONTAINER=")) return { code: 0, output: "ok", timedOut: false };
        started = true;
        return new Promise<RemoteExecResult>((resolve) =>
          options?.registerAbort?.(() => resolve({ code: null, output: "", timedOut: false })),
        );
      }),
    });
    const runner = new RemoteValidationRunner(config, undefined, {
      hetzner: h.client,
      exec,
      timings: FAST,
    });
    const capture = {
      kind: "shot" as const,
      browserCapture: { taskId: "0999", branch: "feat/test", operation: "shots" as const },
    };
    try {
      const running = runner.validate({ ...opts(), ...capture });
      await vi.waitFor(() => expect(started).toBe(true));
      const queued = runner.validate({ ...opts(), ...capture });
      await vi.waitFor(() =>
        expect(readFileSync(runner.logPath("0999"), "utf8")).toContain("queued behind"),
      );
      const other = runner.validate(mkOpts("1001"));
      await vi.waitFor(() =>
        expect(readFileSync(runner.logPath("1001"), "utf8")).toContain("queued behind"),
      );
      await runner.cancelBrowserCaptures("0999");
      expect((await running).cancelled).toBe(true);
      expect((await queued).cancelled).toBe(true);
      expect((await other).ok).toBe(true);
      expect(commands.filter((cmd) => cmd.startsWith("out=$(docker rm -f"))).toHaveLength(1);
      expect(commands.filter((cmd) => cmd.includes("REPOOS_CONTAINER="))).toHaveLength(1);
    } finally {
      await runner.dispose();
    }
  });

  it("force-collects a Hetzner capture when result.json is present", async () => {
    const h = fakeHetzner();
    let collected = false;
    const exec = fakeExec({
      runRemote: vi.fn(async (host, cmd, onChunk, timeout, remoteOpts) => {
        if (cmd.includes("/browser-capture/result.json") && cmd.includes("docker rm -f")) {
          collected = true;
          return { code: 0, output: "", timedOut: false };
        }
        if (isValidateScriptMirrorProbe(cmd)) {
          return { code: 0, output: `${RUNNER_SCRIPT_MIRROR_TOKEN}=1\n`, timedOut: false };
        }
        if (cmd.includes("REPOOS_CONTAINER=")) {
          return new Promise<RemoteExecResult>((resolve) =>
            remoteOpts?.registerAbort?.(() => resolve({ code: 0, output: "ok", timedOut: false })),
          );
        }
        onChunk("build ok\ntest ok\n");
        return { code: 0, output: "build ok\ntest ok\n", timedOut: false };
      }),
    });
    const runner = new RemoteValidationRunner(config, undefined, {
      hetzner: h.client,
      exec,
      timings: FAST,
    });
    const capture = {
      browserCapture: { taskId: "1060", branch: "feat/test", operation: "shots" as const },
    };
    try {
      const result = await runner.validate({ ...mkOpts("1060"), ...capture });
      expect(result.ok).toBe(true);
      expect(collected).toBe(true);
      expect(exec.downloadDir).toHaveBeenCalled();
      expect(
        readRemoteValidationEvents(root, "1060").some((event) =>
          event.message.includes("force-collected"),
        ),
      ).toBe(true);
    } finally {
      await runner.dispose();
    }
  });

  it("does not claim Hetzner cancellation succeeded when the container kill fails", async () => {
    const h = fakeHetzner();
    let started = false;
    const exec = fakeExec({
      runRemote: vi.fn(async (_host, cmd, _out, _timeout, options) => {
        if (isValidateScriptMirrorProbe(cmd))
          return { code: 0, output: `${RUNNER_SCRIPT_MIRROR_TOKEN}=1`, timedOut: false };
        if (cmd.startsWith("out=$(docker rm -f"))
          return { code: 1, output: "ssh broken", timedOut: false };
        if (cmd.includes("/browser-capture/result.json"))
          return { code: 1, output: "", timedOut: false };
        if (!cmd.includes("REPOOS_CONTAINER=")) return { code: 0, output: "ok", timedOut: false };
        started = true;
        return new Promise<RemoteExecResult>((resolve) =>
          options?.registerAbort?.(() => resolve({ code: null, output: "", timedOut: false })),
        );
      }),
    });
    const runner = new RemoteValidationRunner(config, undefined, {
      hetzner: h.client,
      exec,
      timings: FAST,
    });
    const capture = {
      browserCapture: { taskId: "1060", branch: "feat/test", operation: "shots" as const },
    };
    try {
      const running = runner.validate({ ...mkOpts("1060"), ...capture });
      let settled = false;
      void running.then(() => {
        settled = true;
      });
      await vi.waitFor(() => expect(started).toBe(true));
      await runner.cancelBrowserCaptures("1060");
      expect(settled).toBe(false);
      expect(
        readRemoteValidationEvents(root, "1060").some((event) =>
          event.message.includes("browser capture cancellation failed"),
        ),
      ).toBe(true);
    } finally {
      await runner.dispose();
    }
  });

  it("records a debug event when a provider lacks capture cancellation", async () => {
    const validator = { validate: vi.fn(), reconcile: vi.fn(), dispose: vi.fn(), logPath: vi.fn() };
    await cancelRemoteBrowserCaptures(config, validator, "0999");
    expect(
      readRemoteValidationEvents(root, "0999").some((event) =>
        event.message.includes("does not implement browser capture cancellation"),
      ),
    ).toBe(true);
  });

  it("passes when the remote gate exits 0, and writes a per-task log", async () => {
    const h = fakeHetzner();
    const exec = fakeExec();
    const r = new RemoteValidationRunner(config, undefined, {
      hetzner: h.client,
      exec,
      timings: FAST,
    });

    const res = await r.validate(opts());

    expect(res.ok).toBe(true);
    expect(exec.bundleRepo).toHaveBeenCalledOnce();
    expect(exec.uploadFile).toHaveBeenCalledOnce();
    expect(exec.runRemote).toHaveBeenCalledTimes(2); // mirror probe + validate.sh
    // validate.sh is invoked with the bundle path + the exact candidate SHA.
    const cmd = remoteSuiteCalls(exec)[0]![1] as string;
    expect(cmd).toContain("/opt/repoos/validate.sh");
    expect(cmd).toContain(headSha);
    expect(existsSync(r.logPath("0999"))).toBe(true);
    expect(readFileSync(r.logPath("0999"), "utf8")).toContain("PASSED");
    await r.dispose();
  });

  it("refuses a project command when an adopted Hetzner snapshot has an old runner script", async () => {
    config.remoteValidation!.command = "./scripts/ci-remote.sh";
    const h = fakeHetzner();
    const exec = fakeExec({
      runRemote: vi.fn(async (_host, cmd, onChunk): Promise<RemoteExecResult> => {
        if (isValidateScriptMirrorProbe(cmd)) {
          return {
            code: 0,
            output: `${RUNNER_SCRIPT_MIRROR_TOKEN}=1\n${RUNNER_SCRIPT_COMMAND_TOKEN}=0\n`,
            timedOut: false,
          };
        }
        onChunk("stock gate must not run\n");
        return { code: 0, output: "stock gate must not run\n", timedOut: false };
      }),
    });
    const runner = new RemoteValidationRunner(config, undefined, {
      hetzner: h.client,
      exec,
      timings: FAST,
    });
    try {
      const result = await runner.validate(opts());
      expect(result.ok).toBe(false);
      expect(result.detail).toContain("does not support remoteValidation.command");
      expect(result.detail).toContain("update it with ssh root@203.0.113.");
      expect(exec.uploadFile).not.toHaveBeenCalled();
      expect(exec.runRemote).toHaveBeenCalledTimes(1);
    } finally {
      await runner.dispose();
    }
  });

  it("warns and uses full-suite mode when changed ref does not resolve (#0695)", async () => {
    const h = fakeHetzner();
    const chunks: string[] = [];
    const exec = fakeExec({
      runRemote: vi.fn(async (_h, _c, onChunk): Promise<RemoteExecResult> => {
        onChunk("ok\n");
        return { code: 0, output: "ok\n", timedOut: false };
      }),
    });
    const r = new RemoteValidationRunner(config, undefined, {
      hetzner: h.client,
      exec,
      timings: FAST,
    });
    const res = await r.validate({
      ...opts(),
      changedRef: "not-a-real-ref-xyz",
      onChunk: (c) => chunks.push(c),
    });
    expect(res.ok).toBe(true);
    expect(res.remoteTestScopeRef).toBeUndefined();
    const cmd = remoteSuiteCalls(exec)[0]![1] as string;
    expect(cmd).not.toContain("not-a-real-ref-xyz");
    expect(chunks.join("")).toMatch(/WARNING:.*full suite/i);
    await r.dispose();
  });

  it("bundles the changed ref and passes it to validate.sh (#0695)", async () => {
    const h = fakeHetzner();
    const exec = fakeExec();
    const r = new RemoteValidationRunner(config, undefined, {
      hetzner: h.client,
      exec,
      timings: FAST,
    });

    const res = await r.validate({ ...opts(), changedRef: "main" });

    expect(res.ok).toBe(true);
    expect(exec.bundleRepo).toHaveBeenCalledOnce();
    const bundleOpts = (exec.bundleRepo as ReturnType<typeof vi.fn>).mock.calls[0]?.[2] as {
      refs?: string[];
    };
    // Candidate + scope ref travel together so the runner can run `--changed`.
    expect(bundleOpts?.refs?.some((ref) => ref.startsWith("refs/repoos/candidate"))).toBe(true);
    expect(bundleOpts?.refs?.some((ref) => ref.startsWith("refs/repoos/scope"))).toBe(true);
    const cmd = remoteSuiteCalls(exec)[0]![1] as string;
    const mergeBase = execFileSync("git", ["merge-base", headSha, "main"], {
      cwd: root,
      encoding: "utf8",
    }).trim();
    expect(cmd).toContain(mergeBase);
    expect(cmd).not.toMatch(/\bmain\b/);
    await r.dispose();
  });

  it("dispose() leaves a VM another process provisioned alone, and deletes one it created itself", async () => {
    // A warm VM recorded by the server process (shared state file).
    mkdirSync(join(root, ".repoos"), { recursive: true });
    const stateFile = join(root, ".repoos", "remote-runner.json");
    writeFileSync(
      stateFile,
      JSON.stringify({ serverId: 7, ip: "203.0.113.7", createdAt: new Date().toISOString() }),
    );
    const h = fakeHetzner();
    const adopter = new RemoteValidationRunner(config, undefined, {
      hetzner: h.client,
      exec: fakeExec(),
      timings: FAST,
    });
    await adopter.dispose();
    // Adopted, not ours: not deleted, and the server's state file survives.
    expect(h.calls.filter((c) => c.startsWith("delete:"))).toEqual([]);
    expect(existsSync(stateFile)).toBe(true);

    // A runner that provisions its own VM still tears it down.
    rmSync(stateFile, { force: true });
    const owner = new RemoteValidationRunner(config, undefined, {
      hetzner: h.client,
      exec: fakeExec(),
      timings: FAST,
    });
    await owner.validate(opts());
    await owner.dispose();
    expect(h.calls.filter((c) => c.startsWith("delete:")).length).toBe(1);
  });

  it("a non-zero remote exit is a NON-transient failure (fix in the branch)", async () => {
    const h = fakeHetzner();
    const exec = fakeExec({
      runRemote: vi.fn(async (_h, _c, onChunk) => {
        onChunk("FAIL src/foo.test.ts > does a thing\n  expected 1 to be 2\n");
        return { code: 1, output: "FAIL src/foo.test.ts\n  expected 1 to be 2\n", timedOut: false };
      }),
    });
    const r = new RemoteValidationRunner(config, undefined, {
      hetzner: h.client,
      exec,
      timings: FAST,
    });

    const res = await r.validate(opts());

    expect(res.ok).toBe(false);
    expect(res.transient).toBeFalsy();
    expect(res.detail).toContain("test failure");
    await r.dispose();
  });

  it("a contention-shaped remote failure is marked transient", async () => {
    const h = fakeHetzner();
    const exec = fakeExec({
      runRemote: vi.fn(async () => ({
        code: 1,
        output: "Error: worker exited unexpectedly\nJS heap out of memory\n",
        timedOut: false,
      })),
    });
    const r = new RemoteValidationRunner(config, undefined, {
      hetzner: h.client,
      exec,
      timings: FAST,
    });

    const res = await r.validate(opts());
    expect(res.ok).toBe(false);
    expect(res.transient).toBe(true);
    await r.dispose();
  });

  it("an ssh transport drop (exit 255) is transient infra, not a test failure", async () => {
    const h = fakeHetzner();
    const exec = fakeExec({
      runRemote: vi.fn(async () => ({
        code: 255,
        output: "ssh: connect to host 203.0.113.5 port 22: Connection timed out\n",
        timedOut: false,
      })),
    });
    const r = new RemoteValidationRunner(config, undefined, {
      hetzner: h.client,
      exec,
      timings: FAST,
    });

    const res = await r.validate(opts());
    expect(res.ok).toBe(false);
    expect(res.transient).toBe(true);
    expect(res.detail).toMatch(/host unreachable.*ssh connection dropped/i);
    await r.dispose();
  });

  it("provisioning that never reaches 'running' fails transiently and deletes the half-born VM", async () => {
    const h = fakeHetzner({ statuses: ["initializing"] });
    const r = new RemoteValidationRunner(config, undefined, {
      hetzner: h.client,
      exec: fakeExec(),
      timings: FAST,
    });

    const res = await r.validate(opts());

    expect(res.ok).toBe(false);
    expect(res.transient).toBe(true);
    expect(h.calls.some((c) => c.startsWith("delete:"))).toBe(true);
    expect(h.servers.size).toBe(0);
    await r.dispose();
  });

  it("SSH never coming up fails transiently and deletes the VM", async () => {
    const h = fakeHetzner();
    const r = new RemoteValidationRunner(config, undefined, {
      hetzner: h.client,
      exec: fakeExec({ probeTcp: vi.fn(async () => false) }),
      timings: FAST,
    });

    const res = await r.validate(opts());
    expect(res.ok).toBe(false);
    expect(res.transient).toBe(true);
    expect(h.servers.size).toBe(0);
    await r.dispose();
  });

  it("two concurrent validate() calls share ONE VM", async () => {
    const h = fakeHetzner();
    let running = 0;
    let maxConcurrent = 0;
    const exec = fakeExec({
      runRemote: vi.fn(async () => {
        running++;
        maxConcurrent = Math.max(maxConcurrent, running);
        await new Promise((r) => setTimeout(r, 5));
        running--;
        return { code: 0, output: "ok", timedOut: false };
      }),
    });
    const r = new RemoteValidationRunner(config, undefined, {
      hetzner: h.client,
      exec,
      timings: FAST,
    });

    const [a, b] = await Promise.all([r.validate(mkOpts("1001")), r.validate(mkOpts("1002"))]);

    expect(a.ok && b.ok).toBe(true);
    expect(h.calls.filter((c) => c.startsWith("create:")).length).toBe(1);
    await r.dispose();
  });

  it("cancels a run still queued at the caller's deadline instead of outliving it (#0521 spec 5)", async () => {
    const h = fakeHetzner();
    const pending: Array<(r: RemoteExecResult) => void> = [];
    const exec = fakeExec({
      runRemote: vi.fn((_h, cmd) => {
        if (isValidateScriptMirrorProbe(cmd)) {
          return Promise.resolve({
            code: 0,
            output: `${RUNNER_SCRIPT_MIRROR_TOKEN}=1\n`,
            timedOut: false,
          });
        }
        return new Promise<RemoteExecResult>((resolve) => {
          pending.push(resolve);
        });
      }),
    });
    const r = new RemoteValidationRunner(config, undefined, {
      hetzner: h.client,
      exec,
      timings: FAST,
    });
    const waitUntil = async (cond: () => boolean): Promise<void> => {
      const deadline = Date.now() + 5_000;
      while (!cond()) {
        if (Date.now() > deadline) throw new Error("condition never became true");
        await new Promise((res) => setTimeout(res, 10));
      }
    };

    const first = r.validate(mkOpts("1001")); // holds the gate (limit 1)
    await waitUntil(() => pending.length >= 1);
    // The second run's caller gives up while it waits for the slot.
    const summary = await r.validate({ ...mkOpts("1002"), deadlineAt: Date.now() + 300 });
    expect(summary.ok).toBe(false);
    expect(summary.transient).toBe(true);
    expect(summary.detail).toMatch(/deadline passed/);

    // The cancelled waiter left nothing behind: the first run finishes and the
    // gate hands its slot on normally.
    pending[0]!({ code: 0, output: "ok", timedOut: false });
    expect((await first).ok).toBe(true);
    const third = r.validate(mkOpts("1003"));
    await waitUntil(() => pending.length >= 2);
    pending[1]!({ code: 0, output: "ok", timedOut: false });
    expect((await third).ok).toBe(true);
    await r.dispose();
  });

  it("never starts a suite when the caller's deadline passed before dispatch (#0521 spec 5)", async () => {
    const h = fakeHetzner();
    const exec = fakeExec();
    const r = new RemoteValidationRunner(config, undefined, {
      hetzner: h.client,
      exec,
      timings: FAST,
    });
    const summary = await r.validate({ ...mkOpts(), deadlineAt: Date.now() - 1 });
    expect(summary.ok).toBe(false);
    expect(summary.transient).toBe(true);
    expect(summary.detail).toContain("deadline passed");
    expect(remoteSuiteCalls(exec)).toHaveLength(0); // never entered the suite
    await r.dispose();
  });

  it("a deadline passing mid-dispatch is a CANCELLED history row, not a fail (#0564 review)", async () => {
    const h = fakeHetzner();
    // The bundle step is where the deadline expires: it takes just long
    // enough that the slot is already held and a runner VM chosen when the
    // caller's deadline passes. This used to be recorded as `fail` with
    // failedStep "remote-validation" — the Runs tab would show a cancelled
    // gate as a branch failure.
    const exec = fakeExec({
      bundleRepo: vi.fn(async () => {
        await new Promise((r) => setTimeout(r, 30));
        return { ok: true };
      }),
    });
    const r = new RemoteValidationRunner(config, undefined, {
      hetzner: h.client,
      exec,
      timings: FAST,
    });

    const summary = await r.validate({ ...mkOpts("0564"), deadlineAt: Date.now() + 15 });

    expect(summary.ok).toBe(false);
    expect(summary.cancelled).toBe(true);
    expect(remoteSuiteCalls(exec)).toHaveLength(0); // the suite never started

    const rows = getCheckStore(config.root, config.cacheDir).list();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      taskId: "0564",
      remote: true,
      outcome: "cancelled",
      durationMs: null,
    });
    expect(rows[0]!.machine).toBeTruthy(); // a runner VM WAS chosen before the cancel
    await r.dispose();
  });

  it("reconcile() deletes every labelled runner VM", async () => {
    const h = fakeHetzner();
    // Pretend two runners leaked from an earlier crash.
    await h.client.createServer({
      name: "repoos-ci-old1",
      serverType: "x",
      location: "y",
      image: "z",
      sshKeyNames: [],
      labels: { "repoos-ci": "1" },
    });
    await h.client.createServer({
      name: "repoos-ci-old2",
      serverType: "x",
      location: "y",
      image: "z",
      sshKeyNames: [],
      labels: { "repoos-ci": "1" },
    });
    expect(h.servers.size).toBe(2);

    const r = new RemoteValidationRunner(config, undefined, {
      hetzner: h.client,
      exec: fakeExec(),
      timings: FAST,
    });
    await r.reconcile();

    expect(h.servers.size).toBe(0);
  });

  it("is disabled without a token / snapshot / key", async () => {
    delete process.env.HETZNER_API_TOKEN;
    const h = fakeHetzner();
    const r = new RemoteValidationRunner(config, undefined, {
      hetzner: h.client,
      exec: fakeExec(),
      timings: FAST,
    });
    const res = await r.validate(opts());
    expect(res.ok).toBe(false);
    expect(res.transient).toBe(true);
    expect(h.calls.some((c) => c.startsWith("create:"))).toBe(false);
  });

  // ── structured per-task events (#0568) ────────────────────────────────────

  it("records structured events for a passing run, with host and exit code (#0568)", async () => {
    const h = fakeHetzner();
    const r = new RemoteValidationRunner(config, undefined, {
      hetzner: h.client,
      exec: fakeExec(),
      timings: FAST,
    });

    await r.validate(opts());

    const events = r.remoteEvents("0999");
    expect(events.some((e) => e.phase === "run")).toBe(true);
    const result = events.find((e) => e.phase === "result");
    expect(result?.exitCode).toBe(0);
    expect(result?.level).toBe("info");
    expect(result?.host).toBeTruthy();
    await r.dispose();
  });

  it("records an infra event with host and exit code when the ssh transport drops (#0568)", async () => {
    const h = fakeHetzner();
    const exec = fakeExec({
      runRemote: vi.fn(async () => ({
        code: 255,
        output: "ssh: connect to host 203.0.113.5 port 22: Connection timed out\n",
        timedOut: false,
      })),
    });
    const r = new RemoteValidationRunner(config, undefined, {
      hetzner: h.client,
      exec,
      timings: FAST,
    });

    await r.validate(opts());

    const ev = r.remoteEvents("0999").find((e) => e.infra);
    expect(ev).toBeTruthy();
    expect(ev?.exitCode).toBe(255);
    expect(ev?.host).toBeTruthy();
    expect(ev?.message).toContain("ssh connection");
    await r.dispose();
  });

  it("records a config error event when the runner cannot satisfy the job (#0568)", async () => {
    const h = fakeHetzner();
    const r = new RemoteValidationRunner(config, undefined, {
      hetzner: h.client,
      exec: fakeExec(),
      timings: FAST,
    });

    const res = await r.validate({ ...opts(), capabilities: ["macos"] });

    expect(res.configError).toBe(true);
    const ev = r.remoteEvents("0999").find((e) => e.configError);
    expect(ev).toBeTruthy();
    expect(ev?.level).toBe("error");
    expect(ev?.message).toContain("cannot run");
    await r.dispose();
  });

  it("records a dispatch event when the caller's deadline passed before the run (#0568)", async () => {
    const h = fakeHetzner();
    const r = new RemoteValidationRunner(config, undefined, {
      hetzner: h.client,
      exec: fakeExec(),
      timings: FAST,
    });

    await r.validate({ ...opts(), deadlineAt: Date.now() - 1 });

    const ev = r.remoteEvents("0999").find((e) => e.infra && e.phase === "dispatch");
    expect(ev).toBeTruthy();
    expect(ev?.message).toContain("deadline passed");
    await r.dispose();
  });
});

/**
 * Incremental candidate upload (#0717): every remote run used to upload the
 * full ~100 MB history bundle. With a persistent mirror on the host that holds
 * a base the candidate descends from, only `<base>..HEAD` travels.
 */
describe("prepareCandidateUpload (#0717)", () => {
  const HOST: RemoteHost = { ip: "203.0.113.9", user: "root" };
  const MIRROR = "~/.repoos-cache/repo-deadbeef.git";

  /** `main` stays at `baseSha`; the candidate is one commit ahead on `feat`. */
  function makeScopedRepo(): { root: string; baseSha: string; candidateSha: string } {
    // Keep the synthetic Git repo under this checkout: Vitest's config loader
    // cannot resolve an external absolute config path from an unrelated /tmp
    // project root on Bun/Rolldown.
    const root = mkdtempSync(join(process.cwd(), ".repoos-1001-"));
    writeFileSync(
      join(root, "vitest.config.mjs"),
      'export default { test: { include: ["../tests/**/*.test.ts"] } };\n',
    );
    const git = (...args: string[]): string =>
      execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
    git("init", "-q", "-b", "main");
    git("config", "user.email", "t@example.com");
    git("config", "user.name", "T");
    writeFileSync(join(root, "f.txt"), "one\n");
    git("add", ".");
    git("commit", "-qm", "base");
    const baseSha = git("rev-parse", "HEAD");
    git("checkout", "-q", "-b", "feat");
    writeFileSync(join(root, "f.txt"), "two\n");
    git("add", ".");
    git("commit", "-qm", "candidate");
    const candidateSha = git("rev-parse", "HEAD");
    return { root, baseSha, candidateSha };
  }

  /** A real git repo with `base` → `candidate` on top, plus a sibling history. */
  function makeRepo(): { root: string; baseSha: string; candidateSha: string } {
    const root = mkdtempSync(join(tmpdir(), "repoos-0717-"));
    const git = (...args: string[]): string =>
      execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
    git("init", "-q", "-b", "main");
    git("config", "user.email", "t@example.com");
    git("config", "user.name", "T");
    writeFileSync(join(root, "f.txt"), "one\n");
    git("add", ".");
    git("commit", "-qm", "base");
    const baseSha = git("rev-parse", "HEAD");
    // A commit that makes the full history noticeably bigger than the delta.
    writeFileSync(join(root, "big.txt"), randomBytes(20_000).toString("hex"));
    git("add", ".");
    git("commit", "-qm", "fill");
    writeFileSync(join(root, "f.txt"), "two\n");
    git("add", ".");
    git("commit", "-qm", "candidate");
    const candidateSha = git("rev-parse", "HEAD");
    return { root, baseSha, candidateSha };
  }

  function listBundleRefs(bundlePath: string): string[] {
    return execFileSync("git", ["bundle", "list-heads", bundlePath], { encoding: "utf8" })
      .split("\n")
      .filter(Boolean)
      .map((l) => l.split(/\s+/)[1]);
  }

  /** A fake exec whose bundling is the real `git bundle create` (#0717). */
  function realBundleExec(over: Partial<RemoteExecDeps> = {}): RemoteExecDeps {
    const real = defaultRemoteExec().bundleRepo;
    return fakeExec({ bundleRepo: vi.fn((cwd, out, o) => real(cwd, out, o)), ...over });
  }

  it("bundles only the new commits when the host holds the candidate's base", async () => {
    const { root, baseSha, candidateSha } = makeRepo();
    try {
      const bundlePath = join(root, "candidate.bundle");
      // A real `git bundle create` (defaultRemoteExec), so the excludeRefs
      // handling is exercised against actual git semantics, not just mocked.
      const exec = realBundleExec({
        probeMirror: vi.fn(async () => ({
          exists: true,
          refs: { "refs/repoos/candidate": baseSha },
        })),
      });
      const res = await prepareCandidateUpload(exec, {
        host: HOST,
        bundlePath,
        remoteBundle: "~/.repoos-x.bundle",
        worktreePath: root,
        candidateSha,
        mirrorPath: MIRROR,
        emit: () => {},
      });

      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.partial).toBe(true);
      expect(res.baseSha).toBe(baseSha);
      // The bundle records the candidate ref but excludes the base commits:
      // `git bundle verify` proves the base is a prerequisite (must exist on
      // the host mirror), not carried in the bundle.
      const refs = listBundleRefs(bundlePath);
      expect(refs.some((r) => r.startsWith("refs/repoos/candidate"))).toBe(true);
      const verify = execFileSync("git", ["bundle", "verify", bundlePath], {
        cwd: root,
        encoding: "utf8",
      });
      expect(verify).toContain(baseSha);
      // The partial bundle is far smaller than the full-history one, and
      // smaller than the 200 KB payload commit it does not need to send.
      const fullPath = join(root, "full.bundle");
      execFileSync("git", ["bundle", "create", fullPath, "HEAD"], { cwd: root });
      expect(res.bundleBytes).toBeLessThan(statSync(fullPath).size);
      expect(res.bundleBytes).toBeLessThan(statSync(join(root, "big.txt")).size);
      expect(res.uploadSecs).toBeGreaterThanOrEqual(0);

      const bundleOpts = (exec.bundleRepo as ReturnType<typeof vi.fn>).mock.calls[0]?.[2] as {
        refs?: string[];
        excludeRefs?: string[];
      };
      expect(bundleOpts?.excludeRefs).toEqual([baseSha]);
      expect(bundleOpts?.refs?.some((r) => r.startsWith("refs/repoos/candidate"))).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("uses the common ancestor of cached candidate and runner main when no scope ref exists", async () => {
    const { root, baseSha, candidateSha } = makeScopedRepo();
    try {
      const git = (...args: string[]): string =>
        execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
      git("checkout", "-q", "main");
      writeFileSync(join(root, "main.txt"), "runner main advanced\n");
      git("add", ".");
      git("commit", "-qm", "advance runner main");
      const mainSha = git("rev-parse", "HEAD");

      const mirrorPath = join(root, "runner.git");
      git("init", "-q", "--bare", mirrorPath);
      git(
        "-C",
        mirrorPath,
        "fetch",
        root,
        `+${candidateSha}:refs/repoos/candidate`,
        `+${mainSha}:refs/heads/main`,
      );

      const probe = execFileSync("sh", ["-c", mirrorProbeCommand(mirrorPath)], {
        encoding: "utf8",
      });
      const mirror = parseMirrorProbeOutput(probe);
      expect(mirror.refs["refs/repoos/candidate"]).toBe(candidateSha);
      expect(mirror.refs["refs/repoos/scope"]).toBeUndefined();
      expect(mirror.refs[MIRROR_BASE_REF]).toBe(baseSha);

      const bundlePath = join(root, "candidate.bundle");
      const exec = realBundleExec({ probeMirror: vi.fn(async () => mirror) });
      const result = await prepareCandidateUpload(exec, {
        host: HOST,
        bundlePath,
        remoteBundle: "~/.repoos-x.bundle",
        worktreePath: root,
        candidateSha,
        changedRef: "main",
        changedBaseSha: mainSha,
        mirrorPath: MIRROR,
        emit: () => {},
      });

      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.partial).toBe(true);
      expect(result.baseSha).toBe(baseSha);
      expect(result.bundleBytes).toBeLessThan(10_000);
      const options = (exec.bundleRepo as ReturnType<typeof vi.fn>).mock.calls[0]?.[2] as {
        excludeRefs?: string[];
      };
      expect(options.excludeRefs).toEqual([baseSha]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("falls back to the full bundle when the host reports no mirror", async () => {
    const { root, candidateSha } = makeRepo();
    try {
      const bundlePath = join(root, "candidate.bundle");
      const exec = realBundleExec(); // probeMirror defaults to EMPTY_REMOTE_MIRROR
      const res = await prepareCandidateUpload(exec, {
        host: HOST,
        bundlePath,
        remoteBundle: "~/.repoos-x.bundle",
        worktreePath: root,
        candidateSha,
        mirrorPath: MIRROR,
        emit: () => {},
      });

      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.partial).toBe(false);
      expect(res.baseSha).toBeNull();
      const bundleOpts = (exec.bundleRepo as ReturnType<typeof vi.fn>).mock.calls[0]?.[2] as {
        excludeRefs?: string[];
      };
      expect(bundleOpts?.excludeRefs).toEqual([]);
      // A full-history bundle carries the base too.
      const refs = listBundleRefs(bundlePath);
      expect(refs.some((r) => r.startsWith("refs/repoos/candidate"))).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("never excludes a base the candidate does not descend from", async () => {
    const { root, candidateSha } = makeRepo();
    try {
      // An unrelated commit on the host mirror (a sibling line the candidate
      // does not contain). Excluding it would drop commits the bundle needs.
      execFileSync("git", ["checkout", "-q", "-b", "side", candidateSha], { cwd: root });
      writeFileSync(join(root, "side.txt"), "side\n");
      execFileSync("git", ["add", "."], { cwd: root });
      execFileSync("git", ["commit", "-qm", "side"], { cwd: root });
      const unrelated = execFileSync("git", ["rev-parse", "HEAD"], {
        cwd: root,
        encoding: "utf8",
      }).trim();
      execFileSync("git", ["checkout", "-q", "main"], { cwd: root });
      const exec = realBundleExec({
        probeMirror: vi.fn(async () => ({
          exists: true,
          refs: { "refs/repoos/scope": unrelated },
        })),
      });
      const bundlePath = join(root, "candidate.bundle");
      const res = await prepareCandidateUpload(exec, {
        host: HOST,
        bundlePath,
        remoteBundle: "~/.repoos-x.bundle",
        worktreePath: root,
        candidateSha,
        mirrorPath: MIRROR,
        emit: () => {},
      });
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.partial).toBe(false);
      expect(res.baseSha).toBeNull();
      const bundleOpts = (exec.bundleRepo as ReturnType<typeof vi.fn>).mock.calls[0]?.[2] as {
        excludeRefs?: string[];
      };
      expect(bundleOpts?.excludeRefs).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("ships the scope ref while still excluding a base the host holds", async () => {
    const { root, baseSha, candidateSha } = makeRepo();
    try {
      const mergeBase = execFileSync("git", ["merge-base", candidateSha, "main"], {
        cwd: root,
        encoding: "utf8",
      }).trim();
      const bundlePath = join(root, "candidate.bundle");
      const exec = realBundleExec({
        probeMirror: vi.fn(async () => ({
          exists: true,
          refs: { "refs/repoos/candidate": baseSha, "refs/repoos/scope": mergeBase },
        })),
      });
      const res = await prepareCandidateUpload(exec, {
        host: HOST,
        bundlePath,
        remoteBundle: "~/.repoos-x.bundle",
        worktreePath: root,
        candidateSha,
        changedRef: "main",
        changedBaseSha: mergeBase,
        mirrorPath: MIRROR,
        emit: () => {},
      });
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      // The base is a strict ancestor of both the candidate and the scope tip,
      // so a partial bundle is safe AND the scope ref travels alongside it.
      expect(res.partial).toBe(true);
      expect(res.baseSha).toBe(baseSha);
      const refs = listBundleRefs(bundlePath);
      expect(refs.some((r) => r.startsWith("refs/repoos/candidate"))).toBe(true);
      expect(refs.some((r) => r.startsWith("refs/repoos/scope"))).toBe(true);
      const bundleOpts = (exec.bundleRepo as ReturnType<typeof vi.fn>).mock.calls[0]?.[2] as {
        refs?: string[];
        excludeRefs?: string[];
      };
      expect(bundleOpts?.refs?.some((r) => r.startsWith("refs/repoos/scope"))).toBe(true);
      expect(bundleOpts?.excludeRefs).toEqual([baseSha]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("does not exclude a base equal to the scope tip (it would drop the scope ref)", async () => {
    const { root, baseSha, candidateSha } = makeScopedRepo();
    try {
      const mergeBase = execFileSync("git", ["merge-base", candidateSha, "main"], {
        cwd: root,
        encoding: "utf8",
      }).trim();
      expect(mergeBase).toBe(baseSha);
      const bundlePath = join(root, "candidate.bundle");
      // The host's only base IS the scope tip: excluding it would also exclude
      // the scope ref the runner needs, so the run must fall back to full.
      const exec = realBundleExec({
        probeMirror: vi.fn(async () => ({
          exists: true,
          refs: { "refs/repoos/candidate": baseSha },
        })),
      });
      const res = await prepareCandidateUpload(exec, {
        host: HOST,
        bundlePath,
        remoteBundle: "~/.repoos-x.bundle",
        worktreePath: root,
        candidateSha,
        changedRef: "main",
        changedBaseSha: mergeBase,
        mirrorPath: MIRROR,
        emit: () => {},
      });
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.baseSha).toBeNull();
      expect(res.partial).toBe(false);
      // The scope ref is still carried, so `--changed` resolves via the bundled base.
      const refs = listBundleRefs(bundlePath);
      expect(refs.some((r) => r.startsWith("refs/repoos/scope"))).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  describe("remote changed-test base (#1001)", () => {
    it("resolves the merge-base used by local changed-path selection", async () => {
      const { root, baseSha, candidateSha } = makeScopedRepo();
      try {
        const scope = await remoteChangedTestScope(root, "main", candidateSha);
        expect(scope).toMatchObject({ scoped: true, ref: baseSha, baseSha });
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });

    it("bundles refs/repoos/scope at the verified merge-base", async () => {
      const { root, baseSha, candidateSha } = makeScopedRepo();
      const bundlePath = join(root, "candidate.bundle");
      try {
        const scope = await remoteChangedTestScope(root, "main", candidateSha);
        if (!scope.scoped) throw new Error("expected scoped");
        const exec = realBundleExec({
          probeMirror: vi.fn(async () => EMPTY_REMOTE_MIRROR),
        });
        const upload = await prepareCandidateUpload(exec, {
          host: HOST,
          bundlePath,
          remoteBundle: "~/.repoos-x.bundle",
          worktreePath: root,
          candidateSha,
          changedRef: "main",
          changedBaseSha: scope.baseSha,
          mirrorPath: MIRROR,
          emit: () => {},
        });
        expect(upload.ok).toBe(true);
        if (!upload.ok) return;
        const scopeHead = execFileSync("git", ["bundle", "list-heads", bundlePath], {
          encoding: "utf8",
        })
          .split("\n")
          .find((line) => line.includes("refs/repoos/scope"));
        expect(scopeHead?.split(/\s+/)[0]).toBe(scope.baseSha);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });

    it("selects the same files with --changed main as with the verified merge-base sha", async () => {
      const { root, candidateSha } = makeScopedRepo();
      try {
        const scope = await remoteChangedTestScope(root, "main", candidateSha);
        if (!scope.scoped) throw new Error("expected scoped");
        // @ts-expect-error plain JS test helper
        const { resolveTestSelection } = await import("../../../scripts/select-test-files.mjs");
        const requireFromRepo = createRequire(join(process.cwd(), "package.json"));
        const vitest = join(requireFromRepo.resolve("vitest/package.json"), "..", "vitest.mjs");
        const config = join(root, "vitest.config.mjs");
        const local = resolveTestSelection(process.execPath, vitest, config, "main", [], root);
        const viaBase = resolveTestSelection(
          process.execPath,
          vitest,
          config,
          scope.baseSha,
          [],
          root,
        );
        expect(local.files, local.warning).not.toBeNull();
        expect(viaBase.files, viaBase.warning).not.toBeNull();
        expect(new Set(viaBase.files)).toEqual(new Set(local.files));
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }, 120_000);

    it("falls back to the full suite when the merge-base cannot be resolved", async () => {
      const { root, candidateSha } = makeScopedRepo();
      try {
        const scope = await remoteChangedTestScope(root, "not-a-ref", candidateSha);
        expect(scope.scoped).toBe(false);
        if (scope.scoped) throw new Error("expected full fallback");
        expect(scope.warning).toMatch(/full suite/i);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  });

  it("retries the upload instead of losing the whole run", async () => {
    const { root, candidateSha } = makeRepo();
    try {
      const bundlePath = join(root, "candidate.bundle");
      let calls = 0;
      const exec = fakeExec({
        uploadFile: vi.fn(async () => {
          calls++;
          return calls < 2 ? { ok: false, detail: "EPIPE" } : { ok: true };
        }),
      });
      const res = await prepareCandidateUpload(exec, {
        host: HOST,
        bundlePath,
        remoteBundle: "~/.repoos-x.bundle",
        worktreePath: root,
        candidateSha,
        mirrorPath: MIRROR,
        emit: () => {},
      });
      expect(res.ok).toBe(true);
      expect(calls).toBe(2);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("a partial bundle applies only to a mirror that holds its base (validate.sh contract)", async () => {
    const { root, baseSha, candidateSha } = makeRepo();
    try {
      // Build the partial bundle exactly as prepareCandidateUpload would.
      const bundlePath = join(root, "candidate.bundle");
      execFileSync("git", ["update-ref", "refs/repoos/candidate-x", candidateSha], { cwd: root });
      execFileSync(
        "git",
        ["bundle", "create", bundlePath, "refs/repoos/candidate-x", `^${baseSha}`],
        {
          cwd: root,
        },
      );

      // A fresh mirror (no base) cannot apply the partial bundle — this is the
      // fetch validate.sh does; it must fail rather than silently produce a
      // wrong tree, so RepoOS falls back to the full bundle on the next run.
      const fresh = join(root, "fresh.git");
      execFileSync("git", ["init", "-q", "--bare", fresh]);
      const failed = (() => {
        try {
          execFileSync(
            "git",
            [
              "-C",
              fresh,
              "fetch",
              "-q",
              "--no-tags",
              "--force",
              bundlePath,
              "+refs/repoos/candidate-x:refs/repoos/candidate",
            ],
            { stdio: "pipe" },
          );
          return false;
        } catch {
          return true;
        }
      })();
      expect(failed).toBe(true);

      // A mirror that already holds the base applies it and lands on the
      // candidate — and a wrong expected sha is detectable by rev-parse.
      const warm = join(root, "warm.git");
      execFileSync("git", ["init", "-q", "--bare", warm]);
      execFileSync("git", ["-C", warm, "fetch", "-q", root, baseSha], { stdio: "pipe" });
      execFileSync(
        "git",
        [
          "-C",
          warm,
          "fetch",
          "-q",
          "--no-tags",
          "--force",
          bundlePath,
          "+refs/repoos/candidate-x:refs/repoos/candidate",
        ],
        { stdio: "pipe" },
      );
      const mirrorSha = execFileSync(
        "git",
        ["-C", warm, "rev-parse", "--verify", "refs/repoos/candidate"],
        { encoding: "utf8" },
      ).trim();
      expect(mirrorSha).toBe(candidateSha);
      expect(mirrorSha).not.toBe(baseSha);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("reports the upload as failed (hostGone) after exhausting retries", async () => {
    const { root, candidateSha } = makeRepo();
    try {
      const bundlePath = join(root, "candidate.bundle");
      const exec = fakeExec({
        uploadFile: vi.fn(async () => ({ ok: false, detail: "Broken pipe" })),
      });
      const res = await prepareCandidateUpload(exec, {
        host: HOST,
        bundlePath,
        remoteBundle: "~/.repoos-x.bundle",
        worktreePath: root,
        candidateSha,
        mirrorPath: MIRROR,
        emit: () => {},
      });
      expect(res.ok).toBe(false);
      if (res.ok) return;
      expect(res.stage).toBe("upload");
      expect(res.hostGone).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("git bundle failure diagnostics and sizing", () => {
  it("reports a timeout in plain words even when git produced no output", () => {
    expect(bundleFailureDetail({ code: null, output: "", timedOut: true }, 300_000)).toBe(
      "git bundle timed out after 300 seconds",
    );
  });

  it("scales the bundle deadline with the object database and caps it", () => {
    expect(bundleTimeoutMs(0)).toBe(120_000);
    expect(bundleTimeoutMs(2 * 1024 * 1024)).toBe(121_000);
    expect(bundleTimeoutMs(Number.MAX_SAFE_INTEGER)).toBe(30 * 60_000);
  });

  it("sizes packed repositories and uses the maximum when object sizing fails", () => {
    expect(
      bundleTimeoutFromCountObjects({
        code: 0,
        output: "count: 0\nsize: 2048\nin-pack: 42\nsize-pack: 2048\n",
        timedOut: false,
      }),
    ).toBe(122_000);
    expect(bundleTimeoutFromCountObjects({ code: null, output: "", timedOut: true })).toBe(
      30 * 60_000,
    );
    expect(bundleTimeoutFromCountObjects({ code: 1, output: "", timedOut: false })).toBe(
      30 * 60_000,
    );
  });

  it("explains maintenance timeouts and empty-output failures", () => {
    expect(maintenanceFailureDetail({ code: null, output: "", timedOut: true }, 300_000)).toBe(
      "git automatic packing timed out after 300 seconds",
    );
    expect(maintenanceFailureDetail({ code: 2, output: "", timedOut: false }, 300_000)).toBe(
      "git automatic packing failed with exit code 2 and no output",
    );
  });

  it("creates a bundle after synchronous non-pruning maintenance on a packed repo", async () => {
    const root = mkdtempSync(join(tmpdir(), "repoos-bundle-maintenance-"));
    try {
      const git = (...args: string[]): string =>
        execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
      git("init", "-q", "-b", "main");
      git("config", "user.email", "t@example.com");
      git("config", "user.name", "T");
      writeFileSync(join(root, "content.txt"), "packed object database\n");
      git("add", ".");
      git("commit", "-qm", "candidate");
      git("gc", "--aggressive", "--prune=never");

      const bundlePath = join(root, "candidate.bundle");
      const result = await defaultRemoteExec().bundleRepo(root, bundlePath);

      expect(result).toEqual({ ok: true });
      expect(
        execFileSync("git", ["bundle", "list-heads", bundlePath], { encoding: "utf8" }),
      ).toContain(git("rev-parse", "HEAD"));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("upload progress heartbeat (#0782)", () => {
  const HOST: RemoteHost = { ip: "203.0.113.9", user: "root" };
  const MIRROR = "~/.repoos-cache/repo-deadbeef.git";

  /** A real git repo so the bundle has a real, non-zero size. */
  function makeRepo(): { root: string; candidateSha: string } {
    const root = mkdtempSync(join(tmpdir(), "repoos-0782-"));
    const git = (...args: string[]): string =>
      execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
    git("init", "-q", "-b", "main");
    git("config", "user.email", "t@example.com");
    git("config", "user.name", "T");
    writeFileSync(join(root, "f.txt"), "one\n");
    git("add", ".");
    git("commit", "-qm", "base");
    writeFileSync(join(root, "f.txt"), "two\n");
    git("add", ".");
    git("commit", "-qm", "candidate");
    return { root, candidateSha: git("rev-parse", "HEAD") };
  }

  function realBundleExec(over: Partial<RemoteExecDeps> = {}): RemoteExecDeps {
    const real = defaultRemoteExec().bundleRepo;
    return fakeExec({ bundleRepo: vi.fn((cwd, out, o) => real(cwd, out, o)), ...over });
  }

  it("fires every few seconds during a slow upload so the stall timer resets", async () => {
    const { root, candidateSha } = makeRepo();
    try {
      const bundlePath = join(root, "candidate.bundle");
      const progress: UploadProgressInfo[] = [];
      const emitted: string[] = [];
      let completed = 0;
      // A slow transfer: slower than several heartbeat ticks.
      const exec = realBundleExec({
        uploadFile: vi.fn(async () => {
          await new Promise((r) => setTimeout(r, 75));
          return { ok: true };
        }),
      });
      const res = await prepareCandidateUpload(exec, {
        host: HOST,
        bundlePath,
        remoteBundle: "~/.repoos-x.bundle",
        worktreePath: root,
        candidateSha,
        mirrorPath: MIRROR,
        emit: (s) => emitted.push(s),
        onUploadProgress: (info) => progress.push({ ...info }),
        uploadProgressIntervalMs: 10,
        onUploadComplete: () => completed++,
      });
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      // The heartbeat fired repeatedly while the bytes moved.
      expect(progress.length).toBeGreaterThanOrEqual(2);
      for (const p of progress) {
        expect(p.bundleBytes).toBe(res.bundleBytes);
        expect(p.bundleBytes).toBeGreaterThan(0);
        expect(p.attempt).toBe(1);
        expect(p.bytesSent).toBeGreaterThanOrEqual(0);
        expect(p.stageElapsedSecs).toBeGreaterThanOrEqual(0);
      }
      expect(emitted.some((s) => s.includes("[uploading bundle"))).toBe(true);
      // Completion fired exactly once, when the transfer landed.
      expect(completed).toBe(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("stays silent on a fast upload that finishes before the first tick", async () => {
    const { root, candidateSha } = makeRepo();
    try {
      const bundlePath = join(root, "candidate.bundle");
      const progress: unknown[] = [];
      const emitted: string[] = [];
      let completed = 0;
      const exec = realBundleExec();
      const res = await prepareCandidateUpload(exec, {
        host: HOST,
        bundlePath,
        remoteBundle: "~/.repoos-x.bundle",
        worktreePath: root,
        candidateSha,
        mirrorPath: MIRROR,
        emit: (s) => emitted.push(s),
        onUploadProgress: (info) => progress.push(info),
        uploadProgressIntervalMs: 60_000,
        onUploadComplete: () => completed++,
      });
      expect(res.ok).toBe(true);
      expect(progress).toEqual([]);
      expect(emitted.some((s) => s.includes("[uploading bundle"))).toBe(false);
      // Completion still fires — the transfer landed, heartbeats or not.
      expect(completed).toBe(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("propagates a stalled upload abort from exec.uploadFile (#0917)", async () => {
    const { root, candidateSha } = makeRepo();
    try {
      const exec = fakeExec({
        uploadFile: vi.fn(async () => ({
          ok: false,
          detail: "upload stalled (no progress for 90s)",
          aborted: true,
        })),
      });
      const res = await prepareCandidateUpload(exec, {
        host: HOST,
        bundlePath: join(root, "candidate.bundle"),
        remoteBundle: "~/.repoos-x.bundle",
        worktreePath: root,
        candidateSha,
        mirrorPath: MIRROR,
        emit: () => {},
      });
      expect(res.ok).toBe(false);
      if (res.ok) return;
      expect(res.stage).toBe("upload");
      expect(res.detail).toContain("stalled");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("fires completion once after a retried upload, never on failure", async () => {
    const { root, candidateSha } = makeRepo();
    try {
      // First attempt fails, retry succeeds: completion fires exactly once.
      const bundlePath = join(root, "candidate.bundle");
      let calls = 0;
      let completed = 0;
      const exec = fakeExec({
        uploadFile: vi.fn(async () => {
          calls++;
          return calls < 2 ? { ok: false, detail: "EPIPE" } : { ok: true };
        }),
      });
      const res = await prepareCandidateUpload(exec, {
        host: HOST,
        bundlePath,
        remoteBundle: "~/.repoos-x.bundle",
        worktreePath: root,
        candidateSha,
        mirrorPath: MIRROR,
        emit: () => {},
        onUploadComplete: () => completed++,
      });
      expect(res.ok).toBe(true);
      expect(calls).toBe(2);
      expect(completed).toBe(1);

      // An upload that never lands never completes.
      let failedCompleted = 0;
      const failing = fakeExec({
        uploadFile: vi.fn(async () => ({ ok: false, detail: "Broken pipe" })),
      });
      const failed = await prepareCandidateUpload(failing, {
        host: HOST,
        bundlePath,
        remoteBundle: "~/.repoos-x.bundle",
        worktreePath: root,
        candidateSha,
        mirrorPath: MIRROR,
        emit: () => {},
        onUploadComplete: () => failedCompleted++,
      });
      expect(failed.ok).toBe(false);
      expect(failedCompleted).toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("validate.sh compatibility (#0725)", () => {
  it("parses mirror support from the prerequisite probe", () => {
    expect(
      parseValidateScriptMirrorSupport(`${RUNNER_SCRIPT_MIRROR_TOKEN}=1\n${PREREQ_OK_TOKEN}`),
    ).toBe(true);
    expect(parseValidateScriptMirrorSupport(`${RUNNER_SCRIPT_MIRROR_TOKEN}=0`)).toBe(false);
    expect(parseValidateScriptMirrorSupport(PREREQ_OK_TOKEN)).toBe(false);
  });

  it("parses project-command support from the host probe", () => {
    expect(parseValidateScriptCommandSupport(`${RUNNER_SCRIPT_COMMAND_TOKEN}=1`)).toBe(true);
    expect(parseValidateScriptCommandSupport(`${RUNNER_SCRIPT_COMMAND_TOKEN}=0`)).toBe(false);
    expect(parseValidateScriptCommandSupport(PREREQ_OK_TOKEN)).toBe(false);
  });

  it("detects bundle transport mismatches for a single legacy retry", () => {
    expect(
      isRunnerBundleTransportMismatch(
        "warning: You appear to have cloned an empty repository.",
        128,
      ),
    ).toBe(true);
    expect(
      isRunnerBundleTransportMismatch(
        "[validate] FATAL: could not fetch bundle into the mirror",
        3,
      ),
    ).toBe(true);
    expect(isRunnerBundleTransportMismatch("1 test failed\nFAIL x", 1)).toBe(false);
  });

  it("uses a HEAD bundle and a four-argument validate call for legacy hosts", async () => {
    const root = mkdtempSync(join(tmpdir(), "repoos-0725-"));
    try {
      const git = (...args: string[]): string =>
        execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
      git("init", "-q", "-b", "main");
      git("config", "user.email", "t@example.com");
      git("config", "user.name", "T");
      writeFileSync(join(root, "f.txt"), "one\n");
      git("add", ".");
      git("commit", "-qm", "c");
      const candidateSha = git("rev-parse", "HEAD");
      const bundlePath = join(root, "candidate.bundle");
      const exec = fakeExec({
        bundleRepo: vi.fn((cwd, out, o) => defaultRemoteExec().bundleRepo(cwd, out, o)),
      });
      const res = await prepareCandidateUpload(exec, {
        host: { ip: "203.0.113.9", user: "root" },
        bundlePath,
        remoteBundle: "~/.repoos-x.bundle",
        worktreePath: root,
        candidateSha,
        mirrorPath: "~/.repoos-cache/x.git",
        incrementalUpload: false,
        emit: () => {},
      });
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.mirrorPath).toBe("");
      const refs = execFileSync("git", ["bundle", "list-heads", bundlePath], {
        encoding: "utf8",
      });
      expect(refs).toContain("HEAD");
      const legacyCall = validateScriptArgs("~/.b", candidateSha, "~/.art", "main");
      expect(legacyCall).toContain('REPOOS_VALIDATE_SCRIPT="$HOME/.local/bin/repoos-validate"');
      expect(legacyCall).toContain("REPOOS_VALIDATE_SCRIPT='/opt/repoos/validate.sh'");
      expect(legacyCall).toContain(`"$REPOOS_VALIDATE_SCRIPT" ~/.b ${candidateSha} ~/.art 'main'`);
      expect(legacyCall).not.toContain("repoos-cache");
      expect(validateScriptArgs("~/.b", candidateSha, "~/.art", "main", "~/.mirror")).toContain(
        `"$HOME"/'.mirror'`,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("formats a one-line install command for the host owner", () => {
    const cmd = validateScriptInstallCommand("nick", "bee");
    expect(cmd).toContain("nick@bee");
    expect(cmd).toContain("~/.local/bin/repoos-validate");
    expect(cmd).not.toContain("sudo");
    expect(validateScriptInstallCommand("nick", "mini", "native")).toContain(
      "validate-macos.sh ~/.local/bin/repoos-validate",
    );
  });
});

describe("remote mirror helpers (#0717)", () => {
  it("parses candidate, scope and common-base refs from a MIRROR=1 probe", () => {
    const out = "MIRROR=1\n" + "a".repeat(40) + "\n-\n" + "c".repeat(40) + "\n";
    const state = parseMirrorProbeOutput(out);
    expect(state.exists).toBe(true);
    expect(state.refs["refs/repoos/candidate"]).toBe("a".repeat(40));
    expect(state.refs["refs/repoos/scope"]).toBeUndefined();
    expect(state.refs[MIRROR_BASE_REF]).toBe("c".repeat(40));
  });

  it("treats a missing mirror or a failed probe as no mirror", () => {
    expect(parseMirrorProbeOutput("MIRROR=0").exists).toBe(false);
    expect(parseMirrorProbeOutput("").exists).toBe(false);
    expect(EMPTY_REMOTE_MIRROR).toEqual({ exists: false, refs: {} });
  });

  it("derives a stable, distinct mirror path per repo root", () => {
    const a = remoteMirrorPath("/Users/x/opex");
    const b = remoteMirrorPath("/Users/y/opex");
    expect(a).toMatch(/^~\/\.repoos-cache\/opex-[0-9a-f]{8}\.git$/);
    expect(a).not.toBe(b);
    expect(remoteMirrorPath("/Users/x/opex")).toBe(a);
  });

  it("resolves a home-relative mirror path consistently when HOME contains spaces", () => {
    const home = mkdtempSync(join(tmpdir(), "repoos mirror home "));
    const mirrorPath = remoteMirrorPath("/Users/x/a repo; [test]");
    const absoluteMirror = join(home, mirrorPath.slice(2));
    try {
      execFileSync("git", ["init", "--bare", absoluteMirror], { stdio: "ignore" });
      const blobSha = execFileSync(
        "git",
        ["--git-dir", absoluteMirror, "hash-object", "-w", "--stdin"],
        {
          encoding: "utf8",
          input: "candidate ref only",
        },
      ).trim();
      execFileSync("git", [
        "--git-dir",
        absoluteMirror,
        "update-ref",
        "refs/repoos/candidate",
        blobSha,
      ]);

      const probe = execFileSync("sh", ["-c", mirrorProbeCommand(mirrorPath)], {
        encoding: "utf8",
        env: { ...process.env, HOME: home },
      });
      const state = parseMirrorProbeOutput(probe);
      expect(state.exists).toBe(true);
      expect(state.refs["refs/repoos/candidate"]).toBe(blobSha);
      expect(state.refs["refs/repoos/scope"]).toBeUndefined();

      const args = validateScriptArgs(
        "~/.bundle",
        "a".repeat(40),
        "~/.artifacts",
        undefined,
        mirrorPath,
      ).replace(/^.*; "\$REPOOS_VALIDATE_SCRIPT" /, "");
      const passedMirror = execFileSync("sh", ["-c", `set -- ${args}; printf '%s' "$5"`], {
        encoding: "utf8",
        env: { ...process.env, HOME: home },
      });
      expect(passedMirror).toBe(absoluteMirror);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

// 2026-10-07: handoff/close-out pass a mirror path but no changed ref. The mirror
// must stay in $5, so $4 is an empty placeholder (it used to land in $4, the host
// script saw no mirror and cloned the ref-only bundle: "cloned an empty repository").
describe("validateScriptArgs positional layout", () => {
  const sha = "a".repeat(40);
  it("keeps the mirror path in $5 when there is no changed ref", () => {
    const command = validateScriptArgs("~/.b", sha, "~/.art", undefined, "~/.mirror");
    expect(command).toContain('"$REPOOS_VALIDATE_SCRIPT" ~/.b');
    expect(command).toContain(`${sha} ~/.art '' "$HOME"/'.mirror'`);
  });
  it("keeps the changed ref in $4 and the mirror in $5", () => {
    const command = validateScriptArgs("~/.b", sha, "~/.art", "main", "~/.mirror");
    expect(command).toContain('"$REPOOS_VALIDATE_SCRIPT" ~/.b');
    expect(command).toContain(`${sha} ~/.art 'main' "$HOME"/'.mirror'`);
  });
  it("sends the legacy 3-argument call when neither is set", () => {
    const command = validateScriptArgs("~/.b", sha, "~/.art");
    expect(command).toContain('"$REPOOS_VALIDATE_SCRIPT" ~/.b');
    expect(command).toContain(`${sha} ~/.art`);
    expect(command).not.toContain("''");
  });

  it("carries the canonical capture context as a shell env prelude (#0854)", () => {
    const canonical = {
      task: { body: "MARKER_BODY", area: "core" },
      config: {},
      plan: { entries: [], errors: [], skips: [], collapsed: [] },
    };
    const cmd = validateScriptArgs("~/.b", sha, "~/.art", undefined, undefined, {
      operation: "shots",
      branch: "feat/x",
      taskId: "0854",
      canonical,
    });
    expect(cmd).toContain("REPOOS_BROWSER_CAPTURE_MODE='shots'");
    const token = cmd.match(/REPOOS_BROWSER_CAPTURE_CANONICAL=(\S+)/)?.[1];
    expect(token).toBeTruthy();
    // shellQuote wraps the JSON in single quotes and escapes embedded ones.
    const json = token!.replace(/^'(.*)'$/, "$1").replace(/'\\''/g, "'");
    expect(JSON.parse(json)).toEqual(canonical);
  });

  it("exports the run environment through the generated shell command", () => {
    const home = mkdtempSync(join(tmpdir(), "repoos-validate-args-home-"));
    const runner = join(home, ".local", "bin", "repoos-validate");
    mkdirSync(join(home, ".local", "bin"), { recursive: true });
    writeFileSync(
      runner,
      [
        "#!/bin/sh",
        'printf \'%s\\n\' "$REPOOS_VALIDATION_COMMAND" "$REPOOS_CONTAINER" "$REPOOS_SLOT" "$REPOOS_CACHE_VOLUME" "$REPOOS_CI_IMAGE" "$REPOOS_CHECK_PROFILE" "$REPOOS_OFFLOAD_BROWSER_STEPS" "$REPOOS_BROWSER_CAPTURE_MODE" "$REPOOS_BROWSER_CAPTURE_TASK" "$REPOOS_BROWSER_CAPTURE_BRANCH" "$REPOOS_BROWSER_CAPTURE_ENTRY" "$REPOOS_BROWSER_CAPTURE_CANONICAL" "$@" > "$HOME/result"',
        "",
      ].join("\n"),
      { mode: 0o755 },
    );
    try {
      const command = exportRemoteEnvironment(
        [
          "REPOOS_VALIDATION_COMMAND='scripts/ci-remote.sh && echo done'",
          "REPOOS_CONTAINER='repoos-validate-test'",
          "REPOOS_SLOT='2'",
          "REPOOS_CACHE_VOLUME='repoos-cache-test'",
          "REPOOS_CI_IMAGE='tiao-ci'",
          "REPOOS_CHECK_PROFILE='full'",
          "REPOOS_OFFLOAD_BROWSER_STEPS='1'",
        ],
        validateScriptArgs(
          "/tmp/candidate.bundle",
          "a".repeat(40),
          "/tmp/artifacts",
          undefined,
          undefined,
          {
            operation: "shots",
            branch: "feat/capture",
            taskId: "1160",
            entry: {
              target: "default",
              route: "/settings",
              provenance: { kind: "declared", label: "settings" },
            },
            canonical: {
              task: { body: "Tiao fixture", area: "core" },
              config: {},
              plan: { entries: [], errors: [], skips: [], collapsed: [] },
            },
          },
        ),
      );
      execFileSync("bash", ["-c", command], {
        encoding: "utf8",
        env: { ...process.env, HOME: home },
      });
      expect(readFileSync(join(home, "result"), "utf8").trim().split("\n")).toEqual([
        "scripts/ci-remote.sh && echo done",
        "repoos-validate-test",
        "2",
        "repoos-cache-test",
        "tiao-ci",
        "full",
        "1",
        "shots",
        "1160",
        "feat/capture",
        '{"target":"default","route":"/settings","provenance":{"kind":"declared","label":"settings"}}',
        '{"task":{"body":"Tiao fixture","area":"core"},"config":{},"plan":{"entries":[],"errors":[],"skips":[],"collapsed":[]}}',
        "/tmp/candidate.bundle",
        "a".repeat(40),
        "/tmp/artifacts",
      ]);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
