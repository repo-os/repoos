import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runDeploy } from "./deploy-runner.js";
import type { RepoOSConfig } from "./types.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("deploy runner", () => {
  it("marks an already-deployed phone target as up to date", async () => {
    const root = await mkdtemp(join(tmpdir(), "repoos-deploy-run-"));
    dirs.push(root);
    const commit = "a".repeat(40);
    await writeFile(
      join(root, "repoos.toml"),
      `
[deploy]
enabled = true
buildCommand = "true"
apk = "app.apk"

[[deploy.targets]]
name = "phone"
type = "android-phone"
packageId = "example.dev"
activity = ".Main"
`,
      "utf8",
    );
    const stateDir = join(root, ".repoos/deploy");
    await import("./deploy-markers.js").then((m) =>
      m.writeDeployMarker(stateDir, {
        target: "phone",
        commit,
        deployedAt: new Date().toISOString(),
      }),
    );
    const config = {
      root,
      deploy: {
        enabled: true,
        targets: [
          { name: "phone", type: "android-phone", packageId: "example.dev", activity: ".Main" },
        ],
      },
    } as RepoOSConfig;
    const git = async (args: string[]) => {
      if (args[0] === "rev-parse") return { code: 0, stdout: `${commit}\n` };
      return { code: 0, stdout: "" };
    };
    const result = await runDeploy({ config, git });
    expect(result.ok).toBe(true);
    expect(result.output).toContain("already deployed");
  });

  it("skips when the git range since the oldest marker is bookkeeping-only", async () => {
    const root = await mkdtemp(join(tmpdir(), "repoos-deploy-skip-"));
    dirs.push(root);
    const head = "c".repeat(40);
    const older = "a".repeat(40);
    const newer = "b".repeat(40);
    await writeFile(
      join(root, "repoos.toml"),
      `
[deploy]
enabled = true
buildCommand = "false"
apk = "app.apk"

[[deploy.targets]]
name = "newer-first"
type = "android-phone"
packageId = "example.dev"
activity = ".Main"

[[deploy.targets]]
name = "older-second"
type = "android-phone"
packageId = "example.dev"
activity = ".Main"
`,
      "utf8",
    );
    const stateDir = join(root, ".repoos/deploy");
    const markers = await import("./deploy-markers.js");
    await markers.writeDeployMarker(stateDir, {
      target: "newer-first",
      commit: newer,
      deployedAt: new Date().toISOString(),
    });
    await markers.writeDeployMarker(stateDir, {
      target: "older-second",
      commit: older,
      deployedAt: new Date().toISOString(),
    });
    const config = {
      root,
      deploy: {
        enabled: true,
        targets: [
          {
            name: "newer-first",
            type: "android-phone",
            packageId: "example.dev",
            activity: ".Main",
          },
          {
            name: "older-second",
            type: "android-phone",
            packageId: "example.dev",
            activity: ".Main",
          },
        ],
      },
    } as RepoOSConfig;
    const diffCalls: string[] = [];
    const git = async (args: string[], _cwd?: string) => {
      if (args[0] === "rev-parse") return { code: 0, stdout: `${head}\n` };
      if (args[0] === "cat-file") return { code: 0, stdout: "" };
      if (args[0] === "merge-base" && args[1] === "--is-ancestor") {
        const [from, to] = [args[2], args[3]];
        if (from === older && to === newer) return { code: 0, stdout: "" };
        if (from === newer && to === older) return { code: 1, stdout: "" };
        return { code: 1, stdout: "" };
      }
      if (args[0] === "diff") {
        const from = args[2];
        const to = args[3];
        diffCalls.push(`${from}..${to}`);
        if (from === older && to === head) return { code: 0, stdout: "docs/note.md\n" };
        if (from === newer && to === head) return { code: 0, stdout: "src/App.kt\n" };
        return { code: 0, stdout: "" };
      }
      return { code: 0, stdout: "" };
    };
    const result = await runDeploy({ config, git });
    expect(result.ok).toBe(true);
    expect(result.output).toContain("only bookkeeping/docs changed");
    expect(diffCalls.some((c) => c.startsWith(`${older}..`))).toBe(true);
    expect(diffCalls.some((c) => c.startsWith(`${newer}..`))).toBe(false);
  });

  it("drops new runs when the deploy wait queue is at cap", async () => {
    const root = await mkdtemp(join(tmpdir(), "repoos-deploy-queue-"));
    dirs.push(root);
    const commit = "d".repeat(40);
    await writeFile(
      join(root, "repoos.toml"),
      `
[deploy]
enabled = true
queueCap = 1
buildCommand = "true"
apk = "app.apk"

[[deploy.targets]]
name = "phone"
type = "android-phone"
packageId = "example.dev"
activity = ".Main"
`,
      "utf8",
    );
    const lockRoot = join(root, ".repoos/deploy/slots");
    const queueDir = join(lockRoot, ".queue");
    await mkdir(queueDir, { recursive: true });
    await writeFile(join(queueDir, `${process.pid}-wait`), String(process.pid), "utf8");
    const config = {
      root,
      deploy: {
        enabled: true,
        queueCap: 1,
        targets: [
          { name: "phone", type: "android-phone", packageId: "example.dev", activity: ".Main" },
        ],
      },
    } as RepoOSConfig;
    const git = async (args: string[]) => {
      if (args[0] === "rev-parse") return { code: 0, stdout: `${commit}\n` };
      return { code: 0, stdout: "" };
    };
    const result = await runDeploy({ config, git });
    expect(result.ok).toBe(true);
    expect(result.output).toContain("deploy queue full");
  });
});
