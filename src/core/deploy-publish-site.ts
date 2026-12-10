import { cp, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { DeployTargetConfig } from "./types.js";
import { runShellCommand } from "./deploy-publish-dev.js";

export interface SitePublishOptions {
  worktree: string;
  apkPath: string;
  commit: string;
  versionName: string;
  target: DeployTargetConfig;
}

export async function publishAppDownload(options: SitePublishOptions): Promise<void> {
  const stageDir = join(options.worktree, options.target.stageDir?.trim() || "build/site-stage");
  const download = (options.target.downloadPath ?? "downloads").replace(/^\/+/, "");
  const dest = join(stageDir, download);
  await mkdir(dest, { recursive: true });
  if (options.target.siteRoot) {
    await cp(join(options.worktree, options.target.siteRoot), stageDir, { recursive: true });
  } else if (options.target.stageSiteCommand) {
    const staged = await runShellCommand(options.target.stageSiteCommand, options.worktree);
    if (staged.code !== 0) throw new Error(staged.output || "stageSiteCommand failed");
  }
  await cp(options.apkPath, join(dest, "latest.apk"));
  await writeFile(
    join(dest, "version.json"),
    `${JSON.stringify({
      version: options.versionName,
      commit: options.commit.slice(0, 12),
      builtAt: new Date().toISOString(),
    })}\n`,
    "utf8",
  );
  const publish = await runShellCommand(options.target.publishCommand!, options.worktree);
  if (publish.code !== 0) throw new Error(publish.output || "publishCommand failed");
}

export async function publishCloudflareSite(options: SitePublishOptions): Promise<void> {
  if (options.target.stageSiteCommand) {
    const staged = await runShellCommand(options.target.stageSiteCommand, options.worktree);
    if (staged.code !== 0) throw new Error(staged.output || "stageSiteCommand failed");
  } else if (options.target.siteRoot) {
    const stageDir = join(options.worktree, options.target.stageDir?.trim() || "build/site-stage");
    await mkdir(stageDir, { recursive: true });
    await cp(join(options.worktree, options.target.siteRoot), stageDir, { recursive: true });
  }
  const publish = await runShellCommand(options.target.publishCommand!, options.worktree);
  if (publish.code !== 0) throw new Error(publish.output || "publishCommand failed");
}
