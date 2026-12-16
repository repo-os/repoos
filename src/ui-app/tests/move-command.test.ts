import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const child = vi.hoisted(() => ({ spawnSync: vi.fn(), execFileSync: vi.fn() }));
const project = vi.hoisted(() => ({ root: "", tasks: [] as unknown[] }));
const services = vi.hoisted(() => ({
  checkHealth: vi.fn(),
  getServiceStatus: vi.fn(),
  stopService: vi.fn(),
  startService: vi.fn(),
}));
vi.mock("node:child_process", async (importOriginal) => {
  const actual = (await importOriginal()) as typeof import("node:child_process") & {
    default: typeof import("node:child_process");
  };
  const mocked = {
    ...actual.default,
    spawnSync: child.spawnSync,
    execFileSync: child.execFileSync,
  };
  return {
    ...actual,
    default: mocked,
    spawnSync: child.spawnSync,
    execFileSync: child.execFileSync,
  };
});
vi.mock("../../core/config.js", () => ({
  boardRoot: () => ({ root: project.root }),
  loadConfig: () => ({
    root: project.root,
    cacheDir: "runtime/cache",
    workDir: "records",
    inputsDir: "source-inputs",
    servePort: undefined,
  }),
  resolveServePort: () => 43127,
}));
vi.mock("../../core/repoos.js", () => ({
  createRepoOS: () => ({ getTasks: () => project.tasks }),
}));
vi.mock("../../server/close-out-lock.js", () => ({ isTaskClosingOut: () => false }));
vi.mock("../../core/service-manager.js", () => services);

import { buildIncompleteDestinationCleanupScript, cmdMove } from "../../commands/move.js";

