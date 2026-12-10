import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readDeployMarker, writeDeployMarker } from "./deploy-markers.js";

const dirs: string[] = [];
async function stateDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "repoos-deploy-markers-"));
  dirs.push(dir);
  return dir;
}
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("deploy success markers", () => {
  it("keeps targets independent and replaces only the successful target", async () => {
    const dir = await stateDir();
    const marker = { target: "phone", commit: "a".repeat(40), deployedAt: "2026-12-10T00:00:00Z" };
    await writeDeployMarker(dir, marker);
    await writeDeployMarker(dir, { ...marker, target: "dev", commit: "b".repeat(40) });
    await writeDeployMarker(dir, { ...marker, commit: "c".repeat(40) });
    expect((await readDeployMarker(dir, "phone"))?.commit).toBe("c".repeat(40));
    expect((await readDeployMarker(dir, "dev"))?.commit).toBe("b".repeat(40));
    expect(await readDeployMarker(dir, "site")).toBeNull();
  });

  it("rejects invalid success and treats corrupt state as missing", async () => {
    const dir = await stateDir();
    const marker = {
      target: "../../phone",
      commit: "a".repeat(40),
      deployedAt: "2026-12-10T00:00:00Z",
    };
    await writeDeployMarker(dir, marker);
    await expect(writeDeployMarker(dir, { ...marker, commit: "HEAD" })).rejects.toThrow();
    expect(await readDeployMarker(dir, marker.target)).toEqual(marker);
    const [file] = await readdir(join(dir, "markers"));
    await writeFile(join(dir, "markers", file), "{");
    expect(await readDeployMarker(dir, marker.target)).toBeNull();
  });
});
