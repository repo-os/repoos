import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export function expandHome(path: string): string {
  return path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;
}

export async function readDeployToken(options: {
  env?: NodeJS.ProcessEnv;
  tokenEnv?: string;
  tokenFile?: string;
  repoRoot: string;
}): Promise<string | null> {
  const env = options.env ?? process.env;
  const envName = options.tokenEnv?.trim() || "REPOOS_DEV_UPDATE_TOKEN";
  const direct = env[envName]?.trim();
  if (direct) return validateToken(direct);
  const candidates = [
    options.tokenFile ? expandHome(options.tokenFile) : "",
    join(options.repoRoot, "config/dev-update.token"),
    join(homedir(), ".config/repoos/dev-update.token"),
  ].filter(Boolean);
  for (const path of candidates) {
    try {
      const token = (await readFile(path, "utf8")).replace(/\s/g, "");
      if (token) return validateToken(token);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return null;
}

export function validateToken(token: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(token)) {
    throw new Error("Dev update token must use only [A-Za-z0-9_-]");
  }
  if (token.length < 16 || token.length > 128) {
    throw new Error("Dev update token must be 16–128 characters");
  }
  return token;
}
