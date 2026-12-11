/**
 * Coding-agent detection — tells the Agents page what is actually installed,
 * headless-drivable, and missing on the machine.
 *
 * Zero runtime deps: `node:fs` / `node:path` for PATH resolution (no `which`),
 * `node:child_process` for a best-effort `--version` probe. Everything here is
 * fail-soft: a missing binary, a broken PATH entry, or a hung version probe
 * must never throw — callers (the HTTP endpoint, the UI) always get a row.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { accessSync, constants, readdirSync, readFileSync } from "node:fs";
import { basename, delimiter, dirname, join, isAbsolute, resolve } from "node:path";
import { AGENT_CLIS } from "./config.js";
import { compatibilityForAgent, type AgentCompatibility } from "./agent-compatibility.js";
import { CURSOR_LOGIN_COMMAND } from "./cursor-auth.js";

/** A coding agent RepoOS knows about, regardless of whether it is installed. */
export interface KnownAgent {
  /** Stable id, e.g. "opencode", "qwen-code". */
  id: string;
  /** Display name, e.g. "claude code". */
  name: string;
  /**
   * The `AGENT_CLIS` identifier this agent corresponds to when `drivable`,
   * e.g. "claude code" for the `id: "claude-code"` entry, or "cursor" for
   * `id: "cursor"` (whose display `name` is "cursor agent"). `id` and this
   * value diverge for exactly the multi-word/hyphenated agents, which used to
   * make any code that favorited or filtered by `id` silently fail to match
   * `AGENT_CLIS`-keyed data (#0404 follow-up: favoriting "claude code" in the
   * detected-agents list didn't make it through the agent+model selector's
   * favorites filter, because that filter matches against `AGENT_CLIS`
   * strings while the favorite was stored under `id`). `undefined` when
   * `drivable` is false — there is no `AGENT_CLIS` entry to map to.
   */
  cli?: (typeof AGENT_CLIS)[number];
  /** The primary binary searched on PATH. */
  binary: string;
  /**
   * Additional exact binary names to search on PATH alongside `binary`.
   * Useful when a tool ships under multiple names (e.g. "opencode2" as an alias
   * for "opencode"). All resolved paths are merged into `allBinaries`.
   */
  binaryAliases?: string[];
  /**
   * When set, every executable in each PATH directory whose name starts with
   * `<binaryPrefix>-` is also included. Enables discovery of profile-suffixed
   * installs such as `claude-work` or `claude-jago` alongside the base `claude`.
   */
  binaryPrefix?: string;
  /** True when RepoOS has a driver for this CLI (can start headless runs). */
  drivable: boolean;
  /** Copyable install hint shown when the CLI is missing. */
  installHint: string;
  /** Copyable sign-in hint shown when the binary is installed but not logged in. */
  authHint?: string;
  /**
   * Arguments (after the binary) whose JSON stdout reports authentication
   * state. Only set for CLIs that expose a reliable machine-readable status
   * probe; the parser is {@link parseAuthState}. Probed only when the binary
   * is installed and headless.
   */
  authCheckArgs?: string[];
  /** One-line capability note shown in the Agents UI. */
  capability?: string;
}

/** One discovered binary for an agent (when multiple copies exist on PATH). */
export interface DetectedBinary {
  /** The filename used to locate this binary (e.g. "opencode2" or "claude-work"). */
  name: string;
  path: string;
  version: string | null;
  headless: boolean;
}

/** One row of the detection result. */
export interface DetectedAgent extends KnownAgent {
  /** Whether the binary resolves on PATH. */
  installed: boolean;
  /** Absolute path of the resolved binary, or null when not found. */
  path: string | null;
  /** First line of `--version` output, or null when the probe failed. */
  version: string | null;
  /**
   * Whether the installed binary is headless-drivable:
   * - `false` — a desktop-only install (e.g. a macOS `.app` bundle shadows PATH)
   * - `true` — headless-capable
   * - `null` — not installed (headless is unknown)
   */
  headless: boolean | null;
  /**
   * Authentication state reported by the CLI's own status probe:
   * - `true` — logged in
   * - `false` — installed but not authenticated
   * - `null` — no probe available, or it timed out / returned unparseable output
   */
  auth: boolean | null;
  /** Version-contract result; this is advisory and does not replace capability checks. */
  compatibility?: AgentCompatibility;
  /** Found outside the server PATH. */
  outsidePath?: boolean;
  /**
   * All copies of this binary found across PATH directories, in PATH order.
   * Only populated when more than one distinct path is found. `path`/`version`
   * always reflect the first (highest-priority) entry.
   */
  allBinaries?: DetectedBinary[];
}

