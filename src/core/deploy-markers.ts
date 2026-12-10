/** Persistent successful deploys. Call only after the target has succeeded. */
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

export interface DeployMarker {
  target: string;
  commit: string;
  deployedAt: string;
}

function markerPath(stateDir: string, target: string): string {
  if (!target.trim()) throw new Error("Deploy target must not be empty");
  // Hash the target so names cannot escape the state directory or collide by
  // case folding on the common case-insensitive macOS filesystem.
  const key = createHash("sha256").update(target).digest("hex");
  return join(stateDir, "markers", `${key}.json`);
}

function validMarker(value: unknown, target: string): value is DeployMarker {
  if (!value || typeof value !== "object") return false;
  const marker = value as Partial<DeployMarker>;
  return (
    marker.target === target &&
    typeof marker.commit === "string" &&
    /^[a-f0-9]{40}([a-f0-9]{24})?$/.test(marker.commit) &&
    typeof marker.deployedAt === "string" &&
    Number.isFinite(Date.parse(marker.deployedAt))
  );
}

/** A missing or malformed marker is never evidence of a successful deployment. */
export async function readDeployMarker(
  stateDir: string,
  target: string,
): Promise<DeployMarker | null> {
  const path = markerPath(stateDir, target);
  try {
    const value: unknown = JSON.parse(await readFile(path, "utf8"));
    return validMarker(value, target) ? value : null;
  } catch (error) {
    if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === "ENOENT")
      return null;
    throw error;
  }
}

/** Atomic replacement prevents a crash from leaving a partially written success. */
export async function writeDeployMarker(stateDir: string, marker: DeployMarker): Promise<void> {
  const path = markerPath(stateDir, marker.target);
  if (!validMarker(marker, marker.target)) throw new Error("Invalid deploy marker");
  await mkdir(join(stateDir, "markers"), { recursive: true });
  const temp = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, JSON.stringify(marker), { encoding: "utf8", flag: "wx", mode: 0o600 });
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
}
