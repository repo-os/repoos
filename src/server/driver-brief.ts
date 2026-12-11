import { selectReadyTasks } from "../core/task-selection.js";
import { getGitWorker } from "./git-worker.js";
import { getRepoOSDb, type SessionRecord } from "../core/db.js";
import { lastStatusTransitionTime } from "./task-watchdog.js";
import { isHoldActive } from "../core/task-selection.js";
/**
 * Assemble the CTO board brief (#0731) from live server state.
 *
 * Reads the same live inputs the rest of the control plane does — the index,
 * the agent runner, the close-out job coordinator, the durable outcome store,
 * `.repoos/checks.db`, the remote validator's host status, and git history —
 * and hands a pure `DriverBriefInput` to `buildDriverBrief`.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  buildDriverBrief,
  diffConfigKeys,
  extractDriverRules,
  flattenConfig,
  type BriefCloseOutJob,
  type BriefConfigChange,
  type BriefConfigChangeSet,
  type BriefBlockedValidation,
  type BriefHostHealth,
  type BriefMergedTask,
  type BriefRule,
  type BriefRunningAgent,
  type BriefSlowRun,
  type DriverBrief,
} from "../core/driver-brief.js";
import { getCheckStore } from "../core/check-store.js";
import { inspectCrossProcessSlots, localCheckLockRoot } from "../core/cross-process-slots.js";
import { readQueueMarkers } from "../core/local-queue-marker.js";
import { heavySlotLimit } from "../core/resource-limits.js";
import { runGit } from "../core/git.js";
import { extractTaskId } from "../core/repo-log.js";
import type { RepoOSConfig } from "../core/types.js";
import type { AgentRunner } from "./agents.js";
import { pendingCloseOutJobs, type JobCoordinator } from "./integration-job.js";
import type { CloseOutOutcomeStore } from "./close-out-outcome.js";
import type { LiveIndex } from "./live-index.js";
import type { RemoteValidator } from "./remote-validation.js";
import { taskIsHeld } from "../core/task-selection.js";
import { agentSilenceCountsAsStalled } from "../core/active-task-card.js";
import {
  computeSlowRunFlags,
  type AwakeClock,
  type RemoteActiveRunInfoLike,
} from "./attention-feed.js";

export interface DriverBriefDeps {
  config: RepoOSConfig;
  index: LiveIndex;
  runner: AgentRunner;
  jobCoordinator: JobCoordinator;
  closeOutOutcomes?: CloseOutOutcomeStore;
  remoteValidator?: RemoteValidator;
  awakeClock?: () => AwakeClock;
  /** Live check runs, so a heartbeating gate is not reported as a stalled engineer. */
  taskChecks?: {
    getRuns(taskId: string): { running: boolean; lastProgressAt: string | null }[];
  };
}

/** Latest completed engineer turn determines whether an active episode crashed. */
export function latestEngineerCrash(
  sessions: Pick<
    SessionRecord,
    "sessionType" | "status" | "endedAt" | "errorReason" | "sessionId"
  >[],
  activeSince: number | null,
): { reason: string; occurrence: string } | null {
  const latest = sessions
    .filter((s) => (s.sessionType === "engineer" || s.sessionType === "task") && s.endedAt)
    .sort((a, b) => b.endedAt!.localeCompare(a.endedAt!))[0];
  if (
    !latest ||
    latest.status !== "errored" ||
    (activeSince !== null && Date.parse(latest.endedAt!) < activeSince)
  )
    return null;
  return { reason: latest.errorReason || "engineer crashed", occurrence: latest.sessionId };
}

/** Silence stall after a live check heartbeat is taken into account. */
export function runningAgentIsStalled(
  rawStalled: boolean,
  runs: { running: boolean; lastProgressAt: string | null }[] | undefined,
  nowMs: number,
): boolean {
  const live = runs?.find((run) => run.running) ?? null;
  return agentSilenceCountsAsStalled(rawStalled, live, nowMs);
}

