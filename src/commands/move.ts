/** Safe, additive host migration helper. It never stops or removes the source. */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { boardRoot, loadConfig, resolveServePort } from "../core/config.js";
import { c } from "../cli/colors.js";

function run(command: string, args: string[], cwd?: string) {
  return spawnSync(command, args, { cwd, encoding: "utf8", stdio: "inherit" });
}

export async function cmdMove(args: string[]): Promise<void> {
  if (args.includes("--help") || args.length !== 2 || !["prepare", "rollback"].includes(args[0]!)) {
    console.log(
      "Usage: repoos move prepare <user@host:/absolute/path>\n       repoos move rollback <user@host>",
    );
    console.log(
      "Prepare copies this checkout and selected runtime state to a new host. Source is never deleted.",
    );
    return;
  }
  const [action, destination] = args as [string, string];
  const { root } = boardRoot();
  if (action === "rollback") {
    console.error(
      "Rollback is performed on the former source host: stop the destination service, then run `repoos service start` there. This command does not remotely stop services.",
    );
    process.exitCode = 2;
    return;
  }
  if (!/^[-\w.]+@[-\w.]+:.+/.test(destination!)) {
    console.error(c.red("Destination must be user@host:/absolute/path."));
    process.exitCode = 2;
    return;
  }
  const tasksDir = join(root, "work");
  const busy: string[] = [];
  if (existsSync(tasksDir))
    for (const name of readdirSync(tasksDir)) {
      if (!/^\d.*\.md$/.test(name)) continue;
      const body = readFileSync(join(tasksDir, name), "utf8");
      const status = body.match(/^status:\s*["']?([\w-]+)/m)?.[1];
      if (["active", "review", "closing_out", "closing-out"].includes(status ?? ""))
        busy.push(`${name} (${status})`);
    }
  if (busy.length) {
    console.error(
      c.red("Move refused: tasks are active, in review, or closing out:\n  " + busy.join("\n  ")),
    );
    console.error("Finish or pause these tasks and wait for close-out to settle before migrating.");
    process.exitCode = 1;
    return;
  }
  const [remote, remotePath] = destination!.split(":", 2);
  const preflight =
    "command -v bun >/dev/null && command -v git >/dev/null && command -v rsync >/dev/null && mkdir -p " +
    JSON.stringify(remotePath!) +
    " && test -w " +
    JSON.stringify(remotePath!) +
    " && df -Pk " +
    JSON.stringify(remotePath!);
  const probe = run("ssh", [remote!, preflight]);
  if (probe.status !== 0) {
    console.error(
      c.red("Destination preflight failed (requires bun, git, rsync, writable disk space)."),
    );
    process.exitCode = 1;
    return;
  }
  const config = loadConfig(root);
  const port = resolveServePort(root, config);
  const sync = run("rsync", [
    "-a",
    "--exclude=.git",
    "--exclude=node_modules",
    "--exclude=dist",
    "--exclude=.repoos/locks",
    "--exclude=.repoos/*.lock",
    `${resolve(root)}/`,
    `${remote}:${remotePath}/`,
  ]);
  if (sync.status !== 0) {
    process.exitCode = 1;
    return;
  }
  const runtime = run("rsync", [
    "-a",
    "--exclude=locks",
    "--exclude=*.lock",
    `${resolve(root)}/.repoos/`,
    `${remote}:${remotePath}/.repoos/`,
  ]);
  if (runtime.status !== 0) {
    process.exitCode = 1;
    return;
  }
  const install = run("ssh", [
    remote!,
    `cd ${JSON.stringify(remotePath!)} && repoos service install && repoos service start && repoos service health`,
  ]);
  if (install.status !== 0) {
    console.error(
      c.yellow(
        "Destination setup/health failed. Source remains intact; stop/remove the incomplete destination service before retrying.",
      ),
    );
    process.exitCode = 1;
    return;
  }
  console.log(
    c.green(
      `Destination is healthy on port ${port}. Source remains intact. Update CLI/app/Remote Control endpoints, then stop the source service only after verifying the destination.`,
    ),
  );
}