/** Default ceiling on the `--version` probe, ms. A hung binary is SIGKILLed. */
export const VERSION_TIMEOUT_MS = 1500;
/** Cap on the version string kept for display. */
const VERSION_MAX_LEN = 200;

/** The known agent list. `drivable` mirrors the drivers in src/server/agents.ts. */
export const KNOWN_AGENTS: KnownAgent[] = [
  {
    id: "opencode",
    name: "opencode",
    cli: "opencode",
    binary: "opencode",
    binaryAliases: ["opencode2"],
    drivable: true,
    installHint: "npm i -g opencode-ai",
  },
  {
    id: "claude-code",
    name: "claude code",
    cli: "claude code",
    binary: "claude",
    binaryPrefix: "claude",
    drivable: true,
    installHint: "npm i -g @anthropic-ai/claude-code",
  },
  {
    id: "qwen-code",
    name: "qwen code",
    cli: "qwen code",
    binary: "qwen",
    drivable: true,
    installHint: "npm i -g @qwen-code/qwen-code",
  },
  {
    id: "codex",
    name: "codex",
    cli: "codex",
    binary: "codex",
    drivable: true,
    installHint: "npm i -g @openai/codex",
  },
  {
    id: "copilot",
    name: "github copilot",
    cli: "github copilot",
    binary: "copilot",
    drivable: true,
    installHint: "npm i -g @github/copilot",
  },
  {
    id: "antigravity",
    name: "antigravity",
    cli: "antigravity",
    binary: "agy",
    drivable: true,
    installHint: "curl -fsSL https://antigravity.google/cli/install.sh | bash",
    authHint:
      "Run `agy` once to sign in (local keyring or SSH browser code), or configure GEMINI_API_KEY with modelProvider=gemini.",
    authCheckArgs: ["-p", "/model", "--output-format", "json"],
    capability: "Headless stream-JSON, verified model discovery, and conversation resume",
  },
  {
    id: "kiro",
    name: "kiro",
    cli: "kiro",
    binary: "kiro-cli",
    drivable: true,
    installHint: "npm i -g kiro-cli",
  },
  {
    id: "pi",
    name: "pi",
    cli: "pi",
    binary: "pi",
    drivable: true,
    installHint: "npm i -g @earendil-works/pi-coding-agent",
    authHint:
      "Run `pi` once to sign in, or configure provider credentials; `pi auth check` reports readiness.",
    capability: "Strict JSONL event stream, documented session resume, and no approval prompts",
  },
  {
    id: "cursor",
    name: "cursor agent",
    cli: "cursor",
    binary: "cursor-agent",
    drivable: true,
    installHint: "curl https://cursor.com/install -fsS | bash",
    authHint: `${CURSOR_LOGIN_COMMAND}   (or export CURSOR_API_KEY=<key>)`,
    authCheckArgs: ["status", "--format", "json"],
    capability: "Print mode with stream-JSON, session resume, and model selection",
  },
  {
    id: "crush",
    name: "crush",
    cli: "crush",
    binary: "crush",
    drivable: true,
    // Charm's terminal coding agent. CLI-only (there is no auth-status JSON
    // probe — `crush login`/`logout` are interactive), so authentication is a
    // plain hint rather than an `authCheckArgs` probe.
    installHint: "brew install charmbracelet/tap/crush",
    authHint:
      "Run `crush` once to configure a provider interactively. With no provider configured, `crush run` exits with: no providers configured - please run 'crush' to set up a provider interactively.",
    capability:
      "Plain-text headless runs, unconditional auto-approval in run mode, and `crush models`",
  },
  {
    id: "muse",
    name: "muse",
    cli: "muse",
    binary: "muse",
    drivable: true,
    // Meta's terminal coding agent. Like crush, authentication is interactive
    // (`muse login` / `muse auth`); there is no verified machine-readable
    // auth-status probe, so authentication is a plain hint rather than an
    // `authCheckArgs` probe.
    installHint: "curl -fsSL https://dev.meta.ai/install.sh | sh",
    authHint:
      "Run `muse login` once to sign in; headless `muse exec` runs use the stored credentials.",
    capability:
      "Headless JSONL stream (`muse exec --json`), UUID session resume, and read-only advisory turns",
  },
];

