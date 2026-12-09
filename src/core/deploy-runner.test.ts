import { mkdtemp, rm, writeFile } from "node:fs/promises";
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
});
