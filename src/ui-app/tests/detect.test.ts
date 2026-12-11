import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import {
  detectAgents,
  isAppBundleBinary,
  isDesktopOutputSignature,
  KNOWN_AGENTS,
  resolveBinary,
  resolveAgentBinary,
  agentBinaryEnv,
  type KnownAgent,
} from "../../core/detect";
import { AGENT_CLIS } from "../../core/config";
import { startServer } from "../../server/server";

const FIXTURE_AGENTS: KnownAgent[] = [
  {
    id: "opencode",
    name: "opencode",
    binary: "opencode",
    drivable: true,
    installHint: "npm i -g opencode-ai",
  },
  {
    id: "claude-code",
    name: "claude code",
    binary: "claude",
    drivable: true,
    installHint: "npm i -g @anthropic-ai/claude-code",
  },
  {
    id: "qwen-code",
    name: "qwen code",
    binary: "qwen",
    drivable: false,
    installHint: "npm i -g @qwen-code/qwen-code",
  },
  {
    id: "copilot",
    name: "github copilot",
    binary: "copilot",
    drivable: true,
    installHint: "npm i -g @github/copilot",
  },
];

const tmpRoots: string[] = [];
afterEach(() => {
  for (const r of tmpRoots) rmSync(r, { recursive: true, force: true });
  tmpRoots.length = 0;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function tmpDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "repoos-detect-"));
  tmpRoots.push(dir);
  return dir;
}