const WIN32_SCRIPT_RE = /\.(cmd|bat)$/i;
/** A binary inside a macOS `.app` bundle: `Foo.app/Contents/MacOS/<bin>`. */
const APP_BUNDLE_RE = /\.app[\/\\]Contents[\/\\]MacOS[\/\\]/i;
/**
 * `--version` output signatures of a desktop app that re-opens its GUI instead
 * of answering on stdout. Deliberately narrow and opencode-only to avoid false
 * positives from headless CLIs that embed Electron.
 */
const DESKTOP_OUTPUT_SIGNATURES: RegExp[] = [
  /relaunch/i,
  /desktop application/i,
  /launching the desktop/i,
  /this app is a desktop/i,
];

/** True when `p` exists and is executable (X_OK; F_OK on Windows). */
export function isExecutable(p: string): boolean {
  try {
    accessSync(p, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Candidate filenames for a binary name (Windows adds `.cmd` / `.exe` / `.bat`). */
export function binaryCandidates(binary: string): string[] {
  const out = [binary];
  if (process.platform === "win32") {
    out.push(`${binary}.cmd`, `${binary}.exe`, `${binary}.bat`);
  }
  return out;
}

/**
 * Resolve a binary name against a PATH string. Returns the first existing,
 * executable candidate, or null. PATH search order is preserved; empty entries
 * are skipped.
 */
export function resolveBinary(
  binary: string,
  pathEnv: string = process.env.PATH ?? "",
): string | null {
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir) continue;
    for (const name of binaryCandidates(binary)) {
      const full = join(dir, name);
      if (isExecutable(full)) return full;
    }
  }
  return null;
}

/** Search common Node manager installations after the inherited PATH. */
export function nodeManagerBins(env: NodeJS.ProcessEnv = process.env): string[] {
  const home = env.HOME || env.USERPROFILE;
  if (!home) return [];
  const data = env.XDG_DATA_HOME || join(home, ".local", "share");
  const versions = [
    join(env.NVM_DIR || join(home, ".nvm"), "versions", "node"),
    join(env.FNM_DIR || join(data, "fnm"), "node-versions"),
    join(env.MISE_DATA_DIR || join(data, "mise"), "installs", "node"),
  ];
  const versioned: Array<{ version: string; dir: string }> = [];
  for (const root of versions) {
    try {
      for (const version of readdirSync(root)) {
        if (!/^v?\d+\.\d+\.\d+(?:[-+].*)?$/.test(version)) continue;
        versioned.push({
          version,
          dir: join(root, version, root.includes("node-versions") ? "installation/bin" : "bin"),
        });
      }
    } catch {
      /* manager not installed */
    }
  }
  versioned.sort((a, b) => {
    const parse = (v: string) => v.replace(/^v/, "").split("+", 1)[0].split("-", 2);
    const [av, ap] = parse(a.version);
    const [bv, bp] = parse(b.version);
    const numeric = bv.localeCompare(av, undefined, { numeric: true });
    if (numeric) return numeric;
    if (!ap && bp) return -1;
    if (ap && !bp) return 1;
    return (bp ?? "").localeCompare(ap ?? "", undefined, { numeric: true });
  });
  let prefix = env.npm_config_prefix || env.NPM_CONFIG_PREFIX;
  if (!prefix) {
    try {
      prefix = readFileSync(join(home, ".npmrc"), "utf8").match(
        /^\s*prefix\s*=\s*["']?([^\s"']+)/m,
      )?.[1];
    } catch {
      /* no user npm configuration */
    }
  }
  if (prefix?.startsWith("~/")) prefix = join(home, prefix.slice(2));
  return [
    ...versioned.map((v) => v.dir),
    join(env.VOLTA_HOME || join(home, ".volta"), "bin"),
    join(env.MISE_DATA_DIR || join(data, "mise"), "shims"),
    ...(prefix && isAbsolute(prefix) ? [join(prefix, "bin")] : []),
  ];
}

/** Resolve a command consistently for detection and launching. */
export function resolveAgentBinary(
  binary: string,
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd(),
): string | null {
  if (binary.includes("/") || binary.includes("\\")) return null;
  const known = KNOWN_AGENTS.find((a) => a.binary === binary);
  const names = [binary, ...(known?.binaryAliases ?? [])];
  const pathDirs = (env.PATH ?? "")
    .split(delimiter)
    .filter(Boolean)
    .map((dir) => resolve(cwd, dir));
  // Match detection: a named primary on PATH takes priority over aliases.
  for (const name of names) {
    const found = resolveBinary(name, pathDirs.join(delimiter));
    if (found) return found;
  }
  for (const dir of nodeManagerBins(env)) {
    for (const name of names) {
      const found = resolveBinary(name, dir);
      if (found) return found;
    }
  }
  return null;
}

/** Provide the executable and, when needed, a managed Node interpreter. */
export function agentBinaryEnv(binaryPath: string, env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const binDir = dirname(binaryPath);
  const nodeDir =
    resolveBinary("node", binDir) || resolveBinary("node", env.PATH ?? "")
      ? null
      : nodeManagerBins(env).find((dir) => resolveBinary("node", dir));
  return { ...env, PATH: [binDir, ...(nodeDir ? [nodeDir] : []), env.PATH ?? ""].join(delimiter) };
}

/**
 * Like {@link resolveBinary} but returns every distinct path found across all
 * PATH directories, in PATH order (highest priority first). Deduplicates by
 * resolved path so symlink chains don't produce phantom duplicates.
 */
export function resolveAllBinaries(
  binary: string,
  pathEnv: string = process.env.PATH ?? "",
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir) continue;
    for (const name of binaryCandidates(binary)) {
      const full = join(dir, name);
      if (isExecutable(full) && !seen.has(full)) {
        seen.add(full);
        out.push(full);
      }
    }
  }
  return out;
}