/** Recent run history rows the brief summarises. */
const HISTORY_LIMIT = 60;
/** How many merged commits to list. */
const MERGED_LIMIT = 40;
/** How many `chore(config):` commits to name. */
const CONFIG_COMMIT_LIMIT = 12;

/** Task ids referenced by `type(NNNN):` subjects, for merged-since-tag lookup. */
interface CommitRecord {
  sha: string;
  shortSha: string;
  subject: string;
  date: string;
  taskId: string | null;
  paths: string[];
}

/** Resolve the newest tag reachable from HEAD, or null when there are none. */
async function latestTag(root: string): Promise<string | null> {
  const res = await runGit(root, ["describe", "--tags", "--abbrev=0"], 5000);
  if (res.status !== 0 || res.timedOut) return null;
  return res.stdout.trim() || null;
}

/** Read commits in `range`, oldest-last, with their first-line subject + touched paths. */
async function readCommits(root: string, range: string, limit: number): Promise<CommitRecord[]> {
  const res = await runGit(
    root,
    ["log", range, "-n", String(limit), "--pretty=format:%x1e%H%x1f%h%x1f%s%x1f%cI", "--name-only"],
    8000,
  );
  if (res.status !== 0 || res.timedOut) return [];
  const records: CommitRecord[] = [];
  for (const block of res.stdout.split("\x1e")) {
    const lines = block.split("\n");
    const header = lines[0] ?? "";
    const [sha, shortSha, subject, date] = header.split("\x1f");
    if (!sha?.trim()) continue;
    records.push({
      sha: sha.trim(),
      shortSha: (shortSha ?? "").trim() || sha.trim().slice(0, 7),
      subject: (subject ?? "").trim(),
      date: (date ?? "").trim(),
      taskId: extractTaskId((subject ?? "").trim()),
      paths: lines
        .slice(1)
        .map((l) => l.trim())
        .filter((p) => p !== ""),
    });
  }
  return records;
}

async function collectMergedSinceTag(
  root: string,
  sinceTag: string | null,
): Promise<BriefMergedTask[]> {
  const range = sinceTag ? `${sinceTag}..HEAD` : "HEAD";
  const commits = await readCommits(root, range, MERGED_LIMIT);
  return commits.map((c) => ({
    taskId: c.taskId,
    sha: c.sha,
    shortSha: c.shortSha,
    subject: c.subject,
    paths: c.paths.slice(0, 12),
  }));
}

/**
 * Config keys changed since the release baseline. The `chore(config):` commits
 * since the last tag name what moved (audit trail); `changedKeys` diffs the
 * live config against `repoos.toml` at that same baseline so the brief can
 * point at the keys themselves, not just the commits.
 */
async function collectConfigChanges(
  root: string,
  sinceTag: string | null,
  liveConfig: unknown,
): Promise<BriefConfigChangeSet> {
  const range = sinceTag ? `${sinceTag}..HEAD` : "HEAD";
  const commits = await readCommits(root, range, CONFIG_COMMIT_LIMIT * 4);
  const changes: BriefConfigChange[] = commits
    .filter((c) => c.subject.startsWith("chore(config):") && c.paths.includes("repoos.toml"))
    .slice(0, CONFIG_COMMIT_LIMIT)
    .map((c) => ({
      sha: c.sha,
      shortSha: c.shortSha,
      subject: c.subject,
      date: c.date,
    }));

  let changedKeys: string[] = [];
  if (sinceTag) {
    const show = await runGit(root, ["show", `${sinceTag}:repoos.toml`], 5000);
    if (show.status === 0 && !show.timedOut) {
      changedKeys = diffConfigKeys(
        flattenConfig(parseTomlLoose(show.stdout)),
        flattenConfig(liveConfig),
      );
    }
  }
  return { baseline: sinceTag, changes, changedKeys };
}

/**
 * Best-effort parse of a TOML config for key comparison. We only need scalars
 * and simple nesting to name changed keys — a full parser is overkill and would
 * add a runtime dependency. Returns `{}` when the text is unparseable.
 */
