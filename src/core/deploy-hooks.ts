import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { spawnDeployCommand } from "./deploy-spawn.js";

const HOOK_BODY = `#!/usr/bin/env bash
# RepoOS deploy runner — installed by \`repoos deploy hooks install\`
[ "\${1:-}" = committed ] || exit 0
[ "\${REPOOS_AUTODEPLOY:-1}" = 0 ] && exit 0
[ "$(git config --bool repoos.autodeploy 2>/dev/null)" = false ] && exit 0

branch=""
while read -r _old new ref; do
  case "$ref" in
    refs/heads/*)
      name="\${ref#refs/heads/}"
      b="\${REPOOS_DEPLOY_BRANCH:-main}"
      [ "$name" = "$b" ] && [ "$new" != 0000000000000000000000000000000000000000 ] && branch="$new"
      ;;
  esac
done
[ -n "$branch" ] || exit 0

common="$(cd "$(git rev-parse --git-common-dir)" && pwd)"
root="$(dirname "$common")"
if command -v repoos >/dev/null 2>&1; then
  (cd "$root" && nohup repoos deploy --background >/dev/null 2>&1 < /dev/null &)
elif [ -f "$root/node_modules/.bin/repoos" ]; then
  (cd "$root" && nohup "$root/node_modules/.bin/repoos" deploy --background >/dev/null 2>&1 < /dev/null &)
fi
exit 0
`;

export async function installDeployHooks(
  repoRoot: string,
  hooksDir = "scripts/git-hooks",
): Promise<string> {
  const dir = join(repoRoot, hooksDir);
  await mkdir(dir, { recursive: true });
  const hookPath = join(dir, "reference-transaction");
  await writeFile(hookPath, HOOK_BODY, { mode: 0o755 });
  const existing = await spawnDeployCommand("git", ["config", "core.hooksPath"], { cwd: repoRoot });
  if (!existing.stdout.trim()) {
    const res = await spawnDeployCommand("git", ["config", "core.hooksPath", hooksDir], {
      cwd: repoRoot,
    });
    if (res.code !== 0) throw new Error(res.stderr || "git config core.hooksPath failed");
  }
  return hookPath;
}
