import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { DeployTargetConfig } from "./types.js";
import { spawnDeployCommand } from "./deploy-spawn.js";

export interface DevChannelPublishOptions {
  repoRoot: string;
  worktree: string;
  apkPath: string;
  commit: string;
  target: DeployTargetConfig;
  token: string;
  runShell: (command: string, cwd: string) => Promise<{ code: number; output: string }>;
}

async function sha256File(path: string): Promise<string> {
  const data = await readFile(path);
  return createHash("sha256").update(data).digest("hex");
}

async function restorePublicCache(stageDir: string, cacheDir: string): Promise<void> {
  try {
    await cp(cacheDir, stageDir, { recursive: true, force: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

export async function publishDevChannel(options: DevChannelPublishOptions): Promise<void> {
  const stageDir = join(
    options.worktree,
    options.target.stageDir?.trim() || "build/site-stage",
  );
  const devDir = join(stageDir, "dev", options.token);
  if (options.target.stageSiteCommand) {
    const staged = await options.runShell(options.target.stageSiteCommand, options.worktree);
    if (staged.code !== 0) throw new Error(staged.output || "stageSiteCommand failed");
  }
  if (options.target.publicCacheDir) {
    await restorePublicCache(stageDir, expandPublishPath(options.target.publicCacheDir, options));
  }
  await mkdir(devDir, { recursive: true });
  const apkDest = join(devDir, "latest.apk");
  await cp(options.apkPath, apkDest);
  const sizeBytes = (await readFile(apkDest)).byteLength;
  if (sizeBytes > 25 * 1024 * 1024) {
    throw new Error("APK exceeds Cloudflare static asset limit (25 MiB)");
  }
  const sha256 = await sha256File(apkDest);
  const builtAt = new Date().toISOString();
  const latest = {
    versionName: `0.${options.commit.slice(0, 7)}`,
    versionCode: parseInt(options.commit.slice(0, 8), 16) % 2_000_000_000 || 1,
    commit: options.commit.slice(0, 12),
    builtAt,
    sizeBytes,
    sha256,
    changelog: [],
  };
  await writeFile(join(devDir, "latest.json"), `${JSON.stringify(latest)}\n`, "utf8");
  const headersPath = join(stageDir, "_headers");
  const headerLine = `/dev/${options.token}/*\n  Cache-Control: no-store\n  X-Robots-Tag: noindex\n`;
  await mkdir(dirname(headersPath), { recursive: true });
  await writeFile(headersPath, headerLine, { flag: "a" });
  const publish = await options.runShell(options.target.publishCommand!, options.worktree);
  if (publish.code !== 0) throw new Error(publish.output || "publishCommand failed");
}

function expandPublishPath(path: string, options: DevChannelPublishOptions): string {
  if (path.startsWith("~/")) return join(homedir(), path.slice(2));
  return join(options.repoRoot, path);
}

export async function runShellCommand(command: string, cwd: string): Promise<{ code: number; output: string }> {
  const result = await spawnDeployCommand("sh", ["-c", command], { cwd });
  return { code: result.code, output: `${result.stdout}${result.stderr}` };
}