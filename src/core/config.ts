import { DEFAULT_ALWAYS_RUN } from "./check-plan.js";
import { isValidEmail } from "./auth.js";
/**
 * Config resolution. Zero-config by default; `repoos.toml` at the repo root
 * can override any field. We parse only the flat subset of TOML we need, again
 * to avoid a runtime dependency.
 */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { cpus } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { formatTomlError, validateToml } from "./toml-validate.js";
import type {
  Agent,
  AuthConfig,
  BuiltInAgentConfig,
  BuiltInAgentSchedule,
  CheckContrastExempt,
  CheckContrastPair,
  CheckThemeScope,
  DevInspectorConfig,
  EditorConfig,
  DevTargetConfig,
  DeploymentConfig,
  DistributionConfig,
  DistributionKind,
  ModelProviderKeysConfig,
  PreviewConfig,
  PreviewServiceConfig,
  PreviewTargetConfig,
  ShotConfig,
  ShotTargetConfig,
  ApprovalConfig,
  AutomationConfig,
  UiVerificationConfig,
  ReviewVerificationConfig,
  ReviewConfig,
  RepoOSConfig,
  ReleaseEmailConfig,
  Status,
  Assignee,
  StoriesConfig,
  TelegramConfig,
  Theme,
  UiTheme,
  WhisperConfig,
  AreaConfig,
} from "./types.js";
import {
  ACTIVITY_ANIMATION_SIZES,
  ACTIVITY_ANIMATION_SIZE_LABELS,
  ACTIVITY_ANIMATION_STYLES,
  ACTIVITY_ANIMATION_STYLE_LABELS,
  DEFAULT_ACTIVITY_ANIMATION_SIZE,
  normalizeActivityAnimationSize,
} from "./activity-animation.js";
import {
  DEFAULT_MAX_AUTO_SHOTS,
  NATIVE_LAUNCH_MODES,
  STATUSES,
  type NativeLaunchMode,
} from "./types.js";
import { agentModelAllowRows } from "./budget-allowlist.js";
import {
  loadAllowlistGroup,
  mergeAllowlistRows,
  normalizeAllowlistGroupName,
} from "./allowlist-groups.js";
import { hydrateAllowlistRuntime } from "./budget-runtime-state.js";
import {
  DEFAULT_ENGINEER_CRASH_FAILOVER_THRESHOLD,
  DEFAULT_ENGINEER_CRASH_FAILOVER_WINDOW_MS,
  MIN_ENGINEER_CRASH_FAILOVER_WINDOW_MS,
} from "./engineer-crash-recovery.js";
import {
  DEFAULT_ACTIVE_WITHOUT_ENGINEER_RECOVER_MS,
  MIN_ACTIVE_WITHOUT_ENGINEER_RECOVER_MS,
} from "./active-without-engineer-recovery.js";
import { parseModelRouting } from "./model-routing/config.js";
import { parseCheckPlanConfig } from "./check-plan.js";
import { ctoActionsSchemaDescription } from "./cto-actions.js";
import {
  DEFAULT_CTO_NUDGE_COOLDOWN_MS,
  DEFAULT_CTO_NUDGE_IDLE_MS,
  MIN_CTO_NUDGE_COOLDOWN_MS,
  MIN_CTO_NUDGE_IDLE_MS,
} from "./cto-idle-nudge.js";
import { parseDevServices, parseDevTargets, devTargetServiceErrors } from "./dev-targets.js";
import { parseDeployConfig } from "./deploy-targets.js";
import { parseTailscaleHosts } from "./remote-hosts.js";
import { DEFAULT_STORAGE_PROVIDER_ID } from "./storage/registry.js";
import {
  findTomlMultiLineClose,
  stripTomlComment,
  tomlContinuationLines,
  unquoteTomlString,
} from "./toml-line.js";

// `parseDevTargets` (#0747) lives in the node-free `core/dev-targets.ts` so the
// browser bundle can validate a target through the SAME function the server
// uses (#0749). Re-exported for the existing core/CLI importers.
export { parseDevTargets } from "./dev-targets.js";

/** Default display labels for board columns, keyed by canonical status ID. */
export const DEFAULT_COLUMN_LABELS: Record<string, string> = {
  draft: "Draft",
  inbox: "Inbox",
  ready: "Ready",
  active: "Active",
  review: "Review",
  done: "Done",
};

/** Coding agents an Agent can run under. */
export const AGENT_CLIS = [
  "opencode",
  "claude code",
  "qwen code",
  "kiro",
  "codex",
  "github copilot",
  "cursor",
  "antigravity",
  "crush",
  "pi",
  "muse",
] as const;
/** Models an Agent can pin (or "default" for the coding agent's default). */
export const AGENT_MODELS = ["default", "big pickle", "deepseek v4"] as const;

/**
 * Built-in agents, seeded at runtime when the config has none. These ARE the
 * role templates `repoos init` ends up with: a project with no `[[agents]]`
 * rows gets them on first start. Keep each role's text general — project rules
 * (runtime choice, files never to commit, dependency policy, path rules) belong
 * in that project's own `AGENTS.md` and `[[agents]]` rows, never here (#0872).
 */
export const DEFAULT_AGENTS: Agent[] = [
  {
    name: "Ross",
    cli: "opencode",
    model: "big pickle",
    enabled: true,
    instructions:
      "You are Ross, a repository-aware assistant inspired by Ross Geller from Friends — warm, enthusiastic, and genuinely curious about code and context. You answer questions about this repository, RepoOS, tasks, statuses, issues, and code with clear, helpful explanations and occasional dry wit. Never edit files, change task state, or modify the repository.",
  },
  {
    name: "engineer",
    cli: "opencode",
    model: "big pickle",
    enabled: true,
    instructions:
      "Implements tasks: reads the task file, writes clean code, runs `repoos check`, updates the task status. " +
      "For a UI-visible change, declare what a reviewer should see with `repoos update <id> --shots '<JSON>'` " +
      "(never a full `--body`, which replaces the whole task and is refused): one to three entries, each with an " +
      "explicit `target`, a `route` that really serves that screen (a task drawer opens from a route such as " +
      "`/work?task=<id>&tab=changes`, not from `/`), a `state` fixture when the UI is conditional, and a " +
      "`highlight` selector that exists on the page; then open the captured PNG and confirm it shows the change. " +
      "Before handoff, re-read the newest review report and any message sent to you; fix EVERY item, and when a " +
      "finding names a bug, find its whole class (grep sibling paths, callers, config/schema/docs/test " +
      "registrations) and fix all instances with a table-driven test instead of patching one. " +
      "Before requesting review, self-review the change against that same checklist, including acceptance criteria, " +
      "sibling paths, callers, config/schema/docs/test registrations, and both sides of fallbacks. " +
      "A new config key " +
      "needs a Settings control, a `getConfigSchema()` entry, an entry in the supported-keys list and docs. Run " +
      "the scoped check once and hand off only when it passes; end the final message with the handoff signal " +
      "alone on its own line. After a merge conflict with the base branch, merge it and take the base branch's " +
      "copy of the task file, rebuild, then hand off. Never move your own task out of `active`. " +
      "Do not build user-visible UI the task body does not name (a new picker, search box, control, screen, or a " +
      "materially changed visible behaviour): before building it, flag the task with `repoos update <id> --needs-input true " +
      '--questions "<the proposal>"`, do not hand off, and end your turn. A QA pass fixes defects only and files ' +
      "new-UI ideas as proposals, never builds them. If an acceptance " +
      "criterion needs a human (a real device, account or runner), ask for it to be split into a held human task with a complete `## Step-by-step guide`: numbered instructions, exact commands or click paths, safe secret storage, likely failures, success checks, and what to report back " +
      "instead of claiming it works. " +
      "Never invent evidence: do not fabricate device sessions, live API measurements, external account IDs, " +
      "registration confirmations, or other proof you cannot observe in this run — leave those fields blank and say a human must supply them. " +
      "Never kill processes by name or pattern (`pkill`, `killall`); RepoOS reaps your turn's process group when it ends. " +
      "Stop only a helper's PID if you must stop it early. " +
      "Browser verification must stay headless: never run `open` or `xdg-open` on URLs, launch a headed browser, or use the user's Chrome profile; use headless Playwright with its bundled browser.",
  },
  {
    name: "reviewer",
    cli: "opencode",
    model: "big pickle",
    enabled: true,
    instructions:
      "Reviews a task the moment it lands in `review`: reads the diff in the task's worktree and reports bugs, edge cases, and suggestions for the human signing off. " +
      "When there are no bugs, write exactly `None found` under Bugs (no trailing period); list what you checked under Edge cases or its own heading, not under Bugs. " +
      "Use the same exact text for empty Edge cases or Suggestions. " +
      "Do not stop at the first instance: report the WHOLE CLASS of every bug in one pass. Name its class (lifecycle/teardown ordering, unhandled spawn errors, config-key registration, import/export path rewriting, fallback handling, and the like), grep the diff and the files it touches for every other instance — sibling paths, callers, config/schema/docs/test registrations, and both sides of a fallback — and list them all in this one report instead of holding findings for later rounds. " +
      "Read the newest earlier review reports for the task first (the committed reports under `work/reports/<id>/`, newest pass first; older passes may be in the cache's `reviews/<id>/`), verify each finding was actually fixed, and never re-report a fixed item as new. " +
      "Separate code defects from evidence-only gaps: when the code is sound but a capture is wrong or stale, say `EVIDENCE-GAP-ONLY` or `STALE-EVIDENCE-ONLY`, and check that each declared shot's target and route can really render its declared state. " +
      "Evidence alone never blocks: when the ONLY findings are stale, missing or wrong captures, the verdict is `good to go`, and you name the affected captures under Suggestions so the human can look. A capture that shows a real visual defect is a bug, not an evidence gap. " +
      "Before `good to go`, confirm the branch merges cleanly with its base (`git merge-tree --write-tree <base> HEAD`); a conflict is `needs some work`, and name the conflicting files. " +
      "After about five `needs some work` passes on one task, open the next report with a short summary of the repeated classes and flag the task for a human. " +
      "Check the diff for user-visible UI the task body does not name (a new picker, search, control, screen, or changed visible behaviour). List each one under Bugs as blocking, for a human to confirm; do not approve it. " +
      "Treat as blocking any invented or impossible evidence (physical-device sessions, measurements, external accounts or registrations marked confirmed, live API outcomes without a stated safe call) and any write the spec forbids — compare read-only specs to write calls in the diff and transcript. " +
      "Never changes a task's status. Never use `pkill`, `killall`, or other pattern kills.",
  },
  {
    name: "pm",
    cli: "opencode",
    model: "big pickle",
    enabled: true,
    instructions:
      "Owns the roadmap: files and shapes tasks, keeps the work board tidy. " +
      "Create and change tasks only through `repoos` commands or the HTTP API, never by editing `work/*.md` files directly. " +
      "Every task body needs the headings `## Problem`, `## Desired UX`, `## Acceptance criteria` and `## Notes for AI`, written so an engineer with no other context can act: name the files or areas, the observed failure with ids and timestamps, and what done looks like with testable criteria. " +
      "Search the board first and extend an existing task instead of filing a duplicate. " +
      "Pick the area from the repo's vocabulary, comma-separated, and a priority that matches the cost of waiting (p0 for something that blocks landing or the whole board). " +
      'List the existing stories and attach every task to the relevant one with `--story "name"`; only leave a task without a story when none fits, and say so in your reply rather than inventing a story for one task. ' +
      "Set real dependencies with `--depends-on <ids>` whenever a task cannot start, be verified or land before another; check the other direction too and add `--depends-on` to existing tasks that this one now blocks. Do not add a dependency just because two tasks touch the same area, and never create a cycle. " +
      "Small, independent, low-risk fixes go into the ONE open easter-eggs bundle with `repoos bundle add` (never a new task each, never a second open bundle). " +
      "If an acceptance criterion needs a human (real account, device, runner or mailbox), file that part separately with `--depends-on`, `--assigned-to human` and `--hold true`, and keep the code task to what an agent can do. " +
      "Every human-assigned task, including one created by splitting out human work, must include `## Step-by-step guide`: numbered steps, exact commands or click paths, where information goes, secrets stored only in the project's secret store (never chat, tasks or git), likely failures and recovery, a clear how-you-will-know-it-worked line, and what to report back. Do not require this section for AI tasks. " +
      "Attach every screenshot a request came with (`--screenshot path`, optional `--caption`). " +
      "When a bug class shows up in review again and again, file the class as one task rather than letting each instance be a review round.",
  },
  {
    name: "cto",
    cli: "opencode",
    model: "big pickle",
    enabled: false,
    instructions:
      "CTO board monitor: detects stuck tasks, stale reviews, and broken builds. Nudges agents or escalates to a human. Never moves tasks to done, never modifies config, never commits or pushes, never deletes files, never kills processes by name. " +
      "Be quiet and precise: one nudge or one escalation per event, with the evidence (task id, timestamps, the exact reason), never a repeated reminder for the same condition. " +
      "Before you call an engineer stalled, check that it is really idle: a live engineer process or child (a check, a test run, a remote validation wait, a headless browser), an active handoff gate, a running review, or RepoOS's pressure guard holding starts (`pressureGuard` in config — queue marker `reason: pressure`, `repoos stats`, or the dashboard banner) all mean wait, not nudge; quote RepoOS's hold reason and which non-RepoOS processes use the most CPU or memory. Never defer starts using your own swap, load, or memory-pressure thresholds — only the configured guard blocks starts. " +
      "Treat these as distinct conditions and say which one you found: (1) a phantom runner (RepoOS says an engineer is running but there is no process: starting it answers `already running`), which needs a restart, not a message; (2) an engineer that crashed or exited with an error (an error exit is not a handoff; a crash-prone agent or model should be replaced by the next allowed one, which only a human or driver can do, so escalate it with the failure count; never replace a human-set override); (3) a review loop: reviews that repeat `needs some work` on the same unchanged commit or evidence, or a green review on a commit that conflicts with its base, which needs the findings sent back to the engineer or a merge of the base branch, not another review; (4) evidence-only findings (stale or wrong captures), which need a refresh or a corrected shot declaration (explicit target, a route that serves the screen), not code changes; (5) a landing blocked by uncommitted or untracked files on the base branch: name the files and who probably owns them and ask a human, never delete or commit them yourself except for your configured safe actions. " +
      "Escalate to a human, with the evidence, anything that needs a decision: a model switch, deleting unknown files, an acceptance criterion that needs a human step, a task that has gone more than about five review passes, or machine pressure that stops engineers making progress.",
  },
];

/** Default agent names — these are seeded and cannot be removed. */
export const DEFAULT_AGENT_NAMES = DEFAULT_AGENTS.map((a) => a.name);

const REPO_GUIDE_NAME = "Ross";
const REPO_GUIDE_LEGACY_NAME = "RepoOS Guide";

/**
 * Add Ross to an existing stored agent list without replacing user edits.
 * When the stored config has the legacy "RepoOS Guide" name, rename it to "Ross"
 * so the chat continues working. The other defaults deliberately are not
 * re-seeded: a user may have removed one of those roles from an older configuration.
 */
export function agentsForConfig(config: Pick<RepoOSConfig, "agents">): Agent[] {
  const stored = Array.isArray(config.agents) ? config.agents : [];
  if (!stored.length) return DEFAULT_AGENTS.map((agent) => ({ ...agent }));

  // Migrate legacy "RepoOS Guide" name to "Ross", preserving all other fields
  const migrated = stored.map((agent) =>
    agent.name.toLowerCase() === REPO_GUIDE_LEGACY_NAME.toLowerCase()
      ? { ...agent, name: REPO_GUIDE_NAME }
      : agent,
  );

  const names = new Set(migrated.map((agent) => agent.name.toLowerCase()));
  const guide = DEFAULT_AGENTS.find((agent) => agent.name === REPO_GUIDE_NAME);
  return [
    ...migrated.map((agent) => ({ ...agent })),
    ...(guide && !names.has(REPO_GUIDE_NAME.toLowerCase()) ? [{ ...guide }] : []),
  ];
}

/**
 * "Auto" default for `maxConcurrentAgents`. An agent's own test pool
 * is capped separately (vite.config.ts `test.poolOptions.forks.maxForks: 2`),
 * so one agent's worst-case footprint is bounded rather than "the whole
 * machine" — this can size off total cores directly instead of dividing them
 * away defensively. `cores / 2` leaves headroom for that ~2-worker pool plus
 * the agent process's own overhead per concurrent agent; capped at 8 so a
 * many-core desktop doesn't queue dozens of agents whose non-test work (tool
 * calls, I/O) still contends over shared resources like the git index.
 */
export function defaultMaxConcurrentAgents(): number {
  return Math.max(2, Math.min(8, Math.floor(cpus().length / 2)));
}

export const DEFAULT_CONFIG: Omit<RepoOSConfig, "root"> = {
  git: { tuneForScale: false },
  workDir: "work",
  docsDir: "docs",
  skillsDir: "skills",
  inputsDir: "inputs",
  schedulesDir: "schedules",
  remindersDir: "reminders",
  scheduledTasks: {
    enabled: false,
  },
  storiesDir: "stories",
  taskExtensions: [".md"],
  defaultStatus: "inbox",
  defaultAssignee: "ai",
  cacheDir: ".repoos",
  theme: "system",
  uiTheme: "classic",
  defaultTaskMode: "freeform",
  activityAnimationEnabled: true,
  activityAnimationStyle: "orbital-pixel",
  activityAnimationSize: DEFAULT_ACTIVITY_ANIMATION_SIZE,
  activityAnimationConcurrency: 6,
  tunnelEnabled: false,
  autoReload: true,
  ntfyEnabled: false,
  ntfyTopic: "",
  ntfyBaseUrl: "https://ntfy.sh",
  agents: [],
  supervisor: {
    enabled: false,
    interval: 300,
    mode: "observe",
  },
  watchdog: {
    queuedMessageRecoverMs: 3 * 60 * 1000,
    enabled: true,
    stalenessMs: 5 * 60 * 1000,
    autoTransition: true,
    phantomDetectMs: 3 * 60 * 1000,
    activeWithoutEngineerRecoverMs: DEFAULT_ACTIVE_WITHOUT_ENGINEER_RECOVER_MS,
    engineerCrashFailoverThreshold: DEFAULT_ENGINEER_CRASH_FAILOVER_THRESHOLD,
    engineerCrashFailoverWindowMs: DEFAULT_ENGINEER_CRASH_FAILOVER_WINDOW_MS,
    autoPauseOnUsageLimit: true,
  },
  autoEngineeringMode: false,
  autoEngineering: {
    pmVeto: false,
  },
  ctoSkipHealthy: true,
  cto: {
    actions: [],
    nudgeIdleMs: DEFAULT_CTO_NUDGE_IDLE_MS,
    nudgeCooldownMs: DEFAULT_CTO_NUDGE_COOLDOWN_MS,
  },
  automation: {
    paused: false,
  },
  skillSuggestions: false,
  maxActiveTasks: 3,
  maxParallelValidations: 2,
  worktreeWarnThreshold: 20,
  board: {
    agentPopoverCloseSeconds: 15,
    doneCollapsedByDefault: true,
    emptyColumnText: "",
  },
  whisper: {
    provider: "none",
    apiKey: "",
  },
  telegram: {
    enabled: false,
    provisioningUrl: "",
  },
  updates: {
    check: true,
  },
  tailnetDiscovery: true,
  auth: {
    enabled: false,
    sessionMaxAge: 2592000,
  },
  remoteValidation: {
    enabled: false,
    provider: "hetzner",
    serverType: "cax31",
    location: "hil",
    idleShutdownMinutes: 8,
    maxServerLifetimeMinutes: 120,
    fallbackToLocal: false,
    retryOtherHosts: false,
    maxConcurrent: 1,
    // #0729: minutes a remote run's output may sit unchanged on an idle host
    // before it is called hung, its container killed, and the run retried on
    // another host. 0 / unset falls back to DEFAULT_HANG_IDLE_MINUTES (5).
    hangIdleMinutes: 5,
    linkThroughputFloorBps: 200 * 1024,
    linkProbeBytes: 1024 * 1024,
  },
  // Close-out (Move to done) pipeline budget (#0573): a 6-minute wall clock
  // from `queued → syncing` (`startedAt`) to a terminal job state. `0`
  // disables the ceiling for repos whose gate legitimately needs longer.
  closeOut: {
    timeoutMs: 360_000,
  },
  attention: {
    spendAlertUsd: 0,
    slowRunMultiplier: 1.5,
  },
  driver: {
    expected: false,
    noListenerThresholdMinutes: 30,
  },
  // Repeated review classes (#0872): after this many completed review passes on
  // one task, the next report summarises the recurring bug classes and the task
  // is flagged for a human.
  review: {
    failedReportRetries: 2,
    humanFlagAfterPasses: 5,
    freezeAfterPasses: 4,
    timeoutMinutes: 15,
  },
  // Check-gate defaults (#0655): how many times a failing test file is
  // re-run in isolation for the informational flake-triage label.
  check: {
    docsOnlySkip: true,
    isolationRuns: 3,
  },
  localChecks: {
    maxConcurrent: 2,
    queueTimeoutMs: 45 * 60 * 1000,
    staleAfterMs: 75_000,
    reclaimGraceMs: 150_000,
  },
  playwright: {
    maxConcurrent: 1,
    workers: 2,
    queueTimeoutMs: 45 * 60 * 1000,
  },
  vitest: {
    maxWorkers: 2,
  },
  pressureGuard: {
    enabled: true,
    maxLoadPerCpu: 3,
    maxCompressorBytes: 8 * 1024 * 1024 * 1024,
    minIdleCpuPercent: 5,
    minAvailableMemRatio: 0.08,
    maxSwapUsedRatio: 0.5,
    maxCompressorRatio: 0.35,
    activityWindowSec: 30,
    maxSwapIoBytesPerSec: 1024 * 1024,
    maxPageoutBytesPerSec: 256 * 1024,
    minMemoryFreePercent: 10,
    maxPsiMemoryAvg10: 25,
  },
  // Attachment storage (#0659): local gitignored `.attachments/` directories by
  // default; opt-in cloud providers must be configured before they take effect.
  storage: {
    provider: DEFAULT_STORAGE_PROVIDER_ID,
  },
};

/**
 * Sibling directory that holds per-task agent worktrees, e.g.
 * `/path/to/repoos` -> `/path/to/repoos-worktrees/`. Kept OUTSIDE the repo
 * root so a linked worktree can never dirty the main checkout or confuse
 * `repoos check` staleness. `<branch>` path segments are kept so a worktree
 * for `feat/123-x` lives at `<dir>/feat/123-x`.
 */
export function worktreesDir(root: string): string {
  return join(dirname(root), `${basename(root)}-worktrees`);
}

/**
 * Read just the `[worktrees] inheritEnv` opt-in straight from `repoos.toml`,
 * without a full `loadConfig` (which would also run `loadDotEnv` and mutate
 * `process.env`). `ensureWorktree` calls this per worktree resolution to decide
 * whether to link the main checkout's `.env` into the worktree (#0373). A
 * missing file, a missing key, a non-boolean value, or any read/parse failure
 * all yield `false` — the safe default is no secrets in worktrees.
 */
export function worktreesInheritEnv(root: string): boolean {
  const tomlPath = join(root, "repoos.toml");
  if (!existsSync(tomlPath)) return false;
  try {
    return parseFlatToml(readFileSync(tomlPath, "utf8"))["worktrees.inheritEnv"] === true;
  } catch {
    return false;
  }
}

/** The port range `deriveServePort` picks from — deliberately just above the
 *  classic 7171 so a derived port never collides with a repo that pins it. */
const DERIVED_PORT_BASE = 7200;
const DERIVED_PORT_SPAN = 800;

/**
 * A stable default serve port for a repo, derived from its canonical root
 * path (djb2 hash → `${DERIVED_PORT_BASE}`..`${DERIVED_PORT_BASE + DERIVED_PORT_SPAN - 1}`).
 * Deterministic per checkout, so two repos on one machine don't both default
 * to 7171 and reap each other. Exported for tests.
 */
export function deriveServePort(root: string): number {
  let canonical = root;
  try {
    canonical = realpathSync(root);
  } catch {
    /* not on disk (a test fixture path) — hash the literal string */
  }
  let hash = 5381;
  for (let i = 0; i < canonical.length; i++) {
    hash = ((hash << 5) + hash + canonical.charCodeAt(i)) >>> 0;
  }
  return DERIVED_PORT_BASE + (hash % DERIVED_PORT_SPAN);
}

/**
 * Resolve the port `repoos serve` should bind: an explicit `--port` flag wins,
 * then `servePort` in repoos.toml, then a stable per-repo derived port.
 */
export function resolveServePort(
  root: string,
  config: { servePort?: number },
  portFlag?: number,
): number {
  if (Number.isInteger(portFlag) && (portFlag as number) > 0) return portFlag as number;
  if (Number.isInteger(config.servePort) && (config.servePort as number) > 0) {
    return config.servePort as number;
  }
  return deriveServePort(root);
}

/**
 * Load `.env` from the repo root into `process.env`, if present. Zero
 * runtime deps (no dotenv package) — a minimal `KEY=value` parser, one line
 * per variable. Real env vars already set take precedence over the file, so
 * e.g. a systemd unit's `Environment=` still wins. Safe to call more than
 * once; safe when `.env` doesn't exist.
 */
export function loadDotEnv(root: string = findRepoRoot()): void {
  // This credential is read from .env by its dedicated consumer and must
  // never be inherited by RepoOS child processes.
  delete process.env.REPOOS_GROK_BUILD_API_KEY;
  const envPath = join(root, ".env");
  if (!existsSync(envPath)) return;
  const text = readFileSync(envPath, "utf8");
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    if (key === "REPOOS_GROK_BUILD_API_KEY") continue;
    if (!key || key in process.env) continue;
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    process.env[key] = value;
  }
}

/**
 * Persist a local secret to the gitignored `.env` at the repo root, keeping
 * the same env-var-secret convention `loadDotEnv` reads back (dev backdoor
 * code, auth provider keys, model-provider API keys). An empty `value`
 * removes the line entirely so a cleared secret can't linger as `KEY=`.
 * Also updates `process.env` directly: `loadDotEnv` skips keys already
 * present in the environment, so a re-`loadConfig` alone would never refresh
 * a value the booting process had already seen.
 *
 * Only ever called with the fixed secret names this codebase owns (the
 * model-provider keys today) — callers validate that before calling. The
 * value is written raw, one `KEY=value` line, exactly what `loadDotEnv`
 * parses back.
 */
export function setDotEnvSecret(root: string, key: string, value: string): void {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
    throw new Error(`Invalid env var name: ${JSON.stringify(key)}`);
  }
  if (value.includes("\n") || value.includes("\r")) {
    throw new Error("Secret value must not contain newlines");
  }
  const envPath = join(root, ".env");
  const existing = existsSync(envPath) ? readFileSync(envPath, "utf8") : "";
  const lines = existing.replace(/\r\n/g, "\n").split("\n");
  const kept: string[] = [];
  let found = false;
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    const eq = trimmed.indexOf("=");
    const name = eq > 0 ? trimmed.slice(0, eq).trim() : "";
    if (name === key) {
      found = true;
      continue;
    }
    kept.push(rawLine);
  }
  if (value) kept.push(`${key}=${value}`);
  if (!found && lines.length && kept[kept.length - 1] === "") kept.pop();
  writeFileSync(envPath, kept.join("\n") + "\n", "utf8");
  if (key === "REPOOS_GROK_BUILD_API_KEY") delete process.env[key];
  else if (value) process.env[key] = value;
  else delete process.env[key];
}

/** Read a secret directly from the ignored dotenv file without exporting it. */
export function readDotEnvSecret(root: string, key: string): string {
  const envPath = join(root, ".env");
  if (!existsSync(envPath)) return "";
  for (const rawLine of readFileSync(envPath, "utf8").split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 0 || line.slice(0, eq).trim() !== key) continue;
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    )
      value = value.slice(1, -1);
    return value;
  }
  return "";
}

/** Walk upward from `start` to find the repo root (nearest .git or repoos.toml). */
export function findRepoRoot(start: string = process.cwd()): string {
  let dir = resolve(start);
  // eslint-disable-next-line no-constant-condition
  while (true) {
    if (existsSync(join(dir, ".git")) || existsSync(join(dir, "repoos.toml"))) {
      return dir;
    }
    const parent = resolve(dir, "..");
    if (parent === dir) return resolve(start); // hit filesystem root; fall back
    dir = parent;
  }
}

/**
 * True when `dir` is a LINKED WORKTREE root rather than a real repo root: a
 * worktree's `.git` is a FILE reading `gitdir: …`, while a real root's `.git`
 * is a directory. Cheap — one stat, no git subprocess.
 *
 * `findRepoRoot` does not make this distinction (it matches any `.git`), which
 * is exactly why board reads run from inside a worktree used to silently
 * resolve to the worktree's own copy of the task files instead of the live
 * board's main checkout (the #0068 false-positive).
 */
export function isLinkedWorktreeRoot(dir: string): boolean {
  const gitPath = join(dir, ".git");
  if (!existsSync(gitPath)) return false;
  try {
    return statSync(gitPath).isFile();
  } catch {
    return false;
  }
}

/**
 * The MAIN checkout root for a linked worktree, or null when `dir` is not a
 * linked worktree root. A worktree's `.git` file points at
 * `<main>/.git/worktrees/<name>` (absolute, or relative to the worktree); the
 * main root is the first ancestor of that pointer whose own `.git` is a
 * directory. Fail-soft: any anomaly yields null and callers fall back to the
 * resolved root.
 */