/**
 * Scan each PATH directory for executables whose filename starts with
 * `<prefix>-`. Useful for profile-suffixed real binaries like `claude-work`.
 * Shell aliases are invisible to this scan.
 */
export function resolvePrefixedBinaries(
  prefix: string,
  pathEnv: string = process.env.PATH ?? "",
): Array<{ name: string; path: string }> {
  const seen = new Set<string>();
  const out: Array<{ name: string; path: string }> = [];
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir) continue;
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.startsWith(`${prefix}-`)) continue;
      const full = join(dir, entry);
      if (isExecutable(full) && !seen.has(full)) {
        seen.add(full);
        out.push({ name: entry, path: full });
      }
    }
  }
  return out;
}

/** True when a resolved binary path lives inside a macOS `.app` bundle. */
export function isAppBundleBinary(p: string): boolean {
  return APP_BUNDLE_RE.test(p.replace(/\\/g, "/"));
}

/** True when `--version` output carries a desktop-app relaunch signature. */
export function isDesktopOutputSignature(version: string | null): boolean {
  if (!version) return false;
  return DESKTOP_OUTPUT_SIGNATURES.some((re) => re.test(version));
}

/**
 * Capture the first line of `<binaryPath> --version` output. Never throws and
 * never hangs: a spawn failure, error event, or the timeout all resolve null.
 */
