import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { acquireCrossProcessSlot } from "./cross-process-slots.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("deploy lock", () => {
  it("does not let a background adb-like child hold the slot after the parent releases", async () => {
    const lockRoot = await mkdtemp(join(tmpdir(), "repoos-deploy-lock-"));
    dirs.push(lockRoot);
    const release = await acquireCrossProcessSlot({
      slots: 1,
      lockRoot,
      waitTimeoutMs: 5_000,
      meta: { kind: "deploy-runner" },
    });
    const survivor = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      detached: true,
      stdio: "ignore",
    });
    survivor.unref();
    release();
    const next = await acquireCrossProcessSlot({
      slots: 1,
      lockRoot,
      waitTimeoutMs: 2_000,
      meta: { kind: "deploy-runner" },
    });
    next();
    process.kill(survivor.pid!, "SIGTERM");
  });
});