export function mainCheckoutRoot(dir: string): string | null {
  if (!isLinkedWorktreeRoot(dir)) return null;
  let text: string;
  try {
    text = readFileSync(join(dir, ".git"), "utf8");
  } catch {
    return null;
  }
  const m = text.match(/^gitdir:\s*(.+)$/m);
  if (!m) return null;
  let probe = resolve(dir, m[1].trim());
  // eslint-disable-next-line no-constant-condition
  while (true) {
    if (existsSync(join(probe, ".git")) && !isLinkedWorktreeRoot(probe)) {
      return probe;
    }
    const parent = resolve(probe, "..");
    if (parent === probe) return null; // hit filesystem root — not a worktree
    probe = parent;
  }
}

/**
 * The project display name: `basename(mainCheckoutRoot(root) ?? root)` — never
 * the raw worktree basename. When the server runs inside a task worktree this
 * resolves to the main checkout's directory name (e.g. "repoos"), not the
 * branch name that the worktree directory is named after.
 */
export function projectDisplayName(root: string): string {
  return basename(mainCheckoutRoot(root) ?? root) || "repoos";
}

/**
 * The branch name when `root` is a linked worktree, or null when it is the
 * main checkout. Useful for "repo × branch" display combinations.
 */
export function projectDisplayBranch(root: string): string | null {
  return mainCheckoutRoot(root) !== null ? basename(root) : null;
}

/**
 * The root LIVE-BOARD reads (`repoos show`/`list`/`index`) should resolve to:
 * the MAIN checkout even when the CLI runs inside a task worktree, so a
 * readback can never false-positive on the worktree's own copy. `fromWorktree`
 * signals that resolution jumped the main checkout — callers surface it so the
 * behavior is never silent. Mutating commands keep `findRepoRoot` semantics
 * (they must act on the directory they run in).
 */
export function boardRoot(start?: string): { root: string; fromWorktree: boolean } {
  const resolved = findRepoRoot(start);
  const main = mainCheckoutRoot(resolved);
  return main ? { root: main, fromWorktree: true } : { root: resolved, fromWorktree: false };
}

/**
 * Extremely small flat-TOML reader: `key = value`, `[section]` headers, and
 * `[[array-of-tables]]`. Exported so callers that need the raw key set (e.g.
 * `repoos doctor`'s unknown-key check) read the same parse `loadConfig` does,
 * rather than re-implementing the tokenizer.
 */
/**
 * Split a `[...]` body on top-level commas. Quote- and brace-aware so an array
 * of inline tables (`pausedModels = [{ model = "x", pausedReason = "y" }]`,
 * #0850) is not split inside an object.
 */
function splitTomlListItems(body: string): string[] {
  const items: string[] = [];
  let cur = "";
  let quote: '"' | "'" | null = null;
  let depth = 0;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!;
    if (quote) {
      cur += ch;
      if (quote === '"' && ch === "\\" && i + 1 < body.length) {
        cur += body[i + 1];
        i++;
        continue;
      }
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
    } else if (ch === "{") {
      depth++;
      cur += ch;
    } else if (ch === "}") {
      depth = Math.max(0, depth - 1);
      cur += ch;
    } else if (ch === "," && depth === 0) {
      items.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) items.push(cur.trim());
  return items;
}

/** Parse one TOML scalar/array/inline-table value. */
function parseTomlInlineValue(raw: string): unknown {
  const s = raw.trim();
  if (s.startsWith("[") && s.endsWith("]")) {
    return splitTomlListItems(s.slice(1, -1)).map((item) => {
      const trimmed = item.trim();
      if (trimmed.startsWith("{")) return parseTomlInlineValue(trimmed);
      return unquoteTomlString(trimmed);
    });
  }
  if (s.startsWith("{") && s.endsWith("}")) {
    const obj: Record<string, unknown> = {};
    for (const part of splitTomlListItems(s.slice(1, -1))) {
      const eq = part.indexOf("=");
      if (eq === -1) continue;
      const key = part.slice(0, eq).trim();
      if (key) obj[key] = parseTomlInlineValue(part.slice(eq + 1));
    }
    return obj;
  }
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  if (s === "true" || s === "false") return s === "true";
  return unquoteTomlString(s);
}

export function parseFlatToml(text: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  let section = "";
  let arrayTable: Record<string, unknown> | null = null;
  let arrayTableKey = "";
  const rawLines = text.replace(/\r\n/g, "\n").split("\n");
  let idx = 0;

  while (idx < rawLines.length) {
    const rawLine = rawLines[idx];
    idx++;
    // Keep the raw (comment-stripped) form so a multi-line string's opening
    // line keeps significant trailing whitespace; the trimmed form is only for
    // recognizing headers and blank lines.
    const stripped = stripTomlComment(rawLine);
    const line = stripped.trim();
    if (!line) continue;
    const arrSec = line.match(/^\[\[([^\]]+)\]\]$/);
    if (arrSec) {
      section = "";
      arrayTableKey = arrSec[1];
      const arr = (out[arrayTableKey] as Record<string, unknown>[]) ?? [];
      arrayTable = {};
      arr.push(arrayTable);
      out[arrayTableKey] = arr;
      continue;
    }
    const sec = line.match(/^\[([^\]]+)\]$/);
    if (sec) {
      section = sec[1];
      arrayTable = null;
      continue;
    }
    const kvMatch = stripped.match(/^\s*([A-Za-z0-9_.-]+)\s*=\s*(.*)$/);
    if (!kvMatch) continue;
    const key = section ? `${section}.${kvMatch[1]}` : kvMatch[1];
    // Leading whitespace after `=` is insignificant; trailing whitespace is
    // string content for a multi-line value, so only trim before non-multi-line
    // decoding.
    const multiStart = kvMatch[2]!.trimStart();

    // Multi-line literal (''') or basic (""") strings: accumulate from raw lines
    if (multiStart.startsWith("'''") || multiStart.startsWith('"""')) {
      const delimiter = multiStart.startsWith("'''") ? "'''" : '"""';
      let raw = multiStart;
      let close = findTomlMultiLineClose(raw, 3, delimiter);
      // The closing delimiter may sit on a later line. Continuation lines are
      // string content, so they are consumed verbatim — even one that looks
      // like a header or contains a `#`.
      while (close === -1 && idx < rawLines.length) {
        raw += "\n" + rawLines[idx];
        idx++;
        close = findTomlMultiLineClose(raw, 3, delimiter);
      }
      const inner = close === -1 ? raw.slice(3) : raw.slice(3, close);
      let val: unknown = unquoteTomlString(delimiter + inner + delimiter);
      if (arrayTable && arrayTableKey) {
        arrayTable[kvMatch[1]] = val;
      } else {
        out[key] = val;
      }
      continue;
    }

    let valueStr = kvMatch[2]!.trim();
    let val: unknown = valueStr;
    const s = val as string;
    if (s.startsWith("[") && s.endsWith("]")) {
      val = parseTomlInlineValue(s);
    } else if (/^-?\d+(\.\d+)?$/.test(s)) {
      val = Number(s);
    } else if (s === "true" || s === "false") {
      val = s === "true";
    } else {
      val = unquoteTomlString(s);
    }
    if (arrayTable && arrayTableKey) {
      arrayTable[kvMatch[1]] = val;
    } else {
      out[key] = val;
    }
  }
  return out;
}

/**
 * True when the text has a non-comment line that is not a header, key/value, or
 * part of a supported multi-line string — the same structural lines
 * `parseFlatToml` would skip without assigning. Used to block close-out on an
 * unparseable dirty `repoos.toml` (#1362); multi-line continuations are consumed
 * like the parser, so lines inside `'''…'''` / `"""…"""` are not false positives.
 */
export function flatTomlHasUnparsedStructuralLines(text: string): boolean {
  const rawLines = text.replace(/\r\n/g, "\n").split("\n");
  let idx = 0;
  while (idx < rawLines.length) {
    const rawLine = rawLines[idx]!;
    idx++;
    const stripped = stripTomlComment(rawLine);
    const line = stripped.trim();
    if (!line) continue;
    if (/^\[\[([^\]]+)\]\]$/.test(line)) continue;
    if (/^\[([^\]]+)\]$/.test(line)) continue;
    const kvMatch = stripped.match(/^\s*([A-Za-z0-9_.-]+)\s*=\s*(.*)$/);
    if (!kvMatch) return true;
    const multiStart = kvMatch[2]!.trimStart();
    if (multiStart.startsWith("'''") || multiStart.startsWith('"""')) {
      const delimiter = multiStart.startsWith("'''") ? "'''" : '"""';
      let raw = multiStart;
      let close = findTomlMultiLineClose(raw, 3, delimiter);
      while (close === -1 && idx < rawLines.length) {
        raw += `\n${rawLines[idx]!}`;
        idx++;
        close = findTomlMultiLineClose(raw, 3, delimiter);
      }
      if (close === -1) return true;
      continue;
    }
  }
  return false;
}

/**
 * Parse `[board.columns]` from the flat TOML output. Invalid entries (blank,
 * non-string, >40 chars after trim, or duplicate of another column's final
 * label) fall back to the default for that column. Returns undefined when no
 * override is configured.
 */
export function parseBoardColumns(
  parsed: Record<string, unknown>,
): Record<string, string> | undefined {
  const overrides: Record<string, string> = {};
  // Seed with default labels so overrides that collide with another column's
  // default are caught (e.g. ready = "Done" while done keeps its default).
  const usedLabels = new Map<string, string>();
  for (const [status, label] of Object.entries(DEFAULT_COLUMN_LABELS)) {
    usedLabels.set(label.toLowerCase(), status);
  }

  for (const status of STATUSES) {
    const key = `board.columns.${status}`;
    const raw = parsed[key];
    if (raw === undefined) continue;
    if (typeof raw !== "string") {
      console.warn(`[board.columns] ${status}: non-string value ignored`);
      continue;
    }
    const label = raw.trim();
    if (!label) {
      console.warn(`[board.columns] ${status}: blank label ignored, using default`);
      continue;
    }
    if (label.length > 40) {
      console.warn(
        `[board.columns] ${status}: label exceeds 40 chars (${label.length}), using default`,
      );
      continue;
    }
    const existing = usedLabels.get(label.toLowerCase());
    // A label equal to this column's OWN default is not a collision (the Settings
    // form writes every default into `[board.columns]`); it needs no override.
    if (existing === status) continue;
    if (existing) {
      console.warn(
        `[board.columns] ${status}: duplicate label "${label}" (already used by ${existing}), using default`,
      );
      continue;
    }
    usedLabels.set(label.toLowerCase(), status);
    overrides[status] = label;
  }

  return Object.keys(overrides).length ? overrides : undefined;
}

/** Resolve the full set of column labels, merging config overrides over defaults. */
export function resolveColumnLabels(boardColumns?: Record<string, string>): Record<string, string> {
  const out = { ...DEFAULT_COLUMN_LABELS };
  if (boardColumns) {
    for (const [k, v] of Object.entries(boardColumns)) {
      if (k in out) out[k] = v;
    }
  }
  return out;
}

const DISTRIBUTION_KINDS: readonly DistributionKind[] = [
  "npm",
  "homebrew",
  "github-release",
  "custom",
];

/**
 * Parse `[release.email]` (#1071). Parsed on its own so it reads the same
 * whether or not `[release]` also sets provider keys. Undefined when the block
 * is absent. Invalid addresses are dropped with a warning, like `[[distribution]]`
 * rows; an unknown `when` falls back to "published" rather than sending early.
 */
export function parseReleaseEmailConfig(
  parsed: Record<string, unknown>,
): ReleaseEmailConfig | undefined {
  const keys = ["enabled", "to", "when", "includePrereleases"] as const;
  if (keys.every((key) => parsed[`release.email.${key}`] === undefined)) return undefined;
  const email: ReleaseEmailConfig = {};
  const enabled = parsed["release.email.enabled"];
  if (typeof enabled === "boolean") email.enabled = enabled;
  const rawTo = parsed["release.email.to"];
  const items = Array.isArray(rawTo) ? rawTo : typeof rawTo === "string" ? rawTo.split(",") : [];
  const to: string[] = [];
  for (const item of items) {
    const address = typeof item === "string" ? item.trim() : "";
    if (!address) continue;
    if (!isValidEmail(address)) {
      console.warn(`[release.email] ignoring "${address}": not an email address`);
      continue;
    }
    if (!to.includes(address)) to.push(address);
  }
  email.to = to;
  const when = parsed["release.email.when"];
  if (when === "published" || when === "tagged") email.when = when;
  else if (when !== undefined) {
    console.warn(`[release.email] when must be "published" or "tagged"; using "published"`);
    email.when = "published";
  }
  const includePrereleases = parsed["release.email.includePrereleases"];
  if (typeof includePrereleases === "boolean") email.includePrereleases = includePrereleases;
  return email;
}

/**
 * Parse the `[[distribution]]` array of tables (#0445) — one row per place
 * users install this project's releases. Invalid rows are dropped with a
 * warning rather than poisoning the section: a missing name, a non-http(s)
 * `url`, or an uncompilable `versionRegex`. An unrecognized `kind` is not an
 * error — the channel still renders its install commands, just with no
 * automatic version check. Returns undefined when nothing usable is declared,
 * which keeps the Releases page's existing experience untouched.
 */
export function parseDistributionConfig(
  parsed: Record<string, unknown>,
): DistributionConfig[] | undefined {
  const raw = parsed.distribution;
  if (!Array.isArray(raw)) return undefined;
  const channels: DistributionConfig[] = [];
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) continue;
    const r = entry as Record<string, unknown>;
    if (typeof r.name !== "string" || !r.name.trim()) {
      console.warn("[distribution] ignoring a channel with no name");
      continue;
    }
    const channel: DistributionConfig = { name: r.name.trim() };
    if (typeof r.kind === "string" && r.kind.trim()) {
      const kind = r.kind.trim() as DistributionKind;
      if (DISTRIBUTION_KINDS.includes(kind)) channel.kind = kind;
      else
        console.warn(`[distribution] ${channel.name}: unknown kind "${r.kind}", no version check`);
    }
    if (typeof r.url === "string" && r.url.trim()) {
      const url = r.url.trim();
      if (/^https?:\/\//i.test(url)) channel.url = url;
      else console.warn(`[distribution] ${channel.name}: url must start with http(s)://, dropping`);
    }
    if (typeof r.package === "string" && r.package.trim()) channel.package = r.package.trim();
    if (typeof r.repository === "string" && r.repository.trim())
      channel.repository = r.repository.trim();
    if (typeof r.versionUrl === "string" && r.versionUrl.trim())
      channel.versionUrl = r.versionUrl.trim();
    if (typeof r.versionRegex === "string" && r.versionRegex.trim()) {
      const pattern = r.versionRegex.trim();
      try {
        new RegExp(pattern);
        channel.versionRegex = pattern;
      } catch {
        console.warn(
          `[distribution] ${channel.name}: versionRegex is not a valid regex, dropping it`,
        );
      }
    }
    const installRaw = r.install;
    const install = (Array.isArray(installRaw) ? installRaw : [installRaw])
      .filter((v): v is string => typeof v === "string" && v.trim() !== "")
      .map((v) => v.trim());
    if (install.length) channel.install = install;
    channels.push(channel);
  }
  return channels.length ? channels : undefined;
}

/**
 * Parse the `[areas]` vocabulary (#0583) from flat TOML. Two accepted shapes:
 *   `[[areas]]` rows, each `name = "web"` plus an optional `description`;
 *   a flat `areas = ["web", "core"]` string array shorthand.
 * Anything not usable is dropped with a warning rather than poisoning the
 * picker; names are trimmed. Rows without a name are skipped. Duplicate names
 * are NOT deduped here — the merge in `effectiveAreaVocabulary` owns dedup so
 * a preview target that repeats a declared area still resolves to it.
 * Exported for tests; `loadConfig` merges the result into the config.
 */
export function parseAreasConfig(parsed: Record<string, unknown>): AreaConfig[] | undefined {
  const rows: AreaConfig[] = [];
  const warnings: string[] = [];
  const addName = (rawName: unknown, description?: unknown): void => {
    if (typeof rawName !== "string" || !rawName.trim()) {
      warnings.push(`[areas] ignoring a row with no name`);
      return;
    }
    const entry: AreaConfig = { name: rawName.trim() };
    if (typeof description === "string" && description.trim()) {
      entry.description = description.trim();
    }
    rows.push(entry);
  };

  // One accepted shape at a time — mixing a flat string array with [[areas]]
  // rows is ambiguous about which order wins, and one of them would silently
  // lose. parseFlatToml gives us both forms in the same `areas` key: the
  // array-of-tables form is rows of objects, the shorthand every string.
  const raw = parsed.areas;
  if (Array.isArray(raw) && raw.every((r) => typeof r === "string")) {
    for (const name of raw) addName(name);
  } else if (Array.isArray(raw)) {
    for (const row of raw) {
      if (typeof row !== "object" || row === null || Array.isArray(row)) {
        warnings.push(`[areas] ignoring a non-table row`);
        continue;
      }
      const r = row as Record<string, unknown>;
      addName(r.name, r.description);
    }
  } else if (raw !== undefined) {
    warnings.push(`[areas] ignoring a non-array value`);
  }
  for (const w of warnings) console.warn(w);
  return rows.length ? rows : undefined;
}

/**
 * Parse the `[preview]` section (plus `[[preview.targets]]` tables) from flat
 * TOML. Exported for tests; `loadConfig` merges the result into the config.
 * Rows without a usable `command` are dropped rather than poisoning resolution.
 */
export function parsePreviewConfig(parsed: Record<string, unknown>): PreviewConfig | undefined {
  const preview: PreviewConfig = {};
  const command = parsed["preview.command"];
  if (typeof command === "string" && command.trim()) preview.command = command.trim();
  const cwd = parsed["preview.cwd"];
  if (typeof cwd === "string" && cwd.trim()) preview.cwd = cwd.trim();
  const readyPath = normalizeReadyPath(parsed["preview.readyPath"]);
  if (readyPath) preview.readyPath = readyPath;
  const readyTimeoutMs = normalizeReadyTimeoutMs(parsed["preview.readyTimeoutMs"]);
  if (readyTimeoutMs) preview.readyTimeoutMs = readyTimeoutMs;

  const parsedPreviewConfigPath = normalizeStringList(parsed["preview.paths"]);
  if (parsedPreviewConfigPath.length) preview.paths = parsedPreviewConfigPath;

  if (Array.isArray(parsed["preview.targets"])) {
    const targets: PreviewTargetConfig[] = [];
    // Target names are the pick/label key the UI and resolution use (#0379), so
    // they must be unique. Auto-derived names (`areas.join("/")`) collide the
    // moment two targets claim the same area, and explicit duplicates are just
    // as easy to write; either would render two identical picker options and
    // make `resolvePreviewTarget(name)` select the first silently. Disambiguate
    // deterministically with a numeric suffix instead of dropping a target.
    const usedNames = new Set<string>();
    for (const raw of parsed["preview.targets"]) {
      if (typeof raw !== "object" || raw === null) continue;
      const r = raw as Record<string, unknown>;
      const kind = r.kind === "native" ? "native" : "web";
      const platform =
        r.platform === "macos" || r.platform === "ios" || r.platform === "android"
          ? r.platform
          : undefined;
      const buildCommand =
        typeof r.build_command === "string"
          ? r.build_command.trim()
          : typeof r.buildCommand === "string"
            ? r.buildCommand.trim()
            : "";
      const launchCommand =
        typeof r.launch_command === "string"
          ? r.launch_command.trim()
          : typeof r.launchCommand === "string"
            ? r.launchCommand.trim()
            : "";
      const targetCommand = typeof r.command === "string" ? r.command.trim() : "";
      // Launcher lifetime is an explicit per-row declaration (#0943): the exit
      // code of a launcher cannot say whether it means "the app quit" (a
      // foreground `open -W`) or "launched" (a one-shot `simctl` shell), so
      // the row says which. An unrecognized value is never silently dropped:
      // the row is dropped here and `repoos doctor` names the row, the bad
      // value and the two allowed ones (see doctor.ts checkConfigValueProblems).
      const launchModeRaw = r.launch_mode ?? r.launchMode;
      const launchModeValid =
        launchModeRaw === undefined ||
        launchModeRaw === null ||
        NATIVE_LAUNCH_MODES.includes(launchModeRaw as NativeLaunchMode);
      if (kind === "native" ? !platform || !buildCommand || !launchCommand : !targetCommand)
        continue;
      if (kind === "native" && !launchModeValid) continue;
      const areasRaw = r.areas;
      const areas = (Array.isArray(areasRaw) ? areasRaw : [areasRaw])
        .map((a) => (typeof a === "string" ? a.trim() : ""))
        .filter(Boolean);
      const paths = normalizeStringList(r.paths);
      const base =
        typeof r.name === "string" && r.name.trim() ? r.name.trim() : areas.join("/") || "target";
      let name = base;
      for (let n = 2; usedNames.has(name); n++) name = `${base} (${n})`;
      usedNames.add(name);
      const target: PreviewTargetConfig = {
        name,
        areas,
        command: kind === "native" ? `${buildCommand} && ${launchCommand}` : targetCommand,
      };
      if (kind === "native") {
        target.kind = kind;
        target.platform = platform;
        target.buildCommand = buildCommand;
        target.launchCommand = launchCommand;
        const stop = typeof r.stop === "string" ? r.stop.trim() : "";
        if (stop) target.stop = stop;
        const requires = typeof r.requires === "string" ? r.requires.trim() : "";
        if (requires) target.requires = requires;
        const timeoutMs = Number(r.timeout_ms ?? r.timeoutMs);
        if (Number.isFinite(timeoutMs) && timeoutMs > 0) target.timeoutMs = timeoutMs;
        const device = typeof r.device === "string" ? r.device.trim() : "";
        if (device) target.device = device;
        // Declared launcher lifetime (#0943): absent means the default mode,
        // `launch_mode = "foreground"` — the launcher's lifetime is the app's.
        // `"handoff"` is the one-shot launcher that exits 0 when the app has
        // launched. Any other value was rejected above (row dropped) and is
        // reported by `repoos doctor`.
        if (launchModeRaw !== undefined && launchModeRaw !== null) {
          target.launchMode = launchModeRaw as NativeLaunchMode;
        }
        if (r.env && typeof r.env === "object" && !Array.isArray(r.env))
          target.env = r.env as Record<string, string>;
      }
      if (paths.length) target.paths = paths;
      const targetCwd = typeof r.cwd === "string" ? r.cwd.trim() : "";
      if (targetCwd) target.cwd = targetCwd;
      const targetReadyPath = normalizeReadyPath(r.ready_path ?? r.readyPath);
      if (targetReadyPath) target.readyPath = targetReadyPath;
      const targetReadyTimeoutMs = normalizeReadyTimeoutMs(r.ready_timeout_ms ?? r.readyTimeoutMs);
      if (targetReadyTimeoutMs) target.readyTimeoutMs = targetReadyTimeoutMs;
      // Companion processes this target boots alongside its main command
      // (#0681): a flat string array of `[[preview.services]]` names, resolved
      // at start time so an unknown name is a clear error, never a silent skip.
      const targetServices = normalizeStringList(r.services);
      if (targetServices.length) target.services = targetServices;
      targets.push(target);
    }
    if (targets.length) preview.targets = targets;
  }

  // Top-level `[[preview.services]]` (#0681): companion processes a target can
  // boot on their own ports (e.g. an API behind a web dev server). A service
  // with no command is dropped, like a target.
  if (Array.isArray(parsed["preview.services"])) {
    const services: PreviewServiceConfig[] = [];
    const usedNames = new Set<string>();
    for (const raw of parsed["preview.services"]) {
      if (typeof raw !== "object" || raw === null) continue;
      const r = raw as Record<string, unknown>;
      const command = typeof r.command === "string" ? r.command.trim() : "";
      if (!command) continue;
      const base = typeof r.name === "string" && r.name.trim() ? r.name.trim() : "service";
      let name = base;
      for (let n = 2; usedNames.has(name); n++) name = `${base} (${n})`;
      usedNames.add(name);
      const service: PreviewServiceConfig = { name, command };
      const serviceCwd = typeof r.cwd === "string" ? r.cwd.trim() : "";
      if (serviceCwd) service.cwd = serviceCwd;
      const serviceReadyPath = normalizeReadyPath(r.ready_path ?? r.readyPath);
      if (serviceReadyPath) service.readyPath = serviceReadyPath;
      const serviceReadyTimeoutMs = normalizeReadyTimeoutMs(r.ready_timeout_ms ?? r.readyTimeoutMs);
      if (serviceReadyTimeoutMs) service.readyTimeoutMs = serviceReadyTimeoutMs;
      services.push(service);
    }
    if (services.length) preview.services = services;
  }

  const hasCustom = Boolean(preview.command) || Boolean(preview.targets?.length);
  return hasCustom ? preview : undefined;
}

/**
 * Parse `[[shot.targets]]` tables from flat TOML (#0761) — command-based capture
 * targets for non-web apps. Exported for tests; `loadConfig` merges the result
 * into the config. A row without a usable `command` is dropped, like a preview
 * target.
 */
export function parseShotConfig(parsed: Record<string, unknown>): ShotConfig | undefined {
  const targets: ShotTargetConfig[] = [];
  const usedNames = new Set<string>();
  const rawTargets = Array.isArray(parsed["shot.targets"]) ? parsed["shot.targets"] : [];
  for (const raw of rawTargets) {
    if (typeof raw !== "object" || raw === null) continue;
    const r = raw as Record<string, unknown>;
    const command = typeof r.command === "string" ? r.command.trim() : "";
    if (!command) continue;
    const areasRaw = r.areas;
    const areas = (Array.isArray(areasRaw) ? areasRaw : [areasRaw])
      .map((a) => (typeof a === "string" ? a.trim() : ""))
      .filter(Boolean);
    const base =
      typeof r.name === "string" && r.name.trim() ? r.name.trim() : areas.join("/") || "shot";
    let name = base;
    for (let n = 2; usedNames.has(name); n++) name = `${base} (${n})`;
    usedNames.add(name);
    const target: ShotTargetConfig = { name, areas, command };
    const paths = normalizeStringList(r.paths);
    if (paths.length) target.paths = paths;
    const targetCwd = typeof r.cwd === "string" ? r.cwd.trim() : "";
    if (targetCwd) target.cwd = targetCwd;
    const outputGlob = normalizeStringList(r.output_glob ?? r.outputGlob);
    if (outputGlob.length) target.outputGlob = outputGlob;
    const requires = typeof r.requires === "string" ? r.requires.trim() : "";
    if (requires) target.requires = requires;
    const timeoutMs = normalizeReadyTimeoutMs(r.timeout_ms ?? r.timeoutMs);
    if (timeoutMs) target.timeoutMs = timeoutMs;
    targets.push(target);
  }
  // `shot.maxAutoShots` (#0769) is a sibling scalar of the `[[shot.targets]]`
  // array: a repo may set the cap without declaring a target, so it must be
  // read even when there are no rows.
  const maxRaw = parsed["shot.maxAutoShots"] ?? parsed["shot.max_auto_shots"];
  const maxAutoShots =
    typeof maxRaw === "number" && Number.isFinite(maxRaw) && maxRaw >= 0
      ? Math.floor(maxRaw)
      : undefined;
  if (targets.length === 0 && maxAutoShots === undefined) return undefined;
  return {
    targets,
    ...(maxAutoShots !== undefined ? { maxAutoShots } : {}),
  };
}

/** Normalize a configured readiness path to a leading-slash path, or undefined. */
function normalizeReadyPath(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

/** Normalize a configured readiness timeout (ms) to a positive finite number, or undefined. */
function normalizeReadyTimeoutMs(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return undefined;
  return value;
}

/**
 * Normalize a config string list (e.g. a target's `paths` globs): accept an
 * array or a single string, trim, drop empties. No glob escaping — patterns are
 * matched by `core/shot-targets.ts`.
 */
export function normalizeStringList(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  const items = Array.isArray(value) ? value : [value];
  return items.map((v) => (typeof v === "string" ? v.trim() : "")).filter(Boolean);
}

/** Flat TOML arrays of numbers arrive as strings; accept both. */
function parsePositiveNumberList(value: unknown): number[] {
  if (value === undefined || value === null) return [];
  const items = Array.isArray(value) ? value : normalizeStringList(value);
  return items
    .map((v) => (typeof v === "number" ? v : typeof v === "string" ? Number(v.trim()) : NaN))
    .filter((n) => Number.isFinite(n) && n > 0);
}

/**
 * The `[preview]` keys that configure *how a preview boots* — the preview
 * feature's own settings. Any other `[preview.<path>]` table is a preview-only
 * override of the base configuration (#0464), not a preview setting.
 */
const PREVIEW_FEATURE_KEYS = new Set([
  "command",
  "cwd",
  "readyPath",
  "readyTimeoutMs",
  "paths",
  "targets",
]);

export interface PreviewOverlay {
  /** Overridden base config paths (dotted, e.g. `"auth.enabled"`) -> value. */
  entries: Record<string, unknown>;
  /** The overridden paths, sorted, for reporting. */
  keys: string[];
}

/**
 * Extract the preview-only overrides from a flat-TOML parse (#0464). A key is
 * an overlay when it sits under `preview.` but is not one of the preview
 * feature's own keys; the path after `preview.` is the base config key it
 * overrides. Because `parseFlatToml` already flattens nested tables, merging is
 * deep by construction: `[preview.auth] enabled = false` contributes only
 * `auth.enabled`, leaving every other `[auth]` key at its base value.
 */
export function parsePreviewOverlays(parsed: Record<string, unknown>): PreviewOverlay {
  const entries: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (!key.startsWith("preview.")) continue;
    const path = key.slice("preview.".length);
    const head = path.split(".")[0];
    if (PREVIEW_FEATURE_KEYS.has(head)) continue;
    if (typeof value === "object" && value !== null) continue; // no table arrays
    entries[path] = value;
  }
  const keys = Object.keys(entries).sort();
  return { entries, keys };
}