describe("repoos move", () => {
  let root: string;
  let error: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    root = mkdtempSync(join(tmpdir(), "repoos-move-test-"));
    project.root = root;
    project.tasks = [];
    mkdirSync(join(root, "runtime/cache"), { recursive: true });
    mkdirSync(join(root, "records/.attachments"), { recursive: true });
    mkdirSync(join(root, "source-inputs/.attachments"), { recursive: true });
    writeFileSync(join(root, ".env"), "TOKEN=fake\n");
    services.getServiceStatus.mockResolvedValue({ status: "running" });
    services.checkHealth.mockResolvedValue({ ok: true });
    services.stopService.mockResolvedValue({ ok: true });
    services.startService.mockResolvedValue({ ok: true });
    child.spawnSync.mockImplementation(() => ({ status: 0, stdout: "", stderr: "" }));
    child.execFileSync.mockImplementation((_bin: string, argv: string[]) => {
      const key = argv.join(" ");
      if (key === "remote get-url origin") return "https://example.test/repo.git\n";
      if (key === "branch --show-current") return "main\n";
      if (key === "rev-parse HEAD") return "abc123\n";
      if (key === "status --porcelain") return "";
      if (key === "worktree list --porcelain") return `worktree ${root}\nbranch refs/heads/main\n`;
      if (key === "ls-remote origin refs/heads/main") return "abc123\trefs/heads/main\n";
      if (argv[0] === "-sk") return "1000\t" + root;
      throw new Error(`unexpected exec: ${key}`);
    });
    vi.spyOn(console, "log").mockImplementation(() => {});
    error = vi.spyOn(console, "error").mockImplementation(() => {});
    process.exitCode = 0;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(root, { recursive: true, force: true });
    process.exitCode = 0;
  });

  it("refuses active tasks before contacting SSH or rsync", async () => {
    project.tasks = [{ id: "0042", title: "Busy", status: "active" }];
    await cmdMove(["prepare", "nick@host:/srv/project"]);
    expect(error.mock.calls.flat().join(" ")).toContain("#0042 Busy (active)");
    expect(child.spawnSync).not.toHaveBeenCalled();
  });

  it("quotes hostile paths, copies configured state paths, and pins the destination port", async () => {
    const path = "/srv/p$(touch /tmp/pwn)'$HOME`echo nope`";
    await cmdMove(["prepare", `nick@host:${path}`]);
    const calls = child.spawnSync.mock.calls as unknown as [string, string[]][];
    const sshCalls = calls.filter(([bin]) => bin === "ssh");
    expect(sshCalls.length).toBeGreaterThan(0);
    expect(sshCalls.every(([, argv]) => argv[0] === "--")).toBe(true);
    const remoteScripts = sshCalls.map(([, argv]) => argv[2]).join("\n");
    expect(remoteScripts).toContain("PATH=");
    expect(remoteScripts).toContain("$HOME/.bun/bin");
    expect(remoteScripts).toContain("'\\''");
    expect(remoteScripts).toContain("servePort = 43127");
    expect(remoteScripts).toContain("bun git rsync repoos");
    expect(remoteScripts).toContain("Destination free disk:");
    const rsyncCalls = calls.filter(([bin]) => bin === "rsync").map(([, argv]) => argv.join(" "));
    expect(rsyncCalls[0]).toContain("-rt");
    expect(rsyncCalls[0]).not.toContain("--chmod");
    expect(rsyncCalls.some((args) => args.includes("records/.attachments"))).toBe(true);
    expect(rsyncCalls.some((args) => args.includes("source-inputs/.attachments"))).toBe(true);
    expect(rsyncCalls.some((args) => args.includes("runtime/cache"))).toBe(true);
  });

  it("stops and rechecks source idleness before state transfer", async () => {
    services.stopService.mockImplementation(async () => {
      project.tasks = [{ id: "0051", title: "Started during clone", status: "active" }];
      return { ok: true };
    });
    await cmdMove(["prepare", "nick@host:/srv/project"]);
    expect(error.mock.calls.flat().join(" ")).toContain("#0051 Started during clone (active)");
    expect(services.startService).toHaveBeenCalledOnce();
    expect(child.spawnSync.mock.calls.some(([, argv]) => argv?.includes("runtime/cache/"))).toBe(
      false,
    );
  });

  it("stops the source before snapshot transfer and restores after destination setup failure", async () => {
    child.spawnSync.mockImplementation((bin: string, argv: string[]) => {
      if (bin === "ssh" && argv.join(" ").includes("repoos service install"))
        return { status: 1, stdout: "", stderr: "failed" };
      return { status: 0, stdout: "", stderr: "" };
    });
    await cmdMove(["prepare", "nick@host:/srv/project"]);
    expect(services.stopService).toHaveBeenCalledOnce();
    expect(services.startService).toHaveBeenCalledOnce();
    const calls = child.spawnSync.mock.calls as unknown as [string, string[]][];
    const stateCopyIndex = calls.findIndex(
      ([bin, argv]) => bin === "rsync" && argv.some((arg) => arg.includes("runtime/cache")),
    );
    expect(stateCopyIndex).toBeGreaterThan(-1);
    expect(services.stopService.mock.invocationCallOrder[0]).toBeLessThan(
      child.spawnSync.mock.invocationCallOrder[stateCopyIndex]!,
    );
  });

  it("does not block rollback on source tasks and checks destination idleness first", async () => {
    project.tasks = [{ id: "0009", title: "Source active", status: "active" }];
    await cmdMove(["rollback", "nick@host:/srv/project"]);
    const calls = child.spawnSync.mock.calls as unknown as [string, string[]][];
    expect(calls[0]![1]![2]).toContain("service stop");
    expect(calls[1]![1]![2]).toContain("move check-idle");
    expect(child.spawnSync).toHaveBeenCalledTimes(2);
    expect(services.startService).toHaveBeenCalledOnce();
    expect(services.checkHealth).toHaveBeenCalledOnce();
  });

  it("does not start the source if the destination refuses to stop", async () => {
    child.spawnSync.mockReturnValueOnce({ status: 1, stdout: "", stderr: "busy" });
    await cmdMove(["rollback", "nick@host:/srv/project"]);
    expect(child.spawnSync).toHaveBeenCalledTimes(1);
    expect(services.startService).not.toHaveBeenCalled();
  });

  it("checks that the source service exists before stopping the rollback destination", async () => {
    services.getServiceStatus.mockResolvedValue(null);
    await cmdMove(["rollback", "nick@host:/srv/project"]);
    expect(error.mock.calls.flat().join(" ")).toContain("source service is not installed");
    expect(child.spawnSync).not.toHaveBeenCalled();
  });

  it("removes a newly cloned destination when the private env transfer fails", async () => {
    child.spawnSync.mockImplementation((bin: string) => {
      if (bin === "rsync") return { status: 1, stdout: "", stderr: "copy failed" };
      return { status: 0, stdout: "", stderr: "" };
    });
    await cmdMove(["prepare", "nick@host:/srv/project"]);
    const calls = child.spawnSync.mock.calls as unknown as [string, string[]][];
    expect(
      calls.some(
        ([bin, argv]) =>
          bin === "ssh" && argv[2]?.includes("rm -rf --") && argv[2]?.includes("/srv/project"),
      ),
    ).toBe(true);
    expect(error.mock.calls.flat().join(" ")).toContain("Incomplete destination removed");
  });

  it("reaches rm when no service is installed and stop and remove fail", async () => {
    const destination = join(root, "incomplete destination");
    mkdirSync(destination);
    writeFileSync(join(destination, ".env"), "TOKEN=fake\n");
    const cleanup = buildIncompleteDestinationCleanupScript(destination);
    const actualChildProcess = await vi.importActual<typeof import("node:child_process")>(
      "node:child_process",
    );
    const result = actualChildProcess.spawnSync(
      "sh",
      ["-c", `repoos() { if [ "$2" = status ]; then return 0; fi; return 1; }; ${cleanup}`],
      { encoding: "utf8" },
    );

    expect(result.status).toBe(0);
    expect(existsSync(destination)).toBe(false);
  });

  it("restarts destination when its stopped idle check finds active work", async () => {
    child.spawnSync.mockImplementation((bin: string, argv: string[]) => {
      if (bin === "ssh" && argv[2]?.includes("move check-idle"))
        return { status: 1, stdout: "", stderr: "busy" };
      return { status: 0, stdout: "", stderr: "" };
    });
    await cmdMove(["rollback", "nick@host:/srv/project"]);
    const calls = child.spawnSync.mock.calls as unknown as [string, string[]][];
    expect(calls[0]![1]![2]).toContain("service stop");
    expect(calls[2]![1]![2]).toContain("service start");
    expect(services.startService).not.toHaveBeenCalled();
  });

  it("reports failed source recovery accurately", async () => {
    child.spawnSync.mockImplementation((bin: string, argv: string[]) => {
      if (bin === "ssh" && argv.join(" ").includes("repoos service install"))
        return { status: 1, stdout: "", stderr: "failed" };
      return { status: 0, stdout: "", stderr: "" };
    });
    services.startService.mockResolvedValue({ ok: false, error: "launchd refused" });
    await cmdMove(["prepare", "nick@host:/srv/project"]);
    expect(error.mock.calls.flat().join(" ")).toContain("Could not restore source service");
    expect(error.mock.calls.flat().join(" ")).not.toContain("Source service was restored;");
  });
});
