import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { deployQueueSaturated, DEFAULT_DEPLOY_QUEUE_CAP } from "./deploy-queue.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("deploy queue cap", () => {
  it("treats live waiter entries as queue depth", async () => {
    const lockRoot = await mkdtemp(join(tmpdir(), "repoos-deploy-queue-"));
    dirs.push(lockRoot);
    const queueDir = join(lockRoot, ".queue");
    await mkdir(queueDir, { recursive: true });
    await writeFile(join(queueDir, `${process.pid}-aaa`), String(process.pid), "utf8");
    expect(deployQueueSaturated(lockRoot, 1)).toBe(true);
    expect(deployQueueSaturated(lockRoot, DEFAULT_DEPLOY_QUEUE_CAP)).toBe(false);
  });
});
