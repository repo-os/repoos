import { afterEach, describe, expect, it, vi } from "vitest";
import { RepoOsApi } from "../cli/repoos-api.js";
import { cmdDriver, parseWakeKeyArgs, readWakeKeyFromStdin } from "./driver.js";

const brief = {
  generatedAt: "2026-12-12T00:00:00Z",
  sinceTag: null,
  automationPaused: false,
  approvalEnabled: false,
  recommendations: [],
  tasksByStatus: [],
  heldTasks: [],
  mergedSinceTag: [],
  runningAgents: [],
  queuedCloseOuts: [],
  failedCloseOuts: [],
  recentCloseOutOutcomes: [],
  hosts: [],
  runs: { recentRuns: 0, failed: 0, hung: 0, slowRuns: [] },
  configChanges: { baseline: null, changes: [], changedKeys: [] },
  rules: [],
};
afterEach(() => vi.restoreAllMocks());

describe("driver CLI", () => {
  it("reads wake keys from stdin and rejects argv secrets while accepting --port", () => {
    expect(readWakeKeyFromStdin(() => "  sk-fake-from-stdin\n")).toBe("sk-fake-from-stdin");
    expect(parseWakeKeyArgs(["wake-key", "grok-build", "sk-argv-secret"]).error).toContain(
      "cannot be passed",
    );
    expect(parseWakeKeyArgs(["wake-key", "grok-build", "--port", "7331"])).toEqual({ port: 7331 });
  });

  it("refuses a wake key passed as an argument before contacting RepoOS", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await cmdDriver(["wake-key", "grok-build", "sk-argv-secret"])).toBe(1);
    expect(err.mock.calls.flat().join(" ")).toContain("cannot be passed");
  });

  it.each([
    [null, "Driver: no driver"],
    [
      { name: "Claude", lastSeen: "2026-12-12T00:00:00Z" },
      "Driver: Claude · last seen 2026-12-12T00:00:00Z",
    ],
  ])("renders the optional driver and watch tip", async (driver, expected) => {
    vi.spyOn(RepoOsApi.prototype, "health").mockResolvedValue(true);
    vi.spyOn(RepoOsApi.prototype, "requestOk").mockResolvedValue({ ...brief, driver } as never);
    const out = vi.spyOn(console, "log").mockImplementation(() => {});
    expect(await cmdDriver(["brief"])).toBe(0);
    const text = out.mock.calls.flat().join("\n");
    expect(text).toContain(expected);
    const watchTip =
      "Run `repoos watch --needs-driver` in the background instead of polling; use `--as <name>` so the board knows you are driving.";
    if (driver) expect(text).not.toContain(watchTip);
    else expect(text).toContain(watchTip);
  });

  it("omits watch instructions when a durable wake is active", async () => {
    vi.spyOn(RepoOsApi.prototype, "health").mockResolvedValue(true);
    vi.spyOn(RepoOsApi.prototype, "requestOk").mockResolvedValue({
      ...brief,
      driver: { name: "Grok", lastSeen: "2026-12-12T00:00:00Z" },
      driverWakeActive: true,
    } as never);
    const out = vi.spyOn(console, "log").mockImplementation(() => {});
    expect(await cmdDriver(["brief"])).toBe(0);
    expect(out.mock.calls.flat().join("\n")).not.toContain("repoos watch --needs-driver");
  });

  it("sends register and unregister commands", async () => {
    vi.spyOn(RepoOsApi.prototype, "health").mockResolvedValue(true);
    const request = vi.spyOn(RepoOsApi.prototype, "requestOk").mockResolvedValue({});
    vi.spyOn(console, "log").mockImplementation(() => {});
    expect(await cmdDriver(["register", "--as", "Claude"])).toBe(0);
    expect(await cmdDriver(["unregister"])).toBe(0);
    expect(request).toHaveBeenNthCalledWith(1, "POST", "/api/driver/register", { name: "Claude" });
    expect(request).toHaveBeenNthCalledWith(2, "POST", "/api/driver/unregister", {});
  });

  it("registers Claude inbox and session-status details from the target session", async () => {
    vi.stubEnv("CLAUDE_CODE_MESSAGING_SOCKET", "/tmp/claude-target.sock");
    vi.stubEnv("CLAUDE_CODE_MESSAGING_TOKEN", "fake-token");
    vi.stubEnv("CLAUDE_CONFIG_DIR", "/tmp/claude-config");
    vi.spyOn(RepoOsApi.prototype, "health").mockResolvedValue(true);
    const request = vi.spyOn(RepoOsApi.prototype, "requestOk").mockResolvedValue({});
    vi.spyOn(console, "log").mockImplementation(() => {});

    expect(await cmdDriver(["register", "--wake", "claude-rc:my-session"])).toBe(0);
    expect(request).toHaveBeenCalledWith("POST", "/api/driver/register", {
      wakeMethod: "claude-rc:my-session",
      wakeEndpoint: {
        socketPath: "/tmp/claude-target.sock",
        token: "fake-token",
        sessionRegistryPath: "/tmp/claude-config/sessions",
      },
    });
  });
});
