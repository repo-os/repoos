/** Additive project migration. The source checkout and service are never deleted. */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { boardRoot, loadConfig, resolveServePort } from "../core/config.js";
import { createRepoOS } from "../core/repoos.js";
import { c } from "../cli/colors.js";
import { isTaskClosingOut } from "../server/close-out-lock.js";
import { REMOTE_PATH_PREFIX, shellQuote } from "../core/tailnet-servers.js";
import {
  checkHealth,
  getServiceStatus,
  startService,
  stopService,
} from "../core/service-manager.js";

function run(command: string, args: string[], cwd?: string) {
  return spawnSync(command, args, { cwd, encoding: "utf8", stdio: "inherit" });
}

function refuseBusyTasks(root: string, cacheDir: string | undefined): boolean {
  const busy = createRepoOS(root)
    .getTasks()
    .flatMap((task) => {
      if (task.status === "active" || task.status === "review")
        return [`#${task.id} ${task.title} (${task.status})`];
      if (isTaskClosingOut(root, cacheDir, task.id))
        return [`#${task.id} ${task.title} (closing out)`];
      return [];
    });
  if (!busy.length) return false;
  console.error(
    c.red("Move refused: tasks are active, in review, or closing out:\n  " + busy.join("\n  ")),
  );
  console.error("Finish or pause these tasks and wait for close-out to settle before migrating.");
  process.exitCode = 1;
  return true;
}

function ssh(remote: string, script: string) {
  const remoteScript = `PATH="${REMOTE_PATH_PREFIX}:$PATH"; export PATH; ${script}`;
  return run("ssh", ["--", remote, `sh -c ${shellQuote(remoteScript)}`]);
}

function stateDirectories(config: ReturnType<typeof loadConfig>): string[] {
  return [
    ...new Set([
      config.cacheDir,
      `${config.workDir}/.attachments`,
      `${config.inputsDir}/.attachments`,
    ]),
  ].filter((path) => path && !path.startsWith("/") && !path.split("/").includes(".."));
}