export function captureVersion(binaryPath: string, timeoutMs: number): Promise<string | null> {
  return new Promise((resolve) => {
    const needsShell = process.platform === "win32" && WIN32_SCRIPT_RE.test(binaryPath);
    let proc: ChildProcess;
    try {
      proc = spawn(binaryPath, ["--version"], {
        stdio: ["ignore", "pipe", "pipe"],
        shell: needsShell,
        env: agentBinaryEnv(binaryPath, process.env),
      });
    } catch {
      resolve(null);
      return;
    }

    let out = "";
    let errOut = "";
    let settled = false;
    const done = (v: string | null): void => {
      if (settled) return;
      settled = true;
      resolve(v);
    };

    const timer = setTimeout(() => {
      try {
        proc.kill("SIGKILL");
      } catch {
        /* already gone */
      }
      done(null);
    }, timeoutMs);

    proc.stdout?.on("data", (c: Buffer) => {
      out += c.toString("utf8");
    });
    proc.stderr?.on("data", (c: Buffer) => {
      errOut += c.toString("utf8");
    });
    proc.on("error", () => {
      clearTimeout(timer);
      done(null);
    });
    proc.on("exit", () => {
      clearTimeout(timer);
      const text = `${out}${errOut ? ` ${errOut.trim()}` : ""}`.trim();
      if (!text) {
        done(null);
        return;
      }
      const first = text.split(/\r?\n/)[0].trim();
      done(first.length > VERSION_MAX_LEN ? first.slice(0, VERSION_MAX_LEN) : first);
    });
  });
}

export interface DetectOptions {
  /** PATH string to search. Defaults to `process.env.PATH`. */
  pathEnv?: string;
  /** `--version` probe timeout in ms. Defaults to VERSION_TIMEOUT_MS. */
  versionTimeoutMs?: number;
  /** Agent list to probe (tests inject a narrowed list). */
  agents?: readonly KnownAgent[];
  /** Whether to run the CLI auth probe too. Default: true. */
  probeAuth?: boolean;
  /**
   * Called as each agent result resolves so the caller can stream it.
   * Results still accumulate for the final return value.
   */
  onResult?: (agent: DetectedAgent) => void;
}

/**
 * Parse a CLI's auth-status JSON. Deliberately tolerant of the handful of
 * boolean-ish shapes a status command might use; anything unrecognized is
 * `null` (unknown), never a fabricated false.
 */
export function parseAuthState(text: string): boolean | null {
  let value: unknown;
  try {
    value = JSON.parse(text.trim());
  } catch {
    return null;
  }
  if (!value || typeof value !== "object") return null;
  const obj = value as Record<string, unknown>;
  if (typeof obj.isAuthenticated === "boolean") return obj.isAuthenticated;
  if (typeof obj.authenticated === "boolean") return obj.authenticated;
  if (typeof obj.status === "string") {
    const status = obj.status.trim().toLowerCase();
    if (status === "authenticated" || status === "success") return true;
    if (status === "unauthenticated" || status === "not_authenticated") return false;
    if (status === "error") {
      const error = obj.error;
      const message =
        typeof error === "string"
          ? error
          : error &&
              typeof error === "object" &&
              typeof (error as Record<string, unknown>).message === "string"
            ? ((error as Record<string, unknown>).message as string)
            : "";
      if (/auth|sign[ -]?in|credential|api key|login/i.test(message)) return false;
    }
  }
  return null;
}

/**
 * Run a CLI's auth-status command and parse its JSON stdout. Never throws and
 * never hangs: a spawn failure, error, non-zero exit, timeout, or unparseable
 * output all resolve `null`.
 */
export function captureAuthState(
  binaryPath: string,
  args: string[],
  timeoutMs: number,
): Promise<boolean | null> {
  return new Promise((resolve) => {
    const needsShell = process.platform === "win32" && WIN32_SCRIPT_RE.test(binaryPath);
    let proc: ChildProcess;
    try {
      proc = spawn(binaryPath, args, {
        stdio: ["ignore", "pipe", "pipe"],
        shell: needsShell,
        env: agentBinaryEnv(binaryPath, process.env),
      });
    } catch {
      resolve(null);
      return;
    }

    let out = "";
    let settled = false;
    const done = (v: boolean | null): void => {
      if (settled) return;
      settled = true;
      resolve(v);
    };
    const timer = setTimeout(() => {
      try {
        proc.kill("SIGKILL");
      } catch {
        /* already gone */
      }
      done(null);
    }, timeoutMs);

    proc.stdout?.on("data", (c: Buffer) => {
      if (out.length < VERSION_MAX_LEN * 8) out += c.toString("utf8");
    });
    proc.on("error", () => {
      clearTimeout(timer);
      done(null);
    });
    proc.on("exit", () => {
      clearTimeout(timer);
      done(parseAuthState(out));
    });
  });
}