function makeBin(dir: string, name: string, body = "#!/bin/sh\necho 'fixture 1.0.0'\n"): string {
  const p = join(dir, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(p, body, { mode: 0o755 });
  return p;
}

describe("resolveBinary", () => {
  it("finds the first executable match in PATH order", () => {
    const root = tmpDir();
    makeBin(join(root, "a"), "claude", "#!/bin/sh\necho 'a'\n");
    makeBin(join(root, "b"), "claude", "#!/bin/sh\necho 'b'\n");
    expect(resolveBinary("claude", [join(root, "b"), join(root, "a")].join(delimiter))).toBe(
      join(root, "b", "claude"),
    );
  });

  it("skips non-executable files and empty PATH entries", () => {
    const root = tmpDir();
    writeFileSync(join(root, "claude"), "#!/bin/sh\n", { mode: 0o644 });
    expect(resolveBinary("claude", `${delimiter}${root}${delimiter}missing-dir`)).toBeNull();
  });

  it("returns null when the binary is not on PATH", () => {
    expect(resolveBinary("does-not-exist-xyz", tmpDir())).toBeNull();
  });
});

describe("Node manager discovery", () => {
  it("uses the newest nvm version containing the agent and runs its node", async () => {
    const home = tmpDir();
    const old = join(home, ".nvm/versions/node/v20.9.0/bin");
    const latest = join(home, ".nvm/versions/node/v22.10.0/bin");
    makeBin(old, "copilot");
    makeBin(latest, "node", "#!/bin/sh\necho matching-node\n");
    const binary = makeBin(latest, "copilot", "#!/usr/bin/env node\n");
    mkdirSync(join(home, ".nvm/versions/node/v24.0.0/bin"), { recursive: true });
    vi.stubEnv("HOME", home);
    vi.stubEnv("PATH", "/usr/bin:/bin");
    vi.stubEnv("NVM_DIR", join(home, ".nvm"));
    expect(resolveAgentBinary("copilot")).toBe(binary);
    expect(agentBinaryEnv(binary, process.env).PATH?.split(delimiter)[0]).toBe(latest);
    const [result] = await detectAgents({ agents: [FIXTURE_AGENTS[3]], probeAuth: false });
    expect(result).toMatchObject({
      installed: true,
      path: binary,
      version: "matching-node",
      outsidePath: true,
    });
  });

  it.each([
    ["fnm", ".local/share/fnm/node-versions/v22.1.0/installation/bin"],
    ["mise", ".local/share/mise/installs/node/22.1.0/bin"],
    ["volta", ".volta/bin"],
    ["npm prefix", "custom/bin"],
  ])("finds %s installations", (_manager, dir) => {
    const home = tmpDir();
    const binary = makeBin(join(home, dir), "copilot");
    const env = { HOME: home, PATH: "/usr/bin:/bin", npm_config_prefix: join(home, "custom") };
    expect(resolveAgentBinary("copilot", env)).toBe(binary);
  });
});

describe("shared agent resolution regressions", () => {
  it("orders versions across managers and prefers releases to prereleases", () => {
    const home = tmpDir();
    makeBin(join(home, ".nvm/versions/node/v20.0.0/bin"), "opencode");
    makeBin(join(home, ".local/share/mise/installs/node/22.0.0-rc.1/bin"), "opencode");
    const newest = makeBin(join(home, ".local/share/mise/installs/node/22.0.0/bin"), "opencode2");
    const env = { HOME: home, PATH: "/usr/bin:/bin" };
    expect(resolveAgentBinary("opencode", env)).toBe(newest);
  });

  it("uses a managed node for a prefix binary and respects child-relative PATH", async () => {
    const home = tmpDir();
    const nodeDir = join(home, ".nvm/versions/node/v22.0.0/bin");
    makeBin(nodeDir, "node", "#!/bin/sh\necho prefix-node\n");
    const prefix = join(home, "prefix/bin");
    const binary = makeBin(prefix, "copilot", "#!/usr/bin/env node\n");
    const env = { HOME: home, PATH: "/usr/bin:/bin", npm_config_prefix: join(home, "prefix") };
    // A restricted PATH with no node selects the managed interpreter.
    const restricted = { ...env, PATH: join(home, "empty") };
    expect(agentBinaryEnv(binary, restricted).PATH?.split(delimiter)).toContain(nodeDir);
    const relative = makeBin(join(home, "child/bin"), "copilot");
    expect(resolveAgentBinary("copilot", { ...env, PATH: "bin" }, join(home, "child"))).toBe(
      relative,
    );
  });
});

describe("isAppBundleBinary", () => {
  it("detects a binary inside a macOS .app bundle", () => {
    expect(isAppBundleBinary("/Applications/Opencode.app/Contents/MacOS/opencode")).toBe(true);
    expect(isAppBundleBinary(join(tmpDir(), "Test.app", "Contents", "MacOS", "claude"))).toBe(true);
  });

  it("does not flag plain installs", () => {
    expect(isAppBundleBinary("/usr/local/bin/opencode")).toBe(false);
    expect(isAppBundleBinary("/Users/me/.local/share/mise/shims/opencode")).toBe(false);
  });
});

describe("isDesktopOutputSignature", () => {
  it("flags a desktop relaunch signature in --version output", () => {
    expect(isDesktopOutputSignature("relaunching the desktop app")).toBe(true);
    expect(isDesktopOutputSignature("v1.2.3 (desktop application)")).toBe(true);
  });

  it("accepts a normal version string", () => {
    expect(isDesktopOutputSignature("opencode v0.3.0")).toBe(false);
    expect(isDesktopOutputSignature(null)).toBe(false);
  });
});

describe("detectAgents", () => {
  it("does not list unimplemented harnesses in the known-agent catalog (#0620)", () => {
    const ids = KNOWN_AGENTS.map((agent) => agent.id);
    expect(ids).not.toContain("gemini");
    expect(ids).not.toContain("aider");
    expect(ids).not.toContain("goose");
  });

  it("registers GitHub Copilot CLI as a drivable agent", () => {
    expect(KNOWN_AGENTS.find((agent) => agent.id === "copilot")).toMatchObject({
      name: "github copilot",
      binary: "copilot",
      drivable: true,
    });
  });

  it("registers Crush as a drivable, CLI-only agent with a distinct cli id", () => {
    const crush = KNOWN_AGENTS.find((agent) => agent.id === "crush");
    expect(crush).toMatchObject({
      name: "crush",
      cli: "crush",
      binary: "crush",
      drivable: true,
    });
    expect(crush?.installHint).toContain("brew install");
    // No machine-readable auth-status probe exists (`crush login` is interactive).
    expect(crush?.authCheckArgs).toBeUndefined();
  });

  it("registers Muse Code as a drivable agent on the muse binary", () => {
    const muse = KNOWN_AGENTS.find((agent) => agent.id === "muse");
    expect(muse).toMatchObject({
      name: "muse",
      cli: "muse",
      binary: "muse",
      drivable: true,
    });
    expect(muse?.installHint).toContain("dev.meta.ai");
    // No machine-readable auth-status probe exists (`muse login` is interactive).
    expect(muse?.authCheckArgs).toBeUndefined();
  });

  it("reports installed, version-carrying headless binaries", async () => {
    const root = tmpDir();
    makeBin(join(root, "bin"), "opencode", "#!/bin/sh\necho 'opencode v0.3.0'\n");
    const rows = await detectAgents({
      pathEnv: join(root, "bin"),
      agents: FIXTURE_AGENTS,
      // Generous probe timeout: a real spawn on a busy machine must not be
      // killed by the production 1.5s default mid-boot (the 0076 flake).
      versionTimeoutMs: 10_000,
    });

    const opencode = rows.find((a) => a.id === "opencode");
    expect(opencode?.installed).toBe(true);
    expect(opencode?.headless).toBe(true);
    expect(opencode?.path).toBe(join(root, "bin", "opencode"));
    expect(opencode?.version).toContain("opencode");
    expect(opencode?.drivable).toBe(true);
  });

  it("marks a binary inside a fake Contents/MacOS tree as desktop-only", async () => {
    const root = tmpDir();
    const macosDir = join(root, "bin", "Test.app", "Contents", "MacOS");
    makeBin(macosDir, "claude");
    const rows = await detectAgents({ pathEnv: macosDir, agents: FIXTURE_AGENTS });

    const claude = rows.find((a) => a.id === "claude-code");
    expect(claude?.installed).toBe(true);
    expect(claude?.headless).toBe(false);
    // A desktop-app binary is never spawned for a version probe.
    expect(claude?.version).toBeNull();
    expect(claude?.path).toBe(join(macosDir, "claude"));
  });

  it("reports missing binaries as not installed", async () => {
    const rows = await detectAgents({ pathEnv: tmpDir(), agents: FIXTURE_AGENTS });

    expect(rows).toHaveLength(FIXTURE_AGENTS.length);
    for (const row of rows) {
      expect(row.installed).toBe(false);
      expect(row.path).toBeNull();
      expect(row.version).toBeNull();
      expect(row.headless).toBeNull();
      expect(row.installHint.length).toBeGreaterThan(0);
    }
  });

  it("never throws on broken PATH entries", async () => {
    const broken = `${join(tmpDir(), "nope")}${delimiter}${delimiter}/nonexistent${delimiter}`;
    const rows = await detectAgents({ pathEnv: broken, agents: FIXTURE_AGENTS });
    expect(rows).toHaveLength(FIXTURE_AGENTS.length);
    for (const row of rows) expect(row.installed).toBe(false);
  });

  it("treats a hung version probe as a missing version instead of failing", async () => {
    const root = tmpDir();
    makeBin(join(root, "bin"), "qwen", "#!/bin/sh\nexec sleep 30\n");
    const rows = await detectAgents({
      pathEnv: join(root, "bin"),
      agents: FIXTURE_AGENTS,
      versionTimeoutMs: 100,
    });
    const qwen = rows.find((a) => a.id === "qwen-code");
    expect(qwen?.installed).toBe(true);
    expect(qwen?.version).toBeNull();
    expect(qwen?.headless).toBe(true);
  });
});

describe("GET /api/agents/detect", () => {
  it("returns detection rows and never breaks on a broken PATH", async () => {
    const root = tmpDir();
    makeBin(join(root, "bin"), "opencode", "#!/bin/sh\necho 'opencode v0.3.0'\n");
    const server = await startServer({ root, host: "127.0.0.1", port: 0 });
    const oldPath = process.env.PATH;
    try {
      process.env.PATH = `${join(root, "bin")}${delimiter}${join(root, "missing")}`;
      // Live detection is on the SSE stream; the plain GET returns only cached results.
      // Consume the stream to completion so the cache is populated, then verify via GET.
      const stream = await fetch(`${server.url}/api/agents/detect/stream`);
      expect(stream.status).toBe(200);
      const text = await stream.text();
      expect(text).toContain("event: done");
      const res = await fetch(`${server.url}/api/agents/detect`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as { agents: { id: string; installed: boolean }[] };
      expect(Array.isArray(body.agents)).toBe(true);
      const opencode = body.agents.find((a) => a.id === "opencode");
      expect(opencode?.installed).toBe(true);
    } finally {
      process.env.PATH = oldPath;
      await server.close();
    }
  });

  describe("POST /api/agents/updates", () => {
    it("does not fetch during detection, then checks only after explicit request", async () => {
      const root = tmpDir();
      const binDir = join(root, "node_modules", ".bin");
      makeBin(binDir, "codex", "#!/bin/sh\necho 'codex v0.155.0'\n");
      const server = await startServer({ root, host: "127.0.0.1", port: 0 });
      const oldPath = process.env.PATH;
      const nativeFetch = globalThis.fetch;
      const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
        if (String(url).includes("registry.npmjs.org")) {
          return new Response(JSON.stringify({ version: "0.156.0" }), { status: 200 });
        }
        return nativeFetch(url, init);
      });
      vi.stubGlobal("fetch", fetchMock);
      try {
        process.env.PATH = binDir;
        await fetch(`${server.url}/api/agents/detect`);
        expect(
          fetchMock.mock.calls.filter(([url]) => String(url).includes("registry.npmjs.org")),
        ).toHaveLength(0);
        const res = await fetch(`${server.url}/api/agents/updates`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ refresh: true }),
        });
        expect(res.status).toBe(200);
        const body = (await res.json()) as { updates: Record<string, { status: string }> };
        expect(body.updates.codex.status).toBe("update_available");
        expect(
          fetchMock.mock.calls.filter(([url]) => String(url).includes("registry.npmjs.org")),
        ).toHaveLength(1);
      } finally {
        process.env.PATH = oldPath;
        await server.close();
      }
    });
  });
});