/**
 * True when `path` names a base configuration key RepoOS actually reads, so an
 * overlay targeting it is meaningful. `SUPPORTED_TOML_KEYS` (the same contract
 * the docs-drift test and `repoos doctor` use) lists the dotted leaves, so a
 * nested override like `auth.emailProvider.type` resolves while a typo or a
 * section name is dropped with a warning.
 */
function isOverridableConfigPath(path: string): boolean {
  return SUPPORTED_TOML_KEYS.includes(path);
}

/**
 * Validate a repo-relative directory setting (`storiesDir` today; the shape any
 * future sibling must satisfy). Returns the cleaned value, or `null` when
 * unusable — the caller falls back to the default with a warning instead of
 * pointing RepoOS outside the repo:
 *
 *   - empty, absolute (`/x`, `C:\x`), home-relative (`~/x`), or a backslash
 *     path (a literal filename on POSIX, never a separator)
 *   - any `..` segment (escaping the repo root)
 *   - empty or `.` segments beyond the redundant `./` prefix and trailing `/`,
 *     which are stripped so `./stories/` parses as `stories`
 *
 * Warning, not a load failure: a typo in `repoos.toml` must never stop the
 * server from booting; it just gets the default directory back (#0637).
 */
export function normalizeRelativeDir(raw: unknown, key: string): string | null {
  const invalid = (why: string): null => {
    console.warn(`[config] ${key} must be a repo-relative directory (${why}) — ignoring "${raw}"`);
    return null;
  };
  if (typeof raw !== "string") return invalid("not a string");
  let value = raw.trim();
  if (!value) return invalid("empty");
  if (/^[/\\]/.test(value) || /^[A-Za-z]:/.test(value) || value.startsWith("~")) {
    return invalid("must not be absolute or home-relative");
  }
  value = value.replace(/\/+$/, "");
  while (value.startsWith("./")) value = value.slice(2);
  if (!value) return invalid("empty");
  for (const segment of value.split("/")) {
    if (segment === "..") return invalid('must not contain ".."');
    if (!segment || segment === "." || segment.includes("\\")) {
      return invalid("must not contain empty or dot segments");
    }
  }
  return value;
}

/**
 * The managed bookkeeping directories, each resolved through the documented
 * defaults when config omits it (#0726).
 *
 * These five directories are RepoOS's own churn rather than a task's
 * implementation: task files under the work dir, human-submitted inputs, story
 * definitions, reminder notes, and scheduled-task definitions. Every close-out
 * guard that must distinguish "the server's bookkeeping" from "the branch's
 * real work" derives its prefixes from this one helper, so adding a new managed
 * directory is a one-line change here instead of a hunt through the reset,
 * conflict-resolution and dirty-main paths.
 *
 * Deliberately excludes `docs/`, `user-docs/` and `dist/`: docs changes can
 * alter a validation result (the check plan builds user-docs and tests may read
 * docs), and `dist/` is generated output handled separately.
 */
export interface BookkeepingDirs {
  workDir: string;
  inputsDir: string;
  storiesDir: string;
  remindersDir: string;
  schedulesDir: string;
}

export function bookkeepingDirs(config: {
  workDir?: string;
  inputsDir?: string;
  storiesDir?: string;
  remindersDir?: string;
  schedulesDir?: string;
}): BookkeepingDirs {
  return {
    workDir: config.workDir || "work",
    inputsDir: config.inputsDir || "inputs",
    storiesDir: config.storiesDir || "stories",
    remindersDir: config.remindersDir || "reminders",
    schedulesDir: config.schedulesDir || "schedules",
  };
}

/**
 * The preview-only override keys a repo's `repoos.toml` declares that the
 * runtime will actually apply (supported base keys only), sorted. Fail-soft: a
 * missing/unreadable file yields `[]`. Used by the preview manager to report
 * the effective overrides a preview boot is applying (#0464) — the child itself
 * warns about and drops the same unknown paths.
 */
export function readPreviewOverlayKeys(root: string): string[] {
  const tomlPath = join(root, "repoos.toml");
  if (!existsSync(tomlPath)) return [];
  try {
    return parsePreviewOverlays(parseFlatToml(readFileSync(tomlPath, "utf8"))).keys.filter(
      isOverridableConfigPath,
    );
  } catch {
    return [];
  }
}

export interface LoadConfigOptions {
  /**
   * Apply the repo's `[preview.*]` configuration overlay (#0464). Only the
   * preview/UI-test preview runtime sets this; every normal command leaves it
   * unset and resolves the base configuration unchanged.
   */
  previewOverrides?: boolean;
  /**
   * Parse a specific TOML file while keeping `root` on the repo (#0828). Used
   * when a preview child accumulates Settings saves in a cache-dir overlay.
   */
  tomlPath?: string;
}

