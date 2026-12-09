import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { DeployTargetConfig, DeployTargetType } from "./types.js";
import { readDeployMarker } from "./deploy-markers.js";

export type DeployTargetRuntimeState =
  | "idle"
  | "waiting"
  | "running"
  | "success"
  | "failure"
  | "skipped";

export interface DeployTargetStatusRow {
  name: string;
  type: DeployTargetType;
  state: DeployTargetRuntimeState;
  commit: string | null;
  lastSuccessCommit: string | null;
  lastSuccessAt: string | null;
  message: string | null;
  waitingForLockSeconds: number | null;
}

export interface DeployRunnerStatusSnapshot {
  enabled: boolean;
  waitingForLockSeconds: number | null;
  logPath: string;
  targets: DeployTargetStatusRow[];
}

export interface DeployRuntimeStatus {
  waitingForLockSeconds: number | null;
  phase: "idle" | "waiting" | "running";
  targetStates: Record<string, DeployTargetRuntimeState>;
  messages: Record<string, string>;
  commit: string | null;
}

const STATUS_FILE = "status.json";

export async function writeDeployRuntimeStatus(
  stateDir: string,
  status: DeployRuntimeStatus,
): Promise<void> {
  await mkdir(stateDir, { recursive: true });
  const temp = join(stateDir, `${STATUS_FILE}.tmp`);
  await writeFile(temp, JSON.stringify(status), "utf8");
  await writeFile(join(stateDir, STATUS_FILE), JSON.stringify(status), "utf8");
}

export async function readDeployRuntimeStatus(
  stateDir: string,
): Promise<DeployRuntimeStatus | null> {
  try {
    const value: unknown = JSON.parse(await readFile(join(stateDir, STATUS_FILE), "utf8"));
    if (!value || typeof value !== "object") return null;
    return value as DeployRuntimeStatus;
  } catch {
    return null;
  }
}

export async function buildDeployRunnerStatus(
  enabled: boolean,
  stateDir: string,
  targets: DeployTargetConfig[],
  logPath: string,
): Promise<DeployRunnerStatusSnapshot> {
  const runtime = await readDeployRuntimeStatus(stateDir);
  const rows: DeployTargetStatusRow[] = [];
  for (const target of targets) {
    const marker = await readDeployMarker(stateDir, target.name);
    rows.push({
      name: target.name,
      type: target.type,
      state: runtime?.targetStates[target.name] ?? "idle",
      commit: runtime?.commit ?? null,
      lastSuccessCommit: marker?.commit ?? null,
      lastSuccessAt: marker?.deployedAt ?? null,
      message: runtime?.messages[target.name] ?? null,
      waitingForLockSeconds:
        runtime?.phase === "waiting" ? (runtime.waitingForLockSeconds ?? null) : null,
    });
  }
  return {
    enabled,
    waitingForLockSeconds: runtime?.waitingForLockSeconds ?? null,
    logPath,
    targets: rows,
  };
}