/** Probe a single binary path and return its headless + version details. */
async function probeBinary(
  binaryPath: string,
  agentId: string,
  timeoutMs: number,
): Promise<{ version: string | null; headless: boolean }> {
  const appBundle = isAppBundleBinary(binaryPath);
  let version: string | null = null;
  if (!appBundle) {
    try {
      version = await captureVersion(binaryPath, timeoutMs);
    } catch {
      version = null;
    }
  }
  const desktopOnly = appBundle || (agentId === "opencode" && isDesktopOutputSignature(version));
  return { version, headless: !desktopOnly };
}

/**
 * Probe every known coding agent: resolve all copies of its binary on PATH,
 * capture versions, and emit each result via `opts.onResult` as it resolves.
 * The returned array is in the same order as `KNOWN_AGENTS`.
 *
 * A binary inside a macOS `.app` bundle is reported as desktop-only and skips
 * the version probe (spawning it could relaunch a GUI app).
 */
export async function detectAgents(opts: DetectOptions = {}): Promise<DetectedAgent[]> {
  const pathEnv = opts.pathEnv ?? process.env.PATH ?? "";
  const fallbackPath = nodeManagerBins().join(delimiter);
  const timeoutMs = opts.versionTimeoutMs ?? VERSION_TIMEOUT_MS;
  const list = opts.agents ?? KNOWN_AGENTS;
  const probeAuth = opts.probeAuth ?? true;

  // Preserve output order via index slots filled as each probe settles.
  const results: DetectedAgent[] = new Array(list.length);

  await Promise.all(
    list.map(async (agent, i) => {
      // Collect all named binary candidates: primary + aliases + prefix scan.
      const seen = new Set<string>();
      const namedPaths: Array<{ name: string; path: string }> = [];
      for (const bin of [agent.binary, ...(agent.binaryAliases ?? [])]) {
        for (const p of resolveAllBinaries(bin, pathEnv)) {
          if (!seen.has(p)) {
            seen.add(p);
            namedPaths.push({ name: bin, path: p });
          }
        }
      }
      if (agent.binaryPrefix) {
        for (const { name, path: p } of resolvePrefixedBinaries(agent.binaryPrefix, pathEnv)) {
          if (!seen.has(p)) {
            seen.add(p);
            namedPaths.push({ name, path: p });
          }
        }
      }

      if (!namedPaths.length) {
        for (const dir of fallbackPath.split(delimiter)) {
          for (const bin of [agent.binary, ...(agent.binaryAliases ?? [])]) {
            const p = resolveBinary(bin, dir);
            if (p) {
              namedPaths.push({ name: bin, path: p });
              break;
            }
          }
          if (namedPaths.length) break;
        }
      }

      if (!namedPaths.length) {
        const row: DetectedAgent = {
          ...agent,
          installed: false,
          path: null,
          version: null,
          headless: null,
          auth: null,
          compatibility: compatibilityForAgent({
            cli: agent.cli,
            version: null,
            drivable: agent.drivable,
          }),
        };
        results[i] = row;
        opts.onResult?.(row);
        return;
      }

      // Probe all found copies concurrently.
      const probed = await Promise.all(
        namedPaths.map(async ({ name, path: p }) => ({
          name,
          path: p,
          ...(await probeBinary(p, agent.id, timeoutMs)),
        })),
      );

      const primary = probed[0];
      const allBinaries: DetectedBinary[] = probed.map((b) => ({
        name: b.name,
        path: b.path,
        version: b.version,
        headless: b.headless,
      }));

      let auth: boolean | null = null;
      if (probeAuth && primary.headless && agent.authCheckArgs?.length) {
        try {
          auth = await captureAuthState(primary.path, agent.authCheckArgs, timeoutMs);
        } catch {
          auth = null;
        }
      }

      const row: DetectedAgent = {
        ...agent,
        installed: true,
        path: primary.path,
        outsidePath: !resolveAllBinaries(primary.name, pathEnv).includes(primary.path),
        version: primary.version,
        headless: primary.headless,
        auth,
        compatibility: compatibilityForAgent({
          cli: agent.cli,
          version: primary.version,
          drivable: agent.drivable,
        }),
        ...(allBinaries.length > 1 ? { allBinaries } : {}),
      };
      results[i] = row;
      opts.onResult?.(row);
    }),
  );

  return results;
}