export async function cmdMove(args: string[]): Promise<void> {
  if (args[0] === "check-idle" && args.length === 1) {
    const { root } = boardRoot();
    const config = loadConfig(root);
    refuseBusyTasks(root, config.cacheDir);
    return;
  }
  if (args.includes("--help") || args.length !== 2 || !["prepare", "rollback"].includes(args[0]!)) {
    console.log(
      "Usage: repoos move prepare <user@host:/new/absolute/path>\n       repoos move rollback <user@host:/destination/path>",
    );
    console.log(
      "Prepare clones a clean pushed branch, copies private runtime state, and installs the destination service. The source remains intact.",
    );
    return;
  }
  const [action, destination] = args as ["prepare" | "rollback", string];
  const { root } = boardRoot();
  const config = loadConfig(root);
  if (action === "prepare" && refuseBusyTasks(root, config.cacheDir)) return;
  const splitAt = destination.indexOf(":");
  const remote = splitAt < 0 ? "" : destination.slice(0, splitAt);
  const remotePath = splitAt < 0 ? "" : destination.slice(splitAt + 1);
  if (!/^[-\w.]+@[-\w.]+$/.test(remote) || !remotePath.startsWith("/")) {
    console.error(c.red("Destination must be user@host:/absolute/path."));
    process.exitCode = 2;
    return;
  }

  if (action === "rollback") {
    const destinationGuard = ssh(remote, `cd ${shellQuote(remotePath)} && repoos move check-idle`);
    if (destinationGuard.status !== 0) {
      console.error(
        c.red(
          "Rollback refused: destination has active, review, or closing-out tasks, or its RepoOS state could not be read.",
        ),
      );
      process.exitCode = 1;
      return;
    }
    const stopped = ssh(remote, `cd ${shellQuote(remotePath)} && repoos service stop`);
    if (stopped.status !== 0) {
      console.error(c.red("Could not stop destination service; source was not started."));
      process.exitCode = 1;
      return;
    }
    const started = await startService(root);
    if (!started.ok) {
      console.error(
        c.red(
          "Destination stopped, but source service did not start. Run `repoos service start` on the source.",
        ),
      );
      process.exitCode = 1;
      return;
    }
    const health = await checkHealth(root);
    if (!health.ok) {
      console.error(
        c.red(
          `Source service started, but its health check failed: ${health.error ?? "unknown error"}`,
        ),
      );
      process.exitCode = 1;
      return;
    }
    console.log(
      c.green(
        "Destination stopped and source service started. Restore client URLs to this host and verify health.",
      ),
    );
    return;
  }

  let origin: string;
  let branch: string;
  let head: string;
  try {
    origin = execFileSync("git", ["remote", "get-url", "origin"], {
      cwd: root,
      encoding: "utf8",
    }).trim();
    branch = execFileSync("git", ["branch", "--show-current"], {
      cwd: root,
      encoding: "utf8",
    }).trim();
    head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
    if (execFileSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" }).trim())
      throw new Error("source checkout has uncommitted changes");
    if (
      execFileSync("git", ["worktree", "list", "--porcelain"], { cwd: root, encoding: "utf8" })
        .trim()
        .split("\n")
        .filter((line) => line.startsWith("worktree ")).length !== 1
    )
      throw new Error("linked worktrees exist; finish or recreate them before moving");
    if (!origin || !branch) throw new Error("source needs an origin remote and a named branch");
    const published = execFileSync("git", ["ls-remote", "origin", `refs/heads/${branch}`], {
      cwd: root,
      encoding: "utf8",
    })
      .trim()
      .split(/\s+/)[0];
    if (published !== head) throw new Error("current branch is not fully pushed to origin");
    if (!existsSync(join(root, ".env")))
      throw new Error(".env is missing; move credentials explicitly before migration");
  } catch (error) {
    console.error(
      c.red(`Move refused: ${error instanceof Error ? error.message : String(error)}.`),
    );
    process.exitCode = 1;
    return;
  }

  const port = resolveServePort(root, config);
  const sourceSize = Number(
    execFileSync("du", ["-sk", root], { encoding: "utf8" }).trim().split(/\s+/)[0],
  );
  if (!Number.isFinite(sourceSize) || sourceSize <= 0) {
    console.error(c.red("Move refused: could not estimate source disk usage."));
    process.exitCode = 1;
    return;
  }
  const parent = remotePath.slice(0, remotePath.lastIndexOf("/")) || "/";
  const preflightScript = `set -eu; for bin in bun git rsync; do command -v "$bin" >/dev/null; done; test ! -e ${shellQuote(remotePath)}; test -d ${shellQuote(parent)}; test -w ${shellQuote(parent)}; avail=$(df -Pk ${shellQuote(parent)} | awk 'END {print $4}'); test "$avail" -ge ${Math.ceil(sourceSize * 1.25)}; if command -v ss >/dev/null; then ! ss -ltn | grep -Eq '[:.]${port}[[:space:]]'; elif command -v lsof >/dev/null; then ! lsof -nP -iTCP:${port} -sTCP:LISTEN >/dev/null 2>&1; else echo 'Cannot verify destination port: install ss or lsof' >&2; exit 1; fi`;
  if (ssh(remote, preflightScript).status !== 0) {
    console.error(c.red("Destination preflight failed (tools, path, disk, or port)."));
    process.exitCode = 1;
    return;
  }
  if (
    ssh(
      remote,
      `git clone --branch ${shellQuote(branch)} ${shellQuote(origin)} ${shellQuote(remotePath)}`,
    ).status !== 0
  ) {
    console.error(c.red("Destination clone failed; source remains intact."));
    process.exitCode = 1;
    return;
  }
  if (
    run("rsync", [
      "-a",
      "--chmod=F600",
      "--",
      `${resolve(root)}/.env`,
      `${remote}:${shellQuote(`${remotePath}/.env`)}`,
    ]).status !== 0
  ) {
    process.exitCode = 1;
    return;
  }
  const sourceService = await getServiceStatus(root);
  if (!sourceService) {
    console.error(
      c.red(
        "Move refused: install a managed source service first so it can be stopped for a consistent state snapshot.",
      ),
    );
    process.exitCode = 1;
    return;
  }
  const sourceWasRunning = sourceService.status === "running";
  if (sourceWasRunning && !(await stopService(root)).ok) {
    console.error(c.red("Could not stop source service for a consistent runtime-state snapshot."));
    process.exitCode = 1;
    return;
  }
  const restoreSource = async () => {
    if (sourceWasRunning) await startService(root);
  };
  for (const relative of stateDirectories(config)) {
    const source = join(root, relative);
    if (!existsSync(source)) continue;
    if (
      ssh(remote, `mkdir -p ${shellQuote(`${remotePath}/${relative}`)}`).status !== 0 ||
      run("rsync", [
        "-a",
        ...(relative === config.cacheDir ? ["--exclude=locks", "--exclude=*.lock"] : []),
        "--",
        `${resolve(source)}/`,
        `${remote}:${shellQuote(`${remotePath}/${relative}/`)}`,
      ]).status !== 0
    ) {
      await restoreSource();
      process.exitCode = 1;
      return;
    }
  }
  const portConfig = config.servePort
    ? ""
    : `if ! grep -Eq '^[[:space:]]*servePort[[:space:]]*=' repoos.toml; then tmp=$(mktemp); { printf 'servePort = ${port}\\n'; cat repoos.toml; } > "$tmp"; mv "$tmp" repoos.toml; fi;`;
  const buildAndInstall = `cd ${shellQuote(remotePath)} && ${portConfig} bun install --frozen-lockfile && bun run build && repoos service install`;
  if (ssh(remote, buildAndInstall).status !== 0) {
    await restoreSource();
    console.error(
      c.yellow(
        "Destination build or service installation failed. Source service was restored; remove or repair the incomplete destination before retrying.",
      ),
    );
    process.exitCode = 1;
    return;
  }
  if (ssh(remote, `cd ${shellQuote(remotePath)} && repoos service start`).status !== 0) {
    const stopped = ssh(remote, `cd ${shellQuote(remotePath)} && repoos service stop`);
    if (stopped.status === 0) await restoreSource();
    console.error(
      c.yellow(
        stopped.status === 0
          ? "Destination start failed and its service is stopped; source service was restored."
          : "Destination start failed and could not be confirmed stopped; source remains stopped to avoid concurrent writers.",
      ),
    );
    process.exitCode = 1;
    return;
  }
  if (ssh(remote, `cd ${shellQuote(remotePath)} && repoos service health`).status !== 0) {
    const stopped = ssh(remote, `cd ${shellQuote(remotePath)} && repoos service stop`);
    if (stopped.status === 0) await restoreSource();
    console.error(
      c.yellow(
        stopped.status === 0
          ? "Destination health check failed and its service is stopped; source service was restored."
          : "Destination health failed and could not be confirmed stopped; source remains stopped to avoid concurrent writers.",
      ),
    );
    process.exitCode = 1;
    return;
  }
  console.log(
    c.green(
      `Destination is healthy on port ${port}. Source service is stopped for this consistent cutover; use "repoos move rollback ${remote}:${remotePath}" to switch back. Update client endpoints and verify the destination.`,
    ),
  );
}