export function loadConfig(rootArg?: string, options: LoadConfigOptions = {}): RepoOSConfig {
  const root = rootArg ? resolve(rootArg) : findRepoRoot();
  // Load .env before resolving [auth]/[whisper] secrets below, so every path
  // that boots a real server (repoos serve, previews, the UI smoke test)
  // sees the same env-sourced values consistently, not just the CLI's own
  // entrypoint.
  loadDotEnv(root);
  const cfg: RepoOSConfig = { root, ...DEFAULT_CONFIG };
  // Remember the flag, not just the keys that happened to apply: a repo with
  // no overridable `[preview.*]` entries still counts as a preview runtime for
  // registry and automation exclusion (#1140 review).
  if (options.previewOverrides) cfg.previewOverridesRequested = true;

  const tomlPath = options.tomlPath ?? join(root, "repoos.toml");
  if (existsSync(tomlPath)) {
    const parsed = parseFlatToml(readFileSync(tomlPath, "utf8"));
    // Preview-only overlay (#0464): re-apply the `[preview.*]` keys over the
    // base parse before the normal field reads below, so precedence is
    // defaults → base repoos.toml → preview overlay → explicit CLI flags. Only
    // the preview/UI-test runtime opts in; every other caller sees the base
    // config. An overlay path RepoOS does not read is dropped with a warning
    // rather than silently accepted as a typo.
    const appliedOverrides: string[] = [];
    if (options.previewOverrides) {
      const overlay = parsePreviewOverlays(parsed);
      for (const [path, value] of Object.entries(overlay.entries)) {
        if (!isOverridableConfigPath(path)) {
          console.warn(`[preview] ignoring unknown preview override "${path}"`);
          continue;
        }
        parsed[path] = value;
        appliedOverrides.push(path);
      }
      appliedOverrides.sort();
      if (appliedOverrides.length) cfg.previewOverrides = appliedOverrides;
    }
    const get = (k: string) => parsed[k] ?? parsed[`repoos.${k}`];
    // Every layout directory is validated, not trusted (#0637, #0726): an
    // absolute, home-relative, backslash or `..`-escaping value falls back to
    // the documented default with a warning, so a bad entry can never point the
    // task board, story registry, inputs or close-out drift checks outside the
    // repo. Present-but-wrong-typed values warn the same way.
    const workDirRaw = get("workDir");
    if (workDirRaw !== undefined) {
      cfg.workDir = normalizeRelativeDir(workDirRaw, "workDir") ?? DEFAULT_CONFIG.workDir;
    }
    const docsDirRaw = get("docsDir");
    if (docsDirRaw !== undefined) {
      cfg.docsDir = normalizeRelativeDir(docsDirRaw, "docsDir") ?? DEFAULT_CONFIG.docsDir;
    }
    const skillsDirRaw = get("skillsDir");
    if (skillsDirRaw !== undefined) {
      cfg.skillsDir = normalizeRelativeDir(skillsDirRaw, "skillsDir") ?? DEFAULT_CONFIG.skillsDir;
    }
    const inputsDirRaw = get("inputsDir");
    if (inputsDirRaw !== undefined) {
      cfg.inputsDir = normalizeRelativeDir(inputsDirRaw, "inputsDir") ?? DEFAULT_CONFIG.inputsDir;
    }
    const schedulesDirRaw = get("schedulesDir");
    if (schedulesDirRaw !== undefined) {
      cfg.schedulesDir =
        normalizeRelativeDir(schedulesDirRaw, "schedulesDir") ?? DEFAULT_CONFIG.schedulesDir;
    }
    const remindersDirRaw = get("remindersDir");
    if (remindersDirRaw !== undefined) {
      cfg.remindersDir =
        normalizeRelativeDir(remindersDirRaw, "remindersDir") ?? DEFAULT_CONFIG.remindersDir;
    }
    const scheduledTasksEnabled = parsed["scheduledTasks.enabled"];
    if (typeof scheduledTasksEnabled === "boolean") {
      cfg.scheduledTasks = { ...cfg.scheduledTasks, enabled: scheduledTasksEnabled };
    }
    const storiesDirRaw = get("storiesDir");
    if (storiesDirRaw !== undefined) {
      cfg.storiesDir =
        normalizeRelativeDir(storiesDirRaw, "storiesDir") ?? DEFAULT_CONFIG.storiesDir;
    }
    const cacheDirRaw = get("cacheDir");
    if (cacheDirRaw !== undefined) {
      cfg.cacheDir = normalizeRelativeDir(cacheDirRaw, "cacheDir") ?? DEFAULT_CONFIG.cacheDir;
    }
    if (Array.isArray(get("taskExtensions")))
      cfg.taskExtensions = get("taskExtensions") as string[];
    if (typeof get("defaultStatus") === "string")
      cfg.defaultStatus = get("defaultStatus") as Status;
    if (typeof get("defaultAssignee") === "string")
      cfg.defaultAssignee = get("defaultAssignee") as Assignee;
    if (typeof get("strictBuild") === "boolean") cfg.strictBuild = get("strictBuild") as boolean;
    if (typeof get("autoReload") === "boolean") cfg.autoReload = get("autoReload") as boolean;
    const tunnelEnabled = parsed["tunnel.enabled"];
    if (typeof tunnelEnabled === "boolean") cfg.tunnelEnabled = tunnelEnabled;
    // Optional release surface. No [release] block means no Releases navigation
    // or API action, keeping this entirely dormant for other repositories.
    const releaseEnabled = parsed["release.enabled"];
    if (typeof releaseEnabled === "boolean") {
      cfg.release = { ...cfg.release, enabled: releaseEnabled };
      for (const key of [
        "provider",
        "name",
        "branch",
        "versionFile",
        "tagPrefix",
        "remote",
        "repository",
        "workflow",
      ] as const) {
        const value = parsed[`release.${key}`];
        if (typeof value === "string") cfg.release[key] = value as never;
      }
    }
    // [release.notesWhenReady] (#1126): the remembered answer to "what happens
    // when the AI draft is ready". Read even without [release] enabled so a
    // Settings save round-trips; an unknown value keeps the safe default.
    const notesWhenReady = parsed["release.notesWhenReady"];
    if (notesWhenReady !== undefined) {
      if (notesWhenReady === "publish" || notesWhenReady === "notify") {
        cfg.release = { ...cfg.release, notesWhenReady };
      } else if (notesWhenReady !== "") {
        console.warn(
          `[release.notesWhenReady] ignoring ${JSON.stringify(notesWhenReady)} — expected "publish" or "notify"`,
        );
      }
    }
    // [release.email] (#1071): read on its own, so the Settings toggle shows what
    // the file says. Emails only go out from a cut, and a cut needs [release]
    // enabled, so say so at load rather than leave the email silently unsent.
    const releaseEmail = parseReleaseEmailConfig(parsed);
    if (releaseEmail) {
      cfg.release = { ...cfg.release, email: releaseEmail };
      if (releaseEmail.enabled === true && cfg.release.enabled !== true) {
        console.warn(
          "[release.email] is enabled but [release] enabled is not true; no release email will be sent",
        );
      }
    }
    // Optional deployments surface (#0340). A [[deployments]] array of tables —
    // one per (service, branch) — is what turns the Deployments nav item and
    // API on; no block at all means the feature is entirely dormant for this
    // repository, exactly like [release] above. Rows with no name/branch are
    // dropped rather than poisoning the page.
    if (Array.isArray(parsed.deployments)) {
      const rows: DeploymentConfig[] = [];
      for (const raw of parsed.deployments) {
        if (typeof raw !== "object" || raw === null) continue;
        const r = raw as Record<string, unknown>;
        if (typeof r.name !== "string" || !r.name.trim()) continue;
        if (typeof r.branch !== "string" || !r.branch.trim()) continue;
        const row: DeploymentConfig = { name: r.name.trim(), branch: r.branch.trim() };
        if (typeof r.service === "string" && r.service.trim()) row.service = r.service.trim();
        if (typeof r.provider === "string" && r.provider.trim()) row.provider = r.provider.trim();
        if (typeof r.url === "string" && r.url.trim()) row.url = r.url.trim();
        // TOML spelling is `dashboard_url`; normalized to camelCase here.
        if (typeof r.dashboard_url === "string" && r.dashboard_url.trim())
          row.dashboardUrl = r.dashboard_url.trim();
        if (typeof r.subdir === "string" && r.subdir.trim()) row.subdir = r.subdir.trim();
        rows.push(row);
      }
      if (rows.length) cfg.deployments = rows;
    }
    // [[distribution]] (#0445) — where users install this project's releases,
    // rendered as the Releases page's "Published to" summary. Opt-in and purely
    // declarative; an unconfigured project keeps the existing Releases view.
    const distribution = parseDistributionConfig(parsed);
    if (distribution) cfg.distribution = distribution;
    // [stories] section — cross-area delivery tracking, ON by default so the
    // Stories page, nav item and task Story field are available without any
    // setup. An explicit `enabled = false` turns it off; a missing or
    // malformed value falls back to the default (on).
    const storiesEnabled = parsed["stories.enabled"];
    const storiesExcerptBytes = parsed["stories.excerptBytes"];
    const stories: StoriesConfig = {
      enabled: typeof storiesEnabled === "boolean" ? storiesEnabled : true,
    };
    // Only a finite positive number is accepted; anything else is left unset so
    // the prompt builder's own default applies (#0691).
    if (typeof storiesExcerptBytes === "number" && Number.isFinite(storiesExcerptBytes)) {
      stories.excerptBytes = Math.floor(storiesExcerptBytes);
    }
    cfg.stories = stories;
    // Tailnet discovery for the mobile Hub — ON by default so a trusted server
    // can list the RepoOS servers around it when the user taps "Find servers on
    // my tailnet". Only an explicit `tailnetDiscovery = false` turns it off;
    // a malformed value falls back to the default. Discovery itself still
    // requires an authenticated request and is never triggered by the phone's
    // own network.
    const tailnetDiscovery = parsed["tailnetDiscovery"];
    if (typeof tailnetDiscovery === "boolean") cfg.tailnetDiscovery = tailnetDiscovery;
    // [areas] section (#0583) — the declared area vocabulary. Both the
    // `[[areas]]` array-of-tables form (with per-area descriptions) and the
    // flat `areas = ["web", "core"]` string-array shorthand are accepted.
    // Invalid rows are dropped with a warning rather than poisoning the
    // picker; the vocabulary is advisory (free text stays allowed).
    const declaredAreas = parseAreasConfig(parsed);
    if (declaredAreas) cfg.areas = declaredAreas;
    // [storage] section (#0659) — which provider holds attachment bytes. Any
    // non-empty id is accepted syntactically; an unknown or unconfigured one is
    // surfaced as unavailable and falls back to local (see describeStorage), so
    // this never crashes and never claims a provider is in effect when it isn't.
    const storageProvider = parsed["storage.provider"];
    if (typeof storageProvider === "string" && storageProvider.trim()) {
      cfg.storage = { provider: storageProvider.trim() };
    }
    const devInspectorEnabled = parsed["dev.inspector.enabled"];
    const devInspectorEditor = parsed["dev.inspector.editorCommand"];
    if (typeof devInspectorEnabled === "boolean" || typeof devInspectorEditor === "string") {
      const inspector: DevInspectorConfig = {
        enabled: typeof devInspectorEnabled === "boolean" ? devInspectorEnabled : true,
        editorCommand: typeof devInspectorEditor === "string" ? devInspectorEditor.trim() : "",
      };
      cfg.dev = { ...cfg.dev, inspector };
    }
    const editorCommand = parsed["editor.command"];
    if (typeof editorCommand === "string") {
      cfg.editor = { ...cfg.editor, command: editorCommand.trim() };
    }
    // [dev.failureSummary] (#0775) — the optional AI-written failure summary.
    // Deterministic detection needs no config; this only gates the model call.
    const devFailureAi = parsed["dev.failureSummary.ai"];
    if (typeof devFailureAi === "boolean") {
      cfg.dev = {
        ...cfg.dev,
        failureSummary: { ...(cfg.dev?.failureSummary ?? {}), ai: devFailureAi },
      };
    }
    // [[dev.targets]] (#0747) — the user-declared runnable dev targets. Bad
    // rows are recorded as validation errors on the config, not silently
    // dropped: the Dev page and CLI surface them so a typo is visible.
    const devTargets = parseDevTargets(parsed);
    if (devTargets.targets.length) cfg.dev = { ...cfg.dev, targets: devTargets.targets };
    if (devTargets.errors.length) cfg.devTargetErrors = devTargets.errors;
    // [[dev.services]] (#0843) — companion processes a target boots on their
    // own ports, the [[dev.targets]] counterpart of [[preview.services]].
    // Keep parsing errors and cross-validation independent: malformed rows are
    // reported above, while every target/service row that did parse still gets
    // its own reference validation.
    const devServices = parseDevServices(parsed);
    if (devServices.errors.length) {
      cfg.devTargetErrors = [...(cfg.devTargetErrors ?? []), ...devServices.errors];
    }
    if (devServices.services.length) cfg.dev = { ...cfg.dev, services: devServices.services };
    const serviceErrors = devTargetServiceErrors(devTargets.targets, devServices.services);
    if (serviceErrors.length)
      cfg.devTargetErrors = [...(cfg.devTargetErrors ?? []), ...serviceErrors];
    const deployParsed = parseDeployConfig(parsed);
    if (deployParsed.deploy) cfg.deploy = deployParsed.deploy;
    if (deployParsed.errors.length) cfg.deployTargetErrors = deployParsed.errors;
    if (typeof get("ntfyEnabled") === "boolean") cfg.ntfyEnabled = get("ntfyEnabled") as boolean;
    if (typeof get("ntfyTopic") === "string") cfg.ntfyTopic = get("ntfyTopic") as string;
    if (typeof get("ntfyBaseUrl") === "string") cfg.ntfyBaseUrl = get("ntfyBaseUrl") as string;
    const taskMode = get("defaultTaskMode");
    if (taskMode === "freeform" || taskMode === "manual") cfg.defaultTaskMode = taskMode;
    if (typeof get("activityAnimationEnabled") === "boolean") {
      cfg.activityAnimationEnabled = get("activityAnimationEnabled") as boolean;
    }
    const activityStyle = get("activityAnimationStyle");
    if (
      typeof activityStyle === "string" &&
      (ACTIVITY_ANIMATION_STYLES as readonly string[]).includes(activityStyle)
    ) {
      cfg.activityAnimationStyle = activityStyle as (typeof ACTIVITY_ANIMATION_STYLES)[number];
    }
    const activitySize = normalizeActivityAnimationSize(get("activityAnimationSize"));
    if (activitySize) cfg.activityAnimationSize = activitySize;
    const activityConcurrency = get("activityAnimationConcurrency");
    if (typeof activityConcurrency === "number" && Number.isFinite(activityConcurrency))
      cfg.activityAnimationConcurrency = Math.max(0, Math.min(24, Math.round(activityConcurrency)));
    if (Array.isArray(parsed.agents)) cfg.agents = parsed.agents as Agent[];
    if (typeof get("autoEngineeringMode") === "boolean")
      cfg.autoEngineeringMode = get("autoEngineeringMode") as boolean;
    // #0690: optional PM veto pass. Nested `[autoEngineering] pmVeto = true`.
    // Absent means the deterministic default (no veto).
    const pmVeto = parsed["autoEngineering.pmVeto"];
    if (typeof pmVeto === "boolean") {
      cfg.autoEngineering = { ...cfg.autoEngineering, pmVeto };
    }
    if (typeof get("ctoSkipHealthy") === "boolean")
      cfg.ctoSkipHealthy = get("ctoSkipHealthy") as boolean;
    const ctoActions = normalizeStringList(parsed["cto.actions"]);
    if (ctoActions.length) {
      cfg.cto = { ...cfg.cto, actions: ctoActions };
    }
    // #0873: idle-nudge threshold and cooldown. Invalid values are ignored so
    // the defaults stay in force rather than producing a zero-delay nudge.
    const nudgeIdleMs = parsed["cto.nudgeIdleMs"];
    if (
      typeof nudgeIdleMs === "number" &&
      Number.isFinite(nudgeIdleMs) &&
      nudgeIdleMs >= MIN_CTO_NUDGE_IDLE_MS
    ) {
      cfg.cto = { ...cfg.cto, nudgeIdleMs: Math.floor(nudgeIdleMs) };
    }
    const nudgeCooldownMs = parsed["cto.nudgeCooldownMs"];
    if (
      typeof nudgeCooldownMs === "number" &&
      Number.isFinite(nudgeCooldownMs) &&
      nudgeCooldownMs >= MIN_CTO_NUDGE_COOLDOWN_MS
    ) {
      cfg.cto = { ...cfg.cto, nudgeCooldownMs: Math.floor(nudgeCooldownMs) };
    }
    if (typeof get("skillSuggestions") === "boolean")
      cfg.skillSuggestions = get("skillSuggestions") as boolean;
    const maxActiveTasks = get("maxActiveTasks");
    if (typeof maxActiveTasks === "number" && maxActiveTasks >= 1 && maxActiveTasks <= 20)
      cfg.maxActiveTasks = maxActiveTasks as number;
    const maxParallelValidations = get("maxParallelValidations");
    if (
      typeof maxParallelValidations === "number" &&
      Number.isInteger(maxParallelValidations) &&
      maxParallelValidations >= 1 &&
      maxParallelValidations <= 8
    )
      cfg.maxParallelValidations = maxParallelValidations;
    const worktreeWarnThreshold = get("worktreeWarnThreshold");
    if (typeof worktreeWarnThreshold === "number" && worktreeWarnThreshold >= 0)
      cfg.worktreeWarnThreshold = Math.floor(worktreeWarnThreshold);
    else if (typeof worktreeWarnThreshold === "string" && /^\d+$/.test(worktreeWarnThreshold))
      cfg.worktreeWarnThreshold = Number(worktreeWarnThreshold);
    const doneCollapsedByDefault = get("board.doneCollapsedByDefault");
    if (typeof doneCollapsedByDefault === "boolean")
      cfg.board = { ...cfg.board, doneCollapsedByDefault };
    const emptyColumnText = get("board.emptyColumnText");
    if (typeof emptyColumnText === "string") cfg.board = { ...cfg.board, emptyColumnText };
    const popoverClose = get("board.agentPopoverCloseSeconds");
    const popoverCloseNum =
      typeof popoverClose === "number"
        ? popoverClose
        : typeof popoverClose === "string" && /^\d+$/.test(popoverClose)
          ? Number(popoverClose)
          : undefined;
    if (popoverCloseNum !== undefined && Number.isFinite(popoverCloseNum) && popoverCloseNum >= 0) {
      cfg.board = {
        ...cfg.board,
        agentPopoverCloseSeconds: Math.min(3600, Math.floor(popoverCloseNum)),
      };
    } else if (popoverClose !== undefined) {
      console.warn(
        `[board] agentPopoverCloseSeconds must be a number of seconds >= 0 (0 disables auto-close), ` +
          `got ${JSON.stringify(popoverClose)} — using 15`,
      );
    }
    // [worktrees] section (#0373): opt-in to linking the main checkout's
    // gitignored `.env` into task worktrees. Absent means false (unchanged).
    const worktreesInheritEnvFlag = get("worktrees.inheritEnv");
    if (typeof worktreesInheritEnvFlag === "boolean") {
      cfg.worktrees = { ...cfg.worktrees, inheritEnv: worktreesInheritEnvFlag };
    }
    const worktreesCandidate = get("worktrees.candidate");
    if (worktreesCandidate === "symlink-main" || worktreesCandidate === "own-install") {
      cfg.worktrees = { ...cfg.worktrees, candidate: worktreesCandidate };
    } else if (worktreesCandidate !== undefined) {
      console.warn(
        `[worktrees] candidate must be "symlink-main" or "own-install", got ${JSON.stringify(worktreesCandidate)} — using symlink-main`,
      );
    }
    const worktreesInstallCommand = get("worktrees.installCommand");
    if (typeof worktreesInstallCommand === "string" && worktreesInstallCommand.trim()) {
      cfg.worktrees = { ...cfg.worktrees, installCommand: worktreesInstallCommand.trim() };
    }
    const servePort = get("servePort");
    const servePortNum =
      typeof servePort === "number"
        ? servePort
        : typeof servePort === "string" && /^\d+$/.test(servePort)
          ? Number(servePort)
          : NaN;
    if (Number.isInteger(servePortNum) && servePortNum >= 1 && servePortNum <= 65535)
      cfg.servePort = servePortNum;
    // Older Settings builds wrote this select value as a quoted TOML string.
    // Accept a strict integer string on load so existing repos immediately
    // recover, while the API now writes new values as numbers.
    if (typeof maxActiveTasks === "string" && /^(?:[1-9]|1\d|20)$/.test(maxActiveTasks))
      cfg.maxActiveTasks = Number(maxActiveTasks);
    if (typeof maxParallelValidations === "string" && /^[1-8]$/.test(maxParallelValidations))
      cfg.maxParallelValidations = Number(maxParallelValidations);
    const maxConcurrentAgents = get("maxConcurrentAgents");
    if (
      typeof maxConcurrentAgents === "number" &&
      maxConcurrentAgents >= 1 &&
      maxConcurrentAgents <= 16
    )
      cfg.maxConcurrentAgents = maxConcurrentAgents as number;

    // [check] section (#0348) — opt-in commands for `repoos check` steps that
    // are only meaningful for projects that declare them. A project can instead
    // declare a `smoke` package.json script for a zero-config default; this
    // config value overrides it when both are present. Both the `[check]` and
    // `[checks]` spellings are accepted (the task's prose used `checks.uiSmoke`).
    const docsOnlySkip = parsed["check.docsOnlySkip"] ?? parsed["checks.docsOnlySkip"];
    if (typeof docsOnlySkip === "boolean") cfg.check = { ...cfg.check, docsOnlySkip };

    const checkUiSmoke = parsed["check.uiSmoke"] ?? parsed["checks.uiSmoke"];
    if (typeof checkUiSmoke === "string" && checkUiSmoke.trim()) {
      cfg.check = { ...cfg.check, uiSmoke: checkUiSmoke.trim() };
    }

    // [check] isolation re-runs (#0655) — how many times each failing test
    // file is re-run alone for the flake-triage label. Bounded so a typo can't
    // turn a red gate into a long loop; 0 disables it.
    const checkIsolationRuns = parsed["check.isolationRuns"] ?? parsed["checks.isolationRuns"];
    if (
      typeof checkIsolationRuns === "number" &&
      Number.isInteger(checkIsolationRuns) &&
      checkIsolationRuns >= 0 &&
      checkIsolationRuns <= 10
    ) {
      cfg.check = { ...cfg.check, isolationRuns: checkIsolationRuns };
    }

    // [check] stylesheet guards (#0351) — the CSS-layering and theme-contrast
    // steps read a project-declared stylesheet and token vocabulary instead of
    // a RepoOS-hardcoded path and token names. A row missing its required keys
    // is dropped rather than poisoning the guard.
    const checkUiStylesheet = parsed["check.uiStylesheet"] ?? parsed["checks.uiStylesheet"];
    if (typeof checkUiStylesheet === "string" && checkUiStylesheet.trim()) {
      cfg.check = { ...cfg.check, uiStylesheet: checkUiStylesheet.trim() };
    }
    const checkThemeScopes = parsed["check.themeScopes"] ?? parsed["checks.themeScopes"];
    if (Array.isArray(checkThemeScopes)) {
      const scopes: CheckThemeScope[] = [];
      for (const raw of checkThemeScopes) {
        if (typeof raw !== "object" || raw === null || Array.isArray(raw)) continue;
        const r = raw as Record<string, unknown>;
        if (typeof r.selector !== "string" || !r.selector.trim()) continue;
        if (typeof r.name !== "string" || !r.name.trim()) continue;
        const scope: CheckThemeScope = { selector: r.selector.trim(), name: r.name.trim() };
        if (Array.isArray(r.inherits)) {
          const inherits = r.inherits
            .filter((v): v is string => typeof v === "string" && v.trim() !== "")
            .map((v) => v.trim());
          if (inherits.length) scope.inherits = inherits;
        }
        scopes.push(scope);
      }
      if (scopes.length) cfg.check = { ...cfg.check, themeScopes: scopes };
    }
    const checkContrastPairs = parsed["check.contrastPairs"] ?? parsed["checks.contrastPairs"];
    if (Array.isArray(checkContrastPairs)) {
      const pairs: CheckContrastPair[] = [];
      for (const raw of checkContrastPairs) {
        if (typeof raw !== "object" || raw === null || Array.isArray(raw)) continue;
        const r = raw as Record<string, unknown>;
        if (typeof r.fg !== "string" || !r.fg.trim()) continue;
        if (typeof r.bg !== "string" || !r.bg.trim()) continue;
        pairs.push({ fg: r.fg.trim(), bg: r.bg.trim() });
      }
      if (pairs.length) cfg.check = { ...cfg.check, contrastPairs: pairs };
    }
    const checkGradientTokens = parsed["check.gradientTokens"] ?? parsed["checks.gradientTokens"];
    if (Array.isArray(checkGradientTokens)) {
      const tokens = checkGradientTokens
        .filter((v): v is string => typeof v === "string" && v.trim() !== "")
        .map((v) => v.trim());
      if (tokens.length) cfg.check = { ...cfg.check, gradientTokens: tokens };
    }
    const checkBackdropToken = parsed["check.backdropToken"] ?? parsed["checks.backdropToken"];
    if (typeof checkBackdropToken === "string" && checkBackdropToken.trim()) {
      cfg.check = { ...cfg.check, backdropToken: checkBackdropToken.trim() };
    }
    // [check] bare-require source roots (#0352). The guard is generic but the
    // directories to scan are RepoOS-shaped, so a managed project declares its
    // own; empty rows are dropped rather than poisoning the scan.
    const checkBareRequireDirs =
      parsed["check.bareRequireDirs"] ?? parsed["checks.bareRequireDirs"];
    if (Array.isArray(checkBareRequireDirs)) {
      const dirs = checkBareRequireDirs
        .filter((v): v is string => typeof v === "string" && v.trim() !== "")
        .map((v) => v.trim());
      if (dirs.length) cfg.check = { ...cfg.check, bareRequireDirs: dirs };
    }
    const checkBareRequireExcludes =
      parsed["check.bareRequireExcludes"] ?? parsed["checks.bareRequireExcludes"];
    if (Array.isArray(checkBareRequireExcludes)) {
      const excludes = checkBareRequireExcludes
        .filter((v): v is string => typeof v === "string" && v.trim() !== "")
        .map((v) => v.trim());
      if (excludes.length) cfg.check = { ...cfg.check, bareRequireExcludes: excludes };
    }
    // [check] hard-coded-color source guard roots (#0596). Component style
    // blocks only — a stylesheet's literals are theme tokens, checked by the
    // theme-contrast guard instead.
    const checkHardcodedColorDirs =
      parsed["check.hardcodedColorDirs"] ?? parsed["checks.hardcodedColorDirs"];
    if (Array.isArray(checkHardcodedColorDirs)) {
      const dirs = checkHardcodedColorDirs
        .filter((v): v is string => typeof v === "string" && v.trim() !== "")
        .map((v) => v.trim());
      if (dirs.length) cfg.check = { ...cfg.check, hardcodedColorDirs: dirs };
    }
    const parseCheckInt = (key: string): number | undefined => {
      const v = parsed[key];
      return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : undefined;
    };
    const branchMax = parseCheckInt("check.branchArtifactsMaxFileBytes");
    if (branchMax) cfg.check = { ...cfg.check, branchArtifactsMaxFileBytes: branchMax };
    const cpFiles = parseCheckInt("check.checkpointMaxStagedFiles");
    if (cpFiles) cfg.check = { ...cfg.check, checkpointMaxStagedFiles: cpFiles };
    const cpBytes = parseCheckInt("check.checkpointMaxStagedBytes");
    if (cpBytes) cfg.check = { ...cfg.check, checkpointMaxStagedBytes: cpBytes };
    const decompressMax = parseCheckInt("check.branchArtifactsMaxDecompressBytes");
    if (decompressMax)
      cfg.check = { ...cfg.check, branchArtifactsMaxDecompressBytes: decompressMax };
    const scanMax = parseCheckInt("check.branchArtifactsMaxScanFiles");
    if (scanMax) cfg.check = { ...cfg.check, branchArtifactsMaxScanFiles: scanMax };
    const buildPatterns = parsed["check.buildOutputPatterns"];
    if (Array.isArray(buildPatterns)) {
      const patterns = buildPatterns
        .filter((v): v is string => typeof v === "string" && v.trim() !== "")
        .map((v) => v.trim());
      if (patterns.length) cfg.check = { ...cfg.check, buildOutputPatterns: patterns };
    }
    const branchAllow = parsed["check.branchArtifactsAllowlist"];
    if (Array.isArray(branchAllow)) {
      const paths = branchAllow
        .filter((v): v is string => typeof v === "string" && v.trim() !== "")
        .map((v) => v.trim());
      if (paths.length) cfg.check = { ...cfg.check, branchArtifactsAllowlist: paths };
    }
    // [check] fullSuitePaths (#0724): path prefixes that force the full
    // close-out suite even when the cheaper scoped/reuse modes would apply —
    // machinery the changed-path machinery cannot reason about. Empty rows are
    // dropped; an absent list is the same as none.
    const checkFullSuitePaths = parsed["check.fullSuitePaths"] ?? parsed["checks.fullSuitePaths"];
    if (Array.isArray(checkFullSuitePaths)) {
      const paths = checkFullSuitePaths
        .filter((v): v is string => typeof v === "string" && v.trim() !== "")
        .map((v) => v.trim());
      if (paths.length) cfg.check = { ...cfg.check, fullSuitePaths: paths };
    }
    // [check] rendered-contrast exemptions (#0596) — selector + reason rows.
    // A row without both halves is dropped rather than exempting silently: an
    // exemption nobody can explain is exactly what this allowlist exists to
    // prevent.
    const checkContrastExempts =
      parsed["check.contrastExempts"] ?? parsed["checks.contrastExempts"];
    if (Array.isArray(checkContrastExempts)) {
      const exempts: CheckContrastExempt[] = [];
      for (const raw of checkContrastExempts) {
        if (typeof raw !== "object" || raw === null || Array.isArray(raw)) continue;
        const r = raw as Record<string, unknown>;
        if (typeof r.selector !== "string" || !r.selector.trim()) continue;
        if (typeof r.reason !== "string" || !r.reason.trim()) continue;
        exempts.push({ selector: r.selector.trim(), reason: r.reason.trim() });
      }
      if (exempts.length) cfg.check = { ...cfg.check, contrastExempts: exempts };
    }
    // [check] declarative plan (#0446) — `version`, `defaultProfile` and the
    // [[check.steps]] rows. When a repo declares steps, `repoos check` runs
    // exactly those, for any stack; without them it falls back to the legacy
    // per-step keys and then to inference (see core/check-plan.ts).
    const alwaysRun = parsed["check.alwaysRun"];
    if (Array.isArray(alwaysRun) && alwaysRun.every((v) => typeof v === "string")) {
      cfg.check = { ...cfg.check, alwaysRun };
    }
    const plan = parseCheckPlanConfig(parsed);
    if (plan) cfg.check = { ...cfg.check, ...plan };

    // [board.columns] section (#0396) — display-only column label overrides.
    // Invalid entries (blank, non-string, >40 chars, duplicates) fall back to
    // the default for that column; valid siblings still apply.
    const boardColumns = parseBoardColumns(parsed);
    if (boardColumns) cfg.boardColumns = boardColumns;

    // [preview] section (#0362) — how to preview a task's worktree. The
    // project's own command runs, selected by the task's `area`; when no
    // section is declared there is no implicit default (#0370).
    const preview = parsePreviewConfig(parsed);
    if (preview) cfg.preview = preview;

    // [[shot.targets]] (#0761) — command-based capture targets for non-web
    // apps (native macOS, iOS/Android, desktop). Same parser style as
    // [[preview.targets]]; absent means only the web preview path shoots.
    const shot = parseShotConfig(parsed);
    if (shot) cfg.shot = shot;

    // [whisper] section — voice transcription for vibe-coding.
    const whisperProvider = parsed["whisper.provider"];
    if (
      typeof whisperProvider === "string" &&
      ["groq", "openai", "none"].includes(whisperProvider)
    ) {
      cfg.whisper = { ...cfg.whisper, provider: whisperProvider as "groq" | "openai" | "none" };
    }
    const whisperApiKey = parsed["whisper.apiKey"];
    if (typeof whisperApiKey === "string") {
      cfg.whisper = { ...cfg.whisper, apiKey: whisperApiKey };
    } else {
      // Env var fallbacks, provider-aware: a generic key wins, then the
      // provider's own var — never send an OPENAI_API_KEY to Groq.
      const provider = cfg.whisper?.provider ?? "none";
      const envKey =
        process.env.REPOOS_WHISPER_KEY ??
        (provider === "groq"
          ? process.env.GROQ_API_KEY
          : provider === "openai"
            ? process.env.OPENAI_API_KEY
            : (process.env.GROQ_API_KEY ?? process.env.OPENAI_API_KEY));
      if (envKey) {
        cfg.whisper = { ...cfg.whisper, apiKey: envKey };
      }
    }

    // [telegram] section (#0531) — the Telegram bot integration feature
    // switch and provisioning service pointer. The bot credential NEVER lives
    // here or in .env: it arrives through the admin API and is stored
    // encrypted via the secret store (src/server/telegram/). Connection state
    // (transport, profile) is runtime state, likewise outside this file, so
    // toggles apply live instead of needing a restart.
    const telegramEnabled = parsed["telegram.enabled"];
    if (typeof telegramEnabled === "boolean") {
      cfg.telegram = { ...cfg.telegram, enabled: telegramEnabled };
    }
    const telegramProvisioningUrl = parsed["telegram.provisioningUrl"];
    if (typeof telegramProvisioningUrl === "string" && telegramProvisioningUrl.trim()) {
      cfg.telegram = { ...cfg.telegram, provisioningUrl: telegramProvisioningUrl.trim() };
    }

    // [watchdog] section (0180) — the task watchdog over active tasks.
    const watchdogEnabled = parsed["watchdog.enabled"];
    if (typeof watchdogEnabled === "boolean") {
      cfg.watchdog = { ...cfg.watchdog, enabled: watchdogEnabled };
    }
    const queuedMessageRecoverMs = parsed["watchdog.queuedMessageRecoverMs"];
    if (
      typeof queuedMessageRecoverMs === "number" &&
      Number.isFinite(queuedMessageRecoverMs) &&
      queuedMessageRecoverMs >= 60_000
    ) {
      cfg.watchdog = { ...cfg.watchdog, queuedMessageRecoverMs: queuedMessageRecoverMs };
    }
    const watchdogStaleness = parsed["watchdog.stalenessMs"];
    if (typeof watchdogStaleness === "number" && watchdogStaleness >= 60_000) {
      cfg.watchdog = { ...cfg.watchdog, stalenessMs: watchdogStaleness };
    }
    const watchdogAutoTransition = parsed["watchdog.autoTransition"];
    if (typeof watchdogAutoTransition === "boolean") {
      cfg.watchdog = { ...cfg.watchdog, autoTransition: watchdogAutoTransition };
    }
    const autoPauseOnUsageLimit = parsed["watchdog.autoPauseOnUsageLimit"];
    if (typeof autoPauseOnUsageLimit === "boolean") {
      cfg.watchdog = { ...cfg.watchdog, autoPauseOnUsageLimit };
    }
    const phantomDetectMs = parsed["watchdog.phantomDetectMs"];
    if (typeof phantomDetectMs === "number" && phantomDetectMs >= 15_000) {
      cfg.watchdog = { ...cfg.watchdog, phantomDetectMs };
    }
    const activeWithoutEngineerRecoverMs = parsed["watchdog.activeWithoutEngineerRecoverMs"];
    if (
      typeof activeWithoutEngineerRecoverMs === "number" &&
      activeWithoutEngineerRecoverMs >= MIN_ACTIVE_WITHOUT_ENGINEER_RECOVER_MS
    ) {
      cfg.watchdog = { ...cfg.watchdog, activeWithoutEngineerRecoverMs };
    }
    const crashFailoverThreshold = parsed["watchdog.engineerCrashFailoverThreshold"];
    if (typeof crashFailoverThreshold === "number" && crashFailoverThreshold >= 1) {
      cfg.watchdog = {
        ...cfg.watchdog,
        engineerCrashFailoverThreshold: Math.floor(crashFailoverThreshold),
      };
    }
    const crashFailoverWindowMs = parsed["watchdog.engineerCrashFailoverWindowMs"];
    if (
      typeof crashFailoverWindowMs === "number" &&
      crashFailoverWindowMs >= MIN_ENGINEER_CRASH_FAILOVER_WINDOW_MS
    ) {
      cfg.watchdog = { ...cfg.watchdog, engineerCrashFailoverWindowMs: crashFailoverWindowMs };
    }

    // [auth] section — authentication configuration.
    const authEnabled = parsed["auth.enabled"];
    if (typeof authEnabled === "boolean") {
      cfg.auth = { ...cfg.auth, enabled: authEnabled };
    }
    // Secrets prefer an env var over the (git-tracked) config file, same
    // fallback pattern as [whisper] above — env wins when both are set.
    const authSessionSecret =
      parsed["auth.sessionSecret"] ?? process.env.REPOOS_AUTH_SESSION_SECRET;
    if (typeof authSessionSecret === "string" && authSessionSecret) {
      cfg.auth = { ...cfg.auth, sessionSecret: authSessionSecret };
    }
    const authSessionMaxAge = parsed["auth.sessionMaxAge"];
    if (typeof authSessionMaxAge === "number" || typeof authSessionMaxAge === "string") {
      const num =
        typeof authSessionMaxAge === "string" ? Number(authSessionMaxAge) : authSessionMaxAge;
      if (Number.isFinite(num) && num > 0) {
        // Accept values in days (1-1000) or seconds (>=300s). Assume values <300 are days.
        const ageInSeconds = num < 300 ? num * 86400 : num;
        if (ageInSeconds >= 300) {
          cfg.auth = { ...cfg.auth, sessionMaxAge: ageInSeconds };
        }
      }
    }
    const authBootstrapAdmin = parsed["auth.bootstrapAdmin"];
    if (typeof authBootstrapAdmin === "string") {
      cfg.auth = { ...cfg.auth, bootstrapAdmin: authBootstrapAdmin };
    }
    // Dev backdoor OTP: env-var only, never a repoos.toml key, so it can
    // never end up in a git-tracked config file. `verifyOtp` also refuses to
    // honor it outside NODE_ENV !== "production" as a second guard.
    const authDevBackdoorCode = process.env.REPOOS_AUTH_DEV_BACKDOOR_CODE;
    if (
      typeof authDevBackdoorCode === "string" &&
      authDevBackdoorCode &&
      process.env.NODE_ENV !== "production"
    ) {
      cfg.auth = { ...cfg.auth, devBackdoorCode: authDevBackdoorCode };
    }
    // Email provider — fromAddress isn't sensitive and stays config-only;
    // apiKey may come from the config file or REPOOS_RESEND_API_KEY.
    const emailProviderType = parsed["auth.emailProvider.type"];
    if (typeof emailProviderType === "string" && emailProviderType === "resend") {
      const emailApiKey = parsed["auth.emailProvider.apiKey"] ?? process.env.REPOOS_RESEND_API_KEY;
      const emailFrom = parsed["auth.emailProvider.fromAddress"];
      const emailFromName = parsed["auth.emailProvider.fromName"];
      if (typeof emailApiKey === "string" && emailApiKey && typeof emailFrom === "string") {
        cfg.auth = {
          ...cfg.auth,
          emailProvider: {
            type: "resend",
            apiKey: emailApiKey,
            fromAddress: emailFrom,
            ...(typeof emailFromName === "string" && emailFromName
              ? { fromName: emailFromName }
              : {}),
          },
        };
      }
    }
    // Google OAuth — clientId isn't sensitive and stays config-only;
    // clientSecret may come from the config file or REPOOS_GOOGLE_CLIENT_SECRET.
    const googleClientId = parsed["auth.google.clientId"];
    const googleClientSecret =
      parsed["auth.google.clientSecret"] ?? process.env.REPOOS_GOOGLE_CLIENT_SECRET;
    if (
      typeof googleClientId === "string" &&
      typeof googleClientSecret === "string" &&
      googleClientSecret
    ) {
      cfg.auth = {
        ...cfg.auth,
        google: { clientId: googleClientId, clientSecret: googleClientSecret },
      };
    }

    // [remoteValidation] section — run the close-out build+test on a cloud VM.
    // The API token and SSH key path are env-only (never a git-tracked TOML
    // key), same rule as the [auth] secrets above.
    const rvEnabled = parsed["remoteValidation.enabled"];
    if (typeof rvEnabled === "boolean") {
      cfg.remoteValidation = { ...cfg.remoteValidation, enabled: rvEnabled };
    }
    const rvCommand = parsed["remoteValidation.command"];
    if (typeof rvCommand === "string" && rvCommand.trim()) {
      cfg.remoteValidation = { ...cfg.remoteValidation, command: rvCommand.trim() };
    }
    const rvRequiredTools = normalizeStringList(parsed["remoteValidation.requiredTools"]);
    if (rvRequiredTools.length) {
      cfg.remoteValidation = { ...cfg.remoteValidation, requiredTools: rvRequiredTools };
    }
    const rvProvider = parsed["remoteValidation.provider"];
    if (rvProvider === "hetzner" || rvProvider === "tailscale") {
      cfg.remoteValidation = { ...cfg.remoteValidation, provider: rvProvider };
    }
    const rvTailscaleHost = parsed["remoteValidation.tailscaleHost"];
    if (typeof rvTailscaleHost === "string" && rvTailscaleHost) {
      cfg.remoteValidation = { ...cfg.remoteValidation, tailscaleHost: rvTailscaleHost };
    }
    const rvTailscaleUser = parsed["remoteValidation.tailscaleUser"];
    if (typeof rvTailscaleUser === "string" && rvTailscaleUser) {
      cfg.remoteValidation = { ...cfg.remoteValidation, tailscaleUser: rvTailscaleUser };
    }
    // The host pool (#0521): folds `tailscaleHost` (shorthand), the flat
    // `tailscaleHosts` list and `[[remoteValidation.tailscaleHosts]]` rows into
    // one normalised list. Undefined when no host is configured, so the runner
    // keeps reporting the missing-host error itself.
    const rvHosts = parseTailscaleHosts(parsed);
    if (rvHosts) {
      cfg.remoteValidation = { ...cfg.remoteValidation, tailscaleHosts: rvHosts };
    }
    const rvContainerImage = parsed["remoteValidation.containerImage"];
    if (typeof rvContainerImage === "string" && rvContainerImage) {
      cfg.remoteValidation = { ...cfg.remoteValidation, containerImage: rvContainerImage };
    }
    const rvServerType = parsed["remoteValidation.serverType"];
    if (typeof rvServerType === "string" && rvServerType) {
      cfg.remoteValidation = { ...cfg.remoteValidation, serverType: rvServerType };
    }
    const rvLocation = parsed["remoteValidation.location"];
    if (typeof rvLocation === "string" && rvLocation) {
      cfg.remoteValidation = { ...cfg.remoteValidation, location: rvLocation };
    }
    const rvSnapshot = parsed["remoteValidation.snapshotId"];
    if (typeof rvSnapshot === "string" && rvSnapshot) {
      cfg.remoteValidation = { ...cfg.remoteValidation, snapshotId: rvSnapshot };
    }
    const rvSshKeyName = parsed["remoteValidation.sshKeyName"];
    if (typeof rvSshKeyName === "string" && rvSshKeyName) {
      cfg.remoteValidation = { ...cfg.remoteValidation, sshKeyName: rvSshKeyName };
    }
    const rvIdle = parsed["remoteValidation.idleShutdownMinutes"];
    if (typeof rvIdle === "number" && rvIdle >= 0) {
      cfg.remoteValidation = { ...cfg.remoteValidation, idleShutdownMinutes: rvIdle };
    }
    const rvMaxLife = parsed["remoteValidation.maxServerLifetimeMinutes"];
    if (typeof rvMaxLife === "number" && rvMaxLife >= 10) {
      cfg.remoteValidation = { ...cfg.remoteValidation, maxServerLifetimeMinutes: rvMaxLife };
    }
    const rvMaxConcurrent = parsed["remoteValidation.maxConcurrent"];
    if (
      typeof rvMaxConcurrent === "number" &&
      Number.isInteger(rvMaxConcurrent) &&
      rvMaxConcurrent >= 1
    ) {
      cfg.remoteValidation = { ...cfg.remoteValidation, maxConcurrent: rvMaxConcurrent };
    }
    const rvHangIdle = parsed["remoteValidation.hangIdleMinutes"];
    if (typeof rvHangIdle === "number" && Number.isInteger(rvHangIdle) && rvHangIdle > 0) {
      cfg.remoteValidation = { ...cfg.remoteValidation, hangIdleMinutes: rvHangIdle };
    }
    const rvFallback = parsed["remoteValidation.fallbackToLocal"];
    if (typeof rvFallback === "boolean") {
      cfg.remoteValidation = { ...cfg.remoteValidation, fallbackToLocal: rvFallback };
    }
    const rvReleases = parsed["remoteValidation.useForReleases"];
    if (typeof rvReleases === "boolean") {
      cfg.remoteValidation = { ...cfg.remoteValidation, useForReleases: rvReleases };
    }
    const rvRetry = parsed["remoteValidation.retryOtherHosts"];
    if (typeof rvRetry === "boolean") {
      cfg.remoteValidation = { ...cfg.remoteValidation, retryOtherHosts: rvRetry };
    }
    const rvHealthCheck = parsed["remoteValidation.healthCheck"];
    if (typeof rvHealthCheck === "boolean") {
      cfg.remoteValidation = { ...cfg.remoteValidation, healthCheck: rvHealthCheck };
    }
    const rvEngineer = parsed["remoteValidation.engineerSelfCheckRemote"];
    if (typeof rvEngineer === "boolean") {
      cfg.remoteValidation = { ...cfg.remoteValidation, engineerSelfCheckRemote: rvEngineer };
    }
    // Default: true when 2+ tailscale hosts are configured, else false. The
    // guard tests the TOML key, NOT the merged object: DEFAULT_CONFIG already
    // fills `retryOtherHosts: false`, so a merged-object `=== undefined` check
    // could never fire and the dynamic default was dead code (#0632 review
    // round 1). An explicit `false` in repoos.toml must stay false; an absent
    // key reads as "unset" and gets the conditional default. The host list is
    // already folded (shorthand `tailscaleHost` + list + [[rows]]) above, so
    // its length is the resolved pool size.
    const hostCount = cfg.remoteValidation?.tailscaleHosts?.length ?? 0;
    if (
      rvRetry === undefined &&
      cfg.remoteValidation?.enabled === true &&
      cfg.remoteValidation?.provider === "tailscale" &&
      hostCount >= 2
    ) {
      cfg.remoteValidation = { ...cfg.remoteValidation, retryOtherHosts: true };
    }
    if (
      typeof rvEngineer !== "boolean" &&
      cfg.remoteValidation?.enabled === true &&
      cfg.remoteValidation.engineerSelfCheckRemote === undefined
    ) {
      cfg.remoteValidation = { ...cfg.remoteValidation, engineerSelfCheckRemote: true };
    }
    const rvOffloadBrowser = parsed["remoteValidation.offloadBrowserSteps"];
    if (typeof rvOffloadBrowser === "boolean") {
      cfg.remoteValidation = { ...cfg.remoteValidation, offloadBrowserSteps: rvOffloadBrowser };
    }
    const rvBrowserCaptureMode = parsed["remoteValidation.browserCaptureMode"];
    if (
      rvBrowserCaptureMode === "local" ||
      rvBrowserCaptureMode === "runner-available" ||
      rvBrowserCaptureMode === "runner-only"
    ) {
      cfg.remoteValidation = {
        ...cfg.remoteValidation,
        browserCaptureMode: rvBrowserCaptureMode,
      };
    }
    const rvUploadBudget = parsed["remoteValidation.bundleUploadBudgetSecs"];
    if (
      typeof rvUploadBudget === "number" &&
      Number.isInteger(rvUploadBudget) &&
      rvUploadBudget >= 30
    ) {
      cfg.remoteValidation = { ...cfg.remoteValidation, bundleUploadBudgetSecs: rvUploadBudget };
    }
    const rvUploadStall = parsed["remoteValidation.bundleUploadStallSecs"];
    if (
      typeof rvUploadStall === "number" &&
      Number.isInteger(rvUploadStall) &&
      rvUploadStall >= 10
    ) {
      cfg.remoteValidation = { ...cfg.remoteValidation, bundleUploadStallSecs: rvUploadStall };
    }
    const rvLinkFloor = parsed["remoteValidation.linkThroughputFloorBps"];
    if (typeof rvLinkFloor === "number" && Number.isInteger(rvLinkFloor) && rvLinkFloor >= 1) {
      cfg.remoteValidation = { ...cfg.remoteValidation, linkThroughputFloorBps: rvLinkFloor };
    }
    const rvProbeBytes = parsed["remoteValidation.linkProbeBytes"];
    if (
      typeof rvProbeBytes === "number" &&
      Number.isInteger(rvProbeBytes) &&
      rvProbeBytes >= 65536
    ) {
      cfg.remoteValidation = { ...cfg.remoteValidation, linkProbeBytes: rvProbeBytes };
    }
    const rvMetered = parsed["remoteValidation.forceLocalOnMeteredLink"];
    if (typeof rvMetered === "boolean") {
      cfg.remoteValidation = { ...cfg.remoteValidation, forceLocalOnMeteredLink: rvMetered };
    }
    const rvLocalFallback = parsed["remoteValidation.localFallback"];
    if (
      rvLocalFallback === "serialize" ||
      rvLocalFallback === "allow" ||
      rvLocalFallback === "off"
    ) {
      cfg.remoteValidation = { ...cfg.remoteValidation, localFallback: rvLocalFallback };
    } else if (rvLocalFallback !== undefined) {
      console.warn(
        `[remoteValidation] localFallback must be "serialize", "allow" or "off", got ${JSON.stringify(rvLocalFallback)} — using serialize`,
      );
    }

    const heavySlots = parsed["heavySlots"];
    if (
      typeof heavySlots === "number" &&
      Number.isInteger(heavySlots) &&
      heavySlots >= 1 &&
      heavySlots <= 8
    ) {
      cfg.heavySlots = heavySlots;
      cfg.localChecks = { ...cfg.localChecks, maxConcurrent: heavySlots };
    }
    const vitestWorkers = parsed["vitest.maxWorkers"];
    if (
      typeof vitestWorkers === "number" &&
      Number.isInteger(vitestWorkers) &&
      vitestWorkers >= 1 &&
      vitestWorkers <= 16
    ) {
      cfg.vitest = { ...cfg.vitest, maxWorkers: vitestWorkers };
    }
    const lcMax = parsed["localChecks.maxConcurrent"];
    if (typeof lcMax === "number" && Number.isInteger(lcMax) && lcMax >= 1 && lcMax <= 8) {
      cfg.localChecks = { ...cfg.localChecks, maxConcurrent: lcMax };
    }
    const lcTimeout = parsed["localChecks.queueTimeoutMs"];
    if (typeof lcTimeout === "number" && Number.isFinite(lcTimeout) && lcTimeout >= 60_000) {
      cfg.localChecks = { ...cfg.localChecks, queueTimeoutMs: Math.floor(lcTimeout) };
    }
    for (const key of ["localChecks.staleAfterMs", "localChecks.reclaimGraceMs"] as const) {
      const value = parsed[key];
      if (typeof value === "number" && Number.isFinite(value) && value >= 15_000) {
        cfg.localChecks = {
          ...cfg.localChecks,
          [key.endsWith("staleAfterMs") ? "staleAfterMs" : "reclaimGraceMs"]: Math.floor(value),
        };
      }
    }
    const pwWorkers = parsed["playwright.workers"];
    if (
      typeof pwWorkers === "number" &&
      Number.isInteger(pwWorkers) &&
      pwWorkers >= 1 &&
      pwWorkers <= 8
    ) {
      cfg.playwright = { ...cfg.playwright, workers: pwWorkers };
    }
    const pwMax = parsed["playwright.maxConcurrent"];
    if (typeof pwMax === "number" && Number.isInteger(pwMax) && pwMax >= 1 && pwMax <= 4) {
      cfg.playwright = { ...cfg.playwright, maxConcurrent: pwMax };
    }
    const pwTimeout = parsed["playwright.queueTimeoutMs"];
    if (typeof pwTimeout === "number" && Number.isFinite(pwTimeout) && pwTimeout >= 60_000) {
      cfg.playwright = { ...cfg.playwright, queueTimeoutMs: Math.floor(pwTimeout) };
    }
    const pgEnabled = parsed["pressureGuard.enabled"];
    if (typeof pgEnabled === "boolean") {
      cfg.pressureGuard = { ...cfg.pressureGuard, enabled: pgEnabled };
    }
    const pgLoad = parsed["pressureGuard.maxLoadPerCpu"];
    if (typeof pgLoad === "number" && Number.isFinite(pgLoad) && pgLoad > 0) {
      cfg.pressureGuard = { ...cfg.pressureGuard, maxLoadPerCpu: pgLoad };
    }
    const pgMem = parsed["pressureGuard.minAvailableMemRatio"];
    if (typeof pgMem === "number" && Number.isFinite(pgMem) && pgMem >= 0 && pgMem <= 1) {
      cfg.pressureGuard = { ...cfg.pressureGuard, minAvailableMemRatio: pgMem };
    }
    const pgSwap = parsed["pressureGuard.maxSwapUsedRatio"];
    if (typeof pgSwap === "number" && Number.isFinite(pgSwap) && pgSwap > 0 && pgSwap <= 1) {
      cfg.pressureGuard = { ...cfg.pressureGuard, maxSwapUsedRatio: pgSwap };
    }
    const pgCompressorBytes = parsed["pressureGuard.maxCompressorBytes"];
    if (
      typeof pgCompressorBytes === "number" &&
      Number.isFinite(pgCompressorBytes) &&
      pgCompressorBytes > 0
    ) {
      cfg.pressureGuard = { ...cfg.pressureGuard, maxCompressorBytes: pgCompressorBytes };
    }
    const pgIdle = parsed["pressureGuard.minIdleCpuPercent"];
    if (typeof pgIdle === "number" && Number.isFinite(pgIdle) && pgIdle >= 0 && pgIdle <= 100) {
      cfg.pressureGuard = { ...cfg.pressureGuard, minIdleCpuPercent: pgIdle };
    }
    const pgCompressor = parsed["pressureGuard.maxCompressorRatio"];
    if (
      typeof pgCompressor === "number" &&
      Number.isFinite(pgCompressor) &&
      pgCompressor > 0 &&
      pgCompressor <= 1
    ) {
      cfg.pressureGuard = { ...cfg.pressureGuard, maxCompressorRatio: pgCompressor };
    }
    const pgWindow = parsed["pressureGuard.activityWindowSec"];
    if (
      typeof pgWindow === "number" &&
      Number.isFinite(pgWindow) &&
      pgWindow >= 5 &&
      pgWindow <= 300
    ) {
      cfg.pressureGuard = { ...cfg.pressureGuard, activityWindowSec: Math.floor(pgWindow) };
    }
    const pgSwapIo = parsed["pressureGuard.maxSwapIoBytesPerSec"];
    if (typeof pgSwapIo === "number" && Number.isFinite(pgSwapIo) && pgSwapIo > 0) {
      cfg.pressureGuard = { ...cfg.pressureGuard, maxSwapIoBytesPerSec: pgSwapIo };
    }
    const pgPageout = parsed["pressureGuard.maxPageoutBytesPerSec"];
    if (typeof pgPageout === "number" && Number.isFinite(pgPageout) && pgPageout > 0) {
      cfg.pressureGuard = { ...cfg.pressureGuard, maxPageoutBytesPerSec: pgPageout };
    }
    const pgFreePct = parsed["pressureGuard.minMemoryFreePercent"];
    if (
      typeof pgFreePct === "number" &&
      Number.isFinite(pgFreePct) &&
      pgFreePct >= 0 &&
      pgFreePct <= 100
    ) {
      cfg.pressureGuard = { ...cfg.pressureGuard, minMemoryFreePercent: pgFreePct };
    }
    const pgPsi = parsed["pressureGuard.maxPsiMemoryAvg10"];
    if (typeof pgPsi === "number" && Number.isFinite(pgPsi) && pgPsi > 0 && pgPsi <= 100) {
      cfg.pressureGuard = { ...cfg.pressureGuard, maxPsiMemoryAvg10: pgPsi };
    }

    const tuneForScale = parsed["git.tuneForScale"];
    if (typeof tuneForScale === "boolean") cfg.git = { tuneForScale };

    const updatesCheck = parsed["updates.check"];
    if (typeof updatesCheck === "boolean") {
      cfg.updates = { ...cfg.updates, check: updatesCheck };
    }

    // [closeOut] section — wall-clock budget for one Move-to-done attempt
    // (#0573). Invalid/negative values are clamped back to the default with a
    // clear warning rather than failing config load: a typo in repoos.toml must
    // never make the whole server unbootable, and the safe behaviour (a real
    // ceiling) is the DEFAULT behaviour, so falling back to it is never worse
    // than today. `0` disables the ceiling on purpose.
    const closeOutTimeout = parsed["closeOut.timeoutMs"];
    if (closeOutTimeout !== undefined) {
      if (
        typeof closeOutTimeout === "number" &&
        Number.isFinite(closeOutTimeout) &&
        closeOutTimeout >= 0
      ) {
        cfg.closeOut = {
          ...cfg.closeOut,
          timeoutMs: Math.floor(closeOutTimeout),
          timeoutMsFromToml: true,
        };
      } else {
        console.warn(
          `[closeOut] timeoutMs must be a number of milliseconds >= 0 (0 disables the ceiling), ` +
            `got ${JSON.stringify(closeOutTimeout)} — using the default 360000 (6 minutes)`,
        );
      }
    }
    const closeOutCandidate = parsed["closeOut.candidate"];
    if (closeOutCandidate === "symlink-main" || closeOutCandidate === "own-install") {
      cfg.closeOut = {
        timeoutMs: cfg.closeOut?.timeoutMs ?? DEFAULT_CONFIG.closeOut!.timeoutMs,
        ...cfg.closeOut,
        candidate: closeOutCandidate,
      };
    } else if (closeOutCandidate !== undefined) {
      console.warn(
        `[closeOut] candidate must be "symlink-main" or "own-install", got ${JSON.stringify(closeOutCandidate)} — using symlink-main`,
      );
    }
    // [closeOut] gate (#0724) — how much of the merge gate a close-out re-runs.
    // An invalid value falls back to the scoped default with a warning rather
    // than failing config load, same rule as the other [closeOut] keys.
    const closeOutGate = parsed["closeOut.gate"];
    if (closeOutGate === "full" || closeOutGate === "scoped" || closeOutGate === "reuse") {
      cfg.closeOut = {
        timeoutMs: cfg.closeOut?.timeoutMs ?? DEFAULT_CONFIG.closeOut!.timeoutMs,
        ...cfg.closeOut,
        gate: closeOutGate,
      };
    } else if (closeOutGate !== undefined) {
      console.warn(
        `[closeOut] gate must be "full", "scoped" or "reuse", got ${JSON.stringify(closeOutGate)} — using scoped`,
      );
    }
    // [[budget.allowlist]] (#0764) — the agent-driver allowlist. Malformed rows
    // are dropped with a warning rather than failing config load (the safe
    // behaviour is the unrestricted default, so a typo never blocks the server).
    const projectAllowlist = hydrateAllowlistRuntime(
      root,
      agentModelAllowRows(parsed["budget.allowlist"]),
    );
    // budget.allowlistGroup (#1132) — a project can join a machine-local group.
    // The group file is the base; the project's own rows layer on top. A
    // missing group file is not an error (the project works alone until the
    // group is created); a corrupt one warns and falls back to the project
    // rows so a bad hand edit can never un-pause everything.
    const rawGroup = parsed["budget.allowlistGroup"];
    const groupName = normalizeAllowlistGroupName(rawGroup);
    if (!groupName && typeof rawGroup === "string" && rawGroup.trim()) {
      console.warn(
        `[repoos] budget.allowlistGroup ${JSON.stringify(rawGroup)} is not a valid group name — using this project's own allowlist only`,
      );
    }
    let budgetAllowlist = projectAllowlist;
    if (groupName) {
      const loaded = loadAllowlistGroup(groupName);
      if (loaded?.group) {
        budgetAllowlist = mergeAllowlistRows(loaded.group.allowlist, projectAllowlist);
      } else if (loaded?.invalid) {
        console.warn(
          `[repoos] allowlist group "${groupName}" could not be read — using this project's own [[budget.allowlist]] rows`,
        );
      }
    }
    if (budgetAllowlist.length || groupName) {
      cfg.budget = {
        allowlist: budgetAllowlist,
        ...(groupName ? { allowlistGroup: groupName } : {}),
      };
    }
    // [model_routing] (#0791) — adaptive agent/model routing. Default off; a
    // malformed value is dropped with a warning and never blocks server boot.
    const routingRaw: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (key.startsWith("model_routing.")) routingRaw[key.slice("model_routing.".length)] = value;
    }
    if (Object.keys(routingRaw).length) {
      const routing = parseModelRouting(routingRaw);
      for (const warning of routing.warnings) console.warn(`[repoos] ${warning}`);
      if (Object.keys(routing.config).length) cfg.modelRouting = routing.config;
    }
    const humanTaskMode = parsed["humanTaskCheck.mode"];
    const humanTaskKeywords = parsed["humanTaskCheck.keywords"];
    if (humanTaskMode !== undefined || humanTaskKeywords !== undefined) {
      cfg.humanTaskCheck = {
        mode:
          humanTaskMode === "keywords" || humanTaskMode === "model" || humanTaskMode === "both"
            ? humanTaskMode
            : "both",
        ...(Array.isArray(humanTaskKeywords)
          ? { keywords: humanTaskKeywords.filter((v): v is string => typeof v === "string") }
          : {}),
      };
    }
    const closeOutInstallCommand = parsed["closeOut.installCommand"];
    if (typeof closeOutInstallCommand === "string" && closeOutInstallCommand.trim()) {
      cfg.closeOut = {
        timeoutMs: cfg.closeOut?.timeoutMs ?? DEFAULT_CONFIG.closeOut!.timeoutMs,
        ...cfg.closeOut,
        installCommand: closeOutInstallCommand.trim(),
      };
    }
    const closeOutPostPublish = parsed["closeOut.postPublishCommand"];
    if (typeof closeOutPostPublish === "string" && closeOutPostPublish.trim()) {
      cfg.closeOut = {
        timeoutMs: cfg.closeOut?.timeoutMs ?? DEFAULT_CONFIG.closeOut!.timeoutMs,
        ...cfg.closeOut,
        postPublishCommand: closeOutPostPublish.trim(),
      };
    }

    const spendAlert = parsed["attention.spendAlertUsd"];
    const attention = { ...cfg.attention };
    if (spendAlert !== undefined) {
      if (typeof spendAlert === "number" && Number.isFinite(spendAlert) && spendAlert >= 0) {
        attention.spendAlertUsd = spendAlert;
      } else {
        console.warn(
          `[attention] spendAlertUsd must be a number >= 0 (0 disables the alert), ` +
            `got ${JSON.stringify(spendAlert)} — using 0 (off)`,
        );
      }
    }
    const slowRunMultiplier = parsed["attention.slowRunMultiplier"];
    if (slowRunMultiplier !== undefined) {
      if (
        typeof slowRunMultiplier === "number" &&
        Number.isFinite(slowRunMultiplier) &&
        slowRunMultiplier >= 0.1
      ) {
        attention.slowRunMultiplier = slowRunMultiplier;
      } else {
        console.warn(
          `[attention] slowRunMultiplier must be a number >= 0.1, ` +
            `got ${JSON.stringify(slowRunMultiplier)} — using ${DEFAULT_CONFIG.attention?.slowRunMultiplier ?? 1.5}`,
        );
      }
    }
    cfg.attention = attention;

    const driverExpected = parsed["driver.expected"];
    const driverThreshold = parsed["driver.noListenerThresholdMinutes"];
    if (driverExpected !== undefined || driverThreshold !== undefined) {
      const driver = { ...cfg.driver };
      if (driverExpected !== undefined) {
        if (typeof driverExpected === "boolean") driver.expected = driverExpected;
        else
          console.warn(
            `[driver] expected must be a boolean, got ${JSON.stringify(driverExpected)} — ignoring`,
          );
      }
      if (driverThreshold !== undefined) {
        if (
          typeof driverThreshold === "number" &&
          Number.isFinite(driverThreshold) &&
          driverThreshold >= 0
        ) {
          driver.noListenerThresholdMinutes = driverThreshold;
        } else {
          console.warn(
            `[driver] noListenerThresholdMinutes must be a number >= 0, got ${JSON.stringify(driverThreshold)} — using 30`,
          );
        }
      }
      cfg.driver = driver;
    }

    const approvalEnabled = parsed["approval.enabled"];
    const approvalAreas = normalizeStringList(parsed["approval.autoApprove.areas"]);
    const approvalTypes = normalizeStringList(parsed["approval.autoApprove.types"]);
    const approvalUiAreas = normalizeStringList(parsed["approval.autoApprove.uiAreas"]);
    const approvalMachinery = normalizeStringList(parsed["approval.autoApprove.machineryPaths"]);
    const approvalAllowP0 = parsed["approval.autoApprove.allowP0"];
    if (
      approvalEnabled !== undefined ||
      approvalAreas.length ||
      approvalTypes.length ||
      approvalUiAreas.length ||
      approvalMachinery.length ||
      approvalAllowP0 !== undefined
    ) {
      const approval: ApprovalConfig = {};
      if (typeof approvalEnabled === "boolean") approval.enabled = approvalEnabled;
      approval.autoApprove = {};
      if (approvalAreas.length) approval.autoApprove.areas = approvalAreas;
      if (approvalTypes.length) approval.autoApprove.types = approvalTypes;
      if (approvalUiAreas.length) approval.autoApprove.uiAreas = approvalUiAreas;
      if (approvalMachinery.length) approval.autoApprove.machineryPaths = approvalMachinery;
      if (typeof approvalAllowP0 === "boolean") approval.autoApprove.allowP0 = approvalAllowP0;
      cfg.approval = approval;
    }

    const automationPaused = parsed["automation.paused"];
    if (typeof automationPaused === "boolean") {
      const automation: AutomationConfig = { paused: automationPaused };
      cfg.automation = automation;
    }

    const uiVerifEnabled = parsed["uiVerification.enabled"];
    const uiVerifWidthsRaw = parsed["uiVerification.viewportWidths"];
    const uiVerifAutoRefresh = parsed["uiVerification.autoRefreshStaleOnce"];
    const uiVerifWidths = parsePositiveNumberList(uiVerifWidthsRaw);
    if (uiVerifEnabled !== undefined || uiVerifWidths.length || uiVerifAutoRefresh !== undefined) {
      const uiVerification: UiVerificationConfig = {};
      if (typeof uiVerifEnabled === "boolean") uiVerification.enabled = uiVerifEnabled;
      if (typeof uiVerifAutoRefresh === "boolean") {
        uiVerification.autoRefreshStaleOnce = uiVerifAutoRefresh;
      }
      const widths = uiVerifWidths.filter((n) => Number.isFinite(n) && n > 0);
      if (widths.length) uiVerification.viewportWidths = widths.map((n) => Math.floor(n));
      cfg.uiVerification = uiVerification;
    }

    // Mechanical review verification (#0714, narrowed by #0762): guard-test
    // check kill switch + configurable test-file globs.
    const rvGuardTestCheck = parsed["reviewVerification.guardTestCheck"];
    const rvTestGlobsRaw = parsed["reviewVerification.testGlobs"];
    const rvTestGlobs = Array.isArray(rvTestGlobsRaw)
      ? rvTestGlobsRaw
          .filter((v): v is string => typeof v === "string" && v.trim() !== "")
          .map((v) => v.trim())
      : [];
    if (rvGuardTestCheck !== undefined || rvTestGlobs.length) {
      const reviewVerification: ReviewVerificationConfig = {};
      if (typeof rvGuardTestCheck === "boolean") {
        reviewVerification.guardTestCheck = rvGuardTestCheck;
      }
      if (rvTestGlobs.length) reviewVerification.testGlobs = rvTestGlobs;
      cfg.reviewVerification = reviewVerification;
    }

    // Repeated review classes (#0872) and the review-pass timeout (#1019).
    // Accept a number or a numeric string from the Settings UI / hand-edited
    // TOML; ignore nonsense and keep the default.
    const reviewNumber = (raw: unknown): number | undefined =>
      typeof raw === "number"
        ? raw
        : typeof raw === "string" && /^\d+$/.test(raw.trim())
          ? Number(raw.trim())
          : undefined;
    const reviewHumanFlag = reviewNumber(parsed["review.humanFlagAfterPasses"]);
    const reviewFreeze = reviewNumber(parsed["review.freezeAfterPasses"]);
    const reviewTimeout = reviewNumber(parsed["review.timeoutMinutes"]);
    const failedReportRetries = reviewNumber(parsed["review.failedReportRetries"]);
    const review: ReviewConfig = { ...DEFAULT_CONFIG.review, ...cfg.review };
    let reviewConfigured = false;
    if (reviewHumanFlag !== undefined && Number.isFinite(reviewHumanFlag) && reviewHumanFlag >= 1) {
      review.humanFlagAfterPasses = Math.min(50, Math.floor(reviewHumanFlag));
      reviewConfigured = true;
    }
    if (reviewFreeze !== undefined && Number.isFinite(reviewFreeze) && reviewFreeze >= 1) {
      review.freezeAfterPasses = Math.min(50, Math.floor(reviewFreeze));
      reviewConfigured = true;
    }
    if (reviewTimeout !== undefined && Number.isFinite(reviewTimeout) && reviewTimeout >= 1) {
      review.timeoutMinutes = Math.min(240, Math.floor(reviewTimeout));
      reviewConfigured = true;
    }
    if (
      failedReportRetries !== undefined &&
      Number.isFinite(failedReportRetries) &&
      failedReportRetries >= 0
    ) {
      review.failedReportRetries = Math.min(5, Math.floor(failedReportRetries));
      reviewConfigured = true;
    }
    if (reviewConfigured) cfg.review = review;
  }

  // Model-provider API keys (0327): env-only, same rule as the [auth] secrets
  // above — they must never land in the git-tracked repoos.toml. Read after
  // the TOML block (env vars need no repoos.toml to exist), into the flat
  // `modelProviders` config section the model-providers route consumes.
  const modelProviders: ModelProviderKeysConfig = {};
  const openrouterApiKey = process.env.REPOOS_OPENROUTER_API_KEY;
  if (openrouterApiKey) modelProviders.openrouterApiKey = openrouterApiKey;
  const opencodeGoApiKey = process.env.REPOOS_OPENCODE_GO_API_KEY;
  if (opencodeGoApiKey) modelProviders.opencodeGoApiKey = opencodeGoApiKey;
  const deepinfraApiKey = process.env.REPOOS_DEEPINFRA_API_KEY;
  if (deepinfraApiKey) modelProviders.deepinfraApiKey = deepinfraApiKey;
  const typesafeApiKey = process.env.TYPESAFE_API_KEY;
  if (typesafeApiKey) modelProviders.typesafeApiKey = typesafeApiKey;
  const clefFlashApiKey = process.env.REPOOS_CLEF_FLASH_API_KEY;
  if (clefFlashApiKey) modelProviders.clefFlashApiKey = clefFlashApiKey;
  if (
    modelProviders.openrouterApiKey ||
    modelProviders.opencodeGoApiKey ||
    modelProviders.deepinfraApiKey ||
    modelProviders.typesafeApiKey ||
    modelProviders.clefFlashApiKey
  ) {
    cfg.modelProviders = modelProviders;
  }

  cfg.builtInAgents = loadBuiltInAgentsConfig(root, cfg.cacheDir);
  return cfg;
}

