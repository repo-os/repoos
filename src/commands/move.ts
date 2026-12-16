/** Additive project migration. The source checkout and service are never deleted. */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { boardRoot, loadConfig, resolveServePort } from "../core/config.js";
import { createRepoOS } from "../core/repoos.js";
import { c } from "../cli/colors.js";
import { isTaskClosingOut } from "../server/close-out-lock.js";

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

export async function cmdMove(args: string[]): Promise<void> {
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
  if (refuseBusyTasks(root, config.cacheDir)) return;
  const splitAt = destination.indexOf(":");
  const remote = splitAt < 0 ? "" : destination.slice(0, splitAt);
  const remotePath = splitAt < 0 ? "" : destination.slice(splitAt + 1);
  if (!/^[-\w.]+@[-\w.]+$/.test(remote) || !remotePath.startsWith("/")) {
    console.error(c.red("Destination must be user@host:/absolute/path."));
    process.exitCode = 2;
    return;
  }

  if (action === "rollback") {
    const stopped = run("ssh", [remote, `cd ${JSON.stringify(remotePath)} && repoos service stop`]);
    if (stopped.status !== 0) {
      console.error(c.red("Could not stop destination service; source was not started."));
      process.exitCode = 1;
      return;
    }
    const started = run("repoos", ["service", "start"]);
    if (started.status !== 0) {
      console.error(
        c.red(
          "Destination stopped, but source service did not start. Run `repoos service start` on the source.",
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
  const preflight = `set -eu; command -v bun >/dev/null; command -v git >/dev/null; command -v rsync >/dev/null; command -v repoos >/dev/null; test ! -e ${JSON.stringify(remotePath)}; mkdir -p ${JSON.stringify(remotePath)}; test -w ${JSON.stringify(remotePath)}; df -Pk ${JSON.stringify(remotePath)}; ! (command -v ss >/dev/null && ss -ltn | grep -Eq '[:.]${port}[[:space:]]')`;
  if (run("ssh", [remote, preflight]).status !== 0) {
    console.error(c.red("Destination preflight failed (tools, path, disk, or port)."));
    process.exitCode = 1;
    return;
  }
  if (run("ssh", [remote, `rmdir ${JSON.stringify(remotePath)}`]).status !== 0) {
    process.exitCode = 1;
    return;
  }
  if (
    run("ssh", [
      remote,
      `git clone --branch ${JSON.stringify(branch)} ${JSON.stringify(origin)} ${JSON.stringify(remotePath)}`,
    ]).status !== 0
  ) {
    console.error(c.red("Destination clone failed; source remains intact."));
    process.exitCode = 1;
    return;
  }
  if (
    run("rsync", ["-a", "--chmod=F600", `${resolve(root)}/.env`, `${remote}:${remotePath}/.env`])
      .status !== 0
  ) {
    process.exitCode = 1;
    return;
  }
  if (
    existsSync(join(root, ".repoos")) &&
    run("rsync", [
      "-a",
      "--exclude=locks",
      "--exclude=*.lock",
      `${resolve(root)}/.repoos/`,
      `${remote}:${remotePath}/.repoos/`,
    ]).status !== 0
  ) {
    process.exitCode = 1;
    return;
  }
  if (
    existsSync(join(root, ".attachments")) &&
    run("rsync", ["-a", `${resolve(root)}/.attachments/`, `${remote}:${remotePath}/.attachments/`])
      .status !== 0
  ) {
    process.exitCode = 1;
    return;
  }
  const setup = `cd ${JSON.stringify(remotePath)} && bun install --frozen-lockfile && bun run build && repoos service install && repoos service start && repoos service health`;
  if (run("ssh", [remote, setup]).status !== 0) {
    console.error(
      c.yellow(
        "Destination setup or health failed. Source remains intact; stop the incomplete destination before retrying.",
      ),
    );
    process.exitCode = 1;
    return;
  }
  console.log(
    c.green(
      `Destination is healthy on port ${port}. Source remains intact. Update client endpoints, verify the destination, then stop the source service when ready.`,
    ),
  );
}
