import { appendFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { DeployRunnerConfig, DeployTargetConfig, RepoOSConfig } from "./types.js";
import {
  acquireCrossProcessSlot,
  countSlotWaiters,
  SlotQueueTimeoutError,
} from "./cross-process-slots.js";
import { DEFAULT_DEPLOY_QUEUE_CAP, deployQueueSaturated } from "./deploy-queue.js";
import { deployRunnerEnabled } from "./deploy-targets.js";
import { readDeployMarker, writeDeployMarker } from "./deploy-markers.js";
import { isBookkeepingOnlyChange } from "./deploy-skip.js";
import { deployPhone } from "./deploy-phone.js";
import { scanDeployPorts } from "./deploy-port-scan.js";
import { publishDevChannel, runShellCommand } from "./deploy-publish-dev.js";
import { publishAppDownload, publishCloudflareSite } from "./deploy-publish-site.js";
import { readDeployToken } from "./deploy-token.js";
import { writeDeployRuntimeStatus, type DeployRuntimeStatus } from "./deploy-state.js";
import { defaultDeployGit, syncDeployWorktree, type DeployGit } from "./deploy-worktree.js";
import { redactDeployText, collectDeploySecrets } from "./deploy-redact.js";
import { expandHome } from "./deploy-token.js";

export interface RunDeployOptions {
  config: RepoOSConfig;
  targetName?: string;
  git?: DeployGit;
  log?: (line: string) => void;
}

export interface RunDeployResult {
  ok: boolean;
  commit: string | null;
  output: string;
}

const DEFAULT_SKIP = [
  "^repoos/",
  "^repoos\\.toml$",
  "^AGENTS\\.md$",
  "^README\\.md$",
  "^docs/",
  "^site/",
  "^worker/",
  "^\\.env\\.example$",
];

function deployPaths(config: RepoOSConfig, deploy: DeployRunnerConfig) {
  const stateDir = join(config.root, deploy.stateDir?.trim() || ".repoos/deploy");
  const worktree = join(config.root, deploy.worktree?.trim() || ".repoos/deploy-tree");
  const branch = deploy.branch?.trim() || "main";
  const apkRel = deploy.apk?.trim() || "app/build/outputs/apk/debug/app-debug.apk";
  const logPath = join(stateDir, "deploy.log");
  const lockRoot = join(stateDir, "slots");
  return { stateDir, worktree, branch, apkRel, logPath, lockRoot };
}

async function revParse(git: DeployGit, cwd: string, ref: string): Promise<string> {
  const res = await git(["rev-parse", ref], cwd);
  if (res.code !== 0 || !res.stdout.trim()) throw new Error(`Cannot resolve ${ref}`);
  return res.stdout.trim();
}

async function changedFiles(
  git: DeployGit,
  repoRoot: string,
  from: string,
  to: string,
): Promise<string[]> {
  const res = await git(["diff", "--name-only", from, to], repoRoot);
  if (res.code !== 0) return [];
  return res.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

async function appendLog(path: string, line: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await appendFile(path, `${line}\n`, "utf8");
}

async function setStatus(stateDir: string, partial: DeployRuntimeStatus): Promise<void> {
  await writeDeployRuntimeStatus(stateDir, partial);
}

export async function runDeploy(options: RunDeployOptions): Promise<RunDeployResult> {
  const deploy = options.config.deploy;
  if (!deployRunnerEnabled(deploy)) {
    return { ok: false, commit: null, output: "Deploy runner is not enabled in repoos.toml" };
  }
  const git = options.git ?? defaultDeployGit;
  const cfg = deploy!;
  const paths = deployPaths(options.config, cfg);
  const lines: string[] = [];
  const log = async (line: string) => {
    const stamped = `${new Date().toISOString()} ${line}`;
    lines.push(stamped);
    options.log?.(stamped);
    await appendLog(paths.logPath, stamped);
  };
  const repoRoot = options.config.root;
  let commit = "";
  try {
    commit = await revParse(git, repoRoot, paths.branch);
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    return { ok: false, commit: null, output: msg };
  }

  const queueCap = cfg.queueCap ?? DEFAULT_DEPLOY_QUEUE_CAP;
  if (deployQueueSaturated(paths.lockRoot, queueCap)) {
    const waiting = countSlotWaiters(paths.lockRoot);
    await log(
      `deploy queue full (${waiting} waiting, cap ${queueCap}); skipping run for ${commit}`,
    );
    return { ok: true, commit, output: lines.join("\n") };
  }

  const waitLimit = (cfg.lockWaitSeconds ?? 900) * 1000;
  const noticeAfter = (cfg.lockNoticeSeconds ?? 180) * 1000;
  const waitStarted = Date.now();
  let noticed = false;
  let release: (() => void) | null = null;
  try {
    await setStatus(paths.stateDir, {
      phase: "waiting",
      waitingForLockSeconds: 0,
      commit,
      targetStates: Object.fromEntries(
        (cfg.targets ?? []).map((t) => [t.name, "waiting" as const]),
      ),
      messages: {},
    });
    release = await acquireCrossProcessSlot({
      slots: 1,
      lockRoot: paths.lockRoot,
      waitTimeoutMs: waitLimit,
      meta: { kind: "deploy-runner", commit },
      onQueued: () => {
        const waited = Date.now() - waitStarted;
        if (!noticed && waited >= noticeAfter) {
          noticed = true;
          void log(`waiting ${Math.round(waited / 1000)}s for deploy lock`);
        }
        void setStatus(paths.stateDir, {
          phase: "waiting",
          waitingForLockSeconds: Math.round(waited / 1000),
          commit,
          targetStates: Object.fromEntries(
            (cfg.targets ?? []).map((t) => [t.name, "waiting" as const]),
          ),
          messages: {},
        });
      },
    });
    commit = await revParse(git, repoRoot, paths.branch);
    await log(`=== main=${commit}`);
    await setStatus(paths.stateDir, {
      phase: "running",
      waitingForLockSeconds: null,
      commit,
      targetStates: Object.fromEntries((cfg.targets ?? []).map((t) => [t.name, "idle" as const])),
      messages: {},
    });

    const targets = filterTargets(cfg.targets ?? [], options.targetName);
    if (!targets.length) {
      return { ok: false, commit, output: "No matching deploy target" };
    }

    const pending = await planTargets(git, repoRoot, paths.stateDir, targets, commit, cfg);
    if (pending.every((p) => p.state === "current" || p.state === "skip")) {
      await log("already deployed for all pending targets");
      return { ok: true, commit, output: lines.join("\n") };
    }

    const oldest = await oldestMarkerCommit(git, repoRoot, paths.stateDir, pending);
    if (oldest && oldest !== commit) {
      const changed = await changedFiles(git, repoRoot, oldest, commit);
      const patterns = cfg.skipPathPatterns?.length ? cfg.skipPathPatterns : DEFAULT_SKIP;
      if (isBookkeepingOnlyChange(changed, patterns)) {
        await log("only bookkeeping/docs changed; skipping");
        return { ok: true, commit, output: lines.join("\n") };
      }
    }

    await syncDeployWorktree(git, repoRoot, paths.worktree, commit);

    const needsBuild = pending.some((p) => p.state === "needed");
    let built = !needsBuild;
    const apkPath = join(paths.worktree, paths.apkRel);
    if (needsBuild) {
      if (!cfg.buildCommand)
        throw new Error("buildCommand is required when a target needs a new build");
      await log("building artifact once for all targets");
      const build = await runShellCommand(cfg.buildCommand, paths.worktree);
      if (build.code !== 0) throw new Error(redactDeployText(build.output, []));
      built = true;
    }

    let failed = false;
    for (const item of pending) {
      if (item.state === "current") continue;
      if (item.state === "skip") {
        await log(`${item.target.name}: ${item.message}`);
        await markTarget(paths.stateDir, item.target.name, "skipped", commit, item.message);
        continue;
      }
      if (item.state !== "needed") continue;
      if (!built) {
        failed = true;
        continue;
      }
      await markTarget(paths.stateDir, item.target.name, "running", commit, "");
      try {
        await runOneTarget({
          repoRoot,
          worktree: paths.worktree,
          apkPath,
          commit,
          target: item.target,
          secrets: await targetSecrets(repoRoot, item.target),
        });
        await writeDeployMarker(paths.stateDir, {
          target: item.target.name,
          commit,
          deployedAt: new Date().toISOString(),
        });
        await log(`deployed ${commit} to ${item.target.name}`);
        await markTarget(paths.stateDir, item.target.name, "success", commit, "");
      } catch (error) {
        failed = true;
        const msg = error instanceof Error ? error.message : String(error);
        const redacted = redactDeployText(msg, await targetSecrets(repoRoot, item.target));
        await log(`${item.target.name} failed: ${redacted}`);
        await markTarget(paths.stateDir, item.target.name, "failure", commit, redacted);
      }
    }
    return { ok: !failed, commit, output: lines.join("\n") };
  } catch (error) {
    if (error instanceof SlotQueueTimeoutError) {
      await log(error.message);
      return { ok: false, commit, output: lines.join("\n") };
    }
    const msg = error instanceof Error ? error.message : String(error);
    await log(msg);
    return { ok: false, commit: commit || null, output: lines.join("\n") };
  } finally {
    release?.();
    await setStatus(paths.stateDir, {
      phase: "idle",
      waitingForLockSeconds: null,
      commit: commit || null,
      targetStates: {},
      messages: {},
    });
  }
}

function filterTargets(targets: DeployTargetConfig[], name?: string): DeployTargetConfig[] {
  if (!name) return targets;
  return targets.filter((t) => t.name === name);
}

async function planTargets(
  git: DeployGit,
  repoRoot: string,
  stateDir: string,
  targets: DeployTargetConfig[],
  commit: string,
  deploy: DeployRunnerConfig,
) {
  return Promise.all(
    targets.map(async (target) => {
      const marker = await readDeployMarker(stateDir, target.name);
      if (marker?.commit === commit) {
        return { target, state: "current" as const, message: "already deployed" };
      }
      if (target.type === "dev-channel") {
        const token = await readDeployToken({
          repoRoot,
          tokenEnv: target.tokenEnv,
          tokenFile: target.tokenFile,
        });
        if (!token) {
          return { target, state: "skip" as const, message: "dev channel skipped (no token)" };
        }
      }
      void git;
      void repoRoot;
      void deploy;
      return { target, state: "needed" as const, message: "" };
    }),
  );
}

async function oldestMarkerCommit(
  git: DeployGit,
  repoRoot: string,
  stateDir: string,
  pending: { target: DeployTargetConfig; state: string; message: string }[],
): Promise<string | null> {
  let oldest: string | null = null;
  for (const item of pending) {
    const marker = await readDeployMarker(stateDir, item.target.name);
    if (!marker?.commit) continue;
    const commit = marker.commit;
    const exists = await git(["cat-file", "-e", `${commit}^{commit}`], repoRoot);
    if (exists.code !== 0) continue;
    if (!oldest) {
      oldest = commit;
      continue;
    }
    const older = await git(["merge-base", "--is-ancestor", commit, oldest], repoRoot);
    if (older.code === 0) oldest = commit;
  }
  return oldest;
}

async function markTarget(
  stateDir: string,
  name: string,
  state: DeployRuntimeStatus["targetStates"][string],
  commit: string | null,
  message: string,
): Promise<void> {
  const current = (await import("./deploy-state.js").then((m) =>
    m.readDeployRuntimeStatus(stateDir),
  )) ?? {
    phase: "running" as const,
    waitingForLockSeconds: null,
    commit,
    targetStates: {},
    messages: {},
  };
  await writeDeployRuntimeStatus(stateDir, {
    ...current,
    phase: "running",
    commit,
    targetStates: { ...current.targetStates, [name]: state },
    messages: { ...current.messages, [name]: message },
  });
}

async function targetSecrets(repoRoot: string, target: DeployTargetConfig): Promise<string[]> {
  if (target.type !== "dev-channel") return [];
  const token = await readDeployToken({
    repoRoot,
    tokenEnv: target.tokenEnv,
    tokenFile: target.tokenFile,
  });
  return collectDeploySecrets(token ?? undefined);
}

async function runOneTarget(options: {
  repoRoot: string;
  worktree: string;
  apkPath: string;
  commit: string;
  target: DeployTargetConfig;
  secrets: string[];
}): Promise<void> {
  const { target } = options;
  if (target.type === "android-phone") {
    const addressFile = expandHome(target.addressFile?.trim() || "~/.config/repoos/phone");
    await deployPhone({
      apk: options.apkPath,
      packageId: target.packageId!,
      activity: target.activity!,
      addressFile,
      defaultIp: target.defaultIp?.trim() || "127.0.0.1",
      scan: (ip) => scanDeployPorts(ip, target.scanFrom ?? 30_000, target.scanTo ?? 49_999),
      adb: async (args) => {
        const res = await runShellCommand(
          `adb ${args.map((a) => `'${a.replace(/'/g, `'\\''`)}'`).join(" ")}`,
          options.worktree,
        );
        if (res.code !== 0) throw new Error(res.output);
        return res.output;
      },
    });
    return;
  }
  if (target.type === "dev-channel") {
    const token = await readDeployToken({
      repoRoot: options.repoRoot,
      tokenEnv: target.tokenEnv,
      tokenFile: target.tokenFile,
    });
    if (!token) throw new Error("Dev channel token missing");
    await publishDevChannel({
      repoRoot: options.repoRoot,
      worktree: options.worktree,
      apkPath: options.apkPath,
      commit: options.commit,
      target,
      token,
      runShell: runShellCommand,
    });
    return;
  }
  if (target.type === "app-download") {
    await publishAppDownload({
      worktree: options.worktree,
      apkPath: options.apkPath,
      commit: options.commit,
      versionName: `0.${options.commit.slice(0, 7)}`,
      target,
    });
    return;
  }
  if (target.type === "cloudflare-site") {
    await publishCloudflareSite({
      worktree: options.worktree,
      apkPath: options.apkPath,
      commit: options.commit,
      versionName: `0.${options.commit.slice(0, 7)}`,
      target,
    });
  }
}