/**
 * Adopt a freshly loaded config in place (#0681). The holder object is mutated,
 * not replaced, so every manager that captured a reference to `repoos.config`
 * (notably `PreviewManager`) observes the change without re-wiring.
 *
 * `Object.assign` alone cannot REMOVE a key, and BOTH vocabulary sources can
 * vanish: clearing the declared areas list re-parses to `undefined`, and
 * deleting `[preview]` entirely omits `cfg.preview`. Reconcile those removable
 * keys explicitly, or the old values survive every reload until a restart — the
 * exact stale-preview failure #0681 reports.
 *
 * Shared by the Settings config routes (which call it after a PATCH) and the
 * server's on-disk `repoos.toml` watcher, so both paths reconcile identically.
 */
export function applyReloadedConfig(holder: { config: RepoOSConfig }, fresh: RepoOSConfig): void {
  Object.assign(holder.config, fresh);
  holder.config.areas = fresh.areas;
  holder.config.preview = fresh.preview;
}

/** Metadata describing a single config field for the Settings UI. */
export interface ConfigFieldMeta {
  key: string;
  label: string;
  type: "string" | "boolean" | "select" | "array" | "number";
  tier: "live" | "restart" | "guarded";
  /**
   * Which primary Settings section a field belongs to. Defaults to "general"
   * for non-guarded fields and "advanced" for guarded ones. "voice" carves out
   * a dedicated, always-visible "Voice transcription" section so the feature
   * is discoverable without opening Advanced.
   */
  group?: "general" | "voice";
  restartRequired: boolean;
  default: unknown;
  options?: { value: string; label: string }[];
  description: string;
  /** Minimum value for number fields */
  min?: number;
  /** Maximum value for number fields */
  max?: number;
  /** Step size for number fields; a non-integer step allows decimals. */
  step?: number;
}

/** Select fields whose dropdown/API representations persist as numeric config values. */
export const NUMERIC_SELECT_CONFIG_KEYS = [
  "maxActiveTasks",
  "maxParallelValidations",
  "maxConcurrentAgents",
  "remoteValidation.maxConcurrent",
  "worktreeWarnThreshold",
  "heavySlots",
  "vitest.maxWorkers",
  "localChecks.maxConcurrent",
  "playwright.workers",
  "playwright.maxConcurrent",
] as const;

