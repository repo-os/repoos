/**
 * The agent runner: launches the repo's default coding agent against a task in
 * its worktree, tracks running processes, and supports graceful pause.
 *
 * Zero runtime deps — `node:child_process` only. Everything here is best-effort:
 * a missing CLI or a broken agent config must never crash the server or block
 * an HTTP response, so spawns are async-fired and failures surface as events.
 */
import { randomUUID } from "node:crypto";
import { spawn, execFile, type ChildProcess } from "node:child_process";
import { setPriority } from "node:os";
import {
  applyAgentRunTmpEnv,
  prepareAgentRunTmpdir,
  removeAgentRunTmpdir,
  sweepStaleAgentRunTmpdirs,
} from "../core/agent-run-tmpdir.js";
import { agentSilenceCountsAsStalled } from "../core/active-task-card.js";
import { agentSpawnErrorMessage } from "../core/agent-spawn-error.js";
import { agentBinaryEnv, resolveAgentBinary } from "../core/detect.js";
import { CURSOR_LOGIN_COMMAND } from "../core/cursor-auth.js";
import { copilotAutoTierModelArgs, enrichAgentFailureDetail } from "../core/copilot-auto-tier.js";
import { copilotNamedModelArgs } from "../core/copilot-models.js";
import { formatAgentFailure } from "../core/agent-failure.js";
import {
  patternKillWarning,
  processGroupKillSupported,
  signalProcessGroup,
} from "../core/process-group.js";
import { reapAgentTurnProcessTree, turnMarker } from "../core/run-processes.js";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { StringDecoder } from "node:string_decoder";
import type {
  Agent,
  AgentOutputEntry,
  AgentSessionStats,
  RepoOSConfig,
  SkillMeta,
  Task,
} from "../core/types.js";
import {
  classifyQueuedMessageSource,
  type QueuedMessageDetail,
} from "../core/queued-message-ui.js";
import {
  AGENT_CLIS,
  agentsForConfig,
  defaultMaxConcurrentAgents,
  loadConfig,
} from "../core/config.js";
import {
  allAllowlistPairsPaused,
  firstSelectablePair,
  isPairPaused,
  isPairSelectable,
  pairPauseInfo,
} from "../core/budget-allowlist.js";
import { pressureReason } from "../core/pressure-guard.js";
import {
  applyEngineerResourceEnv,
  installEngineerPathShims,
  prependPath,
} from "../core/engineer-resources.js";
import type { MemoryPressureProbe } from "../core/memory-pressure.js";
import { effectiveAgentCapacity, registeredEngineerCount } from "../core/global-engineers.js";
import { clearQueueMarker, writeQueueMarker } from "../core/local-queue-marker.js";
import { isProviderFailureReason } from "../core/attention.js";
import { MUSE_ENGINEER_MAX_MODEL_STEPS, MUSE_MAX_MODEL_STEPS } from "../core/agent-contract.js";
import {
  creditIdleMs,
  DegenerateOutputTracker,
  degenerateHitDetail,
  scrapeProviderFailure,
} from "../core/agent-run-health.js";
import { sanitizeSpawnArgs, stripNulBytes } from "../core/spawn-args.js";
import {
  notifyAttentionAfterSession,
  notifyAttentionAgentStalled,
  notifyAttentionAgentFailure,
  clearAttentionAgentFailure,
} from "./attention-notify.js";
import { taskWorkLink } from "./board-events.js";
import { parseTaskAreas } from "../core/areas.js";
import { commitTaskFile, fileCommittedClean, gitOutputAsync } from "../core/git.js";
import { buildIndex } from "../core/indexer.js";
import { parseTask, serializeTask, recordChange } from "../core/task.js";
import { isHoldActive } from "../core/task-selection.js";
import { holdBlocksEngineer } from "./hold-guard.js";
import { SHOT_PREVIEW_FIXTURE_IDS } from "../core/shot-fixtures.js";
import { buildStoryContext, storyContextSummary } from "../core/story-context.js";
import { getGitWorker } from "./git-worker.js";
import { unresolvedReviewFindingsBlock } from "../core/review-findings.js";
import { needsInputClearsOnNewEngineerRun } from "../core/needs-input.js";
import { ENGINEER_STOPPED_ACTIVITY } from "../core/engineer-crash-recovery.js";
import { findProviderUsageLimitInAgentOutput } from "../core/provider-usage-limit.js";
import { patchTaskFile, type TaskPatch } from "./write.js";
import { stripAnsi } from "./done.js";
import type { Logger } from "../core/logger.js";
import { getRepoOSDb, type RepoOSDb, type UsageRange } from "../core/db.js";
import { listSkills } from "./routes/helpers.js";
import { readHandoffRequest, clearHandoffRequest } from "./handoff-request.js";
import { deferHandoffStatus, deliverHandoffOutcome } from "./handoff-status.js";
import { worktreeReviewLockRefusal } from "./worktree-handoff-guard.js";
import { checkGateEngineerBusyRefusal } from "./check-gate-lock.js";
import { readProcessOwnership } from "./system.js";
import {
  adoptedActivityNote,
  collectRecordedEngineerPids,
  livePidsInRecordedGroup,
  pidAlive,
  processCommandLine,
  sameWorkdirPath,
  stopRecordedEngineerPid,
  stoppedActivityNote,
  verifyRecordedHarnessPid,
  type RecordedEngineerPid,
} from "./orphan-engineers.js";
import { knownWorkProcessLabel, type EngineerProcessState } from "../core/cto-idle-nudge.js";
import { decideQueuedMessageRecovery } from "../core/queued-message-recovery.js";
import {
  classifyPhantom,
  DEFAULT_PHANTOM_DETECT_MS,
  PHANTOM_RATE_LIMITED_NOTE,
  PHANTOM_RESTARTED_NOTE,
  recentPhantomHeals,
  runnerGroupAlive,
} from "./phantom-runner.js";
import {
  recoverTruncatedJson,
  TRUNCATION_NOTICE_PREFIX,
  type TruncatedPayload,
} from "./json-truncation.js";

/** The SSE events the runner emits. Subset of RepoEvent. */
export type AgentEvent =
  | { type: "agent.running"; id: string; at: string }
  | {
      type: "agent.exited";
      id: string;
      at: string;
      exitCode?: number | null;
      cause?: string;
      logPath?: string;
    }
  | {
      type: "board.alert";
      alert: "silentRun" | "slowRun" | "hostHang";
      taskId: string;
      cause: string;
      evidence: {
        task?: string;
        logPath?: string;
        closeOutOutcomes?: string;
        attention?: string;
      };
      at: string;
    }
  /** A start/send/chat was accepted but held for a free maxConcurrentAgents slot. */
  | {
      type: "agent.queued";
      id: string;
      at: string;
      reason?: "pressure" | "slot";
      detail?: string;
    }
  /** A queued id left the queue — about to spawn (an agent.running follows immediately). */
  | { type: "agent.dequeued"; id: string; at: string }
  | {
      type: "agent.output";
      id: string;
      entry: AgentOutputEntry;
      stream: "out" | "err";
      at: string;
    }
  | { type: "agent.stats"; id: string; stats: AgentSessionStats; at: string }
  | {
      type: "task.corrected";
      id: string;
      path: string;
      note: string;
      at: string;
    };

export const HANDOFF_READY_SIGNAL = "::repoos-handoff-ready::";

/**
 * The final instruction a pi engineer must see. pi is the driver that most often
 * ends a turn with prose and no request (#0715, #1016): the launch mission and
 * every resume turn therefore end with the same unambiguous trigger instead of
 * relying on the checklist block being remembered from the first prompt.
 */
export function piHandoffInstruction(taskId: string): string {
  return [
    "## Finish the turn",
    "",
    `When the work is complete and \`repoos check\` passes, hand off explicitly: end your reply with \`${HANDOFF_READY_SIGNAL}\` or run \`repoos mv ${taskId} review\`.`,
    "Both ask RepoOS to run the checks and move the task; neither changes the status yourself. If you are blocked, say what you need and do not hand off.",
  ].join("\n");
}

/**
 * Append the pi handoff instruction to a prompt unless it already carries the
 * signal. Used for resume turns, whose text is often just "continue" and would
 * otherwise never mention how to end the turn.
 */
export function withPiHandoffInstruction(text: string, taskId: string): string {
  if (text.includes(HANDOFF_READY_SIGNAL)) return text;
  const reminder = piHandoffInstruction(taskId);
  return text.trim() ? `${text.trim()}\n\n${reminder}` : reminder;
}

/** Dev-error detail when finalization never reached a terminal sys line (#0501). */
export const HANDOFF_FINALIZATION_INTERRUPTED_DETAIL =
  "handoff finalization was interrupted (server reload) — restart work to hand off again. " +
  "If the conversation is poisoned (the same failure repeats every turn), reset it with " +
  "`repoos start <id> --fresh`";

/** True for in-progress server finalization sys lines (not ok/failure summaries). */
export function isHandoffFinalizationProgressSysLine(text: string): boolean {
  const t = text.trim();
  return /^Server finalization: \S+/.test(t);
}

/**
 * Whether a `sys` line actually DESCRIBES A FAILURE, and so is honest to show
 * as the reason a turn exited badly (#0507).
 *
 * `lastFailureLine` falls back to the transcript's last `sys` line when stderr
 * was empty, and that fallback used to take whatever came last — including
 * ordinary progress. That is how a task killed by a deliberate stop ended up
 * reporting "Skill routing: code-review, …" or "Server finalization: check" as
 * its dev-error detail: a line that describes none of the failure that
 * happened, presented to the human as if it did. When the honest answer is
 * "we don't know", the generic message is the honest answer — better than a
 * confident wrong one.
 *
 * RepoOS's own `sys` lines lead with a status glyph, so the glyph is the
 * primary signal: `✗` is a failure, `✓`/`↻`/`·`/`→` are not. English failures
 * that arrive without a glyph (a CLI's own message parsed out of its stream) are
 * matched on vocabulary. Both directions err toward refusing: a missed match
 * only costs the specific detail, while a false positive invents one.
 */
export function sysLineDescribesFailure(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  // Progress markers RepoOS emits for the finalization pipeline — the exact
  // shape #0505 reported as a failure detail.
  if (isHandoffFinalizationProgressSysLine(t)) return false;
  const glyph = t[0];
  if (glyph === "✗" || glyph === "✖" || glyph === "×") return true;
  // An explicit success/retry marker means this line is not the failure, even
  // if its text happens to mention one ("✓ server-side handoff: check failed
  // earlier, now green").
  if (glyph === "✓" || glyph === "↻" || glyph === "→" || glyph === "·") return false;
  return /\b(?:failed|failure|error|rejected|could not|couldn't|unable to|timed out|timeout|not found|denied|unauthorized)\b/i.test(
    t,
  );
}

/**
 * Collapse arbitrary output to one bounded line for a task Activity entry.
 * Clean-exit diagnostics are pasted into frontmatter, so keep them short and
 * newline-free; the full transcript stays in the task drawer.
 */
function oneLineTail(value: string, maxChars: number): string {
  const oneLine = stripNulBytes(value).replace(/\s+/g, " ").trim();
  if (!oneLine) return "(empty)";
  return oneLine.length > maxChars ? `${oneLine.slice(0, maxChars - 1)}…` : oneLine;
}

/** True when finalization started but never recorded complete/stopped/rejected. */
export function handoffFinalizationWasInterrupted(session: Session | undefined): boolean {
  if (!session) return false;
  let started = false;
  let terminal = false;
  for (const line of session.lines) {
    const text =
      "type" in line && line.type === "sys"
        ? line.d
        : "s" in line && line.s === "sys"
          ? line.d
          : undefined;
    if (!text) continue;
    if (
      text.includes("Server finalization started") ||
      text.includes("Recovering pending handoff")
    ) {
      started = true;
    }
    if (
      text.includes("Server finalization complete") ||
      text.includes("Server finalization stopped") ||
      text.includes("server-side handoff rejected") ||
      text.includes("server-side handoff failed")
    ) {
      terminal = true;
    }
  }
  return started && !terminal;
}

/**
 * The exact line a sandboxed agent emits to request ITS managed preview
 * (#0121). Like the handoff signal, it is an output-only intent: the agent
 * never touches localhost or picks a port — the runner binds it to the live
 * run and the server starts/probes the preview on the agent's behalf.
 */
export const PREVIEW_REQUEST_SIGNAL = "::repoos-preview-request::";

/**
 * The transcript marker appended when a user interrupts an in-flight AI chat
 * response. Shared so the runner and the CTO manager (and tests) never drift.
 */
export const INTERRUPTED_MARKER = "— response interrupted —";

/** A capability minted by the runner for one completed agent turn. */
export interface AgentHandoffRequest {
  taskId: string;
  runId: string;
  branch: string;
  workdir: string;
  sessionId?: string;
}

/** A capability minted when a clean turn requested its managed preview (#0121). */
export interface AgentPreviewRequest {
  taskId: string;
  runId: string;
  branch: string;
  workdir: string;
  sessionId?: string;
}

export interface StartResult {
  ok: boolean;
  pid?: number;
  /** True when the request was rejected because a turn is already running. */
  busy?: boolean;
  /** True when accepted but held for a free slot under maxConcurrentAgents — it will spawn once one frees. */
  queued?: boolean;
  reason?: string;
}

export interface StopResult {
  stopped: boolean;
  reason?: string;
}

export interface RunningAgentInfo {
  id: string;
  pid: number;
  startedAt: string;
  /** Server time of the last streamed output line for this turn, if any (#0719). */
  lastOutputAt?: string | null;
  /** Working directory the agent runs in (worktree path, or repo root). */
  workdir?: string;
  /** This turn's run id, for the orphaned run-process reaper (#1134). */
  runId?: string;
  /** `REPOOS_TURN_MARKER` value inherited by every descendant (#1134). */
  turnMarker?: string;
}

/** A turn that recently exited (#0540) — the `/agents` "recently finished" tail. */
export interface FinishedAgentInfo {
  /** Task id, or a synthetic chat/review session key. */
  id: string;
  /** When the turn exited. */
  at: string;
  /** False when the turn ended in error (including a deliberate stop). */
  clean: boolean;
}

interface Entry {
  /** Process exit observed; session capture is still being finalized. */
  finalizing?: boolean;
  /** Undefined for an entry adopted after this server process started. */
  proc?: ChildProcess;
  startedAt: string;
  workdir?: string;
  killTimer?: ReturnType<typeof setTimeout>;
  /** The task being worked on (start turns only — resume turns have none). */
  task?: Task;
  branch: string;
  runId: string;
  handoffRequested: boolean;
  /**
   * #0507: set when the server or a human deliberately stopped this turn
   * (the task left `active`, Stop work, Stop MTD, an interrupted chat
   * response). A process killed that way did not fail — it was told to stop —
   * so `cleanup()` must not escalate it into a dev error, a `dev_error_count`
   * bump or a needs-input flag. That mislabelling is what put "needs input"
   * next to "waiting for human" on #0505, a task whose reviewer had passed.
   */
  intentionalStop?: boolean;
  /** Whether the agent requested its managed preview during this run (#0121). */
  previewRequested: boolean;
  /** A review-fix follow-up keeps the worktree's last committed review state. */
  skipBoardDivergence?: boolean;
  /**
   * True for a durable REVIEW turn (0288). Set when the entry is spawned
   * through the review path so cleanup() can (a) skip its own DB session
   * recording (ReviewManager owns that) and (b) fire `onReviewDone` on
   * completion — including for entries re-attached after a reload.
   */
  review?: boolean;
  /** Which kind of review turn: "run" (fresh report) or "chat" (follow-up). */
  reviewKind?: "run" | "chat";
  /**
   * For adopted entries (0214): the PID to poll for liveness. When non-null
   * the stall checker periodically verifies the PID is still alive and cleans
   * up if it died.
   */
  adoptedPid?: number;
  /** Pollers reading the durable stdout/stderr logs into the live transcript. */
  tailers?: { timer: ReturnType<typeof setInterval>; drain: () => void; flush: () => void }[];
  /**
   * Session ids present before a Crush turn spawned (`crush session list
   * --json`). Crush prints no session id during a run; after exit we diff this
   * against a fresh listing to name exactly this turn's session. Undefined for
   * other engines and for an entry adopted after a reload (where no baseline
   * was captured — the id is then left unset rather than guessed).
   */
  crushSessionsBefore?: string[];
  /**
   * PID of this turn's process-group leader (`detached` spawn on POSIX). Used to
   * reap helper subprocesses without touching the rest of the machine (#0675).
   */
  processGroupLeader?: number;
  /**
   * Turn ended by RepoOS health checks (#0678) — controls cleanup escalation
   * and one-shot degenerate retries.
   */
  abortKind?: "provider-failure" | "degenerate-output" | "degenerate-retry";
  /** Which degenerate-output rule tripped, with an excerpt (#0718). */
  degenerateDetail?: string;
  /** When `abortKind` is `degenerate-retry`, respawn after cleanup. */
  degenerateRetry?: {
    task: Task;
    agent: Agent;
    branch: string;
    cwd: string;
  };
  /**
   * #1015: this turn was ended because a human message sat queued behind a
   * silent engineer (`recoverSilentEngineerWithQueuedMessage`). The end is not
   * a failure — `finalizeTurn` must not escalate it or hand it to crash
   * recovery, and must deliver the queued message to the resumed engineer.
   */
  interruptedForQueuedMessage?: boolean;
}

/**
 * Durable agent registry entry persisted to .repoos/agents.json (0214).
 * Survives a server restart so the new process can re-attach to in-flight agent
 * children by PID and resume streaming from their log files.
 */
interface DurableRegistryEntry {
  taskId: string;
  pid: number;
  workdir: string;
  branch: string;
  runId: string;
  /**
   * Basename for the durable stdout/stderr pair. Review retries use a unique
   * stem so starting a new review cannot overwrite a prior attempt's raw
   * diagnostics. Absent means the legacy taskId-based filenames.
   */
  logStem?: string;
  /** "review" marks a durable review turn so a restart re-attaches as one (0288). */
  kind?: "engineer" | "review";
  /** Which review variant the turn is (run vs chat), for completion handling. */
  reviewKind?: "run" | "chat";
  /** Spawn PID used as the POSIX process-group leader (#0675, #0837). */
  processGroupLeader?: number;
}

interface DurableRegistry {
  entries: DurableRegistryEntry[];
}

/** Line-buffered transcript for one task, retained across turns and pause. */
interface Session {
  lines: AgentOutputEntry[];
  pending: string;
  bytes: number;
  workdir?: string;
  sessionId?: string;
  task?: Task;
  branch?: string;
  /** Agent name (e.g., "engineer", "reviewer", "Ross"). */
  agent?: string;
  /** Model name (e.g., "big pickle", "default"). */
  model?: string;
  /** CLI that ran the last turn (e.g. "codex", "opencode") — crash attribution (#0869). */
  cli?: string;
  /** Which session engine parses the CLI output into AgentOutputEntry cards. */
  engine:
    | "opencode"
    | "claude"
    | "copilot"
    | "qwen"
    | "codex"
    | "kiro"
    | "cursor"
    | "antigravity"
    | "crush"
    | "pi"
    | "muse"
    | "plain";
  /** Cumulative ms across completed turns — excludes any turn in flight (0080). */
  accumulatedMs: number;
  /** ISO timestamp when the session was first created (never changes). */
  createdAt?: string;
  /** ISO timestamp the current turn started, or undefined when no turn is running. */
  turnStartedAt?: string;
  /** ISO timestamp of the most recent output line, or undefined until first output. */
  lastOutputAt?: string;
  /** Best-effort cumulative input token count reported by the CLI, or undefined if never reported. */
  inputTokens?: number;
  /** Best-effort cumulative output token count reported by the CLI, or undefined if never reported. */
  outputTokens?: number;
  /** Best-effort cumulative token count reported by the CLI, or undefined if never reported. */
  tokens?: number;
  /** Best-effort cumulative cost (USD) reported by the CLI, or undefined if never reported. */
  costUsd?: number;
  /** Cumulative prompt-cache read tokens, when the CLI reports them (Phase 0). */
  cacheReadTokens?: number;
  /** Cumulative prompt-cache creation tokens, when the CLI reports them. */
  cacheCreationTokens?: number;
  /** Cumulative model round-trips ("turns") across every invocation of this session. */
  turns?: number;
  /**
   * Snapshot of inputTokens/outputTokens/tokens/costUsd/cache* taken each time
   * a new CLI process is spawned for this session (`start()` or `send()`; see
   * `captureUsageBaseline`). A claude `result` (or a running-total line)
   * reports a total scoped to THAT process only — starting back at zero — so
   * folding it straight into the session would replace/cap prior processes'
   * totals instead of adding to them (a task resumed after review, or a
   * follow-up turn, would see its cost drop back down). `applyUsage` adds
   * this baseline onto authoritative/running-total values; delta-style events
   * (already summed onto `cur`) don't need it.
   */
  usageBaseline?: {
    inputTokens: number;
    outputTokens: number;
    tokens: number;
    costUsd: number;
    cacheReadTokens: number;
    cacheCreationTokens: number;
  };
  /**
   * claude stream only (0109): a `tool_use` whose `tool_result` has not
   * arrived yet. claude emits the call and its result as separate events, so
   * the tool card is held back until the result line arrives and the entry
   * can carry name + input + output together. Flushed without output if the
   * turn ends before the result.
   */
  pendingTool?: { id: string; name: string; input?: string };
  /**
   * cursor stream only: recovery/actionable hints already surfaced for this
   * session, so a repeated CLI error (auth, permission) does not spam the
   * transcript with the same advice on every line.
   */
  cursorHints?: Set<string>;
  /** Antigravity recovery hints already surfaced for this session. */
  antigravityHints?: Set<string>;
  /** Copilot tool calls whose start/partial records are awaiting completion. */
  copilotTools?: Record<
    string,
    { tool: string; input?: string; output?: string; state?: "running" | "completed" | "error" }
  >;
  /** Muse tool calls whose intent record is awaiting the matching tool result. */
  museTools?: Record<
    string,
    { tool: string; input?: string; output?: string; state?: "running" | "completed" | "error" }
  >;
  /**
   * Muse stream only: whether assistant text already streamed via
   * `run.output.delta` fragments this turn, so the authoritative terminal
   * record's text is not recorded a second time. Reset at each terminal.
   */
  museStreamedText?: boolean;
  /**
   * Muse stream only: completed delta fragments held back because they might
   * contain or complete a handoff/preview signal. A signal split across two
   * fragments is only whole once the later fragment arrives, so holding them
   * until the terminal record keeps the raw fragments out of the transcript
   * (same model as pi's piPendingText, #0619). Flushed at the terminal record,
   * or at process cleanup on a crash.
   */
  musePendingText?: AgentOutputEntry[] /** pi tool calls whose start/update records are awaiting completion. */;
  piTools?: Record<
    string,
    { tool: string; input?: string; output?: string; state?: "running" | "completed" | "error" }
  >;
  /**
   * pi stream only: whether the current assistant message's text was already
   * streamed via completed `message_update` text blocks, so the authoritative
   * `message_end` text is not recorded a second time. Reset at each
   * `message_end`.
   */
  piStreamedText?: boolean;
  /**
   * pi stream only: completed `message_update` text blocks held back because
   * they might contain or complete a handoff/preview signal. A signal split
   * across two blocks is only whole once the later block arrives, so holding
   * them until `message_end` keeps the raw fragments out of the transcript
   * (#0619). Flushed at `message_end`, or at process cleanup on a crash.
   */
  piPendingText?: AgentOutputEntry[];
  /** The first permission denial seen this turn (detectPermissionDenial). */
  permissionDenial?: string;
  /**
   * The most recent payload this session saw cut mid-serialisation (#0442),
   * or undefined when the stream has parsed cleanly throughout. `recovered`
   * counts the events salvaged from it: zero means the payload yielded nothing
   * usable, so the turn is marked failed at exit rather than read as a clean
   * finish. Later turns overwrite it — it records the latest cut, not a tally.
   */
  truncation?: { bytes: number; recovered: number };
  /** The current Antigravity turn's terminal result, if one has arrived. */
  antigravityTerminal?: "success" | "failure";
  /**
   * Edge-detection only, not part of the public stats shape: whether the last
   * `agent.stats` snapshot we pushed already reported `stalled: true`, so the
   * periodic check emits exactly once per stall (not every tick) and output
   * arriving after a stall clears it exactly once too.
   */
  stalledEmitted: boolean;
  /** Awake-time silence accumulated across stall ticks (#0678). */
  silentAwakeMs: number;
  lastStallTickMs: number;
  degenerate: DegenerateOutputTracker;
  /** True after one automatic degenerate-output retry this turn episode. */
  degenerateRetried: boolean;
  /** Provider failure text captured from the stream before exit. */
  providerFailureDetail?: string;
}

const now = (): string => new Date().toISOString();

/** Hard cap on a session transcript (drop oldest lines beyond this). */
const OUTPUT_CAP_BYTES = 256 * 1024;

/** Path to the durable agent registry (0214). */
function registryPath(cacheDir: string): string {
  return join(cacheDir, "agents.json");
}

/** Path to the pending-handoffs store (#0235). */
function pendingHandoffsPath(cacheDir: string): string {
  return join(cacheDir, "pending-handoffs.json");
}

/** On-disk pending handoff store: keyed by taskId, newer runs supersede older ones. */
interface PendingHandoffStore {
  requests: AgentHandoffRequest[];
}

/** Read the pending handoff store; returns empty when missing or corrupted. */
function readPendingHandoffs(cacheDir: string): PendingHandoffStore {
  try {
    const raw = readFileSync(pendingHandoffsPath(cacheDir), "utf8");
    const parsed = JSON.parse(raw) as Partial<PendingHandoffStore>;
    if (Array.isArray(parsed.requests)) {
      return {
        requests: parsed.requests.filter(
          (r) =>
            typeof r.taskId === "string" &&
            typeof r.runId === "string" &&
            typeof r.branch === "string" &&
            typeof r.workdir === "string",
        ),
      };
    }
  } catch {
    /* missing or corrupt — start fresh */
  }
  return { requests: [] };
}

/** Persist the pending handoff store atomically (best-effort). */
function writePendingHandoffs(cacheDir: string, store: PendingHandoffStore): void {
  try {
    mkdirSync(cacheDir, { recursive: true });
    const file = pendingHandoffsPath(cacheDir);
    const temp = `${file}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
    try {
      writeFileSync(temp, JSON.stringify(store, null, 2), "utf8");
      renameSync(temp, file);
    } finally {
      if (existsSync(temp)) unlinkSync(temp);
    }
  } catch {
    /* best-effort */
  }
}

/** Path to the persisted queued-message store (#0821). */
function queuedMessagesPath(cacheDir: string): string {
  return join(cacheDir, "queued-messages.json");
}

/** One message queued for a busy task/chat, durable across restarts (#0821). */
interface QueuedMessageRecord {
  text: string;
  agent: Agent;
  opts: {
    resumePreamble?: string;
    skipBoardDivergence?: boolean;
    cwd?: string;
    emitHumanTurn?: boolean;
    /** Automatic advisory message (CTO nudge) — never blocks a handoff. */
    automatic?: boolean;
  };
  queuedAt: string;
}

/** On-disk queued-message store: keyed by task id or chat session key. */
interface QueuedMessageStore {
  entries: Array<{ id: string; messages: QueuedMessageRecord[] }>;
}

/** Read the queued-message store; returns empty when missing or corrupted. */
function readQueuedMessages(cacheDir: string): QueuedMessageStore {
  try {
    const raw = readFileSync(queuedMessagesPath(cacheDir), "utf8");
    const parsed = JSON.parse(raw) as Partial<QueuedMessageStore>;
    if (Array.isArray(parsed.entries)) {
      const entries = parsed.entries
        .filter((e) => typeof e?.id === "string" && Array.isArray(e?.messages))
        .map((e) => ({
          id: e.id,
          messages: e.messages.filter(
            (m) =>
              typeof m?.text === "string" &&
              typeof m?.queuedAt === "string" &&
              typeof (m as { agent?: unknown })?.agent === "object",
          ),
        }))
        .filter((e) => e.messages.length > 0);
      return { entries };
    }
  } catch {
    /* missing or corrupt — start fresh */
  }
  return { entries: [] };
}

/** Persist the queued-message store atomically (best-effort). */
function writeQueuedMessages(cacheDir: string, store: QueuedMessageStore): void {
  try {
    mkdirSync(cacheDir, { recursive: true });
    const file = queuedMessagesPath(cacheDir);
    const temp = `${file}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
    try {
      writeFileSync(temp, JSON.stringify(store, null, 2), "utf8");
      renameSync(temp, file);
    } finally {
      if (existsSync(temp)) unlinkSync(temp);
    }
  } catch {
    /* best-effort */
  }
}

/** Read the durable registry; returns empty when missing or corrupted. */
function readRegistry(cacheDir: string): DurableRegistry {
  try {
    const raw = readFileSync(registryPath(cacheDir), "utf8");
    const parsed = JSON.parse(raw) as Partial<DurableRegistry>;
    if (Array.isArray(parsed.entries)) {
      return {
        entries: parsed.entries.filter(
          (e) =>
            typeof e.taskId === "string" &&
            typeof e.pid === "number" &&
            typeof e.workdir === "string",
        ),
      };
    }
  } catch {
    /* missing or corrupt — start fresh */
  }
  return { entries: [] };
}

/** Persist the durable registry atomically (best-effort). */
function writeRegistry(cacheDir: string, registry: DurableRegistry): void {
  try {
    mkdirSync(cacheDir, { recursive: true });
    const file = registryPath(cacheDir);
    const temp = `${file}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
    try {
      writeFileSync(temp, JSON.stringify(registry, null, 2), "utf8");
      renameSync(temp, file);
    } finally {
      if (existsSync(temp)) unlinkSync(temp);
    }
  } catch {
    /* best-effort */
  }
}

/**
 * Default silence window before a still-running turn is flagged as possibly
 * stalled (0080). Conservative on purpose: silence alone is never proof of a
 * hang (the agent could just be thinking through a slow step), so this only
 * fires a neutral "may be stalled" warning, never a definitive "it's dead."
 * `AgentRunner`'s constructor accepts an override for tests.
 */
export const DEFAULT_STALL_TIMEOUT_MS = 90_000;

/**
 * Best-effort usage/cost extraction from one raw output line. Tries a JSON
 * parse first (codex `--json` usage events, opencode payloads carrying usage)
 * and falls back to plain-text patterns (the kind of human-readable summary
 * claude/qwen print). Returns only the fields it actually found — this must
 * never fabricate a number for a CLI that reports nothing.
 */
export interface ExtractedUsage {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  costUsd?: number;
  /** Input tokens served from the provider's prompt cache (~10% price). */
  cacheReadTokens?: number;
  /** Input tokens written to the prompt cache this turn (~125% price). */
  cacheCreationTokens?: number;
  /**
   * True when parsed from a terminal turn-summary event (claude's
   * `type:"result"`) — its numbers are authoritative for the whole turn and
   * should OVERWRITE the running figures, not fold via Math.max. Without this
   * a transient mid-stream `input_tokens` latches high and never comes down
   * (e.g. #0310 showed "177k tokens" when the real non-cached input was 236).
   */
  authoritative?: boolean;
  /** Antigravity result metadata is cumulative across a conversation. */
  cumulative?: boolean;
  /**
   * True when parsed from a per-round-trip event (opencode's `step_finish`),
   * whose token/cost figures are DELTAS for that one model call — NOT a running
   * total and NOT authoritative. Folds by SUM, like `turns`. Without this,
   * `Math.max` folding keeps only the single largest step and undercounts a
   * multi-step opencode session ~5-15x on input and cache-read tokens (a
   * 17-step reviewer run stored ~34k cache-read instead of the real ~500k).
   */
  deltas?: boolean;
  /**
   * Model round-trips (agent "turns") this line accounts for — claude's
   * `num_turns` from a `result` event, or 1 per opencode `step_finish`. Always
   * a DELTA: folds by SUM (not max/overwrite), so multi-invocation sessions
   * accumulate. `undefined` when the CLI reports nothing countable.
   */
  turns?: number;
}

export function extractUsage(raw: string): ExtractedUsage {
  const out: ExtractedUsage = {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object") {
      const obj = parsed as Record<string, unknown>;
      // pi's `message_update` carries a cumulative-for-response `usage` that is
      // duplicated on the authoritative `message_end`; counting both would
      // double every response. Only `message_end` usage is consumed (see
      // findUsage's `input`/`totalTokens` normalization for pi's naming) and
      // each message is summed as a per-response delta.
      const piMessageUpdate = obj.type === "message_update";
      if (!piMessageUpdate) {
        const inputTokens = inputTokensFromObject(obj);
        if (inputTokens !== undefined) out.inputTokens = inputTokens;
        const outputTokens = outputTokensFromObject(obj);
        if (outputTokens !== undefined) out.outputTokens = outputTokens;
        const totalTokens = tokensFromObject(obj);
        if (totalTokens !== undefined) out.totalTokens = totalTokens;
        const cost = costFromObject(obj);
        if (cost !== undefined) out.costUsd = cost;
        const cache = cacheTokensFromObject(obj);
        if (cache.cacheReadTokens !== undefined) out.cacheReadTokens = cache.cacheReadTokens;
        if (cache.cacheCreationTokens !== undefined)
          out.cacheCreationTokens = cache.cacheCreationTokens;
        const turns = turnsFromObject(obj);
        if (turns !== undefined) out.turns = turns;
      }
      // pi's per-message `usage` is that response's own total, not a running
      // session total — sum message_end records across a tool loop.
      if (obj.type === "message_end") out.deltas = true;
      // muse's terminal `run.usage` record reports this process's turn totals
      // under `payload.models[]` (one entry per model used). Each `exec` is
      // one turn, so these figures are authoritative for the turn: overwrite
      // via the usage baseline, like claude's `result`. No cost field exists
      // (only a subscription-allowance window), so cost stays unreported.
      if (obj.payload_type === "run.usage" && obj.payload && typeof obj.payload === "object") {
        const models = (obj.payload as Record<string, unknown>).models;
        if (Array.isArray(models)) {
          let input = 0;
          let output = 0;
          let cached = 0;
          let calls = 0;
          let seen = false;
          for (const m of models) {
            if (!m || typeof m !== "object") continue;
            const r = m as Record<string, unknown>;
            if (typeof r.input_tokens === "number") {
              input += r.input_tokens;
              seen = true;
            }
            if (typeof r.output_tokens === "number") {
              output += r.output_tokens;
              seen = true;
            }
            if (typeof r.cached_tokens === "number") cached += r.cached_tokens;
            if (typeof r.calls === "number" && r.calls > 0) calls += r.calls;
          }
          if (seen) {
            out.inputTokens = input;
            out.outputTokens = output;
            out.totalTokens = input + output;
            out.authoritative = true;
            if (cached > 0) out.cacheReadTokens = cached;
          }
          if (calls > 0) out.turns = calls;
        }
      }
      // opencode emits one `step_finish` per model round-trip; its token/cost
      // figures are that step's delta, never a running total — fold by SUM.
      if (obj.type === "step_finish" || obj.type === "step-finish") out.deltas = true;
      if (obj.event === "step_update") out.deltas = true;
      // claude's terminal turn summary — authoritative for the whole turn.
      if (obj.type === "result" && typeof obj.total_cost_usd === "number") {
        out.authoritative = true;
      }
      // Antigravity's terminal result carries the authoritative total for the
      // conversation; its step_update usage records are per-step deltas.
      if (obj.event === "result") {
        out.authoritative = true;
        out.cumulative = true;
      }
    }
  } catch {
    /* not JSON — fall through to text patterns below */
  }
  if (out.totalTokens === undefined) {
    const m =
      raw.match(/\btotal[_ ]tokens\b["'\s:=]+([\d,]+)/i) ?? raw.match(/\b([\d,]+)\s+tokens\b/i);
    if (m) {
      const n = Number(m[1].replace(/,/g, ""));
      if (Number.isFinite(n)) out.totalTokens = n;
    }
  }
  if (out.costUsd === undefined) {
    const m =
      raw.match(/total cost[:\s]+\$?([\d.]+)/i) ?? raw.match(/\bcost_usd\b["'\s:=]+\$?([\d.]+)/i);
    if (m) {
      const n = Number(m[1]);
      if (Number.isFinite(n)) out.costUsd = n;
    }
  }
  // Kiro CLI emits a credits footer on stderr: " ▸ Credits: 0.15 • Time: 12s"
  // Map credits → costUsd so the task panel shows the charge. Note: for Kiro
  // sessions, costUsd holds credits (Kiro's billing unit), not US dollars.
  if (out.costUsd === undefined) {
    const m = raw.match(/▸\s*Credits:\s*([\d.]+)/i);
    if (m) {
      const n = Number(m[1]);
      if (Number.isFinite(n)) out.costUsd = n;
    }
  }
  return out;
}

/**
 * Fold usage/cost found in a raw output line into a running total, clamped to
 * never move backward (some CLIs report a running total, some reset per turn).
 * Mirrors `AgentRunner.applyUsage` so one-shot roles aggregate the same way the
 * streaming engineer runner does. Never fabricates a number — absent fields are
 * simply left untouched.
 */
export function foldUsage(total: ExtractedUsage, raw: string): void {
  const found = extractUsage(raw);
  // Three fold modes:
  //  - authoritative (claude `result`): overwrite — the turn's real total.
  //  - deltas (opencode `step_finish`): SUM — each event is one round-trip.
  //  - otherwise (codex/claude running totals): Math.max — count up, never
  //    flicker down on a transient mid-stream figure.
  const merge = (
    key:
      | "inputTokens"
      | "outputTokens"
      | "totalTokens"
      | "costUsd"
      | "cacheReadTokens"
      | "cacheCreationTokens",
  ): void => {
    const v = found[key];
    if (v === undefined) return;
    total[key] = found.cumulative
      ? Math.max(total[key] ?? 0, v)
      : found.authoritative
        ? v
        : found.deltas
          ? (total[key] ?? 0) + v
          : Math.max(total[key] ?? 0, v);
  };
  merge("inputTokens");
  merge("outputTokens");
  merge("totalTokens");
  merge("costUsd");
  merge("cacheReadTokens");
  merge("cacheCreationTokens");
  // Turns are a per-event delta — always accumulate.
  if (found.turns !== undefined) total.turns = (total.turns ?? 0) + found.turns;
}

/**
 * Classify the cost source for a recorded session (0230). Authoritative
 * CLI-reported cost wins; Kiro is flagged as its own unit (credits), never
 * passed off as USD. A session with no reported cost is "none" — RepoOS never
 * estimates a dollar figure from token counts (#0676), so "estimate" is not a
 * source this returns.
 */
export function usageCostSource(agent: Agent, usage: { costUsd?: number }): string {
  if (usage.costUsd) return agent.cli === "kiro" ? "kiro-credits" : "extractUsage";
  return "none";
}

/**
 * Map a runner session key to the REAL task id it belongs to (0230). Engineer
 * and review sessions are keyed by the task id directly. PM chats are keyed by
 * a synthetic `pm-task-v2:<id>` id whose suffix is the actual task — attribute
 * them under that real id so PM cost/tokens aggregate per-task. Non-task chats
 * (guide, debugger, Telegram guide #0541) have no task and return null. Per-user
 * PM sessions (0248) append `::<email>` after the task id; that suffix is
 * stripped here too so cost attribution doesn't treat "<id>::<email>" as the
 * task id.
 */
export function resolveSessionTaskId(taskKey: string | undefined): string | null {
  if (!taskKey) return null;
  // Board-level chat keys belong to no task — attribute them to nothing so
  // they surface on the board panel only, never a task drawer (0331).
  if (NON_TASK_SESSION_KEYS.has(taskKey.toLowerCase())) return null;
  // Per-task Debugger chats (`debugger:<taskId>`, #0337) are a separate role,
  // not a task's engineering work — never attribute their cost/tokens to a task
  // named "debugger:<id>" (which would otherwise surface as a phantom board task).
  if (taskKey.startsWith("debugger:")) return null;
  // Telegram guide conversations (#0541) are keyed per Telegram user —
  // `tg-guide:<telegramUserId>` — repository-level Ross chats driven from
  // Telegram, unrelated to any task. The generic pass-through below would
  // otherwise record the key itself as the taskId (a phantom task), so they
  // attribute to null like every other board-level chat.
  if (taskKey.startsWith("tg-guide:")) return null;
  // Story PM chats (#0515) are keyed `pm-story-v1:<number>` (or a slug, for a
  // story with no definition file) plus an optional `::<email>`. They belong to
  // no task, and the generic `pm:` alternative below would otherwise capture
  // them and attribute their cost/tokens to a task that doesn't exist.
  if (taskKey.startsWith("pm-story-v1:")) return null;
  // Each alternative has a strict literal prefix so nothing else is captured;
  // covers the current `pm-task-v2:<id>` scheme (with or without a `::<email>`
  // per-user suffix) and the legacy `pm-task:<id>` / `pm:<id>` forms, without
  // mis-parsing their suffixes (0230 / review).
  const pm =
    taskKey.match(/^pm-task-v2:([^:]+)(?:::.*)?$/i) ??
    taskKey.match(/^pm-task:(.+)$/i) ??
    taskKey.match(/^pm:(.+)$/i);
  if (pm) return pm[1] || null;
  // Durable review sessions are keyed by `review:<taskId>` (0288); strip the
  // prefix so any DB attribution lands on the real task.
  if (/^review:/i.test(taskKey)) return taskKey.replace(/^review:/i, "") || null;
  return taskKey;
}

/**
 * Persistent session key for Ross's board-level chat. Must match the id the
 * guide client subscribes to and persists under (RepoGuideChat.vue uses
 * "repoos-guide"); a previous refactor drifted this to "__repoos-guide__",
 * which hid the guide's running/stop state from the UI.
 */
export const REPO_GUIDE_SESSION_ID = "repoos-guide";

/** Persistent session id for the Debugger's bug-paste conversation. */
export const debuggerSessionId = "__repoos-debugger__";

/**
 * Runner session keys that are conversations with board-level roles rather
 * than task-scoped work. `repoos-guide` is Ross's chat (REPO_GUIDE_SESSION_ID
 * in routes/info.ts); `__repoos-guide__` is the key a previous refactor
 * drifted to; `__repoos-debugger__` is the Debugger's chat (debuggerSessionId
 * above).
 */
const NON_TASK_SESSION_KEYS = new Set([
  REPO_GUIDE_SESSION_ID,
  "__repoos-guide__",
  debuggerSessionId,
]);

/** Exact agent-name → sessionType mappings for the built-in roles (0331). */
const EXACT_ROLE_TYPES: Record<string, string> = {
  ross: "guide",
  guide: "guide",
  "repoos guide": "guide",
  "repoos-guide": "guide",
  engineer: "engineer",
  reviewer: "reviewer",
  review: "reviewer",
  pm: "pm",
  cto: "cto",
  debugger: "debugger",
  "tech-debt": "tech-debt",
  "tech debt": "tech-debt",
};

/**
 * Classify a runner session into the role label the board's "AI usage — all
 * roles" panel groups by (0331). Exact matches on the built-in role names win
 * first: the legacy "RepoOS Guide" name used to be swallowed into "engineer"
 * because an earlier `includes("repoos")` probe ran before the guide check —
 * classify on what the agent IS, not on a substring an earlier rule grabbed.
 * Unknown names fall through ordered substring probes (guide before the rest
 * so "ross guide"-style hybrids still land right), then to "task" when the
 * session is keyed to a task at all, "chat" when it is not.
 */
export function classifySessionType(
  agentName: string | null | undefined,
  taskKey?: string,
): string {
  const name = (agentName ?? "").trim().toLowerCase();
  const exact = EXACT_ROLE_TYPES[name];
  if (exact) return exact;
  if (name.includes("guide") || name.includes("ross")) return "guide";
  if (name.includes("debugger")) return "debugger";
  if (name.includes("review")) return "reviewer";
  if (name.includes("engineer")) return "engineer";
  if (name.includes("pm")) return "pm";
  if (name.includes("cto")) return "cto";
  if (name.includes("tech")) return "tech-debt";
  return taskKey ? "task" : "chat";
}

/** Input tokens from a `usage`-shaped JSON object, or undefined if absent. */
function inputTokensFromObject(obj: Record<string, unknown>): number | undefined {
  const usage = findUsage(obj);
  if (usage && typeof usage.input_tokens === "number") return usage.input_tokens;
  return undefined;
}

/** Output tokens from a `usage`-shaped JSON object, or undefined if absent. */
function outputTokensFromObject(obj: Record<string, unknown>): number | undefined {
  const usage = findUsage(obj);
  if (usage && typeof usage.output_tokens === "number") return usage.output_tokens;
  return undefined;
}

/**
 * Locate a `usage`-shaped block: top-level (codex `usage` events and claude's
 * terminal `result`) or nested at `message.usage` (claude per-`assistant`
 * events, 0109). Also recognizes opencode's `step_finish` shape, whose tokens
 * live at `part.tokens.{total,input,output}` and cost at `part.cost` — a
 * different field layout entirely, normalized here to the `input_tokens` /
 * `output_tokens` / `total_tokens` / `cost_usd` names the callers expect.
 */
/**
 * Normalize a harness's usage object onto the `input_tokens`/`output_tokens`/
 * `total_tokens`/`cost_usd`/cache field names the extractors below read. pi
 * reports `{ input, output, totalTokens, cacheRead, cacheWrite, cost: {…} }`;
 * other engines already use the canonical names, so this is a no-op for them.
 */
function normalizeUsageShape(usage: Record<string, unknown>): Record<string, unknown> {
  if (typeof usage.input_tokens === "number" || typeof usage.total_tokens === "number") {
    return usage;
  }
  const out: Record<string, unknown> = { ...usage };
  if (typeof usage.input === "number") out.input_tokens = usage.input;
  if (typeof usage.output === "number") out.output_tokens = usage.output;
  if (typeof usage.totalTokens === "number") out.total_tokens = usage.totalTokens;
  if (typeof usage.cacheRead === "number") out.cache_read_input_tokens = usage.cacheRead;
  if (typeof usage.cacheWrite === "number") out.cache_creation_input_tokens = usage.cacheWrite;
  const cost = usage.cost;
  if (cost && typeof cost === "object") {
    const c = cost as Record<string, unknown>;
    if (typeof c.total === "number") out.cost_usd = c.total;
  }
  return out;
}

function findUsage(obj: Record<string, unknown>): Record<string, unknown> | undefined {
  if (obj.usage && typeof obj.usage === "object")
    return normalizeUsageShape(obj.usage as Record<string, unknown>);
  if (obj.result && typeof obj.result === "object") {
    const result = obj.result as Record<string, unknown>;
    if (result.usage && typeof result.usage === "object")
      return normalizeUsageShape(result.usage as Record<string, unknown>);
  }
  if (obj.step_update && typeof obj.step_update === "object") {
    const step = obj.step_update as Record<string, unknown>;
    if (step.usage && typeof step.usage === "object") return step.usage as Record<string, unknown>;
  }
  const msg = obj.message;
  if (msg && typeof msg === "object") {
    const m = msg as Record<string, unknown>;
    if (m.usage && typeof m.usage === "object")
      return normalizeUsageShape(m.usage as Record<string, unknown>);
  }
  const part = obj.part;
  if (part && typeof part === "object") {
    const p = part as Record<string, unknown>;
    const tokens = p.tokens;
    if (tokens && typeof tokens === "object") {
      const t = tokens as Record<string, unknown>;
      // opencode nests cache counts under `tokens.cache = { read, write }`.
      const cache = (t.cache && typeof t.cache === "object" ? t.cache : {}) as Record<
        string,
        unknown
      >;
      return {
        ...(typeof t.input === "number" ? { input_tokens: t.input } : {}),
        ...(typeof t.output === "number" ? { output_tokens: t.output } : {}),
        ...(typeof t.total === "number" ? { total_tokens: t.total } : {}),
        ...(typeof p.cost === "number" ? { cost_usd: p.cost } : {}),
        ...(typeof cache.read === "number" ? { cache_read_input_tokens: cache.read } : {}),
        ...(typeof cache.write === "number" ? { cache_creation_input_tokens: cache.write } : {}),
      };
    }
  }
  return undefined;
}

/**
 * Token count from a `usage`-shaped JSON object, or undefined if absent.
 *
 * Only billable input+output (or an explicit `total_tokens`) count toward the
 * headline number: claude's `cache_creation_input_tokens` / `cache_read_input_tokens`
 * bill at different rates, so summing them into the same "tokens" figure would
 * be fabricated precision (0109). The terminal `result` event reports the
 * authoritative turn total, so the running figure converges on it.
 */
function tokensFromObject(obj: Record<string, unknown>): number | undefined {
  const usage = findUsage(obj);
  if (usage) {
    if (typeof usage.total_tokens === "number") return usage.total_tokens;
    const input = typeof usage.input_tokens === "number" ? usage.input_tokens : 0;
    const output = typeof usage.output_tokens === "number" ? usage.output_tokens : 0;
    if (input || output) return input + output;
  }
  if (typeof obj.total_tokens === "number") return obj.total_tokens;
  return undefined;
}

/** Cost (USD) from a `usage`-shaped JSON object, or undefined if absent. */
function costFromObject(obj: Record<string, unknown>): number | undefined {
  // A negative cost is never real spend: OpenRouter's `auto` router lists its
  // price as -1/token ("variable"), and pi multiplies that out into a negative
  // dollar figure. Treat it as "no cost reported" so the estimate path applies.
  const valid = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;
  // claude's terminal `result` event reports the authoritative per-turn cost.
  if (valid(obj.total_cost_usd)) return obj.total_cost_usd;
  if (valid(obj.cost_usd)) return obj.cost_usd;
  const usage = findUsage(obj);
  if (usage) {
    if (valid(usage.cost_usd)) return usage.cost_usd;
    if (valid(usage.total_cost_usd)) return usage.total_cost_usd;
  }
  return undefined;
}

/**
 * Prompt-cache token counts from a `usage`-shaped object. Provider field names
 * vary; `findUsage` already normalizes opencode's `part.tokens.cache.{read,
 * write}`. Claude: `cache_read_input_tokens` / `cache_creation_input_tokens`.
 * Codex: `cached_input_tokens` (read only). All absent when a CLI reports no
 * cache figures — never fabricated.
 */
function cacheTokensFromObject(obj: Record<string, unknown>): {
  cacheReadTokens?: number;
  cacheCreationTokens?: number;
} {
  const usage = findUsage(obj);
  if (!usage) return {};
  const num = (v: unknown): number | undefined => (typeof v === "number" && v >= 0 ? v : undefined);
  const read =
    num(usage.cache_read_input_tokens) ??
    num(usage.cached_input_tokens) ??
    num(usage.cache_read_tokens);
  const creation = num(usage.cache_creation_input_tokens) ?? num(usage.cache_creation_tokens);
  const out: { cacheReadTokens?: number; cacheCreationTokens?: number } = {};
  if (read !== undefined) out.cacheReadTokens = read;
  if (creation !== undefined) out.cacheCreationTokens = creation;
  return out;
}

/**
 * Model round-trips this event accounts for (a DELTA — see ExtractedUsage.turns).
 * Only the two clear cases: claude's terminal `result` carries `num_turns` for
 * that invocation; opencode emits one `step_finish` per model round-trip. Other
 * CLIs report nothing countable yet.
 */
function turnsFromObject(obj: Record<string, unknown>): number | undefined {
  if (obj.type === "step_finish" || obj.type === "step-finish") return 1;
  // pi emits one `turn_end` per assistant turn (response + its tool calls).
  if (obj.type === "turn_end") return 1;
  if (obj.type === "result" && typeof obj.num_turns === "number" && obj.num_turns >= 0) {
    return obj.num_turns;
  }
  if (obj.event === "result" && obj.result && typeof obj.result === "object") {
    const result = obj.result as Record<string, unknown>;
    if (typeof result.num_turns === "number" && result.num_turns >= 0) return result.num_turns;
  }
  return undefined;
}

/** On-disk transcript schema. Bump when persisted fields change incompatibly. */
const SESSION_FILE_VERSION = 1;
const SESSION_WRITE_DELAY_MS = 500;
const SESSION_RETENTION_DAYS = 30;
const SESSION_RETENTION_COUNT = 1000;
/** Bound retries when queued human messages repeatedly block handoff. */
const MAX_DEFERRED_HANDOFF_RESUMES = 2;

interface PersistedSession {
  version: typeof SESSION_FILE_VERSION;
  lines: AgentOutputEntry[];
  sessionId?: string;
  engine: Session["engine"];
  workdir?: string;
  createdAt?: string;
  completedAt?: string;
  updatedAt: string;
  /** Agent config name (e.g. "engineer", "reviewer") — see Session.agent. */
  agent?: string;
  /** Model name — see Session.model. */
  model?: string;
  /** CLI that ran the last turn — see Session.cli (#0869). */
  cli?: string;
}

export interface AgentRunnerOptions {
  /** Test/embedding overrides; production defaults are the documented policy. */
  writeDelayMs?: number;
  retentionDays?: number;
  retentionCount?: number;
  now?: () => Date;
  /**
   * Injection seam for the machine pressure reading (#0900). Production leaves
   * it unset so the guard samples the real host; tests inject a fixed sample so
   * spawn behaviour never depends on the runner's swap/load.
   */
  pressureProbe?: MemoryPressureProbe;
  /** Resolve a task from the repo task index by ID. Used to populate task/branch on resume turns. */
  getTask?: (taskId: string) => Task | null;
  /** Notify the live index after the runner patches a task file (#0716). */
  onTaskFilePatched?: (absPath: string) => void;
  /**
   * An engineer turn exited with an error and no handoff signal (#0869). The
   * server records the crash and resumes the engineer (possibly on the next
   * allowlisted pair); the runner never turns a crash into a handoff.
   */
  onEngineerCrash?: (taskId: string, info: EngineerCrashInfo) => void;
  /** A clean engineer turn made progress: clear the bounded crash history (#0869). */
  onEngineerProgress?: (taskId: string) => void;
}

/** What the runner reports for a crashed engineer turn (#0869). */
export interface EngineerCrashInfo {
  cli?: string;
  model?: string;
  kind: string;
  reason: string;
  /** Full stderr/stdout from the turn, for quota detection past a misleading last line. */
  outputForLimit?: string;
}

/** Best-effort session-id extraction from agent output (opencode / claude). */
const SESSION_ID_PATTERNS: RegExp[] = [
  /"session_id"\s*:\s*"([^"]+)"/,
  /session[ \t]+id[:\s]*["']?([A-Za-z0-9][A-Za-z0-9_.-]{5,})/i,
];

/** Copilot's `--resume` only accepts the UUID emitted by its structured events. */
export function isValidCopilotSessionId(value: string | undefined): boolean {
  return Boolean(
    value &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value),
  );
}

/**
 * Which structured-event engine (if any) a session should use for a CLI. Both
 * structured engines parse newline-delimited JSON events; they differ only in
 * event shape (`part` vs `message.content[]`), so each gets its own parser
 * branch in `appendLine`.
 */
function engineForCli(cli: string): Session["engine"] {
  if (cli === "claude code") return "claude";
  if (cli === "github copilot") return "copilot";
  if (cli === "qwen code") return "qwen";
  if (cli === "codex") return "codex";
  if (cli === "kiro") return "kiro";
  if (cli === "cursor") return "cursor";
  if (cli === "antigravity") return "antigravity";
  if (cli === "crush") return "crush";
  if (cli === "pi") return "pi";
  if (cli === "muse") return "muse";
  return "opencode";
}

/**
 * One row of `crush session list --json`. Crush writes sessions to a per-cwd
 * `<cwd>/.crush/crush.db`; the list is scoped to that project directory.
 */
export interface CrushSessionSummary {
  id: string;
  /** ISO-ish modification time reported by the CLI, when present. */
  modified: string | null;
}

/** Parse `crush session list --json` output. Tolerant: malformed rows are dropped. */
export function parseCrushSessionList(raw: string): CrushSessionSummary[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const out: CrushSessionSummary[] = [];
  for (const entry of parsed) {
    if (!entry || typeof entry !== "object") continue;
    const row = entry as Record<string, unknown>;
    if (typeof row.id !== "string" || !row.id) continue;
    out.push({ id: row.id, modified: typeof row.modified === "string" ? row.modified : null });
  }
  return out;
}

/**
 * Name the session a Crush turn just created. `before` is the set of ids from
 * the pre-spawn listing; the turn's session is an id present in `after` but not
 * in `before`. Among multiple candidates (concurrent runs in the same project)
 * the most recently modified wins; a candidate with no parseable `modified`
 * falls back to its position in the (newest-first) listing. Never guesses from
 * list ordering alone: with no diff, the result is null.
 */
export function pickNewCrushSessionId(
  before: readonly string[],
  after: readonly CrushSessionSummary[],
): string | null {
  const seen = new Set(before);
  const candidates = after.filter((row) => !seen.has(row.id));
  if (candidates.length === 0) return null;
  if (candidates.length === 1) return candidates[0].id;
  let best = candidates[0];
  let bestAt = Date.parse(best.modified ?? "");
  for (const row of candidates.slice(1)) {
    const at = Date.parse(row.modified ?? "");
    if (Number.isFinite(at) && (!Number.isFinite(bestAt) || at > bestAt)) {
      best = row;
      bestAt = at;
    }
  }
  return best.id;
}

/** Usage fields Crush reports in `session show --json`'s `meta`. */
export interface CrushUsage {
  /** `prompt_tokens` (includes Crush's own system prompt + tool definitions). */
  inputTokens?: number;
  /** `completion_tokens`. */
  outputTokens?: number;
  /** `total_tokens`. */
  totalTokens?: number;
  /** `cost` — US dollars, not a credits unit. */
  costUsd?: number;
}

/** Parse `crush session show <id> --json` into a usage summary, or null. */
export function parseCrushSessionUsage(raw: string): CrushUsage | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const meta =
    parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>).meta : undefined;
  if (!meta || typeof meta !== "object") return null;
  const m = meta as Record<string, unknown>;
  const num = (v: unknown): number | undefined =>
    typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined;
  const usage: CrushUsage = {};
  const input = num(m.prompt_tokens);
  const output = num(m.completion_tokens);
  const total = num(m.total_tokens);
  const cost = num(m.cost);
  if (input !== undefined) usage.inputTokens = input;
  if (output !== undefined) usage.outputTokens = output;
  if (total !== undefined) usage.totalTokens = total;
  if (cost !== undefined) usage.costUsd = cost;
  return usage;
}

/** Run `crush session list --json` in a cwd and return its raw stdout. Null on failure. */
function execFileOutput(
  command: string,
  args: string[],
  cwd: string,
  timeout: number,
  env?: NodeJS.ProcessEnv,
): Promise<string | null> {
  return new Promise((resolve) => {
    const resolved = resolveAgentBinary(command, env ?? process.env, cwd);
    const childEnv = resolved ? agentBinaryEnv(resolved, env ?? process.env) : env;
    execFile(
      resolved ?? command,
      args,
      { cwd, encoding: "utf8", timeout, env: childEnv },
      (error, stdout) => {
        resolve(error ? null : stdout);
      },
    );
  });
}

function readCrushSessionListRaw(cwd: string): Promise<string | null> {
  return execFileOutput("crush", ["session", "list", "--json"], cwd, 5000, {
    ...process.env,
    CRUSH_CLIENT_SERVER: "0",
  });
}

/** Read the current `crush session list --json` ids for a cwd. Null on failure. */
async function readCrushSessionIds(cwd: string): Promise<string[] | null> {
  const raw = await readCrushSessionListRaw(cwd);
  if (raw === null) return null;
  return parseCrushSessionList(raw).map((row) => row.id);
}

/** Read one Crush session's usage via `crush session show <id> --json`. */
async function readCrushSessionUsage(id: string, cwd: string): Promise<CrushUsage | null> {
  const raw = await execFileOutput("crush", ["session", "show", id, "--json"], cwd, 5000, {
    ...process.env,
    CRUSH_CLIENT_SERVER: "0",
  });
  return raw ? parseCrushSessionUsage(raw) : null;
}

/**
 * Extra child-process env a harness needs for a RepoOS-managed headless run.
 * Crush's client/server mode is off unless `CRUSH_CLIENT_SERVER=1`; when on,
 * `crush run` auto-spawns a detached `crush server` and suppresses live message
 * events (one dump at the end). Force local mode explicitly so a user's exported
 * value cannot silently turn managed runs into a daemon (same rule as opencode's
 * `--standalone`, docs/agent-compatibility.md).
 */
export function harnessChildEnv(cmd: string, env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  if (cmd === "crush") env.CRUSH_CLIENT_SERVER = "0";
  return env;
}

/**
 * The signal used to stop a running harness. Crush only installs a SIGINT
 * handler (`signal.NotifyContext(ctx, os.Interrupt, os.Kill)`); SIGTERM has no
 * handler and orphans the run's tool subprocesses, while SIGINT cancels
 * gracefully and reaps them. Every other engine keeps SIGTERM.
 */
export function engineCancelSignal(engine: string | undefined): NodeJS.Signals {
  return engine === "crush" ? "SIGINT" : "SIGTERM";
}

/** The `pi --mode json` event fields we consume. */
interface PiEvent {
  type?: unknown;
  /** The session header (`{"type":"session",…,"id":"<uuid>"}`). */
  id?: unknown;
  usage?: unknown;
  assistantMessageEvent?: unknown;
  message?: { role?: unknown; content?: unknown; usage?: unknown; errorMessage?: unknown };
  toolCallId?: unknown;
  toolName?: unknown;
  args?: unknown;
  partialResult?: unknown;
  result?: unknown;
  isError?: unknown;
  errorMessage?: unknown;
}

/**
 * Flatten a pi message's `content` (an array of blocks, or a bare string) to
 * its visible text. Thinking/tool-call blocks are skipped — the transcript
 * surfaces assistant text and tool cards separately.
 */
function piMessageText(content: unknown): string | undefined {
  if (typeof content === "string") return content.trim() ? content : undefined;
  if (!Array.isArray(content)) return undefined;
  const parts: string[] = [];
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    const b = block as Record<string, unknown>;
    if (typeof b.text === "string" && b.text.trim()) parts.push(b.text);
  }
  return parts.length ? parts.join("\n") : undefined;
}

/**
 * Render a pi tool result/partial result to display text. pi wraps tool
 * output as `{ content: [{ type: "text", text }], details }`; the text blocks
 * are what a reader wants, so they win over a pretty-printed JSON dump of the
 * whole envelope.
 */
function piToolText(value: unknown): string | undefined {
  if (typeof value === "string") return value || undefined;
  if (!value || typeof value !== "object") return undefined;
  const content = (value as Record<string, unknown>).content;
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const block of content) {
      if (typeof block === "string") {
        if (block) parts.push(block);
        continue;
      }
      if (!block || typeof block !== "object") continue;
      const b = block as Record<string, unknown>;
      if (typeof b.text === "string" && b.text) parts.push(b.text);
    }
    if (parts.length) return parts.join("\n");
  }
  return toolOutputText(value);
}

/**
 * Could this accumulated pi text contain, or still complete, a runner signal?
 *
 * A line that is a prefix of a signal (`::repoos-handoff`) may be completed by
 * a later block, and a line that starts with a signal is already one — either
 * way the blocks are held until `message_end`, so a signal split across blocks
 * is recognized as a whole instead of reaching the transcript as raw
 * fragments (#0619). A plain block with no signal-like line streams at once.
 */
function piTextHoldsSignal(text: string): boolean {
  for (const line of text.split("\n")) {
    const trimmed = line.trimStart();
    if (!trimmed) continue;
    for (const signal of [HANDOFF_READY_SIGNAL, PREVIEW_REQUEST_SIGNAL]) {
      if (signal.startsWith(trimmed) || trimmed.startsWith(signal)) return true;
    }
  }
  return false;
}

/**
 * The assistant's prose in a pi text block, with any signal-bearing line
 * removed. A signal is rendered in the transcript as the trusted confirmation
 * line, but prose the assistant wrote around it must survive: for a reply like
 * `Finished.\n\n::repoos-handoff-ready::` only the signal line is replaced
 * (#0619).
 */
function piTextWithoutSignals(text: string): string {
  const kept = text.split("\n").filter((line) => {
    const trimmed = line.trimStart();
    return !(
      trimmed.startsWith(HANDOFF_READY_SIGNAL) || trimmed.startsWith(PREVIEW_REQUEST_SIGNAL)
    );
  });
  return kept.join("\n").trim();
}

export interface PiParseResult {
  entry?: AgentOutputEntry;
  sessionID?: string;
  /**
   * A completed `message_update` text block (pi's `text_end`), streamed to the
   * transcript as a whole paragraph. `appendPiLine` records it through
   * `applySignals` and marks the message's text as streamed, so the
   * authoritative `message_end` copy is not recorded a second time.
   */
  textBlock?: boolean;
  /** True when this line is an assistant `message_end` (authoritative text). */
  messageEnd?: boolean;
  toolEvent?: {
    phase: "start" | "partial" | "complete";
    id: string;
    tool?: string;
    input?: string;
    output?: string;
    error?: boolean;
  };
}

/**
 * Parse one line of pi's `--mode json` stream. pi emits strict JSONL: a
 * `session` header carrying the session id, then typed lifecycle, message,
 * tool-execution, and usage events. A `message_update` carrying a completed
 * `text_end` block is surfaced as one paragraph-sized text entry — streaming
 * per token would make the UI render a blank line between every fragment
 * (#0619). `text_delta`/`thinking_*` updates are swallowed, as is the block's
 * cumulative `usage` (consumed by `extractUsage` on the raw line, not as a
 * transcript entry); the authoritative whole message still arrives at
 * `message_end` and is used as a backfill only when no block streamed. Tool
 * activity arrives as a `tool_execution_start` / `tool_execution_end` pair
 * keyed by `toolCallId`. Returns `null` for
 * non-JSON or an unrecognized event type so callers fall back to the plain-line
 * path rather than dropping output silently.
 */
export function parsePiEvent(raw: string): PiParseResult | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const ev = parsed as PiEvent;
  const type = typeof ev.type === "string" ? ev.type : "";
  if (!type) return null;

  switch (type) {
    case "session": {
      const id = typeof ev.id === "string" && ev.id ? ev.id : undefined;
      return id ? { sessionID: id } : {};
    }
    case "message_update": {
      // Live streaming: a completed `text_end` block becomes one transcript
      // text entry so responses render as they arrive. Streaming each token
      // delta instead made the UI draw every fragment as its own paragraph
      // (#0619). The authoritative whole message also arrives at
      // `message_end`; `appendPiLine` backfills it only when no block
      // streamed. `parseOneShotLine` ignores `textBlock` and uses the full
      // `message_end` text, so one-shot report extraction is intact.
      const inner = ev.assistantMessageEvent as Record<string, unknown> | undefined;
      if (inner?.type === "text_end" && typeof inner.content === "string" && inner.content) {
        return { entry: { type: "text", text: inner.content }, textBlock: true };
      }
      return {};
    }
    case "message_end": {
      const msg = ev.message;
      if (!msg || typeof msg !== "object") return { messageEnd: true };
      const role = typeof msg.role === "string" ? msg.role : "";
      // User echoes, tool-result messages, and empty assistant turns are
      // voiceless — swallowed, never dumped as raw JSON.
      if (role && role !== "assistant") return { messageEnd: true };
      const text = piMessageText(msg.content);
      if (text) return { entry: { type: "text", text }, messageEnd: true };
      // A failed assistant turn carries no content but an `errorMessage`
      // (e.g. a provider auth error). Surface it as a system line so a run
      // that produced nothing still says why, rather than looking empty.
      const error = typeof msg.errorMessage === "string" ? msg.errorMessage.trim() : "";
      return { ...(error ? { entry: { type: "sys", d: error } } : {}), messageEnd: true };
    }
    case "tool_execution_start": {
      const id = typeof ev.toolCallId === "string" ? ev.toolCallId : "";
      if (!id) return {};
      const input = toolInputText(ev.args);
      return {
        toolEvent: {
          phase: "start",
          id,
          tool: typeof ev.toolName === "string" && ev.toolName ? ev.toolName : "tool",
          ...(input ? { input } : {}),
        },
      };
    }
    case "tool_execution_update": {
      const id = typeof ev.toolCallId === "string" ? ev.toolCallId : "";
      if (!id) return {};
      const output = piToolText(ev.partialResult);
      return { toolEvent: { phase: "partial", id, ...(output ? { output } : {}) } };
    }
    case "tool_execution_end": {
      const id = typeof ev.toolCallId === "string" ? ev.toolCallId : "";
      if (!id) return {};
      const output = piToolText(ev.result);
      return {
        toolEvent: {
          phase: "complete",
          id,
          ...(typeof ev.toolName === "string" && ev.toolName ? { tool: ev.toolName } : {}),
          ...(output !== undefined ? { output } : {}),
          ...(ev.isError === true ? { error: true } : {}),
        },
      };
    }
    // Recognized-but-voiceless lifecycle: turn/agent boundaries, queue and
    // compaction notices. Swallow them so the transcript stays readable.
    case "agent_start":
    case "agent_end":
    case "agent_settled":
    case "turn_start":
    case "turn_end":
    case "message_start":
    case "queue_update":
    case "thinking_level_changed":
    case "session_info_changed":
    case "compaction_start":
    case "compaction_end":
      return {};
    default:
      return null;
  }
}

/** The opencode `--format json` event fields we consume. */
interface OpenCodeEvent {
  type?: unknown;
  sessionID?: unknown;
  path?: unknown;
  part?: {
    text?: unknown;
    tool?: unknown;
    reason?: unknown;
    path?: unknown;
    state?: { status?: unknown; input?: unknown; output?: unknown; error?: unknown };
  };
  error?: { name?: unknown; type?: unknown; message?: unknown; data?: { message?: unknown } };
}

/**
 * Render a tool input as display text: a bash call shows its command, an
 * object input becomes pretty JSON, and strings pass through untouched.
 */
function toolInputText(input: unknown): string | undefined {
  if (typeof input === "string") return input;
  if (input === undefined || input === null) return undefined;
  if (typeof input === "object") {
    const obj = input as Record<string, unknown>;
    if (typeof obj.command === "string" && obj.command) return obj.command;
    if (typeof obj.CommandLine === "string" && obj.CommandLine) return obj.CommandLine;
    if (typeof obj.commandLine === "string" && obj.commandLine) return obj.commandLine;
    try {
      const s = JSON.stringify(obj, null, 2);
      return s && s !== "{}" ? s : undefined;
    } catch {
      return String(input);
    }
  }
  return String(input);
}

/**
 * Render a tool output as display text: strings pass through untouched and
 * object outputs become pretty JSON. Falls back to the error payload when the
 * call failed.
 */
function toolOutputText(output: unknown): string | undefined {
  if (typeof output === "string" && output) return output;
  if (output === undefined || output === null) return undefined;
  if (typeof output === "object") {
    try {
      const s = JSON.stringify(output, null, 2);
      return s && s !== "{}" ? s : undefined;
    } catch {
      return String(output);
    }
  }
  const s = String(output);
  return s ? s : undefined;
}

/**
 * True for an opencode `text` event whose text is blank (some models emit
 * `"\n"` parts between tool calls). `parseJsonEvent` returns null for these,
 * which is also its "not opencode JSON" signal, so callers use this to drop
 * the line instead of echoing the raw JSON into the transcript.
 */
export function isBlankOpencodeTextEvent(raw: string): { sessionID?: string } | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const ev = parsed as OpenCodeEvent;
  if (ev.type !== "text") return null;
  const text = ev.part?.text;
  if (typeof text !== "string" || text.trim()) return null;
  return { sessionID: typeof ev.sessionID === "string" && ev.sessionID ? ev.sessionID : undefined };
}

/**
 * Parse one line of opencode's `--format json` stream into a structured
 * transcript entry. Returns null for malformed lines and for event types we
 * don't surface (session-id, title, reasoning, …) — callers fall back to the
 * plain-line handling in those cases.
 */
export function parseJsonEvent(
  raw: string,
): { entry: AgentOutputEntry; sessionID?: string } | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const ev = parsed as OpenCodeEvent;
  const type = typeof ev.type === "string" ? ev.type : "";
  if (!type) return null;
  const sessionID = typeof ev.sessionID === "string" && ev.sessionID ? ev.sessionID : undefined;
  const part = ev.part ?? {};

  switch (type) {
    case "text": {
      const text = typeof part.text === "string" ? part.text : "";
      if (!text.trim()) return null;
      return { entry: { type: "text", text }, sessionID };
    }
    case "tool_use": {
      const tool = typeof part.tool === "string" ? part.tool : "";
      if (!tool) return null;
      const state = part.state ?? {};
      const status = typeof state.status === "string" ? state.status : undefined;
      const input = toolInputText(state.input);
      const output = toolOutputText(state.output ?? state.error);
      return {
        entry: {
          type: "tool",
          tool,
          ...(input ? { input } : {}),
          ...(output ? { output } : {}),
          ...(status ? { state: status } : {}),
        },
        sessionID,
      };
    }
    case "step_start":
      return { entry: { type: "step", kind: "start", at: now() }, sessionID };
    case "step_finish":
      return {
        entry: {
          type: "step",
          kind: "finish",
          at: now(),
          ...(typeof part.reason === "string" && part.reason ? { reason: part.reason } : {}),
        },
        sessionID,
      };
    case "error": {
      const err = ev.error ?? {};
      const data = err.data ?? {};
      // Newer opencode puts the message straight on `error.message`; older
      // builds nested it under `error.data.message`. Accept both rather than
      // falling through to `err.name` (a bare error class like
      // "provider.transport") and losing the actual text.
      const msg =
        typeof data.message === "string" && data.message
          ? data.message
          : typeof err.message === "string" && err.message
            ? err.message
            : typeof err.name === "string" && err.name
              ? err.name
              : "";
      if (!msg) return null;
      // `provider.transport` is opencode's class for a network/DNS failure
      // reaching the model provider — not a bug in the task or its code, so
      // say that plainly instead of the bare "error:" prefix.
      const prefix =
        err.type === "provider.transport"
          ? "network problem reaching the model provider, not a code issue"
          : "error";
      return { entry: { type: "sys", d: `${prefix}: ${msg}` }, sessionID };
    }
    case "file-update": {
      // Older opencode emitted file-write events directly; surface the path.
      const path =
        typeof ev.path === "string" && ev.path
          ? ev.path
          : typeof part.path === "string"
            ? part.path
            : "";
      if (!path) return null;
      return { entry: { type: "sys", d: `✎ ${path}` }, sessionID };
    }
    default:
      return null;
  }
}

/**
 * Result of parsing one line of claude code's `--output-format stream-json`
 * stream (0109). Fields are mutually exclusive:
 *
 * - `entry` — a ready-to-surface transcript entry (assistant text, a completed
 *   tool call, or a step boundary).
 * - `pendingTool` — a `tool_use` whose `tool_result` hasn't arrived yet. The
 *   line has no entry yet; the runner buffers it and emits the tool card only
 *   when the matching `tool_result` line arrives (name + input + output
 *   together).
 * - `toolResult` — a `tool_result` line to attach to the buffered tool.
 * - `sessionID` — the `system/init` event's real `session_id` field (never
 *   regex-scraped).
 *
 * `null` means the line is not a claude stream event (a non-JSON warning line,
 * unknown JSON schema, …) — callers fall back to the plain-line path.
 */
export interface ClaudeParseResult {
  entry?: AgentOutputEntry;
  sessionID?: string;
  pendingTool?: { id: string; name: string; input?: string };
  toolResult?: { id: string; content?: string; isError?: boolean };
}

/** The claude stream-json event fields we consume. */
interface ClaudeEvent {
  type?: unknown;
  subtype?: unknown;
  session_id?: unknown;
  message?: { content?: unknown };
}

/** A single block inside `message.content` (text / tool_use / tool_result / …). */
interface ClaudeContentBlock {
  type?: unknown;
  text?: unknown;
  id?: unknown;
  name?: unknown;
  input?: unknown;
  tool_use_id?: unknown;
  content?: unknown;
  is_error?: unknown;
}

/** Render a claude tool_result `content` (string or a list of text blocks). */
function toolResultText(content: unknown): string | undefined {
  if (typeof content === "string" && content) return content;
  if (Array.isArray(content)) {
    const text = content
      .filter((b): b is ClaudeContentBlock => !!b && typeof b === "object")
      .map((b) => (typeof b.text === "string" ? b.text : ""))
      .join("\n");
    return text || undefined;
  }
  if (typeof content === "object" && content !== null) {
    try {
      const s = JSON.stringify(content);
      return s && s !== "{}" ? s : undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/** A claude `assistant` event's first surfaceable content block, if any. */
function claudeAssistantEntry(
  content: ClaudeContentBlock[],
):
  | { entry: AgentOutputEntry }
  | { pendingTool: { id: string; name: string; input?: string } }
  | null {
  for (const block of content) {
    if (typeof block.type !== "string") continue;
    if (block.type === "text") {
      const text = typeof block.text === "string" ? block.text : "";
      if (!text.trim()) continue;
      return { entry: { type: "text", text } };
    }
    if (block.type === "tool_use") {
      const id = typeof block.id === "string" ? block.id : "";
      const name = typeof block.name === "string" ? block.name : "";
      if (!id || !name) continue;
      const input = toolInputText(block.input);
      return { pendingTool: { id, name, ...(input ? { input } : {}) } };
    }
    // thinking / unknown blocks are not surfaced — same policy as opencode's
    // reasoning events. Swallowed by the caller, never dumped as raw JSON.
  }
  return null;
}

/**
 * Parse one line of claude code's `--output-format stream-json` stream into a
 * structured transcript result. Mirrors `parseJsonEvent` for opencode but with
 * claude's event shapes: content is nested under `message.content[]` (not
 * `part`), the session id is a real `session_id` field on `system/init`, and
 * tool results arrive as separate `user` events. Recognized-but-voiceless
 * events (rate_limit, thinking-only assistant messages, the terminal `result`)
 * are returned without an `entry` so the runner swallows them instead of
 * dumping raw JSON into the transcript. `null` for anything else — callers
 * fall back to the plain-line path.
 */
export function parseClaudeEvent(raw: string): ClaudeParseResult | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (typeof parsed !== "object" || parsed === null) return null;
  const ev = parsed as ClaudeEvent;
  const type = typeof ev.type === "string" ? ev.type : "";
  if (!type) return null;
  const sessionID = typeof ev.session_id === "string" && ev.session_id ? ev.session_id : undefined;
  const content = Array.isArray(ev.message?.content)
    ? (ev.message.content as ClaudeContentBlock[])
    : [];

  switch (type) {
    case "system": {
      const subtype = typeof ev.subtype === "string" ? ev.subtype : "";
      if (subtype === "init") {
        // The stream's real session id lives here; the runner captures it for
        // `--resume` on follow-up turns instead of regex-scraping prose.
        return { sessionID };
      }
      if (subtype === "thinking_tokens") {
        // A thinking phase begins — a step boundary the UI renders as a start
        // marker (visually dropped in favor of a quiet timeline).
        return { entry: { type: "step", kind: "start", at: now() }, sessionID };
      }
      if (subtype === "post_turn_summary") {
        // The turn's work is done — the boundary before the `result` line.
        return { entry: { type: "step", kind: "finish", at: now() }, sessionID };
      }
      // Unknown system subtypes: swallow, don't dump.
      return { sessionID };
    }
    case "assistant": {
      const surfaced = claudeAssistantEntry(content);
      if (surfaced) return { ...surfaced, sessionID };
      // Thinking-only (or empty) assistant events are voiceless — swallow.
      return { sessionID };
    }
    case "user": {
      for (const block of content) {
        if (typeof block.type !== "string" || block.type !== "tool_result") continue;
        const id = typeof block.tool_use_id === "string" ? block.tool_use_id : "";
        if (!id) continue;
        const contentText = toolResultText(block.content);
        return {
          toolResult: {
            id,
            ...(contentText ? { content: contentText } : {}),
            ...(block.is_error === true ? { isError: true } : {}),
          },
          sessionID,
        };
      }
      return { sessionID };
    }
    case "result": {
      // Authoritative usage/cost totals — consumed by extractUsage on the raw
      // line; the `result` text duplicates the final assistant text, so it is
      // never surfaced as its own entry.
      return { sessionID };
    }
    case "rate_limit_event":
      return { sessionID };
    case "stream_event": {
      // Anthropic API streaming events wrapped by claude code CLI (0151).
      // These are intermediate streaming updates (content_block_delta,
      // content_block_stop, etc.) that are not surfaced as their own entries —
      // they are aggregated by the API layer and only the final "message" or
      // "assistant" event is rendered to the transcript. Swallow them here with
      // the session id extracted from the outer wrapper.
      const streamSessionId =
        typeof ev.session_id === "string" && ev.session_id ? ev.session_id : undefined;
      return { sessionID: streamSessionId };
    }
    default:
      return null;
  }
}

/** The Copilot CLI JSONL event fields consumed by the task transcript. */
interface CopilotEvent {
  type?: unknown;
  data?: {
    content?: unknown;
    deltaContent?: unknown;
    toolName?: unknown;
    tool?: unknown;
    arguments?: unknown;
    input?: unknown;
    result?: unknown;
    output?: unknown;
    partialOutput?: unknown;
    error?: unknown;
    message?: unknown;
    toolCallId?: unknown;
  };
  sessionId?: unknown;
}

/** Text-bearing values in Copilot tool results and error payloads. */
function copilotText(value: unknown): string | undefined {
  if (typeof value === "string" && value) return value;
  if (!value || typeof value !== "object") return undefined;
  const obj = value as Record<string, unknown>;
  for (const key of ["content", "text", "message", "error"]) {
    if (typeof obj[key] === "string" && obj[key]) return obj[key] as string;
  }
  return toolOutputText(value);
}

interface CopilotToolEvent {
  phase: "start" | "partial" | "complete";
  id: string;
  tool?: string;
  input?: string;
  output?: string;
  error?: boolean;
}

/**
 * Parse Copilot CLI's `--output-format json` JSONL stream. The CLI emits
 * lifecycle telemetry alongside assistant and tool events; lifecycle records
 * are recognized and swallowed so the Agent tab remains a useful transcript.
 */
export function parseCopilotEvent(
  raw: string,
): { entry?: AgentOutputEntry; sessionID?: string; toolEvent?: CopilotToolEvent } | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const event = parsed as CopilotEvent;
  const type = typeof event.type === "string" ? event.type : "";
  if (!type) return null;
  const data = event.data ?? {};
  const sessionID =
    typeof event.sessionId === "string" && isValidCopilotSessionId(event.sessionId)
      ? event.sessionId
      : undefined;

  if (type === "assistant.message_start") return { sessionID };
  if (type === "assistant.message_delta") return { sessionID };
  if (type === "assistant.message") {
    const text = typeof data.content === "string" ? data.content : "";
    return text ? { entry: { type: "text", text }, sessionID } : { sessionID };
  }

  if (type === "tool.execution_start") {
    const tool =
      typeof data.toolName === "string"
        ? data.toolName
        : typeof data.tool === "string"
          ? data.tool
          : "";
    if (!tool) return { sessionID };
    const input = toolInputText(data.arguments ?? data.input);
    const id = typeof data.toolCallId === "string" ? data.toolCallId : "";
    if (id)
      return { sessionID, toolEvent: { phase: "start", id, tool, ...(input ? { input } : {}) } };
    return {
      entry: { type: "tool", tool, ...(input ? { input } : {}), state: "running" },
      sessionID,
    };
  }

  if (type === "tool.execution_partial_result") {
    const id = typeof data.toolCallId === "string" ? data.toolCallId : "";
    const output = copilotText(data.partialOutput);
    return id
      ? {
          sessionID,
          toolEvent: { phase: "partial", id, ...(output ? { output } : {}) },
        }
      : { sessionID };
  }

  if (type === "tool.execution_complete") {
    const tool =
      typeof data.toolName === "string"
        ? data.toolName
        : typeof data.tool === "string"
          ? data.tool
          : "tool";
    const input = toolInputText(data.arguments ?? data.input);
    const output = copilotText(data.result ?? data.output ?? data.error);
    const id = typeof data.toolCallId === "string" ? data.toolCallId : "";
    if (id) {
      return {
        sessionID,
        toolEvent: {
          phase: "complete",
          id,
          tool,
          ...(input ? { input } : {}),
          ...(output ? { output } : {}),
          ...(data.error ? { error: true } : {}),
        },
      };
    }
    return {
      entry: {
        type: "tool",
        tool,
        ...(input ? { input } : {}),
        ...(output ? { output } : {}),
        ...(data.error ? { state: "error" } : { state: "completed" }),
      },
      sessionID,
    };
  }

  if (type === "error" || type.endsWith(".error")) {
    const message = copilotText(data.error ?? data.message ?? data);
    return message ? { entry: { type: "sys", d: `error: ${message}` }, sessionID } : { sessionID };
  }

  if (
    type === "result" ||
    type.startsWith("session.") ||
    type.startsWith("model.") ||
    type.startsWith("mcp.") ||
    // Reasoning / thinking stream events added in newer Copilot builds — all
    // internal protocol chatter that carries no transcript-surfaceable content.
    type === "assistant.reasoning_delta" ||
    type === "assistant.reasoning" ||
    type === "assistant.tool_call_delta" ||
    type === "assistant.turn_start" ||
    type === "assistant.turn_end" ||
    // Input echoed back and the idle heartbeat: the chat already shows the
    // user's own message and the assistant's turn, so surfacing these would
    // only duplicate them as "unknown protocol event" noise.
    type === "user.message" ||
    type === "assistant.idle" ||
    type === "prompt_cache_break"
  )
    return { sessionID };
  return {
    entry: {
      type: "sys",
      d: `Copilot emitted an unknown protocol event "${type}".`,
    },
    sessionID,
  };
}

/**
 * Qwen's stream-json is Claude-compatible for assistant/tool content, but
 * versions in the wild also emit the shorter `{type, content}` form. Keep
 * this adapter deliberately tolerant so a CLI upgrade cannot turn the chat
 * into a wall of JSON.
 */
export function parseQwenEvent(raw: string): ClaudeParseResult | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object") return null;
  const event = value as Record<string, unknown>;
  const sessionID =
    typeof event.session_id === "string"
      ? event.session_id
      : typeof event.sessionId === "string"
        ? event.sessionId
        : undefined;
  const type = typeof event.type === "string" ? event.type : "";
  if (!type) return null;
  const message =
    event.message && typeof event.message === "object"
      ? (event.message as Record<string, unknown>)
      : undefined;
  const content = Array.isArray(message?.content)
    ? (message.content as ClaudeContentBlock[])
    : typeof event.content === "string"
      ? [{ type: "text", text: event.content }]
      : [];
  if (type === "system" || type === "session_start" || type === "session_started") {
    return { sessionID };
  }
  if (type === "assistant" || type === "message" || type === "assistant_message") {
    const surfaced = claudeAssistantEntry(content);
    return surfaced ? { ...surfaced, sessionID } : { sessionID };
  }
  if (type === "content_block_delta" || type === "message_delta") {
    const delta =
      event.delta && typeof event.delta === "object"
        ? (event.delta as Record<string, unknown>)
        : undefined;
    const text =
      typeof delta?.text === "string"
        ? delta.text
        : typeof event.text === "string"
          ? event.text
          : "";
    return text ? { entry: { type: "text", text }, sessionID } : { sessionID };
  }
  if (type === "user") {
    for (const block of content) {
      if (block.type !== "tool_result" || typeof block.tool_use_id !== "string") continue;
      return {
        toolResult: {
          id: block.tool_use_id,
          ...(toolResultText(block.content) ? { content: toolResultText(block.content) } : {}),
          ...(block.is_error === true ? { isError: true } : {}),
        },
        sessionID,
      };
    }
  }
  if (content.length) {
    const surfaced = claudeAssistantEntry(content);
    return surfaced ? { ...surfaced, sessionID } : { sessionID };
  }
  if (["result", "turn_complete", "turn.completed", "rate_limit_event"].includes(type)) {
    return { sessionID };
  }
  return null;
}

interface CodexEventResult {
  entry?: AgentOutputEntry;
  sessionID?: string;
}

/** Parse Codex `exec --json` JSONL into the same chat cards as OpenCode. */
export function parseCodexEvent(raw: string): CodexEventResult | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object") return null;
  const event = value as Record<string, unknown>;
  const type = typeof event.type === "string" ? event.type : "";
  const sessionID =
    typeof event.thread_id === "string"
      ? event.thread_id
      : typeof event.session_id === "string"
        ? event.session_id
        : undefined;
  if (!type) return null;
  const item =
    event.item && typeof event.item === "object"
      ? (event.item as Record<string, unknown>)
      : undefined;
  if (type === "thread.started") return { sessionID };
  if (type === "item.updated" && typeof event.delta === "string") {
    return event.delta.trim()
      ? { entry: { type: "text", text: event.delta }, sessionID }
      : { sessionID };
  }
  if (type === "error" || type === "turn.failed") {
    const message =
      typeof event.message === "string"
        ? event.message
        : typeof event.error === "string"
          ? event.error
          : undefined;
    return message ? { entry: { type: "sys", d: `error: ${message}` }, sessionID } : { sessionID };
  }
  if (!item) return { sessionID };
  const itemType = typeof item.type === "string" ? item.type : "";
  if (itemType === "agent_message") {
    const text =
      typeof item.text === "string" ? item.text : typeof item.delta === "string" ? item.delta : "";
    return text.trim() ? { entry: { type: "text", text }, sessionID } : { sessionID };
  }
  if (itemType === "command_execution") {
    const command = typeof item.command === "string" ? item.command : undefined;
    const output =
      typeof item.aggregated_output === "string"
        ? item.aggregated_output
        : typeof item.output === "string"
          ? item.output
          : undefined;
    const state =
      typeof item.status === "string"
        ? item.status
        : typeof item.exit_code === "number"
          ? item.exit_code === 0
            ? "completed"
            : "error"
          : undefined;
    return {
      entry: {
        type: "tool",
        tool: "shell",
        ...(command ? { input: command } : {}),
        ...(output ? { output } : {}),
        ...(state ? { state } : {}),
      },
      sessionID,
    };
  }
  if (itemType === "file_change" || itemType === "file_changes") {
    const changes = item.changes ?? item.files;
    const detail = typeof changes === "string" ? changes : toolOutputText(changes);
    return {
      entry: { type: "tool", tool: "file changes", ...(detail ? { output: detail } : {}) },
      sessionID,
    };
  }
  return { sessionID };
}

/**
 * Cursor Agent CLI's `--output-format stream-json` is a Cursor-specific NDJSON
 * dialect: `system/init` carries `session_id`, `assistant` events nest text
 * under `message.content[]`, and tool activity arrives as separate
 * `tool_call`/`started` and `tool_call`/`completed` events keyed by `call_id`
 * (mirroring claude's call/result split). `result` is the terminal event with
 * `is_error`/`duration_ms`. Unknown event fields and future event types are
 * swallowed rather than dumped, so a Cursor upgrade cannot turn the Agent tab
 * into a wall of JSON.
 */
export interface CursorParseResult {
  entry?: AgentOutputEntry;
  sessionID?: string;
  /** Display model reported by `system/init` (informational only). */
  model?: string;
  pendingTool?: { id: string; name: string; input?: string };
  toolResult?: { id: string; output?: string; isError?: boolean };
}

/**
 * Normalize one Cursor `tool_call` payload. Cursor names the payload by tool
 * kind (`readToolCall`, `writeToolCall`, …), or uses a generic
 * `function: { name, arguments }` shape for other tools. Unknown shapes return
 * null so the event is swallowed, never rendered as raw JSON.
 */
function cursorToolCall(
  toolCall: unknown,
): { name: string; args?: unknown; result?: unknown } | null {
  if (!toolCall || typeof toolCall !== "object") return null;
  const obj = toolCall as Record<string, unknown>;
  const siblingError = obj.error;
  const withSibling = (result: unknown): unknown =>
    result ?? (siblingError !== undefined ? { error: siblingError } : undefined);
  for (const key of Object.keys(obj)) {
    if (key === "error" || key === "result") continue;
    const value = obj[key];
    if (!value || typeof value !== "object") continue;
    const v = value as Record<string, unknown>;
    if (key === "function") {
      const name = typeof v.name === "string" && v.name ? v.name : "tool";
      return { name, args: v.arguments ?? v.args, result: withSibling(v.result ?? obj.result) };
    }
    // `readToolCall` -> `read`, `writeToolCall` -> `write`, etc.
    const name = key.replace(/ToolCall$/, "") || key;
    return { name, args: v.args, result: withSibling(v.result) };
  }
  return null;
}

/** Render a Cursor tool input: prefer the file path / command over raw args. */
function cursorToolInput(args: unknown): string | undefined {
  if (args && typeof args === "object") {
    const a = args as Record<string, unknown>;
    if (typeof a.path === "string" && a.path) return a.path;
    if (typeof a.command === "string" && a.command) return a.command;
  }
  return toolInputText(args);
}

/** Extract display output / error state from a completed Cursor tool call. */
function cursorToolResult(result: unknown): { output?: string; isError?: boolean } {
  if (!result || typeof result !== "object") return {};
  const r = result as Record<string, unknown>;
  if (r.success !== undefined) {
    // Some Cursor tools report a boolean instead of an `error` sibling. An
    // explicit false is a failed card, not an opaque successful JSON payload.
    if (r.success === false) return { output: "Cursor tool reported failure", isError: true };
    if (typeof r.success === "string" && r.success) return { output: r.success };
    if (r.success && typeof r.success === "object") {
      const s = r.success as Record<string, unknown>;
      if (typeof s.content === "string" && s.content) return { output: s.content };
      const summary: Record<string, unknown> = {};
      for (const key of ["path", "linesCreated", "fileSize", "totalLines", "totalChars"]) {
        if (key in s) summary[key] = s[key];
      }
      const rendered = Object.keys(summary).length
        ? toolOutputText(summary)
        : toolOutputText(r.success);
      return { output: rendered };
    }
  }
  if (r.error !== undefined) {
    const e = r.error;
    const message =
      typeof e === "string"
        ? e
        : e && typeof e === "object" && typeof (e as Record<string, unknown>).message === "string"
          ? ((e as Record<string, unknown>).message as string)
          : toolOutputText(e);
    return { output: message, isError: true };
  }
  return { output: toolOutputText(result) };
}

/** Best-effort human message from an `error` / failed `result` event. */
function cursorErrorMessage(ev: Record<string, unknown>): string | undefined {
  if (typeof ev.message === "string" && ev.message) return ev.message;
  const err = ev.error;
  if (typeof err === "string" && err) return err;
  if (err && typeof err === "object") {
    const e = err as Record<string, unknown>;
    if (typeof e.message === "string" && e.message) return e.message;
    if (typeof e.error === "string" && e.error) return e.error;
  }
  if (ev.is_error === true && typeof ev.result === "string" && ev.result) return ev.result;
  return undefined;
}

/** Parse one line of Cursor Agent's `--output-format stream-json` NDJSON. */
export function parseCursorEvent(raw: string): CursorParseResult | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const ev = parsed as Record<string, unknown>;
  const type = typeof ev.type === "string" ? ev.type : "";
  if (!type) return null;
  const sessionID =
    typeof ev.session_id === "string" && ev.session_id
      ? ev.session_id
      : typeof ev.sessionId === "string" && ev.sessionId
        ? ev.sessionId
        : undefined;
  const withMeta = (base: CursorParseResult): CursorParseResult => ({
    ...base,
    ...(sessionID ? { sessionID } : {}),
  });

  switch (type) {
    case "system": {
      const model = typeof ev.model === "string" && ev.model ? ev.model : undefined;
      return withMeta({ ...(model ? { model } : {}) });
    }
    case "user":
      return withMeta({});
    case "assistant": {
      const message =
        ev.message && typeof ev.message === "object"
          ? (ev.message as Record<string, unknown>)
          : undefined;
      const content = Array.isArray(message?.content)
        ? (message.content as ClaudeContentBlock[])
        : [];
      for (const block of content) {
        if (block.type !== "text") continue;
        const text = typeof block.text === "string" ? block.text : "";
        if (text.trim()) return withMeta({ entry: { type: "text", text } });
      }
      return withMeta({});
    }
    case "tool_call": {
      const subtype = typeof ev.subtype === "string" ? ev.subtype : "";
      const callId =
        typeof ev.call_id === "string" && ev.call_id
          ? ev.call_id
          : typeof ev.id === "string"
            ? ev.id
            : "";
      const tool = cursorToolCall(ev.tool_call);
      if (!callId || !tool) return withMeta({});
      if (subtype === "started") {
        const input = cursorToolInput(tool.args);
        return withMeta({
          pendingTool: { id: callId, name: tool.name, ...(input ? { input } : {}) },
        });
      }
      if (subtype === "completed") {
        const { output, isError } = cursorToolResult(tool.result);
        return withMeta({
          toolResult: {
            id: callId,
            ...(output ? { output } : {}),
            ...(isError ? { isError } : {}),
          },
        });
      }
      return withMeta({});
    }
    case "error": {
      const message = cursorErrorMessage(ev);
      return withMeta(message ? { entry: { type: "sys", d: `error: ${message}` } } : {});
    }
    case "result": {
      if (ev.is_error === true) {
        const message = cursorErrorMessage(ev) ?? "Cursor run failed";
        return withMeta({ entry: { type: "sys", d: `error: ${message}` } });
      }
      return withMeta({});
    }
    default:
      // Unknown/future event types (thinking, future tools, …): swallow, never
      // dump raw JSON into the transcript.
      return withMeta({});
  }
}

/**
 * Antigravity's documented `--output-format stream-json` dialect. It is not
 * Gemini, Claude, or Cursor JSON: the protocol is an `event` envelope with
 * `init`, `step_update`, and terminal `result` records. Keep this parser
 * deliberately narrow so a CLI upgrade cannot turn a transcript into opaque
 * JSON. `surfaceResult` is used by one-shot JSON envelopes, where the final
 * response is the only text available to render.
 */
export interface AntigravityParseResult {
  entry?: AgentOutputEntry;
  sessionID?: string;
  model?: string;
  /** Set on a terminal `result` record: whether the run reported SUCCESS. */
  terminal?: "success" | "failure";
}

export function parseAntigravityEvent(
  raw: string,
  opts: { surfaceResult?: boolean } = {},
): AntigravityParseResult | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {
      entry: { type: "sys", d: "Antigravity emitted malformed JSON; the event was ignored." },
    };
  }
  if (!parsed || typeof parsed !== "object") {
    return {
      entry: { type: "sys", d: "Antigravity emitted a malformed event; the event was ignored." },
    };
  }
  const ev = parsed as Record<string, unknown>;
  const conversationID =
    typeof ev.conversation_id === "string" && ev.conversation_id ? ev.conversation_id : undefined;
  const withMeta = (base: AntigravityParseResult): AntigravityParseResult => ({
    ...base,
    ...(conversationID ? { sessionID: conversationID } : {}),
  });

  // One-shot `--output-format json` uses the same terminal envelope nested
  // nowhere, while stream-json wraps it in { event: "result", result: ... }.
  const envelope = typeof ev.status === "string" ? ev : undefined;
  const event = typeof ev.event === "string" ? ev.event : undefined;
  const result =
    event === "result" && ev.result && typeof ev.result === "object"
      ? (ev.result as Record<string, unknown>)
      : envelope;
  if (result) {
    const resultConversation =
      typeof result.conversation_id === "string" && result.conversation_id
        ? result.conversation_id
        : conversationID;
    const status = typeof result.status === "string" ? result.status.toUpperCase() : "";
    const response = typeof result.response === "string" ? result.response : "";
    const error = typeof result.error === "string" ? result.error : "";
    const duration =
      typeof result.duration_seconds === "number" && result.duration_seconds >= 0
        ? `${result.duration_seconds.toFixed(2)}s`
        : undefined;
    const turns =
      typeof result.num_turns === "number" && result.num_turns >= 0
        ? `${result.num_turns} ${result.num_turns === 1 ? "turn" : "turns"}`
        : undefined;
    const summary = [status || "UNKNOWN", duration, turns].filter(Boolean).join(" · ");
    return {
      ...(resultConversation ? { sessionID: resultConversation } : {}),
      terminal: status === "SUCCESS" ? "success" : "failure",
      ...(status !== "SUCCESS"
        ? {
            entry: {
              type: "sys",
              d: `Antigravity run ${status || "failed"}: ${error || "no response"}`,
            },
          }
        : opts.surfaceResult && response.trim()
          ? { entry: { type: "text", text: response } }
          : event === "result"
            ? {
                entry: {
                  type: "step",
                  kind: "finish",
                  ...(summary ? { reason: `Antigravity result: ${summary}` } : {}),
                },
              }
            : {}),
    };
  }

  if (event === "init") {
    const init = ev.init && typeof ev.init === "object" ? (ev.init as Record<string, unknown>) : {};
    const model = typeof init.model === "string" && init.model ? init.model : undefined;
    const initConversation =
      typeof init.conversation_id === "string" && init.conversation_id
        ? init.conversation_id
        : conversationID;
    return {
      ...(initConversation ? { sessionID: initConversation } : {}),
      ...(model ? { model } : {}),
    };
  }

  if (event === "step_update") {
    const step = ev.step_update;
    if (!step || typeof step !== "object") {
      return withMeta({
        entry: { type: "sys", d: "Antigravity emitted an invalid step_update event." },
      });
    }
    const update = step as Record<string, unknown>;
    const stepConversation =
      typeof update.conversation_id === "string" && update.conversation_id
        ? update.conversation_id
        : conversationID;
    const meta = stepConversation ? { sessionID: stepConversation } : {};
    const stepType = typeof update.step_type === "string" ? update.step_type : "";
    const delta = typeof update.text_delta === "string" ? update.text_delta : "";
    if (stepType === "agent_response" && delta)
      return { ...meta, entry: { type: "text", text: delta } };
    if (stepType === "tool") {
      const info =
        update.tool_info && typeof update.tool_info === "object"
          ? (update.tool_info as Record<string, unknown>)
          : {};
      const tool =
        typeof info.name === "string" && info.name
          ? info.name
          : typeof update.tool_name === "string"
            ? update.tool_name
            : "tool";
      const input = toolInputText(info.parameters);
      const error =
        info.error && typeof info.error === "object"
          ? (info.error as Record<string, unknown>)
          : undefined;
      const output = toolOutputText(info.output ?? error);
      return {
        ...meta,
        entry: {
          type: "tool",
          tool,
          ...(input ? { input } : {}),
          ...(output ? { output } : {}),
          ...(error ? { state: "error" } : { state: "completed" }),
        },
      };
    }
    if (update.state === "DONE" || update.state === "ACTIVE") {
      return {
        ...meta,
        entry: {
          type: "step",
          kind: update.state === "DONE" ? "finish" : "start",
          ...(typeof update.step_type === "string" ? { reason: update.step_type } : {}),
        },
      };
    }
    return meta;
  }

  return withMeta({
    entry: {
      type: "sys",
      d: `Antigravity emitted an unknown protocol event${event ? ` "${event}"` : ""}.`,
    },
  });
}

/**
 * Could this accumulated muse delta text contain, or still complete, a runner
 * signal? Same model as pi's piTextHoldsSignal (#0619): a line that is a
 * prefix of a signal may be completed by a later fragment, and a line that
 * starts with a signal already is one — either way the fragments are held
 * until the terminal record, so a signal split across fragments is recognized
 * whole instead of reaching the transcript as raw fragments.
 */
function museJoinText(entries: readonly AgentOutputEntry[]): string {
  return entries
    .map((entry) => ("type" in entry && entry.type === "text" ? entry.text : ""))
    .join("");
}

function museTextHoldsSignal(text: string): boolean {
  for (const line of text.split("\n")) {
    const trimmed = line.trimStart();
    if (!trimmed) continue;
    for (const signal of [HANDOFF_READY_SIGNAL, PREVIEW_REQUEST_SIGNAL]) {
      if (signal.startsWith(trimmed) || trimmed.startsWith(signal)) return true;
    }
  }
  return false;
}

/**
 * The assistant's prose in held muse delta fragments, with any signal-bearing
 * line removed (the signal renders as the trusted confirmation line, but prose
 * around it must survive).
 */
function museTextWithoutSignals(text: string): string {
  const kept = text.split("\n").filter((line) => {
    const trimmed = line.trimStart();
    return !(
      trimmed.startsWith(HANDOFF_READY_SIGNAL) || trimmed.startsWith(PREVIEW_REQUEST_SIGNAL)
    );
  });
  return kept.join("\n").trim();
}

export interface MuseParseResult {
  entry?: AgentOutputEntry;
  sessionID?: string;
  model?: string;
  /**
   * An incremental `run.output.delta` fragment. `appendMuseLine` streams each
   * fragment unless it might contain or complete a runner signal, and the
   * authoritative terminal text is used as a backfill only when no fragment
   * streamed.
   */
  textDelta?: boolean;
  /** True when this line is the terminal `run.terminal` record. */
  terminal?: "completed" | "failure";
  /** Model calls the turn made, from the `run.usage` record (step-cap detection). */
  usageCalls?: number;
  toolEvent?: {
    phase: "start" | "complete";
    id: string;
    tool?: string;
    /** Tool input args — absent from the muse stream today; kept for parity. */
    input?: string;
    output?: string;
    error?: boolean;
  };
}

/**
 * Parse one line of muse's `exec --json` stream. Every line is an MSP envelope
 * (`{ stream: { kind, id }, payload_type, payload }`); the shapes below are
 * the ones a 2026-11-05 live run against muse 1.4.14 produced (see
 * docs/agent-compatibility.md):
 * - the session id rides on `stream.id` (`kind: "session"`) of every record,
 *   equal to `--session-id` when one was passed;
 * - `run.model.configured` carries the resolved `model_id`;
 * - `run.output.delta` carries incremental assistant `text`;
 * - `task.lifecycle.side_effect_intent` with `operation: "tool:<name>"` opens
 *   a tool call (`idempotency_key: "tool:<call_id>"`); the matching
 *   `tool.result` (`call_id`, `text`, `correlation_facts.tool_name/outcome`)
 *   closes it (tool input args are not in the stream, so cards carry name +
 *   output only);
 * - the terminal `run.terminal` record carries the whole answer (`terminal:
 *   "completed"`) or the failure;
 * - `run.usage` carries per-turn `payload.models[]` token counts (consumed by
 *   `extractUsage` on the raw line, not as a transcript entry).
 * Returns `null` for non-JSON or a line without an envelope, so callers fall
 * back to the plain-line path rather than dropping output silently.
 */
export function parseMuseEvent(raw: string): MuseParseResult | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const ev = parsed as Record<string, unknown>;
  const stream =
    ev.stream && typeof ev.stream === "object" ? (ev.stream as Record<string, unknown>) : {};
  const payload =
    ev.payload && typeof ev.payload === "object" ? (ev.payload as Record<string, unknown>) : {};
  const sessionID =
    stream.kind === "session" && typeof stream.id === "string" && stream.id ? stream.id : undefined;
  const meta = sessionID ? { sessionID } : {};
  const payloadType = typeof ev.payload_type === "string" ? ev.payload_type : "";

  if (payload.kind === "run_model_configured" && typeof payload.model_id === "string") {
    return { ...meta, model: payload.model_id };
  }
  if (payloadType === "run.output.delta") {
    if (typeof payload.text !== "string" || !payload.text) return meta;
    return { ...meta, entry: { type: "text", text: payload.text }, textDelta: true };
  }
  if (payloadType === "run.terminal.completed" || payload.kind === "run_terminal") {
    const terminal = typeof payload.terminal === "string" ? payload.terminal : "";
    if (terminal === "completed") {
      if (typeof payload.text === "string" && payload.text) {
        return { ...meta, entry: { type: "text", text: payload.text }, terminal: "completed" };
      }
      return { ...meta, terminal: "completed" };
    }
    const reason =
      typeof payload.reason === "string" && payload.reason
        ? payload.reason
        : typeof payload.text === "string" && payload.text
          ? payload.text
          : `terminal "${terminal || "unknown"}"`;
    return {
      ...meta,
      entry: { type: "sys", d: `Muse run ${reason}.` },
      terminal: "failure",
    };
  }
  if (payloadType === "task.lifecycle.side_effect_intent") {
    const event =
      payload.event && typeof payload.event === "object"
        ? (payload.event as Record<string, unknown>)
        : {};
    const operation = typeof event.operation === "string" ? event.operation : "";
    const key = typeof event.idempotency_key === "string" ? event.idempotency_key : "";
    if (operation.startsWith("tool:") && key.startsWith("tool:") && key.length > 5) {
      return {
        ...meta,
        toolEvent: { phase: "start", id: key.slice(5), tool: operation.slice(5) || "tool" },
      };
    }
    return meta;
  }
  if (payloadType === "tool.result" || payload.kind === "tool_result") {
    if (typeof payload.call_id !== "string" || !payload.call_id) return meta;
    const facts =
      payload.correlation_facts && typeof payload.correlation_facts === "object"
        ? (payload.correlation_facts as Record<string, unknown>)
        : {};
    const outcome = typeof facts.outcome === "string" ? facts.outcome : "";
    return {
      ...meta,
      toolEvent: {
        phase: "complete",
        id: payload.call_id,
        ...(typeof facts.tool_name === "string" && facts.tool_name
          ? { tool: facts.tool_name }
          : {}),
        ...(typeof payload.text === "string" && payload.text ? { output: payload.text } : {}),
        error: /error|fail|denied|cancel/i.test(outcome),
      },
    };
  }
  if (payloadType === "run.usage" && typeof payload.calls === "number") {
    return { ...meta, usageCalls: payload.calls };
  }
  // run.usage and every other envelope record are voiceless: usage folds from
  // the raw line in lineTouched, so there is no transcript entry — but the
  // session id above is still captured by the caller.
  return meta;
}

/**
 * Actionable recovery advice for recognizable Cursor failures. Cursor surfaces
 * auth/permission/version failures as stderr text or `error` events; this maps
 * the common ones to the next thing the user should do. Matching is narrow so
 * an ordinary tool error is never mislabeled as a driver problem.
 */
const CURSOR_ERROR_HINTS: ReadonlyArray<{ re: RegExp; hint: string }> = [
  {
    re: /\bnot (?:logged in|authenticated|signed in)\b|authentication required|unauthorized|\b401\b|\b403\b|invalid api key/i,
    hint: `Cursor Agent authentication required — run \`${CURSOR_LOGIN_COMMAND}\` (or set CURSOR_API_KEY) and restart the turn.`,
  },
  {
    re: /\bpermission denied\b|\bnot allowed\b|\bdenied\b|requires approval|approval required/i,
    hint: "Cursor Agent was denied a tool/command. RepoOS launches it with --force in the task worktree; check Cursor deny rules or sandbox settings.",
  },
  {
    re: /unknown (?:option|argument|command)|unsupported (?:flag|option)|unrecognized (?:option|argument)/i,
    hint: "Cursor Agent may be out of date for this RepoOS driver — run `cursor-agent update`.",
  },
  {
    re: /\bsession (?:not found|expired|invalid)\b|\bno (?:such|matching) session\b/i,
    hint: "Cursor session is no longer available. Retry the follow-up to start a fresh session for this task.",
  },
];

/** The actionable hint for a Cursor failure line, or null when none applies. */
export function cursorErrorHint(text: string): string | null {
  for (const { re, hint } of CURSOR_ERROR_HINTS) {
    if (re.test(text)) return hint;
  }
  return null;
}

const ANTIGRAVITY_ERROR_HINTS: ReadonlyArray<{ re: RegExp; hint: string }> = [
  {
    re: /authentication required|not (?:logged in|authenticated|signed in)|unauthorized|invalid (?:api|gemini) key|credential/i,
    hint: "Antigravity authentication required — run `agy` once interactively to sign in, or configure modelProvider=gemini with GEMINI_API_KEY. RepoOS never reads or stores that key.",
  },
  {
    re: /permission denied|soft[- ]denied|approval required|requires? (?:user )?approval|not allowed/i,
    hint: "Antigravity denied a tool or command. RepoOS uses --dangerously-skip-permissions for unattended task work, but this is a blanket bypass; review agy permissions/sandbox settings rather than broadening RepoOS access.",
  },
  {
    re: /invalid model|unknown model|model .*not (?:recognized|found)|does-not-exist/i,
    hint: "Antigravity rejected the selected model — run `agy models` and choose an available model instead of silently falling back.",
  },
  {
    re: /unknown (?:option|argument|command)|unsupported (?:flag|option)|unrecognized (?:option|argument)/i,
    hint: "The installed Antigravity CLI may be too old for RepoOS's driver; update `agy` with the official installer and retry.",
  },
];

/** Actionable recovery advice for recognizable Antigravity failures. */
export function antigravityErrorHint(text: string): string | null {
  for (const { re, hint } of ANTIGRAVITY_ERROR_HINTS) {
    if (re.test(text)) return hint;
  }
  return null;
}

/** Byte estimate of one entry, for the transcript cap. */
function entryBytes(e: AgentOutputEntry): number {
  const legacy = e as { d?: string };
  if (typeof legacy.d === "string") return legacy.d.length + 1;
  return JSON.stringify(e).length + 1;
}

/**
 * What the degenerate-output tracker may scan from one recorded entry (#0718).
 *
 * The tracker must see only the agent's own assistant text. A structured
 * `tool` entry is a tool call or its result (an edit payload, a file read) and
 * is passed as no text with `hadToolCall`, so it resets the no-tool budget and
 * is never scored for repetition. A legacy raw line is scored only when it is
 * plain `out` output — stderr and `sys` notices are not assistant prose.
 */
export function degenerateScanInput(entry: AgentOutputEntry | undefined): {
  text: string | undefined;
  hadToolCall: boolean;
} {
  if (!entry) return { text: undefined, hadToolCall: false };
  if ("type" in entry) {
    if (entry.type === "text") return { text: entry.text, hadToolCall: false };
    return { text: undefined, hadToolCall: entry.type === "tool" };
  }
  return { text: entry.s === "out" ? entry.d : undefined, hadToolCall: false };
}

/** Branch derived from a task title, mirroring the UI's `feat/<slug>` rule. */
export function deriveBranch(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40);
  return `feat/${slug || "task"}`;
}

/**
 * Role-name matching is case-insensitive: the Agents page stores agent names
 * verbatim (it only lowercases when checking duplicates), so a stored
 * `"CTO"`/`"Reviewer"`/`"PM"` must still resolve to its role. This bit the CTO
 * (0174): the merged `repoos.toml` stored `name = "CTO"`, so the exact-match
 * `"cto"` lookup always returned null and the agent read as permanently
 * disabled.
 */
function matchesRole(a: { name: string }, role: string): boolean {
  return a.name.toLowerCase() === role;
}

/**
 * Apply allowlist pausing to a resolved agent (#0850): if its pair is paused,
 * fall back to the first allowed pair that is not. Returns null when the agent
 * itself is paused and every allowed pair is paused too — callers turn that
 * into a clear "all allowed agents are paused" message instead of looping.
 *
 * A pair that is not on the allowlist at all is left alone: pausing is a
 * property of allowlist entries, and this must be a no-op for unrestricted
 * configs. Keeping the base agent's name/instructions/skills while swapping
 * cli+model means the role keeps its prompt on the fallback harness.
 */
function applyPauseFallback(
  config: RepoOSConfig,
  base: Agent,
  now: number = Date.now(),
): Agent | null {
  const rows = config.budget?.allowlist ?? [];
  if (!rows.length) return base;
  if (!isPairPaused(rows, base.cli, base.model, now)) return base;
  // Prefer a pair some enabled agent already uses: it is a harness this project
  // actually runs, and — because the pair must also be selectable — still on
  // the allowlist and not paused. Fall back to the first selectable allowlist
  // pair only when no configured agent qualifies.
  const configured = agentsForConfig(config).find(
    (a) => a.enabled && isPairSelectable(rows, a.cli, a.model, now),
  );
  const fallback =
    (configured ? { cli: configured.cli, model: configured.model } : null) ??
    firstSelectablePair(rows, now);
  if (!fallback) return null;
  return { ...base, cli: fallback.cli, model: fallback.model };
}

/** Resolve the enabled agent for a role, skipping (and falling back from) a paused pair. */
function resolveRoleAgent(config: RepoOSConfig, role: string): Agent | null {
  const list = agentsForConfig(config);
  const base = list.find((a) => a.enabled && matchesRole(a, role)) ?? null;
  return base ? applyPauseFallback(config, base) : null;
}

/**
 * The message a start/dispatch should show when no agent could be resolved.
 * Distinguishes "all allowed pairs are paused" from "nothing configured" so a
 * paused allowlist never presents as a missing engineer (#0850).
 */
export function noAgentAvailableMessage(config: RepoOSConfig, role = "engineer"): string {
  const label = role.toLowerCase() === "engineer" ? "engineer agent" : `${role} agent`;
  if (allAllowlistPairsPaused(config.budget?.allowlist ?? [])) {
    return `All allowed agent+model pairs are paused — resume one on the Agents page's Budget Controls tab, then start again`;
  }
  return `No enabled ${label} is configured on the Agents page`;
}

/** Resolve the enabled `engineer` agent, or null when none is configured. */
export function resolveEngineer(config: RepoOSConfig): Agent | null {
  return resolveRoleAgent(config, "engineer");
}

/** Resolve the enabled `pm` agent, or null when none is configured. */
export function resolvePmAgent(config: RepoOSConfig): Agent | null {
  return resolveRoleAgent(config, "pm");
}

/**
 * Resolve the enabled `reviewer` agent, or null when it is disabled/absent.
 *
 * This is the single source of truth for whether a task landing in `review`
 * gets an automatic agent review (0101): the Agents page writes the toggle
 * into `repoos.toml`, and null here means "no agent review runs".
 */
export function resolveReviewer(config: RepoOSConfig): Agent | null {
  return resolveRoleAgent(config, "reviewer");
}

/**
 * Resolve the reviewer agent for a specific task, honoring per-task review
 * overrides (set via the Review tab's selector, like Dev/PM overrides).
 *
 * When the task has no review override, this behaves exactly as the global
 * `resolveReviewer` — the Agents-page reviewer. When a `reviewAgentOverride`
 * is set, the enabled agent with that name is used (falling back to the global
 * reviewer base when only CLI/model are overridden); `reviewCliOverride` /
 * `reviewModelOverride` then replace the agent's CLI and model.
 */
export function resolveReviewerForTask(config: RepoOSConfig, task: Task): Agent | null {
  const modelPinned = isModelOverridePinned(task.reviewModelOverride);
  const hasOverride = task.reviewAgentOverride || task.reviewCliOverride || modelPinned;
  if (!hasOverride) {
    return resolveReviewer(config);
  }
  const list = agentsForConfig(config);
  const baseName = task.reviewAgentOverride || "reviewer";
  const base = list.find((a) => a.enabled && matchesRole(a, baseName)) ?? null;
  if (!base) return null;
  const pinned = mergeAgentOverride(base, task.reviewCliOverride, task.reviewModelOverride);
  const pause = pairPauseInfo(config.budget?.allowlist ?? [], pinned.cli, pinned.model);
  if (pause.paused && pause.reason?.startsWith("out of usage since "))
    return resolveReviewer(config);
  return pinned;
}

export function resolveCto(config: RepoOSConfig): Agent | null {
  return resolveRoleAgent(config, "cto");
}

/**
 * Resolve the agent for a specific task, honoring per-task overrides.
 *
 * When the task has an `agentOverride`, the enabled agent with that name is
 * used (falling back to the base agent when the override name matches). When
 * only `cliOverride` or `modelOverride` are set (without a different agent
 * name), the base agent's name and instructions are kept but cli/model are
 * overridden.
 *
 * @param config  Global config (provides the agents list and defaults).
 * @param task    The task being run (may carry overrides).
 * @param role    The role to resolve when no agent override is set (default: "engineer").
 * @returns A merged Agent, or null when no matching enabled agent exists.
 */
/**
 * True when a model-override field carries a real pin, not the "default"
 * sentinel `AGENT_MODELS` offers for "use the base agent's own configured
 * model, whatever that is" (config.ts). Every per-task model-override
 * resolver (this file's `resolveAgentForTask`/`resolveReviewerForTask`, and
 * routes/tasks.ts's inline PM-override logic) MUST run the override string
 * through this before treating it as active — bare truthiness treats the
 * literal string `"default"` as a real pin and force-overwrites the base
 * agent's actual configured model with the string `"default"`, which then
 * skips `--model` entirely (see `modelArgs` below) and falls back to the
 * underlying CLI's own raw default — NOT the model configured on the
 * Agents page. Confirmed live: tasks kept ending up running
 * opencode+(no model flag) instead of the configured model every time a
 * Dev/Review/PM override dropdown was left on (or reset to) "Default".
 */
export function isModelOverridePinned(model: string | null | undefined): boolean {
  return !!model && model !== "default";
}

/**
 * Merge a CLI/model override onto a base agent, the one true implementation
 * shared by `resolveAgentForTask`, `resolveReviewerForTask`, and
 * routes/tasks.ts's inline PM-override logic (all three used to hand-roll
 * this and had drifted into the same bug).
 *
 * The bug: overriding only the CLI (leaving model on "Default") used to keep
 * `base.model` untouched — but that model string belongs to `base.cli`, not
 * the overridden one. Confirmed live: `reviewer` is configured
 * `cli: opencode, model: opencode-go/mimo-v2.5`; switching a task's review
 * CLI override to `kiro` or `github copilot` without also pinning a model
 * merged `{ cli: "kiro", model: "opencode-go/mimo-v2.5" }` — an invalid pair
 * — and the CLI invocation failed with `Model "opencode-go/mimo-v2.5" ...
 * is not available` (copilot) or a `Method not found` retry loop (kiro). The
 * failure mode differs by CLI (copilot's review died with no report; kiro's
 * degraded but kept limping through retries), which is why it read as "kiro
 * parsing issues" and "copilot doesn't work" rather than one shared cause.
 *
 * Fix: a CLI override that changes the effective CLI resets the model to
 * "default" (omits `--model`, letting the new CLI use its own default)
 * unless a real model pin is also given for it.
 */
export function mergeAgentOverride(
  base: Agent,
  cliOverride: string | null | undefined,
  modelOverride: string | null | undefined,
): Agent {
  const modelPinned = isModelOverridePinned(modelOverride);
  const cliChanged = !!cliOverride && cliOverride !== base.cli;
  return {
    ...base,
    ...(cliOverride ? { cli: cliOverride } : {}),
    ...(modelPinned ? { model: modelOverride as string } : cliChanged ? { model: "default" } : {}),
  };
}

export function resolveAgentForTask(
  config: RepoOSConfig,
  task: Task,
  role: string = "engineer",
): Agent | null {
  const list = agentsForConfig(config);
  const modelPinned = isModelOverridePinned(task.modelOverride);
  const hasOverride = task.agentOverride || task.cliOverride || modelPinned;
  if (!hasOverride) {
    // No explicit override: honor allowlist pausing and fall back to the next
    // selectable allowed pair (#0850).
    return resolveRoleAgent(config, role);
  }

  // Resolve the base agent: use the override name if set, else the role.
  const baseName = task.agentOverride || role;
  const base = list.find((a) => a.enabled && a.name === baseName) ?? null;
  if (!base) return null;

  // An explicit override is kept even when paused: an agent driver's attempt
  // to set one is refused up front (overrideRefusal), so anything persisted
  // here was chosen by a human in the UI and must keep working.
  const pinned = mergeAgentOverride(base, task.cliOverride, task.modelOverride);
  const pause = pairPauseInfo(config.budget?.allowlist ?? [], pinned.cli, pinned.model);
  if (pause.paused && pause.reason?.startsWith("out of usage since ")) {
    return resolveRoleAgent(config, task.agentOverride || role);
  }
  return pinned;
}

/** Configured (non-fallback) agent+pair for a task, used to explain a fallback. */
function configuredAgentForTask(
  config: RepoOSConfig,
  task: Task,
  role: string = "engineer",
): Agent | null {
  const list = agentsForConfig(config);
  const modelPinned = isModelOverridePinned(task.modelOverride);
  const hasOverride = task.agentOverride || task.cliOverride || modelPinned;
  const baseName = task.agentOverride || role;
  const base = list.find((a) => a.enabled && matchesRole(a, baseName)) ?? null;
  if (!base) return null;
  return hasOverride ? mergeAgentOverride(base, task.cliOverride, task.modelOverride) : base;
}

/**
 * A task activity note when `resolveAgentForTask` swapped out a paused pair
 * (#0850), or null when nothing was paused. Callers write it so the fallback
 * and its reason are visible, not silent.
 */
export function pausedAgentFallbackNote(
  config: RepoOSConfig,
  task: Task,
  role: string = "engineer",
): string | null {
  const configured = configuredAgentForTask(config, task, role);
  if (!configured) return null;
  const rows = config.budget?.allowlist ?? [];
  const info = pairPauseInfo(rows, configured.cli, configured.model);
  if (!info.paused) return null;
  const selected = resolveAgentForTask(config, task, role);
  if (!selected) {
    return (
      `agent ${configured.cli} + ${configured.model} is paused` +
      `${info.reason ? ` (${info.reason})` : ""} and every allowed pair is paused — start blocked`
    );
  }
  // An explicit human override is kept even when paused, so there was no swap
  // and no fallback to explain.
  if (selected.cli === configured.cli && selected.model === configured.model) return null;
  return (
    `agent fallback: ${configured.cli} + ${configured.model} is paused` +
    `${info.reason ? ` (${info.reason})` : ""}` +
    `${info.until ? ` until ${info.until}` : ""} — using ${selected.cli} + ${selected.model}`
  );
}

/** Resolve the enabled built-in repository assistant (by current "Ross" name or legacy "RepoOS Guide"). */
export function resolveRepoGuide(config: RepoOSConfig): Agent | null {
  const agents = agentsForConfig(config);
  return (
    agents.find(
      (agent) =>
        agent.enabled &&
        (agent.name.toLowerCase() === "ross" || agent.name.toLowerCase() === "repoos guide"),
    ) ?? null
  );
}

/**
 * Map an agent `cli` string to the binary + args that run it headless.
 *
 * All drivers use the spawn `cwd` option to set the working directory.
 * opencode v2 removed its `--dir` flag; the spawn cwd is sufficient.
 *
 * Verified flags (0042/0043):
 * - claude code: `claude -p <prompt> --output-format stream-json --verbose
 *   --dangerously-skip-permissions` (print mode, 0109). stream-json emits one
 *   JSON event per line (assistant text, tool calls, results) that streams
 *   live instead of claude buffering all stdout until exit — the #0070/#0101/
 *   #0080 blank-Agent-tab fix. `--verbose` is required alongside stream-json
 *   in print mode. The permission flag is REQUIRED here, not optional: the
 *   agent is spawned with stdin ignored, so no approval prompt can ever reach
 *   a human. Without it every non-read-only command (`bun`, `repoos check`,
 *   writes) is denied instantly, the agent stalls explaining it needs
 *   approval, and the task is left stuck in `active` with no changes. Same
 *   intent as Codex's engineering permission bypass below. The working directory
 *   is the task's git worktree, not an OS-enforced security boundary.
 * - qwen code: `qwen -p <prompt> --output-format stream-json` — stream-json
 *   emits one JSON event per line, which streams live and carries a
 *   `session_id` RepoOS can resume.
 * - codex: `codex exec <prompt> --json --dangerously-bypass-approvals-and-sandbox`
 *   streams newline-delimited events and runs unattended without an OS sandbox.
 *   See CODEX_ENGINEERING_ARGS for the security tradeoff.
 * - opencode: `opencode run --format json --auto <prompt>` —
 *   `--auto` ("auto-approve permissions that are not explicitly denied") is
 *   REQUIRED for the same reason claude's flag is: stdin is ignored, so a
 *   permission prompt can never be answered. Without it, opencode blocks on
 *   its first gated tool call and hangs indefinitely — confirmed live on
 *   #0069, which sat at ~1% CPU with zero commits for ~2 hours before being
 *   killed. Same blast radius as the other engines: the task's own worktree.
 */
function modelArgs(cli: string, model: string): string[] {
  if (cli === "github copilot") {
    const auto = copilotAutoTierModelArgs(model);
    if (auto.length) return auto;
    return copilotNamedModelArgs(model);
  }
  if (!model || model === "default") return [];
  if (cli === "pi") {
    // pi selects a provider and a model separately: `--provider <name> --model
    // <id>`. A RepoOS model id is provider-qualified (`provider/model`, e.g.
    // `openrouter/openai/gpt-6-luna`), so split the first segment into the
    // provider and pass the remainder as the model id. A bare id (no slash) is
    // passed through as `--model` alone, letting pi use its default provider.
    const slash = model.indexOf("/");
    if (slash > 0 && slash < model.length - 1) {
      return ["--provider", model.slice(0, slash), "--model", model.slice(slash + 1)];
    }
    return ["--model", model];
  }
  return ["--model", model];
}

const DRIVABLE_CLIS = new Set<string>(AGENT_CLIS);

function unsupportedCliMessage(cli: string): string {
  if (cli === "gemini") {
    return "Gemini CLI is deprecated for new RepoOS assignments. Choose Antigravity CLI (agy); existing Gemini configuration was preserved and was not run.";
  }
  return `RepoOS has no driver for ${cli || "the selected coding agent"}. Choose an installed CLI from the Agents page.`;
}

function ensureDrivableCli(cli: string): void {
  if (!DRIVABLE_CLIS.has(cli)) throw new Error(unsupportedCliMessage(cli));
}

/**
 * Managed Codex engineering turns run without an OS sandbox or approval prompts,
 * matching the other unattended drivers. macOS WebKit aborts during application
 * registration inside the workspace-write sandbox, even with networking enabled.
 * This grants commands the user's normal access; a worktree is not a security
 * boundary. Advisory/read-only roles retain their existing permission settings.
 * Exec-level options must precede the resume subcommand.
 */
const CODEX_ENGINEERING_ARGS = ["--dangerously-bypass-approvals-and-sandbox"];

/**
 * Copilot's non-interactive `-p` mode has nobody to answer approval prompts, and
 * `--allow-all-tools` alone still denies path-verification reads (the built-in
 * `rg` tool on a worktree path failed under --no-ask-user, #0625). So every
 * Copilot invocation uses `--yolo` (= --allow-all-tools --allow-all-paths
 * --allow-all-urls). Deliberate: the repo is in git, and a permission denial
 * fails the task outright. Role prompts describe intended scope but the flag
 * does not enforce read-only behavior.
 * Session sync is disabled with the current `--sync-session=off` flag. The old
 * `--no-remote` and `--no-remote-export` flags were removed by Copilot CLI.
 */
function copilotArgs(): string[] {
  return [
    "--output-format",
    "json",
    "--no-ask-user",
    "--no-auto-update",
    "--sync-session=off",
    "--yolo",
  ];
}

/**
 * Cursor Agent CLI's print-mode flags. `--output-format stream-json` emits one
 * complete assistant message per event plus discrete tool start/completion
 * events and a terminal result — the shape `parseCursorEvent` renders as chat
 * cards. `--trust` is REQUIRED in headless mode: without it Cursor prompts to
 * trust the workspace, and stdin is ignored so the prompt can never be
 * answered. `write` adds `--force` (Cursor's documented permission bypass) so
 * normal worktree edits and project checks run instead of waiting for an
 * approval that can never arrive. The blast radius is the task's own git
 * worktree: RepoOS never launches this driver in the main checkout.
 */
function cursorArgs(options: { write: boolean; cwd?: string }): string[] {
  return [
    "-p",
    "--output-format",
    "stream-json",
    ...(options.write ? ["--force"] : []),
    "--trust",
    "--approve-mcps",
    ...(options.cwd ? ["--workspace", options.cwd] : []),
  ];
}

/**
 * Shared `muse exec` flag set for every RepoOS-managed turn (fresh, resume,
 * and one-shot roles that also stream JSON). muse forgets options between
 * processes, so all of these are resent on every invocation:
 * - `--json`: the MSP-envelope JSONL stream the driver parses;
 * - `--trust-workspace`: REQUIRED — without it the worktree loads as
 *   untrusted (AGENTS.md/rules/skills ignored, delegation disabled) and the
 *   turn runs degraded (confirmed live, 2026-11-05);
 * - `--approval-mode never`: unattended turns. One-shots keep the sandbox ON;
 *   engineer turns (`unsandboxed`) also pass `--yolo` (sandbox off, the muse
 *   analogue of codex's --dangerously-bypass-approvals-and-sandbox) because
 *   the sandbox blocks `repoos update --shots` writing the main board (#1040);
 * - `--max-model-steps`: per-turn step cap (MUSE_MAX_MODEL_STEPS);
 * - `--reasoning-effort`: pinned to MUSE_REASONING_EFFORT so a turn never
 *   depends on the user's saved per-model effort (often `low`) or muse's
 *   `high` default;
 * - `--session-id <UUID>`: mints-or-resumes one conversation; muse rejects
 *   non-UUID ids with exit 2, so only a valid UUID is ever passed.
 */
const MUSE_REASONING_EFFORT = "medium";

function museExecArgs(
  agent: Agent,
  prompt: string,
  sessionId?: string,
  unsandboxed = false,
): { cmd: string; args: string[] } {
  const { cli, model } = agent;
  return {
    cmd: "muse",
    args: [
      "exec",
      "--json",
      ...(unsandboxed ? ["--yolo"] : []),
      "--trust-workspace",
      "--approval-mode",
      "never",
      "--max-model-steps",
      String(unsandboxed ? MUSE_ENGINEER_MAX_MODEL_STEPS : MUSE_MAX_MODEL_STEPS),
      "--reasoning-effort",
      MUSE_REASONING_EFFORT,
      ...(isValidMuseSessionId(sessionId) ? ["--session-id", sessionId as string] : []),
      ...modelArgs(cli, model),
      prompt,
    ],
  };
}

/**
 * Shell commands an engineer turn must be able to run unattended: the gate
 * (`repoos check`), builds and tests (`bun`, `bunx`), and commits (`git`).
 */
export const ENGINEER_REQUIRED_COMMANDS = ["repoos", "bun", "bunx", "git"] as const;

/**
 * What an engineer launch can't do, given how its driver grants permissions.
 * Every write-capable driver must have a case here: an unknown CLI reports a
 * gap, so adding a driver without declaring its permission model fails the
 * driver-permissions test instead of failing silently mid-task. Empty = OK.
 *
 * Each driver's model, and the incident that proved it load-bearing:
 * - claude code / antigravity: --dangerously-skip-permissions.
 * - opencode: --auto (#0069 hung ~2h on an unanswerable prompt without it).
 * - kiro: --trust-all-tools. cursor: --force.
 * - qwen code: --yolo (headless qwen denies every approval-gated tool).
 * - codex: --dangerously-bypass-approvals-and-sandbox for unattended browser checks.
 * - github copilot: --yolo under --no-ask-user (tools, paths and URLs), since
 *   --allow-all-tools alone still denies path-verification reads.
 * - crush: no flag. Non-interactive `run` sessions auto-approve every
 *   permission request by design (`InitCoderAgentNonInteractive` calls
 *   `Permissions.AutoApproveSession`); `--yolo` is a TTY-only root flag that
 *   `crush run` rejects. So the launch carries no bypass flag and needs none.
 * - muse: `--yolo` (sandbox off, like codex's bypass; #1040) plus an explicit
 *   `--approval-mode never` per turn. One-shots keep the sandbox on.
 */
export function engineerPermissionGaps(cli: string, args: readonly string[]): string[] {
  const needFlag = (flag: string): string[] =>
    args.includes(flag) ? [] : [`${flag} is missing, so every approval-gated command is blocked`];
  switch (cli) {
    case "claude code":
    case "antigravity":
      return needFlag("--dangerously-skip-permissions");
    case "opencode":
      return needFlag("--auto");
    case "kiro":
      return needFlag("--trust-all-tools");
    case "crush":
      // Approval is a property of the mode, not a flag — see the comment above.
      return [];
    case "muse":
      return needFlag("--approval-mode");
    case "pi":
      // pi does not ask for approval before tool calls in a non-interactive
      // run (`docs/security.md`), so no bypass flag exists or is needed. This
      // mirrors crush: approval is a property of the mode.
      return [];
    case "cursor":
      return needFlag("--force");
    case "qwen code":
      return needFlag("--yolo");
    case "codex": {
      if (args.includes("--dangerously-bypass-approvals-and-sandbox")) return [];
      const i = args.indexOf("--sandbox");
      const mode = i >= 0 ? args[i + 1] : undefined;
      if (mode === "danger-full-access") return [];
      const gaps: string[] = [];
      if (mode !== "workspace-write") gaps.push("sandbox is not workspace-write, so it can't edit");
      if (!args.includes("sandbox_workspace_write.network_access=true")) {
        gaps.push("sandbox network is off, so localhost binds in `repoos check` fail with EPERM");
      }
      return gaps;
    }
    case "github copilot":
      if (args.includes("--yolo") || args.includes("--allow-all")) return [];
      return ENGINEER_REQUIRED_COMMANDS.filter((cmd) => !args.includes(`shell(${cmd}:*)`)).map(
        (cmd) => `\`${cmd}\` is not in the --allow-tool list, so --no-ask-user denies it`,
      );
    default:
      return [`no permission model is declared for "${cli}" in engineerPermissionGaps`];
  }
}

/**
 * CLIs that let RepoOS choose the id of a brand-new session. pi 1.0.0 accepts
 * `--session-id <id>` ("Use exact project session ID, creating it if missing").
 * muse accepts `--session-id <UUID>` with the same create-or-resume semantics,
 * but ONLY UUIDs — anything else exits 2 — so its ids are minted, not derived.
 * opencode v2's `run` cannot: it only continues an existing `--session` or
 * mints its own, so it keeps the parse-then-resume behavior. Confirmed against
 * the installed binaries; see `docs/prompt-caching-audit.md`.
 */
export function supportsChosenSessionId(cli: string): boolean {
  return cli === "pi" || cli === "muse";
}

/**
 * True when a session id is shaped the way muse's `--session-id` requires: a
 * UUID. RepoOS mints muse ids with `randomUUID`, but an id from another
 * source (a stored pi-style `repoos-<task>-<role>` id after a CLI switch is
 * cleared on engine change, so this is a backstop) must never reach the flag.
 */
export function isValidMuseSessionId(value: string | undefined): boolean {
  return Boolean(
    value &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value),
  );
}

/**
 * A client-chosen id for a brand-new conversation on a CLI that accepts one.
 * pi takes RepoOS's deterministic `repoos-<task>-<role>` shape; muse only
 * takes UUIDs, so its id is minted fresh (recorded before spawn, so crash
 * recovery and reloads still resume the same conversation instead of going
 * cold).
 */
export function newConversationSessionId(cli: string, taskId: string, role = "engineer"): string {
  return cli === "muse" ? randomUUID() : deterministicSessionId(taskId, role);
}

/**
 * A stable session id RepoOS chooses for a task-role conversation instead of
 * waiting for the CLI to mint one and then scraping it out of output.
 * Deterministic: the same (task, role) always yields the same id, so a crash,
 * a server reload, or a parse miss on the first launch cannot strand the
 * conversation — the next turn recomputes the identical id and continues the
 * same provider-side session (prompt-cache affinity) instead of paying for a
 * cold one. pi forwards this id to providers as cache metadata (OpenRouter
 * `x-session-id`, OpenAI `prompt_cache_key`).
 *
 * The shape must satisfy pi's own `assertValidSessionId`
 * (`^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$`), so anything else in a task
 * id or role is folded to `-` and trimmed.
 *
 * A fix-up turn (a review bounce, a handoff/check retry, a missed signal) is
 * the SAME engineer conversation, so it deliberately derives with the
 * `"engineer"` role; the reviewer is a separate conversation. Roles are
 * lowercased so `Engineer` and `engineer` cannot silently become two ids for
 * one conversation.
 */
export function deterministicSessionId(taskId: string, role: string): string {
  const sanitize = (value: string): string =>
    value
      .trim()
      .replace(/[^A-Za-z0-9._-]+/g, "-")
      .replace(/^[^A-Za-z0-9]+/, "")
      .replace(/[^A-Za-z0-9]+$/, "");
  const task = sanitize(taskId) || "task";
  const roleSlug = sanitize(role).toLowerCase() || "agent";
  return `repoos-${task}-${roleSlug}`;
}

/**
 * A one-off id for an explicit "start fresh" engineer conversation. Unlike
 * {@link deterministicSessionId} it is deliberately new every time — the whole
 * point is to abandon the previous conversation — but it is still chosen
 * client-side and recorded before spawn, so a launch that never emits its
 * session header can still be resumed instead of falling back to the ordinary
 * task id (which would reopen the conversation the user just reset). The base
 * is the deterministic id so the fresh and ordinary conversations stay
 * visibly related; the `-f<base36 ms>` suffix makes each reset unique.
 */
export function freshSessionId(taskId: string, role = "engineer"): string {
  return `${deterministicSessionId(taskId, role)}-f${Date.now().toString(36)}`;
}

/** The start and resume launches an engineer turn can use, for permission checks. */
export function engineerLaunches(
  agent: Agent,
  cwd: string,
  sessionId?: string,
): { cmd: string; args: string[] }[] {
  return [
    cliCommand(agent, "mission", cwd, sessionId ? { sessionId } : {}),
    resumeCommand(agent, "continue", sessionId ?? "session-id", cwd),
  ];
}

/**
 * Recognize a CLI refusing a command for lack of permission, from one raw
 * output line. Patterns are engine-scoped and structural (a failed tool
 * result, a non-empty denial list) so an agent merely reading source code
 * that contains these strings doesn't trigger them. Returns a short
 * description, or null.
 */
export function detectPermissionDenial(engine: string | undefined, raw: string): string | null {
  if (
    engine === "copilot" &&
    raw.includes("Permission denied and could not request permission") &&
    /"success"\s*:\s*false/.test(raw)
  ) {
    return "GitHub Copilot denied a tool call despite RepoOS's non-interactive permission setting";
  }
  if ((engine === "claude" || engine === "qwen") && /"type"\s*:\s*"result"/.test(raw)) {
    if (/"permission_denials"\s*:\s*\[\s*\{/.test(raw)) {
      return `${engine === "claude" ? "Claude Code" : "Qwen Code"} reported permission denials for tool calls`;
    }
  }
  if (
    engine === "codex" &&
    /\b(?:listen|bind|connect) EPERM\b|EPERM: operation not permitted/.test(raw)
  ) {
    return "Codex's sandbox blocked a network operation (EPERM), e.g. a localhost server in `repoos check`";
  }
  return null;
}

function cliCommand(
  agent: Agent,
  mission: string,
  cwd: string,
  opts: { sessionId?: string } = {},
): { cmd: string; args: string[] } {
  const { cli, model } = agent;
  ensureDrivableCli(cli);
  if (cli === "claude code") {
    return {
      cmd: "claude",
      args: [
        "-p",
        mission,
        ...modelArgs(cli, model),
        "--output-format",
        "stream-json",
        "--include-partial-messages",
        "--verbose",
        "--dangerously-skip-permissions",
      ],
    };
  }
  if (cli === "qwen code") {
    return {
      cmd: "qwen",
      args: [
        "-p",
        mission,
        ...modelArgs(cli, model),
        "--output-format",
        "stream-json",
        "--include-partial-messages",
        // Headless qwen (a Gemini CLI fork) denies every tool call that needs
        // approval — shell included — unless approvals are off, so without
        // this it can't run `repoos check`. Same blast radius as claude's
        // --dangerously-skip-permissions: the task's own worktree.
        "--yolo",
      ],
    };
  }
  if (cli === "codex") {
    return {
      cmd: "codex",
      args: ["exec", mission, ...modelArgs(cli, model), "--json", ...CODEX_ENGINEERING_ARGS],
    };
  }
  if (cli === "github copilot") {
    return {
      cmd: "copilot",
      args: ["-p", mission, ...modelArgs(cli, model), ...copilotArgs()],
    };
  }
  if (cli === "kiro") {
    // --no-interactive: headless mode (no TUI, answer is printed to stdout).
    // --trust-all-tools: REQUIRED — stdin is ignored so no approval prompt can
    // ever be answered. Without it every file write/shell call is denied and
    // the agent stalls. Same blast radius as claude's --dangerously-skip-permissions:
    // the task's own git worktree.
    return {
      cmd: "kiro-cli",
      args: ["chat", "--no-interactive", "--trust-all-tools", ...modelArgs(cli, model), mission],
    };
  }
  if (cli === "cursor") {
    // cursor-agent: explicit binary (never a bare `agent`). Print mode + stream
    // JSON, --force so worktree edits and `repoos check` are not gated behind
    // an unanswerable approval prompt, --workspace pinned to the task worktree.
    return {
      cmd: "cursor-agent",
      args: [...cursorArgs({ write: true, cwd }), ...modelArgs(cli, model), mission],
    };
  }
  if (cli === "antigravity") {
    // Antigravity has no interactive approval channel in RepoOS. The flag is
    // intentionally explicit: the process is launched only in the task's
    // managed worktree, but this is still a blanket permission bypass and may
    // allow commands outside that directory. See user-docs/agents.md.
    return {
      cmd: "agy",
      args: [
        "-p",
        mission,
        ...modelArgs(cli, model),
        "--output-format",
        "stream-json",
        "--dangerously-skip-permissions",
      ],
    };
  }
  if (cli === "crush") {
    // --quiet hides the spinner; --model accepts `model` or `provider/model`.
    // Non-interactive run sessions auto-approve permissions (no flag), and the
    // child env forces CRUSH_CLIENT_SERVER=0 so no detached server is spawned.
    // cwd is set via spawn options; `run --cwd` is not needed.
    return {
      cmd: "crush",
      args: ["run", "--quiet", ...modelArgs(cli, model), mission],
    };
  }
  if (cli === "pi") {
    // `--mode json` runs the supplied prompts and exits, streaming strict JSONL
    // to stdout. pi does not prompt for tool approval in a non-interactive run,
    // so the launch carries no bypass flag and needs none (same model as
    // crush). cwd is set via spawn options. `--session-id` pins the id a later
    // `--session` resumes exactly; pi rejects combining it with
    // `--session`/`--continue`/`--resume`, so it is only ever used on a fresh
    // launch (see deterministicSessionId).
    return {
      cmd: "pi",
      args: [
        "--mode",
        "json",
        ...(opts.sessionId && supportsChosenSessionId(cli) ? ["--session-id", opts.sessionId] : []),
        ...modelArgs(cli, model),
        mission,
      ],
    };
  }
  if (cli === "muse") {
    // Headless `exec --json`; the shared flag set carries trust, approval
    // mode, step cap, model, and the client-chosen UUID session id.
    return museExecArgs(agent, mission, opts.sessionId, true);
  }
  // default: opencode's headless `run` mode. `--format json` streams one JSON
  // event per line (step_start / text / tool_use / step_finish / error) that
  // the runner parses into structured transcript entries. The process is spawned
  // with { cwd } so opencode runs in the worktree directory without a --dir flag
  // (the flag was removed in opencode v2 and caused a help-print/exit regression).
  return {
    cmd: "opencode",
    args: ["run", "--format", "json", ...modelArgs(cli, model), "--auto", mission],
  };
}

/**
 * Map a follow-up turn to a resume invocation that continues the SAME session.
 * claude: `-p --resume <id>` + stream-json/--verbose (falls back to
 * `-c --continue` when the id is unknown). opencode: `run --format json
 * --session <id>`. qwen: `--resume <id>` / `--continue` with `-p` +
 * stream-json. codex: `exec resume <id>` / `exec resume --last`.
 * All degrade to a fresh run with the user's text if resume metadata is
 * unavailable — the turn still happens.
 */
function resumeCommand(
  agent: Agent,
  text: string,
  sessionId?: string,
  cwd?: string,
): { cmd: string; args: string[] } {
  const { cli, model } = agent;
  ensureDrivableCli(cli);
  if (cli === "claude code") {
    return {
      cmd: "claude",
      args: [
        "-p",
        ...(sessionId ? ["--resume", sessionId] : ["-c", "--continue"]),
        text,
        ...modelArgs(cli, model),
        "--output-format",
        "stream-json",
        "--include-partial-messages",
        "--verbose",
        "--dangerously-skip-permissions",
      ],
    };
  }
  if (cli === "qwen code") {
    return {
      cmd: "qwen",
      args: [
        ...(sessionId ? ["--resume", sessionId] : ["--continue"]),
        "-p",
        text,
        ...modelArgs(cli, model),
        "--output-format",
        "stream-json",
        "--include-partial-messages",
        "--yolo",
      ],
    };
  }
  if (cli === "codex") {
    return {
      cmd: "codex",
      args: [
        "exec",
        ...CODEX_ENGINEERING_ARGS,
        "resume",
        ...modelArgs(cli, model),
        "--json",
        ...(sessionId ? [sessionId] : ["--last"]),
        text,
      ],
    };
  }
  if (cli === "github copilot") {
    // Never use --continue here: it could attach a different task's most
    // recent Copilot session. Without a saved id, start a fresh safe turn.
    return {
      cmd: "copilot",
      args: [
        "-p",
        text,
        ...(isValidCopilotSessionId(sessionId) ? [`--resume=${sessionId}`] : []),
        ...modelArgs(cli, model),
        ...copilotArgs(),
      ],
    };
  }
  if (cli === "kiro") {
    // --resume-id <uuid>: resume a specific session by UUID (preferred).
    // -r / --resume: fall back to most-recent session in cwd when no id yet.
    return {
      cmd: "kiro-cli",
      args: [
        "chat",
        "--no-interactive",
        "--trust-all-tools",
        ...(sessionId ? ["--resume-id", sessionId] : ["-r"]),
        ...modelArgs(cli, model),
        text,
      ],
    };
  }
  if (cli === "cursor") {
    // Resume the EXACT session RepoOS captured from `system/init`. Cursor's
    // `--continue` attaches the most recent session in the cwd, which could
    // belong to a different task — so when no id is known, start a fresh
    // session (the text still gets a real turn) rather than continuing
    // unrelated work.
    return {
      cmd: "cursor-agent",
      args: [
        ...cursorArgs({ write: true, cwd }),
        ...(sessionId ? ["--resume", sessionId] : []),
        ...modelArgs(cli, model),
        text,
      ],
    };
  }
  if (cli === "antigravity") {
    return {
      cmd: "agy",
      args: [
        "-p",
        text,
        ...(sessionId ? ["--conversation", sessionId] : []),
        ...modelArgs(cli, model),
        "--output-format",
        "stream-json",
        "--dangerously-skip-permissions",
      ],
    };
  }
  if (cli === "crush") {
    // Resume the EXACT session captured post-run. Crush's --continue attaches
    // the most recent session in the cwd, which could belong to a different
    // task, so when no id is known start a fresh session (the text still gets a
    // real turn) rather than continuing unrelated work.
    return {
      cmd: "crush",
      args: [
        "run",
        "--quiet",
        ...(sessionId ? ["--session", sessionId] : []),
        ...modelArgs(cli, model),
        text,
      ],
    };
  }
  if (cli === "pi") {
    // Resume the EXACT session RepoOS captured from the `session` header.
    // pi's `-c/--continue` attaches the most recent session in the cwd, which
    // could belong to a different task, so when no id is known start a fresh
    // session (the text still gets a real turn) rather than continuing
    // unrelated work.
    return {
      cmd: "pi",
      args: [
        "--mode",
        "json",
        ...(sessionId ? ["--session", sessionId] : []),
        ...modelArgs(cli, model),
        text,
      ],
    };
  }
  if (cli === "muse") {
    // muse's `--session-id` both mints and resumes: the same flag set as the
    // launch, with the recorded UUID conversation id. No `--continue`
    // equivalent is used (it could attach another task's session); without a
    // valid id the turn starts a fresh conversation instead of guessing.
    return museExecArgs(agent, text, sessionId, true);
  }
  return {
    cmd: "opencode",
    args: [
      "run",
      "--format",
      "json",
      ...(sessionId ? ["--session", sessionId] : []),
      ...modelArgs(cli, model),
      "--auto",
      text,
    ],
  };
}

/** Build the read-only mission used by the persistent repository chat. */
export function repoGuidePrompt(question: string, repositoryContext: string, agent: Agent): string {
  return `You are Ross, the always-available assistant for the repository in your current working directory.

${agent.instructions ?? "Answer questions about RepoOS and this repository."}

Rules:
- Answer the user's question directly and concisely.
- Ground answers in the repository context below and inspect repository files when useful.
- You may read files and run read-only discovery commands. Never edit files, change task status, commit, launch servers, or start agents.
- When discussing tasks, include task IDs and current statuses when relevant.
- If the repository does not support a claim, say what you could not verify.

Current repository context:
${repositoryContext}

User question:
${question}`;
}

/** The Debugger agent's role name, used to route its chat prompt. */
export const DEBUGGER_NAME = "debugger";

/**
 * The Debugger agent: a chat-first bug diagnostician (no background scan).
 * Its CLI/model can be overridden from the persisted built-in agent state so
 * the inline "coding agent + model" selector on the Agents page actually drives
 * which model the Debugger runs on.
 */
export function debuggerAgent(override?: { cli?: string; model?: string }): Agent {
  // previously "big pickle"
  const base = { cli: "opencode", model: "deepinfra/deepseek-ai/DeepSeek-V4-Flash-0731" } as const;
  return {
    name: DEBUGGER_NAME,
    cli: override?.cli || base.cli,
    model: override?.model || base.model,
    enabled: true,
    instructions:
      "You are the Debugger, a bug diagnostician. When you're handed a pasted bug report, stack trace, or error message, identify the root cause and suggest a concrete, actionable fix. Ask for more context only when the report is too ambiguous to diagnose. Ground your diagnosis in the repository when the pasted text references code you can inspect.",
  };
}

export function debuggerPrompt(question: string, repositoryContext: string, agent: Agent): string {
  return `You are the Debugger, the agent you copy a failing report to for a clear diagnosis.

${agent.instructions ?? "Diagnose the root cause and suggest a fix."}

Rules:
- Identify the root cause, not just the symptom, and explain your reasoning briefly.
- Give a concrete, actionable suggested fix (code or config where appropriate).
- You may read repository files and run read-only discovery commands to verify.
- Never edit files, change task status, commit, launch servers, or start agents.
- If you cannot determine the cause with confidence, say exactly what is missing.

The pasted bug / error / question is below. Current repository context:
${repositoryContext}

Bug report:
${question}`;
}

/** Build the writable task-management mission used only by the PM chat. */
export function taskPmPrompt(request: string, taskContext: string, agent: Agent): string {
  return `You are the Product Manager for RepoOS, working on the task below. You are not Ross or the read-only repository assistant.

${agent.instructions ?? "Own the roadmap and keep task specifications accurate."}

Rules:
- You may create or update tasks, including task body, metadata, status, and human-input questions, only through RepoOS CLI commands (e.g. \`repoos new\`, \`repoos update\`, \`repoos update <id> --needs-input false --clear-questions\`, \`repoos mv\`). Never call the RepoOS HTTP API directly (no \`curl\`/fetch against localhost) — it requires a browser session and is not reachable from your sandbox.
- Never edit \`work/*.md\` files directly. Never move task files between folders.
- When a request comes with screenshots (local image paths the human points you at), attach every one with \`repoos new "<title>" --screenshot path.png\` (repeat \`--screenshot\`) or \`repoos update <id> --screenshot path.png\` — the command stores them under the gitignored \`work/.attachments/<id>/\` and writes the task's \`## Screenshots\` section. Never \`git add\` the images or edit that section by hand, and say which images you attached.
- \`repoos.toml\` owns the layout: \`workDir\`, \`docsDir\` and \`cacheDir\` are authoritative. Never move, rename or relocate those directories — including when asked to "check" or "fix" the directory structure; the fix for a mismatch is to report it, or to change \`repoos.toml\` with explicit human approval, never to move directories on your own. Do not invent ownership rules for RepoOS paths.
- Do not implement product code, commit code, merge branches, or start servers unless the user explicitly asks for that separately.
- Explain the requested task change briefly after applying it, including the task ID and what changed.
- Easter-eggs bundle tasks (\`Easter eggs bundle: …\` title): shape the body with \`## Items\` (stable \`E1\`, \`E2\`, … checklist lines) and one \`## E<n> · Title\` section per item, each with \`### Problem\`, \`### Desired UX\`, \`### Acceptance criteria\`, and \`### Notes for AI\`. Use \`repoos update --section\` only — never a full \`--body\` replace. See \`docs/easter-eggs-bundles.md\` and \`easterEggsBundleStarterBody\` in \`src/commands/init.ts\`.

Task context:
${taskContext}

User request:
${request}`;
}

/**
 * Build the writable mission for the story panel's PM tab (#0515) — the story
 * counterpart of `taskPmPrompt`, and deliberately the same shape: the user
 * moving between a task panel and a story panel should meet the same agent with
 * the same rules and the same permission scope.
 */
export function storyPmPrompt(request: string, storyContext: string, agent: Agent): string {
  return `You are the Product Manager for RepoOS, working on the story below. You are not Ross or the read-only repository assistant.

${agent.instructions ?? "Own the roadmap and keep story scopes and task specifications accurate."}

Rules:
- You may create or update tasks, including task body, metadata, status, story tag, and human-input questions, only through RepoOS CLI commands (e.g. \`repoos new\`, \`repoos update\`, \`repoos mv\`). Never call the RepoOS HTTP API directly (no \`curl\`/fetch against localhost) — it requires a browser session and is not reachable from your sandbox.
- A story is a delivery slice, not a task: it has a definition under \`stories/\` and a number, but no status or branch. Do not invent one, and do not try to move it through the task pipeline.
- Break the story down into concrete tasks tagged with this story's exact name, and keep that name spelled identically on every task you create.
- When one task requires another task's changes, set \`depends_on\` using \`repoos new --depends-on <ids>\` or \`repoos update <id> --depends-on <ids>\`. Create ordered tasks first so their ids exist; list only direct prerequisites, and do not add dependencies when work can safely proceed in parallel.
- Never edit \`work/*.md\` or \`stories/*.md\` files directly.
- When a request comes with screenshots (local image paths the human points you at), attach every one with \`repoos new "<title>" --screenshot path.png\` (repeat \`--screenshot\`) or \`repoos update <id> --screenshot path.png\` — the command stores them under the gitignored \`work/.attachments/<id>/\` and writes the task's \`## Screenshots\` section. Never \`git add\` the images or edit that section by hand, and say which images you attached.
- \`repoos.toml\` owns the layout: \`workDir\`, \`docsDir\` and \`cacheDir\` are authoritative. Never move, rename or relocate those directories — including when asked to "check" or "fix" the directory structure; the fix for a mismatch is to report it, or to change \`repoos.toml\` with explicit human approval, never to move directories on your own. Do not invent ownership rules for RepoOS paths.
- Do not implement product code, commit code, merge branches, or start servers unless the user explicitly asks for that separately.
- Explain what you changed briefly after applying it, naming the task ids you created or updated.
- Easter-eggs bundle tasks (\`Easter eggs bundle: …\` title): shape the body with \`## Items\` (stable \`E1\`, \`E2\`, … checklist lines) and one \`## E<n> · Title\` section per item, each with \`### Problem\`, \`### Desired UX\`, \`### Acceptance criteria\`, and \`### Notes for AI\`. Use \`repoos update --section\` only — never a full \`--body\` replace. See \`docs/easter-eggs-bundles.md\` and \`easterEggsBundleStarterBody\` in \`src/commands/init.ts\`.

Story context:
${storyContext}

User request:
${request}`;
}

/** The mission handed to the coding agent: instructions + task pointer. */
const SKILL_ROUTING_HINTS: Record<string, string[]> = {
  "frontend-design": [
    "frontend",
    "ui",
    "ux",
    "vue",
    "css",
    "html",
    "component",
    "layout",
    "page",
    "style",
    "accessibility",
  ],
  "code-review": ["review", "reviewer", "sign-off", "signoff", "diff", "regression"],
};

/** Pick a small relevant subset; role defaults are preferences, never an unconditional prompt append. */
export function selectSkillsForRun(task: Task, agent: Agent, config: RepoOSConfig): SkillMeta[] {
  const taskText =
    `${task.title} ${parseTaskAreas(task.area).join(" ")} ${task.body}`.toLowerCase();
  const words = new Set(taskText.match(/[a-z][a-z0-9-]{2,}/g) ?? []);
  const preferred = new Set(agent.skills ?? []);
  return listSkills(config)
    .map((skill) => {
      const hints = SKILL_ROUTING_HINTS[skill.name] ?? [];
      const descriptionWords = skill.description.toLowerCase().match(/[a-z][a-z0-9-]{3,}/g) ?? [];
      const score =
        hints.filter((hint) => taskText.includes(hint)).length * 2 +
        descriptionWords.filter((word) => words.has(word)).length +
        (preferred.has(skill.name) &&
        (hints.some((hint) => taskText.includes(hint)) ||
          descriptionWords.some((word) => words.has(word)))
          ? 1
          : 0);
      return { skill, score };
    })
    .filter(({ score }) => score >= 2)
    .sort((a, b) => b.score - a.score || a.skill.name.localeCompare(b.skill.name))
    .slice(0, 3)
    .map(({ skill }) => skill);
}

/**
 * The first lines of every managed engineer prompt: the absolute working
 * directory, a requirement to use absolute paths under it, and — for an
 * ordinary worktree task — the main checkout named as off-limits.
 *
 * A hotfix runs in the main checkout itself, not a linked worktree, so the
 * off-limits line is omitted and the wording never claims a worktree it does
 * not have. `branch` is the recorded task branch; for a main-target hotfix the
 * checkout is actually on `main`, so label that instead.
 */
export function workingDirectoryHeader(
  task: Task,
  branch: string,
  workdir: string,
  config: RepoOSConfig,
): string {
  const useAbsolute = `Use absolute paths under ${workdir} for every file read, edit, and command.`;
  if (task.hotfix) {
    const realBranch = task.hotfixTarget === "main" ? "main" : branch;
    return [
      `Working directory: ${workdir} (the main checkout, on branch ${realBranch} — work here).`,
      useAbsolute,
    ].join("\n");
  }
  return [
    `Working directory: ${workdir} (a git worktree checked out on branch ${branch} — work here).`,
    useAbsolute,
    `The main checkout at ${config.root} is off-limits for this task — do not read or edit it; it may be stale or divergent from your branch.`,
  ].join("\n");
}

export function missionFor(
  task: Task,
  branch: string,
  workdir: string,
  agent: Agent,
  config: RepoOSConfig,
  contextPack?: string,
  resumePreamble?: string,
  enabledSkills: SkillMeta[] = [],
): string {
  // Source edits stay inside the sandbox. RepoOS owns the privileged Git and
  // canonical-board mutations after the structured signal below (ADR-0005).
  const worktreeTask = join(workdir, relative(config.root, task.path));
  const baseBranch = getGitWorker(config.root).baseBranchFromCache() ?? "main";
  const parts: string[] = [];

  // Task-specific and deliberately first (see the CACHING note below): the
  // context pack already varies per task and sits ahead of the stable fail-safe
  // block, so a variable header here does not cost a prefix cache that exists
  // today. Keep it short — it is the only content guaranteed to be read.
  parts.push(workingDirectoryHeader(task, branch, workdir, config), "");

  if (contextPack) {
    parts.push(contextPack);
    parts.push("");
  }

  // The story's shared background (title, a bounded definition excerpt, and the
  // sibling tasks in the slice). Omitted entirely when the task has no story or
  // the tag resolves to no definition file, so an untagged task's prompt is
  // unchanged. Deterministic and bounded — see core/story-context.ts (#0691).
  const storyContext = buildStoryContext(task, config);
  if (storyContext) {
    parts.push(storyContext);
    parts.push("");
  }

  const reviewFindings = unresolvedReviewFindingsBlock(config, task.id);
  if (reviewFindings) {
    parts.push(reviewFindings);
    parts.push("");
  }

  if (resumePreamble) {
    parts.push(resumePreamble);
    parts.push("");
  }

  parts.push(agent.instructions?.trim() ? agent.instructions.trim() : "Implement this task.", "");

  if (agent.name === "engineer") {
    parts.push(
      "## Evidence — never invent",
      "",
      "Do not fabricate device test results, network measurements, external account IDs,",
      "registration confirmations, or live API outcomes you did not observe in this run.",
      "Leave those fields blank in the task body or your report and say a human must",
      "supply the proof.",
      "",
    );
  }

  // Skills are intentionally explicit: a repository may contain many
  // procedures, but an agent sees only the skills enabled for its role. Resolve
  // names through the discovered list rather than constructing paths from
  // config input, so a stale or malicious name can never escape skillsDir.
  //
  // CACHING: `enabledSkills` is now chosen per-run by keyword scoring
  // (selectSkillsForRun), so this block's content VARIES from one task to the
  // next. Today the whole mission is one `-p` string and the downstream CLI
  // caches on its own conversation prefix, so a turn-1 cost is all this adds
  // (resume turns never re-send it). But if this is ever split into a cached
  // system prefix + a variable user turn, per-task-varying content sitting
  // HERE — before the stable fail-safe checklist below — would bust the cache
  // for everything after it. Move skills last (or into their own turn) before
  // introducing any such prefix cache.
  if (enabledSkills.length) {
    parts.push("## Enabled repository skills", "");
    for (const skill of enabledSkills) {
      try {
        const text = readFileSync(join(config.root, skill.path), "utf8").trim();
        if (text) parts.push(`### ${skill.name}`, "", text, "");
      } catch {
        // A skill may disappear after configuration was saved. Launching work
        // must remain safe and useful in that case.
      }
    }
  }

  parts.push(
    `Task #${task.id}: ${task.title}`,
    `Task file (read this worktree copy for the specification): ${worktreeTask}`,
    "",
    "Run this fail-safe checklist IN ORDER. Do not stop until it is fully checked off:",
    "",
    "1. Read the task file and implement what it describes.",
    `   Before your final handoff, write an engineer-authored report draft to ${config.cacheDir}/engineering-report-drafts/<task-id>.md.`,
    "   Start with `## TL;DR`, then include `## Work and rationale`, `## Approaches tried`, `## Challenges and blockers`, and `## Key learnings`.",
    "   Aim for around 1,000 words as a soft target; write as much as the report needs. The hard limit is 1,200 words of narrative — the generated change summary never counts. Do not include file counts: RepoOS generates those from Git.",
    "   Explain actual decisions and outcomes from this session. After checks pass, leave the report draft for RepoOS to finalize and bind to the checked tree.",
    "   Read efficiently: for any file over ~20KB, run `repoos outline <file>` first, then read only the ranges you need with offset/limit — never cat or read the whole file. Pipe noisy shell commands through `head`.",
    `2. Run \`REPOOS_CHECK_CHANGED=${baseBranch} repoos check\` and confirm it passes (build, typecheck, tests scoped to what your branch changed vs ${baseBranch}, UI smoke test). It MUST be green before handing off. RepoOS re-verifies it server-side before finalizing your handoff, and runs the full unscoped test suite again when your branch actually merges — so this scoped run is a fast correctness check, not the final word.`,
    "3. Do not run git add/commit and do not edit the main checkout; those privileged paths are intentionally outside your sandbox.",
    "   RepoOS commits only source, work, docs, and config files to the branch — never `dist/`; build artifacts created by `repoos check` stay local.",
    `4. When the implementation is ready, request handoff and END YOUR TURN — do not wait for it. EITHER of these — they are synonyms:`,
    `   - finish your response with this exact line: ${HANDOFF_READY_SIGNAL}`,
    "   - or run `repoos mv <this task's id> review`",
    "   Both record a handoff REQUEST; neither one moves the task. `repoos mv <id> review` from",
    "   inside your own runner session deliberately leaves `status:` alone, precisely so that moving",
    "   your task out of `active` cannot kill the turn you are standing in (#0505).",
    "   Do NOT call the blocking `repoos review <id>` yourself — it waits for the same server-owned handoff and races it. If you need to check without waiting, run `repoos handoff-status <this task's id>`.",
    "5. Stop. RepoOS re-runs `repoos check`, commits the implementation, moves the worktree task to review, and updates the canonical board copy. It does that when your turn ends — you never set `status: review` yourself.",
    "   A passing handoff leaves the task in review and starts the reviewer; it does not start another engineer turn. After a failure, read the queued reason, fix it, and request handoff again.",
    "",
    "If you are blocked or need a decision from the human:",
    "1. Explain the blocker clearly and do NOT emit the handoff-ready signal.",
    "2. Leave the task active and STOP so the same worktree/session can be resumed.",
    "",
    "Work in turns: finish the requested work, then stop and report. The session can be continued later with follow-up instructions from the user.",
    "",
    "## Helper processes — do not kill by name",
    "",
    "RepoOS runs each agent turn in its own process group and reaps that group when the turn ends, so helpers you start during the turn are torn down with it.",
    "",
    "- Never use `pkill`, `killall`, or other pattern kills — they match every process on the machine, including the owner's dev servers and other projects.",
    "- To stop a helper early, remember the PID when you start it and run `kill <pid>` only.",
    "- Prefer finite commands (`repoos check`, tests, builds). For a long-lived RepoOS server, use `repoos service` or a terminal tab you keep open — not a detached `repoos serve` from this shell (see below).",
    "",
    "## Managed previews are server-owned — never run `repoos serve` yourself",
    "",
    "RepoOS owns previews and the control-plane port. Do NOT launch `repoos serve` directly, do not choose a port, and never run a long-lived serve process: direct serve attempts from managed agent processes are rejected. Preview ports and lifecycle are managed for you.",
    "",
    "Preview requests are the human's to make, not yours. Do NOT automatically request a preview before handoff or as a routine part of finishing a task. If the human wants to inspect a change in the browser, they request the preview manually from the UI — no action needed from you.",
    "",
    "Only use the preview request signal below if the human explicitly asks you to verify something the way a browser would see it (or to confirm your change serves). It is idempotent — repeat requests return the same task preview. Do NOT call the control-plane HTTP API and do NOT use `curl`: your sandbox may have no localhost network access. Instead, include this exact line in your response so RepoOS can start and verify the preview for you:",
    "",
    `    ${PREVIEW_REQUEST_SIGNAL}`,
    "",
    "RepoOS validates the request against your live run, starts the preview from your worktree, probes it server-side (health + static page), and records the result — the preview URL and the probe outcome — in your task transcript as trusted system entries. You never need a port or localhost.",
    "",
    "If the preview fails, RepoOS records an actionable reason in your transcript. Leave the task active and stop so the same worktree/session can be resumed. Do NOT retry the request repeatedly, and never fall back to launching your own server.",
    "",
    "If this working directory has no build artifacts yet, build before relying on the `repoos` CLI — it warns when its build is stale.",
    "",
    "## Shots — declare what a review should see for a UI-visible change",
    "",
    "When your change is visible in the UI, declare screenshots via `repoos update <id> --shots '<JSON list>'` (never hand-edit the task file). The CLI validates the JSON and writes the fenced `## Shots` section. Example JSON:",
    "",
    "```json",
    '[{"target": "default", "route": "/", "label": "New-task drawer open", "highlight": "[data-test-id=\\\"new-task\\\"] .drawer", "steps": [{"click": "button[data-test-id=\\\"new-task\\\"]"}, {"waitMs": 300}]}]',
    "```",
    "",
    'Entries take `target`, `route`, an optional `selector`, a human `label`, an optional `highlight` selector, optional `state` (a preview-board fixture — see below), and ordered `steps` (`click` / `fill`+`text` / `waitFor` / `hover` / `waitMs`, plain CSS selectors). Pass the raw JSON list to `--shots`; do not add Markdown fences yourself. Plain routes and selectors only — no framework knowledge. Say what changed: give every entry a `label` naming the change ("Task drawer with new title"), and where possible a `highlight` CSS selector — RepoOS outlines the matched element(s) in the capture so the reviewer sees the change, not just the page. Tooltip, popover, and hover-only UI need a `hover` or `click` step on the trigger plus a `state` fixture that seeds the data the preview board would not show on its own. The preview board holds hundreds of cards, so a bare class like `.tc-agent-btn` matches many elements and a `hover`/`click` on it times out: with a `card:*` fixture, scope every step, `selector` and `highlight` to the fixture card, `[data-task-id=\"9999\"] <selector>`, and confirm the selector matches exactly one element before declaring it. A declared shot whose step, `highlight`, or `selector` target is missing **fails handoff** with a per-shot message (route, step, selector) — fix the plan before requesting review. Auto-matched (undeclared) captures keep lenient behaviour: a miss is a warning only. Known `state` fixtures: ' +
      SHOT_PREVIEW_FIXTURE_IDS.map((id) => `\`${id}\``).join(", ") +
      ". Keep it short: the shots a reviewer needs, usually 1–3. Shots are captured automatically only when the task declares them or the diff touches a UI target's paths and a route exists to shoot — a tests-only or docs-wording-only diff gets a visible `shots: skipped`, which is correct, not a failure. When the task is handed off to review, RepoOS captures declared shots through the managed preview (`repoos shot` by hand stays available), so writing the list is the whole job.",
  );
  // #0715: pi tends to end a turn with prose instead of a handoff. Put the
  // trigger last so it is the final thing in both the launch and resume prompt.
  if (agent.cli === "pi") parts.push("", piHandoffInstruction(task.id));
  return parts.join("\n");
}

/** One-shot run outcome: resolved stdout, or a human-readable failure. */
export interface PromptResult {
  ok: boolean;
  output?: string;
  error?: string;
  /** Wall-clock elapsed ms for the run, or 0 if it never spawned. */
  elapsedMs?: number;
  /** Cumulative tokens/cost the CLI reported, when extractUsage found any. */
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  costUsd?: number;
  cacheReadTokens?: number;
  cacheCreationTokens?: number;
  turns?: number;
}

/** Default ceiling on a one-shot agent run (agent rewrites can be slow). */
export const PROMPT_TIMEOUT_MS = 180_000;

/**
 * Map an agent `cli` to a one-shot (print mode) invocation that writes its
 * answer to stdout. opencode: `run`, claude: `-p`, qwen: `-p`, codex:
 * `exec`. Explicit configured models are forwarded with the driver's model
 * flag; `default` intentionally omits the flag and lets the CLI resolve it.
 */
export function promptCommand(agent: Agent, prompt: string): { cmd: string; args: string[] } {
  ensureDrivableCli(agent.cli);
  const extra = modelArgs(agent.cli, agent.model);
  if (agent.cli === "claude code") return { cmd: "claude", args: ["-p", prompt, ...extra] };
  if (agent.cli === "qwen code") return { cmd: "qwen", args: ["-p", prompt, ...extra] };
  if (agent.cli === "codex") return { cmd: "codex", args: ["exec", prompt, ...extra] };
  if (agent.cli === "github copilot") {
    return {
      cmd: "copilot",
      // One-shot callers (PM/freeform and model probes) consume the final
      // response, not the streaming transcript. Keep JSONL exclusive to the
      // AgentRunner so freeform task parsing receives markdown.
      args: [
        "-p",
        prompt,
        ...extra,
        "--no-ask-user",
        "--no-auto-update",
        "--sync-session=off",
        "--yolo",
      ],
    };
  }
  if (agent.cli === "kiro") {
    return {
      cmd: "kiro-cli",
      args: ["chat", "--no-interactive", "--trust-all-tools", ...extra, prompt],
    };
  }
  if (agent.cli === "cursor") {
    // One-shot authoring/probe: read-only (no --force), but --trust so the
    // headless print run does not stall on a workspace-trust prompt.
    return { cmd: "cursor-agent", args: [...cursorArgs({ write: false }), ...extra, prompt] };
  }
  if (agent.cli === "antigravity") {
    return {
      cmd: "agy",
      args: ["-p", prompt, ...extra, "--output-format", "json"],
    };
  }
  if (agent.cli === "crush") {
    // Plain text, matching the interactive runner. No structured output exists
    // to extract usage from, and no flag can restrict the tools a run may use.
    return { cmd: "crush", args: ["run", "--quiet", ...extra, prompt] };
  }
  if (agent.cli === "pi") {
    // JSONL one-shot so the final answer and any usage flow through
    // extractOneShotReportText / extractUsage. No permission flag: pi does not
    // prompt for tool approval in a non-interactive run.
    return { cmd: "pi", args: ["--mode", "json", ...extra, prompt] };
  }
  if (agent.cli === "muse") {
    // Headless JSONL one-shot with the shared engineer flag set (trust,
    // approval mode, step cap, model). No session id: one-shots are fire-and-
    // forget, and usage still lands in the ledger via extractUsage.
    return museExecArgs(agent, prompt);
  }
  return { cmd: "opencode", args: ["run", ...extra, prompt] };
}

/**
 * Map an agent `cli` to a one-shot PM authoring invocation (0335). Same
 * print-mode shape as `promptCommand`, with one difference that matters for
 * the usage tab: structured output flags wherever the driver offers them, so
 * `runPrompt`'s extractUsage/foldUsage sees real tokens/cost and the initial
 * PM flesh-out lands in the ledger with figures instead of a blank row —
 * exactly the treatment the reviewer got in 0273. Copilot receives
 * --yolo like every other Copilot role; the PM prompt still limits
 * its intended work to authoring text applied through `patchTaskFile`.
 *
 * The JSONL/JSON stdout this produces is parsed back to the final answer with
 * `extractOneShotReportText` and rendered live with `parseOneShotLine` — the
 * same pairing the reviewer/CTO one-shots use.
 */
export function pmCommand(
  agent: Agent,
  prompt: string,
  cwd: string,
): { cmd: string; args: string[] } {
  ensureDrivableCli(agent.cli);
  const extra = modelArgs(agent.cli, agent.model);
  if (agent.cli === "claude code") {
    // stream-json — the terminal `result` event carries authoritative tokens
    // and total_cost_usd for the whole turn (0273).
    return {
      cmd: "claude",
      args: [
        "-p",
        prompt,
        ...extra,
        "--output-format",
        "stream-json",
        "--include-partial-messages",
        "--verbose",
      ],
    };
  }
  if (agent.cli === "qwen code") {
    // Mirrors the claude-compatible stream-json so usage is captured.
    return {
      cmd: "qwen",
      args: [
        "-p",
        prompt,
        ...extra,
        "--output-format",
        "stream-json",
        "--include-partial-messages",
      ],
    };
  }
  if (agent.cli === "codex") {
    // `--json` streams usage events; the default (read-only) sandbox is the
    // right blast radius for an authoring pass.
    return { cmd: "codex", args: ["exec", prompt, ...extra, "--json"] };
  }
  if (agent.cli === "github copilot") {
    // copilotArgs already emits `--output-format json`, so usage is captured.
    return {
      cmd: "copilot",
      args: ["-p", prompt, ...extra, ...copilotArgs()],
    };
  }
  if (agent.cli === "kiro") {
    // No structured one-shot mode is verified for kiro — plain chat, matching
    // `promptCommand` (usage stays unreported for this driver).
    return {
      cmd: "kiro-cli",
      args: ["chat", "--no-interactive", "--trust-all-tools", ...extra, prompt],
    };
  }
  if (agent.cli === "cursor") {
    // stream-json so the PM authoring pass's final answer and any usage the CLI
    // reports flow through `extractOneShotReportText` / `extractUsage`.
    // Deliberately NO --force: the PM only authors text, applied by RepoOS.
    return {
      cmd: "cursor-agent",
      args: [...cursorArgs({ write: false, cwd }), ...extra, prompt],
    };
  }
  if (agent.cli === "antigravity") {
    return {
      cmd: "agy",
      args: ["-p", prompt, ...extra, "--output-format", "json"],
    };
  }
  if (agent.cli === "crush") {
    // Crush has no read-only mode: a non-interactive `run` auto-approves every
    // permission request. Unlike opencode/cursor this authoring pass can
    // therefore run tools and edit files; the PM's output is still only applied
    // via `patchTaskFile`, but the isolation the other drivers get is
    // unavailable here. Recorded in docs/agent-compatibility.md rather than
    // faked. Usage is not reported on stdout; it is captured post-run from
    // `crush session show --json` for streaming sessions only.
    return { cmd: "crush", args: ["run", "--quiet", ...extra, prompt] };
  }
  if (agent.cli === "pi") {
    // pi's built-in tools are read/bash/edit/write; `--tools read` is the only
    // read-only allowlist that is actually valid, so the PM can inspect files
    // yet cannot write them or run commands. JSONL output carries its final
    // answer and usage to extractOneShotReportText / extractUsage.
    return {
      cmd: "pi",
      args: ["--mode", "json", "--tools", "read", ...extra, prompt],
    };
  }
  if (agent.cli === "muse") {
    // Advisory turns are read-only: `--disable-write` blocks workspace file
    // writes and `--disable-shell` blocks shell execution (confirmed live:
    // a write attempt is refused with a read-only notice and nothing is
    // created). Tradeoff, recorded in docs/agent-compatibility.md: the muse PM
    // cannot execute `repoos` CLI commands itself, and the muse reviewer
    // cannot run `git diff` or tests — file reads still work, and the output
    // is applied through RepoOS's own patch path like every other driver.
    return {
      cmd: "muse",
      args: [
        "exec",
        "--json",
        "--trust-workspace",
        "--approval-mode",
        "never",
        "--max-model-steps",
        String(MUSE_MAX_MODEL_STEPS),
        "--disable-write",
        "--disable-shell",
        ...extra,
        prompt,
      ],
    };
  }
  // opencode: `--format json` separates the final answer from step-by-step
  // narration (0264 vs 0253) and its `step_finish` events carry per-call
  // usage deltas. Deliberately NO `--auto`: that flag auto-approves gated tool
  // calls, and the PM must not be able to write files or run tools. A stray
  // gated call blocks until the run's timeout — the acceptable failure mode
  // (the draft is kept with its original prompt). Process is spawned with
  // { cwd } so --dir is not needed (removed in opencode v2).
  return {
    cmd: "opencode",
    args: ["run", "--format", "json", ...extra, prompt],
  };
}

/**
 * Map an agent `cli` to a one-shot REVIEW invocation: the agent inspects a
 * worktree it must not modify and prints its report to stdout.
 *
 * Same print-mode shape as `promptCommand`, with one difference that matters:
 * a reviewer has to READ the worktree (git diff, file reads, maybe the test
 * suite), and stdin is ignored — so any engine that gates those calls behind a
 * permission prompt would hang until the timeout instead of reporting. Only
 * flags already verified for this repo's drivers are used:
 * - claude code: `--dangerously-skip-permissions` (same reason as the runner's
 *   start turns — nobody can answer a prompt).
 * - opencode: `--auto` so gated tool calls resolve instead of blocking.
 *   `--dir` was removed in opencode v2; cwd is set via spawn options.
 * - codex: `exec` alone — its default sandbox is already read-only, which is
 *   exactly the blast radius a reviewer should have.
 * - qwen code: plain `-p`, matching `promptCommand`.
 * - opencode: `--format json`, matching the interactive runner (`cliCommand`
 *   below). Without it, `run`'s plain-text stdout interleaves the model's
 *   step-by-step narration ("Let me look at...") with its final answer, and
 *   nothing separates the two — the whole transcript ends up as the review
 *   report (0264 vs 0253). `extractOneShotReportText` below picks the final
 *   text event back out of the JSON stream.
 */
export function reviewCommand(
  agent: Agent,
  prompt: string,
  cwd: string,
  opts: { sessionId?: string; resume?: boolean } = {},
): { cmd: string; args: string[] } {
  ensureDrivableCli(agent.cli);
  const extra = modelArgs(agent.cli, agent.model);
  if (agent.cli === "claude code") {
    // stream-json — same structured usage output the engineer's `cliCommand`
    // uses — so `runPrompt`'s extractUsage/foldUsage sees real tokens/cost and
    // the reviewer lands in the ledger (0273). The review stays read-only
    // (no codex-style write sandbox is involved for claude).
    return {
      cmd: "claude",
      args: [
        "-p",
        prompt,
        ...extra,
        "--output-format",
        "stream-json",
        "--include-partial-messages",
        "--verbose",
        "--dangerously-skip-permissions",
      ],
    };
  }
  if (agent.cli === "qwen code") {
    // Mirrors the engineer's claude-compatible stream-json so usage is captured.
    return {
      cmd: "qwen",
      args: [
        "-p",
        prompt,
        ...extra,
        "--output-format",
        "stream-json",
        "--include-partial-messages",
      ],
    };
  }
  if (agent.cli === "codex") {
    // `--json` streams usage events; the default (read-only) sandbox is exactly
    // the blast radius a reviewer should have — no `--sandbox workspace-write`.
    return { cmd: "codex", args: ["exec", prompt, ...extra, "--json"] };
  }
  if (agent.cli === "github copilot") {
    // copilotArgs already emits JSONL and approves tools for headless review.
    return {
      cmd: "copilot",
      args: ["-p", prompt, ...extra, ...copilotArgs()],
    };
  }
  if (agent.cli === "kiro") {
    // Review is read-only; --trust-all-tools still needed so file reads
    // aren't gated behind a prompt that can never be answered (stdin ignored).
    return {
      cmd: "kiro-cli",
      args: ["chat", "--no-interactive", "--trust-all-tools", ...extra, prompt],
    };
  }
  if (agent.cli === "cursor") {
    // The reviewer must run `git diff` / tests, and stdin is ignored — without
    // --force those calls would block on an unanswerable approval prompt.
    // RepoOS still owns the review boundary; this only opens the task worktree.
    return {
      cmd: "cursor-agent",
      args: [...cursorArgs({ write: true, cwd }), ...extra, prompt],
    };
  }
  if (agent.cli === "antigravity") {
    return {
      cmd: "agy",
      args: ["-p", prompt, ...extra, "--output-format", "json", "--dangerously-skip-permissions"],
    };
  }
  if (agent.cli === "crush") {
    // The reviewer must run `git diff` and read files; crush auto-approves
    // those in non-interactive run mode, so no flag is needed. It cannot be
    // confined to reads — the review boundary is RepoOS's, not the CLI's.
    return { cmd: "crush", args: ["run", "--quiet", ...extra, prompt] };
  }
  if (agent.cli === "pi") {
    // The reviewer must run `git diff` and read files. pi auto-approves those
    // in a non-interactive run, so no flag is needed (same model as crush); it
    // cannot be confined to reads — the review boundary is RepoOS's.
    // A fresh assessment passes `--session-id` so its continuation is exact;
    // a follow-up chat (`resume`) continues it, never `--continue` (which
    // could attach another task's most-recent session).
    return {
      cmd: "pi",
      args: [
        "--mode",
        "json",
        ...(opts.sessionId
          ? opts.resume
            ? ["--session", opts.sessionId]
            : ["--session-id", opts.sessionId]
          : []),
        ...extra,
        prompt,
      ],
    };
  }
  if (agent.cli === "muse") {
    // Read-only like the PM pass (`--disable-write` + `--disable-shell`; see
    // pmCommand for the tradeoff). muse's `--session-id` both mints and
    // resumes, so fresh and follow-up use the same flag; a non-UUID caller id
    // (e.g. pi's `repoos-<task>-reviewer-<n>` shape) is never passed — the run
    // starts unpinned and the follow-up resumes the UUID captured from the
    // stream instead.
    return {
      cmd: "muse",
      args: [
        "exec",
        "--json",
        "--trust-workspace",
        "--approval-mode",
        "never",
        "--max-model-steps",
        String(MUSE_MAX_MODEL_STEPS),
        "--disable-write",
        "--disable-shell",
        ...(isValidMuseSessionId(opts.sessionId) ? ["--session-id", opts.sessionId as string] : []),
        ...extra,
        prompt,
      ],
    };
  }
  return {
    cmd: "opencode",
    args: ["run", "--format", "json", ...extra, "--auto", prompt],
  };
}

/**
 * Map an agent `cli` to a one-shot READ-ONLY invocation for board-level roles
 * (CTO today) that must never modify the repo (#0677).
 *
 * The CTO previously reused `reviewCommand`, which the reviewer needs because
 * it must run `git diff` and tests in a linked task worktree. Run in the MAIN
 * checkout, that same invocation hands a board agent write access: opencode
 * `--auto`, cursor `--force`, claude `--dangerously-skip-permissions`, pi
 * unrestricted tools. One free-model CTO then wrote a junk file into main,
 * which blocked Move to done.
 *
 * This mirrors `pmCommand`'s read-only choices per driver. Where a CLI has no
 * read-only mode (copilot `--yolo`, kiro `--trust-all-tools`, crush, pi's
 * non-gated default) the command cannot confine writes — the quarantine net in
 * `runBoardAgent` is the backstop and reports what it moved.
 */
export function readOnlyCommand(
  agent: Agent,
  prompt: string,
  cwd: string,
  opts: { sessionId?: string; resume?: boolean } = {},
): { cmd: string; args: string[] } {
  ensureDrivableCli(agent.cli);
  const extra = modelArgs(agent.cli, agent.model);
  if (agent.cli === "claude code") {
    // stream-json for usage; deliberately NO --dangerously-skip-permissions —
    // claude's default tool policy is the read-only blast radius we want.
    return {
      cmd: "claude",
      args: [
        "-p",
        prompt,
        ...extra,
        "--output-format",
        "stream-json",
        "--include-partial-messages",
        "--verbose",
      ],
    };
  }
  if (agent.cli === "qwen code") {
    return {
      cmd: "qwen",
      args: [
        "-p",
        prompt,
        ...extra,
        "--output-format",
        "stream-json",
        "--include-partial-messages",
      ],
    };
  }
  if (agent.cli === "codex") {
    // Default sandbox is already read-only (no --sandbox workspace-write).
    return { cmd: "codex", args: ["exec", prompt, ...extra, "--json"] };
  }
  if (agent.cli === "cursor") {
    // write:false → no --force, so edits/bash wait on an approval nobody can
    // answer rather than going through.
    return {
      cmd: "cursor-agent",
      args: [...cursorArgs({ write: false, cwd }), ...extra, prompt],
    };
  }
  if (agent.cli === "antigravity") {
    // agy's default (no --dangerously-skip-permissions) is read-only.
    return { cmd: "agy", args: ["-p", prompt, ...extra, "--output-format", "json"] };
  }
  if (agent.cli === "pi") {
    // pi's `--tools read` is the only valid read-only allowlist; the CTO's
    // digest is supplied in the prompt, so file reads suffice.
    return {
      cmd: "pi",
      args: [
        "--mode",
        "json",
        "--tools",
        "read",
        ...(opts.sessionId
          ? opts.resume
            ? ["--session", opts.sessionId]
            : ["--session-id", opts.sessionId]
          : []),
        ...extra,
        prompt,
      ],
    };
  }
  if (agent.cli === "muse") {
    // Read-only like the reviewer: workspace writes and shell execution are
    // refused by the CLI itself. Same UUID guard on the session id.
    return {
      cmd: "muse",
      args: [
        "exec",
        "--json",
        "--trust-workspace",
        "--approval-mode",
        "never",
        "--max-model-steps",
        String(MUSE_MAX_MODEL_STEPS),
        "--disable-write",
        "--disable-shell",
        ...(isValidMuseSessionId(opts.sessionId) ? ["--session-id", opts.sessionId as string] : []),
        ...extra,
        prompt,
      ],
    };
  }
  if (agent.cli === "github copilot") {
    // No read-only mode; `--yolo` is required so headless reads don't stall.
    // Isolation comes from the quarantine net, recorded, not faked.
    return { cmd: "copilot", args: ["-p", prompt, ...extra, ...copilotArgs()] };
  }
  if (agent.cli === "kiro") {
    // No read-only mode; --trust-all-tools is required for headless reads.
    return {
      cmd: "kiro-cli",
      args: ["chat", "--no-interactive", "--trust-all-tools", ...extra, prompt],
    };
  }
  if (agent.cli === "crush") {
    // Crush has no read-only mode (non-interactive `run` auto-approves).
    return { cmd: "crush", args: ["run", "--quiet", ...extra, prompt] };
  }
  // opencode: `--format json` for the final answer/usage, deliberately NO
  // `--auto` — gated edits/bash block instead of running, so a stray redirect
  // cannot write a file. Reads are permitted.
  return { cmd: "opencode", args: ["run", "--format", "json", ...extra, prompt] };
}

/**
 * Turn one line of a one-shot (review/CTO) agent's stdout into a transcript
 * entry for live display. Structured event streams (opencode `--format json`,
 * claude/qwen stream-json, codex `--json`, copilot json) get the same per-line
 * parsing the interactive runner applies, so the review transcript reads
 * cleanly instead of dumping raw JSON. A recognized-but-voiceless structured
 * event (claude `result`, `system/init`, a thinking-only assistant message …)
 * returns null so the caller can swallow it; a non-JSON line (warnings, plain
 * text from kiro) passes through as a plain `{s, d}` entry.
 */
export function parseOneShotLine(cli: string, raw: string): AgentOutputEntry | null {
  let isJson = false;
  try {
    isJson = raw.trim().startsWith("{");
    void JSON.parse(raw);
  } catch {
    // A payload cut mid-serialisation (#0442): keep whatever completed before
    // the cut — hundreds of kilobytes of half-written JSON in the transcript
    // would evict everything else through the output cap while saying nothing.
    const truncation = recoverTruncatedJson(raw);
    if (truncation) {
      let last: AgentOutputEntry | null = null;
      let lastText: AgentOutputEntry | null = null;
      for (const line of truncation.recovered) {
        const entry = parseOneShotLine(cli, line);
        if (!entry) continue;
        last = entry;
        if ("type" in entry && entry.type === "text") lastText = entry;
      }
      // Nothing survived the cut: say so, rather than falling back to the raw
      // payload (a generic "output was not valid JSON" tells the human nothing
      // they can act on).
      return lastText ?? last ?? { s: "sys", d: truncation.message };
    }
    return { s: "out", d: raw };
  }
  if (!isJson) return { s: "out", d: raw };
  if (cli === "opencode") {
    const parsed = parseJsonEvent(raw);
    return parsed ? parsed.entry : null;
  }
  if (cli === "claude code") {
    const parsed = parseClaudeEvent(raw);
    return parsed?.entry ?? null;
  }
  if (cli === "qwen code") {
    const parsed = parseQwenEvent(raw);
    return parsed?.entry ?? null;
  }
  if (cli === "codex") {
    const parsed = parseCodexEvent(raw);
    return parsed?.entry ?? null;
  }
  if (cli === "github copilot") {
    const parsed = parseCopilotEvent(raw);
    return parsed?.entry ?? null;
  }
  if (cli === "cursor") {
    const parsed = parseCursorEvent(raw);
    return parsed?.entry ?? null;
  }
  if (cli === "antigravity") {
    const parsed = parseAntigravityEvent(raw, { surfaceResult: true });
    return parsed?.entry ?? null;
  }
  if (cli === "pi") {
    const parsed = parsePiEvent(raw);
    // One-shot consumers append every entry; surfacing each completed block
    // and then the authoritative message_end answer would duplicate the reply
    // (#0619). The message_end text is the whole answer, so ignore the
    // streaming blocks here.
    return parsed?.textBlock ? null : (parsed?.entry ?? null);
  }
  if (cli === "muse") {
    const parsed = parseMuseEvent(raw);
    // Same model as pi: one-shot consumers take the LAST text event as the
    // report, so the incremental `run.output.delta` fragments are swallowed
    // here and the authoritative terminal record's text is the whole answer.
    // (Live, `runPrompt` still forwards each raw line to `onLine` callers.)
    if (!parsed) return null;
    if (parsed.terminal) return parsed.entry ?? null;
    return null;
  }
  return { s: "out", d: raw };
}

/**
 * Isolate the final report/answer from a one-shot agent's full captured
 * stdout. Structured JSONL engines (opencode `--format json`, claude/qwen
 * stream-json, codex `--json`, copilot json) carry the model's whole narration
 * as a sequence of `text` events interleaved with tool calls — the actual final
 * answer is the LAST `text` event, so this discards the rest (0264 vs 0253).
 * Non-JSON one-shot CLIs (kiro) print only the final answer, so their raw
 * output IS the report. Falls back to the raw output if no text event parses,
 * so a format change never yields an empty report — except when the run was cut
 * short mid-serialisation (#0442), where the raw output is unparseable JSON and
 * the truncation notice is the only thing worth returning.
 */
export function extractOneShotReportText(cli: string, rawOutput: string): string {
  const trimmed = rawOutput.trim();
  if (!trimmed) return trimmed;
  let last = "";
  let truncated = "";
  for (const line of trimmed.split("\n")) {
    if (!line.trim()) continue;
    const entry = parseOneShotLine(cli, line);
    if (!entry) continue;
    if ("type" in entry && entry.type === "text") last = entry.text;
    else if ("s" in entry && entry.s === "sys" && entry.d.startsWith(TRUNCATION_NOTICE_PREFIX))
      truncated = entry.d;
  }
  return (last || truncated || trimmed).trim();
}

/**
 * Pick a human-readable failure detail for a non-zero one-shot exit (#0677).
 *
 * stderr is the obvious source and is preferred when present. But some CLIs
 * print the real error to STDOUT and leave stderr empty — opencode on an
 * unavailable free model writes `Error: Model unavailable: opencode/<model>`
 * to stdout while stderr stays silent. The old message then said only
 * `exited with code 1: no stderr output`, which told the user nothing and sent
 * them to run the CLI by hand to find the cause. Fall back to a meaningful line
 * scraped from stdout: a structured event's `error`/`message` field first, then
 * an error-shaped plain line, then the last non-empty line.
 */
export function oneShotFailureDetail(stderr: string, output: string, cli?: string): string {
  const maybeCopilot = (text: string): string => enrichAgentFailureDetail(text, cli);
  const stderrText = stripAnsi(stderr).trim();
  if (stderrText) {
    const fromStderr = stderrText.split("\n").slice(-3).join(" ").trim();
    return maybeCopilot(fromStderr);
  }
  const lines = stripAnsi(output)
    .trim()
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  // Structured events (opencode `--format json`, claude/qwen stream-json, codex
  // `--json`, cursor stream-json) carry the failure in an `error` field, which
  // may be a string or an object with a `message`.
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line.startsWith("{")) continue;
    try {
      const obj = JSON.parse(line) as Record<string, unknown>;
      const err =
        (typeof obj.error === "string" && obj.error) ||
        (obj.error &&
        typeof obj.error === "object" &&
        typeof (obj.error as { message?: unknown }).message === "string"
          ? (obj.error as { message: string }).message
          : "") ||
        (typeof obj.message === "string" &&
        /error|unavailable|denied|fail|invalid/i.test(obj.message)
          ? obj.message
          : "");
      if (err) return maybeCopilot(String(err).slice(0, 500));
    } catch {
      /* not JSON — keep scanning */
    }
  }
  // Fall back to an error-shaped plain line, searched from the end.
  const errLine = [...lines]
    .reverse()
    .find((line) =>
      /error|unavailable|denied|unauthori[sz]ed|rate limit|invalid|not found|no such/i.test(line),
    );
  const base = (errLine ?? lines[lines.length - 1] ?? "").slice(0, 500);
  return maybeCopilot(base);
}

/**
 * Run a coding agent once, non-interactively, and capture its full stdout.
 * Unlike the streaming runner this is synchronous — callers wait for the whole
 * answer (e.g. freeform task creation). Never throws: failures and timeouts
 * resolve as `{ ok: false, error }` so an HTTP handler can respond cleanly.
 *
 * `onLine` streams each complete stdout line as it arrives (line-buffered, the
 * same shape the runner uses) so a caller can forward live progress over SSE
 * without waiting for the run to finish. It is called for real output only —
 * never for a synthetic failure — and a trailing partial line is flushed on
 * exit.
 *
 * `command` overrides the invocation (default: `promptCommand`) so a caller
 * that needs different flags — the review agent's read-the-worktree mode —
 * reuses this spawn/timeout/capture handling instead of duplicating it.
 * `onSpawn` hands the live child to the caller so it can be killed early.
 *
 * The child inherits the server's env (with a per-harness override applied,
 * e.g. `CRUSH_CLIENT_SERVER=0`): unlike the streaming runner, NO
 * `REPOOS_API_URL` / `REPOOS_TASK_ID` is injected, so a one-shot agent has
 * no pointer at the control plane's task endpoints.
 */
/**
 * True when `dir` is a linked git worktree: there `.git` is a file pointing at
 * the shared repo, whereas the main checkout has a `.git` directory.
 */
function isLinkedWorktree(dir: string): boolean {
  try {
    return statSync(join(dir, ".git")).isFile();
  } catch {
    return false;
  }
}

/**
 * Antigravity runs with --dangerously-skip-permissions for unattended work, so
 * a bypassing `agy` spawn is only allowed inside a linked task worktree — never
 * the main checkout (a failed-worktree fallback, a hotfix, or a board-level
 * chat) and never an arbitrary directory. Returns the refusal, or null.
 */
function antigravityWorktreeRefusal(
  cmd: string,
  args: string[],
  cwd: string,
  task?: Task,
): string | null {
  if (cmd !== "agy" || !args.includes("--dangerously-skip-permissions")) return null;
  if (isLinkedWorktree(cwd)) return null;
  return task
    ? "Antigravity only runs in a RepoOS task worktree, and this turn would run outside one (worktree creation failed, or this is a hotfix). Fix the worktree, or pick a different agent for this task."
    : "Antigravity only runs in a RepoOS task worktree, so it can't drive board-level chats that run in the main checkout. Pick a different agent for this role.";
}

export { repoAgentRunTmpOpts } from "../core/agent-run-tmpdir.js";

export function runPrompt(
  agent: Agent,
  prompt: string,
  opts: {
    cwd?: string;
    timeoutMs?: number;
    onLine?: (line: string) => void;
    command?: { cmd: string; args: string[] };
    onSpawn?: (proc: ChildProcess) => void;
    /** With {@link cacheDir}, isolates the child TMPDIR under the repo cache (#0989). */
    repoRoot?: string;
    cacheDir?: string;
    runId?: string;
  } = {},
): Promise<PromptResult> {
  const cwd = opts.cwd ?? process.cwd();
  const timeoutMs = opts.timeoutMs ?? PROMPT_TIMEOUT_MS;
  return new Promise((resolve) => {
    let cleanupRunTmp: (() => void) | undefined;
    const finish = (result: PromptResult): void => {
      cleanupRunTmp?.();
      resolve(result);
    };
    let command: { cmd: string; args: string[] };
    try {
      command = opts.command ?? promptCommand(agent, prompt);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      finish({ ok: false, error: reason });
      return;
    }
    const sanitized = sanitizeSpawnArgs(command.args);
    const { cmd } = command;
    const args = sanitized.args;
    // Read-only one-shots (model tests, PM authoring) run agy without the
    // permission bypass and may use the main checkout like every other CLI.
    // Anything that does bypass permissions (reviewCommand — e.g. the CTO,
    // which runs in config.root) must be in a linked task worktree.
    const refusal = antigravityWorktreeRefusal(cmd, args, cwd);
    if (refusal) {
      finish({ ok: false, error: refusal });
      return;
    }
    let proc: ChildProcess;
    const startedAt = Date.now();
    let childEnv = harnessChildEnv(cmd, { ...process.env });
    const resolvedCmd = resolveAgentBinary(cmd, childEnv, cwd);
    if (resolvedCmd) childEnv = agentBinaryEnv(resolvedCmd, childEnv);
    let runTmpId: string | undefined;
    if (opts.repoRoot && opts.cacheDir) {
      runTmpId = opts.runId ?? randomUUID();
      const handle = prepareAgentRunTmpdir(opts.repoRoot, opts.cacheDir, runTmpId);
      cleanupRunTmp = () => removeAgentRunTmpdir(opts.repoRoot!, opts.cacheDir!, runTmpId!);
      applyAgentRunTmpEnv(childEnv, handle.dir);
    }
    try {
      proc = spawn(resolvedCmd ?? cmd, args, {
        cwd,
        stdio: ["ignore", "pipe", "pipe"],
        // Inherit the server env (minus the per-harness override below): a
        // one-shot has no control-plane pointer, but crush still needs
        // CRUSH_CLIENT_SERVER=0 so it cannot spawn a detached server.
        env: childEnv,
      });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      finish({ ok: false, error: `could not launch ${cmd}: ${reason}` });
      return;
    }
    opts.onSpawn?.(proc);

    const out: Buffer[] = [];
    const errOut: Buffer[] = [];
    let pending = "";
    // The full stdout, folded through the same usage/extract path the streaming
    // runner uses, so one-shot roles (reviewer/CTO) persist real CLI-reported
    // tokens/cost instead of zeros (0230). `costUsd` holds Kiro credits when
    // this is a Kiro session (extractUsage maps its credits footer) — callers
    // must present it as credits, never as USD.
    const usage: ExtractedUsage = {};
    const forwardChunk = (c: Buffer): void => {
      out.push(c);
      pending += c.toString("utf8").replace(/\r/g, "\n");
      const parts = pending.split("\n");
      pending = parts.pop() ?? "";
      for (const part of parts) {
        if (part.length === 0) continue;
        // Fold usage regardless of whether a consumer wants live lines, so the
        // one-shot result always carries CLI-reported tokens/cost (0230).
        foldUsage(usage, part);
        opts.onLine?.(part);
      }
    };
    proc.stdout?.on("data", forwardChunk);
    proc.stderr?.on("data", (c: Buffer) => errOut.push(c));

    const timer = setTimeout(() => {
      try {
        proc.kill("SIGKILL");
      } catch {
        /* already gone */
      }
      finish({
        ok: false,
        error: `the ${agent.cli} agent timed out after ${Math.round(timeoutMs / 1000)}s`,
      });
    }, timeoutMs);

    const done = (exitCode: number | null, signal: NodeJS.Signals | null): void => {
      clearTimeout(timer);
      const elapsedMs = Date.now() - startedAt;
      // Flush a trailing line with no final newline so nothing is held back.
      if (opts.onLine && pending.trim()) {
        foldUsage(usage, pending.trimEnd());
        opts.onLine(pending.trimEnd());
      }
      pending = "";
      const output = stripAnsi(Buffer.concat(out).toString("utf8").trim());
      const stderr = Buffer.concat(errOut).toString("utf8").trim();
      // The line stream may drop usage when a CLI emits no trailing newline, so
      // fold the full accumulated stdout as a backstop (idempotent via Math.max).
      foldUsage(usage, output);
      const usageFields = {
        elapsedMs,
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        totalTokens: usage.totalTokens,
        costUsd: usage.costUsd,
        cacheReadTokens: usage.cacheReadTokens,
        cacheCreationTokens: usage.cacheCreationTokens,
        turns: usage.turns,
      };
      if (exitCode !== 0 || signal) {
        const detail = oneShotFailureDetail(stderr, output, agent.cli) || "no stderr output";
        const termination = signal ? `signal ${signal}` : `code ${exitCode ?? "unknown"}`;
        const hint = agent.cli === "antigravity" ? antigravityErrorHint(stderr) : null;
        finish({
          ok: false,
          error: `${cmd} exited with ${termination}: ${detail}${hint ? ` ${hint}` : ""}`,
          ...usageFields,
        });
        return;
      }
      if (agent.cli === "antigravity" && output) {
        const error = antigravityOneShotError(output, stderr);
        if (error) {
          finish({ ok: false, error, ...usageFields });
          return;
        }
      }
      if (output) {
        finish({ ok: true, output, ...usageFields });
        return;
      }
      const reason = oneShotFailureDetail(stderr, output, agent.cli) || "no output produced";
      const hint = agent.cli === "antigravity" ? antigravityErrorHint(stderr) : null;
      finish({
        ok: false,
        error: `${cmd} exited without output: ${reason}${hint ? ` ${hint}` : ""}`,
        ...usageFields,
      });
    };
    // `close` (not `exit`) fires only after stdio has drained, so a trailing
    // line with no final newline is still readable when we flush it.
    proc.on("close", (code, signal) => done(code, signal));
    proc.on("error", (err) => {
      clearTimeout(timer);
      finish({ ok: false, error: `could not launch ${cmd}: ${err.message}` });
    });
  });
}

/**
 * Validate an Antigravity one-shot `--output-format json` envelope. Exit code
 * alone is not enough: agy can exit 0 with `{status: "ERROR"}`, and a reloaded
 * server adopting a run from its logs has no exit code at all. Returns an
 * actionable error, or null when the envelope reports SUCCESS.
 */
export function antigravityOneShotError(output: string, stderr: string): string | null {
  const malformed = "agy returned malformed JSON; update Antigravity CLI and retry.";
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch {
    return malformed;
  }
  const envelope =
    parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  if (!envelope || typeof envelope.status !== "string") return malformed;
  if (envelope.status.toUpperCase() === "SUCCESS") return null;
  const detail =
    typeof envelope.error === "string" && envelope.error
      ? envelope.error
      : `status ${envelope.status}`;
  const hint = antigravityErrorHint(detail) ?? antigravityErrorHint(stderr);
  return `agy run failed: ${detail}${hint ? ` ${hint}` : ""}`;
}

/**
 * Reconstruct a one-shot `PromptResult` from durable stdout/stderr log files
 * (#0403). Mirrors `runPrompt`'s own `done()` folding — usage is extracted from
 * every line plus the whole accumulated stdout — so a freeform run adopted
 * after a server reload books the same tokens/cost it would have live. The
 * wall-clock span is not recoverable from the files, so the caller supplies
 * `elapsedMs` (measured from the run's recorded start time).
 */
export function oneShotResultFromLog(
  outLog: string,
  errLog: string,
  elapsedMs: number,
  exitCode?: number | null,
  commandName = "agent",
  cli?: string,
): PromptResult {
  const rawOut = existsSync(outLog) ? readFileSync(outLog, "utf8") : "";
  const rawErr = existsSync(errLog) ? readFileSync(errLog, "utf8") : "";
  const output = stripAnsi(rawOut.trim());
  const stderr = stripAnsi(rawErr.trim());
  const usage: ExtractedUsage = {};
  for (const line of rawOut.split("\n")) {
    if (line.trim()) foldUsage(usage, line);
  }
  foldUsage(usage, output);
  const usageFields = {
    elapsedMs,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    totalTokens: usage.totalTokens,
    costUsd: usage.costUsd,
    cacheReadTokens: usage.cacheReadTokens,
    cacheCreationTokens: usage.cacheCreationTokens,
    turns: usage.turns,
  };
  if (exitCode !== undefined && exitCode !== 0) {
    const detail = oneShotFailureDetail(stderr, output, cli) || "no stderr output";
    return {
      ok: false,
      error: `${commandName} exited with code ${exitCode ?? "unknown"}: ${detail}`,
      ...usageFields,
    };
  }
  if (output && commandName === "antigravity") {
    const error = antigravityOneShotError(output, stderr);
    if (error) return { ok: false, error, ...usageFields };
  }
  if (output) return { ok: true, output, ...usageFields };
  const reason = oneShotFailureDetail(stderr, output, cli) || "no output produced";
  return { ok: false, error: `agent exited without output: ${reason}`, ...usageFields };
}

/**
 * Persist a one-shot `runPrompt` run to the sessions DB (0311). One-shot AI
 * work — freeform task/doc authoring, the auto-engineering dispatch pass —
 * bypasses the AgentRunner, so nothing books it unless the caller does. This
 * is the shared path for those: it folds the `PromptResult` (elapsed, tokens,
 * cost) into a session row, classifying `costSource` the same way
 * `recordSessionToDb` does — a real CLI figure wins, a run that reported only
 * tokens is stored as unknown (`costUsd: null`, `costSource: "none"`, never a
 * fabricated dollar figure, #0676), and Kiro credits are never presented as
 * USD. Best-effort: a DB failure never propagates to the request.
 *
 * `taskId` is null for board-level work that belongs to no single task; those
 * rows still roll into every board-level aggregation (getSessionTypeStats /
 * getDailyTotals / board summary), just not a task drawer.
 */
export function recordOneShotSession(
  repoRoot: string,
  agent: Agent,
  result: PromptResult,
  opts: { sessionType: string; taskId?: string | null; sessionId?: string },
): void {
  const db = getRepoOSDb(repoRoot);
  if (!db) return;
  try {
    const endedAt = new Date().toISOString();
    const elapsedMs = result.elapsedMs ?? 0;
    const totalTokens = result.totalTokens ?? undefined;
    // Never estimate a dollar figure from token counts (#0676): `totalTokens`
    // includes cache-read tokens, so pricing them at a single uncached rate can
    // be ~1000x too high for a cheap, cache-heavy model (and a run cut off
    // before usage is extracted has no cost at all). A session with tokens but
    // no reported cost is stored as unknown — `costUsd: null`, `costSource:
    // "none"` — and stays out of every spend total.
    const costUsd = result.costUsd ?? undefined;
    const costSource = costUsd ? (agent.cli === "kiro" ? "kiro-credits" : "extractUsage") : "none";
    const sessionId =
      opts.sessionId ?? `${opts.sessionType}:${opts.taskId ?? "board"}:${endedAt}:${randomUUID()}`;
    const errorReason = result.ok ? null : result.error?.trim().slice(0, 500) || null;
    db.upsertSession({
      sessionId,
      sessionType: opts.sessionType,
      taskId: opts.taskId ?? undefined,
      agent: agent.name,
      model: agent.model,
      codingAgent: agent.cli,
      startedAt: new Date(Date.parse(endedAt) - elapsedMs).toISOString(),
      endedAt,
      elapsedMs,
      inputTokens: result.inputTokens ?? undefined,
      outputTokens: result.outputTokens ?? undefined,
      totalTokens,
      cacheReadTokens: result.cacheReadTokens ?? undefined,
      cacheCreationTokens: result.cacheCreationTokens ?? undefined,
      turns: result.turns ?? undefined,
      costUsd,
      costSource,
      status: result.ok ? "finished" : "errored",
      lastActivityAt: endedAt,
      errorReason,
    });
    notifyAttentionAfterSession(loadConfig(repoRoot), {
      sessionId,
      taskId: opts.taskId ?? null,
      codingAgent: agent.cli,
      status: result.ok ? "finished" : "errored",
      errorReason,
      endedAt,
    });
  } catch {
    // Database recording is best-effort and must never crash the caller.
  }
}

/** A dirtied path captured before a board-agent run, to diff against after. */
interface BoardRunSnapshot {
  /** Untracked (`??`) repo-relative paths, the ones an agent typically newly creates. */
  untracked: Set<string>;
  /** Every dirty path (any status) at snapshot time, so pre-existing dirt is never quarantined. */
  all: Set<string>;
}

/**
 * Best-effort `git status --porcelain` snapshot for the quarantine net. Returns
 * null when the dir is not a git work tree or git is unavailable — in that case
 * quarantine is skipped rather than guessing, and the run proceeds unchanged.
 */
async function snapshotDirty(cwd: string): Promise<BoardRunSnapshot | null> {
  try {
    // `-z` (NUL-separated, never quoted) so a path with spaces — the CTO's
    // `Nothing to report` junk file — round-trips exactly. Porcelain v1's
    // quoted line format would hand back `"Nothing to report"` with quotes.
    const stdout = await gitOutputAsync(cwd, ["status", "--porcelain", "-z"]);
    if (stdout === null) return null;
    const untracked = new Set<string>();
    const all = new Set<string>();
    const records = stdout.split("\0");
    for (let i = 0; i < records.length; i++) {
      const record = records[i];
      if (!record || record.length < 4) continue;
      const status = record.slice(0, 2);
      const path = record.slice(3);
      all.add(path);
      if (status.startsWith("??")) untracked.add(path);
      // A rename/copy record is followed by the original path as its own record.
      if (status.includes("R") || status.includes("C")) i++;
    }
    return { untracked, all };
  } catch {
    return null;
  }
}

/**
 * Move files a board-level agent created in `cwd` into quarantine so the main
 * checkout is left clean (#0677). The CTO wrote a junk file named
 * `Nothing to report` into main via a shell-redirect typo; an untracked file on
 * main then blocked Move to done. Board roles have no read-only mode on every
 * driver (copilot, kiro, crush), so this is the CLI-agnostic backstop.
 *
 * Only NEW files are touched: paths dirty before the run (both tracked
 * modifications and pre-existing untracked files) are left exactly as they
 * were, never a user's in-progress work. A file is only moved when it is still
 * present and untracked/deleted-safe: `git mv`-style tracked deletions are out
 * of scope. Quarantine lands under `<cacheDir>/quarantine/<timestamp>/`,
 * preserving the repo-relative path, and returns the moved paths (empty when
 * nothing stray appeared).
 */
export async function quarantineStrayFiles(
  cwd: string,
  cacheDir: string,
  before: BoardRunSnapshot | null,
): Promise<string[]> {
  if (!before) return [];
  const after = await snapshotDirty(cwd);
  if (!after) return [];
  const stray = [...after.untracked].filter((p) => !before.all.has(p));
  if (stray.length === 0) return [];
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const base = join(cwd, cacheDir, "quarantine", stamp);
  const moved: string[] = [];
  try {
    // Keep the quarantine itself out of `git status`: its contents are moved
    // here precisely so main reads clean, and in a repo that does not ignore
    // the cache dir an untracked quarantine folder would defeat that.
    mkdirSync(base, { recursive: true });
    writeFileSync(join(base, ".gitignore"), "*\n", "utf8");
  } catch {
    /* best-effort; still attempt the moves below */
  }
  for (const rel of stray) {
    const src = join(cwd, rel);
    const dest = join(base, rel);
    try {
      if (!existsSync(src)) continue;
      mkdirSync(dirname(dest), { recursive: true });
      renameSync(src, dest);
      moved.push(rel);
    } catch {
      // A file we cannot move stays where it is; it will still be reported by
      // the caller's git-status check rather than silently disappearing.
    }
  }
  return moved;
}

/** Options for {@link runBoardAgent}. */
export interface BoardAgentRunOptions {
  /** Working directory (main checkout for board roles). */
  cwd: string;
  /** Repo cache dir (e.g. `.repoos`) where quarantine folders are written. */
  cacheDir: string;
  timeoutMs?: number;
  onLine?: (line: string) => void;
  /** Override invocation. Defaults to {@link readOnlyCommand}. */
  command?: { cmd: string; args: string[] };
  sessionId?: string;
  resume?: boolean;
  onQuarantine?: (paths: string[]) => void;
  /** Hands the live child to the caller so it can be killed early. */
  onSpawn?: (proc: ChildProcess) => void;
}

/** A board one-shot outcome plus the stray files it was quarantined for. */
export interface BoardAgentRunResult {
  result: PromptResult;
  /** Repo-relative paths moved into quarantine after the run, if any. */
  quarantined: string[];
}

/**
 * Run a board-level agent (CTO today) once with the strongest isolation the
 * driver offers, plus the quarantine net (#0677). Board roles must never dirty
 * the main checkout; where the CLI has no read-only mode, anything they create
 * is moved out of the way and reported instead of blocking Move to done.
 */
export async function runBoardAgent(
  agent: Agent,
  prompt: string,
  opts: BoardAgentRunOptions,
): Promise<BoardAgentRunResult> {
  const before = await snapshotDirty(opts.cwd);
  const command =
    opts.command ??
    readOnlyCommand(agent, prompt, opts.cwd, {
      sessionId: opts.sessionId,
      resume: opts.resume,
    });
  const result = await runPrompt(agent, prompt, {
    cwd: opts.cwd,
    timeoutMs: opts.timeoutMs,
    onLine: opts.onLine,
    command,
    onSpawn: opts.onSpawn,
    repoRoot: opts.cwd,
    cacheDir: opts.cacheDir,
    runId: randomUUID(),
  });
  const quarantined = await quarantineStrayFiles(opts.cwd, opts.cacheDir, before);
  if (quarantined.length && opts.onQuarantine) opts.onQuarantine(quarantined);
  return { result, quarantined };
}

/**
 * Run an engineer/reviewer turn at lower CPU priority so the RepoOS server and
 * UI keep winning the scheduler while agents' builds and tests saturate the
 * machine. Niceness is inherited by every descendant the agent spawns.
 * Best-effort; `REPOOS_AGENT_NICE=0` disables, default 10.
 */
function lowerAgentPriority(pid: number | undefined): void {
  if (pid === undefined) return;
  const raw = process.env.REPOOS_AGENT_NICE;
  const nice = raw === undefined ? 10 : Number(raw);
  if (!Number.isInteger(nice) || nice <= 0 || nice > 19) return;
  try {
    setPriority(pid, nice);
  } catch {
    /* process already gone or not permitted: run at normal priority */
  }
}

export class AgentRunner {
  private entries = new Map<string, Entry>();
  /**
   * A short, in-memory tail of recently finished turns (#0540), newest first.
   * `/agents` lists these alongside `running()`; there is no durable history
   * here on purpose — the DB session log is the source of truth for cost and
   * timing, and this is only the glance surface Telegram needs.
   */
  private readonly recentFinished: FinishedAgentInfo[] = [];
  private readonly sessions = new Map<string, Session>();
  private readonly config: RepoOSConfig;
  /** Test-only pressure sample override (#0900); production reads the host. */
  private readonly pressureProbe?: MemoryPressureProbe;
  /**
   * Cap on simultaneously-spawned agent CLI processes — each one may
   * itself run a build/test worker pool sized to the host's core count, so
   * unlimited concurrent agents oversubscribe the machine. Configurable via
   * `maxConcurrentAgents` in repoos.toml; "auto" (unset) sizes it to this
   * machine's CPU count so the same repo behaves on a laptop and a desktop.
   */
  private readonly maxConcurrentAgents: number;
  /** Ids (taskId or chat sessionId) with a queued start/send waiting for a free slot, mapped to when they were queued. */
  private readonly queuedIds = new Map<string, string>();
  private readonly queuedMeta = new Map<string, { reason: "pressure" | "slot"; detail: string }>();
  /** FIFO of deferred spawns, drained as running agents exit (see cleanup()). */
  private readonly startQueue: (() => void)[] = [];
  /** Queued messages for tasks whose agent is currently busy. Mapped by taskId to list of messages. */
  private readonly queuedMessages = new Map<string, QueuedMessageRecord[]>();
  /** Tracks when messages were queued for timeout purposes (ISO timestamps). */
  private readonly messageQueuedAt = new Map<string, string>();
  /** Message timeout for the overdue flag: 1 hour. Messages are never dropped. */
  private readonly messageTimeoutMs = 60 * 60 * 1000;
  /** Ids already flagged overdue, so the warning is recorded once (#0821). */
  private readonly messageOverdueFlagged = new Set<string>();
  /** One activity line per done task when its queue is discarded (#0993). */
  private readonly messageDroppedForDone = new Set<string>();
  /** When a runner entry was first observed with no live process group (#0863). */
  private readonly phantomDeadSince = new Map<string, number>();
  /** Automatic phantom-heal timestamps per task, for the hourly rate limit. */
  private readonly phantomHeals = new Map<string, number[]>();
  private readonly emit: (e: AgentEvent) => void;
  private readonly logger?: Logger;
  private readonly sessionsDir: string;
  private readonly cacheDir: string;
  private readonly logDir: string;
  private readonly db: RepoOSDb | null;
  private readonly writeDelayMs: number;
  private readonly retentionDays: number;
  private readonly retentionCount: number;
  private readonly clock: () => Date;
  private readonly writeTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly pendingCompletion = new Set<string>();
  /**
   * The main RepoOS server's own API URL, injected into every agent process so
   * agents with host networking have an informational pointer at the ACTUAL
   * control plane, never a hardcoded port. Managed previews are requested by
   * signal (#0121), so this is not a requirement — it stays for diagnostics
   * and future HTTP-capable drivers.
   */
  apiUrl?: string;
  private readonly stallTimeoutMs: number;
  private readonly stallCheckIntervalMs: number;
  private readonly stallTimer: ReturnType<typeof setInterval>;

  private readonly authorizedHandoffs = new Map<string, AgentHandoffRequest>();
  private readonly handoffsInFlight = new Set<string>();
  private readonly onHandoff?: (request: AgentHandoffRequest) => void | Promise<void>;
  /**
   * Fired on completion of a durable REVIEW turn (0288) — including for an
   * entry re-attached after a reload, whose process finishes on the new
   * server. The owning ReviewManager finalizes the report from this hook
   * rather than a post-spawn continuation that would die with the old process.
   * `reviewKind` (run vs chat) and `exitedCleanly` are threaded through so the
   * ReviewManager can finalize an adopted turn in the right mode and decide
   * whether it finished cleanly.
   */
  private readonly onReviewDone?: (
    sessionKey: string,
    exitedCleanly: boolean,
    reviewKind?: "run" | "chat",
  ) => void | Promise<void>;
  /** See the constructor opts — the failure tl;dr trigger (#0570). */
  private readonly onDiagnosableFailure?: (taskId: string, reason: string) => void;

  /**
   * Tasks a human deliberately paused (via POST /api/tasks/:id/pause, 0070).
   * The task stays `active` with no process, so without this the watchdog would
   * treat a legitimately-paused task as stuck and disturb it (#0180). In-memory
   * only: a paused task across a server restart loses the marker and reads as a
   * stopped agent — the watchdog then surfaces it, which is the correct default
   * (the paused process is, after all, gone).
   */
  private readonly pausedTasks = new Set<string>();

  /**
   * Preview capabilities minted per clean run (#0121). Superseded when a new
   * run starts for the same task, so a stale request can never start a preview
   * against a different worktree.
   */
  private readonly authorizedPreviews = new Map<string, AgentPreviewRequest>();
  private readonly onPreviewRequest?: (request: AgentPreviewRequest) => void | Promise<void>;

  /** Resolve a task from the repo task index by ID. Used to populate task/branch on resume turns. */
  private readonly getTask?: (taskId: string) => Task | null;
  private readonly onTaskFilePatched?: (absPath: string) => void;
  /** Activity log hook for orphan engineer adopt/stop (#0837). */
  private readonly onOrphanEngineerNote?: (taskId: string, note: string) => void;
  /**
   * Phantom runner row cleared (#0863). `restart` asks the server to launch
   * the same engineer; `rate-limited` only records the note; `cleared-for-start`
   * means an explicit Start is about to launch, so the server must not launch twice.
   */
  private readonly onPhantomRunner?: (
    taskId: string,
    outcome: "restart" | "rate-limited" | "cleared-for-start",
  ) => void;

  /** Crash recovery hooks (#0869). */
  private readonly onEngineerCrash?: (taskId: string, info: EngineerCrashInfo) => void;
  private readonly onEngineerProgress?: (taskId: string) => void;
  /**
   * Tasks whose last turn exited with an error and never emitted the engineer's
   * own handoff signal (#0869). A review/status write from that turn must not be
   * read as a handoff. The flag clears on a real handoff signal, on a fresh
   * start/send, and on the recovered turn's first real output — so the stale
   * write is rejected while a live resumed engineer's own `repoos mv review`
   * is still honored. A clean turn also clears it.
   */
  private readonly crashedNoHandoff = new Set<string>();

  /**
   * `opts.stallTimeoutMs` overrides the 90s default (tests use a small value
   * so stall detection doesn't need a real 90s wait); `opts.stallCheckIntervalMs`
   * overrides the poll cadence, which otherwise scales with the timeout.
   */
  constructor(
    config: RepoOSConfig,
    emit: (e: AgentEvent) => void,
    opts: {
      stallTimeoutMs?: number;
      stallCheckIntervalMs?: number;
      onHandoff?: (request: AgentHandoffRequest) => void | Promise<void>;
      onPreviewRequest?: (request: AgentPreviewRequest) => void | Promise<void>;
      onReviewDone?: (
        sessionKey: string,
        exitedCleanly: boolean,
        reviewKind?: "run" | "chat",
      ) => void | Promise<void>;
      /**
       * A diagnosable failure just escalated the task to `needs_input` (#0570):
       * the failure tl;dr pass schedules its one-shot Debugger diagnosis off
       * this. Fire-and-forget; the escalation itself never waits on it.
       */
      onDiagnosableFailure?: (taskId: string, reason: string) => void;
      /** Records `adopted` / `stopped orphaned engineer pid N` on the task (#0837). */
      onOrphanEngineerNote?: (taskId: string, note: string) => void;
      /** Phantom row cleared — restart, or record a rate-limit note (#0863). */
      onPhantomRunner?: (
        taskId: string,
        outcome: "restart" | "rate-limited" | "cleared-for-start",
      ) => void;
      logger?: Logger;
    } & AgentRunnerOptions = {},
  ) {
    this.config = config;
    this.pressureProbe = opts.pressureProbe;
    this.maxConcurrentAgents = config.maxConcurrentAgents ?? defaultMaxConcurrentAgents();
    this.emit = emit;
    this.logger = opts.logger;
    this.onHandoff = opts.onHandoff;
    this.onPreviewRequest = opts.onPreviewRequest;
    this.onReviewDone = opts.onReviewDone;
    this.onDiagnosableFailure = opts.onDiagnosableFailure;
    this.getTask = opts.getTask;
    this.onTaskFilePatched = opts.onTaskFilePatched;
    this.onOrphanEngineerNote = opts.onOrphanEngineerNote;
    this.onPhantomRunner = opts.onPhantomRunner;
    this.onEngineerCrash = opts.onEngineerCrash;
    this.onEngineerProgress = opts.onEngineerProgress;
    this.db = getRepoOSDb(config.root);
    this.cacheDir = join(config.root, config.cacheDir);
    this.sessionsDir = join(this.cacheDir, "sessions");
    this.logDir = join(this.cacheDir, "agent-logs");
    this.writeDelayMs = opts.writeDelayMs ?? SESSION_WRITE_DELAY_MS;
    this.retentionDays = opts.retentionDays ?? SESSION_RETENTION_DAYS;
    this.retentionCount = opts.retentionCount ?? SESSION_RETENTION_COUNT;
    this.clock = opts.now ?? (() => new Date());
    this.stallTimeoutMs = opts.stallTimeoutMs ?? DEFAULT_STALL_TIMEOUT_MS;
    this.stallCheckIntervalMs =
      opts.stallCheckIntervalMs ??
      Math.max(20, Math.min(5000, Math.floor(this.stallTimeoutMs / 3)));
    this.stallTimer = setInterval(() => this.checkStalls(), this.stallCheckIntervalMs);
    this.stallTimer.unref();
    this.loadHotSessions();
    this.pruneSessions();
    this.loadQueuedMessages();
  }

  /** Stop the stall-check timer (server shutdown / test cleanup). Idempotent. */
  dispose(): void {
    clearInterval(this.stallTimer);
    for (const entry of this.entries.values()) {
      for (const tailer of entry.tailers ?? []) clearInterval(tailer.timer);
    }
  }

  /**
   * Drop orphaned per-run TMPDIR folders left by a crashed server (#0989).
   * Preserves dirs for agent children still running per the durable registry.
   */
  sweepOrphanRunTmpdirs(extraPreserveRunIds: readonly string[] = []): number {
    const registry = readRegistry(this.cacheDir);
    const preserveRunIds: string[] = [...extraPreserveRunIds];
    for (const rec of registry.entries) {
      const leader = rec.processGroupLeader ?? rec.pid;
      if (pidAlive(rec.pid) || livePidsInRecordedGroup(leader).length > 0) {
        preserveRunIds.push(rec.runId);
      }
    }
    return sweepStaleAgentRunTmpdirs(this.config.root, this.config.cacheDir ?? ".repoos", {
      preserveRunIds,
    });
  }

  /**
   * Re-attach to agent children that survived a server restart (0214).
   * Reads the durable registry, checks PID aliveness, and for each still-live
   * child tail-catches the log file and restores the in-memory entry/session
   * so `isRunning()` reports true and SSE streaming resumes from this point.
   * Stale entries (PID dead) are dropped — this must not resurrect dead sessions.
   */
  async adoptRunningAgents(): Promise<void> {
    const registry = readRegistry(this.cacheDir);
    const live: DurableRegistryEntry[] = [];
    for (const rec of registry.entries) {
      if (this.entries.has(rec.taskId)) continue;
      const isReview = rec.kind === "review";
      let livePid = rec.pid;
      let alive = pidAlive(livePid);
      if (!alive && !isReview) {
        const leader = rec.processGroupLeader ?? rec.pid;
        const survivors = livePidsInRecordedGroup(leader);
        if (survivors.length > 0) {
          livePid = survivors[0];
          alive = true;
        }
      }
      // A dead non-review entry is stale — drop it (must not resurrect dead
      // sessions). A DEAD REVIEW entry, however, means the review process
      // finished sometime during the reload handoff before this process could
      // adopt it — its durable log still holds the full report, so we replay
      // it and hand completion to the new ReviewManager (0288). By the time the
      // deferred hook fires, the server has built `reviews`.
      if (!alive && !isReview) continue;
      if (!isReview && alive) {
        const groupLeader = rec.processGroupLeader ?? rec.pid;
        if (!(await verifyRecordedHarnessPid(livePid, rec.workdir))) {
          this.stopUnattachedRecordedEngineer({
            taskId: rec.taskId,
            pid: livePid,
            processGroupLeader: groupLeader,
            workdir: rec.workdir,
            branch: rec.branch,
            runId: rec.runId,
            logStem: rec.logStem,
            source: "registry",
          });
          continue;
        }
      }
      if (
        this.adoptLiveRegistryEntry({ ...rec, pid: livePid }, alive, isReview, live) &&
        !isReview &&
        alive
      ) {
        this.onOrphanEngineerNote?.(rec.taskId, adoptedActivityNote(livePid));
      }
    }
    if (live.length > 0) {
      writeRegistry(this.cacheDir, { entries: live });
    } else {
      this.clearRegistry();
    }
  }

  /**
   * After `adoptRunningAgents()`, reconcile engineers recorded on disk (registry
   * or ownership) that are still alive in the worktree but not yet tracked —
   * typical after a reload when the registry leader PID died but the harness
   * survived, or when only ownership survived a registry rewrite (#0837).
   */
  async reconcileOrphanedEngineers(tasks: Task[]): Promise<void> {
    const activeIds = new Set(
      tasks.filter((t) => t.status === "active" && !t.isArchived).map((t) => t.id),
    );
    if (activeIds.size === 0) return;
    const ownership = readProcessOwnership(this.cacheDir);
    const candidates = collectRecordedEngineerPids(
      readRegistry(this.cacheDir).entries,
      ownership,
      activeIds,
    );
    for (const cand of candidates) {
      if (this.entries.has(cand.taskId)) continue;
      const registry = readRegistry(this.cacheDir);
      const adopted = await this.adoptOrStopRecordedEngineer(cand, registry, tasks);
      if (!adopted) continue;
      const fresh = readRegistry(this.cacheDir);
      writeRegistry(this.cacheDir, {
        entries: [...fresh.entries.filter((e) => e.taskId !== cand.taskId), ...adopted],
      });
    }
  }

  /**
   * Restore one durable registry row as a live (or finished-review) runner entry.
   * Returns false when the entry was a dead review finalized asynchronously.
   */
  private adoptLiveRegistryEntry(
    rec: DurableRegistryEntry,
    alive: boolean,
    isReview: boolean,
    liveOut: DurableRegistryEntry[],
  ): boolean {
    const logStem = rec.logStem ?? rec.taskId;
    const outLog = join(this.logDir, `${logStem}.out.log`);
    const errLog = join(this.logDir, `${logStem}.err.log`);
    let session = this.sessions.get(rec.taskId) ?? this.loadSession(rec.taskId);
    if (!session) {
      session = this.emptySession();
      session.workdir = rec.workdir;
      session.engine = "plain";
    }
    session.workdir = rec.workdir;
    session.turnStartedAt = session.turnStartedAt ?? now();
    session.lastOutputAt = session.lastOutputAt ?? now();
    this.sessions.set(rec.taskId, session);
    try {
      this.replayLog(rec.taskId, outLog, "out");
      this.replayLog(rec.taskId, errLog, "err");
      this.replayLog(rec.taskId, join(this.logDir, `${rec.taskId}.log`), "out", true);
    } catch {
      /* best-effort */
    }
    if (!alive && isReview) {
      this.removeRegistryEntry(rec.taskId);
      session.accumulatedMs = Date.now() - Date.parse(session.turnStartedAt ?? now());
      setTimeout(() => {
        void Promise.resolve()
          .then(() => this.onReviewDone?.(rec.taskId, false, rec.reviewKind))
          .catch((err) => {
            this.logger?.agent(
              rec.taskId,
              "error",
              `Review completion handler failed: ${(err as Error).message}`,
            );
          });
      }, 0);
      return false;
    }
    const groupLeader = rec.processGroupLeader ?? rec.pid;
    liveOut.push({ ...rec, processGroupLeader: groupLeader });
    const tailers = [
      this.tailLog(rec.taskId, outLog, "out", true),
      this.tailLog(rec.taskId, errLog, "err", true),
    ];
    this.entries.set(rec.taskId, {
      startedAt: now(),
      workdir: rec.workdir,
      task: undefined,
      branch: rec.branch,
      runId: rec.runId,
      handoffRequested: false,
      previewRequested: false,
      adoptedPid: rec.pid,
      processGroupLeader: groupLeader,
      review: isReview,
      reviewKind: rec.kind === "review" ? rec.reviewKind : undefined,
      tailers,
    });
    return true;
  }

  /**
   * Re-attach a recorded live harness for this task/worktree when the human
   * requests a start after reload (#0837). Boot uses `reconcileOrphanedEngineers`.
   */
  /** Block a new engineer when another task's recorded live harness holds this worktree. */
  private otherTaskLiveEngineerInWorkdir(_taskId: string, cwd: string): string | undefined {
    const registry = readRegistry(this.cacheDir);
    const ownership = readProcessOwnership(this.cacheDir);
    const taskIds = new Set<string>();
    for (const e of registry.entries) {
      if (e.kind !== "review") taskIds.add(e.taskId);
    }
    for (const o of ownership) taskIds.add(o.taskId);
    const candidates = collectRecordedEngineerPids(registry.entries, ownership, taskIds).filter(
      (c) => sameWorkdirPath(c.workdir, cwd),
    );
    for (const cand of candidates) {
      if (this.recordedEngineerGroupStillLive(cand)) {
        return `This worktree already has a recorded live engineer for task #${cand.taskId} (pid ${cand.pid})`;
      }
      this.removeRegistryEntry(cand.taskId);
    }
    return undefined;
  }

  /** True when any PID from the recorded group is still running. */
  private recordedEngineerGroupStillLive(cand: RecordedEngineerPid): boolean {
    return livePidsInRecordedGroup(cand.processGroupLeader).length > 0;
  }

  /**
   * Adopt a positively identified recorded engineer, or stop the recorded group
   * when it is still live but cannot be re-attached (#0837).
   */
  private async adoptOrStopRecordedEngineer(
    cand: RecordedEngineerPid,
    registry: DurableRegistry,
    tasks?: Task[],
  ): Promise<DurableRegistryEntry[] | null> {
    if (await verifyRecordedHarnessPid(cand.pid, cand.workdir)) {
      const fromRegistry = registry.entries.find((e) => e.taskId === cand.taskId);
      const task = tasks?.find((t) => t.id === cand.taskId);
      const rec: DurableRegistryEntry = fromRegistry
        ? { ...fromRegistry, pid: cand.pid, processGroupLeader: cand.processGroupLeader }
        : {
            taskId: cand.taskId,
            pid: cand.pid,
            workdir: cand.workdir,
            branch: cand.branch || task?.branch || "",
            runId: cand.runId,
            logStem: cand.logStem ?? cand.taskId,
            kind: "engineer",
            processGroupLeader: cand.processGroupLeader,
          };
      const live: DurableRegistryEntry[] = [];
      if (this.adoptLiveRegistryEntry(rec, true, false, live)) {
        this.onOrphanEngineerNote?.(cand.taskId, adoptedActivityNote(cand.pid));
        return live;
      }
      return null;
    }
    if (this.recordedEngineerGroupStillLive(cand)) {
      this.stopUnattachedRecordedEngineer(cand);
    }
    return null;
  }

  private stopUnattachedRecordedEngineer(cand: RecordedEngineerPid): void {
    stopRecordedEngineerPid(cand.pid, cand.processGroupLeader);
    this.removeRegistryEntry(cand.taskId);
    this.onOrphanEngineerNote?.(cand.taskId, stoppedActivityNote(cand.pid));
  }

  /** Replay a durable log into a transcript, optionally decoding the legacy tagged format. */
  private replayLog(taskId: string, logFile: string, stream: "out" | "err", tagged = false): void {
    if (!existsSync(logFile)) return;
    const data = readFileSync(logFile, "utf8");
    // Replay rebuilds the transcript only — usage was already folded live and
    // (for a hot session being re-adopted) re-folding here would double-count,
    // most visibly the SUM-folded opencode deltas and `turns`. `applyUsage`
    // still appends to `session_usage_events` (deduped), so no event is lost.
    this.replayingUsage = true;
    try {
      for (const line of data.split("\n")) {
        if (!line) continue;
        if (tagged && line.startsWith("O:")) this.appendLine(taskId, "out", line.slice(2));
        else if (tagged && line.startsWith("E:")) this.appendLine(taskId, "err", line.slice(2));
        else this.appendLine(taskId, stream, line);
      }
    } finally {
      this.replayingUsage = false;
    }
  }

  /** True only while `replayLog` is rebuilding a transcript — see `applyUsage`. */
  private replayingUsage = false;

  /** Tail one durable stream file into the live transcript. */
  private tailLog(
    taskId: string,
    logFile: string,
    stream: "out" | "err",
    startAtEnd = false,
  ): { timer: ReturnType<typeof setInterval>; drain: () => void; flush: () => void } {
    // `stat.size` is a byte offset. Keep it in bytes and decode only the new
    // buffer range; slicing a decoded string with that offset loses output as
    // soon as an agent writes emoji, CJK, or any other multi-byte UTF-8.
    let lastSize = 0;
    let pending = "";
    let decoder = new StringDecoder("utf8");
    if (startAtEnd) {
      try {
        lastSize = statSync(logFile).size;
      } catch {
        /* missing log */
      }
    }
    const drain = (): void => {
      try {
        const currentSize = statSync(logFile).size;
        // A new turn truncates the same durable log path. Reset both the byte
        // cursor and decoder rather than treating the truncated file as idle.
        if (currentSize < lastSize) {
          lastSize = 0;
          decoder = new StringDecoder("utf8");
        }
        if (currentSize > lastSize) {
          const data = readFileSync(logFile);
          const delta = decoder.write(data.subarray(lastSize));
          lastSize = currentSize;
          const lines = (pending + delta).replace(/\r/g, "\n").split("\n");
          pending = lines.pop() ?? "";
          for (const line of lines) {
            if (line.length === 0) continue;
            this.appendLine(taskId, stream, line);
          }
        }
      } catch (err) {
        /* best-effort on any other error */
      }
    };
    const interval = setInterval(() => {
      if (!this.entries.has(taskId)) {
        clearInterval(interval);
        return;
      }
      drain();
    }, 200);
    interval.unref();
    // `pending` is local to this tailer (rather than Session.pending), so a
    // process that exits without its final newline needs an explicit flush.
    // Route it through appendLine to preserve structured JSON parsing.
    const flush = (): void => {
      const line = pending.trimEnd();
      pending = "";
      if (line) this.appendLine(taskId, stream, line);
    };
    return { timer: interval, drain, flush };
  }

  /** Persist a registry entry for one running task (0214). */
  private writeRegistryEntry(
    taskId: string,
    pid: number,
    workdir: string,
    branch: string,
    runId: string,
    logStem: string,
    kind?: "engineer" | "review",
    reviewKind?: "run" | "chat",
  ): void {
    const registry = readRegistry(this.cacheDir);
    const existing = registry.entries.findIndex((e) => e.taskId === taskId);
    const entry: DurableRegistryEntry = {
      taskId,
      pid,
      workdir,
      branch,
      runId,
      logStem,
      kind,
      reviewKind,
      processGroupLeader: pid,
    };
    if (existing >= 0) {
      registry.entries[existing] = entry;
    } else {
      registry.entries.push(entry);
    }
    writeRegistry(this.cacheDir, registry);
  }

  /** Remove a registry entry for a task (0214). */
  private removeRegistryEntry(taskId: string): void {
    const registry = readRegistry(this.cacheDir);
    registry.entries = registry.entries.filter((e) => e.taskId !== taskId);
    writeRegistry(this.cacheDir, registry);
  }

  /** Clear the entire durable registry (0214). */
  private clearRegistry(): void {
    try {
      const file = registryPath(this.cacheDir);
      if (existsSync(file)) unlinkSync(file);
    } catch {
      /* best-effort */
    }
  }

  // ---- Pending handoff persistence (#0235) ----

  /** Persist a handoff request for recovery across process boundaries. */
  private persistPendingHandoff(request: AgentHandoffRequest): void {
    const store = readPendingHandoffs(this.cacheDir);
    // Newer run supersedes older one for the same task.
    store.requests = store.requests.filter((r) => r.taskId !== request.taskId);
    store.requests.push(request);
    writePendingHandoffs(this.cacheDir, store);
  }

  /**
   * Drop the on-disk pending handoff after server finalization finishes (ok or
   * a recorded failure). Safe to call when none exists.
   */
  completeHandoffFinalization(taskId: string): void {
    this.clearPendingHandoff(taskId);
  }

  /**
   * Drop a persisted handoff without running finalization. Used when a task
   * leaves `active` by any route (#0505) and by internal supersede paths.
   */
  discardPendingHandoff(taskId: string): void {
    this.clearPendingHandoff(taskId);
  }

  /** Remove a persisted handoff request (by task id). */
  private clearPendingHandoff(taskId: string): void {
    const store = readPendingHandoffs(this.cacheDir);
    const before = store.requests.length;
    store.requests = store.requests.filter((r) => r.taskId !== taskId);
    if (store.requests.length < before) {
      writePendingHandoffs(this.cacheDir, store);
    }
  }

  /**
   * Recover persisted handoff requests at server boot. Validates each request
   * (task still exists, still active, branch matches, not already finalizing)
   * and re-fires onHandoff for valid ones. Idempotent: a request already in
   * handoffsInFlight is skipped.
   */
  recoverPendingHandoffs(): void {
    const store = readPendingHandoffs(this.cacheDir);
    if (store.requests.length === 0) return;
    for (const request of store.requests) {
      if (this.handoffsInFlight.has(request.taskId)) continue;
      // Validate: task must still exist and be active, branch must match.
      const task = this.getTask?.(request.taskId) ?? null;
      if (!task) {
        this.clearPendingHandoff(request.taskId);
        continue;
      }
      if (task.status !== "active") {
        this.clearPendingHandoff(request.taskId);
        continue;
      }
      if (task.branch !== request.branch) {
        this.clearPendingHandoff(request.taskId);
        continue;
      }
      // Admit to the authorized-capability map so the server's
      // consumeHandoff validation (server.ts onHandoff) succeeds. The normal
      // clean-exit path does the same in cleanup().
      this.authorizedHandoffs.set(request.runId, request);
      // Move to in-flight before firing so concurrent checks see it.
      this.handoffsInFlight.add(request.taskId);
      // Keep the persisted entry until finalization reaches a terminal result
      // (#0501). A server reload mid-check must find it on disk and re-fire.
      // Ensure the session is loaded so system()/appendLine() can write to
      // the transcript.  For a dead-interrupted task, adoptRunningAgents only
      // pre-loads sessions for live PIDs — the interrupted-turn session is on
      // disk but not yet in memory (#0235 review fix).
      if (!this.sessions.has(request.taskId)) {
        const loaded = this.loadSession(request.taskId);
        if (loaded) this.sessions.set(request.taskId, loaded);
      }
      // Surface in the transcript so the human sees recovery.
      this.system(
        request.taskId,
        "Recovering pending handoff from interrupted turn — finalizing now",
      );
      void Promise.resolve(this.onHandoff?.(request))
        .catch((err) => {
          this.appendLine(
            request.taskId,
            "sys",
            `✗ recovered handoff failed: ${(err as Error).message}`,
          );
        })
        .finally(() => {
          this.handoffsInFlight.delete(request.taskId);
          // If the server handler rejected (consumeHandoff denied, or a
          // concurrent finalization was already in flight), the capability
          // was never consumed — remove it so it does not leak and confuse
          // a later validateHandoff check.
          if (this.authorizedHandoffs.has(request.runId)) {
            this.authorizedHandoffs.delete(request.runId);
          }
          // If the task is still active after recovery, record the outcome in
          // the Activity log so the watchdog's HANDOFF_RETAINED guard can
          // unstick it: without this, the retained line permanently blocks
          // auto-surface/escalation even when recovery has already been
          // attempted and failed (#0235 review fix).
          const task = this.getTask?.(request.taskId) ?? null;
          if (task && task.status === "active") {
            this.persistHandoffFailure(
              request.taskId,
              task,
              "handoff recovery attempted · finalization failed",
            );
          }
        });
    }
  }

  /** Append trusted server orchestration progress to the retained transcript. */
  system(taskId: string, text: string): void {
    this.appendLine(taskId, "sys", text);
  }

  /** Validate that a handoff capability was minted by a successful active turn. */
  validateHandoff(request: AgentHandoffRequest): boolean {
    const issued = this.authorizedHandoffs.get(request.runId);
    return Boolean(
      issued &&
      issued.taskId === request.taskId &&
      issued.branch === request.branch &&
      this.samePath(issued.workdir, request.workdir) &&
      issued.sessionId === request.sessionId,
    );
  }

  /** Validate and expire one runner-issued handoff capability atomically. */
  consumeHandoff(request: AgentHandoffRequest): boolean {
    if (!this.validateHandoff(request)) return false;
    this.authorizedHandoffs.delete(request.runId);
    return true;
  }

  /**
   * Validate that a preview capability was minted by a real, current runner
   * turn (#0121). The capability carries the task id, the run id issued for
   * that turn, the registered branch, and the registered worktree — a forged,
   * expired (superseded by a newer run), cross-task, or path-substituted
   * request never matches all four.
   */
  validatePreview(request: AgentPreviewRequest): boolean {
    const issued = this.authorizedPreviews.get(request.runId);
    return Boolean(
      issued &&
      issued.taskId === request.taskId &&
      issued.branch === request.branch &&
      this.samePath(issued.workdir, request.workdir) &&
      issued.sessionId === request.sessionId,
    );
  }

  isRunning(taskId: string): boolean {
    this.reconcileDeadAgents();
    return this.entries.has(taskId);
  }

  /**
   * Whether an entry is registered for the key, WITHOUT reconciling dead agents.
   * For read paths (board GET, watchdog ticks) that only need to know whether
   * anything could hold the key: reconciling reads the registry and probes pids
   * for every entry, which is wrong to do once per idle task (#1083).
   */
  hasEntry(taskId: string): boolean {
    return this.entries.has(taskId);
  }

  /**
   * Whether a review's reviewer process is still running (#1083). An entry that
   * is finalizing has already exited, so it does not count, even though its
   * finalize has not settled yet.
   */
  reviewProcessLive(taskId: string): boolean {
    this.reconcileDeadAgents();
    const entry = this.entries.get(taskId);
    return entry !== undefined && !entry.finalizing;
  }

  /**
   * Drop a review entry whose process is gone but whose finalize never settled
   * (#1083). The late finalize then leaves any newer entry for the same key
   * alone. Returns true when it dropped one.
   */
  abandonFinalizing(taskId: string): boolean {
    const entry = this.entries.get(taskId);
    if (!entry?.finalizing) return false;
    this.entries.delete(taskId);
    this.removeRegistryEntry(taskId);
    this.drainQueue();
    return true;
  }

  /** Drop dead or worktree-less engineer turns before they can fence a new run. */
  reconcileDeadAgents(): string[] {
    const registry = readRegistry(this.cacheDir);
    const stale = new Set<string>();
    for (const rec of registry.entries) {
      if (rec.kind === "review") continue;
      const cwdGone = !existsSync(rec.workdir);
      const processAlive =
        pidAlive(rec.pid) || livePidsInRecordedGroup(rec.processGroupLeader ?? rec.pid).length > 0;
      if (cwdGone || !processAlive) stale.add(rec.taskId);
    }
    // Review turns are reaped too (#1083): an adopted review whose process died
    // has no `close` event, so without this its entry — and the review
    // registration that reads it — would outlive the process forever.
    for (const [taskId, entry] of this.entries) {
      if (entry.finalizing) continue;
      const cwdGone = Boolean(entry.workdir && !existsSync(entry.workdir));
      const pid = entry.proc?.pid ?? entry.adoptedPid;
      const processAlive =
        (pid !== undefined && pidAlive(pid)) ||
        (entry.processGroupLeader !== undefined &&
          livePidsInRecordedGroup(entry.processGroupLeader).length > 0);
      if (cwdGone || !processAlive) stale.add(taskId);
    }
    for (const taskId of stale) {
      const entry = this.entries.get(taskId);
      if (entry) this.cleanup(taskId, this.adoptedExitIsClean(taskId, entry), null);
      else this.removeRegistryEntry(taskId);
    }
    return [...stale];
  }

  /**
   * Whether a turn that ended with no ChildProcess handle should be treated as
   * a clean exit (#1015).
   *
   * An adopted turn (#0214) has no `proc`, so the `close` event that carries the
   * exit code never fires in this server: `reconcileDeadAgents()` is the only
   * thing that notices the process group is gone. Passing `exitedCleanly=false`
   * there booked EVERY adopted turn as a crash — "agent exited with an error",
   * a `needs_input` escalation, and queued messages handed to crash recovery
   * instead of delivered. With no exit code there is no evidence of failure, so
   * an adopted end is clean unless the replayed transcript recorded a provider
   * failure or the worktree itself is gone. A runner-aborted turn keeps its own
   * classification.
   */
  private adoptedExitIsClean(taskId: string, entry: Entry): boolean {
    if (entry.proc || entry.adoptedPid === undefined) return false;
    if (entry.abortKind) return false;
    if (entry.workdir && !existsSync(entry.workdir)) return false;
    return !this.sessions.get(taskId)?.providerFailureDetail;
  }

  /**
   * Process snapshot for the CTO idle nudge (#0873): whether the recorded
   * engineer process group is still alive, and whether a known long-running
   * work child (check, tests, build, headless browser) is running in it.
   *
   * The harness process itself is alive for the whole turn, including when the
   * model is merely thinking — that is exactly what the nudge exists for. A
   * live *child* doing a known step is the signal that the turn is busy and a
   * reminder would queue up behind real work.
   */
  async engineerProcessState(taskId: string): Promise<EngineerProcessState> {
    const entry = this.entries.get(taskId);
    if (!entry || entry.review) return { tracked: false, groupAlive: false, busyChild: null };
    const leader = entry.processGroupLeader ?? entry.proc?.pid ?? entry.adoptedPid;
    let pids: number[] = [];
    if (leader !== undefined) pids = livePidsInRecordedGroup(leader);
    // Windows has no process-group listing; fall back to the turn's own PID.
    if (pids.length === 0) {
      const own = entry.proc?.pid ?? entry.adoptedPid;
      if (own !== undefined && pidAlive(own)) pids = [own];
    }
    if (pids.length === 0) return { tracked: true, groupAlive: false, busyChild: null };

    const harnessPids = new Set<number>();
    if (leader !== undefined) harnessPids.add(leader);
    if (entry.proc?.pid !== undefined) harnessPids.add(entry.proc.pid);
    if (entry.adoptedPid !== undefined) harnessPids.add(entry.adoptedPid);

    let busyChild: string | null = null;
    for (const pid of pids) {
      if (harnessPids.has(pid)) continue;
      const label = knownWorkProcessLabel(await processCommandLine(pid));
      if (label) {
        busyChild = label;
        break;
      }
    }
    return { tracked: true, groupAlive: true, busyChild };
  }

  /**
   * Name main's CTO relaunch path calls. Same as {@link releasePhantomRunner}:
   * a dead row is cleared, a live process is left in place.
   */
  releasePhantomForStart(taskId: string): boolean {
    return this.releasePhantomRunner(taskId);
  }

  /**
   * The review turn kind ("run" | "chat") of a durable review session, if the
   * entry is one (0288). Used by ReviewManager to finalize an ADOPTED turn in
   * the right mode — the session's own `Run` record is not carried across a
   * reload, but its review kind is (persisted in the registry).
   */
  reviewKindOf(sessionKey: string): "run" | "chat" | undefined {
    return this.entries.get(sessionKey)?.reviewKind;
  }

  /**
   * Record a deliberate human pause (0070): the task stays `active` but its
   * agent is intentionally stopped, so the watchdog must not touch it (#0180).
   * Cleared automatically the moment a new turn starts for the task.
   */
  markPaused(taskId: string): void {
    this.holdPauses.delete(taskId);
    this.pausedTasks.add(taskId);
  }

  /**
   * Pause recorded because `hold` stopped a live engineer (#0960). Distinct
   * from a human `pause`, so releasing the hold (or its expiry) can drop this
   * marker without clearing a pause the person set themselves.
   */
  private readonly holdPauses = new Set<string>();

  markHoldPause(taskId: string): void {
    if (this.pausedTasks.has(taskId)) return;
    this.holdPauses.add(taskId);
    this.pausedTasks.add(taskId);
  }

  /** Clear only a pause that {@link markHoldPause} recorded. */
  clearHoldPause(taskId: string): void {
    if (!this.holdPauses.delete(taskId)) return;
    this.pausedTasks.delete(taskId);
  }

  /** True when the task was explicitly paused and no new turn has started since. */
  isPaused(taskId: string): boolean {
    return this.pausedTasks.has(taskId);
  }

  /** Explicitly paused task ids, for board clients hydrating lifecycle state. */
  pausedTaskIds(): string[] {
    return [...this.pausedTasks];
  }

  /**
   * True while the server-side handoff for a task is still finalizing (check,
   * commit, review). The process is already gone, so `isRunning` is false, but
   * the task is not stuck — the close-out pipeline owns it for a few seconds.
   */
  isHandoffInFlight(taskId: string): boolean {
    return this.handoffsInFlight.has(taskId);
  }

  /**
   * Claim the in-flight slot for a handoff that did NOT come from this runner
   * (#0507) — the Review button, a board drag, a `PATCH status: review`, or a
   * task-file edit the watcher picked up. Those routes run the same
   * finalization, and every existing consumer of `isHandoffInFlight` /
   * `hasPendingHandoff` (the task card's "requested review" hint, the CTO
   * monitor's nudge suppression, the watchdog) should see them without each
   * one having to know which route asked.
   *
   * Returns false when a finalization is already running for the task, so the
   * caller can tell the human rather than starting a second concurrent check.
   */
  markHandoffInFlight(taskId: string): boolean {
    if (this.handoffsInFlight.has(taskId)) return false;
    this.handoffsInFlight.add(taskId);
    return true;
  }

  /** Release a slot claimed by {@link markHandoffInFlight}. Always paired. */
  releaseHandoffInFlight(taskId: string): void {
    this.handoffsInFlight.delete(taskId);
    // Messages that arrived while the handoff was finalizing were queued
    // rather than lost (#0821). Now that the task is free, deliver them: an
    // auto-bounce resume is queued this way when a fast review finishes before
    // the finalization's `finally` runs, and without this it sat until the next
    // start/send — which is exactly the "engineer never resumed" timeout a
    // loaded runner produced (#0900). A task that landed in `review`/`done`
    // keeps its queue for the next start instead: the engineer must not begin
    // editing while sign-off is in progress.
    const task = this.getTask?.(taskId);
    if (task && task.status !== "active") return;
    this.deliverQueuedMessages(taskId);
  }

  /**
   * True when the task has a pending or in-flight handoff — either actively
   * finalizing or retained on disk waiting for the next server start. Used to
   * show "Requested review" instead of "Paused" on the task card.
   */
  hasPendingHandoff(taskId: string): boolean {
    if (this.handoffsInFlight.has(taskId)) return true;
    const store = readPendingHandoffs(this.cacheDir);
    return store.requests.some((r) => r.taskId === taskId);
  }

  /**
   * True when the task's last engineer turn exited with an error and never
   * emitted the engineer's own handoff signal (#0869). The server must not act
   * on a review/status write from that turn — a crash is not a handoff.
   */
  suppressesHandoffAfterCrash(taskId: string): boolean {
    return this.crashedNoHandoff.has(taskId);
  }

  /** Live run telemetry for a task's session — zeros/nulls when none exists yet. */
  stats(taskId: string): AgentSessionStats {
    return this.snapshotStats(taskId);
  }

  running(): RunningAgentInfo[] {
    const out: RunningAgentInfo[] = [];
    for (const [id, e] of this.entries) {
      const session = this.sessions.get(id);
      out.push({
        id,
        pid: e.adoptedPid ?? e.proc?.pid ?? -1,
        startedAt: e.startedAt,
        lastOutputAt: session?.lastOutputAt ?? null,
        workdir: e.workdir,
        runId: e.runId,
        turnMarker: turnMarker(this.config.root, id, e.runId),
      });
    }
    return out;
  }

  /** Query historical stats for a task from the database. */
  taskStats(taskId: string) {
    return this.db?.getTaskStats(taskId) ?? null;
  }

  /** Query historical stats grouped by session type from the database. */
  sessionTypeStats() {
    return this.db?.getSessionTypeStats() ?? [];
  }

  /** Per-day usage totals (server's local time). */
  dailyTotals() {
    return this.db?.getDailyTotals() ?? [];
  }

  /** Query board-level summary stats from the database, optionally scoped to a usage range (0334). */
  boardStats(range: UsageRange = "all") {
    return this.db?.getBoardStats(range) ?? null;
  }

  /**
   * Spawn the coding agent on the task. Never blocks — the child runs
   * detached from the HTTP response. Returns a StartResult describing the
   * launch attempt; an async spawn failure is emitted as agent.exited.
   *
   * `opts.cwd` is the task's worktree directory when one was provisioned;
   * defaults to the repo root so launch still works (best-effort) when
   * worktree setup failed or the task's branch is the main checkout.
   */
  start(
    task: Task,
    branch: string,
    agent: Agent,
    opts: {
      cwd?: string;
      contextPack?: string;
      resumePreamble?: string;
      freshSession?: boolean;
      /** Internal: a crash-recovery relaunch must keep the crash guard (#0869). */
      fromCrashRecovery?: boolean;
      /** Explicit `repoos start --force` may spawn a held task (#0960). */
      bypassHold?: boolean;
    } = {},
  ): StartResult {
    if (!DRIVABLE_CLIS.has(agent.cli)) {
      return { ok: false, reason: unsupportedCliMessage(agent.cli) };
    }
    this.checkExpiredMessages();
    const cwd = opts.cwd ?? this.config.root;
    this.releasePhantomRunner(task.id);
    if (
      this.entries.has(task.id) ||
      this.handoffsInFlight.has(task.id) ||
      this.queuedIds.has(task.id)
    ) {
      return { ok: false, reason: "task is already running or finalizing" };
    }
    // A human-driven start/send is a fresh attempt: the previous crash no
    // longer suppresses review requests. An automatic crash-recovery relaunch
    // keeps the guard until the turn ends cleanly (#0869).
    if (!opts.fromCrashRecovery) this.crashedNoHandoff.delete(task.id);
    const session = this.sessions.get(task.id) ?? this.loadSession(task.id) ?? this.emptySession();
    this.captureUsageBaseline(session);
    session.workdir = cwd;
    // A session id belongs to the CLI that minted it. Switching engines must
    // not carry it over, or the new CLI would never capture its own id (the
    // parsers only set one when none is present) and follow-ups would hand a
    // foreign id to the new CLI's resume flag.
    const engine = engineForCli(agent.cli);
    if (session.engine !== engine) session.sessionId = undefined;
    if (opts.freshSession && session.sessionId) {
      session.sessionId = undefined;
      this.recordEntry(task.id, session, "sys", {
        type: "sys",
        d: "Starting a fresh agent conversation in the existing worktree.",
      });
    }
    session.engine = engine;
    // Choose this launch's session id client-side so a parse miss cannot strand
    // the conversation: it is recorded (and persisted) before spawn, so the
    // next turn resumes the same provider session instead of going cold.
    // - An explicit fresh start gets a brand-new id, never the ordinary task id
    //   it is replacing (which would reopen the conversation the user reset).
    // - Any other start reuses the id already recorded for this conversation —
    //   a prior fresh id included — falling back to the ordinary task id only
    //   on the first launch.
    let launchSessionId: string | undefined;
    if (supportsChosenSessionId(agent.cli)) {
      launchSessionId = opts.freshSession
        ? agent.cli === "muse"
          ? randomUUID()
          : freshSessionId(task.id, "engineer")
        : (session.sessionId ?? newConversationSessionId(agent.cli, task.id, "engineer"));
      session.sessionId = launchSessionId;
    }
    session.task = task;
    session.branch = branch;
    session.agent = agent.name;
    session.model = agent.model;
    session.cli = agent.cli;
    this.sessions.set(task.id, session);
    // Persist the chosen id up front: a crash before the first output line must
    // not lose it, or the next turn would fall back to the ordinary id.
    this.schedulePersist(task.id);
    const selectedSkills = selectSkillsForRun(task, agent, this.config);
    // Only note it in the transcript when a skill was actually injected — a
    // "no skills selected" line on every single run is pure noise, and nothing
    // downstream keys off its presence.
    if (selectedSkills.length) {
      this.recordEntry(task.id, session, "sys", {
        s: "sys",
        d: `Skill routing: ${selectedSkills.map((skill) => skill.name).join(", ")}`,
      });
    }
    // Make it visible in the task drawer that the prompt carried the story's
    // background, and how big the definition excerpt was (#0691). Recorded once
    // per launch; silent for an untagged task.
    const storySummary = storyContextSummary(task, this.config);
    if (storySummary) {
      this.recordEntry(task.id, session, "sys", { s: "sys", d: storySummary });
    }
    // Deliver any messages queued while the previous turn was running.
    const queued = this.prepareQueuedMessages(task.id, session);
    const queuedMessagesPreamble = queued.preamble;

    const mission = missionFor(
      task,
      branch,
      cwd,
      agent,
      this.config,
      opts.contextPack,
      opts.resumePreamble
        ? `${queuedMessagesPreamble}${opts.resumePreamble}`
        : queuedMessagesPreamble || undefined,
      selectedSkills,
    );
    const { cmd, args } = cliCommand(agent, mission, cwd, { sessionId: launchSessionId });
    return this.spawnOrQueue(task.id, cmd, args, cwd, task, branch, {
      bypassHold: opts.bypassHold,
      onSpawn: queued.onSpawn,
    });
  }

  /** Start a persistent, non-task conversation with an explicit role mission. */
  startChat(
    sessionId: string,
    text: string,
    agent: Agent,
    repositoryContext: string,
    promptBuilder: (text: string, context: string, agent: Agent) => string = repoGuidePrompt,
    opts: { cwd?: string; emitHumanTurn?: boolean } = {},
  ): StartResult {
    if (!DRIVABLE_CLIS.has(agent.cli)) {
      return { ok: false, reason: unsupportedCliMessage(agent.cli) };
    }
    if (this.entries.has(sessionId) || this.queuedIds.has(sessionId)) {
      // A chat send while the agent is busy is queued and delivered when the
      // current turn ends (#0821) instead of refused, so the human can keep
      // typing without waiting for the turn.
      return this.queueMessageForDelivery(sessionId, text, agent, {
        ...(opts.cwd ? { cwd: opts.cwd } : {}),
        ...(opts.emitHumanTurn ? { emitHumanTurn: true } : {}),
      });
    }
    if (this.sessions.has(sessionId)) {
      return { ok: false, reason: "conversation already exists — send a follow-up instead" };
    }
    const cwd = opts.cwd ?? this.config.root;
    const human: AgentOutputEntry = { type: "human", text, at: new Date().toISOString() };
    const session: Session = {
      lines: [human],
      pending: "",
      bytes: entryBytes(human),
      workdir: cwd,
      engine: engineForCli(agent.cli),
      agent: agent.name,
      model: agent.model,
      cli: agent.cli,
      accumulatedMs: 0,
      stalledEmitted: false,
      silentAwakeMs: 0,
      lastStallTickMs: Date.now(),
      degenerate: new DegenerateOutputTracker(),
      degenerateRetried: false,
    };
    this.sessions.set(sessionId, session);
    // Persist immediately so the opening turn survives a reload even if the
    // agent never produces output before the next restart.
    this.schedulePersist(sessionId);
    if (opts.emitHumanTurn) this.broadcastHumanTurn(sessionId, human);
    const mission =
      agent.name === DEBUGGER_NAME
        ? debuggerPrompt(text, repositoryContext, agent)
        : promptBuilder(text, repositoryContext, agent);
    const { cmd, args } = cliCommand(agent, mission, cwd);
    return this.spawnOrQueue(sessionId, cmd, args, cwd);
  }

  /**
   * Queue a message for a task's session WITHOUT starting a turn.
   *
   * Used for the handoff outcome (#1028): the engineer has already ended its
   * turn, so the result must arrive at the start of its NEXT turn rather than
   * spawning an immediate resume. The existing queued-message delivery
   * (`prepareQueuedMessages` on the next start/send, or end-of-turn delivery)
   * carries it with the usual activity record.
   */
  queueTaskMessage(
    taskId: string,
    text: string,
    agent: Agent,
    opts: {
      resumePreamble?: string;
      skipBoardDivergence?: boolean;
      cwd?: string;
      emitHumanTurn?: boolean;
    } = {},
  ): StartResult {
    if (!DRIVABLE_CLIS.has(agent.cli)) {
      return { ok: false, reason: unsupportedCliMessage(agent.cli) };
    }
    this.checkExpiredMessages();
    return this.queueMessageForDelivery(taskId, text, agent, opts);
  }

  /**
   * Stream a human turn that was appended straight onto a session's lines
   * instead of flowing through `recordEntry` (which broadcasts as it records).
   *
   * Interactive chats (Debugger, RepoOS Guide, task agent, PM) render their own
   * turn optimistically and would double-render a broadcast, so callers opt in
   * — a programmatic handoff ("Send to Debugger", a repair action) has no
   * client-side insert to fall back on, and without this the transcript jumps
   * straight to the assistant with no visible prompt (#0443).
   */
  private broadcastHumanTurn(sessionId: string, entry: AgentOutputEntry): void {
    this.emit({
      type: "agent.output",
      id: sessionId,
      entry: entry.at ? entry : { ...entry, at: new Date().toISOString() },
      stream: "out",
      at: now(),
    });
  }

  /**
   * Spawn a durable REVIEW turn under a synthetic session key (0288), so the
   * reviewer survives a server reload the same way engineer/PM turns do: the
   * child's stdout/stderr stream to durable log files and its PID is registered
   * so the next server's `adoptRunningAgents()` re-attaches and replays any
   * output written during the handoff. On completion — even post-reload —
   * `cleanup()` fires `onReviewDone` for the owning ReviewManager to finalize.
   *
   * Unlike `start`/`send`, the review agent is deliberately NOT given
   * `REPOOS_TASK_ID` / `REPOOS_API_URL`, leaving it without a direct pointer to
   * the control plane's task endpoints (review.ts layer 2). Tool permission
   * flags may still allow filesystem writes. `kind: "review"` is persisted so
   * adoption knows to re-attach as a review.
   *
   * `reset: true` (a fresh run) clears any prior conversation; a chat turn
   * (`reset: false`, with `humanEntry`) continues the existing one.
   */
  startReview(
    sessionKey: string,
    agent: Agent,
    mission: string,
    cwd: string,
    opts: {
      humanEntry?: AgentOutputEntry;
      reset?: boolean;
      reviewKind?: "run" | "chat";
      /**
       * A chosen id for a fresh review run (#0639). A review chat turn passes
       * none and continues the id recorded by its run. Without a run id, pi
       * minted an id RepoOS could only capture from output — a parse miss
       * meant the follow-up started cold.
       */
      sessionId?: string;
    } = {},
  ): StartResult {
    if (!DRIVABLE_CLIS.has(agent.cli)) {
      return { ok: false, reason: unsupportedCliMessage(agent.cli) };
    }
    if (this.entries.has(sessionKey)) {
      return { ok: false, busy: true, reason: "a review is already running for this task" };
    }
    let session = this.sessions.get(sessionKey) ?? this.loadSession(sessionKey);
    if (!session || opts.reset) {
      session = this.emptySession();
    }
    if (opts.reset) {
      session.lines = [];
      session.bytes = 0;
    }
    session.workdir = cwd;
    // Same rule as engineer sessions: a session id belongs to the CLI that
    // minted it, so an engine switch (override edited between turns) drops it
    // rather than handing one CLI's id to another's resume flag.
    const engine = engineForCli(agent.cli);
    if (session.engine !== engine) session.sessionId = undefined;
    session.engine = engine;
    session.agent = agent.name;
    session.model = agent.model;
    if (opts.sessionId) session.sessionId = opts.sessionId;
    if (opts.humanEntry) {
      session.lines.push(opts.humanEntry);
      session.bytes += entryBytes(opts.humanEntry);
      while (session.bytes > OUTPUT_CAP_BYTES) {
        const dropped = session.lines.shift();
        if (!dropped) break;
        session.bytes -= entryBytes(dropped);
      }
    }
    this.sessions.set(sessionKey, session);
    // Persist the chosen id up front: a review is durable, and a reload before
    // the first output line must not lose the id the follow-up will resume.
    this.schedulePersist(sessionKey);
    const { cmd, args } = reviewCommand(agent, mission, cwd, {
      sessionId: session.sessionId,
      resume: !opts.reset,
    });
    return this.spawnTurn(sessionKey, cmd, args, cwd, undefined, "", {
      review: true,
      reviewKind: opts.reviewKind ?? "run",
    });
  }

  /** Release a durable review session from the in-memory map (its file stays). */
  discardReviewSession(sessionKey: string): void {
    this.sessions.delete(sessionKey);
  }

  /**
   * Send a follow-up message to a task's session, resuming the same
   * conversation as a new turn. Rejected when the task has no session yet
   * (`ok: false`) or when a turn is already running (`ok: false, busy: true`).
   */
  send(
    taskId: string,
    text: string,
    agent: Agent,
    opts: {
      resumePreamble?: string;
      skipBoardDivergence?: boolean;
      cwd?: string;
      emitHumanTurn?: boolean;
      /**
       * An automatic/advisory message (the CTO completion nudge). It is still
       * delivered when the turn ends, but it must never defer a handoff the
       * engineer already requested (#0715/#1016). A human message still does.
       */
      automatic?: boolean;
      /** Internal: an automatic resume keeps the crash guard (#0869). */
      fromCrashRecovery?: boolean;
    } = {},
  ): StartResult {
    if (!DRIVABLE_CLIS.has(agent.cli)) {
      return { ok: false, reason: unsupportedCliMessage(agent.cli) };
    }
    this.checkExpiredMessages();
    if (!opts.fromCrashRecovery) this.crashedNoHandoff.delete(taskId);
    // Completed/non-task conversations are deliberately not preloaded at boot.
    // Hydrate one on demand so a persisted RepoOS Guide transcript can resume
    // after a server reload instead of being visible-but-unsendable.
    const session = this.sessions.get(taskId) ?? this.loadSession(taskId);
    if (!session) {
      return { ok: false, reason: "no session for this task — start work first" };
    }
    if (
      this.entries.has(taskId) ||
      this.handoffsInFlight.has(taskId) ||
      this.queuedIds.has(taskId)
    ) {
      // Queue the message for delivery when the current turn ends (#0821).
      return this.queueMessageForDelivery(taskId, text, agent, opts);
    }
    const queued = this.prepareQueuedMessages(taskId, session);
    return this.buildResume(taskId, session, text, agent, opts, queued.preamble, queued.onSpawn);
  }

  /**
   * Queue a message sent while a task/chat agent is busy (#0821). Persisted so
   * it survives a restart, and delivered — in order, with the activity log
   * recording it — when the current turn ends, the task is next started, or a
   * follow-up is sent. Returns `queued: true` so callers can show the state.
   */
  private queueMessageForDelivery(
    id: string,
    text: string,
    agent: Agent,
    opts: {
      resumePreamble?: string;
      skipBoardDivergence?: boolean;
      cwd?: string;
      emitHumanTurn?: boolean;
      automatic?: boolean;
    },
  ): StartResult {
    const messages = this.queuedMessages.get(id) ?? [];
    const currentTime = new Date().toISOString();
    messages.push({ text, agent, opts, queuedAt: currentTime });
    this.queuedMessages.set(id, messages);
    // Track the time of the first message in the queue for the overdue flag.
    if (!this.messageQueuedAt.has(id)) {
      this.messageQueuedAt.set(id, currentTime);
    }
    this.persistQueuedMessages();
    this.recordTaskActivity(id, `message_queued at ${currentTime}`);
    return { ok: true, queued: true };
  }

  /** Read a launch's queue snapshot; acknowledge it only after an actual spawn.
   * Slot/pressure deferral, cancellation and any refusal leave it durable.
   * Messages arriving while the launch waits belong to the next turn. */
  private prepareQueuedMessages(
    id: string,
    session: Session,
  ): {
    preamble: string;
    onSpawn: () => void;
  } {
    const msgs = [...(this.queuedMessages.get(id) ?? [])];
    return {
      preamble: msgs.length
        ? `## Queued messages:\n\n${msgs.map((msg) => `- ${msg.text}`).join("\n")}\n\n`
        : "",
      onSpawn: () => {
        if (!msgs.length) return;
        const pending = this.queuedMessages.get(id) ?? [];
        const delivered = pending.filter((msg) => msgs.includes(msg));
        if (!delivered.length) return;
        for (const msg of delivered) {
          const entry: AgentOutputEntry = { type: "human", text: msg.text, at: msg.queuedAt };
          session.lines.push(entry);
          session.bytes += entryBytes(entry);
        }
        while (session.bytes > OUTPUT_CAP_BYTES) {
          const dropped = session.lines.shift();
          if (!dropped) break;
          session.bytes -= entryBytes(dropped);
        }
        const remaining = pending.filter((msg) => !msgs.includes(msg));
        if (remaining.length) {
          this.queuedMessages.set(id, remaining);
          this.messageQueuedAt.set(id, remaining[0].queuedAt);
        } else {
          this.queuedMessages.delete(id);
          this.messageQueuedAt.delete(id);
        }
        this.messageOverdueFlagged.delete(id);
        this.schedulePersist(id);
        this.persistQueuedMessages();
        this.recordTaskActivity(id, `message_delivered: ${delivered.length} message(s)`);
        this.maybeClearDeferredHandoffResumeCount(id);
      },
    };
  }

  /**
   * The resume-turn tail shared by `send` and end-of-turn queue delivery
   * (#0821): append the current human turn (when non-empty), resolve the
   * session's task, pick the session id, and launch the resumed turn. The
   * queued-message preamble is prepended to any resume preamble.
   */
  private buildResume(
    id: string,
    session: Session,
    text: string,
    agent: Agent,
    opts: {
      resumePreamble?: string;
      skipBoardDivergence?: boolean;
      cwd?: string;
      emitHumanTurn?: boolean;
    },
    queuedPreamble: string,
    onSpawn?: () => void,
  ): StartResult {
    // Before any session write. A refusal must leave the queue and the
    // transcript untouched so the message can be delivered after unhold.
    const holdTask = this.getTask?.(id);
    if (holdTask && isHoldActive(holdTask)) {
      const reason = holdTask.holdReason ? `: ${holdTask.holdReason}` : "";
      return {
        ok: false,
        reason: `Task #${id} is held${reason} — use "repoos unhold ${id}" to release it`,
      };
    }
    this.sessions.set(id, session);
    session.agent = agent.name;
    session.model = agent.model;
    session.cli = agent.cli;
    const cwd = opts.cwd ?? session.workdir ?? this.config.root;
    session.workdir = cwd;
    this.captureUsageBaseline(session);
    if (text) {
      const entry: AgentOutputEntry = { type: "human", text, at: new Date().toISOString() };
      session.lines.push(entry);
      session.bytes += entryBytes(entry);
      while (session.bytes > OUTPUT_CAP_BYTES) {
        const dropped = session.lines.shift();
        if (!dropped) break;
        session.bytes -= entryBytes(dropped);
      }
      this.schedulePersist(id);
      if (opts.emitHumanTurn) this.broadcastHumanTurn(id, entry);
    }
    // Prepend queued messages to resumePreamble
    const fullPreamble = queuedPreamble
      ? opts.resumePreamble
        ? `${queuedPreamble}${opts.resumePreamble}`
        : queuedPreamble
      : opts.resumePreamble;
    // On resume turns, resolve the task from the index if not already set in the session.
    // This ensures task/branch are always available for handoff finalization.
    if (!session.task && this.getTask) {
      const resolvedTask = this.getTask(id);
      if (resolvedTask) {
        session.task = resolvedTask;
        session.branch = resolvedTask.branch;
      }
    }
    const fullText = (fullPreamble ? `${fullPreamble}\n\n${text}` : text).trim();
    // #0715: a pi resume prompt is usually just "continue" (or a recovery
    // instruction), so the handoff trigger must be appended here too. Only the
    // engineer conversation gets it — a review/chat turn has its own ending.
    const resumeText =
      agent.cli === "pi" && classifySessionType(agent.name, id) === "engineer"
        ? withPiHandoffInstruction(fullText, id)
        : fullText;
    // session.sessionId is only meaningful to the CLI that produced it — if
    // agent.cli has since changed (override edited/cleared between turns),
    // reusing it would hand one CLI's session id to a different CLI's
    // --resume flag (e.g. an opencode `ses_...` id passed to `claude
    // --resume`, which requires a UUID and errors out). Drop it and let
    // resumeCommand fall back to a fresh/most-recent-session start instead.
    const engine = engineForCli(agent.cli);
    if (session.engine !== engine) {
      session.sessionId = undefined;
      session.engine = engine;
    }
    let sessionId = session.sessionId;
    // A parse miss on the first launch must not cost a cold session: recompute
    // the deterministic engineer id and resume it. Only an engineer
    // conversation qualifies — chats are not task-bound and have no stable id
    // to fall back to.
    if (
      !sessionId &&
      supportsChosenSessionId(agent.cli) &&
      classifySessionType(agent.name, id) === "engineer"
    ) {
      sessionId = newConversationSessionId(agent.cli, id, "engineer");
      session.sessionId = sessionId;
    }
    if (agent.cli === "antigravity" && !sessionId) {
      this.recordEntry(id, session, "sys", {
        type: "sys",
        d: "Antigravity conversation id unavailable; starting a clearly-labelled fresh turn instead of guessing a session.",
      });
    }
    const { cmd, args } = resumeCommand(agent, resumeText, sessionId, cwd);
    return this.spawnOrQueue(id, cmd, args, cwd, session.task, session.branch, {
      skipBoardDivergence: opts.skipBoardDivergence,
      onSpawn,
    });
  }

  /** The retained transcript for a task, or null when no session exists. */
  output(taskId: string): Session | null {
    return this.sessions.get(taskId) ?? this.loadSession(taskId);
  }

  /** Whether a session exists for a key (in memory or persisted on disk). */
  hasSession(sessionKey: string): boolean {
    return this.sessions.has(sessionKey) || this.readPersisted(sessionKey) !== null;
  }

  /** A persisted Copilot id can be malformed by legacy text extraction. */
  invalidResumeReason(taskId: string, agent: Agent): string | undefined {
    if (agent.cli !== "github copilot") return undefined;
    const session = this.sessions.get(taskId) ?? this.loadSession(taskId);
    if (
      session?.engine === "copilot" &&
      session.sessionId &&
      !isValidCopilotSessionId(session.sessionId)
    ) {
      return "The saved GitHub Copilot conversation ID is invalid. Start a fresh conversation in this worktree to keep its files and branch.";
    }
    return undefined;
  }

  /** Drop a session both in memory and from disk (a fresh review run). */
  clearSession(sessionKey: string): void {
    this.sessions.delete(sessionKey);
    const file = this.sessionFile(sessionKey);
    if (file && existsSync(file)) {
      try {
        unlinkSync(file);
      } catch {
        /* best-effort */
      }
    }
  }

  /**
   * Mark a task transcript complete and release its RAM. If its child is still
   * draining after a stop request, cleanup performs the final flush/eviction.
   */
  complete(taskId: string): void {
    // Task is leaving active — clear any persisted handoff (#0235).
    this.clearPendingHandoff(taskId);
    for (const [runId, req] of this.authorizedPreviews) {
      if (req.taskId === taskId) this.authorizedPreviews.delete(runId);
    }
    if (this.entries.has(taskId)) {
      this.pendingCompletion.add(taskId);
      return;
    }
    this.finishCompletion(taskId);
  }

  /** Flush all debounced transcript writes before shutdown/reload handover. */
  flushAll(): void {
    for (const taskId of this.writeTimers.keys()) this.persist(taskId);
  }

  /**
   * Rehydrate the queued-message store at boot (#0821). Messages queued while a
   * turn was running survive a server restart instead of vanishing with the
   * old process; delivery resumes on the next start/send or turn end.
   */
  private loadQueuedMessages(): void {
    const store = readQueuedMessages(this.cacheDir);
    for (const entry of store.entries) {
      if (entry.messages.length === 0 || this.queuedMessages.has(entry.id)) continue;
      this.queuedMessages.set(
        entry.id,
        entry.messages.map((m) => ({ ...m, opts: { ...m.opts } })),
      );
      this.messageQueuedAt.set(entry.id, entry.messages[0].queuedAt);
    }
  }

  /** Persist the queued-message store to disk (#0821). Best-effort. */
  private persistQueuedMessages(): void {
    const entries = Array.from(this.queuedMessages.entries())
      .filter(([, msgs]) => msgs.length > 0)
      .map(([id, messages]) => ({ id, messages }));
    writeQueuedMessages(this.cacheDir, { entries });
  }

  /**
   * Local slot capacity after subtracting engineers running in OTHER registered
   * RepoOS servers on this machine (#0871). `maxConcurrentAgents` is per
   * process; on a laptop with two projects each server used to assume it owned
   * every core. The registry's per-server engineer count makes the cap
   * machine-wide without an HTTP call in a start path.
   *
   * Only a registered control plane applies the deduction: an ephemeral test
   * harness or an unregistered one-shot runner must not inherit another
   * project's load (or a stale registry file) and refuse to start.
   */
  private machineCapacity(): { capacity: number; otherEngineers: number } {
    let otherEngineers = 0;
    try {
      const counts = registeredEngineerCount(this.config.root);
      if (counts.servers.some((s) => s.own)) otherEngineers = counts.others;
    } catch {
      /* registry unreadable — behave as the only server */
    }
    return {
      capacity: effectiveAgentCapacity(this.maxConcurrentAgents, otherEngineers),
      otherEngineers,
    };
  }

  /**
   * Machine-pressure verdict for a new start, using this runner's injected
   * sample when one was supplied (#0900).
   */
  private pressureHold(): string | null {
    return pressureReason(this.config, undefined, this.pressureProbe);
  }

  /**
   * Gate for every spawnTurn call site: at capacity, defer the spawn
   * instead of oversubscribing the machine. The caller still gets `ok: true`
   * immediately — `queued: true` distinguishes "will run shortly" from
   * "running now" without changing callers' happy-path handling. `id` is
   * marked busy via queuedIds so a second start/send for the same task/chat
   * while queued is rejected the same way an already-running one would be.
   */
  private spawnOrQueue(
    id: string,
    cmd: string,
    args: string[],
    cwd: string,
    task?: Task,
    branch?: string,
    opts: {
      skipBoardDivergence?: boolean;
      review?: boolean;
      reviewKind?: "run" | "chat";
      crushSessionsBefore?: string[];
      bypassHold?: boolean;
      onSpawn?: () => void;
    } = {},
  ): StartResult {
    const refusal = antigravityWorktreeRefusal(cmd, args, cwd, task);
    if (refusal) return { ok: false, reason: refusal };
    const lockRefusal = worktreeReviewLockRefusal(
      this.config.root,
      this.cacheDir,
      cwd,
      task?.id,
      task?.status,
      branch ?? task?.branch,
    );
    if (lockRefusal) return { ok: false, reason: lockRefusal };
    const checkGateRefusal = checkGateEngineerBusyRefusal(this.config.root, this.cacheDir, cwd);
    if (checkGateRefusal) return { ok: false, reason: checkGateRefusal };
    if (task && !opts.review) {
      const worktreeRefusal = this.otherTaskLiveEngineerInWorkdir(task.id, cwd);
      if (worktreeRefusal) return { ok: false, reason: worktreeRefusal };
    }
    const pressure = this.pressureHold();
    if (pressure) {
      this.queuedIds.set(id, now());
      this.queuedMeta.set(id, { reason: "pressure", detail: pressure });
      this.writeAgentPressureMarker(id, pressure);
      this.startQueue.push(() => {
        this.finishAgentQueued(id);
        this.spawnOrQueue(id, cmd, args, cwd, task, branch, opts);
      });
      this.logger?.agent(id, "info", pressure);
      // Surface the verdict in the server log too (#0900): a held start during
      // a gate run is the difference between "the branch failed" and "the
      // runner was under memory pressure", and the task log alone is easy to
      // miss when diagnosing a remote failure.
      this.logger?.system("warn", "Pressure guard held an engineer start", {
        taskId: id,
        reason: pressure,
      });
      this.emit({
        type: "agent.queued",
        id,
        at: now(),
        reason: "pressure",
        detail: pressure,
      });
      this.schedulePressureRetry();
      return { ok: true, queued: true };
    }
    if (cmd === "crush" && opts.crushSessionsBefore === undefined) {
      this.queuedIds.set(id, now());
      this.queuedMeta.set(id, {
        reason: "slot",
        detail: "Preparing a Crush session baseline before launch",
      });
      this.emit({
        type: "agent.queued",
        id,
        at: now(),
        reason: "slot",
        detail: "Preparing a Crush session baseline before launch",
      });
      void readCrushSessionIds(cwd)
        .then((before) => {
          this.finishAgentQueued(id);
          const result = this.spawnOrQueue(id, cmd, args, cwd, task, branch, {
            ...opts,
            crushSessionsBefore: before ?? [],
          });
          if (!result.ok) {
            this.emit({
              type: "agent.exited",
              id,
              at: now(),
              exitCode: 1,
              cause: result.reason ?? "could not launch the agent",
            });
          }
        })
        .catch((error) => {
          this.finishAgentQueued(id);
          console.error(
            `[repoos] could not read Crush session baseline for ${id}: ${(error as Error).message}`,
          );
          this.spawnOrQueue(id, cmd, args, cwd, task, branch, {
            ...opts,
            crushSessionsBefore: [],
          });
        });
      return { ok: true, queued: true };
    }
    const { capacity, otherEngineers } = this.machineCapacity();
    if (this.entries.size < capacity) {
      return this.spawnTurn(id, cmd, args, cwd, task, branch, opts);
    }
    const machine =
      otherEngineers > 0
        ? ` · ${otherEngineers} engineer${otherEngineers === 1 ? "" : "s"} on other RepoOS servers`
        : "";
    const slotDetail = `${this.entries.size}/${capacity} agent processes already running${machine}`;
    this.queuedIds.set(id, now());
    this.queuedMeta.set(id, {
      reason: "slot",
      detail: `Waiting for a free agent slot (${slotDetail})`,
    });
    this.startQueue.push(() => {
      this.finishAgentQueued(id);
      this.spawnTurn(id, cmd, args, cwd, task, branch, opts);
    });
    this.logger?.agent(id, "info", `Queued — ${slotDetail}.`);
    this.emit({
      type: "agent.queued",
      id,
      at: now(),
      reason: "slot",
      detail: this.queuedMeta.get(id)!.detail,
    });
    return { ok: true, queued: true };
  }

  private finishAgentQueued(id: string): void {
    this.queuedIds.delete(id);
    this.queuedMeta.delete(id);
    this.clearAgentPressureMarker(id);
    this.emit({ type: "agent.dequeued", id, at: now() });
  }

  private writeAgentPressureMarker(taskId: string, message: string): void {
    if (!/^\d+$/.test(taskId)) return;
    // `cacheDir` here is repo-relative: `writeQueueMarker` joins it under the
    // repo root, and the queue API reads it the same way. Passing the runner's
    // absolute `this.cacheDir` wrote the marker to `<root>/<root>/.repoos/...`,
    // so a pressure-held start was invisible to the UI (#0900).
    writeQueueMarker(this.config.root, this.config.cacheDir ?? ".repoos", {
      taskId,
      kind: "pressure",
      ahead: 0,
      position: 0,
      message,
      since: new Date().toISOString(),
    });
  }

  private clearAgentPressureMarker(taskId: string): void {
    if (!/^\d+$/.test(taskId)) return;
    clearQueueMarker(this.config.root, this.config.cacheDir ?? ".repoos", taskId, "pressure");
  }

  /** Tasks/chats currently waiting for a free maxConcurrentAgents slot. */
  queued(): { id: string; queuedAt: string; reason?: "pressure" | "slot"; detail?: string }[] {
    return Array.from(this.queuedIds.entries()).map(([id, queuedAt]) => {
      const meta = this.queuedMeta.get(id);
      return { id, queuedAt, reason: meta?.reason, detail: meta?.detail };
    });
  }

  /**
   * Whether a start/send for this id is being held for a free slot (#0542).
   * The agent-completed notification uses it so a turn accepted just before
   * an exit (pending in the queue, not yet an entry) is never mistaken for
   * "nothing is running".
   */
  isQueued(taskId: string): boolean {
    return this.queuedIds.has(taskId);
  }

  /** True when one or more human messages are waiting to be delivered (#0865). */
  hasQueuedMessages(taskId: string): boolean {
    const msgs = this.queuedMessages.get(taskId);
    return !!msgs && msgs.length > 0;
  }

  /**
   * Queued messages that must be read before a handoff may finalize (#0865).
   * Automatic advisory messages (a CTO completion nudge) are excluded: they are
   * delivered on the next turn, but a nudge that happened to queue while the
   * engineer was working must not defer the very handoff it was nudging toward
   * (#0715 — the #1016 Activity showed every turn deferred by one stale nudge).
   */
  private blockingQueuedMessages(taskId: string): QueuedMessageRecord[] {
    return (this.queuedMessages.get(taskId) ?? []).filter((m) => m.opts?.automatic !== true);
  }

  private hasBlockingQueuedMessages(taskId: string): boolean {
    return this.blockingQueuedMessages(taskId).length > 0;
  }

  /**
   * The deferred-handoff auto-resume counter is scoped to one deferral episode:
   * it caps how many times we re-launch after deferring while messages are still
   * unread. Once blocking messages are delivered, reset it so a later deferral
   * gets a fresh budget (#1057).
   */
  private maybeClearDeferredHandoffResumeCount(taskId: string): void {
    if (this.hasBlockingQueuedMessages(taskId)) return;
    if (!this.getTask) return;
    try {
      const task = this.getTask(taskId);
      if (!task) return;
      const current = parseTask({
        content: readFileSync(task.absPath, "utf8"),
        absPath: task.absPath,
        root: this.config.root,
        defaultStatus: this.config.defaultStatus,
        defaultAssignee: this.config.defaultAssignee,
      });
      if (current.extra.deferred_handoff_resume_count == null) return;
      delete current.extra.deferred_handoff_resume_count;
      writeFileSync(task.absPath, serializeTask(current));
      commitTaskFile(
        this.config.root,
        task.absPath,
        `docs(${taskId}): clear deferred-handoff resume count`,
      );
    } catch (err) {
      this.logger?.agent(
        taskId,
        "warn",
        `Could not clear deferred-handoff resume count: ${(err as Error).message}`,
      );
    }
  }

  /** Drop automatic advisory messages once a handoff owns the turn. */
  private dropAutomaticQueuedMessages(taskId: string): number {
    const msgs = this.queuedMessages.get(taskId);
    if (!msgs?.length) return 0;
    const kept = msgs.filter((m) => m.opts?.automatic !== true);
    const dropped = msgs.length - kept.length;
    if (!dropped) return 0;
    if (kept.length) this.queuedMessages.set(taskId, kept);
    else {
      this.queuedMessages.delete(taskId);
      this.messageQueuedAt.delete(taskId);
    }
    this.persistQueuedMessages();
    return dropped;
  }

  /** Age in ms of the OLDEST queued message for this id, or null when none. */
  oldestQueuedMessageAgeMs(taskId: string): number | null {
    const queuedAt =
      this.messageQueuedAt.get(taskId) ?? this.queuedMessages.get(taskId)?.[0]?.queuedAt;
    if (!queuedAt) return null;
    const at = Date.parse(queuedAt);
    return Number.isFinite(at) ? Math.max(0, Date.now() - at) : null;
  }

  /**
   * End an engineer turn that has gone silent while a human message waits
   * (#1015). The end of the turn is what delivers the queue, so this is the
   * bounded recovery for a run that is alive but not progressing — in
   * particular an adopted run, which has no ChildProcess handle to notice its
   * end and therefore outlives every other recovery path while looking healthy.
   *
   * Returns true when the turn was ended. All the guards live in
   * {@link decideQueuedMessageRecovery}; the caller need not pre-filter.
   */
  async recoverSilentEngineerWithQueuedMessage(
    taskId: string,
    thresholdMs?: number,
  ): Promise<boolean> {
    const entry = this.entries.get(taskId);
    if (!entry) return false;
    const state = await this.engineerProcessState(taskId);
    const oldestQueuedMs = this.oldestQueuedMessageAgeMs(taskId) ?? 0;
    const decision = decideQueuedMessageRecovery({
      running: !entry.review && !entry.finalizing,
      queuedMessages: this.queuedMessages.get(taskId)?.length ?? 0,
      oldestQueuedMs,
      silent: this.snapshotStats(taskId).stalled,
      busyChild: state.busyChild,
      processGroupAlive: state.groupAlive,
      paused: this.isPaused(taskId),
      handoffInFlight: entry.handoffRequested || this.handoffsInFlight.has(taskId),
      alreadyRecovering: entry.interruptedForQueuedMessage === true,
      thresholdMs,
    });
    if (!decision.recover) return false;
    entry.interruptedForQueuedMessage = true;
    const minutes = Math.max(1, Math.round(oldestQueuedMs / 60_000));
    this.recordTaskActivity(
      taskId,
      `queued message undelivered for ${minutes}m and the engineer produced no output — ending the turn so it is delivered`,
    );
    this.appendLine(
      taskId,
      "sys",
      `↻ ending a silent engineer turn so the queued message is delivered (no output for ${minutes}m)`,
    );
    this.killTurnProcess(taskId);
    return true;
  }

  /**
   * Flag messages that have sat queued past the timeout (#0821). They are never
   * dropped — a queued message is a human's follow-up and silently losing it is
   * the bug this task exists to fix. The overdue state is surfaced in the
   * activity log (tasks) and by `queuedMessageSummary` (all surfaces).
   */
  private checkExpiredMessages(): void {
    const nowMs = Date.now();
    for (const [id, queuedAt] of this.messageQueuedAt.entries()) {
      const terminal = this.getTask?.(id);
      if (terminal?.status === "done") {
        this.discardQueuedMessagesForDoneTask(id);
        continue;
      }
      if (nowMs - new Date(queuedAt).getTime() <= this.messageTimeoutMs) continue;
      if (this.messageOverdueFlagged.has(id)) continue;
      this.messageOverdueFlagged.add(id);
      this.recordTaskActivity(
        id,
        `message_overdue: still queued after ${Math.round(this.messageTimeoutMs / 60000)}m without being delivered`,
      );
    }
  }

  /**
   * Messages waiting for a busy task/chat, so the UI can flag a queued send
   * that has not been delivered yet (#0821). `overdue` marks one that has sat
   * past the timeout.
   */
  queuedMessageSummary(): {
    id: string;
    count: number;
    queuedAt: string;
    overdue: boolean;
    items: QueuedMessageDetail[];
  }[] {
    const nowMs = Date.now();
    return Array.from(this.queuedMessages.entries())
      .filter(([, msgs]) => msgs.length > 0)
      .map(([id, msgs]) => {
        const queuedAt = this.messageQueuedAt.get(id) ?? msgs[0].queuedAt;
        return {
          id,
          count: msgs.length,
          queuedAt,
          overdue: nowMs - new Date(queuedAt).getTime() > this.messageTimeoutMs,
          items: msgs.map((m) => ({
            text: m.text,
            queuedAt: m.queuedAt,
            source: classifyQueuedMessageSource(m.text, m.opts),
          })),
        };
      });
  }

  /** Record (once) that a task's queue outlived the turn that created it. */
  private recordQueuedUndelivered(id: string, count: number): void {
    this.recordTaskActivity(
      id,
      `message_undelivered: ${count} message(s) still queued — waiting for the next run`,
    );
  }

  /** Drop queued messages for a finished task — once, with an activity line (#0993). */
  private discardQueuedMessagesForDoneTask(id: string): void {
    const msgs = this.queuedMessages.get(id);
    if (!msgs?.length) {
      this.messageQueuedAt.delete(id);
      this.messageOverdueFlagged.delete(id);
      return;
    }
    const count = msgs.length;
    this.queuedMessages.delete(id);
    this.messageQueuedAt.delete(id);
    this.messageOverdueFlagged.delete(id);
    if (this.messageDroppedForDone.has(id)) return;
    this.messageDroppedForDone.add(id);
    this.recordTaskActivity(
      id,
      `message_dropped: ${count} queued message(s) discarded — task is done`,
    );
  }

  /**
   * Deliver messages queued while a turn was running, now that it has ended
   * (#0821). Starts a fresh resumed turn carrying the queued texts so the human
   * does not have to send or start again. Held — the queue stays persisted and
   * flagged — while a turn is already running, a slot is pending, or a handoff
   * is in flight; the next start/send picks it up. A missing session (a chat
   * that was never persisted) leaves the queue flagged rather than dropped.
   */
  private deliverQueuedMessages(id: string): void {
    const msgs = this.queuedMessages.get(id);
    if (!msgs || msgs.length === 0) return;
    const live = this.getTask?.(id);
    if (live?.status === "done") {
      this.discardQueuedMessagesForDoneTask(id);
      return;
    }
    // A message cannot resume engineering while the task awaits review. Keep
    // it durable for a later active turn; waking an engineer here can bounce
    // a just-passed handoff back to active before the reviewer starts.
    if (live?.status === "review") return;
    if (this.entries.has(id) || this.queuedIds.has(id) || this.handoffsInFlight.has(id)) return;
    const first = msgs[0];
    if (!DRIVABLE_CLIS.has(first.agent.cli)) {
      this.recordQueuedUndelivered(id, msgs.length);
      return;
    }
    const session = this.sessions.get(id) ?? this.loadSession(id);
    if (!session) {
      this.recordQueuedUndelivered(id, msgs.length);
      return;
    }
    const queued = this.prepareQueuedMessages(id, session);
    const result = this.buildResume(
      id,
      session,
      "",
      first.agent,
      first.opts,
      queued.preamble,
      queued.onSpawn,
    );
    if (!result.ok) this.recordQueuedUndelivered(id, msgs.length);
  }

  /** Record an activity entry in the task's activity log. Fail-soft. */
  recordActivity(taskId: string, entry: string): void {
    this.recordTaskActivity(taskId, entry);
  }

  private recordTaskActivity(taskId: string, entry: string): void {
    if (process.env.REPOOS_PREVIEW_CHILD === "1") return;
    if (!this.getTask) return;
    try {
      const task = this.getTask(taskId);
      if (!task) return;
      // Read the current state from disk to avoid losing concurrent updates
      const current = parseTask({
        content: readFileSync(task.absPath, "utf8"),
        absPath: task.absPath,
        root: this.config.root,
        defaultStatus: this.config.defaultStatus,
        defaultAssignee: this.config.defaultAssignee,
      });
      recordChange(current, stripNulBytes(entry));
      writeFileSync(task.absPath, serializeTask(current));
      commitTaskFile(this.config.root, task.absPath, `docs(${current.id}): record activity`);
    } catch (err) {
      // Fail-soft: activity logging is best-effort and should not crash the runner
      this.logger?.agent(taskId, "warn", `Failed to record activity: ${(err as Error).message}`);
    }
  }

  private pressureRetryTimer?: ReturnType<typeof setInterval>;

  /** Re-try queued starts when pressure guard clears (#0836). */
  private schedulePressureRetry(): void {
    if (this.pressureRetryTimer) return;
    this.pressureRetryTimer = setInterval(() => {
      if (this.pressureHold()) return;
      this.drainQueue();
      if (this.startQueue.length === 0 && this.pressureRetryTimer) {
        clearInterval(this.pressureRetryTimer);
        this.pressureRetryTimer = undefined;
      }
    }, 3000);
    this.pressureRetryTimer.unref?.();
  }

  /** Start the next queued spawn once a slot is free (called from cleanup() on every exit). */
  private drainQueue(): void {
    while (this.startQueue.length > 0 && this.entries.size < this.machineCapacity().capacity) {
      if (this.pressureHold()) break;
      const next = this.startQueue.shift();
      next?.();
    }
  }

  /**
   * Spawn one turn and attach streaming. Everything after the spawn is async;
   * failures surface as agent.exited via cleanup.
   */
  /**
   * A clean engineer turn clears a crash-set `dev-error` (#0869). The flag is
   * deliberately NOT cleared when a start merely begins: an unrelated
   * needs_input reason must survive a start (#0613), and a crash only clears
   * once the engineer actually makes progress.
   */
  private clearCrashNeedsInputOnProgress(task: Task): void {
    try {
      const current = parseTask({
        content: readFileSync(task.absPath, "utf8"),
        absPath: task.absPath,
        root: this.config.root,
        defaultStatus: this.config.defaultStatus,
        defaultAssignee: this.config.defaultAssignee,
      });
      if (!current.needsInput || current.needsInputReason !== "dev-error") return;
      const cleared = patchTaskFile(this.config, current.absPath, {
        needsInput: false,
        needsInputReason: null,
        needsInputDetail: null,
      });
      this.onTaskFilePatched?.(cleared.absPath);
    } catch {
      // A stale banner must never take down the turn's completion path.
    }
  }

  /** Clear recoverable run-health needs_input when a new engineer turn starts (#0716). */
  private clearRecoverableNeedsInput(task: Task): Task {
    let current = task;
    try {
      current = parseTask({
        content: readFileSync(task.absPath, "utf8"),
        absPath: task.absPath,
        root: this.config.root,
        defaultStatus: this.config.defaultStatus,
        defaultAssignee: this.config.defaultAssignee,
      });
    } catch {
      /* fall back to the in-memory snapshot */
    }
    if (!current.needsInput || !needsInputClearsOnNewEngineerRun(current.needsInputReason)) {
      return current;
    }
    const cleared = patchTaskFile(this.config, current.absPath, {
      needsInput: false,
      needsInputReason: null,
      needsInputDetail: null,
    });
    this.onTaskFilePatched?.(cleared.absPath);
    return cleared;
  }

  private spawnTurn(
    taskId: string,
    cmd: string,
    args: string[],
    cwd: string,
    task?: Task,
    branch?: string,
    opts: {
      skipBoardDivergence?: boolean;
      review?: boolean;
      reviewKind?: "run" | "chat";
      crushSessionsBefore?: string[];
      bypassHold?: boolean;
      onSpawn?: () => void;
    } = {},
  ): StartResult {
    // #0960: this is the last moment before a process exists, including a turn
    // that waited on a slot or a pressure retry. The caller's earlier hold
    // check ran before that wait. Review turns are not engineers.
    if (!opts.review && !opts.bypassHold) {
      const live = this.getTask?.(taskId) ?? task;
      const held = holdBlocksEngineer(this.config, live);
      if (held) return { ok: false, reason: held };
    }
    // A prompt assembled from agent output (crash detail, task body, queued
    // message, log line, path) can contain NUL bytes, which make `spawn` throw
    // before the CLI starts (#0889). Sanitize every launch, whichever path built
    // it, and record the change once in the activity log when one was made.
    const sanitized = sanitizeSpawnArgs(args);
    args = sanitized.args;
    // Backstop for callers that reach spawnTurn directly (review starts) and
    // for queued turns: never launch a permission-bypassing agy outside a
    // linked task worktree.
    const refusal = antigravityWorktreeRefusal(cmd, args, cwd, task);
    if (refusal) return { ok: false, reason: refusal };
    if (!opts.review) {
      const lockRefusal = worktreeReviewLockRefusal(
        this.config.root,
        this.cacheDir,
        cwd,
        task?.id ?? taskId,
        task?.status,
        branch ?? task?.branch,
      );
      if (lockRefusal) return { ok: false, reason: lockRefusal };
      const checkGateRefusal = checkGateEngineerBusyRefusal(this.config.root, this.cacheDir, cwd);
      if (checkGateRefusal) return { ok: false, reason: checkGateRefusal };
    }
    const runId = randomUUID();
    if (task && !opts.review) {
      task = this.clearRecoverableNeedsInput(task);
      const session = this.sessions.get(taskId);
      if (session) session.task = task;
    }
    // A new turn means the task is active again — a human restarted a paused
    // task, or sent a follow-up — so the pause marker no longer applies.
    this.pausedTasks.delete(taskId);
    this.holdPauses.delete(taskId);
    // A new turn supersedes any persisted handoff from a previous turn (#0235).
    this.clearPendingHandoff(taskId);
    // A new run supersedes the previous run's preview capability for this task
    // (#0121): a capability minted for an older run is expired the moment a
    // newer turn claims the task.
    for (const [prevRunId, req] of this.authorizedPreviews) {
      if (req.taskId === taskId) this.authorizedPreviews.delete(prevRunId);
    }
    // Engineer sessions intentionally retain their stable filenames for
    // backwards-compatible reload recovery. A fresh review is a distinct
    // diagnostic attempt, so it receives a run-specific pair and a retry
    // cannot destroy the previous attempt's raw output.
    const logStem = opts.review ? `${taskId}.${runId}` : taskId;
    const outLog = join(this.logDir, `${logStem}.out.log`);
    const errLog = join(this.logDir, `${logStem}.err.log`);
    const crushSessionsBefore = opts.crushSessionsBefore;
    // The launch is going ahead: if the sanitizer had to change this prompt,
    // name that once in the task activity. Recorded after the refusals above so
    // a start that never ran is not described as sanitized.
    if (sanitized.removed > 0 && task) {
      this.recordTaskActivity(
        task.id,
        `prompt sanitized: stripped ${sanitized.removed} NUL byte(s) from the agent command line`,
      );
    }
    let outFd: number | undefined;
    let errFd: number | undefined;
    let proc: ChildProcess;
    try {
      // Give the child file descriptors, not pipes owned by this server. The
      // child keeps those descriptors when this process exits during reload,
      // so subsequent output cannot fail with EPIPE.
      mkdirSync(this.logDir, { recursive: true });
      outFd = openSync(outLog, "w");
      errFd = openSync(errLog, "w");
      // REPOOS_AGENT=1 marks every managed agent process so the CLI's defense
      // in depth can reject an accidental direct `repoos serve` attempt, and
      // REPOOS_TASK_ID/REPOOS_RUN_ID let the runner bind any capability-request
      // signal to this exact turn. REPOOS_API_URL is kept as an informational
      // pointer at the control plane (ADR-0005: agents express intent, RepoOS
      // owns privileged process/network lifecycle) — managed previews are
      // requested by signal, never by a sandboxed localhost call (#0121).
      // A managed agent is, by definition, never a preview child or a reload
      // replacement. Scrub the control-plane's lifecycle markers and reload
      // secret before they can leak into the agent (and from it into the
      // #0096 agent-serve-guard test, where REPOOS_RELOAD=1 would exempt the
      // child from the direct-serve guard and hang the test).
      const agentEnv: NodeJS.ProcessEnv = { ...process.env };
      delete agentEnv.REPOOS_GROK_BUILD_API_KEY;
      delete agentEnv.REPOOS_RELOAD;
      delete agentEnv.REPOOS_RELOAD_SECRET;
      delete agentEnv.REPOOS_PREVIEW_CHILD;
      agentEnv.REPOOS_AGENT = "1";
      // A REVIEW turn is not given REPOOS_TASK_ID / REPOOS_API_URL, so it has no
      // direct pointer at the control plane's task endpoints. This is not a
      // filesystem sandbox. REPOOS_RUN_ID is still bound so any signal (none
      // expected) would route to this exact run.
      if (!opts.review) agentEnv.REPOOS_TASK_ID = taskId;
      agentEnv.REPOOS_RUN_ID = runId;
      // Inherited by every shell/test process the agent starts, including ones
      // that leave the turn's process group (#1134).
      agentEnv.REPOOS_TURN_MARKER = turnMarker(this.config.root, taskId, runId);
      if (this.apiUrl && !opts.review) agentEnv.REPOOS_API_URL = this.apiUrl;
      // Per-harness env (e.g. CRUSH_CLIENT_SERVER=0) applied last so it cannot
      // be clobbered by the lifecycle bookkeeping above.
      harnessChildEnv(cmd, agentEnv);
      const resolvedCmd = resolveAgentBinary(cmd, agentEnv, cwd);
      if (resolvedCmd) {
        Object.assign(agentEnv, agentBinaryEnv(resolvedCmd, agentEnv));
      }
      if (!opts.review) {
        applyEngineerResourceEnv(agentEnv, this.config);
        const shimDir = installEngineerPathShims(
          this.config.root,
          this.config.cacheDir ?? ".repoos",
          agentEnv.PATH,
        );
        if (shimDir) prependPath(agentEnv, shimDir);
      }
      const runTmp = prepareAgentRunTmpdir(
        this.config.root,
        this.config.cacheDir ?? ".repoos",
        runId,
      );
      applyAgentRunTmpEnv(agentEnv, runTmp.dir);
      proc = spawn(resolvedCmd ?? cmd, args, {
        cwd,
        stdio: ["ignore", outFd, errFd],
        env: agentEnv,
        // Own process group on POSIX so turn end can reap the whole tree (#0675).
        detached: processGroupKillSupported(),
      });
      lowerAgentPriority(proc.pid);
    } catch (err) {
      removeAgentRunTmpdir(this.config.root, this.config.cacheDir ?? ".repoos", runId);
      const reason = err instanceof Error ? err.message : String(err);
      this.logger?.agent(taskId, "error", `Failed to spawn agent: ${reason}`, { cmd, args });
      this.emit({
        type: "agent.exited",
        id: taskId,
        at: now(),
        exitCode: null,
        cause: `Failed to spawn agent: ${reason}`,
      });
      return { ok: false, reason };
    } finally {
      // spawn duplicates the descriptors into the child. The parent's copies
      // are no longer needed and must not keep the files artificially open.
      if (outFd !== undefined) closeSync(outFd);
      if (errFd !== undefined) closeSync(errFd);
    }
    if (proc.pid) opts.onSpawn?.();
    const tailers = [this.tailLog(taskId, outLog, "out"), this.tailLog(taskId, errLog, "err")];
    this.entries.set(taskId, {
      proc,
      startedAt: now(),
      workdir: cwd,
      task,
      branch: branch ?? task?.branch ?? "",
      runId,
      handoffRequested: false,
      previewRequested: false,
      skipBoardDivergence: opts.skipBoardDivergence,
      review: opts.review,
      reviewKind: opts.review ? opts.reviewKind : undefined,
      tailers,
      processGroupLeader: proc.pid,
      ...(crushSessionsBefore ? { crushSessionsBefore } : {}),
    });
    // Turn-start bookkeeping for the live stats readout (0080): the silence
    // clock resets here too, not just on output, so a follow-up turn on a
    // session that's been idle in `review` for hours doesn't immediately read
    // as "stalled" before the freshly-spawned process has had a chance to
    // produce a single line.
    const session = this.sessions.get(taskId);
    if (session) {
      session.turnStartedAt = now();
      session.lastOutputAt = now();
      session.stalledEmitted = false;
      session.antigravityTerminal = undefined;
      session.permissionDenial = undefined;
      // Per-turn: a cut payload from a PREVIOUS turn must not fail this one.
      session.truncation = undefined;
      session.silentAwakeMs = 0;
      session.lastStallTickMs = Date.now();
      session.degenerate?.reset();
    }
    // Persist the durable registry entry so a restart can re-attach (0214).
    if (proc.pid) {
      this.writeRegistryEntry(
        taskId,
        proc.pid,
        cwd,
        branch ?? task?.branch ?? "",
        runId,
        logStem,
        opts.review ? "review" : "engineer",
        opts.review ? opts.reviewKind : undefined,
      );
    }
    // Either path means the run is over: natural exit, spawn error (e.g. the
    // CLI isn't installed), or our own SIGKILL after a graceful pause. `close`
    // (not `exit`) fires only after stdio has drained, so a trailing line with
    // no final newline is still in `pending` when cleanup flushes it.
    const finishTurn = (code: number | null): void => {
      // The final write can arrive just before close, before the next polling
      // tick. Drain synchronously so no trailing output is lost.
      for (const tailer of this.entries.get(taskId)?.tailers ?? []) tailer.drain();
      this.cleanup(taskId, code === 0, code);
    };
    proc.on("close", finishTurn);
    proc.on("error", (error) => {
      const message = agentSpawnErrorMessage(cmd, error, process.env.PATH);
      if (message) {
        this.appendLine(taskId, "sys", message);
        this.logger?.agent(taskId, "error", message, { cmd, path: process.env.PATH });
      }
      this.cleanup(taskId, false, null);
    });
    // A very short-lived command can exit between `spawn()` and listener
    // registration. ChildProcess does not replay a missed `close` event, so
    // finalize it explicitly instead of leaving its last log line and runner
    // entry behind forever.
    if (proc.exitCode !== null) finishTurn(proc.exitCode);

    this.logger?.agent(taskId, "info", "Agent started", { pid: proc.pid, cwd, cmd });

    this.emit({
      type: "agent.running",
      id: taskId,
      at: this.entries.get(taskId)?.startedAt ?? now(),
    });
    this.emitStats(taskId);
    return { ok: true, pid: proc.pid };
  }

  /** Line-buffer a chunk into the session transcript and stream it out. */
  private onData(taskId: string, stream: "out" | "err", chunk: Buffer): void {
    const session = this.sessions.get(taskId);
    if (!session) return;
    session.pending += chunk.toString("utf8").replace(/\r/g, "\n");
    const parts = session.pending.split("\n");
    session.pending = parts.pop() ?? "";
    for (const raw of parts) {
      if (raw.length === 0) continue;
      this.appendLine(taskId, stream, raw);
    }
  }

  /** Turn one buffered line into a transcript entry and stream it out. */
  private appendLine(taskId: string, stream: "out" | "err" | "sys", raw: string): void {
    const session = this.sessions.get(taskId);
    if (!session) return;

    if (stream !== "sys" && !session.permissionDenial) {
      const denial = detectPermissionDenial(session.engine, raw);
      if (denial) {
        session.permissionDenial = denial;
        this.recordEntry(taskId, session, "sys", {
          type: "sys",
          d: `Permission problem, not a code failure: ${denial}. RepoOS's launch settings for this agent don't cover a command the task needs; see engineerPermissionGaps in src/server/agents.ts, or switch this task to another agent.`,
        });
      }
    }

    // A payload cut mid-serialisation (#0442) — a large tool result hitting a
    // context/buffer ceiling — fails every engine parser the same way, so it is
    // handled once, here, before the per-engine dispatch below: salvage the
    // events that completed before the cut and say plainly what happened.
    // The cheap prefix test keeps the scan off plain-text and stderr lines.
    if (stream === "out" && raw.trimStart().startsWith("{")) {
      const truncation = recoverTruncatedJson(raw);
      if (truncation) {
        this.appendTruncatedLine(taskId, session, raw, truncation);
        return;
      }
    }

    // claude's stream-json event shapes (nested under `message.content[]`)
    // differ from opencode's `part` shapes, so it gets its own parser branch
    // rather than a merged parser sniffing both (0109).
    if (stream === "out" && session.engine === "claude") {
      this.appendClaudeLine(taskId, session, raw);
      return;
    }
    if (stream === "out" && session.engine === "copilot") {
      this.appendCopilotLine(taskId, session, raw);
      return;
    }
    if (stream === "out" && session.engine === "qwen") {
      this.appendClaudeLine(taskId, session, raw, parseQwenEvent);
      return;
    }
    if (stream === "out" && session.engine === "codex") {
      this.appendCodexLine(taskId, session, raw);
      return;
    }
    if (stream === "out" && session.engine === "cursor") {
      this.appendCursorLine(taskId, session, raw);
      return;
    }
    if (stream === "out" && session.engine === "antigravity") {
      this.appendAntigravityLine(taskId, session, raw);
      return;
    }
    if (stream === "out" && session.engine === "pi") {
      this.appendPiLine(taskId, session, raw);
      return;
    }
    if (stream === "out" && session.engine === "muse") {
      this.appendMuseLine(taskId, session, raw);
      return;
    }
    // Cursor surfaces auth/permission/version failures on stderr; map the
    // recognizable ones to an actionable recovery hint.
    if (stream === "err" && session.engine === "cursor") {
      this.maybeCursorHint(taskId, session, raw);
    }
    if (stream === "err" && session.engine === "antigravity") {
      this.maybeAntigravityHint(taskId, session, raw);
    }

    const parsed = stream === "out" && session.engine === "opencode" ? parseJsonEvent(raw) : null;
    if (!parsed && stream === "out" && session.engine === "opencode") {
      const blank = isBlankOpencodeTextEvent(raw);
      if (blank) {
        if (blank.sessionID && !session.sessionId) session.sessionId = blank.sessionID;
        this.lineTouched(taskId, session, raw);
        return;
      }
    }
    let entry: AgentOutputEntry;
    if (parsed) {
      if (parsed.sessionID && !session.sessionId) session.sessionId = parsed.sessionID;
      entry = parsed.entry;
    } else {
      // Plain line: qwen / codex output, malformed JSON, anything on stderr,
      // or a `sys` notice. Keep the legacy `{s,d}` shape and the regex
      // session-id extraction (opencode's session-id event, unknown schemas).
      entry = { s: stream, d: raw };
      this.tryExtractSessionId(raw, session);
    }
    if (stream === "out") {
      entry = this.applySignals(taskId, raw, entry, session);
    }
    this.recordEntry(taskId, session, stream, entry);
    this.lineTouched(taskId, session, raw);
  }

  /**
   * Handle an output payload that was cut mid-serialisation (#0442): keep the
   * events that completed before the cut — each re-enters `appendLine`, so it
   * goes through the session's own engine parser, session-id capture and usage
   * folding like any other line — then say what happened.
   *
   * The truncated text itself is never dumped into the transcript: it is
   * hundreds of kilobytes of unparseable JSON, and keeping it would evict the
   * whole transcript through the output cap while telling the human nothing.
   */
  private appendTruncatedLine(
    taskId: string,
    session: Session,
    raw: string,
    truncation: TruncatedPayload,
  ): void {
    // `kept` counts entries that actually landed in the transcript, not events
    // that merely parsed: a repair can yield a valid event the engine parser
    // then discards (a text event whose text was cut to nothing), and that is
    // still a turn the human got nothing from.
    let kept = 0;
    for (const line of truncation.recovered) {
      const before = session.lines.length;
      this.appendLine(taskId, "out", line);
      if (session.lines.length > before) kept += 1;
    }
    session.truncation = { bytes: truncation.bytes, recovered: kept };
    this.recordEntry(taskId, session, "sys", { type: "sys", d: truncation.message });
    this.lineTouched(taskId, session, raw);
    this.logger?.agent(taskId, kept ? "warn" : "error", "Agent output truncated", {
      bytes: truncation.bytes,
      recovered: kept,
    });
  }

  /**
   * Append a transcript entry, stream it out, and enforce the output cap.
   * `sys` entries (self-heal notices) flow on the "out" stream, matching how
   * parsed `error`/`file-update` events already surface as sys lines.
   */
  private recordEntry(
    taskId: string,
    session: Session,
    stream: "out" | "err" | "sys",
    entry: AgentOutputEntry,
  ): void {
    const stamped: AgentOutputEntry = entry.at ? entry : { ...entry, at: new Date().toISOString() };
    session.lines.push(stamped);
    session.bytes += entryBytes(stamped);
    this.emit({
      type: "agent.output",
      id: taskId,
      entry: stamped,
      stream: stream === "sys" ? "out" : stream,
      at: now(),
    });
    this.scanDegenerate(taskId, session, stamped);
    if ("type" in stamped && stamped.type === "tool" && stamped.tool === "shell" && stamped.input) {
      const warn = patternKillWarning(stamped.input);
      if (warn) {
        this.recordEntry(taskId, session, "sys", { type: "sys", d: `⚠ ${warn}` });
      }
    }
    while (session.bytes > OUTPUT_CAP_BYTES) {
      const dropped = session.lines.shift();
      if (!dropped) break;
      session.bytes -= entryBytes(dropped);
    }
    this.schedulePersist(taskId);
  }

  /**
   * Per-line bookkeeping shared by every append path: fold any usage/cost the
   * line reported into the session and reset the stall clock. Any output is
   * evidence the process isn't hung, so it resets the silence clock and clears
   * a stall warning immediately — the periodic check only ever needs to raise
   * the flag, never lower it.
   */
  private lineTouched(taskId: string, session: Session, raw: string): void {
    // Do NOT lift the crash guard on the resumed turn's first output (#0869):
    // a late `status: review` write from the crashed turn can arrive after that
    // line and would otherwise slip past the review guard. The guard clears
    // only when the resumed turn ends cleanly, on its own handoff signal, or on
    // an explicit human-driven start/send.
    const usageChanged = this.applyUsage(taskId, session, raw);
    session.lastOutputAt = now();
    session.silentAwakeMs = 0;
    const stallCleared = session.stalledEmitted;
    session.stalledEmitted = false;
    if (usageChanged || stallCleared) this.emitStats(taskId);
    this.checkOutputHealth(taskId, session, raw);
  }

  private checkOutputHealth(taskId: string, session: Session, raw: string): void {
    const running = this.entries.get(taskId);
    if (!running || running.review) return;
    const provider = scrapeProviderFailure(raw);
    if (provider) {
      this.abortForProviderFailure(taskId, session, provider);
    }
  }

  /**
   * Feed one recorded entry to the degenerate-output tracker (#0718). Every
   * entry — assistant text, a tool call/result, a legacy plain line — passes
   * through here, so a single choke point decides what counts: only the
   * agent's own assistant text is scored, and a tool call resets the no-tool
   * budget. Tool payloads and results are never scanned.
   */
  private scanDegenerate(taskId: string, session: Session, entry: AgentOutputEntry): void {
    if (!session.degenerate) return;
    const { text, hadToolCall } = degenerateScanInput(entry);
    const verdict = session.degenerate.observe(text, hadToolCall);
    if (verdict === "degenerate") void this.handleDegenerateOutput(taskId, session);
  }

  private abortForProviderFailure(taskId: string, session: Session, detail: string): void {
    const entry = this.entries.get(taskId);
    if (!entry || entry.abortKind) return;
    session.providerFailureDetail = detail;
    entry.abortKind = "provider-failure";
    this.recordEntry(taskId, session, "sys", {
      type: "sys",
      d: `✗ Provider error: ${detail}`,
    });
    this.killTurnProcess(taskId);
  }

  private handleDegenerateOutput(taskId: string, session: Session): void {
    const entry = this.entries.get(taskId);
    if (!entry || entry.abortKind) return;
    const task = entry.task ?? (this.getTask ? this.getTask(taskId) : null);
    const agentName = session.agent;
    const agents = agentsForConfig(this.config);
    const agent = agentName ? agents.find((a) => a.name === agentName) : undefined;
    // Name the rule and show a short excerpt so a human can tell a real model
    // loop from a stale false positive (#0718). Read before `reset()` clears it.
    entry.degenerateDetail = degenerateHitDetail(session.degenerate?.lastHit() ?? null);
    if (!session.degenerateRetried && task && agent && entry.workdir) {
      session.degenerateRetried = true;
      entry.abortKind = "degenerate-retry";
      entry.degenerateRetry = {
        task,
        agent,
        branch: entry.branch,
        cwd: entry.workdir,
      };
      session.degenerate?.reset();
      this.recordEntry(taskId, session, "sys", {
        type: "sys",
        d: "↻ Degenerate output detected — stopping and retrying with a fresh session once.",
      });
      this.killTurnProcess(taskId);
      return;
    }
    entry.abortKind = "degenerate-output";
    this.recordEntry(taskId, session, "sys", {
      type: "sys",
      d: `✗ Degenerate output loop detected — agent stopped. ${entry.degenerateDetail}`,
    });
    this.killTurnProcess(taskId);
  }

  /** End the turn process without marking a deliberate human/intentional stop. */
  private killTurnProcess(taskId: string): void {
    const entry = this.entries.get(taskId);
    if (!entry) return;
    const cancelSignal = engineCancelSignal(this.sessions.get(taskId)?.engine);
    const groupLeader = entry.processGroupLeader ?? entry.proc?.pid ?? entry.adoptedPid;
    for (const tailer of entry.tailers ?? []) {
      tailer.drain();
      tailer.flush();
      clearInterval(tailer.timer);
    }
    entry.tailers = undefined;
    if (entry.proc) {
      if (groupLeader) signalProcessGroup(groupLeader, cancelSignal);
      else {
        try {
          entry.proc.kill(cancelSignal);
        } catch {
          /* gone */
        }
      }
      entry.killTimer = setTimeout(() => {
        if (groupLeader) signalProcessGroup(groupLeader, "SIGKILL");
        else {
          try {
            entry.proc?.kill("SIGKILL");
          } catch {
            /* gone */
          }
        }
      }, 3000);
      return;
    }
    if (entry.adoptedPid) {
      if (groupLeader) signalProcessGroup(groupLeader, cancelSignal);
      else {
        try {
          process.kill(entry.adoptedPid, cancelSignal);
        } catch {
          /* gone */
        }
      }
      // An adopted process has no `close` event to force the issue, so mirror
      // the spawned-child branch: escalate to SIGKILL when SIGTERM is ignored.
      entry.killTimer = setTimeout(() => {
        if (groupLeader) signalProcessGroup(groupLeader, "SIGKILL");
        else {
          try {
            process.kill(entry.adoptedPid!, "SIGKILL");
          } catch {
            /* gone */
          }
        }
      }, 3000);
    }
  }

  /**
   * The claude stream-json branch of `appendLine` (0109). Recognized events
   * map onto structured entries, or are swallowed when they have no transcript
   * representation; anything else (a non-JSON `Warning: no stdin…` line, an
   * unknown schema) falls back to the plain-line path so nothing the CLI said
   * is lost.
   */
  private appendClaudeLine(
    taskId: string,
    session: Session,
    raw: string,
    parser: (line: string) => ClaudeParseResult | null = parseClaudeEvent,
  ): void {
    const parsed = parser(raw);
    if (!parsed) {
      const entry: AgentOutputEntry = { s: "out", d: raw };
      this.tryExtractSessionId(raw, session);
      this.recordEntry(taskId, session, "out", this.applySignals(taskId, raw, entry, session));
      this.lineTouched(taskId, session, raw);
      return;
    }
    if (parsed.sessionID && !session.sessionId) session.sessionId = parsed.sessionID;
    if (parsed.pendingTool) {
      // A tool call with its result still to come: buffer it and emit the card
      // only when the matching tool_result line arrives, so it carries name +
      // input + output together. If a second call starts before the first
      // resolved, flush the stale one without its output so it isn't lost.
      if (session.pendingTool && session.pendingTool.id !== parsed.pendingTool.id) {
        this.recordEntry(taskId, session, "out", this.pendingToolEntry(session.pendingTool));
      }
      session.pendingTool = parsed.pendingTool;
    } else if (parsed.toolResult) {
      const pending =
        session.pendingTool && session.pendingTool.id === parsed.toolResult.id
          ? session.pendingTool
          : undefined;
      if (pending) {
        session.pendingTool = undefined;
        this.recordEntry(taskId, session, "out", {
          type: "tool",
          tool: pending.name,
          ...(pending.input ? { input: pending.input } : {}),
          ...(parsed.toolResult.content ? { output: parsed.toolResult.content } : {}),
          ...(parsed.toolResult.isError ? { state: "error" } : {}),
        });
      }
      // An orphaned tool_result (an id we never saw a tool_use for) has
      // nothing to attach to — drop it rather than fabricate a tool card.
    } else if (parsed.entry) {
      this.recordEntry(
        taskId,
        session,
        "out",
        this.applySignals(taskId, raw, parsed.entry, session),
      );
    }
    // Otherwise the line was a recognized-but-voiceless claude event (init,
    // rate_limit, thinking-only assistant message, terminal `result`) — it is
    // swallowed rather than dumped into the transcript as raw JSON.
    this.lineTouched(taskId, session, raw);
  }

  /** Copilot's JSONL branch; unlike Claude, tool start/finish events stand alone. */
  private appendCopilotLine(taskId: string, session: Session, raw: string): void {
    const parsed = parseCopilotEvent(raw);
    if (!parsed) {
      const entry: AgentOutputEntry = { s: "out", d: raw };
      // Copilot's resume id must come from its explicit JSON field, never
      // arbitrary prose such as "session id: 1220ms".
      this.recordEntry(taskId, session, "out", this.applySignals(taskId, raw, entry, session));
      this.lineTouched(taskId, session, raw);
      return;
    }
    if (parsed.sessionID && (!session.sessionId || !isValidCopilotSessionId(session.sessionId))) {
      session.sessionId = parsed.sessionID;
    }
    if (parsed.toolEvent) {
      const event = parsed.toolEvent;
      const tools = (session.copilotTools ??= {});
      const current = tools[event.id];
      if (event.phase === "start") {
        tools[event.id] = {
          tool: event.tool ?? "tool",
          ...(event.input ? { input: event.input } : {}),
          state: "running",
        };
      } else if (event.phase === "partial") {
        tools[event.id] = {
          ...(current ?? { tool: "tool" }),
          ...(event.output !== undefined ? { output: event.output } : {}),
          state: current?.state ?? "running",
        };
      } else {
        const merged = {
          ...(current ?? { tool: event.tool ?? "tool" }),
          ...(event.tool ? { tool: event.tool } : {}),
          ...(event.input ? { input: event.input } : {}),
          ...(event.output !== undefined ? { output: event.output } : {}),
          state: event.error ? ("error" as const) : ("completed" as const),
        };
        delete tools[event.id];
        this.recordEntry(taskId, session, "out", {
          type: "tool",
          tool: merged.tool,
          ...(merged.input ? { input: merged.input } : {}),
          ...(merged.output !== undefined ? { output: merged.output } : {}),
          state: merged.state,
        });
      }
    } else if (parsed.entry) {
      this.recordEntry(
        taskId,
        session,
        "out",
        this.applySignals(taskId, raw, parsed.entry, session),
      );
    }
    this.lineTouched(taskId, session, raw);
  }

  /** pi's JSONL branch: structured tool start/end events stand alone. */
  private appendPiLine(taskId: string, session: Session, raw: string): void {
    const parsed = parsePiEvent(raw);
    if (!parsed) {
      const entry: AgentOutputEntry = { s: "out", d: raw };
      this.tryExtractSessionId(raw, session);
      this.recordEntry(taskId, session, "out", this.applySignals(taskId, raw, entry, session));
      this.lineTouched(taskId, session, raw);
      return;
    }
    if (parsed.sessionID && !session.sessionId) session.sessionId = parsed.sessionID;
    if (parsed.toolEvent) {
      const event = parsed.toolEvent;
      const tools = (session.piTools ??= {});
      const current = tools[event.id];
      if (event.phase === "start") {
        tools[event.id] = {
          tool: event.tool ?? "tool",
          ...(event.input ? { input: event.input } : {}),
          state: "running",
        };
      } else if (event.phase === "partial") {
        tools[event.id] = {
          ...(current ?? { tool: "tool" }),
          ...(event.output !== undefined ? { output: event.output } : {}),
          state: current?.state ?? "running",
        };
      } else {
        const merged = {
          ...(current ?? { tool: event.tool ?? "tool" }),
          ...(event.tool ? { tool: event.tool } : {}),
          ...(event.input ? { input: event.input } : {}),
          ...(event.output !== undefined ? { output: event.output } : {}),
          state: event.error ? ("error" as const) : ("completed" as const),
        };
        delete tools[event.id];
        this.recordEntry(taskId, session, "out", {
          type: "tool",
          tool: merged.tool,
          ...(merged.input ? { input: merged.input } : {}),
          ...(merged.output !== undefined ? { output: merged.output } : {}),
          state: merged.state,
        });
      }
    } else if (parsed.textBlock) {
      // Live streaming: render each completed text block as it arrives, so a
      // reply arrives paragraph by paragraph rather than fragment by fragment.
      // A block whose text could contain or complete a signal is held instead
      // — a split signal is only whole once the later block arrives, and its
      // raw fragments must never reach the transcript (#0619). The full
      // message still arrives at message_end; it is backfilled below only when
      // no block streamed.
      if (parsed.entry) {
        session.piStreamedText = true;
        const pending = (session.piPendingText ??= []);
        pending.push(parsed.entry);
        const combined = pending
          .map((entry) => ("type" in entry && entry.type === "text" ? entry.text : ""))
          .join("\n");
        if (!piTextHoldsSignal(combined)) {
          for (const entry of pending) this.recordEntry(taskId, session, "out", entry);
          session.piPendingText = undefined;
        }
      }
    } else if (parsed.messageEnd) {
      const pending = session.piPendingText ?? [];
      session.piPendingText = undefined;
      // A signal split across streamed blocks may be broken in the
      // authoritative text (pi joins content blocks with newlines) but whole
      // in the held blocks' concatenation, or vice versa — check both, and
      // record the confirmation line in place of the signal itself.
      const authoritativeText =
        parsed.entry && "type" in parsed.entry && parsed.entry.type === "text"
          ? parsed.entry.text
          : "";
      const heldText = pending
        .map((entry) => ("type" in entry && entry.type === "text" ? entry.text : ""))
        .join("");
      const { surfaced, matched } = this.surfacePiText(taskId, raw, session, [
        authoritativeText,
        heldText,
      ]);
      const entryIsText = !!parsed.entry && "type" in parsed.entry && parsed.entry.type === "text";
      if (matched && surfaced) {
        // Keep the prose around the signal; only its own line is replaced by
        // the confirmation. The held concatenation is preferred when any
        // block was held, because the authoritative text joins blocks with
        // newlines and can break a signal that spanned two blocks (#0619).
        const prose = piTextWithoutSignals(pending.length ? heldText : authoritativeText);
        if (prose) this.recordEntry(taskId, session, "out", { type: "text", text: prose });
        this.recordEntry(taskId, session, "out", surfaced);
      } else if (pending.length) {
        for (const entry of pending) this.recordEntry(taskId, session, "out", entry);
      } else if (
        parsed.entry &&
        "type" in parsed.entry &&
        parsed.entry.type === "text" &&
        !session.piStreamedText
      ) {
        // Backfill the authoritative text when no block streamed.
        this.recordEntry(taskId, session, "out", parsed.entry);
      }
      // A non-text `message_end` entry is not a duplicate of streamed assistant
      // text — a failed turn surfaces its `errorMessage` as a system line.
      // The backfill guard above suppresses only the duplicate text, so surface
      // the failure regardless of whether a text block already streamed, or a
      // partial reply is left with no explanation of why it stopped (#0619).
      if (parsed.entry && !entryIsText) {
        this.recordEntry(
          taskId,
          session,
          "out",
          this.applySignals(taskId, raw, parsed.entry, session),
        );
      }
      session.piStreamedText = false;
    } else if (parsed.entry) {
      this.recordEntry(
        taskId,
        session,
        "out",
        this.applySignals(taskId, raw, parsed.entry, session),
      );
    }
    this.lineTouched(taskId, session, raw);
  }

  /** Codex has one completed item per tool/message rather than Claude blocks. */
  private appendCodexLine(taskId: string, session: Session, raw: string): void {
    const parsed = parseCodexEvent(raw);
    if (!parsed) {
      const entry: AgentOutputEntry = { s: "out", d: raw };
      this.tryExtractSessionId(raw, session);
      this.recordEntry(taskId, session, "out", this.applySignals(taskId, raw, entry, session));
      this.lineTouched(taskId, session, raw);
      return;
    }
    if (parsed.sessionID && !session.sessionId) session.sessionId = parsed.sessionID;
    if (parsed.entry) {
      this.recordEntry(
        taskId,
        session,
        "out",
        this.applySignals(taskId, raw, parsed.entry, session),
      );
    }
    this.lineTouched(taskId, session, raw);
  }

  /**
   * Cursor Agent's stream-json branch. Tool activity is a start/complete pair
   * keyed by `call_id`, so — like claude — the card is buffered until its
   * completion arrives and emitted with name + input + output together. Any
   * recognized-but-voiceless event (init, the terminal result, unknown future
   * types) is swallowed, never dumped as raw JSON.
   */
  private appendCursorLine(taskId: string, session: Session, raw: string): void {
    const parsed = parseCursorEvent(raw);
    if (!parsed) {
      const entry: AgentOutputEntry = { s: "out", d: raw };
      this.tryExtractSessionId(raw, session);
      this.maybeCursorHint(taskId, session, raw);
      this.recordEntry(taskId, session, "out", this.applySignals(taskId, raw, entry, session));
      this.lineTouched(taskId, session, raw);
      return;
    }
    if (parsed.sessionID && !session.sessionId) session.sessionId = parsed.sessionID;
    if (parsed.pendingTool) {
      // A second call starting before the first resolved: flush the stale card
      // without output so it is not lost, then buffer the new one.
      if (session.pendingTool && session.pendingTool.id !== parsed.pendingTool.id) {
        this.recordEntry(taskId, session, "out", this.pendingToolEntry(session.pendingTool));
      }
      session.pendingTool = parsed.pendingTool;
    } else if (parsed.toolResult) {
      const pending =
        session.pendingTool && session.pendingTool.id === parsed.toolResult.id
          ? session.pendingTool
          : undefined;
      if (pending) {
        session.pendingTool = undefined;
        this.recordEntry(taskId, session, "out", {
          type: "tool",
          tool: pending.name,
          ...(pending.input ? { input: pending.input } : {}),
          ...(parsed.toolResult.output ? { output: parsed.toolResult.output } : {}),
          state: parsed.toolResult.isError ? "error" : "completed",
        });
      }
      // An orphaned completion (no matching start) has nothing to attach to.
    } else if (parsed.entry) {
      this.recordEntry(
        taskId,
        session,
        "out",
        this.applySignals(taskId, raw, parsed.entry, session),
      );
      if ("type" in parsed.entry && parsed.entry.type === "sys") {
        this.maybeCursorHint(taskId, session, raw);
      }
    }
    this.lineTouched(taskId, session, raw);
  }

  /** Antigravity's event envelope is self-contained: tool steps already carry
   * their result, so no pending tool buffer is needed. */
  private appendAntigravityLine(taskId: string, session: Session, raw: string): void {
    const parsed = parseAntigravityEvent(raw);
    if (!parsed) {
      this.recordEntry(taskId, session, "out", {
        type: "sys",
        d: "Antigravity emitted an unreadable protocol event; retry with a supported CLI version.",
      });
      this.lineTouched(taskId, session, raw);
      return;
    }
    if (parsed.sessionID && !session.sessionId) session.sessionId = parsed.sessionID;
    if (parsed.model) session.model = parsed.model;
    if (parsed.terminal) session.antigravityTerminal = parsed.terminal;
    if (parsed.entry) {
      this.recordEntry(
        taskId,
        session,
        "out",
        this.applySignals(taskId, raw, parsed.entry, session),
      );
      if ("type" in parsed.entry && parsed.entry.type === "sys") {
        this.maybeAntigravityHint(taskId, session, raw);
      }
    }
    this.lineTouched(taskId, session, raw);
  }

  /** Emit one actionable recovery hint for a recognizable Antigravity error. */
  private maybeAntigravityHint(taskId: string, session: Session, raw: string): void {
    const hint = antigravityErrorHint(raw);
    if (!hint) return;
    const seen = (session.antigravityHints ??= new Set<string>());
    if (seen.has(hint)) return;
    seen.add(hint);
    this.recordEntry(taskId, session, "sys", { type: "sys", d: hint });
  }

  /**
   * Muse's `exec --json` branch. Incremental `run.output.delta` fragments
   * stream live unless they might contain or complete a runner signal (held
   * until the terminal record, same model as pi's pending text, #0619); tool
   * intent/result pairs buffer into one card; the terminal record either
   * backfills the answer (nothing streamed) or is swallowed as a duplicate of
   * the streamed fragments. Usage folds from the raw line in `lineTouched`.
   */
  /** Record coalesced pending muse text (signals still resolved) before a non-text event. */
  private flushMusePendingText(taskId: string, session: Session, raw: string): void {
    const pending = session.musePendingText;
    if (!pending?.length) return;
    session.musePendingText = undefined;
    const text = museJoinText(pending).trim();
    if (!text) return;
    this.recordEntry(
      taskId,
      session,
      "out",
      this.applySignals(taskId, raw, { type: "text", text }, session),
    );
  }

  private appendMuseLine(taskId: string, session: Session, raw: string): void {
    const parsed = parseMuseEvent(raw);
    if (!parsed) {
      const entry: AgentOutputEntry = { s: "out", d: raw };
      this.tryExtractSessionId(raw, session);
      this.recordEntry(taskId, session, "out", this.applySignals(taskId, raw, entry, session));
      this.lineTouched(taskId, session, raw);
      return;
    }
    if (parsed.sessionID && !session.sessionId) session.sessionId = parsed.sessionID;
    if (parsed.model) session.model = parsed.model;
    if (parsed.usageCalls !== undefined) {
      // Muse stops cleanly at --max-model-steps with a "completed" terminal, so
      // the cap is only visible as calls == cap. Say so, or the turn just looks
      // like it quit without a handoff.
      // AgentRunner sessions are engineer turns (MUSE_ENGINEER_MAX_MODEL_STEPS).
      const cap = MUSE_ENGINEER_MAX_MODEL_STEPS;
      if (parsed.usageCalls >= cap) {
        this.flushMusePendingText(taskId, session, raw);
        this.recordEntry(taskId, session, "out", {
          type: "sys",
          d: `Muse hit its per-turn step cap (${parsed.usageCalls}/${cap} model calls); the work is probably unfinished and the session will be resumed.`,
        });
      }
    }
    if (parsed.toolEvent) {
      this.flushMusePendingText(taskId, session, raw);
      const event = parsed.toolEvent;
      const tools = (session.museTools ??= {});
      const current = tools[event.id];
      if (event.phase === "start") {
        tools[event.id] = {
          tool: event.tool ?? "tool",
          ...(event.input ? { input: event.input } : {}),
          state: "running",
        };
      } else {
        const merged = {
          ...(current ?? { tool: event.tool ?? "tool" }),
          ...(event.tool ? { tool: event.tool } : {}),
          ...(event.input ? { input: event.input } : {}),
          ...(event.output !== undefined ? { output: event.output } : {}),
          state: event.error ? ("error" as const) : ("completed" as const),
        };
        delete tools[event.id];
        this.recordEntry(taskId, session, "out", {
          type: "tool",
          tool: merged.tool,
          ...(merged.input ? { input: merged.input } : {}),
          ...(merged.output !== undefined ? { output: merged.output } : {}),
          state: merged.state,
        });
      }
    } else if (parsed.textDelta) {
      // Live streaming: each fragment renders as it arrives, so a reply
      // arrives progressively rather than all at once at the end. A fragment
      // whose accumulation could contain or complete a signal is held instead
      // — a split signal is only whole once the later fragment arrives, and
      // its raw pieces must never reach the transcript (#0619).
      if (parsed.entry) {
        session.museStreamedText = true;
        const pending = (session.musePendingText ??= []);
        pending.push(parsed.entry);
        const combined = museJoinText(pending);
        // Fragments are word-sized: recording each as its own entry rendered
        // one paragraph per fragment (#1040 chat). Coalesce and flush only up
        // to the last paragraph break; the tail stays pending until more text,
        // a tool call or the terminal record arrives.
        if (!museTextHoldsSignal(combined)) {
          const cut = combined.lastIndexOf("\n\n");
          if (cut >= 0) {
            const head = combined.slice(0, cut).trim();
            const rest = combined.slice(cut + 2);
            if (head) {
              this.recordEntry(
                taskId,
                session,
                "out",
                this.applySignals(taskId, raw, { type: "text", text: head }, session),
              );
            }
            session.musePendingText = rest ? [{ type: "text", text: rest }] : undefined;
          }
        }
      }
    } else if (parsed.terminal) {
      const pending = session.musePendingText ?? [];
      session.musePendingText = undefined;
      const authoritativeText =
        parsed.entry && "type" in parsed.entry && parsed.entry.type === "text"
          ? parsed.entry.text
          : "";
      const heldText = pending
        .map((entry) => ("type" in entry && entry.type === "text" ? entry.text : ""))
        .join("");
      const entryIsText = !!parsed.entry && "type" in parsed.entry && parsed.entry.type === "text";
      if (parsed.terminal === "failure") {
        // A failed turn surfaces its reason as a system line, even when text
        // already streamed — otherwise a partial reply is left with no
        // explanation of why it stopped.
        if (parsed.entry) {
          this.recordEntry(
            taskId,
            session,
            "out",
            this.applySignals(taskId, raw, parsed.entry, session),
          );
        } else if (pending.length) {
          this.recordEntry(taskId, session, "out", { type: "text", text: museJoinText(pending) });
        }
      } else if (pending.length || !session.museStreamedText) {
        // A signal split across streamed fragments may be broken in the
        // terminal text but whole in the held fragments' concatenation, or
        // vice versa — check both, and record the confirmation line in place
        // of the signal itself.
        const { surfaced, matched } = this.surfaceMuseText(taskId, raw, session, [
          authoritativeText,
          heldText,
        ]);
        if (matched && surfaced) {
          // Keep the prose around the signal; only its own line is replaced by
          // the confirmation.
          const prose = museTextWithoutSignals(pending.length ? heldText : authoritativeText);
          if (prose) this.recordEntry(taskId, session, "out", { type: "text", text: prose });
          this.recordEntry(taskId, session, "out", surfaced);
        } else if (pending.length) {
          const tail = museJoinText(pending).trim();
          if (tail) this.recordEntry(taskId, session, "out", { type: "text", text: tail });
        } else if (entryIsText) {
          // Backfill the authoritative text when no fragment streamed.
          this.recordEntry(
            taskId,
            session,
            "out",
            this.applySignals(taskId, raw, parsed.entry as AgentOutputEntry, session),
          );
        }
      }
      // Otherwise the terminal text duplicates already-streamed fragments: the
      // signal check already ran on every fragment, so there is nothing to do.
      session.museStreamedText = false;
    } else if (parsed.entry) {
      this.flushMusePendingText(taskId, session, raw);
      this.recordEntry(
        taskId,
        session,
        "out",
        this.applySignals(taskId, raw, parsed.entry, session),
      );
    }
    this.lineTouched(taskId, session, raw);
  }

  /**
   * Surface a runner signal from muse text parts (held fragments and the
   * terminal text). Returns the surfaced entry (the confirmation line when a
   * signal matched, otherwise the joined text entry) and whether a signal
   * matched. `undefined` means there was no text at all. Mirrors
   * `surfacePiText` (#0619).
   */
  private surfaceMuseText(
    taskId: string,
    raw: string,
    session: Session,
    parts: readonly string[],
  ): { surfaced?: AgentOutputEntry; matched: boolean } {
    const text = parts.filter((part) => part).join("\n");
    if (!text) return { matched: false };
    const surfaced = this.applySignals(taskId, raw, { type: "text", text }, session);
    return { surfaced, matched: "s" in surfaced && surfaced.s === "sys" };
  }

  /** Emit an actionable recovery hint for a Cursor error line, once per session. */
  private maybeCursorHint(taskId: string, session: Session, raw: string): void {
    const hint = cursorErrorHint(raw);
    if (!hint) return;
    const seen = (session.cursorHints ??= new Set<string>());
    if (seen.has(hint)) return;
    seen.add(hint);
    this.recordEntry(taskId, session, "sys", { type: "sys", d: hint });
  }

  /** The transcript entry for a tool_use whose result never arrived. */
  private pendingToolEntry(pending: { name: string; input?: string }): AgentOutputEntry {
    return {
      type: "tool",
      tool: pending.name,
      ...(pending.input ? { input: pending.input } : {}),
    };
  }

  /**
   * A signal must start a line so explanatory mentions in prose do not act as
   * requests. Accept following text: some agent renderers join the next
   * sentence directly to the token even when the agent wrote a separate line.
   */
  private signalPresent(raw: string, entry: AgentOutputEntry, signal: string): boolean {
    const startsLine = (text: string): boolean =>
      text.split("\n").some((line) => line.trimStart().startsWith(signal));
    if (startsLine(raw)) return true;
    if ("type" in entry && entry.type === "text" && startsLine(entry.text)) return true;
    try {
      const event = JSON.parse(raw) as {
        type?: unknown;
        item?: { type?: unknown; text?: unknown };
      };
      return (
        event.type === "item.completed" &&
        event.item?.type === "agent_message" &&
        typeof event.item.text === "string" &&
        startsLine(event.item.text)
      );
    } catch {
      return false;
    }
  }

  /** Recognize the exact handoff-request signal in plain or structured output. */
  private isHandoffSignal(raw: string, entry: AgentOutputEntry): boolean {
    return this.signalPresent(raw, entry, HANDOFF_READY_SIGNAL);
  }

  /** Recognize the exact managed-preview request signal (#0121). */
  private isPreviewRequestSignal(raw: string, entry: AgentOutputEntry): boolean {
    return this.signalPresent(raw, entry, PREVIEW_REQUEST_SIGNAL);
  }

  /**
   * Detect the runner's capability-request signals in one output line and act:
   * the handoff signal is recorded for turn-end finalization, and the preview
   * request is recorded for server-side start+probe at turn exit (#0121). The
   * surfaced entry becomes a trusted system line so the raw signal text never
   * clutters the transcript.
   *
   * When a handoff signal is recognized (#0235), the request is persisted to
   * disk immediately so it survives an interrupted turn or server restart.
   */
  private applySignals(
    taskId: string,
    raw: string,
    entry: AgentOutputEntry,
    session?: Session,
  ): AgentOutputEntry {
    let out = entry;
    if (this.isPreviewRequestSignal(raw, entry)) {
      const running = this.entries.get(taskId);
      if (running) running.previewRequested = true;
      out = { s: "sys", d: "✓ agent requested a managed preview" };
    }
    if (this.isHandoffSignal(raw, entry)) {
      const running = this.entries.get(taskId);
      if (running) running.handoffRequested = true;
      // The engineer's own request supersedes any earlier crash guard: a real
      // signal is the one thing that makes an unclean exit a handoff (#0869).
      this.crashedNoHandoff.delete(taskId);
      // Persist immediately so the request survives a crash before cleanup (#0235).
      if (running) {
        this.persistPendingHandoff({
          taskId,
          runId: running.runId,
          branch: running.branch,
          workdir: running.workdir ?? this.config.root,
          ...(session?.sessionId ? { sessionId: session.sessionId } : {}),
        });
      }
      out = { s: "sys", d: "✓ agent requested server-side handoff" };
    }
    return out;
  }

  /**
   * Surface a runner signal from a pi message's text parts.
   *
   * The authoritative `message_end` joins content blocks with newlines
   * (`piMessageText`), which can break a signal split across streamed blocks.
   * The held blocks are therefore concatenated without separators too, and both
   * are checked, so a split signal is still recognized. Returns the surfaced
   * entry (the confirmation line when a signal matched, otherwise the joined
   * text entry) and whether a signal matched. `undefined` means there was no
   * text at all. Recording the confirmation here would drop any surrounding
   * prose, so callers extract the non-signal text with `piTextWithoutSignals`
   * and record it alongside the confirmation (#0619).
   */
  private surfacePiText(
    taskId: string,
    raw: string,
    session: Session,
    parts: readonly string[],
  ): { surfaced?: AgentOutputEntry; matched: boolean } {
    const text = parts.filter((part) => part).join("\n");
    if (!text) return { matched: false };
    const surfaced = this.applySignals(taskId, raw, { type: "text", text }, session);
    return { surfaced, matched: "s" in surfaced && surfaced.s === "sys" };
  }

  /**
   * Fold any usage/cost found in a raw output line into the session. Returns
   * true when a stored value actually changed (so callers only emit stats when
   * there's something new to show). Also appends the raw event to
   * `session_usage_events` — the lossless ground truth this rollup derives from.
   *
   * Three fold modes, matching `foldUsage`:
   *  - authoritative (claude `result`): the turn's real total FOR THIS PROCESS
   *    — added onto `usageBaseline` (prior processes' totals for this same
   *    session), not a bare overwrite, so a task resumed after review doesn't
   *    see its cumulative cost/tokens drop back down.
   *  - deltas (opencode `step_finish`): SUM — each event is one round-trip, and
   *    `Math.max` would keep only the largest step (0109 undercounted a
   *    17-step reviewer run's cache-reads ~15x). Deltas accumulate directly on
   *    `cur`, so they're baseline-safe across process boundaries already.
   *  - otherwise (codex/claude running totals): Math.max against this
   *    process's own total plus baseline — count up, never flicker down on a
   *    transient mid-stream figure, and never dip below a prior process's
   *    total either.
   */
  private applyUsage(taskKey: string, session: Session, raw: string): boolean {
    const found = extractUsage(raw);
    this.recordUsageEvent(taskKey, session, raw, found);
    // During a transcript replay the counters must not move — see `replayLog`.
    if (this.replayingUsage) return false;
    let changed = false;
    const set = (cur: number | undefined, v: number, baseline = 0): number =>
      found.cumulative
        ? Math.max(cur ?? 0, v)
        : found.authoritative
          ? v + baseline
          : found.deltas
            ? (cur ?? 0) + v
            : Math.max(cur ?? 0, v + baseline);
    const baseline = session.usageBaseline;
    if (found.inputTokens !== undefined) {
      const next = set(session.inputTokens, found.inputTokens, baseline?.inputTokens);
      if (next !== session.inputTokens) {
        session.inputTokens = next;
        changed = true;
      }
    }
    if (found.outputTokens !== undefined) {
      const next = set(session.outputTokens, found.outputTokens, baseline?.outputTokens);
      if (next !== session.outputTokens) {
        session.outputTokens = next;
        changed = true;
      }
    }
    if (found.totalTokens !== undefined) {
      const next = set(session.tokens, found.totalTokens, baseline?.tokens);
      if (next !== session.tokens) {
        session.tokens = next;
        changed = true;
      }
    }
    if (found.costUsd !== undefined) {
      const next = set(session.costUsd, found.costUsd, baseline?.costUsd);
      if (next !== session.costUsd) {
        session.costUsd = next;
        changed = true;
      }
    }
    if (found.cacheReadTokens !== undefined) {
      const next = set(session.cacheReadTokens, found.cacheReadTokens, baseline?.cacheReadTokens);
      if (next !== session.cacheReadTokens) {
        session.cacheReadTokens = next;
        changed = true;
      }
    }
    if (found.cacheCreationTokens !== undefined) {
      const next = set(
        session.cacheCreationTokens,
        found.cacheCreationTokens,
        baseline?.cacheCreationTokens,
      );
      if (next !== session.cacheCreationTokens) {
        session.cacheCreationTokens = next;
        changed = true;
      }
    }
    if (found.turns !== undefined && found.turns > 0) {
      session.turns = found.cumulative
        ? Math.max(session.turns ?? 0, found.turns)
        : (session.turns ?? 0) + found.turns;
      changed = true;
    }
    return changed;
  }

  /**
   * Append one raw usage-bearing line to `session_usage_events` before it is
   * folded. Skips lines that carried no usage figure at all (the vast majority
   * — text, tool calls, step_start). Best-effort; keyed by the CLI's own
   * session id when known, else the runner key, plus the resolved task id and a
   * timestamp so rows always correlate to a `sessions` row.
   */
  private recordUsageEvent(
    taskKey: string,
    session: Session,
    raw: string,
    found: ExtractedUsage,
  ): void {
    if (!this.db) return;
    if (
      found.inputTokens === undefined &&
      found.outputTokens === undefined &&
      found.totalTokens === undefined &&
      found.cacheReadTokens === undefined &&
      found.cacheCreationTokens === undefined &&
      found.costUsd === undefined &&
      found.turns === undefined
    ) {
      return;
    }
    let eventType: string | undefined;
    try {
      const parsed = JSON.parse(raw) as { type?: unknown };
      if (typeof parsed.type === "string") eventType = parsed.type;
    } catch {
      /* non-JSON usage line (plain-text summary) — leave eventType null */
    }
    this.db.recordUsageEvent({
      sessionId: session.sessionId || taskKey,
      taskId: resolveSessionTaskId(taskKey),
      agent: session.agent ?? null,
      model: session.model ?? null,
      codingAgent: session.engine,
      eventType: eventType ?? null,
      inputTokens: found.inputTokens ?? null,
      outputTokens: found.outputTokens ?? null,
      totalTokens: found.totalTokens ?? null,
      cacheReadTokens: found.cacheReadTokens ?? null,
      cacheCreationTokens: found.cacheCreationTokens ?? null,
      costUsd: found.costUsd ?? null,
      turns: found.turns ?? null,
      raw,
    });
  }

  /** Emit the current live-stats snapshot for a task. */
  private emitStats(taskId: string): void {
    this.emit({ type: "agent.stats", id: taskId, stats: this.snapshotStats(taskId), at: now() });
  }

  private checkProgressProbe: (
    taskId: string,
  ) => { running: boolean; lastProgressAt: string | null } | null = () => null;

  /** Live check for this task, used so a heartbeating gate is not `stalled`. */
  setCheckProgressProbe(
    probe: (taskId: string) => { running: boolean; lastProgressAt: string | null } | null,
  ): void {
    this.checkProgressProbe = probe;
  }

  /** Compute a fresh stats snapshot — always safe to call, even with no session. */
  private snapshotStats(taskId: string): AgentSessionStats {
    const session = this.sessions.get(taskId);
    const running = this.entries.has(taskId);
    const lastOutputAt = session?.lastOutputAt ?? null;
    const rawStalled = running && !!session && (session.silentAwakeMs ?? 0) >= this.stallTimeoutMs;
    const stalled = agentSilenceCountsAsStalled(
      rawStalled,
      this.checkProgressProbe(taskId),
      Date.now(),
    );
    return {
      accumulatedMs: session?.accumulatedMs ?? 0,
      turnStartedAt: running ? (session?.turnStartedAt ?? null) : null,
      lastOutputAt,
      tokens: session?.tokens ?? null,
      costUsd: session?.costUsd ?? null,
      stalled,
    };
  }

  /**
   * Drop a runner entry whose process group is already gone so `start` does
   * not refuse with "already running" (#0863). A live engineer or child is
   * left untouched. Does not itself relaunch — the caller starts the turn.
   */
  releasePhantomRunner(taskId: string): boolean {
    const entry = this.entries.get(taskId);
    if (!entry || entry.review) return false;
    // A human pause and an in-flight handoff own the row; Start must not
    // treat either as a phantom (#0863, same exclusions as the stall sweep).
    if (this.pausedTasks.has(taskId)) return false;
    if (entry.handoffRequested || this.handoffsInFlight.has(taskId)) return false;
    if (this.phantomGroupAlive(entry)) return false;
    this.discardPhantom(taskId, entry, PHANTOM_RESTARTED_NOTE);
    return true;
  }

  /** True when the engineer PID or any child in its process group is alive. */
  private phantomGroupAlive(entry: Entry): boolean {
    const leader = entry.processGroupLeader ?? entry.proc?.pid ?? entry.adoptedPid;
    return runnerGroupAlive(leader, livePidsInRecordedGroup);
  }

  /**
   * Stall-timer half of phantom detection. Returns true when the entry was
   * removed (the caller must not keep inspecting it). Restarts are rate limited;
   * an explicit {@link releasePhantomRunner} is not.
   */
  private considerPhantom(taskId: string, entry: Entry): boolean {
    if (
      entry.review ||
      entry.handoffRequested ||
      this.handoffsInFlight.has(taskId) ||
      this.pausedTasks.has(taskId)
    ) {
      this.phantomDeadSince.delete(taskId);
      return false;
    }
    if (this.phantomGroupAlive(entry)) {
      this.phantomDeadSince.delete(taskId);
      return false;
    }
    const nowMs = Date.now();
    const since = this.phantomDeadSince.get(taskId) ?? nowMs;
    if (!this.phantomDeadSince.has(taskId)) this.phantomDeadSince.set(taskId, since);
    const detectMs = this.config.watchdog?.phantomDetectMs ?? DEFAULT_PHANTOM_DETECT_MS;
    const stamps = this.phantomHeals.get(taskId) ?? [];
    const kind = classifyPhantom({
      hasEntry: true,
      groupAlive: false,
      deadSinceMs: since,
      nowMs,
      detectMs,
      healTimestampsMs: stamps,
    });
    if (kind === "watching" || kind === "live") return false;
    if (kind === "rate-limited") {
      this.discardPhantom(taskId, entry, PHANTOM_RATE_LIMITED_NOTE);
      this.onPhantomRunner?.(taskId, "rate-limited");
      return true;
    }
    this.phantomHeals.set(taskId, [...recentPhantomHeals(stamps, nowMs), nowMs]);
    const branch = entry.branch;
    const workdir = entry.workdir;
    this.discardPhantom(taskId, entry, PHANTOM_RESTARTED_NOTE);
    if (this.onPhantomRunner) {
      // The server relaunches through the same engineer path as a CTO restart.
      this.onPhantomRunner(taskId, "restart");
    } else {
      const task = this.getTask?.(taskId);
      const agent = task ? resolveAgentForTask(this.config, task) : undefined;
      if (task && agent && branch) {
        queueMicrotask(() => {
          this.start(task, branch, agent, { cwd: workdir });
        });
      }
    }
    return true;
  }

  /** Clear a dead runner entry and record it on the activity log and Debug tab. */
  private discardPhantom(taskId: string, entry: Entry, note: string): void {
    this.phantomDeadSince.delete(taskId);
    entry.intentionalStop = true;
    this.cleanup(taskId, false, null);
    this.recordTaskActivity(taskId, note);
    this.logger?.agent(taskId, "warn", note);
  }

  /**
   * Periodic sweep (every `stallCheckIntervalMs`) over currently-running turns:
   * raises the stall flag the moment silence crosses the threshold. Recovery
   * (new output, or the turn exiting) is handled inline where it happens, so
   * this only ever needs to turn the warning ON, never off.
   * Also notices a phantom entry (no live process or child, #0863) and, after
   * the detect window, clears it and restarts the same agent.
   */
  private checkStalls(): void {
    for (const [taskId, entry] of this.entries) {
      // #0507: `repoos mv <own id> review` inside this turn records a request
      // file instead of a status write (the agent must not be the thing that
      // moves its own task out of `active` — that kills the turn and books a
      // dev error). Notice it here so the turn finalizes exactly like a
      // `::repoos-handoff-ready::` signal. `cleanup()` re-checks, which is what
      // closes the race with a turn that ends in the same tick.
      this.adoptHandoffRequestFile(taskId, entry);
      if (this.considerPhantom(taskId, entry)) continue;
      const session = this.sessions.get(taskId);
      if (!session) continue;
      const wallNow = Date.now();
      const delta = wallNow - (session.lastStallTickMs || wallNow);
      session.lastStallTickMs = wallNow;
      if (this.entries.has(taskId)) {
        session.silentAwakeMs =
          (session.silentAwakeMs ?? 0) + creditIdleMs(delta, this.stallCheckIntervalMs);
      }
      if (session.stalledEmitted) continue;
      if (this.snapshotStats(taskId).stalled) {
        session.stalledEmitted = true;
        this.emitStats(taskId);
        notifyAttentionAgentStalled(taskId);
        const at = now();
        this.emit({
          type: "board.alert",
          alert: "silentRun",
          taskId,
          cause: "No agent output while the process is still running",
          evidence: { task: taskWorkLink(taskId), attention: "/api/attention" },
          at,
        });
      }
    }
  }

  private tryExtractSessionId(line: string, session: Session): void {
    if (session.sessionId) return;
    for (const re of SESSION_ID_PATTERNS) {
      const m = line.match(re);
      if (m?.[1]) {
        session.sessionId = m[1];
        return;
      }
    }
  }

  /**
   * Adopt a handoff request the agent recorded by running
   * `repoos mv <own id> review` during this turn (#0507). The marker is treated
   * exactly like the `::repoos-handoff-ready::` signal: `handoffRequested` is
   * set, the capability is persisted so a server crash mid-turn still recovers,
   * and `cleanup()` finalizes it when the turn ends.
   *
   * The request's `runId` must equal this turn's. A marker left behind by an
   * earlier turn, or written for a different task, is deleted rather than
   * honored — the runner binds capabilities to a live run, so adopting a stale
   * one would let a finished turn finalize work it never finished.
   */
  private adoptHandoffRequestFile(taskId: string, entry: Entry): void {
    if (entry.handoffRequested || !entry.runId) return;
    // A queued HUMAN message must be delivered before any handoff finalizes
    // (#0865). An automatic CTO nudge does not block it (#0715).
    if (this.hasBlockingQueuedMessages(taskId)) return;
    const root = this.config.root;
    const cacheDir = this.config.cacheDir;
    const request = readHandoffRequest(root, cacheDir, taskId);
    if (!request) return;
    if (request.runId !== entry.runId) {
      clearHandoffRequest(root, cacheDir, taskId);
      return;
    }
    entry.handoffRequested = true;
    const session = this.sessions.get(taskId);
    this.persistPendingHandoff({
      taskId,
      runId: entry.runId,
      branch: entry.branch,
      workdir: entry.workdir ?? this.config.root,
      ...(session?.sessionId ? { sessionId: session.sessionId } : {}),
    });
    clearHandoffRequest(root, cacheDir, taskId);
    this.appendLine(
      taskId,
      "sys",
      "✓ agent requested server-side handoff (`repoos mv " +
        taskId +
        " review`) — finalizing when this turn ends",
    );
  }

  /**
   * Signal a running agent to stop: a graceful engine-appropriate signal
   * (SIGTERM, or SIGINT for crush so it reaps its tool subprocesses), then
   * SIGKILL after a short grace period. Returns immediately; the registry
   * clears on exit.
   *
   * Every caller is the server or a human acting deliberately — a task leaving
   * `active`, Stop work / abandon, Stop MTD, an interrupted chat response. None
   * of those is a failure, so the entry is marked `intentionalStop` and
   * `cleanup()` will not escalate the resulting non-zero exit into a dev error
   * (#0507). Only a process that exits badly on its OWN escalates.
   */
  stop(taskId: string): StopResult {
    const entry = this.entries.get(taskId);
    if (!entry) return { stopped: false, reason: "task is not running" };
    const alreadyStopping = entry.intentionalStop === true;
    entry.intentionalStop = true;
    // #0888: a deliberate stop is durable evidence that this turn was NOT a
    // silent stall. The watchdog sees the marker and never auto-resumes a task
    // a person (or the server on their behalf) chose to stop. Review turns are
    // excluded: they are not engineers and their stop is routine.
    if (!alreadyStopping && !entry.review) {
      this.recordTaskActivity(taskId, ENGINEER_STOPPED_ACTIVITY);
    }
    const cancelSignal = engineCancelSignal(this.sessions.get(taskId)?.engine);
    const groupLeader = entry.processGroupLeader ?? entry.proc?.pid ?? entry.adoptedPid;
    for (const tailer of entry.tailers ?? []) {
      tailer.drain();
      tailer.flush();
      clearInterval(tailer.timer);
    }
    entry.tailers = undefined;
    if (entry.adoptedPid) {
      // For adopted entries (0214): signal the process group by leader PID.
      if (groupLeader) signalProcessGroup(groupLeader, cancelSignal);
      else {
        try {
          process.kill(entry.adoptedPid, cancelSignal);
        } catch {
          /* already gone */
        }
      }
      const adoptedPid = entry.adoptedPid;
      entry.killTimer = setTimeout(() => {
        if (groupLeader) signalProcessGroup(groupLeader, "SIGKILL");
        else {
          try {
            process.kill(adoptedPid, "SIGKILL");
          } catch {
            /* already gone */
          }
        }
      }, 3000);
    } else if (!entry.killTimer) {
      if (groupLeader) signalProcessGroup(groupLeader, cancelSignal);
      else {
        try {
          entry.proc?.kill(cancelSignal);
        } catch {
          /* already gone */
        }
      }
      entry.killTimer = setTimeout(() => {
        if (groupLeader) signalProcessGroup(groupLeader, "SIGKILL");
        else {
          try {
            entry.proc?.kill("SIGKILL");
          } catch {
            /* already gone */
          }
        }
      }, 3000);
    }
    return { stopped: true };
  }

  /**
   * Wait for a task's stopped agent process to actually leave the running
   * registry (#0760). {@link stop} only *signals* — the process may take up to
   * the 3s SIGKILL grace before `cleanup()` deletes its entry, and until then
   * `isRunning` is still true. A caller that must not start a new turn on top of
   * a live process (the `--now` message path) polls here until the entry is
   * gone or the timeout expires. Returns true when the process has exited.
   */
  waitForStop(taskId: string, timeoutMs = 5000): Promise<boolean> {
    if (!this.entries.has(taskId)) return Promise.resolve(true);
    return new Promise((resolve) => {
      const started = Date.now();
      const poll = setInterval(() => {
        if (!this.entries.has(taskId)) {
          clearInterval(poll);
          resolve(true);
          return;
        }
        if (Date.now() - started >= timeoutMs) {
          clearInterval(poll);
          resolve(false);
        }
      }, 25);
    });
  }

  /**
   * Interrupt a running AI chat response (PM, guide, debugger, …). Stops the
   * in-flight agent process via {@link stop} and appends a persistent marker to
   * the chat's transcript so the user sees the response was user-stopped rather
   * than completed normally. Idempotent — safe to call when nothing is running.
   *
   * The marker is emitted server-side (so it survives a client hydrate, not just
   * the live SSE stream) as a `sys` entry on the session. The agent's own exit
   * also triggers the generic `agent.exited` "stopped" notice client-side.
   */
  interrupt(taskId: string): StopResult {
    const wasRunning = this.entries.has(taskId);
    const result = this.stop(taskId);
    if (wasRunning && this.sessions.has(taskId)) {
      this.system(taskId, INTERRUPTED_MARKER);
    }
    return result;
  }

  /** Record a session to the database. Best-effort, never fails the server. */
  private recordSessionToDb(
    sessionId: string | undefined,
    session: Session,
    taskKey: string,
    exitedCleanly: boolean,
  ): void {
    if (!this.db || !session) return;
    try {
      // Determine session type from agent name for better aggregations (0331):
      // exact built-in role names first, ordered substring probes second — so
      // a legacy "RepoOS Guide" is a "guide", never an "engineer".
      const sessionType = classifySessionType(session.agent, taskKey);

      // Attribute the session to the REAL task ID. The runner key (`taskKey`) is
      // the task id for engineer/review sessions, but chat-style sessions (PM)
      // are keyed by a synthetic id like `pm-task-v2:123`; stripping the prefix
      // restores the actual task so PM cost/tokens aggregate under the task
      // (0230). Non-task chats (guide) record no task id at all.
      const taskId = resolveSessionTaskId(taskKey);

      // Reuse existing session ID to accumulate multi-turn sessions into one record
      const finalSessionId = sessionId || `${taskKey}-${randomUUID()}`;
      const endedAt = new Date().toISOString();
      const elapsedMs = session.accumulatedMs;
      const agent = session.agent ?? "unknown";
      const model = session.model ?? "default";
      const codingAgent = session.engine;

      const inputTokens = session.inputTokens ?? undefined;
      const outputTokens = session.outputTokens ?? undefined;
      const totalTokens = session.tokens ?? undefined;
      const cacheReadTokens = session.cacheReadTokens ?? undefined;
      const cacheCreationTokens = session.cacheCreationTokens ?? undefined;
      const turns = session.turns ?? undefined;
      // Never fabricate a cost from token counts (#0676) — see
      // `recordOneShotSession`. A session that reported tokens but no cost is
      // stored as unknown and excluded from every spend total.
      const costUsd = session.costUsd ?? undefined;
      const isKiro = session.engine === "kiro";
      // Kiro reports credits in its billing unit, not US dollars — flag the
      // source so aggregation/UI never present it as USD (0230).
      const costSource = costUsd ? (isKiro ? "kiro-credits" : "extractUsage") : "none";

      const status = exitedCleanly ? "finished" : "errored";

      // Use session creation time (first time this session started), not current time
      const startedAt = session.createdAt ?? endedAt;

      const errorReason =
        status === "errored"
          ? (session.providerFailureDetail ?? this.lastFailureLine(session)).trim().slice(0, 500) ||
            null
          : null;
      this.db.upsertSession({
        sessionId: finalSessionId,
        sessionType,
        taskId: taskId || undefined,
        agent,
        model,
        codingAgent,
        startedAt,
        endedAt,
        elapsedMs,
        inputTokens,
        outputTokens,
        totalTokens,
        cacheReadTokens,
        cacheCreationTokens,
        turns,
        costUsd,
        costSource,
        status,
        lastActivityAt: session.lastOutputAt ?? endedAt,
        errorReason,
      });
      notifyAttentionAfterSession(this.config, {
        sessionId: finalSessionId,
        taskId: taskId || null,
        codingAgent,
        status,
        errorReason,
        endedAt,
      });
    } catch {
      // Database recording is best-effort and must never crash the server.
    }
  }

  /** Drop the registry entry for a task (idempotent) and announce it. */
  private cleanup(taskId: string, exitedCleanly: boolean, exitCode: number | null = null): void {
    const entry = this.entries.get(taskId);
    if (!entry || entry.finalizing) return;
    entry.finalizing = true;
    void this.finalizeTurn(taskId, entry, exitedCleanly, exitCode).catch((err) => {
      this.logger?.agent(taskId, "error", `Turn completion failed: ${(err as Error).message}`);
      if (this.entries.get(taskId) === entry) this.entries.delete(taskId);
      this.drainQueue();
    });
  }

  private async finalizeTurn(
    taskId: string,
    entry: Entry,
    exitedCleanly: boolean,
    exitCode: number | null,
  ): Promise<void> {
    const groupLeader = entry.processGroupLeader ?? entry.proc?.pid ?? entry.adoptedPid;
    // Capture before the entry is deleted below so the review-completion hook
    // can still be fired and its DB recording skipped (0288).
    const wasReview = entry.review === true;
    // #1015: a turn we ended to deliver a queued message is not a failure. It
    // must not escalate, must not enter crash recovery, and its queue must be
    // delivered rather than deferred to the next manual start.
    const interruptedForQueue = entry.interruptedForQueuedMessage === true;

    // Drain and flush durable-log pollers before removing the registry entry.
    // The final output may not carry a newline, so it lives in the tailer's
    // local pending buffer until this point.
    for (const tailer of entry.tailers ?? []) {
      tailer.drain();
      tailer.flush();
      clearInterval(tailer.timer);
    }
    entry.tailers = undefined;
    // An abandoned review (#1083) may have a newer entry under this key by now;
    // only remove the durable record this turn wrote.
    if (!this.entries.has(taskId) || this.entries.get(taskId) === entry) {
      this.removeRegistryEntry(taskId);
    }

    this.logger?.agent(
      taskId,
      exitedCleanly ? "info" : "error",
      `Agent exited ${exitedCleanly ? "cleanly" : "with error"}`,
      { runId: entry.runId },
    );

    const session = this.sessions.get(taskId);
    if (session && session.pending.trim()) {
      // Flush a trailing line with no final newline through the same parse
      // path: a complete JSON event becomes a structured entry, and a partial
      // one degrades to a plain line — either way nothing is lost or dropped.
      const line = session.pending.trimEnd();
      this.appendLine(taskId, "out", line);
      session.pending = "";
    }
    // pi holds completed text blocks until its message_end so a signal split
    // across them is surfaced whole (#0619). A process that dies mid-message
    // never sent that message_end, so surface any signal the held blocks
    // contain (and fire its request) before flushing the rest.
    if (session?.engine === "pi" && session.piPendingText?.length) {
      const pending = session.piPendingText;
      session.piPendingText = undefined;
      const heldText = pending
        .map((entry) => ("type" in entry && entry.type === "text" ? entry.text : ""))
        .join("");
      const { surfaced, matched } = this.surfacePiText(taskId, "", session, [heldText]);
      if (matched && surfaced) {
        const prose = piTextWithoutSignals(heldText);
        if (prose) this.recordEntry(taskId, session, "out", { type: "text", text: prose });
        this.recordEntry(taskId, session, "out", surfaced);
      } else {
        for (const entry of pending) this.recordEntry(taskId, session, "out", entry);
      }
    }
    // Muse holds delta fragments the same way when they might contain or
    // complete a signal (#0619). A process that dies mid-turn never sent the
    // terminal record, so surface any signal the held fragments contain (and
    // fire its request) before flushing the rest.
    if (session?.engine === "muse" && session.musePendingText?.length) {
      const pending = session.musePendingText;
      session.musePendingText = undefined;
      const heldText = pending
        .map((entry) => ("type" in entry && entry.type === "text" ? entry.text : ""))
        .join("");
      const { surfaced, matched } = this.surfaceMuseText(taskId, "", session, [heldText]);
      if (matched && surfaced) {
        const prose = museTextWithoutSignals(heldText);
        if (prose) this.recordEntry(taskId, session, "out", { type: "text", text: prose });
        this.recordEntry(taskId, session, "out", surfaced);
      } else {
        for (const entry of pending) this.recordEntry(taskId, session, "out", entry);
      }
    }
    // A zero exit is not success for Antigravity unless the stream ended with
    // a SUCCESS `result` record. A malformed or changed protocol (only unknown
    // or unreadable events) or a failed result must fail the turn visibly
    // rather than read as a clean finish.
    if (
      exitedCleanly &&
      session?.engine === "antigravity" &&
      session.antigravityTerminal !== "success"
    ) {
      exitedCleanly = false;
      this.recordEntry(taskId, session, "sys", {
        type: "sys",
        d:
          session.antigravityTerminal === "failure"
            ? "Antigravity reported a failed result, so this turn is marked failed despite a zero exit code."
            : "Antigravity exited without a terminal result event — the output protocol may have changed. Update agy and retry; this turn is marked failed.",
      });
      this.logger?.agent(taskId, "error", "Antigravity turn ended without a SUCCESS result", {
        runId: entry.runId,
      });
    }
    // A payload cut mid-serialisation whose salvage yielded nothing (#0442) is
    // not a clean finish either: the CLI exited zero but produced no usable
    // output, and reading that as success would leave the task sitting silently
    // in `active` with the human none the wiser. The message itself was already
    // recorded when the payload was seen, so this only marks the turn failed.
    if (exitedCleanly && session?.truncation && session.truncation.recovered === 0) {
      exitedCleanly = false;
      this.logger?.agent(taskId, "error", "Agent turn produced no usable output (truncated)", {
        runId: entry.runId,
        bytes: session.truncation.bytes,
      });
    }
    if (entry.killTimer) clearTimeout(entry.killTimer);
    // claude stream (0109): a tool_use whose result never arrived before the
    // turn ended still gets its card, so a call is never silently invisible.
    if (
      (session?.engine === "claude" ||
        session?.engine === "qwen" ||
        session?.engine === "cursor") &&
      session.pendingTool
    ) {
      this.recordEntry(taskId, session, "out", this.pendingToolEntry(session.pendingTool));
      session.pendingTool = undefined;
    }
    if (session?.engine === "copilot" && session.copilotTools) {
      for (const pending of Object.values(session.copilotTools)) {
        this.recordEntry(taskId, session, "out", {
          type: "tool",
          tool: pending.tool,
          ...(pending.input ? { input: pending.input } : {}),
          ...(pending.output !== undefined ? { output: pending.output } : {}),
          ...(pending.state && pending.state !== "running" ? { state: pending.state } : {}),
        });
      }
      session.copilotTools = undefined;
    }
    // Same flush for pi: a `tool_execution_start` whose `_end` never arrived
    // (cancel/crash) still gets its card, so a call is never silently invisible.
    if (session?.engine === "pi" && session.piTools) {
      for (const pending of Object.values(session.piTools)) {
        this.recordEntry(taskId, session, "out", {
          type: "tool",
          tool: pending.tool,
          ...(pending.input ? { input: pending.input } : {}),
          ...(pending.output !== undefined ? { output: pending.output } : {}),
          ...(pending.state && pending.state !== "running" ? { state: pending.state } : {}),
        });
      }
      session.piTools = undefined;
    }
    // Same flush for muse: a tool intent whose `tool.result` never arrived
    // (cancel/crash) still gets its card.
    if (session?.engine === "muse" && session.museTools) {
      for (const pending of Object.values(session.museTools)) {
        this.recordEntry(taskId, session, "out", {
          type: "tool",
          tool: pending.tool,
          ...(pending.input ? { input: pending.input } : {}),
          ...(pending.output !== undefined ? { output: pending.output } : {}),
          ...(pending.state && pending.state !== "running" ? { state: pending.state } : {}),
        });
      }
      session.museTools = undefined;
    }
    // Fold the finished turn's wall time into the running total (0080) — the
    // time-spent counter accumulates across turns rather than resetting each
    // time a follow-up message starts a fresh process.
    if (session?.turnStartedAt) {
      session.accumulatedMs += Date.now() - Date.parse(session.turnStartedAt);
      session.turnStartedAt = undefined;
    }
    if (session) session.stalledEmitted = false;
    // Session discovery and usage capture belong to this turn. Keep it running
    // until these bounded async probes finish, before publishing exit, recording
    // usage, or allowing a queued turn to reuse the session.
    try {
      if (session?.engine === "kiro" && !session.sessionId && entry.workdir) {
        await this.captureKiroSessionId(taskId, session, entry.workdir);
      }
      if (session?.engine === "crush" && entry.workdir) {
        await this.captureCrushSession(session, entry.workdir, entry.crushSessionsBefore);
      }
    } catch (error) {
      this.logger?.agent(
        taskId,
        "warn",
        `Failed to capture session usage: ${(error as Error).message}`,
      );
    }
    if (this.entries.get(taskId) === entry) this.entries.delete(taskId);
    this.drainQueue();
    // Deliver any message queued during this turn now that it has ended (#0821),
    // so the human's follow-up is read without another send or start. A turn
    // that is handing off, was stopped, or is a review turn holds the queue:
    // those messages stay persisted and flagged and are delivered when the
    // task's own session next runs. Deferred so the new turn starts after this
    // cleanup fully unwinds (and after handoff adoption below). An unclean
    // engineer exit is left to crash recovery, whose relaunch drains the queue
    // into the new turn (with the task context) instead of racing it (#0869).
    const crashRecoveryWillResume =
      !exitedCleanly &&
      !wasReview &&
      !entry.intentionalStop &&
      !interruptedForQueue &&
      !!this.onEngineerCrash;
    // #0865: a handoff requested while messages are still queued must not run
    // review before the engineer reads them. Defer it (and the queue stays
    // persisted) so the next turn delivers the messages first.
    // #0865/#0715: only a HUMAN message must be read before review. An
    // automatic CTO nudge that queued while the engineer worked is advisory; it
    // must not defer the handoff. #1016 showed the loop clearly: every turn
    // ended `handoff_deferred: 1 queued message`, and the resumed turn read the
    // stale nudge only for the next nudge to queue behind it.
    const blockingQueuedCount = this.blockingQueuedMessages(taskId).length;
    const handoffBlockedByQueue = blockingQueuedCount > 0;
    let deferredHandoffRecorded = false;
    if (handoffBlockedByQueue) {
      const root = this.config.root;
      const cacheDir = this.config.cacheDir ?? ".repoos";
      const pendingMv = readHandoffRequest(root, cacheDir, taskId);
      const mvMatches = !!pendingMv && !!entry.runId && pendingMv.runId === entry.runId;
      if (entry.handoffRequested || mvMatches) {
        deferredHandoffRecorded = true;
        entry.handoffRequested = false;
        this.clearPendingHandoff(taskId);
        clearHandoffRequest(root, cacheDir, taskId);
        this.recordTaskActivity(
          taskId,
          `handoff_deferred: ${blockingQueuedCount} queued message(s) must be read before review`,
        );
        this.appendLine(
          taskId,
          "sys",
          "✗ handoff deferred — read the queued message(s) first, then request review again",
        );
        // #1028: record the deferral so `repoos handoff-status` can answer
        // immediately, and queue the one outcome message for the next turn.
        // Keyed by run id so a replay of the same turn cannot queue it twice.
        const deferred = deferHandoffStatus(
          this.config,
          taskId,
          entry.runId ?? `turn-${Date.now()}`,
          `${blockingQueuedCount} queued message(s) must be read before review`,
        );
        const outcomeTask = this.getTask?.(taskId) ?? entry.task;
        const outcomeAgent = outcomeTask ? resolveAgentForTask(this.config, outcomeTask) : null;
        deliverHandoffOutcome(this.config, taskId, deferred, this, outcomeAgent);
        // No engineer remains to read the blocking message. Resume after this
        // turn's cleanup, with a durable cap to prevent a handoff loop.
        if (outcomeTask && !this.isPaused(taskId) && !this.entries.has(taskId)) {
          try {
            const current = parseTask({
              content: readFileSync(outcomeTask.absPath, "utf8"),
              absPath: outcomeTask.absPath,
              root: this.config.root,
              defaultStatus: this.config.defaultStatus,
              defaultAssignee: this.config.defaultAssignee,
            });
            const rawAttempts = current.extra?.deferred_handoff_resume_count;
            const attempts =
              typeof rawAttempts === "number" && Number.isFinite(rawAttempts) ? rawAttempts : 0;
            if (attempts < MAX_DEFERRED_HANDOFF_RESUMES) {
              current.extra = { ...current.extra, deferred_handoff_resume_count: attempts + 1 };
              writeFileSync(outcomeTask.absPath, serializeTask(current));
              commitTaskFile(
                this.config.root,
                outcomeTask.absPath,
                `docs(${taskId}): record deferred-handoff resume`,
              );
              const reason = "↻ resuming engineer to read queued message";
              this.recordTaskActivity(taskId, reason);
              this.appendLine(taskId, "sys", reason);
              queueMicrotask(() => {
                if (!this.entries.has(taskId) && !this.queuedIds.has(taskId)) {
                  this.deliverQueuedMessages(taskId);
                }
              });
            }
          } catch (err) {
            this.logger?.agent(
              taskId,
              "warn",
              `Could not schedule deferred-handoff resume: ${(err as Error).message}`,
            );
          }
        }
      }
    }
    if (
      (!deferredHandoffRecorded && interruptedForQueue) ||
      (!deferredHandoffRecorded &&
        !wasReview &&
        !entry.handoffRequested &&
        !entry.intentionalStop &&
        !this.isPaused(taskId) &&
        !crashRecoveryWillResume)
    ) {
      queueMicrotask(() => this.deliverQueuedMessages(taskId));
    }
    const logStem = entry.runId ?? taskId;
    const logPath = join(this.cacheDir, "agent-logs", `${logStem}.out.log`);
    let exitCause: string | undefined;
    if (!exitedCleanly && session) {
      const line = (session.providerFailureDetail ?? this.lastFailureLine(session)).trim();
      exitCause =
        line.slice(0, 240) ||
        (exitCode != null && exitCode !== 0 ? `agent exited with code ${exitCode}` : undefined);
    } else if (exitCode != null && exitCode !== 0) {
      exitCause = `agent exited with code ${exitCode}`;
    }
    this.emit({
      type: "agent.exited",
      id: taskId,
      at: now(),
      exitCode,
      cause: exitCause,
      logPath,
    });
    // A confirmed exit always clears any stall warning — silence is only
    // ambiguous while the process is still alive.
    if (session) this.emitStats(taskId);
    // Record session to database (best-effort). Review sessions are recorded by
    // ReviewManager's own completion handler instead, so they are skipped here
    // to avoid double-booking (0288).
    if (session && !wasReview) {
      this.recordSessionToDb(
        session.sessionId,
        session,
        taskId,
        exitedCleanly || interruptedForQueue,
      );
    }
    if (exitedCleanly && session?.cli) clearAttentionAgentFailure(session.cli);
    // #0507: last chance to see a `repoos mv <own id> review` that landed in
    // the same tick the process exited — checkStalls() polls on a timer, so
    // without this a handoff requested moments before the end of the turn
    // would be missed entirely.
    if (!handoffBlockedByQueue) {
      this.adoptHandoffRequestFile(taskId, entry);
    }
    // Resolve task from index if not in entry (important for resume turns).
    const taskForHandoff = entry.task ?? (this.getTask ? this.getTask(taskId) : null);
    // #0888: a clean engineer turn that never requested review leaves the task
    // silently `active` with nothing running. Record that durably in Activity so
    // TaskWatchdog can tell a clean exit (resume it) from a crash (crash
    // recovery, #0869) even after a server reload. Deferred handoffs and queued
    // messages are excluded from finalization above but still land here: the
    // turn did end without a handoff.
    if (
      (exitedCleanly || interruptedForQueue) &&
      !wasReview &&
      !entry.intentionalStop &&
      !this.isPaused(taskId) &&
      !entry.handoffRequested &&
      taskForHandoff?.status === "active" &&
      !taskForHandoff.isArchived
    ) {
      // #0715: this line is the only thing a human (and the watchdog) sees for
      // a turn that ended without a handoff. Recording just "it exited cleanly"
      // hid a non-empty stderr and the assistant's final words, which are
      // exactly what distinguishes "slow, still working" from "gave up/looped".
      const reason = interruptedForQueue
        ? `ended to deliver a queued message (exit code ${exitCode ?? "unknown"})`
        : `exited with code ${exitCode ?? "unknown"}`;
      const assistant = this.lastAssistantText(session);
      const stderr = this.stderrTail(taskId, entry, wasReview, session);
      // Build the stderr segment on its own: a Copilot Auto-tier rejection arrives
      // as raw CLI text, so say what it means. Enriching before composing (not
      // patching the joined string) keeps "last assistant" text that happens to
      // quote "stderr: " intact.
      const stderrText = stderr ? oneLineTail(stderr, 320) : "";
      const stderrSegment = stderrText
        ? enrichAgentFailureDetail(stderrText, session?.cli)
        : "(empty)";
      const detail = [
        "engineer turn ended without a handoff: the turn exited cleanly and did not request review",
        `reason: ${reason}`,
        `last assistant: ${oneLineTail(assistant ?? "no assistant message", 240)}`,
        `stderr: ${stderrSegment}`,
      ].join(" · ");
      this.recordTaskActivity(taskId, detail);
    }
    // Any non-clean exit that isn't a deliberate stop means the task is about
    // to sit silently in its current status with nothing left running — flag it
    // the moment the process ends rather than waiting for TaskWatchdog's
    // staleness poll, which wouldn't even catch a fast crash-on-exit (an
    // expired CLI auth session, say): the process isn't stalled, it's just
    // done. Three things are NOT failures and must stay silent (#0507): a
    // deliberate human pause, a stop the server or a human asked for (the task
    // left `active`, Stop work, an interrupted chat), and a handoff-requested
    // turn — which finalizes below instead.
    const abortKind = entry.abortKind;
    const degenerateRetry = entry.degenerateRetry;
    const outputForLimit = this.agentOutputForUsageLimit(taskId, entry, wasReview, session);
    const usageLimitHit = findProviderUsageLimitInAgentOutput(
      outputForLimit,
      session?.providerFailureDetail,
      entry.degenerateDetail,
      this.rawLastFailureLine(session),
    );
    if (
      !interruptedForQueue &&
      !this.isPaused(taskId) &&
      !entry.intentionalStop &&
      !entry.handoffRequested &&
      taskForHandoff
    ) {
      if (abortKind === "degenerate-retry" && degenerateRetry) {
        const { task, agent, branch, cwd } = degenerateRetry;
        // A fresh session, never a resume: the poisoned conversation replays
        // the same loop when resumed (#0717, #0679).
        queueMicrotask(() => {
          void this.start(task, branch, agent, {
            cwd,
            freshSession: true,
            fromCrashRecovery: true,
          });
        });
      } else if (abortKind === "provider-failure") {
        this.escalateFailedExit(
          taskId,
          taskForHandoff,
          session,
          session?.providerFailureDetail,
          "provider-failure",
        );
      } else if (abortKind === "degenerate-output") {
        this.escalateFailedExit(
          taskId,
          taskForHandoff,
          session,
          entry.degenerateDetail ?? "Degenerate output loop detected after one automatic retry.",
          "degenerate-output",
        );
      } else if (!exitedCleanly) {
        const limitDetail = usageLimitHit?.reason;
        this.escalateFailedExit(taskId, taskForHandoff, session, limitDetail);
      }
    }
    // #0869: a crash is not a handoff. Keep the task active, remember that this
    // turn never emitted its own handoff signal (so a status write from it is
    // not honored), and ask the server to resume — or fail over once the
    // bounded crash threshold is reached. A deliberate stop, a paused task, a
    // review turn, and a turn that requested its own handoff are excluded.
    const crashKind = usageLimitHit
      ? "usage-limit"
      : abortKind === "provider-failure"
        ? "provider-failure"
        : abortKind === "degenerate-output"
          ? "degenerate-output"
          : "dev-error";
    const crashReason =
      usageLimitHit?.reason ??
      (abortKind === "provider-failure"
        ? session?.providerFailureDetail
        : abortKind === "degenerate-output"
          ? entry.degenerateDetail
          : undefined) ??
      this.rawLastFailureLine(session);
    if (
      !wasReview &&
      !exitedCleanly &&
      !interruptedForQueue &&
      !entry.handoffRequested &&
      !entry.intentionalStop &&
      !this.isPaused(taskId) &&
      !!taskForHandoff
    ) {
      this.crashedNoHandoff.add(taskId);
      if (this.onEngineerCrash && abortKind !== "degenerate-retry") {
        queueMicrotask(() => {
          this.onEngineerCrash?.(taskId, {
            ...(session?.cli ? { cli: session.cli } : {}),
            ...(session?.model ? { model: session.model } : {}),
            kind: crashKind,
            reason: crashReason,
            ...(outputForLimit ? { outputForLimit } : {}),
          });
        });
      }
    }
    // A clean engineer turn made progress: forget the crash window and any
    // automatic failover marker, so a later crash series can recover again.
    if (exitedCleanly && !wasReview && taskForHandoff?.status === "active") {
      this.clearCrashNeedsInputOnProgress(taskForHandoff);
      this.crashedNoHandoff.delete(taskId);
      if (this.onEngineerProgress) queueMicrotask(() => this.onEngineerProgress?.(taskId));
    }
    if (entry.handoffRequested && !this.hasBlockingQueuedMessages(taskId)) {
      // Any automatic nudge that queued during this turn is now stale: the
      // engineer is handing off, so drop it instead of delivering it and
      // starting a pointless resumed turn after review.
      this.dropAutomaticQueuedMessages(taskId);
      if (taskForHandoff && entry.branch && entry.workdir) {
        // Server is alive — finalize now for both clean and unclean exits (#0505).
        // Persist-at-signal time still covers a server crash mid-turn (#0235).
        const request: AgentHandoffRequest = {
          taskId,
          runId: entry.runId,
          branch: entry.branch,
          workdir: entry.workdir,
          ...(session?.sessionId ? { sessionId: session.sessionId } : {}),
        };
        this.authorizedHandoffs.set(request.runId, request);
        this.handoffsInFlight.add(taskId);
        const uncleanHandoffExit = !exitedCleanly;
        void Promise.resolve(this.onHandoff?.(request))
          .catch((err) => {
            this.appendLine(
              taskId,
              "sys",
              `✗ server-side handoff failed: ${(err as Error).message}`,
            );
          })
          .finally(() => {
            this.handoffsInFlight.delete(taskId);
            if (uncleanHandoffExit && !this.isPaused(taskId) && this.hasPendingHandoff(taskId)) {
              this.escalateHandoffExitWithoutFinalization(
                taskId,
                taskForHandoff,
                exitCode,
                session,
              );
            }
          });
      } else if (!taskForHandoff) {
        this.appendLine(
          taskId,
          "sys",
          "✗ handoff was not started because the task could not be resolved",
        );
        this.clearPendingHandoff(taskId);
        this.persistHandoffFailure(taskId, undefined, "task could not be resolved");
      } else {
        this.appendLine(
          taskId,
          "sys",
          "✗ handoff was not started because branch or workdir was missing",
        );
        this.clearPendingHandoff(taskId);
        this.persistHandoffFailure(taskId, taskForHandoff, "branch or workdir missing");
        if (!exitedCleanly && !this.isPaused(taskId) && !entry.intentionalStop) {
          this.escalateHandoffExitWithoutFinalization(taskId, taskForHandoff, exitCode, session);
        }
      }
    }
    // A preview request is honored only after a clean turn (#0121): the runner
    // mints a capability bound to that run's task/branch/worktree and hands the
    // request to the server, which owns preview process and network lifecycle.
    if (
      entry.previewRequested &&
      exitedCleanly &&
      taskForHandoff &&
      entry.branch &&
      entry.workdir
    ) {
      const request: AgentPreviewRequest = {
        taskId,
        runId: entry.runId,
        branch: entry.branch,
        workdir: entry.workdir,
        ...(session?.sessionId ? { sessionId: session.sessionId } : {}),
      };
      this.authorizedPreviews.set(request.runId, request);
      void Promise.resolve(this.onPreviewRequest?.(request)).catch((err) => {
        this.appendLine(taskId, "sys", `✗ managed preview failed: ${(err as Error).message}`);
      });
    } else if (entry.previewRequested && !exitedCleanly) {
      this.appendLine(
        taskId,
        "sys",
        "✗ managed preview was not started because the agent turn was interrupted",
      );
    }
    // Defense-in-depth (0077): a turn that ended with the worktree copy at
    // `review`/`needs_input` while the main copy is still `active` means the
    // fail-safe checklist's main-copy sync silently failed (the #0068 shape).
    // Patch the main copy to match so the live board cannot drift silently.
    this.healBoardDivergence(taskId, entry, session);
    if (groupLeader) {
      // Kill the turn's process group AND anything that escaped it by calling
      // setsid/setpgid or by being reparented to PID 1 (#1134). Tracking is by
      // PID tree, worktree cwd and the run marker — never by process name.
      const reaped = await reapAgentTurnProcessTree({
        repoRoot: this.config.root,
        leaderPid: groupLeader,
        workdir: entry.workdir,
        marker: entry.runId ? turnMarker(this.config.root, taskId, entry.runId) : null,
        taskId,
        // A cwd match must have started during this turn: a human dev server
        // that predates it in the same worktree is not this turn's child.
        maxCwdAgeMs:
          Math.max(0, Date.now() - (Date.parse(entry.startedAt) || Date.now())) + 120_000,
        graceMs: 750,
      });
      const leaked = reaped.survivors;
      const escaped = reaped.processes.filter(
        (process) => process.pid !== groupLeader && process.matchedBy !== "turn-tree",
      );
      if (leaked.length > 0) {
        const message =
          `⚠ After this turn ended, ${leaked.length} process(es) escaped its process group ` +
          `(PIDs: ${leaked.join(", ")}). They may need manual cleanup.`;
        if (session) this.recordEntry(taskId, session, "sys", { type: "sys", d: message });
        else this.appendLine(taskId, "sys", message);
      } else if (escaped.length > 0) {
        const message =
          `Stopped ${escaped.length} process(es) this turn spawned outside its process group ` +
          `(PIDs: ${escaped.map((process) => process.pid).join(", ")}).`;
        if (session) this.recordEntry(taskId, session, "sys", { type: "sys", d: message });
        else this.appendLine(taskId, "sys", message);
      }
    }
    removeAgentRunTmpdir(this.config.root, this.config.cacheDir ?? ".repoos", entry.runId);
    // Self-heal may have appended a final system line, so persist only after it.
    this.persist(taskId);
    if (this.pendingCompletion.delete(taskId)) this.finishCompletion(taskId);
    // A review turn completed. Fire the hook so the owning ReviewManager can
    // finalize (write the report, log "review completed", auto-bounce) from the
    // durable session — including for an entry re-attached after a reload whose
    // completion is only observed here (0288).
    if (wasReview) {
      try {
        await this.onReviewDone?.(taskId, exitedCleanly, entry.reviewKind);
      } catch (err) {
        this.logger?.agent(
          taskId,
          "error",
          `Review completion handler failed: ${(err as Error).message}`,
        );
      }
    }
    // #0540: keep a small finished tail for `/agents`. Dedup so a task that
    // runs again shows only its latest exit, and cap the list so a busy board
    // cannot grow it without bound.
    const finished: FinishedAgentInfo = { id: taskId, at: now(), clean: exitedCleanly };
    const prior = this.recentFinished.findIndex((f) => f.id === taskId);
    if (prior !== -1) this.recentFinished.splice(prior, 1);
    this.recentFinished.unshift(finished);
    if (this.recentFinished.length > 20) this.recentFinished.length = 20;
  }

  /**
   * Recent turn exits, newest first (#0540). Ids currently running are filtered
   * out so a task that just restarted reads as running, not finished.
   */
  recentlyFinished(limit = 5): FinishedAgentInfo[] {
    return this.recentFinished.filter((f) => !this.entries.has(f.id)).slice(0, limit);
  }

  /**
   * Post-run session-id and usage capture for Crush. `crush run` prints no
   * session id, so on the first turn the id is the one present in a fresh
   * `crush session list --json` but absent from the pre-spawn baseline captured
   * on the entry. Later turns reuse that id (`--session`), so only the usage is
   * refreshed. `crush session show <id> --json` supplies the session's
   * cumulative tokens and cost (USD) for the Tokens tab. Best-effort and
   * fail-soft: any failure leaves the fields untouched so the next turn simply
   * starts a fresh Crush session.
   */
  private async captureCrushSession(
    session: Session,
    cwd: string,
    before: readonly string[] | undefined,
  ): Promise<void> {
    let id = session.sessionId;
    if (!id) {
      if (!before) return;
      const afterRaw = await readCrushSessionListRaw(cwd);
      if (!afterRaw) return;
      const picked = pickNewCrushSessionId(before, parseCrushSessionList(afterRaw));
      if (!picked) return;
      id = picked;
      session.sessionId = id;
    }
    const usage = await readCrushSessionUsage(id, cwd);
    if (!usage) return;
    if (usage.inputTokens !== undefined) session.inputTokens = usage.inputTokens;
    if (usage.outputTokens !== undefined) session.outputTokens = usage.outputTokens;
    if (usage.totalTokens !== undefined) session.tokens = usage.totalTokens;
    if (usage.costUsd !== undefined) session.costUsd = usage.costUsd;
  }

  /**
   * Post-run session-id capture for Kiro CLI (#0148). Kiro does not print its
   * session id during the run; after the process exits we query the CLI's local
   * session list for the cwd and take the most-recently-updated entry — that is
   * the turn that just finished. Best-effort and fail-soft: any failure leaves
   * sessionId undefined so the next turn falls back to `-r` (most-recent resume).
   */
  private captureKiroSessionId(taskId: string, session: Session, cwd: string): Promise<void> {
    return new Promise((resolve) => {
      let proc: ChildProcess;
      const listTmp = prepareAgentRunTmpdir(
        this.config.root,
        this.config.cacheDir ?? ".repoos",
        `kiro-list-${randomUUID()}`,
      );
      let listEnv = { ...process.env };
      const listBinary = resolveAgentBinary("kiro-cli", listEnv, cwd);
      if (listBinary) listEnv = agentBinaryEnv(listBinary, listEnv);
      applyAgentRunTmpEnv(listEnv, listTmp.dir);
      const cleanupListTmp = (): void => listTmp.cleanup();
      try {
        proc = spawn(listBinary ?? "kiro-cli", ["chat", "--list-sessions", "--format", "json"], {
          cwd,
          stdio: ["ignore", "pipe", "pipe"],
          env: listEnv,
        });
      } catch {
        cleanupListTmp();
        resolve();
        return;
      }
      let out = "";
      const timer = setTimeout(() => {
        try {
          proc.kill("SIGKILL");
        } catch {
          /* already gone */
        }
        cleanupListTmp();
        resolve();
      }, 5000);
      proc.stdout?.on("data", (c: Buffer) => {
        out += c.toString("utf8");
      });
      proc.on("error", () => {
        clearTimeout(timer);
        cleanupListTmp();
        resolve();
      });
      proc.on("close", () => {
        clearTimeout(timer);
        cleanupListTmp();
        try {
          const rows = JSON.parse(out) as Array<{
            cwd?: string;
            sessions?: Array<{ sessionId?: string }>;
          }>;
          const sessionId = rows[0]?.sessions?.[0]?.sessionId;
          if (typeof sessionId === "string" && sessionId) {
            session.sessionId = sessionId;
            this.schedulePersist(taskId);
          }
        } catch {
          /* malformed JSON — leave sessionId undefined */
        }
        resolve();
      });
    });
  }

  /**
   * Snapshot a session's cumulative usage into `usageBaseline` right before a
   * new CLI process is spawned for it (`start()` / `send()`), so an
   * authoritative or running-total figure from THAT process — which starts
   * counting at zero — is added onto prior processes' totals in `applyUsage`
   * instead of replacing them.
   */
  private captureUsageBaseline(session: Session): void {
    session.usageBaseline = {
      inputTokens: session.inputTokens ?? 0,
      outputTokens: session.outputTokens ?? 0,
      tokens: session.tokens ?? 0,
      costUsd: session.costUsd ?? 0,
      cacheReadTokens: session.cacheReadTokens ?? 0,
      cacheCreationTokens: session.cacheCreationTokens ?? 0,
    };
  }

  private emptySession(): Session {
    const session: Session = {
      lines: [],
      pending: "",
      bytes: 0,
      engine: "plain",
      accumulatedMs: 0,
      createdAt: now(),
      stalledEmitted: false,
      silentAwakeMs: 0,
      lastStallTickMs: Date.now(),
      degenerate: new DegenerateOutputTracker(),
      degenerateRetried: false,
    };
    return session;
  }

  private sessionFile(taskId: string): string | null {
    // IDs can name both tasks and durable non-task conversations such as
    // `pm-task-v2:0209::alice@example.com` (per-user PM chat, 0248). Keep the
    // input strictly filename-safe, then escape the cross-platform-invalid
    // separators before constructing the path.
    if (!/^[A-Za-z0-9._:@-]+$/.test(taskId) || taskId === "." || taskId === "..") return null;
    return join(this.sessionsDir, `${taskId.replaceAll(":", "%3A").replaceAll("@", "%40")}.json`);
  }

  /** Read and validate one versioned file. Corruption/version drift fails soft. */
  private readPersisted(taskId: string): PersistedSession | null {
    const file = this.sessionFile(taskId);
    if (!file || !existsSync(file)) return null;
    try {
      const value = JSON.parse(readFileSync(file, "utf8")) as Partial<PersistedSession>;
      if (
        value.version !== SESSION_FILE_VERSION ||
        !Array.isArray(value.lines) ||
        !value.lines.every((line) => typeof line === "object" && line !== null) ||
        ![
          "opencode",
          "claude",
          "copilot",
          "qwen",
          "codex",
          "kiro",
          "cursor",
          "antigravity",
          "crush",
          "pi",
          "muse",
          "plain",
        ].includes(value.engine as string) ||
        typeof value.updatedAt !== "string" ||
        (value.sessionId !== undefined && typeof value.sessionId !== "string") ||
        (value.workdir !== undefined && typeof value.workdir !== "string") ||
        (value.completedAt !== undefined && typeof value.completedAt !== "string") ||
        (value.agent !== undefined && typeof value.agent !== "string") ||
        (value.model !== undefined && typeof value.model !== "string")
      )
        return null;
      return value as PersistedSession;
    } catch {
      return null;
    }
  }

  private loadSession(taskId: string): Session | null {
    const saved = this.readPersisted(taskId);
    if (!saved) return null;
    const session: Session = {
      lines: [...saved.lines],
      pending: "",
      bytes: saved.lines.reduce((sum, line) => sum + entryBytes(line), 0),
      engine: saved.engine,
      sessionId: saved.sessionId,
      workdir: saved.workdir,
      createdAt: saved.createdAt,
      agent: saved.agent,
      model: saved.model,
      ...(saved.cli ? { cli: saved.cli } : {}),
      accumulatedMs: 0,
      stalledEmitted: false,
      silentAwakeMs: 0,
      lastStallTickMs: Date.now(),
      degenerate: new DegenerateOutputTracker(),
      degenerateRetried: false,
    };
    while (session.bytes > OUTPUT_CAP_BYTES) {
      const dropped = session.lines.shift();
      if (!dropped) break;
      session.bytes -= entryBytes(dropped);
    }
    return session;
  }

  /** Boot only hot lifecycle states; completed transcripts remain cold. */
  private loadHotSessions(): void {
    try {
      const hot = new Set(
        buildIndex(this.config, { skipGit: true })
          .tasks.filter((task) => task.status === "active" || task.status === "review")
          .map((task) => task.id),
      );
      for (const taskId of hot) {
        const session = this.loadSession(taskId);
        if (session) this.sessions.set(taskId, session);
      }
    } catch {
      // A bad task or unreadable cache must never prevent `repoos serve` boot.
    }
  }

  private schedulePersist(taskId: string): void {
    const existing = this.writeTimers.get(taskId);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => this.persist(taskId), this.writeDelayMs);
    timer.unref?.();
    this.writeTimers.set(taskId, timer);
  }

  /** Atomic temp-file + rename write; persistence remains best-effort. */
  private persist(taskId: string, completedAt?: string): void {
    const timer = this.writeTimers.get(taskId);
    if (timer) clearTimeout(timer);
    this.writeTimers.delete(taskId);
    const session = this.sessions.get(taskId);
    const file = this.sessionFile(taskId);
    if (!session || !file) return;
    try {
      mkdirSync(dirname(file), { recursive: true });
      const payload: PersistedSession = {
        version: SESSION_FILE_VERSION,
        lines: session.lines,
        sessionId: session.sessionId,
        engine: session.engine,
        workdir: session.workdir,
        createdAt: session.createdAt,
        agent: session.agent,
        model: session.model,
        ...(session.cli ? { cli: session.cli } : {}),
        completedAt,
        updatedAt: this.clock().toISOString(),
      };
      const temp = `${file}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
      try {
        writeFileSync(temp, JSON.stringify(payload, null, 2), "utf8");
        renameSync(temp, file);
      } finally {
        if (existsSync(temp)) unlinkSync(temp);
      }
    } catch {
      // Session history is useful but must never take down the server/agent.
    }
  }

  private finishCompletion(taskId: string): void {
    const hot = this.sessions.get(taskId);
    const saved = hot ? null : this.readPersisted(taskId);
    const session = hot ?? (saved?.completedAt ? null : this.loadSession(taskId));
    if (session) {
      this.sessions.set(taskId, session);
      this.persist(taskId, this.clock().toISOString());
    }
    this.sessions.delete(taskId);
    this.pendingCompletion.delete(taskId);
    this.pruneSessions();
  }

  /** Remove completed files older than the age bound or beyond the count cap. */
  private pruneSessions(): void {
    let completed: { file: string; at: number }[] = [];
    try {
      completed = readdirSync(this.sessionsDir)
        .filter((name) => name.endsWith(".json"))
        .flatMap((name) => {
          const taskId = name.slice(0, -5);
          const saved = this.readPersisted(taskId);
          if (!saved?.completedAt) return [];
          const at = Date.parse(saved.completedAt);
          return Number.isFinite(at) ? [{ file: join(this.sessionsDir, name), at }] : [];
        })
        .sort((a, b) => b.at - a.at);
    } catch {
      return;
    }
    const cutoff = this.clock().getTime() - this.retentionDays * 24 * 60 * 60 * 1000;
    for (let i = 0; i < completed.length; i++) {
      if (completed[i].at >= cutoff && i < this.retentionCount) continue;
      try {
        // Re-check it is still a regular file before deletion.
        if (statSync(completed[i].file).isFile()) unlinkSync(completed[i].file);
      } catch {
        /* pruning is best-effort */
      }
    }
  }

  /**
   * True when two absolute paths denote the same directory (realpath-normalized
   * when possible, so macOS /var vs /private/var aliases compare equal).
   */
  private samePath(a: string, b: string): boolean {
    try {
      return realpathSync(a) === realpathSync(b);
    } catch {
      return resolve(a) === resolve(b);
    }
  }

  /**
   * Persist a handoff failure reason to the task file's Activity log.
   * Called when a handoff signal is expected but not detected, the process
   * exits uncleanly before handoff can be finalized, or (from handoff.ts)
   * server-side finalization itself fails. This persists the reason so it
   * survives server reloads and lets the task watchdog classify the failure
   * correctly instead of falling back to its generic guess (unlike
   * in-memory transcript entries, which the watchdog cannot see).
   */
  persistHandoffFailure(taskId: string, task: Task | undefined, reason: string): void {
    if (!task) return;
    try {
      const current = parseTask({
        content: readFileSync(task.absPath, "utf8"),
        absPath: task.absPath,
        root: this.config.root,
        defaultStatus: this.config.defaultStatus,
        defaultAssignee: this.config.defaultAssignee,
      });
      recordChange(current, `handoff failed · ${reason}`);
      writeFileSync(task.absPath, serializeTask(current));
      commitTaskFile(this.config.root, task.absPath, `docs(${current.id}): record handoff failure`);
    } catch (err) {
      // Fail-soft: if we can't persist, just log — don't crash the runner
      console.error(
        `[repoos] failed to persist handoff failure for #${taskId}: ${(err as Error).message}`,
      );
    }
  }

  /**
   * Best-effort one-line summary of why a turn failed. Prefers the last
   * non-empty stderr line (where CLI-level failures like an expired OAuth
   * session land), then the last `sys` line that ACTUALLY DESCRIBES A FAILURE
   * (see `sysLineDescribesFailure`), then a generic fallback.
   */
  /** Unformatted last stderr/sys failure line — for crash recovery and quota scans. */
  private rawLastFailureLine(session: Session | undefined): string {
    if (session?.permissionDenial) {
      return `permission problem, not a code failure: ${session.permissionDenial}`;
    }
    if (session) {
      for (let i = session.lines.length - 1; i >= 0; i--) {
        const line = session.lines[i];
        if ("s" in line && line.s === "err" && line.d.trim()) return line.d.trim();
      }
      for (let i = session.lines.length - 1; i >= 0; i--) {
        const line = session.lines[i];
        const text =
          "type" in line && line.type === "sys"
            ? line.d
            : "s" in line && line.s === "sys"
              ? line.d
              : undefined;
        if (text?.trim() && sysLineDescribesFailure(text)) return text.trim();
      }
    }
    return "the agent process exited with an error — open the task to see the full output";
  }

  private lastFailureLine(session: Session | undefined): string {
    const wrap = (text: string) =>
      formatAgentFailure(enrichAgentFailureDetail(text, session?.cli), session?.cli);
    return wrap(this.rawLastFailureLine(session));
  }

  private agentOutputForUsageLimit(
    taskId: string,
    entry: Entry,
    wasReview: boolean,
    session: Session | undefined,
  ): string {
    const parts: string[] = [];
    const stderr =
      this.readDurableAgentLog(taskId, entry, wasReview, "err") ??
      this.sessionTranscriptErr(session);
    if (stderr) parts.push(stderr);
    const stdout = this.stdoutTail(taskId, entry, wasReview, session);
    if (stdout) parts.push(stdout);
    if (session) {
      for (const line of session.lines) {
        if ("s" in line && line.s === "out" && typeof line.d === "string" && line.d.trim()) {
          parts.push(line.d.trim());
        }
      }
    }
    return parts.join("\n");
  }

  /** Last assistant prose in the transcript, for a clean-exit explanation. */
  private lastAssistantText(session: Session | undefined): string | undefined {
    if (!session) return undefined;
    for (let i = session.lines.length - 1; i >= 0; i--) {
      const line = session.lines[i];
      if ("type" in line && line.type === "text" && line.text.trim()) return line.text.trim();
    }
    return undefined;
  }

  /**
   * Tail of the durable stderr log for the turn that just ended. Engineers keep
   * a stable `taskId.err.log`; a review uses `taskId.runId.err.log`. Falls back
   * to replayed `err` transcript lines when the file is missing (adopted turns
   * after a reload may not have a file this process wrote).
   */
  /** Full stderr transcript replay when durable logs are missing (#1354 review). */
  private sessionTranscriptErr(session: Session | undefined): string | undefined {
    if (!session) return undefined;
    const lines: string[] = [];
    for (const line of session.lines) {
      if ("s" in line && line.s === "err" && line.d.trim()) lines.push(line.d.trim());
    }
    return lines.length ? lines.join("\n") : undefined;
  }

  private readDurableAgentLog(
    taskId: string,
    entry: Entry,
    wasReview: boolean,
    stream: "err" | "out",
  ): string | undefined {
    const stems = wasReview
      ? [`${taskId}.${entry.runId}`, taskId]
      : [taskId, `${taskId}.${entry.runId}`];
    for (const stem of stems) {
      try {
        const raw = stripAnsi(
          readFileSync(join(this.logDir, `${stem}.${stream}.log`), "utf8"),
        ).trim();
        if (raw) return raw;
      } catch {
        /* no durable file for this turn */
      }
    }
    return undefined;
  }

  private stderrTail(
    taskId: string,
    entry: Entry,
    wasReview: boolean,
    session: Session | undefined,
  ): string | undefined {
    const file = this.readDurableAgentLog(taskId, entry, wasReview, "err");
    if (file) return file;
    return this.sessionTranscriptErr(session);
  }

  private stdoutTail(
    taskId: string,
    entry: Entry,
    wasReview: boolean,
    session: Session | undefined,
  ): string | undefined {
    const file = this.readDurableAgentLog(taskId, entry, wasReview, "out");
    if (file) return file;
    if (!session) return undefined;
    const lines: string[] = [];
    for (let i = session.lines.length - 1; i >= 0 && lines.length < 16; i--) {
      const line = session.lines[i];
      if ("s" in line && line.s === "out" && typeof line.d === "string" && line.d.trim()) {
        lines.unshift(line.d.trim());
      }
    }
    return lines.length ? lines.join("\n") : undefined;
  }

  /** needs_input when a handoff was requested but never reached review (#0505). */
  private escalateHandoffExitWithoutFinalization(
    taskId: string,
    task: Task,
    exitCode: number | null,
    session: Session | undefined,
  ): void {
    const code = exitCode ?? "unknown";
    const detail =
      `agent exited with code ${code} after requesting handoff — Restart work or click Review. ` +
      `If the conversation is poisoned, reset it with \`repoos start ${task.id} --fresh\`.`;
    this.persistHandoffFailure(taskId, task, detail);
    this.escalateFailedExit(taskId, task, session, detail);
  }

  /**
   * Flag a task for human attention the instant its agent turn ends non-
   * cleanly (and isn't a deliberate pause or an in-flight handoff recovery —
   * see the call site in cleanup()). Mirrors TaskWatchdog's own
   * `needsInput` escalation, just fired immediately instead of waiting for
   * the next staleness poll. Never overwrites an existing needsInput note.
   *
   * Also bumps `dev_error_count` — unlike the needsInput note, this always
   * increments, even on a repeat error before a human clears the flag,
   * because it counts real dev attempts, not distinct escalations (#0271
   * follow-up: confirmed live on #0291 — an engineer session that errors out
   * before ever reaching a review pass left `review_passes` at 0, so the
   * board's `D# · R#` badge showed nothing for a task that genuinely had one
   * failed dev round. TaskDrawer.vue's `taskRounds` folds this count into
   * `dev` so D can exceed R when a round errored without being reviewed.)
   */
  private escalateFailedExit(
    taskId: string,
    task: Task,
    session: Session | undefined,
    detailOverride?: string,
    needsInputReason = "dev-error",
  ): void {
    try {
      const current = parseTask({
        content: readFileSync(task.absPath, "utf8"),
        absPath: task.absPath,
        root: this.config.root,
        defaultStatus: this.config.defaultStatus,
        defaultAssignee: this.config.defaultAssignee,
      });
      if (current.status === "done" || current.isArchived) return;
      const errCount = current.extra?.dev_error_count;
      current.extra = {
        ...current.extra,
        dev_error_count:
          (typeof errCount === "number" && Number.isFinite(errCount) ? errCount : 0) + 1,
      };
      const engine = session?.engine && session.engine !== "plain" ? ` (${session.engine})` : "";
      let detail =
        detailOverride != null
          ? formatAgentFailure(enrichAgentFailureDetail(detailOverride, session?.cli), session?.cli)
          : this.hasPendingHandoff(taskId) || handoffFinalizationWasInterrupted(session)
            ? HANDOFF_FINALIZATION_INTERRUPTED_DETAIL
            : this.lastFailureLine(session);
      let reason = needsInputReason;
      if (session?.cli) notifyAttentionAgentFailure(session.cli, detail);
      if (reason === "dev-error" && isProviderFailureReason(detail)) {
        reason = "provider-failure";
      }
      if (current.needsInput) {
        // A repeat error before the human cleared the flag — still refresh
        // the detail so the banner shows the LATEST failure, not whichever
        // one happened to trip needsInput first.
        if (current.needsInputReason === reason || current.needsInputReason === "dev-error") {
          current.needsInputDetail = detail;
          current.needsInputReason = reason;
          writeFileSync(task.absPath, serializeTask(current));
          // The latest failure may differ from the one the existing tl;dr
          // describes — the pass dedupes on the (reason, detail) fingerprint.
          this.onDiagnosableFailure?.(taskId, reason);
          return;
        }
        writeFileSync(task.absPath, serializeTask(current));
        return;
      }
      current.needsInput = true;
      current.needsInputReason = reason;
      current.needsInputDetail = detail;
      recordChange(current, `agent exited with an error${engine} · ${detail}`);
      writeFileSync(task.absPath, serializeTask(current));
      this.onDiagnosableFailure?.(taskId, reason);
    } catch (err) {
      console.error(
        `[repoos] failed to escalate failed exit for #${taskId}: ${(err as Error).message}`,
      );
    }
  }

  /**
   * Self-heal the #0068 divergence. Narrowly scoped: ONLY the shape where the
   * main checkout's copy of the task is still `active` but the agent's
   * worktree copy shows `review` or `needs_input` backed by a real commit.
   * Any other state (task moved by a human, uncommitted worktree edit, no
   * separate worktree) is left untouched — this is not a general bidirectional
   * sync. The correction is surfaced (server log + a task.corrected event +
   * a transcript sys line) because it means the checklist itself failed.
   */
  private healBoardDivergence(taskId: string, entry: Entry, session?: Session): void {
    if (entry.skipBoardDivergence) return;
    const task = entry.task ?? (this.getTask ? this.getTask(taskId) : null);
    if (!task || !entry.workdir) return;
    const worktreeCopy = join(entry.workdir, task.path);
    if (this.samePath(task.absPath, worktreeCopy)) return; // same file — no divergence possible
    if (!existsSync(task.absPath) || !existsSync(worktreeCopy)) return;

    const parse = (absPath: string): Task | null => {
      try {
        return parseTask({
          content: readFileSync(absPath, "utf8"),
          absPath,
          root: this.config.root,
          defaultStatus: this.config.defaultStatus,
          defaultAssignee: this.config.defaultAssignee,
        });
      } catch {
        return null;
      }
    };

    const main = parse(task.absPath);
    const wt = parse(worktreeCopy);
    if (!main || !wt) return;
    // Only the active-but-worktree-shows-review/needs_input divergence.
    if (main.status !== "active") return;
    const wantsReview = wt.status === "review";
    const wantsInput = wt.needsInput;
    if (!wantsReview && !wantsInput) return;
    // The worktree state must be backed by a commit, not a stray mid-edit.
    if (!fileCommittedClean(entry.workdir, task.path)) return;

    const patch: TaskPatch = {};
    if (wantsReview) patch.status = "review";
    if (wantsInput) {
      patch.needsInput = true;
      patch.needsInputReason = wt.needsInputReason;
    }
    try {
      patchTaskFile(this.config, task.absPath, patch);
    } catch (err) {
      console.error(`[repoos] self-heal failed for #${taskId}: ${(err as Error).message}`);
      return;
    }
    const note =
      `agent turn ended with the main copy still ${main.status} while the worktree copy was ` +
      `committed to ${wantsReview ? "review" : "needs_input"} — main copy patched to match`;
    if (session) this.appendLine(taskId, "sys", `⚠ board self-healed: ${note}`);
    this.emit({ type: "task.corrected", id: taskId, path: task.path, note, at: now() });
    console.error(`[repoos] self-healed task #${taskId} — ${note}`);
  }
}
