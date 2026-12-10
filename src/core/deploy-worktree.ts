import { access } from "node:fs/promises";
import { join } from "node:path";
import { spawnDeployCommand } from "./deploy-spawn.js";

export type DeployGit = (args: string[], cwd: string) => Promise<{ code: number; stdout: string }>;

export async function defaultDeployGit(
  args: string[],
  cwd: string,
): Promise<{ code: number; stdout: string }> {
  const result = await spawnDeployCommand("git", args, { cwd });
  return { code: result.code, stdout: `${result.stdout}${result.stderr}` };
}

async function isGitWorktree(path: string): Promise<boolean> {
  try {
    await access(join(path, ".git"));
    return true;
  } catch {
    return false;
  }
}

/** Reset a detached deploy worktree to `commit`, keeping build caches. */
export async function syncDeployWorktree(
  git: DeployGit,
  repoRoot: string,
  worktree: string,
  commit: string,
): Promise<void> {
  if (!(await isGitWorktree(worktree))) {
    const add = await git(["worktree", "add", "--detach", worktree, commit], repoRoot);
    if (add.code !== 0) throw new Error(add.stdout || "git worktree add failed");
    return;
  }
  const checkout = await git(["checkout", "--detach", "--force", commit], worktree);
  if (checkout.code !== 0) throw new Error(checkout.stdout || "git checkout failed");
  const clean = await git(
    ["clean", "-fdq", "-e", "app/build", "-e", ".gradle", "-e", "build"],
    worktree,
  );
  if (clean.code !== 0) throw new Error(clean.stdout || "git clean failed");
}