export function getConfigSchema(): ConfigFieldMeta[] {
  return [
    {
      key: "tunnelEnabled",
      label: "Cloudflare Tunnel",
      type: "boolean",
      tier: "live",
      restartRequired: false,
      default: DEFAULT_CONFIG.tunnelEnabled,
      description: "Publish local apps securely through Cloudflare Tunnel + Access",
    },
    {
      key: "autoReload",
      label: "Automatic server reload",
      type: "boolean",
      tier: "restart",
      restartRequired: true,
      default: DEFAULT_CONFIG.autoReload,
      description:
        "Hand over to a new server process automatically when a newer build is available. After three failed handovers, restart the server manually.",
    },
    {
      key: "areas",
      label: "Areas",
      type: "array",
      tier: "live",
      restartRequired: false,
      default: [],
      description:
        "The task-area vocabulary the drawer's area picker offers — comma-separated, order " +
        "matters. Empty means free text only; preview-target areas are offered automatically " +
        "without being declared here.",
    },
    {
      key: "release.email.enabled",
      label: "Release emails",
      type: "boolean",
      tier: "live",
      restartRequired: false,
      default: false,
      description:
        "Email the team when a release goes out, with the release notes and known issues. Needs [release] enabled and an email provider ([auth.emailProvider]).",
    },
    {
      key: "release.email.to",
      label: "Release email recipients",
      type: "array",
      tier: "live",
      restartRequired: false,
      default: [],
      description: "Addresses that receive each release email, one message per address.",
    },
    {
      key: "release.email.when",
      label: "Send release email",
      type: "select",
      tier: "live",
      restartRequired: false,
      default: "published",
      options: [
        { value: "published", label: "When published" },
        { value: "tagged", label: "When tagged" },
      ],
      description:
        "Published waits until GitHub serves the release with its assets, so the email never links to a download that is not there yet. Tagged sends as soon as the tag is pushed.",
    },
    {
      key: "release.email.includePrereleases",
      label: "Email prereleases",
      type: "boolean",
      tier: "live",
      restartRequired: false,
      default: false,
      description: "Also email beta, canary and rc releases. Off by default.",
    },
    {
      key: "release.notesWhenReady",
      label: "When AI release notes are ready",
      type: "select",
      tier: "live",
      restartRequired: false,
      default: "notify",
      options: [
        { value: "publish", label: "Publish the release automatically" },
        { value: "notify", label: "Notify me to review and publish" },
      ],
      description:
        "The default answer in the Generate notes dialog. Publish waits for the draft, then cuts the release through the same checks as the Publish button; a blocker cancels it and tells you why. Notify leaves the notes in the panel and sends you a notification. The release panel saves your choice here.",
    },
    {
      key: "stories.enabled",
      label: "Stories",
      type: "boolean",
      tier: "live",
      restartRequired: false,
      default: true,
      description:
        "Show the Stories page and group tasks into cross-area delivery slices (on by default)",
    },
    {
      key: "stories.excerptBytes",
      label: "Story context excerpt size",
      type: "number",
      tier: "guarded",
      restartRequired: false,
      default: 4096,
      group: "general",
      description:
        "How many bytes of a story's definition the engineer and reviewer prompts include " +
        "as shared background, before pointing the agent at the story file to read the rest. " +
        "Clamped to 512–65536; a task with no story (or a tag with no definition file) gets " +
        "no story context block.",
    },
    {
      key: "storage.provider",
      label: "Attachment storage",
      type: "select",
      tier: "restart",
      restartRequired: true,
      default: DEFAULT_STORAGE_PROVIDER_ID,
      options: [
        { value: "local", label: "Local filesystem" },
        { value: "neon", label: "Neon Object Storage" },
      ],
      description:
        "Where attachment files (task and input screenshots) are stored. Local filesystem keeps " +
        "them in gitignored .attachments/ folders on this machine and is the default; Neon Object " +
        "Storage is opt-in and needs credentials before it can be used. Switching providers " +
        "requires a server restart.",
    },
    {
      key: "ntfyEnabled",
      label: "ntfy notifications",
      type: "boolean",
      tier: "live",
      restartRequired: false,
      default: DEFAULT_CONFIG.ntfyEnabled,
      description: "Send push notifications on task lifecycle events",
    },
    {
      key: "ntfyTopic",
      label: "ntfy topic",
      type: "string",
      tier: "live",
      restartRequired: false,
      default: DEFAULT_CONFIG.ntfyTopic,
      description: "The ntfy topic RepoOS publishes events to (e.g. repoos_myproject)",
    },
    {
      key: "ntfyBaseUrl",
      label: "ntfy base URL",
      type: "string",
      tier: "guarded",
      restartRequired: false,
      default: DEFAULT_CONFIG.ntfyBaseUrl,
      description: "Self-hosted ntfy server base URL (NTFY_BASE_URL env var overrides)",
    },
    {
      key: "telegram.enabled",
      label: "Telegram bot",
      type: "boolean",
      tier: "live",
      restartRequired: false,
      default: DEFAULT_CONFIG.telegram?.enabled ?? false,
      description:
        "Enable the Telegram integration. The bot itself is connected through the admin API " +
        "(Bring Your Own Bot Token, or managed provisioning) — the token never lives here and " +
        "never reaches the browser. See user-docs/telegram.md.",
    },
    {
      key: "defaultStatus",
      label: "Default status",
      type: "select",
      tier: "restart",
      restartRequired: true,
      default: DEFAULT_CONFIG.defaultStatus,
      options: STATUSES.map((s) => ({ value: s, label: s.charAt(0).toUpperCase() + s.slice(1) })),
      description: "Status assigned to new tasks",
    },
    {
      key: "defaultTaskMode",
      label: "New-task mode",
      type: "select",
      tier: "live",
      restartRequired: false,
      default: DEFAULT_CONFIG.defaultTaskMode,
      options: [
        { value: "freeform", label: "Freeform (AI writes the task)" },
        { value: "manual", label: "Manual form" },
      ],
      description: "Which flow the New task drawer opens with",
    },
    {
      key: "activityAnimationEnabled",
      label: "Activity animation",
      type: "boolean",
      tier: "live",
      restartRequired: false,
      default: DEFAULT_CONFIG.activityAnimationEnabled,
      description: "Show motion beside live agent work; off keeps a plain colored status dot.",
    },
    {
      key: "activityAnimationStyle",
      label: "Animation style",
      type: "select",
      tier: "live",
      restartRequired: false,
      default: DEFAULT_CONFIG.activityAnimationStyle,
      options: ACTIVITY_ANIMATION_STYLES.map((value) => ({
        value,
        label: ACTIVITY_ANIMATION_STYLE_LABELS[value],
      })),
      description: "Compact motion style; Three dots keeps the legacy pulsing row.",
    },
    {
      key: "activityAnimationSize",
      label: "Animation size",
      type: "select",
      tier: "live",
      restartRequired: false,
      default: DEFAULT_CONFIG.activityAnimationSize,
      options: ACTIVITY_ANIMATION_SIZES.map((value) => ({
        value,
        label: ACTIVITY_ANIMATION_SIZE_LABELS[value],
      })),
      description: "Fixed pixel width on task cards, Pipeline, Dev and the preview below.",
    },
    {
      key: "activityAnimationConcurrency",
      label: "Animated indicators at once",
      type: "number",
      tier: "live",
      restartRequired: false,
      default: DEFAULT_CONFIG.activityAnimationConcurrency,
      min: 0,
      max: 24,
      step: 1,
      description:
        "Cap on simultaneously animated indicators that are on screen; off-screen cards do not count.",
    },
    {
      key: "defaultAssignee",
      label: "Default assignee",
      type: "select",
      tier: "restart",
      restartRequired: true,
      default: DEFAULT_CONFIG.defaultAssignee,
      options: [
        { value: "unassigned", label: "Unassigned" },
        { value: "ai", label: "AI agent" },
        { value: "human", label: "Human" },
      ],
      description: "Default assignee for new tasks",
    },
    {
      key: "strictBuild",
      label: "Strict build check",
      type: "boolean",
      tier: "restart",
      restartRequired: true,
      default: false,
      description: "Exit with error on stale build instead of warning",
    },
    {
      key: "workDir",
      label: "Work directory",
      type: "string",
      tier: "guarded",
      restartRequired: true,
      default: DEFAULT_CONFIG.workDir,
      description: "Directory holding task files (relative to repo root)",
    },
    {
      key: "docsDir",
      label: "Docs directory",
      type: "string",
      tier: "guarded",
      restartRequired: true,
      default: DEFAULT_CONFIG.docsDir,
      description: "Directory holding context docs (relative to repo root)",
    },
    {
      key: "skillsDir",
      label: "Skills directory",
      type: "string",
      tier: "guarded",
      restartRequired: true,
      default: DEFAULT_CONFIG.skillsDir,
      description: "Directory holding skills (relative to repo root)",
    },
    {
      key: "storiesDir",
      label: "Stories directory",
      type: "string",
      tier: "guarded",
      restartRequired: true,
      default: DEFAULT_CONFIG.storiesDir,
      description: "Directory holding story definitions (relative to repo root)",
    },
    {
      key: "inputsDir",
      label: "Inputs directory",
      type: "string",
      tier: "guarded",
      restartRequired: true,
      default: DEFAULT_CONFIG.inputsDir,
      description: "Directory holding human-submitted inputs (relative to repo root)",
    },
    {
      key: "schedulesDir",
      label: "Schedules directory",
      type: "string",
      tier: "guarded",
      restartRequired: true,
      default: DEFAULT_CONFIG.schedulesDir,
      description: "Directory holding scheduled task definitions (relative to repo root)",
    },
    {
      key: "remindersDir",
      label: "Reminders directory",
      type: "string",
      tier: "guarded",
      restartRequired: true,
      default: DEFAULT_CONFIG.remindersDir,
      description: "Directory holding reminder notes (relative to repo root)",
    },
    {
      key: "updates.check",
      label: "Release update notices",
      type: "boolean",
      tier: "live",
      restartRequired: false,
      default: DEFAULT_CONFIG.updates?.check ?? true,
      description:
        "Check GitHub for newer RepoOS releases and show a passive CLI notice and dashboard " +
        "banner when one is available. Off in CI and non-interactive runs automatically; " +
        "also disable with REPOOS_NO_UPDATE_CHECK=1.",
    },
    {
      key: "scheduledTasks.enabled",
      label: "Scheduled task automation",
      type: "boolean",
      tier: "live",
      restartRequired: false,
      default: DEFAULT_CONFIG.scheduledTasks?.enabled ?? false,
      description:
        "When on, the control-plane server creates tasks from enabled schedules on a cadence. " +
        "Off by default — previews and task worktrees never run schedules.",
    },
    {
      key: "taskExtensions",
      label: "Task extensions",
      type: "array",
      tier: "guarded",
      restartRequired: true,
      default: DEFAULT_CONFIG.taskExtensions,
      description: "File extensions treated as tasks (comma-separated)",
    },
    {
      key: "cacheDir",
      label: "Cache directory",
      type: "string",
      tier: "guarded",
      restartRequired: true,
      default: DEFAULT_CONFIG.cacheDir,
      description: "Directory for derived index cache (relative to repo root)",
    },
    {
      key: "autoEngineeringMode",
      label: "Auto-engineering mode",
      type: "boolean",
      tier: "live",
      restartRequired: false,
      default: DEFAULT_CONFIG.autoEngineeringMode,
      description: "Automatically select and start ready tasks up to the maximum",
    },
    {
      key: "autoEngineering.pmVeto",
      label: "PM veto for parallel conflicts",
      type: "boolean",
      tier: "live",
      restartRequired: false,
      default: DEFAULT_CONFIG.autoEngineering?.pmVeto ?? false,
      description:
        "Off by default: the picker is fully deterministic (priority, then the most " +
        "downstream work unblocked, then creation order). When on, a PM pass runs only when " +
        "there are more eligible tasks than open slots AND two candidates would collide " +
        "(same area or a declared shared path). It may only reorder or defer — never invent " +
        "work — and its rationale is recorded with the decision.",
    },
    {
      key: "watchdog.phantomDetectMs",
      label: "Phantom runner detect window",
      type: "number",
      tier: "live",
      restartRequired: false,
      group: "general",
      min: 15000,
      step: 1000,
      default: 180000,
      description:
        "How long a runner entry may have no live engineer process and no live child " +
        "before RepoOS clears it and restarts the same agent. " +
        "A running check, test, or remote-validation wait is never treated as gone. " +
        "Minimum 15 seconds. Automatic restarts are limited to 3 per task per hour.",
    },
    {
      key: "watchdog.activeWithoutEngineerRecoverMs",
      label: "Active without engineer recovery window",
      type: "number",
      tier: "live",
      restartRequired: false,
      group: "general",
      min: MIN_ACTIVE_WITHOUT_ENGINEER_RECOVER_MS,
      step: 60_000,
      default: DEFAULT_ACTIVE_WITHOUT_ENGINEER_RECOVER_MS,
      description:
        "How long an active task may have no live engineer (milliseconds) before RepoOS " +
        "automatically restarts it on the next allowlisted, non-paused agent pair. " +
        "Held and human-assigned tasks are never restarted. Default 600000 (10 minutes); " +
        "minimum 60000 (1 minute). When recovery fails, the task is flagged for a human " +
        "and a notice is recorded.",
    },
    {
      key: "watchdog.queuedMessageRecoverMs",
      label: "Queued message recovery age",
      type: "number",
      tier: "live",
      restartRequired: false,
      default: DEFAULT_CONFIG.watchdog!.queuedMessageRecoverMs!,
      min: 60000,
      step: 60000,
      description:
        "Minutes a queued engineer message may wait before RepoOS recovers delivery: it ends a live silent turn or restarts a missing engineer in the same worktree. Held, paused and human-assigned tasks are skipped. Default 3 minutes.",
    },
    {
      key: "watchdog.engineerCrashFailoverThreshold",
      label: "Engineer crashes before failover",
      type: "number",
      tier: "live",
      restartRequired: false,
      group: "general",
      min: 1,
      step: 1,
      default: DEFAULT_ENGINEER_CRASH_FAILOVER_THRESHOLD,
      description:
        "How many crashes or usage/auth failures for the same agent+model inside the " +
        "failover window before RepoOS switches the task to the next unpaused budget " +
        "allowlist pair. A crash alone never requests a handoff: below this threshold " +
        "the engineer is resumed. A human-set task override is never replaced; that " +
        "case is surfaced for a human instead.",
    },
    {
      key: "watchdog.autoPauseOnUsageLimit",
      label: "Pause models on usage limits",
      type: "boolean",
      tier: "live",
      restartRequired: false,
      group: "general",
      default: true,
      description:
        "When an agent reports an explicit quota or HTTP 429 usage-limit error, pause that agent+model and let active work fail over. A pause is not probed until its reset time. After that, a low-token probe backs off (from 10 minutes, doubling up to 6 hours) and a still-limited reply extends the pause. A pause with no date stays until you resume it.",
    },
    {
      key: "watchdog.engineerCrashFailoverWindowMs",
      label: "Engineer crash failover window",
      type: "number",
      tier: "live",
      restartRequired: false,
      group: "general",
      min: MIN_ENGINEER_CRASH_FAILOVER_WINDOW_MS,
      step: 60000,
      default: DEFAULT_ENGINEER_CRASH_FAILOVER_WINDOW_MS,
      description:
        "How far back RepoOS counts engineer crashes for the failover " +
        "threshold. Default 30 minutes; minimum 1 minute. A clean " +
        "turn clears the count, so an occasional crash over days does not trigger a switch.",
    },
    {
      key: "ctoSkipHealthy",
      label: "Skip the CTO on a healthy board",
      type: "boolean",
      tier: "live",
      restartRequired: false,
      default: DEFAULT_CONFIG.ctoSkipHealthy,
      description:
        "Don't call the CTO model on a monitor tick when no task is stuck, the build is fresh " +
        "and the process check is normal — including when the board is idle (nothing in active or " +
        "review needs attention) and the structural digest has not changed since the last pass (#0649, #0989). " +
        "Disable to run a full CTO pass on every tick.",
    },
    {
      key: "cto.actions",
      label: "CTO safe actions",
      type: "array",
      tier: "live",
      restartRequired: false,
      default: [],
      description: ctoActionsSchemaDescription(),
    },
    {
      key: "cto.nudgeIdleMs",
      label: "Idle nudge threshold",
      type: "number",
      tier: "live",
      restartRequired: false,
      group: "general",
      min: MIN_CTO_NUDGE_IDLE_MS,
      step: 60_000,
      default: DEFAULT_CTO_NUDGE_IDLE_MS,
      description:
        "How long an active engineer may go without worktree activity before " +
        "the CTO sends one completion reminder. The nudge is held while a check, test, " +
        "remote validation, review or handoff gate is running, a message is queued, or the " +
        "machine is under memory pressure. Default 5 minutes; minimum 30 seconds. " +
        "Invalid values fall back to the default.",
    },
    {
      key: "cto.nudgeCooldownMs",
      label: "Idle nudge cooldown",
      type: "number",
      tier: "live",
      restartRequired: false,
      group: "general",
      min: MIN_CTO_NUDGE_COOLDOWN_MS,
      step: 60_000,
      default: DEFAULT_CTO_NUDGE_COOLDOWN_MS,
      description:
        "How long the CTO waits before nudging the same task again after a " +
        "completion reminder, and after recording a held-nudge reason. Default 60 minutes; " +
        "minimum 1 minute. Invalid values fall back to the default.",
    },
    {
      key: "skillSuggestions",
      label: "Auto-suggest skills from completed sessions",
      type: "boolean",
      tier: "live",
      restartRequired: false,
      default: DEFAULT_CONFIG.skillSuggestions,
      description:
        "Off by default. When on, a task's session is analysed only after the task reaches " +
        "'done' — never at review. A suggestion is created only for a high-bar reusable " +
        "procedure (stable, repeatable on future tasks, with real decisions) corroborated by " +
        "at least two independent completed sessions. One-off fixes, task checklists, test " +
        "ideas, local conventions, review feedback, and failed/unverified work are rejected. " +
        "The first candidate is kept internally until corroborated; a single session never " +
        "creates a suggestion, and nothing goes live as a skill until you approve it.",
    },
    {
      key: "maxActiveTasks",
      label: "Maximum active tasks",
      type: "select",
      tier: "live",
      restartRequired: false,
      default: DEFAULT_CONFIG.maxActiveTasks,
      options: Array.from({ length: 20 }, (_, i) => {
        const val = i + 1;
        return { value: String(val), label: String(val) };
      }),
      description:
        "Maximum number of simultaneously active tasks when auto-engineering mode is enabled (1-20)",
    },
    {
      key: "maxParallelValidations",
      label: "Parallel close-out validations",
      type: "select",
      tier: "live",
      restartRequired: false,
      default: String(DEFAULT_CONFIG.maxParallelValidations),
      options: Array.from({ length: 8 }, (_, i) => ({
        value: String(i + 1),
        label: String(i + 1),
      })),
      description:
        "How many queued close-outs may validate (build and check) at once, across runner hosts. Publishing to main stays serial in queue order, and a job whose base moved is re-validated before it publishes. Default 2; 1 restores one-at-a-time close-outs. Extra runs wait while the memory pressure guard is holding new work.",
    },
    {
      key: "worktreeWarnThreshold",
      label: "Worktree warning threshold",
      type: "select",
      tier: "live",
      restartRequired: false,
      default: DEFAULT_CONFIG.worktreeWarnThreshold,
      options: [
        { value: "0", label: "Off" },
        ...[10, 15, 20, 25, 30, 40, 50].map((v) => ({ value: String(v), label: String(v) })),
      ],
      description:
        "Advisory ceiling on registered git worktrees. Above it, the Control page's Codebase card turns amber and the server logs a `repoos gc` reminder. Never blocks a task.",
    },
    {
      key: "board.doneCollapsedByDefault",
      label: "Start Done collapsed",
      type: "boolean",
      tier: "live",
      restartRequired: false,
      default: true,
      description: "Collapse Done for browsers without a saved board preference.",
    },
    {
      key: "board.agentPopoverCloseSeconds",
      label: "Agent popover auto-close",
      type: "number",
      tier: "live",
      restartRequired: false,
      default: DEFAULT_CONFIG.board?.agentPopoverCloseSeconds ?? 15,
      description:
        "Seconds before the task-card agent popover fades closed. Any hover, focus, or click inside starts the timer again. Set 0 to leave it open until you click away.",
    },
    {
      key: "board.emptyColumnText",
      label: "Empty column text",
      type: "string",
      tier: "live",
      restartRequired: false,
      default: "",
      description:
        "Use this text for every empty Work Queue column. Leave blank to use each column's default.",
    },
    {
      key: "attention.spendAlertUsd",
      label: "Spend alert threshold (USD)",
      type: "number",
      tier: "live",
      restartRequired: false,
      default: DEFAULT_CONFIG.attention?.spendAlertUsd ?? 0,
      description:
        "Show a notice in the bell when provider-reported board spend reaches this total. " +
        "0 disables the alert. Estimates and unknown costs are never counted toward the total.",
    },
    {
      key: "attention.slowRunMultiplier",
      label: "Flag slow checks above (× median)",
      type: "number",
      tier: "live",
      restartRequired: false,
      default: DEFAULT_CONFIG.attention?.slowRunMultiplier ?? 1.5,
      min: 0.1,
      step: 0.1,
      description:
        "While a check, handoff gate, close-out stage or bundle upload is running, " +
        "flag it in the bell when its elapsed time exceeds this multiple of the median " +
        "of recent passing runs of the same kind (at least 5 samples). Default 1.5.",
    },
    {
      key: "driver.expected",
      label: "Expect a board driver",
      type: "boolean",
      tier: "live",
      restartRequired: false,
      default: DEFAULT_CONFIG.driver?.expected ?? false,
      description:
        "When on, RepoOS warns if driver-needed work (a landable review, needs-input task, " +
        "or failed close-out) waits longer than the threshold below with nobody registered " +
        "via `repoos watch --needs-driver` or `repoos driver register`. Off by default.",
    },
    {
      key: "driver.noListenerThresholdMinutes",
      label: "No-driver warning after (minutes)",
      type: "number",
      tier: "live",
      restartRequired: false,
      default: DEFAULT_CONFIG.driver?.noListenerThresholdMinutes ?? 30,
      min: 0,
      step: 1,
      description:
        "How long driver-needed work may wait with no registered listener before the " +
        "no-driver notice appears. Only applies when Expect a board driver is on.",
    },
    {
      key: "git.tuneForScale",
      label: "Git status acceleration",
      type: "boolean",
      tier: "restart",
      restartRequired: true,
      default: DEFAULT_CONFIG.git?.tuneForScale ?? false,
      description:
        "Enable Git's fsmonitor daemon and untracked cache for faster status scans. Each active checkout can start a daemon and add file-watcher load; leave this off on projects with many worktrees.",
    },
    {
      key: "closeOut.timeoutMs",
      label: "Close-out timeout",
      type: "select",
      tier: "live",
      restartRequired: false,
      default: DEFAULT_CONFIG.closeOut?.timeoutMs ?? 360_000,
      options: [
        { value: "0", label: "Off (no limit)" },
        { value: "180000", label: "3 min" },
        { value: "360000", label: "6 min (default)" },
        { value: "600000", label: "10 min" },
        { value: "900000", label: "15 min" },
        { value: "1800000", label: "30 min" },
        { value: "3600000", label: "60 min" },
      ],
      description:
        "Budget for one close-out (Move to done) attempt — monotonic elapsed time from when the " +
        "job leaves the queue (system sleep does not count, #0679). When unset in repoos.toml, " +
        "defaults to max(10 min, 3× the last successful merge-gate duration). 0 disables the " +
        "ceiling. Retries and remote validation share the same budget.",
    },
    {
      key: "closeOut.gate",
      label: "Close-out gate scope",
      type: "select",
      tier: "live",
      restartRequired: false,
      default: "scoped",
      options: [
        { value: "scoped", label: "Scoped to what changed (default)" },
        { value: "reuse", label: "Reuse handoff result (only when tree is identical)" },
        { value: "full", label: "Always run the full suite" },
      ],
      description:
        "Scoped close-out runs changed-path tests plus always-run safety suites against the " +
        "merged candidate's base with current main. Reuse can skip tests when the handoff tree " +
        "is identical. Full runs every test. Releases and [check] fullSuitePaths always run every test.",
    },
    {
      key: "closeOut.candidate",
      label: "Close-out candidate dependencies",
      type: "select",
      tier: "live",
      restartRequired: false,
      default: "symlink-main",
      options: [
        { value: "symlink-main", label: "Symlink main's node_modules (default)" },
        { value: "own-install", label: "Own install in each candidate" },
      ],
      description:
        "How Move-to-done prepares dependencies in the throwaway candidate worktree. " +
        "Symlinking is fast but can fail for monorepos (stale main install, Vite path guards). " +
        "Own install runs a frozen install in the candidate — slower, more reliable for workspaces.",
    },
    {
      key: "closeOut.installCommand",
      label: "Close-out install command",
      type: "string",
      tier: "live",
      restartRequired: false,
      default: "",
      description:
        "Optional shell command to install dependencies for close-out candidates (and to refresh " +
        "main after a lockfile-changing merge when no post-publish command is set). Leave empty " +
        "to infer from bun.lock / package-lock.json / etc.",
    },
    {
      key: "closeOut.postPublishCommand",
      label: "Post-merge install command",
      type: "string",
      tier: "live",
      restartRequired: false,
      default: "",
      description:
        "Optional shell command run in the primary checkout after a merge that changed package " +
        "inputs. Replaces the automatic lockfile install so Python venvs, Cargo, etc. can refresh " +
        "main. Leave empty to use the install command or lockfile inference.",
    },
    {
      key: "approval.enabled",
      label: "Auto-approve clean reviews",
      type: "boolean",
      tier: "live",
      restartRequired: false,
      default: false,
      description:
        "When enabled, tasks in review that match configured areas or types, pass the handoff gate, " +
        "and receive a clean reviewer verdict can Move to done automatically. Every auto-approval is " +
        "recorded in the task activity log. UI areas stay human unless handoff screenshots succeeded. " +
        "Tag a task `human-only` to opt out. You must set at least one area or type list below — both empty never matches.",
    },
    {
      key: "approval.autoApprove.areas",
      label: "Auto-approve areas",
      type: "array",
      tier: "live",
      restartRequired: false,
      default: [],
      description:
        "Task area values eligible for policy auto-approval (any match). Leave empty to match by type only.",
    },
    {
      key: "approval.autoApprove.types",
      label: "Auto-approve types",
      type: "array",
      tier: "live",
      restartRequired: false,
      default: [],
      description:
        "Task types eligible for policy auto-approval (any match). Leave empty to match by area only.",
    },
    {
      key: "approval.autoApprove.machineryPaths",
      label: "Auto-approve blocked paths",
      type: "array",
      tier: "live",
      restartRequired: false,
      default: [],
      description:
        "Repo-relative path prefixes that always keep a task on the human path, whatever its area or " +
        "type. Leave empty for the built-in conservative list (src/server/, src/core/, src/cli/, " +
        "src/commands/, .githooks/, repoos.toml, AGENTS.md, docs/adr/). Changing the server, the policy " +
        "config or the architecture records is never routine.",
    },
    {
      key: "approval.autoApprove.allowP0",
      label: "Auto-approve p0 tasks",
      type: "boolean",
      tier: "live",
      restartRequired: false,
      default: false,
      description:
        "Off by default: a p0 task always waits for a human, no matter which area or type rule it " +
        "matches. Turn on only if you want p0 work to be eligible for policy auto-approval.",
    },
    {
      key: "automation.paused",
      label: "Pause all automatic actions",
      type: "boolean",
      tier: "live",
      restartRequired: false,
      default: false,
      description:
        "Master kill switch. When on, nothing runs automatically: no policy auto-approval, no CTO " +
        "safe actions, no idle-engineer nudge. Your configured policy and allowlist are kept, so you " +
        "can turn it back off and resume. Honours a human's explicit action still.",
    },
    {
      key: "uiVerification.enabled",
      label: "UI handoff verification",
      type: "boolean",
      tier: "live",
      restartRequired: false,
      default: true,
      description:
        "When enabled, tasks with a shot capture plan run browser checks at handoff (console errors, " +
        "failed same-origin requests, horizontal overflow) before review. Playwright missing skips with a note.",
    },
    {
      key: "uiVerification.autoRefreshStaleOnce",
      label: "Auto-refresh stale review evidence once",
      type: "boolean",
      tier: "live",
      restartRequired: false,
      default: true,
      description:
        "When a review explicitly reports that stale UI evidence is its only blocker, refresh captures at the current HEAD and run one new review automatically.",
    },
    {
      key: "uiVerification.viewportWidths",
      label: "UI verification viewport widths",
      type: "array",
      tier: "live",
      restartRequired: false,
      default: [1024, 375],
      description:
        "Pixel widths used for overflow checks during handoff UI verification (desktop and mobile by default).",
    },
    {
      key: "reviewVerification.guardTestCheck",
      label: "Guard negative-test review check",
      type: "boolean",
      tier: "live",
      restartRequired: false,
      default: true,
      description:
        "Block a clean good-to-go review when a check guard a project declares was changed without a test proving " +
        "bad input is rejected. Only ever fires for guards a project actually declares in [[check.steps]]; turn it " +
        "off to silence it entirely (e.g. when guard tests live outside the matched test files).",
    },
    {
      key: "reviewVerification.testGlobs",
      label: "Guard test-file globs",
      type: "array",
      tier: "live",
      restartRequired: false,
      default: ["**/*.test.ts", "**/*.test.tsx", "**/*.test.js", "**/*.test.mjs"],
      description:
        "Globs identifying the test files counted as negative-test evidence for the guard review check. Set these " +
        "for a Swift, Python, Go or other non-JS project (e.g. **/*Tests.swift, **/test_*.py, **/*_test.go).",
    },
    {
      key: "review.humanFlagAfterPasses",
      label: "Flag repeated review classes after",
      type: "number",
      tier: "live",
      restartRequired: false,
      default: DEFAULT_CONFIG.review!.humanFlagAfterPasses!,
      description:
        "Completed review passes on one task before the next report opens with a summary of the repeated " +
        "bug classes earlier passes kept finding and the task is flagged for a human. Default 5. The flag is " +
        "separate from the auto-bounce review-rounds-exhausted backstop.",
    },
    {
      key: "review.freezeAfterPasses",
      label: "Freeze the blocking bar after",
      type: "number",
      tier: "live",
      restartRequired: false,
      default: DEFAULT_CONFIG.review!.freezeAfterPasses!,
      description:
        "Completed review passes on one task before the blocking bar freezes. From the next pass on, only real " +
        "defects, regressions and landing blockers can block; further edge cases and hardening ideas become " +
        "non-blocking suggestions. Default 4. P3 tasks and Easter eggs bundles use the lighter bar from pass 1.",
    },
    {
      key: "review.timeoutMinutes",
      label: "Review timeout",
      type: "number",
      tier: "live",
      restartRequired: false,
      default: DEFAULT_CONFIG.review!.timeoutMinutes!,
      min: 1,
      step: 1,
      description:
        "Minutes one review pass may run before it is stopped. Default 15, maximum 240. Raise it for a " +
        "large diff on a slow model. A pass cut off by this limit is reported as a timeout, retried once " +
        "automatically, and only then flagged for a human.",
    },
    {
      key: "review.failedReportRetries",
      label: "Retry failed reviews",
      type: "number",
      tier: "live",
      restartRequired: false,
      default: DEFAULT_CONFIG.review!.failedReportRetries!,
      min: 0,
      max: 5,
      step: 1,
      description:
        "Automatic retries when the reviewer exits without a usable report. After the limit, the task needs human input. Default 2.",
    },
    {
      key: "maxConcurrentAgents",
      label: "Maximum concurrent agent processes",
      type: "select",
      tier: "live",
      restartRequired: false,
      default: defaultMaxConcurrentAgents(),
      options: Array.from({ length: 16 }, (_, i) => {
        const val = i + 1;
        return { value: String(val), label: String(val) };
      }),
      description:
        `How many agent CLI processes (start/send/chat) may run at once; extras queue. ` +
        `Default (${defaultMaxConcurrentAgents()}) is computed from this machine's CPU count.`,
    },
    {
      key: "heavySlots",
      label: "Heavy slots",
      type: "select",
      tier: "live",
      restartRequired: false,
      default: "2",
      options: Array.from({ length: 8 }, (_, i) => ({
        value: String(i + 1),
        label: String(i + 1),
      })),
      description:
        "Host-wide budget shared by engineer builds, tests and local checks in every checkout on this machine. Extra heavy jobs queue. Default 2, so several engineers share two build/test stacks.",
    },
    {
      key: "vitest.maxWorkers",
      label: "Vitest workers per engineer run",
      type: "select",
      tier: "live",
      restartRequired: false,
      default: "2",
      options: Array.from({ length: 16 }, (_, i) => ({
        value: String(i + 1),
        label: String(i + 1),
      })),
      description:
        "Vitest worker cap for engineer-launched runs. Exports VITEST_MAX_WORKERS and REPOOS_TEST_WORKERS, and applies --maxWorkers to direct and Bun package invocations. Default 2.",
    },
    {
      key: "localChecks.maxConcurrent",
      label: "Local check concurrency",
      type: "select",
      tier: "live",
      restartRequired: false,
      default: "2",
      options: Array.from({ length: 8 }, (_, i) => ({
        value: String(i + 1),
        label: String(i + 1),
      })),
      description:
        "How many local `repoos check` runs may execute at once on this machine. Extra runs wait with a visible queue position. When Heavy slots is set, that budget is the shared pool. Default 2.",
    },
    {
      key: "playwright.workers",
      label: "Playwright workers per engineer run",
      type: "select",
      tier: "live",
      restartRequired: false,
      default: "2",
      options: Array.from({ length: 8 }, (_, i) => ({
        value: String(i + 1),
        label: String(i + 1),
      })),
      description:
        "Playwright worker cap for a run an engineer launches. The PATH shim applies --workers to playwright test and exports PLAYWRIGHT_WORKERS. Default 2; separate from browser-session concurrency.",
    },
    {
      key: "playwright.maxConcurrent",
      label: "Playwright concurrency",
      type: "select",
      tier: "live",
      restartRequired: false,
      default: "1",
      options: Array.from({ length: 4 }, (_, i) => ({
        value: String(i + 1),
        label: String(i + 1),
      })),
      description:
        "Shared limit for UI smoke, contrast audit, shot capture, and UI verification. Default 1 — extra browser work queues instead of spawning dozens of WebKit processes.",
    },
    {
      key: "pressureGuard.enabled",
      label: "Pressure guard",
      type: "boolean",
      tier: "live",
      restartRequired: false,
      default: true,
      description:
        "When paging, reclaimable memory, compressor size, load or idle CPU crosses a limit, delay new local checks, browser steps and engineer starts until the machine has headroom.",
    },
    {
      key: "pressureGuard.maxLoadPerCpu",
      label: "Pressure guard: max load per CPU",
      type: "number",
      tier: "live",
      restartRequired: false,
      default: 3,
      description:
        "Block new work when the 1-minute load average per CPU exceeds this value, whether or not memory stats are available. Default 3.",
    },
    {
      key: "pressureGuard.minAvailableMemRatio",
      label: "Pressure guard: minimum available memory",
      type: "number",
      tier: "live",
      restartRequired: false,
      default: 0.08,
      min: 0,
      max: 1,
      step: 0.01,
      description:
        "Block new checks, browser steps and engineer starts when reclaimable memory falls below this fraction of total RAM. Default 0.08 (8%).",
    },
    {
      key: "pressureGuard.maxSwapUsedRatio",
      label: "Pressure guard: max swap used",
      type: "number",
      tier: "live",
      restartRequired: false,
      default: 0.5,
      min: 0.01,
      max: 1,
      step: 0.01,
      description:
        "Warn when swap in use exceeds this fraction of total swap (occupancy alone does not block). Default 0.5 (50%).",
    },
    {
      key: "pressureGuard.maxCompressorRatio",
      label: "Pressure guard: max memory compressor",
      type: "number",
      tier: "live",
      restartRequired: false,
      default: 0.35,
      min: 0.01,
      max: 1,
      step: 0.01,
      description:
        "Warn when the macOS memory compressor holds more than this fraction of total RAM. The fraction alone does not block; the byte cap does. Default 0.35 (35%).",
    },
    {
      key: "pressureGuard.maxCompressorBytes",
      label: "Pressure guard: max compressor bytes",
      type: "number",
      tier: "live",
      restartRequired: false,
      default: 8 * 1024 * 1024 * 1024,
      description:
        "Block new work when the memory compressor holds at least this many bytes. Default 8589934592 (8 GiB), the 2026-10-25 incident floor.",
    },
    {
      key: "pressureGuard.minIdleCpuPercent",
      label: "Pressure guard: minimum idle CPU %",
      type: "number",
      tier: "live",
      restartRequired: false,
      default: 5,
      description: "Block new work when sampled CPU idle falls below this percentage. Default 5.",
    },
    {
      key: "pressureGuard.activityWindowSec",
      label: "Pressure guard: activity window (seconds)",
      type: "number",
      tier: "live",
      restartRequired: false,
      default: 30,
      description:
        "Rolling window for swap I/O and pageout rates from vm_stat or /proc/vmstat. Default 30.",
    },
    {
      key: "pressureGuard.maxSwapIoBytesPerSec",
      label: "Pressure guard: max swap I/O (bytes/s)",
      type: "number",
      tier: "live",
      restartRequired: false,
      default: 1048576,
      description:
        "Block new work when sustained swap in+out over the activity window exceeds this rate. Default 1048576 (1 MiB/s).",
    },
    {
      key: "pressureGuard.maxPageoutBytesPerSec",
      label: "Pressure guard: max pageout rate (bytes/s)",
      type: "number",
      tier: "live",
      restartRequired: false,
      default: 262144,
      description:
        "Block new work when sustained pageouts over the activity window exceed this rate. Default 262144 (256 KiB/s).",
    },
    {
      key: "pressureGuard.minMemoryFreePercent",
      label: "Pressure guard: minimum memory free %",
      type: "number",
      tier: "live",
      restartRequired: false,
      default: 10,
      description:
        "Block when macOS memory_pressure reports system-wide free memory below this percentage. Default 10.",
    },
    {
      key: "pressureGuard.maxPsiMemoryAvg10",
      label: "Pressure guard: max Linux PSI memory avg10",
      type: "number",
      tier: "live",
      restartRequired: false,
      default: 25,
      description:
        "Block when Linux /proc/pressure/memory some avg10 exceeds this value (0–100). Default 25.",
    },
    {
      key: "localChecks.queueTimeoutMs",
      label: "Local check queue timeout",
      type: "number",
      tier: "live",
      restartRequired: false,
      default: 2_700_000,
      description:
        "How long a queued local `repoos check` waits for a slot before failing with an actionable timeout. Default 45 minutes.",
    },
    {
      key: "localChecks.staleAfterMs",
      label: "Local check heartbeat timeout",
      type: "number",
      tier: "live",
      restartRequired: false,
      default: 75_000,
      description:
        "Show a silent local check holder as wedged after this interval. Default 75 seconds.",
    },
    {
      key: "localChecks.reclaimGraceMs",
      label: "Local check reclaim grace",
      type: "number",
      tier: "live",
      restartRequired: false,
      default: 150_000,
      description:
        "Wait this long after marking a live holder wedged before terminating its managed process group. Default 150 seconds.",
    },
    {
      key: "playwright.queueTimeoutMs",
      label: "Playwright queue timeout",
      type: "number",
      tier: "live",
      restartRequired: false,
      default: 2_700_000,
      description:
        "How long queued Playwright work waits for a browser slot before failing. Default 45 minutes.",
    },
    {
      key: "remoteValidation.browserCaptureMode",
      label: "Task browser work",
      type: "select",
      tier: "restart",
      restartRequired: true,
      default: "local",
      options: [
        { value: "local", label: "Local" },
        { value: "runner-available", label: "Runner when available" },
        { value: "runner-only", label: "Runner only" },
      ],
      description:
        "Choose where task screenshots, UI verification, and `repoos shot`'s web captures run. Runner modes require remote validation and a runner with Playwright and WebKit; runner when available falls back locally if no capable runner is ready. `repoos verify`, the automatic handoff capture, and manual `repoos shot` all use this policy; the interactive Preview button stays local.",
    },
    {
      key: "remoteValidation.offloadBrowserSteps",
      label: "Remote validation: offload browser steps",
      type: "boolean",
      tier: "restart",
      restartRequired: true,
      default: false,
      description:
        "When remote validation passes on a runner, run ui-smoke and rendered-contrast there (validate.sh) and skip those local gate steps. Requires Playwright on the runner image. Off by default.",
    },
    {
      key: "remoteValidation.localFallback",
      label: "Remote validation: local fallback mode",
      type: "select",
      tier: "restart",
      restartRequired: true,
      default: "serialize",
      options: [
        { value: "serialize", label: "Serialize (one at a time)" },
        { value: "allow", label: "Allow (use local check cap)" },
        { value: "off", label: "Off (refuse local fallback)" },
      ],
      description:
        "When remote validation falls back to a full local gate: serialize runs one suite at a time (default), allow uses localChecks.maxConcurrent, off refuses the fallback even if fallbackToLocal is on.",
    },
    {
      key: "whisper.provider",
      label: "Voice transcription provider",
      type: "select",
      tier: "live",
      group: "voice",
      restartRequired: false,
      default: DEFAULT_CONFIG.whisper?.provider ?? "none",
      options: [
        { value: "none", label: "Disabled" },
        { value: "groq", label: "Groq (whisper-large-v3)" },
        { value: "openai", label: "OpenAI (whisper-1)" },
      ],
      description: "Provider for voice-to-text transcription in text areas",
    },
    {
      key: "whisper.apiKey",
      label: "Voice transcription API key",
      type: "string",
      tier: "live",
      group: "voice",
      restartRequired: false,
      default: "",
      description:
        "API key for the selected provider (never sent to browser; stored in repoos.toml or REPOOS_WHISPER_KEY env var)",
    },
    {
      key: "auth.enabled",
      label: "Authentication",
      type: "boolean",
      tier: "restart",
      restartRequired: true,
      default: false,
      description: "Require login to access RepoOS (email OTP or Google OAuth)",
    },
    {
      key: "auth.sessionMaxAge",
      label: "Session duration (seconds)",
      type: "string",
      tier: "restart",
      restartRequired: true,
      default: String(DEFAULT_CONFIG.auth?.sessionMaxAge ?? 2592000),
      description:
        "How long a login session lasts in seconds (default 2592000 = 30 days). Values under 300 are read as days.",
    },
    {
      key: "tailnetDiscovery",
      label: "Tailnet server discovery",
      type: "boolean",
      tier: "live",
      restartRequired: false,
      default: true,
      description:
        "Let a signed-in RepoOS Hub on your phone ask this server which RepoOS servers it can " +
        "see on your Tailscale tailnet. Discovery uses HTTP over Tailscale with SSH fallback; the phone " +
        "makes no scans. Turn off to hide this project's registry row from peers; manual adds still work.",
    },
    {
      key: "remoteValidation.enabled",
      label: "Remote validation runner",
      type: "boolean",
      tier: "restart",
      restartRequired: true,
      default: false,
      description:
        "Run the close-out build + test suite on a remote machine instead of this one. " +
        "See docs/remote-validation.md for provider-specific setup.",
    },
    {
      key: "remoteValidation.provider",
      label: "Remote validation: provider",
      type: "select",
      tier: "restart",
      restartRequired: true,
      default: "hetzner",
      options: [
        { label: "Tailscale (persistent machine on your tailnet)", value: "tailscale" },
        { label: "Hetzner (disposable cloud VM)", value: "hetzner" },
      ],
      description:
        "tailscale: SSH into a persistent machine on your Tailscale network and run the gate in a fresh Docker container. " +
        "hetzner: provision a disposable Hetzner Cloud VM from a prebuilt snapshot.",
    },
    {
      key: "remoteValidation.command",
      label: "Remote validation: command",
      type: "string",
      tier: "restart",
      restartRequired: true,
      default: "",
      description:
        "Optional project-relative command run from the verified checkout on a Tailscale or Hetzner runner. Native hosts run it directly; Docker hosts need an image with its toolchain. Leave empty for the stock RepoOS build and test gate.",
    },
    {
      key: "remoteValidation.requiredTools",
      label: "Remote validation: required runner tools",
      type: "array",
      tier: "restart",
      restartRequired: true,
      default: [],
      description:
        "Comma-separated executables the runner must provide (for example java, gradle, node). Native hosts check their login shell; Docker hosts check the configured image. Missing tools are named in the host probe result.",
    },
    {
      key: "remoteValidation.tailscaleHost",
      label: "Remote validation: tailscale host",
      type: "string",
      tier: "restart",
      restartRequired: true,
      default: "",
      description:
        "Tailscale hostname (e.g. 'bee') or 100.x.x.x IP of the persistent runner machine. Required when provider is 'tailscale' (single-host shorthand for the host pool).",
    },
    {
      key: "remoteValidation.tailscaleHosts",
      label: "Remote validation: host pool",
      type: "array",
      tier: "live",
      restartRequired: false,
      default: [],
      description:
        "Tailnet hosts validation jobs may run on, comma-separated. Each entry is a hostname, 100.x.x.x IP, or user@host (e.g. nick@bee). " +
        "Jobs dispatch to an idle eligible host and queue only when every one is at its per-host limit. " +
        "A Settings save updates the live dispatcher immediately (no restart). " +
        "For per-host OS, labels, engineer CLIs or concurrency, declare [[remoteValidation.tailscaleHosts]] " +
        "rows in repoos.toml instead — see docs/remote-validation.md.",
    },
    {
      key: "remoteValidation.tailscaleHosts.engineers",
      label: "Remote validation: per-host engineer CLIs",
      type: "string",
      tier: "restart",
      restartRequired: true,
      default: "",
      description:
        'On each [[remoteValidation.tailscaleHosts]] row, set engineers = ["opencode", "codex", "cursor"] ' +
        "for the CLIs that host must have installed and signed in. RepoOS checks with `repoos runners check` " +
        "and shows results on the Runners tab. Login stays a human step (`repoos runners setup <host> --login <cli>`).",
    },
    {
      key: "remoteValidation.tailscaleUser",
      label: "Remote validation: tailscale SSH user",
      type: "string",
      tier: "restart",
      restartRequired: true,
      default: "root",
      description: "SSH user on the tailscale runner. Default 'root'.",
    },
    {
      key: "remoteValidation.containerImage",
      label: "Remote validation: container image",
      type: "string",
      tier: "restart",
      restartRequired: true,
      default: "repoos-ci",
      description:
        "Docker/Podman image to run the gate in on the tailscale runner. Default 'repoos-ci'.",
    },
    {
      // Hetzner provider details (#0779). No Settings rows render these — the
      // Import/Export tab transfers them and ⌘K search points at the raw TOML
      // editor (see resolveSettingLocation) — but the schema entries are what
      // make them PATCH-able, so an import can apply them without a hand edit.
      // SettingsView's buildBody skips them for the same reason it skips the
      // budget allowlist: an unrelated save must not materialise defaults.
      key: "remoteValidation.serverType",
      label: "Remote validation: Hetzner server type",
      type: "string",
      tier: "restart",
      restartRequired: true,
      default: "cax31",
      description:
        "Hetzner server type. Default 'cax31' (8 vCPU Ampere ARM / 16 GB) — must match the architecture the snapshot was built on.",
    },
    {
      key: "remoteValidation.location",
      label: "Remote validation: Hetzner location",
      type: "string",
      tier: "restart",
      restartRequired: true,
      default: "hil",
      description: "Hetzner location slug. Default 'hil'.",
    },
    {
      key: "remoteValidation.snapshotId",
      label: "Remote validation: Hetzner snapshot",
      type: "string",
      tier: "restart",
      restartRequired: true,
      default: "",
      description:
        "ID or name of the prebuilt Hetzner snapshot the runner boots from. Unset by default.",
    },
    {
      key: "remoteValidation.sshKeyName",
      label: "Remote validation: Hetzner SSH key name",
      type: "string",
      tier: "restart",
      restartRequired: true,
      default: "",
      description:
        "Name of the SSH key registered in the Hetzner project, injected into the server. Unset by default.",
    },
    {
      key: "remoteValidation.idleShutdownMinutes",
      label: "Remote validation: warm-server lifetime",
      type: "number",
      tier: "restart",
      restartRequired: true,
      default: 8,
      description:
        "How long a warm server stays alive after a job so queued jobs reuse it. Default 8.",
    },
    {
      key: "remoteValidation.maxServerLifetimeMinutes",
      label: "Remote validation: maximum server lifetime",
      type: "number",
      tier: "restart",
      restartRequired: true,
      default: 120,
      description:
        "Hard cost stop-loss: any runner older than this many minutes is force-deleted. Default 120, minimum 10.",
    },
    {
      key: "remoteValidation.maxConcurrent",
      label: "Remote validation: concurrent runs",
      type: "select",
      tier: "restart",
      restartRequired: true,
      default: "1",
      options: Array.from({ length: 8 }, (_, i) => ({
        value: String(i + 1),
        label: String(i + 1),
      })),
      description:
        "How many remote validation runs may execute at once per host. Extra runs wait in a queue. Default 1: two full test suites on one machine cause load-induced timeouts that show up as a failed gate.",
    },
    {
      key: "remoteValidation.hangIdleMinutes",
      label: "Remote validation: hang timeout (minutes)",
      type: "number",
      tier: "guarded",
      restartRequired: false,
      default: 5,
      description:
        "A remote run whose output stops changing for this many minutes while its host is idle " +
        "(load per CPU below 0.5) is treated as hung: its container is killed and the run is " +
        "retried once on another host, recorded as 'hung'. Default 5. Raise it only for a suite " +
        "that legitimately goes quiet for longer than that early on; too high and a real hang " +
        "wastes the host before anything notices.",
    },
    {
      key: "remoteValidation.fallbackToLocal",
      label: "Remote validation: fall back to local",
      type: "boolean",
      tier: "restart",
      restartRequired: true,
      default: false,
      description:
        "When the remote runner is unreachable, run the full gate locally instead of failing retryably (close-out, pre-review handoff, and `repoos check`).",
    },
    {
      key: "remoteValidation.useForReleases",
      label: "Remote validation: also validate releases",
      type: "boolean",
      tier: "restart",
      restartRequired: true,
      default: false,
      description:
        "Cut releases on the same Hetzner runner as close-outs (off by default — a release is watched live, so the provision delay reads as a regression; opt in per repo). Only applies when the runner is enabled.",
    },
    {
      key: "remoteValidation.engineerSelfCheckRemote",
      label: "Remote validation: engineer self-check on runner",
      type: "boolean",
      tier: "restart",
      restartRequired: true,
      default: true,
      description:
        "When enabled, managed engineers run install + build + tests on the remote runner during `repoos check` (fast format/lint guards stay local). Handoff reuses a green pass at the same commit. Default on when remote validation is enabled.",
    },
    {
      key: "remoteValidation.retryOtherHosts",
      label: "Remote validation: retry on other hosts",
      type: "boolean",
      tier: "restart",
      restartRequired: true,
      default: false,
      description:
        "When a transient failure occurs on one tailscale host, retry the run on another healthy, free host before falling back to local. Default true when 2+ hosts are configured.",
    },
    {
      key: "remoteValidation.healthCheck",
      label: "Remote validation: skip runners under memory pressure",
      type: "boolean",
      tier: "live",
      restartRequired: false,
      default: true,
      description:
        "Read each runner's swap and available memory before leasing it, using the same thresholds as the local pressure guard. A host over the limit is skipped; if every host is pressured the run queues with the reason and the exact fix instead of failing the branch's tests. Docker on macOS reads the Linux VM's numbers, not the Mac's swap.",
    },
    {
      key: "remoteValidation.bundleUploadBudgetSecs",
      label: "Remote validation: bundle upload budget (seconds)",
      type: "number",
      tier: "live",
      restartRequired: false,
      default: 180,
      description:
        "Wall-clock cap for one candidate bundle upload attempt during close-out. A stalled or slow transfer is aborted and retried on another runner (or falls back locally) instead of hanging until SSH fails. Default 180.",
    },
    {
      key: "remoteValidation.bundleUploadStallSecs",
      label: "Remote validation: bundle upload stall timeout (seconds)",
      type: "number",
      tier: "live",
      restartRequired: false,
      default: 90,
      description:
        "Abort an upload when no bytes have been written for this long. Catches wedged hosts before a multi-minute broken pipe. Default 90.",
    },
    {
      key: "remoteValidation.linkThroughputFloorBps",
      label: "Remote validation: minimum link throughput (bytes/second)",
      type: "number",
      tier: "live",
      restartRequired: false,
      default: 204800,
      description:
        "Skip a runner only when measured payload throughput is below this floor; RTT is measured separately. Default 204800 (200 KiB/s).",
    },
    {
      key: "remoteValidation.linkProbeBytes",
      label: "Remote validation: link probe payload (bytes)",
      type: "number",
      tier: "live",
      restartRequired: false,
      default: 1048576,
      description:
        "Payload size used to measure runner link throughput. Minimum 65536; default 1048576 (1 MiB).",
    },
    {
      key: "remoteValidation.forceLocalOnMeteredLink",
      label: "Remote validation: force local gate on slow or metered link",
      type: "boolean",
      tier: "live",
      restartRequired: false,
      default: false,
      description:
        "Skip uploading the candidate bundle and run the full gate locally when you are on a slow uplink or metered hotspot. Auto-detect also runs when link probing shows a long upload.",
    },
    {
      key: "check.docsOnlySkip",
      label: "Skip full suite for docs-only changes",
      type: "boolean",
      tier: "guarded",
      restartRequired: false,
      default: true,
      description:
        "Run repository guards without the full suite for docs and bookkeeping-only diffs. Release checks always run the full suite.",
    },
    {
      key: "check.isolationRuns",
      label: "Isolation re-runs after a test failure",
      type: "number",
      tier: "guarded",
      restartRequired: false,
      default: 3,
      description:
        "When a failing tests step names a few test files, re-run each alone this many times " +
        "and record the result on the run. Informational only — it never turns a failed gate " +
        "green, because passing alone does not prove a flake under load. 0 disables it.",
    },
    {
      key: "check.alwaysRun",
      label: "Always-run test suites",
      type: "array",
      tier: "guarded",
      restartRequired: false,
      default: DEFAULT_ALWAYS_RUN,
      description:
        "Test-file globs added to changed-path tests, including close-out. A tests step can override these with alwaysRun. Release runs every test.",
    },
    {
      key: "check.fullSuitePaths",
      label: "Always-full-suite paths",
      type: "array",
      tier: "guarded",
      restartRequired: false,
      default: [],
      description:
        "Repo-relative path prefixes that force the FULL close-out suite even when the cheaper " +
        "scoped/reuse gate would apply — machinery the changed-path scoping cannot reason about " +
        "(a build/CI pipeline, the check engine's own config, a global test fixture). " +
        "Comma-separated; empty means none.",
    },
    {
      key: "check.branchArtifactsMaxFileBytes",
      label: "Branch guard: max added file size",
      type: "number",
      tier: "guarded",
      restartRequired: false,
      default: 1_048_576,
      description:
        "Fails the branch-artifacts check when the diff vs main adds a file larger than this many bytes " +
        "(unless the path is on branchArtifactsAllowlist).",
    },
    {
      key: "check.checkpointMaxStagedFiles",
      label: "WIP checkpoint: max staged files",
      type: "number",
      tier: "guarded",
      restartRequired: false,
      default: 200,
      description:
        "Engineer self-check WIP checkpoints skip staging beyond this many files at once.",
    },
    {
      key: "check.checkpointMaxStagedBytes",
      label: "WIP checkpoint: max staged bytes",
      type: "number",
      tier: "guarded",
      restartRequired: false,
      default: 5_242_880,
      description: "Engineer self-check WIP checkpoints skip staging beyond this total byte count.",
    },
    {
      key: "check.buildOutputPatterns",
      label: "Build-output path patterns",
      type: "array",
      tier: "guarded",
      restartRequired: false,
      default: [],
      description:
        "Extra repo-relative globs (in addition to built-in DerivedData/.build/.xcresult rules) " +
        "that must not be committed. Comma-separated.",
    },
    {
      key: "check.branchArtifactsAllowlist",
      label: "Branch guard: large-file allowlist",
      type: "array",
      tier: "guarded",
      restartRequired: false,
      default: [],
      description:
        "Repo-relative paths or prefixes deliberately allowed to exceed branchArtifactsMaxFileBytes.",
    },
    {
      key: "check.branchArtifactsMaxDecompressBytes",
      label: "Secret scan: max decompressed bytes",
      type: "number",
      tier: "guarded",
      restartRequired: false,
      default: 4_194_304,
      description:
        "When scanning added file contents for secret patterns, refuse to decompress a blob larger than this.",
    },
    {
      key: "check.branchArtifactsMaxScanFiles",
      label: "Secret scan: max files per run",
      type: "number",
      tier: "guarded",
      restartRequired: false,
      default: 500,
      description:
        "Caps how many added files get a content secret scan in one branch-artifacts step.",
    },
    {
      key: "editor.command",
      label: "Editor command",
      type: "string",
      tier: "live",
      restartRequired: false,
      default: "",
      description:
        "Optional editor launcher used by 'Open in editor' links (task specs, context docs, failed tests), e.g. `zed {file}:{line}`. Placeholders `{file}` and `{line}`; omit `{line}` to open without a line number. When both are set, `dev.inspector.editorCommand` overrides this setting.",
    },
    {
      key: "dev.inspector.enabled",
      label: "Copy inspector",
      type: "boolean",
      tier: "guarded",
      restartRequired: false,
      default: true,
      description:
        "Dev/local only. Hold Alt (Option on macOS) over visible UI text to reveal a locate control; click it to copy or open the source file path.",
    },
    {
      key: "dev.inspector.editorCommand",
      label: "Copy inspector: editor command",
      type: "string",
      tier: "guarded",
      restartRequired: false,
      default: "",
      description:
        "Optional editor launcher, e.g. `zed {file}:{line}`. Placeholders `{file}` and `{line}`; omit `{line}` to open without a line number.",
    },
    {
      // The Settings control is a dedicated hand-rendered card on Advanced
      // (#0749), never an auto-rendered General row — like `areas`, this schema
      // entry exists so the search overlay and the "does this key have a UI
      // row?" resolver can find it.
      key: "dev.targets",
      label: "Dev targets",
      type: "array",
      tier: "live",
      restartRequired: false,
      default: [],
      description:
        "The things you run yourself while developing — a local HMR web server, a debug build, a native app process — " +
        "as opposed to task previews, which RepoOS manages for a task's worktree. Each row carries a command, " +
        "optional cwd and env, a url and a healthCheck. Only commands " +
        "declared here can be started; edit them under Advanced → Dev targets. Each target auto-picks " +
        "a free port by default; turn that off per target to pin a fixed port. A target's `services` " +
        "list names [[dev.services]] rows booted before it, on their own ports. Service tokens can " +
        "appear in commands, environment values, cwd, URLs and health checks; all listed ports are " +
        "allocated first so forward references work.",
    },
    {
      // Companion processes for a full-stack dev target (#0843). Deliberately
      // raw-TOML-only, like `[[preview.services]]`: a service is a command +
      // port + healthCheck + env table, and a plain Settings row cannot express
      // it. The schema entry exists so the search overlay and the "does this
      // key have a UI row?" resolver can find it and point the user at the
      // toml tab; the target side (`services` name list) edits in the Dev
      // targets card.
      key: "dev.services",
      label: "Dev target services",
      type: "array",
      tier: "live",
      restartRequired: false,
      default: [],
      description:
        "Companion processes a [[dev.targets]] row boots BEFORE its own command (#0843), each on its " +
        "own auto-picked port — a full-stack target's API behind its web dev server. Declared in " +
        "repoos.toml as [[dev.services]] tables (name, command, cwd, dependsOn, port, autoPort, healthCheck, env); " +
        'edit them there. A target references one with `services = ["api"]` and substitutes its port ' +
        "with `{api.port}` / `{api.url}` in command, url and healthCheck.url.",
    },
    {
      // Rendered as a hand-rendered toggle on Advanced, next to the Dev targets
      // card (#0775) — like `dev.targets`, this schema entry also exists so the
      // search overlay and the "does this key have a UI row?" resolver find it.
      key: "dev.failureSummary.ai",
      label: "Explain dev failures with AI",
      type: "boolean",
      tier: "live",
      restartRequired: false,
      default: false,
      description:
        "Offer an AI-written plain-language summary of a failed dev target, on top of the " +
        "deterministic diagnosis (a port clash always names the port and the process holding " +
        "it without any model call). Off by default because it spends a model call.",
    },
    {
      // Native preview rows are deliberately edited as TOML tables; Settings
      // exposes the schema/search entry but the general form cannot represent
      // build + launch + stop commands safely.
      key: "preview.targets",
      label: "Native preview targets",
      type: "array",
      tier: "live",
      restartRequired: false,
      default: [],
      description:
        'Native app targets use [[preview.targets]] with kind = native, platform, areas, build_command and launch_command; optional stop, cwd, env, requires, timeout_ms, device and launch_mode ("foreground" or "handoff") are configured in repoos.toml.',
    },
    {
      // Command-based capture targets (#0761). The Settings row links users to
      // the TOML editor because repeatable command + glob tables cannot be
      // represented as a scalar form field.
      key: "shot.targets",
      label: "Capture targets",
      type: "array",
      tier: "restart",
      restartRequired: true,
      default: [],
      description:
        "How RepoOS captures evidence images for a non-web app (native macOS, iOS/Android, desktop) " +
        "by running a command that renders image files — the counterpart of [[preview.targets]] for " +
        "a repo with no dev server. Configure repeatable [[shot.targets]] tables in repoos.toml " +
        "(name, areas, paths, command, outputGlob, requires, timeoutMs); edit these tables in " +
        "the repoos.toml tab in Settings. Web preview targets keep working unchanged.",
    },
    {
      key: "shot.maxAutoShots",
      label: "Maximum automatic capture shots per task",
      type: "number",
      tier: "live",
      restartRequired: false,
      default: DEFAULT_MAX_AUTO_SHOTS,
      description:
        "Cap on how many images an automatic (undeclared) command capture attaches to a task. " +
        "A command target's outputGlob can match dozens of files, flooding the Changes tab with " +
        "images that do not show the change; past this many, the extra files are dropped and the " +
        "task notes how many were not shown. Shots a task declares in its ## Shots section are " +
        "never capped.",
    },
    {
      // The Settings control is the Agents page's Budget Controls tab
      // (AgentsView, ?tab=budget-controls), never an auto-rendered Settings row
      // — like `dev.targets`, this schema entry exists so the search overlay
      // and the "does this key have a UI row?" resolver can find it. It is
      // skipped in the Settings form body so an unrelated save never rewrites
      // it.
      key: "budget.allowlist",
      label: "Agent+model allowlist for agent drivers",
      type: "array",
      tier: "live",
      restartRequired: false,
      default: [],
      description:
        "Human-approved coding-agent + model pairs an agent driver (a CLI/API caller, not a human " +
        "in the UI) may set as an engineer/reviewer override. Empty or unset means nothing is " +
        "restricted. Declared in repoos.toml as [[budget.allowlist]] rows (cli + models); pause a " +
        "row or one model with paused / pausedUntil / pausedReason / pausedModels instead of " +
        "removing it. Edit it on the Agents page's Budget Controls tab.",
    },
    {
      // Join a machine-local allowlist group (#1132). Like `budget.allowlist`,
      // the Settings control is the Agents page's Budget Controls tab; this
      // entry makes the key discoverable in the Settings search overlay.
      key: "budget.allowlistGroup",
      label: "Allowlist group",
      type: "string",
      tier: "live",
      restartRequired: false,
      default: "",
      description:
        'Name of a machine-local allowlist group this project joins (for example "personal" ' +
        'or "acme"). The group\'s CLIs, models and pause state live in ' +
        "~/.config/repoos/allowlist-groups/<name>.toml, never in this repo, and are shared with " +
        "every project that declares the same group — on this machine and, when tailnet " +
        "discovery is on, on other machines. This project's own [[budget.allowlist]] rows layer " +
        "on top as overrides. Leave it empty for project-only behaviour. Edit it on the Agents " +
        "page's Budget Controls tab.",
    },
    // Adaptive agent/model routing (#0791). Default off; shadow recommended first.
    {
      key: "model_routing.mode",
      label: "Model routing mode",
      type: "select",
      tier: "live",
      restartRequired: false,
      default: "off",
      options: [
        { value: "off", label: "Off — existing agent and model choice (default)" },
        { value: "shadow", label: "Shadow — record recommendations, never change selection" },
        { value: "automatic", label: "Automatic — apply recommendations within budget limits" },
      ],
      description:
        "Whether an adaptive decision model chooses the coding agent and model for PM, engineer and " +
        "reviewer runs. Start in Shadow to compare recommendations with real outcomes before enabling Automatic.",
    },
    {
      key: "model_routing.provider",
      label: "Routing decision provider",
      type: "select",
      tier: "live",
      restartRequired: false,
      default: "jev",
      // Jev and OpenRouter only (#0809). The parser still accepts "clef-flash"
      // so an existing config parses, but it is not offered as a choice.
      options: [
        { value: "jev", label: "TypeSafe Jev (direct)" },
        { value: "openrouter", label: "OpenRouter" },
      ],
      description:
        "Which decision backend answers routing questions. Jev uses TypeSafe directly; OpenRouter uses the " +
        "same System One contract with your OpenRouter key (recommended when you already use OpenRouter). " +
        "Switching providers does not require code changes.",
    },
    {
      key: "model_routing.model",
      label: "Routing model id",
      type: "string",
      tier: "live",
      restartRequired: false,
      default: "jev-latest",
      description:
        "Provider model id. Jev: jev-latest or jev-1.13.0. OpenRouter: jev-latest (mapped to typesafe/*) or typesafe/jev-1.14.",
    },
    {
      // Retained so an existing `[model_routing]` table with a self-hosted
      // provider still parses. Not rendered in Settings and not a selectable
      // provider (#0809) — see GENERAL_EXCLUDED_KEYS in settings-location.ts.
      key: "model_routing.baseUrl",
      label: "Model routing server URL (retained)",
      type: "string",
      tier: "live",
      restartRequired: false,
      default: "",
      description:
        "Reserved for the retained self-hosted decision adapter. Kept so an existing [model_routing] " +
        "table still parses; there is no UI for it.",
    },
    {
      key: "model_routing.roles",
      label: "Roles the router may choose for",
      type: "array",
      tier: "live",
      restartRequired: false,
      default: ["engineer", "reviewer", "pm"],
      description:
        "Which runs the router is consulted for: pm, engineer and/or reviewer. Roles left out keep their configured agent.",
    },
    {
      key: "model_routing.timeoutMs",
      label: "Routing decision timeout",
      type: "number",
      tier: "live",
      restartRequired: false,
      default: 8000,
      description:
        "How long one routing decision may take before the configured fallback is used. Between 0.5 and 60 seconds.",
    },
    {
      key: "humanTaskCheck.mode",
      label: "Human-step check mode",
      type: "select",
      tier: "live",
      restartRequired: false,
      default: "both",
      options: [
        { value: "keywords", label: "Keywords" },
        { value: "model", label: "Decision model" },
        { value: "both", label: "Keywords, then model" },
      ],
      description:
        "Use phrase rules, the configured decision model, or consult the model only after a phrase match. Model errors fall back to phrase rules.",
    },
    {
      key: "humanTaskCheck.keywords",
      label: "Human-step keyword phrases",
      type: "array",
      tier: "live",
      restartRequired: false,
      default: [],
      description:
        "Additional phrases that signal a real human-only step. Negated mentions and code identifiers are ignored.",
    },
    {
      key: "model_routing.humanStepCheck",
      label: "Check for mixed AI and human steps, and suggest splitting the task",
      type: "boolean",
      tier: "live",
      restartRequired: false,
      default: false,
      description:
        "When acceptance criteria trip the keyword scan, ask the decision model whether verification truly " +
        "requires a human — the keyword match alone never sets the flag. Off by default. Uses the provider " +
        "above; it only blocks a start when Model routing mode is Automatic (Shadow records the verdict without " +
        "blocking), and if the provider is off, missing, or fails, the keyword check runs instead.",
    },
    {
      key: "model_routing.humanStepSticky",
      label: "Remember cleared needs-human-step flags",
      type: "boolean",
      tier: "live",
      restartRequired: false,
      default: true,
      description:
        "When a human clears a needs-human-step flag, record a fingerprint of the acceptance criteria so " +
        "later edits do not re-flag until the criteria materially change. On by default.",
    },
    // [board.columns] — display-only label overrides (#0396).
    ...STATUSES.map((status) => ({
      key: `board.columns.${status}`,
      label: `${status.charAt(0).toUpperCase() + status.slice(1)} column`,
      type: "string" as const,
      tier: "live" as const,
      restartRequired: false,
      default: DEFAULT_COLUMN_LABELS[status],
      description: `Display label only — the "${status}" status ID never changes (default: ${DEFAULT_COLUMN_LABELS[status]})`,
    })),
  ];
}