function parseTomlLoose(text: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  let section: Record<string, unknown> = out;
  for (const rawLine of text.split("\n")) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;
    const table = line.match(/^\[([^\]]+)\]$/);
    if (table) {
      const path = table[1]!.split(".").map((s) => s.trim().replace(/^"|"$/g, ""));
      let node = out;
      for (const part of path) {
        if (typeof node[part] !== "object" || node[part] === null) node[part] = {};
        node = node[part] as Record<string, unknown>;
      }
      section = node;
      continue;
    }
    const kv = line.match(/^([A-Za-z0-9_.-]+)\s*=\s*(.*)$/);
    if (!kv) continue;
    section[kv[1]!] = parseTomlValue(kv[2]!);
  }
  return out;
}

function parseTomlValue(raw: string): unknown {
  const v = raw.trim();
  if (v === "true") return true;
  if (v === "false") return false;
  if (/^-?\d+$/.test(v)) return Number(v);
  if (/^-?\d+\.\d+$/.test(v)) return Number(v);
  const str = v.match(/^"(.*)"$/) ?? v.match(/^'(.*)'$/);
  if (str) return str[1];
  if (v.startsWith("[") || v.startsWith("{")) {
    try {
      return JSON.parse(v.replace(/'/g, '"'));
    } catch {
      return v;
    }
  }
  return v;
}

function readAgentsMd(root: string): string {
  for (const name of ["AGENTS.md", "CLAUDE.md"]) {
    try {
      const text = readFileSync(join(root, name), "utf8");
      if (name === "CLAUDE.md" && text.trim() === "@AGENTS.md") continue;
      return text;
    } catch {
      /* try the next */
    }
  }
  return "";
}

function hostHealth(remoteValidator: RemoteValidator | undefined): BriefHostHealth[] {
  const hosts = remoteValidator?.hostStatus?.() ?? [];
  return hosts.map((h) => ({
    host: h.host,
    healthy: h.healthy,
    probed: h.probed,
    inFlight: h.inFlight,
    queued: h.queued,
    maxConcurrent: h.maxConcurrent,
    detail: h.detail ?? null,
    activeRuns: (h.activeRuns ?? []).map((r) => ({
      taskId: r.taskId,
      kind: r.kind ?? "checks",
      stage: r.stage ?? null,
      elapsedMs: r.elapsedMs ?? Math.max(0, Date.now() - Date.parse(r.startedAt)),
    })),
    queuedRuns: (h.queuedRuns ?? []).map((q) => ({
      taskId: q.taskId,
      kind: q.kind,
      host: q.host || h.host,
      position: q.position,
      ahead: q.ahead,
      waitedMs: q.waitedMs,
      blockers: q.blockers.map((b) => ({
        taskId: b.taskId,
        kind: b.kind,
        host: b.host,
        elapsedMs: b.elapsedMs,
      })),
    })),
    hungRuns: (h.hungRuns ?? []).slice(0, 5),
    loadAverage: h.serverStats?.loadAverage ?? null,
    pressureState: h.pressure?.state,
    pressureReason: h.pressure?.reason ?? null,
    pressureFix: h.pressure?.fix ?? null,
    pressureRecheck: h.pressure?.recheckCommand ?? null,
    swapUsedRatio: h.pressure?.swapUsedRatio ?? null,
    availableMemRatio: h.pressure?.availableMemRatio ?? null,
    engineerCliIssues: (h.engineerClis?.cells ?? [])
      .filter((c) => c.declared && !c.ok)
      .map((c) => ({ cli: c.cli, fix: c.fix })),
  }));
}

/** How long a queued validation may wait before the brief calls out its blocker. */
export const BLOCKED_VALIDATION_THRESHOLD_MS = 2 * 60_000;

/** Queued validations past the warning threshold, each with its blocker (#0897). */
export function collectBlockedValidations(
  remoteValidator: RemoteValidator | undefined,
): BriefBlockedValidation[] {
  const queued = remoteValidator?.queueStatus?.() ?? [];
  return queued
    .filter((q) => q.taskId !== "?" && q.waitedMs > BLOCKED_VALIDATION_THRESHOLD_MS)
    .sort((a, b) => b.waitedMs - a.waitedMs)
    .map((q) => {
      const blockers = q.blockers.map((b) => ({
        taskId: b.taskId,
        kind: b.kind,
        host: b.host,
        elapsedMs: b.elapsedMs,
      }));
      // The job that has held a slot longest (largest elapsed → oldest start)
      // is the one actually keeping this validation waiting. `blockers` carries
      // elapsed rather than start time, so elapsed is the ordering key.
      const blocking = blockers.length
        ? blockers.reduce((longest, b) => (b.elapsedMs > longest.elapsedMs ? b : longest))
        : null;
      return {
        taskId: q.taskId,
        kind: q.kind,
        host: q.host,
        position: q.position,
        ahead: q.ahead,
        waitedMs: q.waitedMs,
        blockers,
        blocking,
      };
    });
}

/** Recent slow/hung runs from history plus the in-flight detector (#0720/#0729). */
function collectRuns(deps: DriverBriefDeps): {
  total: number;
  hung: number;
  failed: number;
  slowRuns: BriefSlowRun[];
} {
  let total = 0;
  let hung = 0;
  let failed = 0;
  try {
    const rows = getCheckStore(deps.config.root, deps.config.cacheDir).list({
      limit: HISTORY_LIMIT,
    });
    total = rows.length;
    for (const r of rows) {
      if (r.outcome === "hung") hung++;
      else if (r.outcome === "fail") failed++;
    }
  } catch {
    /* visibility only — never let history break the brief */
  }

  const remoteRuns: RemoteActiveRunInfoLike[] = (
    deps.remoteValidator?.activeRemoteRuns?.() ?? []
  ).map((r) => ({
    taskId: r.taskId,
    host: r.host,
    phase: r.phase,
    scope: r.scope,
    startedAt: r.startedAt,
    stage: r.stage,
    uploadBytes: r.uploadBytes,
    uploadSeconds: r.uploadSeconds,
  }));
  const flags = computeSlowRunFlags({
    config: deps.config,
    remoteRuns,
    awakeClock: deps.awakeClock?.(),
  });
  const slowRuns: BriefSlowRun[] = flags.map((f) => ({
    taskId: f.taskId,
    label: f.kindLabel,
    elapsedMs: f.elapsedMs,
    medianMs: f.medianMs,
    ratio: f.ratio,
    machine: f.machine,
    likelyCause: f.likelyCause,
  }));
  return { total, hung, failed, slowRuns };
}

export async function assembleDriverBrief(deps: DriverBriefDeps): Promise<DriverBrief> {
  const { config, index, runner, jobCoordinator } = deps;
  const root = config.root;

  const sinceTag = await latestTag(root);

  const allTasks = index.getTasks();
  const blockers = await getGitWorker(root).dependencyBlockers(root, allTasks);
  const blockedIds = new Set(
    allTasks.filter((t) => (blockers.get(t.id)?.length ?? 0) > 0).map((t) => t.id),
  );
  const eligibleReadyTaskIds = selectReadyTasks(allTasks, {
    availableSlots: 1,
    blockedIds,
  }).eligible;
  const db = getRepoOSDb(root);
  const tasks = allTasks.map((t) => ({
    id: t.id,
    title: t.title,
    status: t.status,
    priority: t.priority,
    area: t.area ?? "",
    needsInput: t.needsInput,
    needsInputReason: t.needsInputReason,
    needsInputDetail: t.needsInputDetail,
    questions: t.questions,
    needsInputOccurrence: [
      ...(db?.getTaskSessions(t.id) ?? [])
        .filter((s) => s.sessionType === "engineer" || s.sessionType === "task")
        .map((s) => s.startedAt),
      ...Array.from(
        t.body.matchAll(/^- (\S+) · needs_input(?: \([^)]+\))? (?:dismissed|cleared)/gm),
        (m) => m[1],
      ),
    ]
      .sort()
      .at(-1),
    needsMerge: t.needsMerge,
    assignee: t.assignee,
    isArchived: t.isArchived === true,
    updatedAt: t.updated_at ?? null,
    // #0960: a `hold` tag is an equivalent spelling of the hold flag, so the
    // brief's Held section must surface tag-held tasks too — not just those
    // with the flag set. `taskIsHeld` is tag-aware; the core builder still
    // excludes an expired `holdUntil` on its own.
    isHeld: taskIsHeld(t),
    holdReason: t.holdReason,
    holdUntil: t.holdUntil,
    holdBy: t.holdBy,
    holdAt: t.holdAt,
  }));

  const tasksById = new Map(tasks.map((t) => [t.id, t]));

  const runningAgents: BriefRunningAgent[] = runner.running().map((run) => {
    const stats = runner.stats(run.id);
    return {
      taskId: run.id,
      role: "engineer",
      pid: run.pid,
      startedAt: run.startedAt,
      stalled: runningAgentIsStalled(stats.stalled, deps.taskChecks?.getRuns(run.id), Date.now()),
      lastOutputAt: stats.lastOutputAt,
    };
  });

  const allJobs = jobCoordinator.allJobs();
  const pending = pendingCloseOutJobs(allJobs);
  const pendingIndex = new Map(pending.map((j, i) => [j.taskId, i]));
  const closeOutJobs: BriefCloseOutJob[] = allJobs.map((job) => ({
    taskId: job.taskId,
    title: tasksById.get(job.taskId)?.title ?? `Task #${job.taskId}`,
    phase: job.phase,
    enqueuedAt: job.enqueuedAt ?? null,
    queuePosition: pendingIndex.get(job.taskId) ?? -1,
    reason: job.reason ?? job.debugTldr ?? null,
    failedAt: job.failedAt ?? null,
  }));

  const closeOutOutcomes = (deps.closeOutOutcomes?.list() ?? []).map((o) => ({
    taskId: o.taskId,
    outcome: o.outcome,
    at: o.finishedAt,
    reason: o.reason,
  }));

  const mergedSinceTag = await collectMergedSinceTag(root, sinceTag);
  const configChanges = await collectConfigChanges(root, sinceTag, config);
  const rules: BriefRule[] = extractDriverRules(readAgentsMd(root));

  const remoteValidator = deps.remoteValidator;
  const hosts = hostHealth(remoteValidator);
  const blockedValidations = collectBlockedValidations(remoteValidator);
  const runs = collectRuns(deps);

  const brief = buildDriverBrief({
    root,
    sinceTag,
    automationPaused: config.automation?.paused === true,
    approvalEnabled: config.approval?.enabled === true && config.automation?.paused !== true,
    mergedSinceTag,
    eligibleReadyTaskIds,
    tasks,
    runningAgents,
    closeOutJobs,
    closeOutOutcomes,
    hosts,
    blockedValidations,
    recentRuns: { total: runs.total, hung: runs.hung, failed: runs.failed },
    slowRuns: runs.slowRuns,
    configChanges,
    rules,
    localCheckSlots: {
      holders: inspectCrossProcessSlots(
        localCheckLockRoot(config.root, config.cacheDir ?? ".repoos"),
        heavySlotLimit(config),
        config.localChecks?.staleAfterMs,
      ),
      queue: readQueueMarkers(config.root, config.cacheDir ?? ".repoos")
        .filter((marker) => marker.kind === "local-check")
        .sort((a, b) => a.position - b.position),
    },
    generatedAt: new Date().toISOString(),
  });
  const runningIds = new Set(runningAgents.map((agent) => agent.taskId));
  const crashedEngineers = allTasks.flatMap((task) => {
    if (
      task.status !== "active" ||
      task.isArchived ||
      task.assignee === "human" ||
      task.needsInput ||
      isHoldActive(task) ||
      runningIds.has(task.id) ||
      runner.isPaused(task.id)
    )
      return [];
    const crash = latestEngineerCrash(
      db?.getTaskSessions(task.id) ?? [],
      lastStatusTransitionTime(task.body, "active"),
    );
    return crash ? [{ taskId: task.id, ...crash }] : [];
  });
  return { ...brief, crashedEngineers };
}