describe("KNOWN_AGENTS cli field", () => {
  // #0404 follow-up: the Agents page favorites a detected agent by a key that
  // must match `AGENT_CLIS` (what the agent+model selector's favorites filter
  // matches against). `id` alone doesn't work for multi-word/hyphenated
  // agents ("claude-code" vs "claude code") -- `cli` exists precisely so
  // callers have a value guaranteed to line up with `AGENT_CLIS`.
  it("sets `cli` to a valid AGENT_CLIS value for every drivable agent", () => {
    for (const agent of KNOWN_AGENTS) {
      if (!agent.drivable) {
        expect(agent.cli).toBeUndefined();
        continue;
      }
      expect(agent.cli).toBeDefined();
      expect(AGENT_CLIS).toContain(agent.cli);
    }
  });

  it("cli differs from id for agents whose id isn't already an AGENT_CLIS string", () => {
    const claudeCode = KNOWN_AGENTS.find((a) => a.id === "claude-code");
    expect(claudeCode?.cli).toBe("claude code");
    const qwenCode = KNOWN_AGENTS.find((a) => a.id === "qwen-code");
    expect(qwenCode?.cli).toBe("qwen code");
    const copilot = KNOWN_AGENTS.find((a) => a.id === "copilot");
    expect(copilot?.cli).toBe("github copilot");
    const cursor = KNOWN_AGENTS.find((a) => a.id === "cursor");
    expect(cursor?.cli).toBe("cursor");
    expect(cursor?.name).toBe("cursor agent");
  });
});