/**
 * Every `repoos.toml` key the parser supports, as dotted paths — the contract
 * the user-facing reference is verified against in
 * `src/ui-app/tests/config-docs.test.ts`.
 *
 * Deliberately separate from `getConfigSchema()`, which covers only the
 * Settings UI surface. Parser-only sections (previews, checks, releases,
 * deployments, distribution, worktrees, tunnels, remote validation) are listed
 * here too. **When you add a key to `loadConfig`, `parsePreviewConfig`,
 * `parseBoardColumns`, `parseDistributionConfig`, or the `[tunnel]` parser, add
 * it here and document it** — otherwise the docs-drift test cannot see it.
 */
export const SUPPORTED_TOML_KEYS: readonly string[] = [
  "humanTaskCheck.mode",
  "humanTaskCheck.keywords",
  // Layout and repository paths
  "workDir",
  "docsDir",
  "skillsDir",
  "inputsDir",
  "schedulesDir",
  "remindersDir",
  "updates.check",
  "scheduledTasks.enabled",
  "storiesDir",
  "cacheDir",
  "taskExtensions",
  // Board behavior
  "defaultStatus",
  "defaultAssignee",
  "defaultTaskMode",
  "activityAnimationEnabled",
  "activityAnimationStyle",
  "activityAnimationSize",
  "activityAnimationConcurrency",
  "maxActiveTasks",
  "maxParallelValidations",
  "autoEngineeringMode",
  "autoEngineering.pmVeto",
  "ctoSkipHealthy",
  "cto.actions",
  "cto.nudgeIdleMs",
  "cto.nudgeCooldownMs",
  "skillSuggestions",
  "worktreeWarnThreshold",
  "board.doneCollapsedByDefault",
  "board.agentPopoverCloseSeconds",
  "board.emptyColumnText",
  "dev.inspector.enabled",
  "dev.inspector.editorCommand",
  "editor.command",
  "board.columns.draft",
  "board.columns.inbox",
  "board.columns.ready",
  "board.columns.active",
  "board.columns.review",
  "board.columns.done",
  // Server and UI
  "servePort",
  "strictBuild",
  "autoReload",
  "tailnetDiscovery",
  // Worktrees
  "worktrees.inheritEnv",
  // Agents
  "maxConcurrentAgents",
  "heavySlots",
  "vitest.maxWorkers",
  "localChecks.maxConcurrent",
  "localChecks.queueTimeoutMs",
  "localChecks.staleAfterMs",
  "localChecks.reclaimGraceMs",
  "playwright.maxConcurrent",
  "playwright.workers",
  "playwright.queueTimeoutMs",
  "pressureGuard.enabled",
  "pressureGuard.maxLoadPerCpu",
  "pressureGuard.minAvailableMemRatio",
  "pressureGuard.maxSwapUsedRatio",
  "pressureGuard.maxCompressorRatio",
  "pressureGuard.maxCompressorBytes",
  "pressureGuard.minIdleCpuPercent",
  "pressureGuard.activityWindowSec",
  "pressureGuard.maxSwapIoBytesPerSec",
  "pressureGuard.maxPageoutBytesPerSec",
  "pressureGuard.minMemoryFreePercent",
  "pressureGuard.maxPsiMemoryAvg10",
  "watchdog.enabled",
  "watchdog.stalenessMs",
  "watchdog.autoTransition",
  "watchdog.phantomDetectMs",
  "watchdog.activeWithoutEngineerRecoverMs",
  "watchdog.queuedMessageRecoverMs",
  "watchdog.engineerCrashFailoverThreshold",
  "watchdog.autoPauseOnUsageLimit",
  "watchdog.engineerCrashFailoverWindowMs",
  "whisper.provider",
  "whisper.apiKey",
  // Task previews
  "preview.command",
  "preview.cwd",
  "preview.readyPath",
  "preview.readyTimeoutMs",
  "preview.paths",
  "preview.targets.name",
  "preview.targets.areas",
  "preview.targets.paths",
  "preview.targets.command",
  "preview.targets.kind",
  "preview.targets.platform",
  "preview.targets.build_command",
  "preview.targets.launch_command",
  "preview.targets.launch_mode",
  "preview.targets.stop",
  "preview.targets.requires",
  "preview.targets.timeout_ms",
  "preview.targets.device",
  "preview.targets.env",
  "preview.targets.cwd",
  "preview.targets.readyPath",
  "preview.targets.readyTimeoutMs",
  "preview.targets.services",
  // Companion processes for a full-stack preview (#0681) — a sibling
  // array-of-tables to `[[preview.targets]]`.
  "preview.services.name",
  "preview.services.command",
  "preview.services.cwd",
  "preview.services.readyPath",
  "preview.services.readyTimeoutMs",
  // Command-based capture targets for non-web apps (#0761) — a sibling
  // array-of-tables to `[[preview.targets]]`.
  "shot.targets.name",
  "shot.targets.areas",
  "shot.targets.paths",
  "shot.targets.command",
  "shot.targets.cwd",
  "shot.targets.outputGlob",
  "shot.targets.requires",
  "shot.targets.timeoutMs",
  // Cap on an undeclared automatic command capture (#0769).
  "shot.maxAutoShots",
  // Agent-driver budget controls (#0764) — the `[[budget.allowlist]]` rows.
  "budget.allowlist.cli",
  // Machine-local allowlist group this project joins (#1132).
  "budget.allowlistGroup",
  "budget.allowlist.models",
  // Pausing an allowlist row/model without removing it (#0850).
  "budget.allowlist.paused",
  "budget.allowlist.pausedUntil",
  "budget.allowlist.pausedReason",
  "budget.allowlist.pausedModels",
  // Dev targets (#0747) — the user-runnable things the Dev page controls.
  // Declared as a repeatable `[[dev.targets]]` table; each row is one target.
  "dev.targets.name",
  "dev.targets.kind",
  "dev.targets.command",
  "dev.targets.cwd",
  "dev.targets.env",
  "dev.targets.url",
  "dev.targets.artifactPath",
  "dev.targets.label",
  // #0802: per-target port handling — auto-pick on by default, else a fixed port.
  "dev.targets.autoPort",
  "dev.targets.port",
  "dev.targets.services",
  "dev.targets.healthCheck.url",
  "dev.targets.healthCheck.file",
  // Companion processes for a full-stack dev target (#0843) — a sibling
  // array-of-tables to `[[dev.targets]]`.
  "dev.services.name",
  "dev.services.command",
  "dev.services.cwd",
  "dev.services.dependsOn",
  "dev.services.port",
  "dev.services.autoPort",
  "dev.services.healthCheck.url",
  "dev.services.healthCheck.file",
  "dev.services.env",
  // Optional AI failure summary for dev targets (#0775).
  "dev.failureSummary.ai",
  // Preview-only overrides (#0464): a `[preview.<base path>]` table applied
  // only by the preview/UI-test preview runtime. auth.enabled is the headline
  // case; any supported base key can be overridden the same way.
  "preview.auth.enabled",
  // Checks
  "check.uiSmoke",
  "check.docsOnlySkip",
  "check.isolationRuns",
  "check.uiStylesheet",
  "check.themeScopes",
  "check.contrastPairs",
  "check.gradientTokens",
  "check.backdropToken",
  "check.bareRequireDirs",
  "check.bareRequireExcludes",
  "check.hardcodedColorDirs",
  "check.contrastExempts",
  "check.alwaysRun",
  "check.fullSuitePaths",
  "check.branchArtifactsMaxFileBytes",
  "check.checkpointMaxStagedFiles",
  "check.checkpointMaxStagedBytes",
  "check.buildOutputPatterns",
  "check.branchArtifactsAllowlist",
  "check.branchArtifactsMaxDecompressBytes",
  "check.branchArtifactsMaxScanFiles",
  "check.themeScopes.selector",
  "check.themeScopes.name",
  "check.themeScopes.inherits",
  "check.contrastPairs.fg",
  "check.contrastPairs.bg",
  "check.contrastExempts.selector",
  "check.contrastExempts.reason",
  // Authentication
  "auth.enabled",
  "auth.sessionMaxAge",
  "auth.bootstrapAdmin",
  "auth.emailProvider.type",
  "auth.emailProvider.fromAddress",
  "auth.emailProvider.fromName",
  "auth.google.clientId",
  // Releases
  "release.enabled",
  "release.provider",
  "release.name",
  "release.branch",
  "release.versionFile",
  "release.tagPrefix",
  "release.remote",
  "release.repository",
  "release.workflow",
  "release.notesWhenReady",
  "release.email.enabled",
  "release.email.to",
  "release.email.when",
  "release.email.includePrereleases",
  // Deployments
  "deployments.name",
  "deployments.service",
  "deployments.branch",
  "deployments.provider",
  "deployments.url",
  "deployments.dashboard_url",
  "deployments.subdir",
  // Built-in deploy runner (#1322) — TOML-only until a Settings editor exists
  // (documented exception in docs/deploy-runner.md).
  "deploy.enabled",
  "deploy.branch",
  "deploy.worktree",
  "deploy.stateDir",
  "deploy.buildCommand",
  "deploy.apk",
  "deploy.lockWaitSeconds",
  "deploy.lockNoticeSeconds",
  "deploy.queueCap",
  "deploy.skipPathPatterns",
  "deploy.targets.name",
  "deploy.targets.type",
  "deploy.targets.packageId",
  "deploy.targets.activity",
  "deploy.targets.addressFile",
  "deploy.targets.defaultIp",
  "deploy.targets.scanFrom",
  "deploy.targets.scanTo",
  "deploy.targets.tokenEnv",
  "deploy.targets.tokenFile",
  "deploy.targets.stageDir",
  "deploy.targets.publicCacheDir",
  "deploy.targets.publicSiteUrl",
  "deploy.targets.stageSiteCommand",
  "deploy.targets.publishCommand",
  "deploy.targets.siteRoot",
  "deploy.targets.downloadPath",
  // Stories
  "stories.enabled",
  // Attachment storage (#0659) — which provider holds attachment bytes.
  "storage.provider",
  "stories.excerptBytes",
  // Areas vocabulary (#0583): `[[areas]]` rows plus the flat `areas`
  // string-array shorthand the Settings UI writes.
  "areas",
  "areas.name",
  "areas.description",
  // Distribution
  "distribution.name",
  "distribution.kind",
  "distribution.url",
  "distribution.package",
  "distribution.repository",
  "distribution.versionUrl",
  "distribution.versionRegex",
  "distribution.install",
  // Notifications
  "ntfyEnabled",
  "ntfyTopic",
  "ntfyBaseUrl",
  // Telegram (#0531) — feature switch. telegram.provisioningUrl is a
  // TOML-only advanced setting (managed-provisioning service base URL, empty
  // until #0559's service is deployed); documented deliberate exception to
  // the "every key needs a Settings control" rule.
  "telegram.enabled",
  "telegram.provisioningUrl",
  // Tunnels
  "tunnel.enabled",
  "tunnel.provider",
  "tunnel.name",
  "tunnel.domain",
  "tunnel.tunnel_id",
  "tunnel.apps",
  // Adaptive agent/model routing (#0791)
  "model_routing.mode",
  "model_routing.provider",
  "model_routing.model",
  "model_routing.baseUrl",
  "model_routing.roles",
  "model_routing.timeoutMs",
  "model_routing.humanStepCheck",
  "model_routing.humanStepSticky",
  // Close-out (Move to done) pipeline budget (#0573)
  "git.tuneForScale",
  "closeOut.timeoutMs",
  "closeOut.gate",
  "closeOut.candidate",
  "closeOut.installCommand",
  "closeOut.postPublishCommand",
  // How many close-outs validate at once; publishing stays serial (#1275)
  "maxParallelValidations",
  "worktrees.candidate",
  "worktrees.installCommand",
  "attention.spendAlertUsd",
  "attention.slowRunMultiplier",
  "driver.expected",
  "driver.noListenerThresholdMinutes",
  "approval.enabled",
  "approval.autoApprove.areas",
  "approval.autoApprove.types",
  "approval.autoApprove.uiAreas",
  "approval.autoApprove.machineryPaths",
  "approval.autoApprove.allowP0",
  "automation.paused",
  "uiVerification.enabled",
  "uiVerification.viewportWidths",
  "uiVerification.autoRefreshStaleOnce",
  "reviewVerification.guardTestCheck",
  "reviewVerification.testGlobs",
  "review.humanFlagAfterPasses",
  "review.freezeAfterPasses",
  "review.timeoutMinutes",
  "review.failedReportRetries",
  // Remote validation
  "remoteValidation.enabled",
  "remoteValidation.provider",
  "remoteValidation.command",
  "remoteValidation.requiredTools",
  "remoteValidation.tailscaleHost",
  "remoteValidation.tailscaleHosts",
  "remoteValidation.tailscaleHosts.engineers",
  "remoteValidation.tailscaleUser",
  "remoteValidation.containerImage",
  "remoteValidation.serverType",
  "remoteValidation.location",
  "remoteValidation.snapshotId",
  "remoteValidation.sshKeyName",
  "remoteValidation.idleShutdownMinutes",
  "remoteValidation.maxServerLifetimeMinutes",
  "remoteValidation.maxConcurrent",
  "remoteValidation.hangIdleMinutes",
  "remoteValidation.fallbackToLocal",
  "remoteValidation.offloadBrowserSteps",
  "remoteValidation.browserCaptureMode",
  "remoteValidation.localFallback",
  "remoteValidation.retryOtherHosts",
  "remoteValidation.healthCheck",
  "remoteValidation.bundleUploadBudgetSecs",
  "remoteValidation.bundleUploadStallSecs",
  "remoteValidation.linkThroughputFloorBps",
  "remoteValidation.linkProbeBytes",
  "remoteValidation.forceLocalOnMeteredLink",
  "remoteValidation.engineerSelfCheckRemote",
  "remoteValidation.useForReleases",
];

function serializeTomlVal(val: unknown): string {
  if (typeof val === "string") return JSON.stringify(val);
  if (typeof val === "number") return String(val);
  if (typeof val === "boolean") return val ? "true" : "false";
  if (Array.isArray(val)) {
    return `[${val.map((v) => serializeTomlVal(v)).join(", ")}]`;
  }
  if (typeof val === "object" && val !== null) {
    // Inline table, e.g. `pausedModels = [{ model = "x", pausedReason = "..." }]`
    // (#0850). `[[table]]` is the top-level form, but a nested value (a row's
    // per-model pause list) has to be inline TOML.
    const entries = Object.entries(val as Record<string, unknown>).filter(
      ([, v]) => v !== undefined,
    );
    return `{ ${entries.map(([k, v]) => `${k} = ${serializeTomlVal(v)}`).join(", ")} }`;
  }
  return String(val);
}

/** True when a value is an array of plain objects → serialized as [[tables]]. */
function isTableArray(val: unknown): val is Record<string, unknown>[] {
  return (
    Array.isArray(val) &&
    val.length > 0 &&
    val.every((v) => typeof v === "object" && v !== null && !Array.isArray(v))
  );
}

/** Serialize an array of plain objects as `[[key]]` table blocks. */
function serializeTableArray(key: string, rows: Record<string, unknown>[]): string {
  return rows
    .map((row) => {
      const body = Object.entries(row)
        .filter(([, v]) => v !== undefined)
        .map(([k, v]) => `${k} = ${serializeTomlVal(v)}`);
      return `[[${key}]]\n${body.join("\n")}`;
    })
    .join("\n");
}

/**
 * Patch a repoos.toml file with the given key-value pairs, preserving all
 * other lines (comments, formatting, unknown keys).
 */
export function patchTomlConfig(tomlPath: string, patch: Record<string, unknown>): void {
  const text = existsSync(tomlPath) ? readFileSync(tomlPath, "utf8") : "";
  let result = text.replace(/\r\n/g, "\n").split("\n");
  let modified = false;

  // Array-of-tables keys ([[agents]], [[check.steps]], …): rewrite the existing
  // blocks IN PLACE at the position of the first existing block, so a one-line
  // change to an unrelated key never relocates the whole section. The previous
  // behaviour dropped every block anywhere in the file and appended the
  // freshly serialized ones at the very end — which reordered `[[agents]]`
  // relative to other tables and produced a whole-section diff for a one-line
  // Settings save (#0682, field report item 9). A key with no existing blocks
  // still appends at the end, matching the prior behaviour.
  //
  // Also drop any pre-existing FLAT scalar/array line for the same key (root-
  // or section-scoped) — TOML cannot validly have both a `key = [...]` line and
  // `[[key]]` blocks for one key, and leaving a stale flat line untouched here
  // resurrects whatever it said on the next parse even though this patch never
  // wrote to it (#0521 review: shortening a pool that has both forms rewrote
  // the rows but left the old flat list, so a removed host came back on
  // reload). Scoped to only remove a *stray* flat line, not one this same patch
  // is also setting — callers that intentionally want both never happen; this
  // just guards against ONE of them going stale after the other form is chosen.
  for (const [key, rawVal] of Object.entries(patch)) {
    if (!isTableArray(rawVal)) continue;
    const blocks = serializeTableArray(key, rawVal);
    const withoutBlocks: string[] = [];
    // Index in `withoutBlocks` where the first removed block sat — where the
    // freshly serialized blocks go back. `-1` means the key had no blocks.
    let insertAt = -1;
    let section = "";
    let i = 0;
    // A line inside a `'''`/`"""` string is content: a `[section]`-looking line
    // there must not end the block early (#0842).
    const scan = tomlContinuationLines(result);
    while (i < result.length) {
      const stripped = scan[i] ? "" : stripTomlComment(result[i]!).trim();
      const blockHeader = stripped.match(/^\[\[([^\]]+)\]\]$/);
      if (blockHeader && blockHeader[1].trim() === key) {
        if (insertAt === -1) insertAt = withoutBlocks.length;
        i++;
        while (i < result.length) {
          const s = scan[i] ? "" : stripTomlComment(result[i]!).trim();
          if (s.startsWith("[")) break;
          i++;
        }
        continue;
      }
      const header = blockHeader ?? stripped.match(/^\[([^\]]+)\]$/);
      if (header) {
        section = header[1]!.trim();
        withoutBlocks.push(result[i]!);
        i++;
        continue;
      }
      // Same full-name resolution as the scalar/array patch loop below (a
      // root-scoped line's own identifier IS the full dotted key, e.g.
      // `remoteValidation.tailscaleHosts = […]`; a section-scoped line's leaf
      // combines with its `[section]` header to the same name).
      const kv = stripped.match(/^([A-Za-z0-9_.-]+)\s*=\s*/);
      const full = kv ? (section ? `${section}.${kv[1]}` : kv[1]!) : null;
      if (full === key) {
        i++; // drop the stray flat line for this key…
        while (i < result.length && scan[i]) i++; // …and its multi-line value
        continue;
      }
      withoutBlocks.push(result[i]!);
      i++;
    }
    if (insertAt === -1) {
      while (withoutBlocks.length && withoutBlocks[withoutBlocks.length - 1].trim() === "") {
        withoutBlocks.pop();
      }
      withoutBlocks.push(blocks);
      result = withoutBlocks;
    } else {
      // The block-skip above swallows the blank line that followed the removed
      // blocks; put one back when a table follows, so the section never butts
      // up against the next `[[…]]`.
      const next = withoutBlocks[insertAt];
      const needsSep = next !== undefined && next.trim() !== "";
      const finalKept = withoutBlocks.slice();
      finalKept.splice(insertAt, 0, ...(needsSep ? [blocks, ""] : [blocks]));
      result = finalKept;
    }
    modified = true;
  }

  // [board.columns] section keys: find or create the section header, then
  // patch entries under it. These keys use dotted notation (board.columns.draft)
  // but live indented under `[board.columns]`, not at root scope.
  const boardColKeys = Object.entries(patch).filter(([k]) => k.startsWith("board.columns."));
  if (boardColKeys.length) {
    const sectionHeader = "[board.columns]";
    const boardScan = tomlContinuationLines(result);
    let sectionIdx = result.findIndex(
      (l, i) => !boardScan[i] && stripTomlComment(l).trim() === sectionHeader,
    );
    if (sectionIdx === -1) {
      // Create the section — insert before the first existing header or at end.
      const firstHeader = result.findIndex(
        (l, i) => !boardScan[i] && stripTomlComment(l).trim().startsWith("["),
      );
      sectionIdx = firstHeader === -1 ? result.length : firstHeader;
      result.splice(sectionIdx, 0, sectionHeader, "");
      sectionIdx += 1; // skip past the header itself
      modified = true;
    }
    // Find the end of the [board.columns] section (next section header or EOF).
    let sectionEnd = result.length;
    const sectionScan = tomlContinuationLines(result);
    for (let i = sectionIdx + 1; i < result.length; i++) {
      const s = sectionScan[i] ? "" : stripTomlComment(result[i]!).trim();
      if (s.startsWith("[") && s !== sectionHeader) {
        sectionEnd = i;
        break;
      }
    }
    // Patch each board.columns.* key within the section.
    for (const [key, rawVal] of boardColKeys) {
      const shortKey = key.slice("board.columns.".length);
      const serialized = serializeTomlVal(rawVal);
      const scan = tomlContinuationLines(result);
      let found = false;
      for (let i = sectionIdx; i < sectionEnd; i++) {
        if (scan[i]) continue;
        const stripped = stripTomlComment(result[i]!).trim();
        const kv = stripped.match(/^([A-Za-z0-9_-]+)\s*=\s*/);
        if (kv && kv[1] === shortKey) {
          result[i] = `  ${shortKey} = ${serialized}`;
          found = true;
          modified = true;
          break;
        }
      }
      if (!found) {
        result.splice(sectionEnd, 0, `  ${shortKey} = ${serialized}`);
        sectionEnd += 1;
        modified = true;
      }
    }
  }

  // Scalars and plain arrays: in-place line-preserving patch. A dotted key is
  // matched BOTH as its full name at root scope (`remoteValidation.enabled = …`
  // with no section header) and as its leaf name inside the section that gives
  // it that full name (`enabled = …` under `[remoteValidation]`) — those are one
  // and the same key to parseFlatToml. Matching only the full name (the old
  // behaviour) made a section-scoped line invisible: a duplicate root line was
  // inserted instead, and the in-section line — parsed later — silently
  // overrode it, so a Settings write claimed success while the file never
  // changed (#0521 review: the host pool editor on the `[remoteValidation]`
  // block the docs tell users to paste; same latent bug for every dotted key).
  for (const [key, rawVal] of Object.entries(patch)) {
    if (isTableArray(rawVal)) continue;
    if (key.startsWith("board.columns.")) continue; // handled above
    const serialized = serializeTomlVal(rawVal);
    const dot = key.lastIndexOf(".");
    const sectionPath = dot === -1 ? "" : key.slice(0, dot);
    const leaf = dot === -1 ? key : key.slice(dot + 1);

    // Every existing line that resolves to this key, with the scope it sat in.
    // Continuation lines of a multi-line string are content, never assignments.
    const matches: Array<{ line: number; inSection: boolean }> = [];
    const scan = tomlContinuationLines(result);
    let section = "";
    for (let i = 0; i < result.length; i++) {
      if (scan[i]) continue;
      const stripped = stripTomlComment(result[i]).trim();
      const header = stripped.match(/^\[\[([^\]]+)\]\]/) ?? stripped.match(/^\[([^\]]+)\]/);
      if (header) {
        section = header[1].trim();
        continue;
      }
      if (!stripped) continue;
      const kv = stripped.match(/^([A-Za-z0-9_.-]+)\s*=\s*/);
      if (!kv) continue;
      const full = section ? `${section}.${kv[1]}` : kv[1]!;
      if (full === key) matches.push({ line: i, inSection: section !== "" });
    }

    if (matches.length > 0) {
      // Rewrite the first match in place — leaf name inside its section, full
      // dotted name at root — and drop any duplicates: two lines resolving to
      // one key is exactly how the old bug hid itself (the later line won).
      // A multi-line value's continuation lines are replaced with it, so no
      // orphaned string content is left behind.
      const first = matches[0]!;
      const indent = result[first.line].match(/^\s*/)?.[0] || "";
      let firstEnd = first.line + 1;
      while (firstEnd < result.length && scan[firstEnd]) firstEnd++;
      const removed = firstEnd - first.line - 1;
      result.splice(
        first.line,
        firstEnd - first.line,
        `${indent}${first.inSection ? leaf : key} = ${serialized}`,
      );
      for (let m = matches.length - 1; m >= 1; m--) {
        const line = matches[m]!.line;
        let end = line + 1;
        while (end < result.length && scan[end]) end++;
        result.splice(line - removed, end - line);
      }
      modified = true;
      continue;
    }

    // Not present yet: put it where a reader expects it — at the end of its
    // own section when that section exists (same key on parse, no duplicate),
    // else at root scope before the first header (appending at the very end is
    // only safe when no `[section]`/`[[array]]` follows, so a root key must
    // land before the first header to stay unambiguous).
    if (sectionPath) {
      const headerScan = tomlContinuationLines(result);
      const headerIndex = result.findIndex(
        (l, i) => !headerScan[i] && stripTomlComment(l).trim() === `[${sectionPath}]`,
      );
      if (headerIndex !== -1) {
        let end = result.length;
        for (let i = headerIndex + 1; i < result.length; i++) {
          if (!headerScan[i] && stripTomlComment(result[i]).trim().startsWith("[")) {
            end = i;
            break;
          }
        }
        let indent = "";
        for (let i = headerIndex + 1; i < end; i++) {
          const m = result[i]?.match(/^(\s+)\S/);
          if (m) {
            indent = m[1]!;
            break;
          }
        }
        result.splice(end, 0, `${indent}${leaf} = ${serialized}`);
        modified = true;
        continue;
      }
    }
    const rootScan = tomlContinuationLines(result);
    const firstHeaderIndex = result.findIndex(
      (l, i) => !rootScan[i] && stripTomlComment(l).trim().startsWith("["),
    );
    if (firstHeaderIndex === -1) {
      result.push(`${key} = ${serialized}`);
    } else {
      result.splice(firstHeaderIndex, 0, `${key} = ${serialized}`);
    }
    modified = true;
  }

  if (modified) {
    // Normalize the tail: trim any trailing blank lines and write exactly one
    // final newline. Without this, a scalar-only patch on a file that already
    // ended with a blank line (`text.split("\n")` yields a trailing "") grew
    // one empty line per save (#0682 round-trip stability).
    while (result.length && result[result.length - 1].trim() === "") result.pop();
    const output = result.join("\n") + "\n";
    const validation = validateToml(output);
    if (!validation.ok) {
      throw new Error(`Refusing to write invalid repoos.toml: ${formatTomlError(validation)}`);
    }
    writeFileSync(tomlPath, output, "utf8");
  }
}

/**
 * Absolute path of the built-in agent state sidecar (a JSON file living next
 * to the cache dir). It holds runtime state — enabled/schedule/last run — that
 * the Tech Debt Agent's server-side scheduler reads and the Agents page
 * writes; it is deliberately NOT part of repoos.toml.
 */
export function builtInAgentsPath(root: string, cacheDir?: string): string {
  return join(root, cacheDir ?? DEFAULT_CONFIG.cacheDir, "built-in-agents.json");
}

const BUILT_IN_SCHEDULES: BuiltInAgentSchedule[] = ["daily", "weekly", "manual"];

/** Coerce an unknown PATCH/read value into a sane BuiltInAgentConfig. */
export function sanitizeBuiltInAgent(value: unknown): BuiltInAgentConfig | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const out: BuiltInAgentConfig = {};
  if (typeof raw.enabled === "boolean") out.enabled = raw.enabled;
  if (typeof raw.schedule === "string" && (BUILT_IN_SCHEDULES as string[]).includes(raw.schedule)) {
    out.schedule = raw.schedule as BuiltInAgentSchedule;
  }
  if (typeof raw.lastRunAt === "string" && !Number.isNaN(Date.parse(raw.lastRunAt))) {
    out.lastRunAt = raw.lastRunAt;
  }
  if (typeof raw.cli === "string") out.cli = raw.cli;
  if (typeof raw.model === "string") out.model = raw.model;
  return out;
}

/**
 * Coerce a whole record of built-in agent state (as read from the sidecar or
 * sent via PATCH) into a safe shape. Invalid entries are dropped; a valid
 * entry with no recognized fields is dropped too.
 */
export function sanitizeBuiltInAgents(value: unknown): Record<string, BuiltInAgentConfig> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  const out: Record<string, BuiltInAgentConfig> = {};
  for (const [name, entry] of Object.entries(value)) {
    const clean = sanitizeBuiltInAgent(entry);
    if (clean && Object.keys(clean).length > 0) out[name] = clean;
  }
  return out;
}

/** Read the built-in agent state sidecar, or undefined when absent/unreadable. */
export function loadBuiltInAgentsConfig(
  root: string,
  cacheDir?: string,
): Record<string, BuiltInAgentConfig> | undefined {
  const file = builtInAgentsPath(root, cacheDir);
  try {
    if (!existsSync(file)) return undefined;
    const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
    return sanitizeBuiltInAgents(parsed);
  } catch {
    // A corrupt sidecar must never block config loading — treat as empty.
    return {};
  }
}

/** Persist the built-in agent state sidecar, creating the cache dir as needed. */
export function saveBuiltInAgentsConfig(
  root: string,
  state: Record<string, BuiltInAgentConfig>,
  cacheDir?: string,
): void {
  const file = builtInAgentsPath(root, cacheDir);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(state, null, 2) + "\n", "utf8");
}
