/**
 * The review agent (0101): an automatic, read-only assessment of a task's
 * implementation, produced the moment the task lands in `review` and read by
 * the human who signs it off.
 *
 * It SUPPORTS sign-off, it never replaces it. The report is advisory: the
 * agent inspects the branch's diff in the task's own worktree, the server then
 * writes a short markdown report to `work/reports/<id>/review-<pass>.md` (a
 * committed, tracked copy) plus a local cache mirror for the UI, and stops. It
 * never edits the repo, never merges, and never moves the task to `done` — that
 * transition stays exactly where it was, behind the human's "Move to done".
 *
 * Three layers keep it that way:
 *   1. the mission spells out the read-only boundary;
 *   2. the child is spawned through the runner's review path, which injects no
 *      `REPOOS_API_URL`/`REPOOS_TASK_ID`, so the agent has no pointer at the
 *      control plane's `/done` endpoint;
 *   3. `enforceStillInReview` reverts the task file if it comes back `done`
 *      anyway, and says so loudly (the same shape as the 0077 self-heal).
 *
 * Reload durability (0288): the review run is spawned through `AgentRunner`
 * (a durable per-session log file + a PID in the durable registry), so when
 * the server self-reloads mid-review the NEW process's `adoptRunningAgents()`
 * re-attaches to the still-alive reviewer, replays its output, and on
 * completion fires `onReviewDone` — and THIS manager finalizes the report from
 * that hook instead of from a post-`runPrompt` continuation that would have
 * died with the old process.
 *
 * Zero runtime deps — node:fs / node:path only.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { enrichAgentFailureDetail } from "../core/copilot-auto-tier.js";
import type { Agent, AgentOutputEntry, RepoOSConfig, Task } from "../core/types.js";
import { parseDocument, serializeDocument } from "../core/frontmatter.js";
import { commitTaskFile, runGit } from "../core/git.js";
import { MAX_AUTO_REVIEW_ROUNDS, needsInputClearsOnSuccessfulReview } from "../core/needs-input.js";
import {
  EVIDENCE_GAP_ONLY_MARKER,
  MAX_EVIDENCE_GAP_REPAIR_ATTEMPTS,
  clearEvidenceGapRepairAttempts,
  evidenceGapSummary,
  incrementEvidenceGapRepairAttempts,
  isEvidenceGapOnlyReview,
  readEvidenceGapRepairAttempts,
  hasHeadlessRunnerEvidence,
} from "../core/review-evidence-gaps.js";
import { parseTask, recordChange, serializeTask, utcTimestamp } from "../core/task.js";
import { buildStoryContext } from "../core/story-context.js";
import {
  parseReviewVerdict as parseVerdictLabel,
  parseReviewRelevance,
  reviewVerdictSection,
  setReviewVerdictLine,
  verdictSummaryForNeedsInput,
} from "../core/review-verdict.js";
import {
  extractReviewReportSections,
  reviewReportIsEnvironmentOnly,
} from "../core/review-report-sections.js";
import type { LandableResult } from "../core/landable.js";
import { gatherLandable } from "./landable.js";
import { getGitWorker } from "./git-worker.js";
import type { LiveIndex, RepoEvent } from "./live-index.js";
import {
  deterministicSessionId,
  extractOneShotReportText,
  isModelOverridePinned,
  resolveReviewer,
  resolveReviewerForTask,
  usageCostSource,
  type AgentRunner,
  type PromptResult,
  type StartResult,
} from "./agents.js";
import { resolveRoutedAgent } from "./model-routing-wiring.js";
import { NEEDS_INPUT_DISMISSED_LINE_RE } from "./needs-input-dismiss.js";
import { UNDERSPECIFIED_NEEDS_INPUT_REASON } from "./task-underspecified-flag.js";
import { patchTaskFile } from "./write.js";
import { createLogger, type Logger } from "../core/logger.js";
import { getRepoOSDb, type RepoOSDb } from "../core/db.js";
import {
  allocateReviewPassNumber,
  findReviewPassFile,
  listReviewPasses,
  reviewPassActivitySummary,
  trackedReviewsDir,
} from "../core/review-passes.js";
import { persistTrackedReviewReport } from "./review-report-store.js";
import {
  readUiHandoffGateEvidence,
  effectiveHandoffTreeStatus,
  handoffTreeNote,
  taskUiVerificationMode,
  type UiVerificationMode,
} from "./ui-handoff-gate.js";
import { getCheckStore } from "../core/check-store.js";
import type { CommandCaptureEvidence } from "./shot-capture.js";
import { extractTaskProofCommands } from "../core/task-proof-commands.js";
import { isEvidenceRefreshActive } from "./evidence-refresh-lock.js";
import { resolvedUiVerification } from "../core/ui-verification-config.js";
import { applyMechanicalReviewVerification } from "../core/review-verification.js";
import { loadEngineeringReports } from "./engineering-reports.js";
import { isOwnReportPath } from "../core/report-paths.js";
import {
  gatherReviewVerification,
  gatherReviewVerificationWithoutWorktree,
} from "./review-verification-gather.js";
import {
  decideReviewAutomation,
  reviewTriggerNote,
  REVIEW_RUN_TRIGGERS,
  type ReviewRunTrigger,
} from "./review-automation.js";
import { isHoldActive } from "../core/task-selection.js";
import {
  hasOpenReviewFindings,
  reviewTreeIdentityForTask,
  type ReviewGuardReport,
} from "./review-tree-identity.js";

/** A stored agent review, as served to the UI. */
export interface ReviewReport {
  /** Task id this report belongs to. */
  id: string;
  /** ISO timestamp the report was written. */
  at: string;
  /** Agent role name that produced it (normally "reviewer"). */
  agent: string;
  /** Coding-agent CLI and model behind that role. */
  cli: string;
  model: string;
  /** Branch that was reviewed. */
  branch: string;
  /** "ok" when a parseable verdict is present; "incomplete" when output lacked one; "failed" when the run produced no usable report. */
  state: "ok" | "incomplete" | "failed";
  /**
   * True when `state: "failed"` was caused by the hard review timeout (#1019),
   * not by a reviewer that exited without a report. The UI and activity log use
   * this to say "timed out after N minutes" instead of "no usable report".
   */
  timedOut?: boolean;
  /** Configured timeout that stopped this pass, in minutes (set with `timedOut`). */
  timeoutMinutes?: number;
  /** The report markdown (or the failure detail when state is "failed"). */
  markdown: string;
  /**
   * One-line reason mechanical verification clamped a clean verdict (#0762),
   * recorded in the activity note and the engineer follow-up. Absent when no
   * clamp happened.
   */
  clampReason?: string;
  /** `headSha:evidenceIdentity` reviewed (#0865). */
  treeIdentity?: string | null;
  /**
   * True when the report's only non-clean reason was an environment limitation
   * under `## Could not verify (environment)` (#0910). Such a pass is excluded
   * from auto-bounce and the review-rounds counter.
   */
  environmentOnly?: boolean;
}

export interface ReviewRunResult {
  ok: boolean;
  /** True when no review was attempted at all (agent disabled, no worktree). */
  skipped?: boolean;
  reason?: string;
  report?: ReviewReport;
  trigger?: ReviewRunTrigger;
}

export type ReviewRunOptions = {
  /** @deprecated use `trigger` — kept for callers migrating to {@link REVIEW_RUN_TRIGGERS}. */
  manual?: boolean;
  trigger?: ReviewRunTrigger;
};

/** Automatic no-report retries must leave deliberately human-owned tasks alone. */
export function canAutoRecoverFailedReview(task: Task, paused: boolean): boolean {
  return (
    !task.isArchived &&
    task.assignee !== "human" &&
    task.assignedTo.trim().toLowerCase() !== "human" &&
    !isHoldActive(task) &&
    !paused
  );
}

/** Review failed only because handoff evidence is stale (#0766). */
export function isStaleEvidenceOnlyReview(report: string, verdict: string | null): boolean {
  const section = reviewVerdictSection(report);
  return (
    verdict !== "good to go" &&
    verdict !== null &&
    section !== null &&
    section.includes("STALE-EVIDENCE-ONLY")
  );
}

/** Automatic evidence recovery requires an explicit stale-only reviewer marker (#0839: on by default). */
export function shouldAutoRefreshStaleEvidence(
  config: RepoOSConfig,
  report: string,
  verdict: string | null,
): boolean {
  return (
    resolvedUiVerification(config).autoRefreshStaleOnce === true &&
    isStaleEvidenceOnlyReview(report, verdict)
  );
}

/** Default ceiling on one review pass (#1019). */
export const DEFAULT_REVIEW_TIMEOUT_MINUTES = 15;

/** Upper bound for `review.timeoutMinutes`; a typo must not hold a slot for days. */
export const MAX_REVIEW_TIMEOUT_MINUTES = 240;

/**
 * Ceiling on one review run, from `review.timeoutMinutes` (#1019). Generous
 * compared to the 3-minute one-shot default: a reviewer reads a whole diff and
 * may run the test suite, and a timeout means no report at all. A large diff on
 * a slow cheap model can need the configured maximum.
 */
export function reviewTimeoutMinutes(config: Pick<RepoOSConfig, "review">): number {
  const raw = config.review?.timeoutMinutes;
  return typeof raw === "number" && Number.isFinite(raw) && raw >= 1
    ? Math.min(MAX_REVIEW_TIMEOUT_MINUTES, Math.floor(raw))
    : DEFAULT_REVIEW_TIMEOUT_MINUTES;
}

export function reviewTimeoutMs(config: Pick<RepoOSConfig, "review">): number {
  return reviewTimeoutMinutes(config) * 60_000;
}

/** "15 minutes" / "1 minute" — used in activity lines and reports. */
export function formatReviewTimeout(minutes: number): string {
  return minutes === 1 ? "1 minute" : `${minutes} minutes`;
}

export type ReviewRunFailure = "ok" | "timeout" | "no-output";

/**
 * Distinguish a hard timeout from a reviewer that exited without a report
 * (#1019). The distinction decides both the message the human sees and whether
 * one automatic retry is allowed.
 */
export function classifyReviewRunFailure(timedOut: boolean, hasOutput: boolean): ReviewRunFailure {
  if (timedOut) return "timeout";
  return hasOutput ? "ok" : "no-output";
}

/** Timeout retries already spent on this task (persisted in task frontmatter). */
export function reviewTimeoutRetryAttempts(task: Pick<Task, "extra">): number {
  const raw = task.extra?.review_timeout_retries;
  return typeof raw === "number" && Number.isFinite(raw) ? Math.max(0, Math.floor(raw)) : 0;
}

/** At most one automatic retry per timeout episode (#1019). */
export function reviewTimeoutRetryAllowed(task: Pick<Task, "extra">): boolean {
  return reviewTimeoutRetryAttempts(task) < 1;
}

/** Failed-report retries already spent on this task, independent of timeouts. */
export function reviewFailedReportRetryAttempts(task: Pick<Task, "extra">): number {
  const raw = task.extra?.review_failed_report_retries;
  return typeof raw === "number" && Number.isFinite(raw) ? Math.max(0, Math.floor(raw)) : 0;
}

/** Whether another no-usable-report retry fits the configured bound. */
export function reviewFailedReportRetryAllowed(task: Pick<Task, "extra">, maxRetries = 2): boolean {
  const limit = Number.isFinite(maxRetries) ? Math.max(0, Math.min(5, Math.floor(maxRetries))) : 2;
  return reviewFailedReportRetryAttempts(task) < limit;
}

/** Cap on the task spec quoted into the mission (keeps the prompt bounded). */
const SPEC_CHARS = 6000;

/** Cap on the stored report (a runaway agent must not fill the cache dir). */
const REPORT_CHARS = 20_000;

/**
 * Prefix on the SSE event id used for a task's reviewer conversation. The
 * engineer session streams under the plain task id; reviewer output streams
 * under `review:<taskId>` so the two conversations can never mix on the wire
 * or in the UI (0110).
 */
export const REVIEW_SESSION_ID_PREFIX = "review:";

/** Default completed passes before the repeated-class summary and human flag (#0872). */
export const DEFAULT_REVIEW_HUMAN_FLAG_PASSES = 5;

/** Completed review passes already recorded on the task, before this run. */
export function reviewPassesSoFar(task: Pick<Task, "extra">): number {
  const raw = task.extra?.review_passes;
  return typeof raw === "number" && Number.isFinite(raw) ? Math.max(0, Math.floor(raw)) : 0;
}

/**
 * Completed passes a task may accumulate before the next report must summarise
 * the repeated bug classes and the task is flagged for a human (#0872).
 */
export function reviewHumanFlagThreshold(config: Pick<RepoOSConfig, "review">): number {
  const raw = config.review?.humanFlagAfterPasses;
  return typeof raw === "number" && Number.isFinite(raw) && raw >= 1
    ? Math.floor(raw)
    : DEFAULT_REVIEW_HUMAN_FLAG_PASSES;
}

/** Default completed passes before the blocking bar freezes (#1080). */
export const DEFAULT_REVIEW_FREEZE_AFTER_PASSES = 4;

/** Completed passes after which only real defects, regressions and landing blockers block (#1080). */
export function reviewFreezeThreshold(config: Pick<RepoOSConfig, "review">): number {
  const raw = config.review?.freezeAfterPasses;
  return typeof raw === "number" && Number.isFinite(raw) && raw >= 1
    ? Math.floor(raw)
    : DEFAULT_REVIEW_FREEZE_AFTER_PASSES;
}

/**
 * Lighter bar from pass 1 (#1080): P3 tasks and Easter-eggs bundles only block
 * on correctness bugs and landing blockers.
 */
export function reviewUsesLightBar(task: Pick<Task, "title" | "priority">): boolean {
  return task.priority === "p3" || /^easter eggs bundle/i.test(task.title.trim());
}

/**
 * Which blocking bar a pass applies (#1080). `full` is the default for p1/p2;
 * `light` is the P3 / Easter-eggs bar; `frozen` takes over from pass N+1.
 */
export type ReviewBlockingBar = "full" | "light" | "frozen";

export function reviewBlockingBar(
  task: Pick<Task, "extra" | "title" | "priority">,
  config: Pick<RepoOSConfig, "review">,
): ReviewBlockingBar {
  if (reviewPassesSoFar(task) >= reviewFreezeThreshold(config)) return "frozen";
  return reviewUsesLightBar(task) ? "light" : "full";
}

/**
 * Cap on the quoted accepted-scope section (#1080). The section is
 * authoritative, so it is cut only well past any realistic length.
 */
const ACCEPTED_SCOPE_CHARS = 12_000;

/**
 * Tracks Markdown fences across lines. A fence opens with three or more
 * backticks or tildes and closes only with the same character, at least as
 * long as the opener, so a tilde block can quote a backtick fence and the
 * other way round (#1080). Returns the open fence, or null when outside one.
 */
function nextFenceState(open: string | null, line: string): string | null {
  const match = /^(`{3,}|~{3,})/.exec(line.trim());
  if (!match) return open;
  const marker = match[1]!;
  if (open === null) return marker;
  const sameChar = marker[0] === open[0];
  const closes = sameChar && marker.length >= open.length && line.trim() === marker;
  return closes ? null : open;
}

/**
 * The `## Accepted scope and known limitations` section of a task body, from
 * its heading through the next `##` heading, or null when the body has none
 * (#1080). Any heading starting with "Accepted scope" counts.
 */
export function acceptedScopeSection(body: string): string | null {
  const lines = body.split("\n");
  let start = -1;
  let fence: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i]!.trim();
    if (fence === null && /^##\s+Accepted scope/i.test(trimmed)) {
      start = i;
      break;
    }
    fence = nextFenceState(fence, lines[i]!);
  }
  if (start < 0) return null;
  let end = start + 1;
  fence = null;
  for (; end < lines.length; end++) {
    if (fence === null && /^##\s/.test(lines[end]!.trim())) break;
    fence = nextFenceState(fence, lines[end]!);
  }
  const text = lines.slice(start, end).join("\n").trim();
  if (!text) return null;
  if (text.length <= ACCEPTED_SCOPE_CHARS) return text;
  return `${text.slice(0, ACCEPTED_SCOPE_CHARS)}\n\n[truncated: the accepted-scope section is longer than ${ACCEPTED_SCOPE_CHARS} characters; the rest is not quoted]`;
}

const now = (): string => new Date().toISOString();

/**
 * Compute the reviewer session's cost + source the same way the engineer's
 * `recordSessionToDb` does (0273): a real CLI-reported figure wins outright,
 * a run that reported only tokens is stored as unknown (#0676 — never a
 * fabricated dollar estimate from token counts), and Kiro credits are never
 * passed off as US dollars.
 */
function reviewUsage(
  agent: Agent,
  usage: { costUsd?: number; totalTokens?: number },
): { costUsd?: number; costSource: string } {
  if (usage.costUsd) {
    return { costUsd: usage.costUsd, costSource: usageCostSource(agent, usage) };
  }
  return { costSource: "none" };
}

/** Frontmatter key order for the stored report file. */
const REPORT_KEYS = [
  "task",
  "at",
  "agent",
  "cli",
  "model",
  "branch",
  "state",
  "timed_out",
  "timeout_minutes",
  "tree_identity",
];

/** How the handoff `repoos check` gate finished (#0697). */
export type ReviewHandoffCheckOutcome = "passed" | "skipped: no check plan";

/** Latest pre-review check outcome for a task in `review`, when recorded (#0697). */
export function handoffCheckOutcomeForTask(
  config: RepoOSConfig,
  taskId: string,
): ReviewHandoffCheckOutcome {
  const rows = getCheckStore(config.root, config.cacheDir).list({ taskId, limit: 30 });
  const handoff = rows.find((r) => r.phase === "pre-review");
  if (handoff?.outcome === "skipped") return "skipped: no check plan";
  return "passed";
}

export interface ReviewMissionOptions {
  handoffCheck?: ReviewHandoffCheckOutcome;
  /**
   * Which UI verification applies (#0765). Computed from the task's capture
   * plan when omitted; overridable so the mission text can be asserted directly
   * in tests (and so a caller that already resolved it does not recompute).
   */
  uiVerification?: UiVerificationMode;
  /**
   * Review only commits after this SHA on the task branch (#0834). The prior
   * feature review at `deltaSinceApprovedSha` stays tied to that commit.
   */
  deltaSinceApprovedSha?: string;
  /**
   * Server-computed landing checklist for the reviewed commit (#0910). The
   * reviewer relies on these facts instead of running `repoos landable` or
   * `git merge-tree` in its sandbox, which may have no server access or temp
   * space. `null` means the server could not compute it for this pass.
   */
  landable?: LandableResult | null;
  /** Server verified report source consistency with the code under review. */
  engineeringReportMatches?: boolean;
}

/** One-line provenance for a command-target capture (#0765), for the mission summary. */
export function formatCommandCaptureEvidence(c: CommandCaptureEvidence): string {
  const name = c.label ?? c.target;
  if (c.status !== "captured") {
    return `${name}: \`${c.command}\` ${c.status} — ${c.reason ?? "no images"}`;
  }
  const exit = c.exitStatus === null ? "no exit status" : `exit ${c.exitStatus}`;
  const images = c.shots.length
    ? c.shots.map((s) => `${s.name} (${Math.max(1, Math.round(s.size / 1024))} KB)`).join(", ")
    : "no images";
  const warns = c.warnings?.length ? `, ${c.warnings.length} warning(s)` : "";
  return `${name}: \`${c.command}\` ${exit}, ${c.shots.length} image(s) [${images}]${warns}`;
}

/**
 * The browser-vs-command applicability line and the evidence guidance for the
 * `## UI verification evidence` section (#0765). Browser work keeps the #0734
 * console/route/assertion guidance exactly; a command-target task is told there
 * is no browser page or console and must not be blocked on one; a task with no
 * capture plan is told not to expect evidence at all.
 */
function uiVerificationEvidenceSection(
  mode: UiVerificationMode,
  config: RepoOSConfig,
  task: Task,
): string[] {
  const evidencePath = join(
    config.root,
    config.cacheDir || ".repoos",
    "ui-verification",
    `${task.id}.json`,
  );
  if (mode === "command") {
    return [
      "## UI verification evidence",
      "",
      "Browser UI verification does **not** apply to this task: its captures come",
      "from COMMAND targets (#0761) — a non-web app with no dev server, where a",
      "command renders the images offscreen. There is NO browser page and NO",
      "console log, so a missing browser console record or `ui-verification` JSON",
      "section is NOT an evidence gap and must not be reported as a BLOCKING issue.",
      `The handoff evidence JSON at \`${evidencePath}\` records, per command capture,`,
      "the target, the command and cwd it ran in, its exit status, the tail of its",
      "stdout/stderr, and the images it produced (with sizes and paths). Read those",
      "PNGs in the task drawer Changes tab — they are the visual proof for this",
      "task. A capture recorded as STALE (its tree differs from the reviewed HEAD)",
      "is NOT verification — request a re-capture on the final tree rather than",
      "signing off on it. If the spec names a required visual acceptance criterion",
      "that the command captures do not show, that is blocking: `needs some work`,",
      "naming the gap. Do NOT write `good to go` while saying visual proof is absent:",
      "that is the one contradiction this prompt forbids — an explicit, truthful",
      "exception (a documented reason a capture is not applicable) is fine, name it.",
      "- After your report, RepoOS appends `## Automated verification` with guard",
      "  negative-test evidence for any check guard this branch materially changed.",
      "  The browser console-error check is **skipped** for a command target (there",
      "  is no page). A failed or not-run required check clamps `good to go` to",
      "  `needs some work` — do not rely on the agent verdict alone when that",
      "  section shows a failure.",
    ];
  }
  if (mode === "missing") {
    return [
      "## UI verification evidence",
      "",
      "This diff appears to change user-visible UI, but handoff recorded no screenshots:",
      "`visible change, no screenshots`. Treat this as an evidence gap, not as a successful",
      "visual check. Do NOT write `good to go` unless the task or engineer transcript records",
      "a concrete manual visual check for the changed screen (device or simulator, screen",
      "visited, and observed result). If neither screenshots nor that manual-check record",
      "exists, request the evidence under `needs some work`. Keep the finding advisory: you",
      "do not approve or change task status.",
      "",
      "A project can add a `[[shot.targets]]` command and path globs in repoos.toml to capture",
      "non-web UI. Missing capture tooling does not make this diff a no-UI change.",
    ];
  }
  if (mode === "none") {
    return [
      "## UI verification evidence",
      "",
      "No UI capture applies to this task: a `shots: skipped` note (a tests-only or",
      "docs-only diff, or no capture target) is correct behavior, not a capture",
      "failure. Do not block on a missing browser console record, or on an evidence",
      "file this task type never produces.",
      "- After your report, RepoOS appends `## Automated verification` with guard",
      "  negative-test evidence for any check guard this branch materially changed.",
      "  A failed or not-run required check clamps `good to go` to `needs some work`.",
    ];
  }
  return [
    "## UI verification evidence",
    "",
    "Browser UI verification applies to this task. Handoff captured screenshots",
    "(task drawer Changes tab, and the evidence JSON named above) plus a browser",
    `console log. The evidence JSON at \`${evidencePath}\` records the exact captured`,
    "URL, the declared route and whether the browser matched it (a login/redirect",
    "is a mismatch, not a pass), each declared assertion's outcome, and the tested",
    "tree/plan identity. Read the PNGs — flag blank or error states. A capture",
    "recorded as STALE (its tree differs from the reviewed HEAD) or as landing on a",
    "loading state is NOT verification — request a re-capture on the final tree",
    "rather than signing off on it. Comment on whether the shots match the diff and",
    "whether the recorded console log looks acceptable. If a required visual",
    "acceptance criterion is unverified, that is blocking: `needs some work`,",
    "naming the gap. Do NOT write `good to go` while saying visual proof is absent:",
    "that is the one contradiction this prompt forbids. An explicit, truthful",
    "exception (an optional assertion, a documented reason a shot is not applicable)",
    "is fine — name it.",
    "- After your report, RepoOS appends `## Automated verification` with the",
    "  console-error check (from handoff browser evidence) and guard negative-test",
    "  evidence for any check guard this branch materially changed. A failed or",
    "  not-run required check clamps `good to go` to `needs some work` — do not",
    "  rely on the agent verdict alone when that section shows a failure.",
  ];
}

/**
 * The server-computed landing checklist handed to the reviewer (#0910).
 *
 * The reviewer runs in a sandbox with no guaranteed network, server access or
 * `/tmp` writability, so `repoos landable` and `git merge-tree --write-tree`
 * fail there for reasons that say nothing about the code. The server can run
 * exactly the same read-only preflight, so it does — and the prompt presents the
 * result as facts the reviewer must rely on instead of re-running the commands.
 *
 * The `review-verdict` check is intentionally omitted: it describes the report
 * the reviewer is about to write, not the commit under review.
 */
export function landablePromptSection(
  taskId: string,
  landable: LandableResult | null | undefined,
): string[] {
  if (!landable) {
    return [
      "## Landing checklist (could not be computed)",
      "",
      "The server could not compute the landing checklist for this pass. Do NOT try",
      `to reproduce it by running \`repoos landable ${taskId}\`, \`git merge-tree\`, or any`,
      "other landing command: a sandbox that cannot reach the RepoOS server or create",
      "a git temp file is an environment limitation, not a code defect. Record it",
      "under `## Could not verify (environment)`; that note never changes your verdict",
      "and never blocks sign-off.",
    ];
  }
  const facts = landable.checks.filter((check) => check.id !== "review-verdict");
  return [
    "## Landing checklist (server-computed — facts, do not re-run)",
    "",
    `For commit \`${landable.headSha ?? "unknown"}\` on branch \`${landable.branch ?? "(none)"}\`, the server already ran the same`,
    `read-only preflight as \`repoos landable ${taskId}\`:`,
    "",
    ...facts.map(
      (check) =>
        `- **${check.label}: ${check.status.toUpperCase()}** — ${check.detail}${
          check.nextStep ? ` Next step: ${check.nextStep}` : ""
        }`,
    ),
    "",
    `Overall: **${landable.landable ? "landable" : "not landable"}** (${landable.summary.pass} pass, ${landable.summary.warn} warn, ${landable.summary.fail} fail).`,
    "Treat these as authoritative facts. Do NOT run `repoos landable`, `git",
    "merge-tree --write-tree`, or any other landing command yourself — the server",
    "already did, and a sandbox that cannot reach the RepoOS server or write a git",
    "temp file is an environment limitation, not a code defect. If a check above",
    "fails for an environmental reason only, record that under",
    "`## Could not verify (environment)` instead of turning it into `needs some work`.",
  ];
}

/**
 * The mission handed to the review agent. Deliberately narrow: what to look
 * at, what to write, and a hard boundary on what it may not touch.
 */
export async function engineeringReportMatchesReviewTree(
  config: RepoOSConfig,
  task: Task,
  workdir: string,
): Promise<boolean> {
  const loaded = loadEngineeringReports({ ...config, root: workdir }, task.id);
  // A malformed later round must not let an older report claim the review tree.
  if (loaded.errors.length) return false;
  const report = loaded.reports.at(-1);
  if (!report) return false;
  const ancestry = await runGit(
    workdir,
    ["merge-base", "--is-ancestor", report.sourceSha, "HEAD"],
    10_000,
  );
  if (ancestry.status !== 0) return false;
  const changed = await runGit(
    workdir,
    ["diff", "--name-only", `${report.sourceSha}..HEAD`],
    10_000,
  );
  if (changed.status !== 0) return false;
  return changed.stdout
    .split("\n")
    .filter(Boolean)
    .every((path) => isOwnReportPath(path, config, task.id) || path === task.path);
}

/** The heading non-blocking suggestions go under for a bar (#1080). */
export function suggestionsHeadingFor(bar: ReviewBlockingBar): string {
  return bar === "frozen" ? "## Suggestions (non-blocking)" : "## Suggestions";
}

/**
 * The blocking-bar and accepted-scope section of the reviewer prompt (#1080).
 * Full and light bars block on every Bugs item; the frozen bar narrows what
 * may block and sends the rest to `## Suggestions (non-blocking)`.
 */
export function blockingBarSection(
  bar: ReviewBlockingBar,
  pass: number,
  freezeAfter: number,
  acceptedScope: string | null,
): string[] {
  const lines = ["## Blocking bar (#1080)", ""];
  if (bar === "frozen") {
    lines.push(
      `This is pass ${pass}, after ${freezeAfter} earlier passes, so the blocking bar is FROZEN.`,
      "Blocking = exactly (a) a defect in behaviour this task introduced that breaks its own",
      "acceptance criteria, (b) a regression of existing behaviour, (c) a landing blocker.",
      "Everything else, including further edge cases of an already-fixed class and hardening",
      `ideas, goes under \`${suggestionsHeadingFor(bar)}\` and must not change the verdict.`,
    );
  } else if (bar === "light") {
    lines.push(
      "This task uses the LIGHT bar (P3 or an Easter eggs bundle). Blocking = correctness bugs",
      "and landing blockers only. Everything else (edge cases, hardening, naming, style) goes",
      `under \`${suggestionsHeadingFor(bar)}\` and must not change the verdict.`,
    );
  } else {
    lines.push(
      "The FULL bar applies until the freeze. Every item under `## Bugs` blocks; edge cases and",
      "suggestions never change the verdict.",
    );
  }
  if (acceptedScope) {
    lines.push(
      "",
      "The task body has an accepted-scope section. It is AUTHORITATIVE: the items it lists, and",
      "anything it explicitly supersedes (for example an acceptance criterion it narrows or",
      "replaces), are accepted limitations and are NOT blocking. Quote them under",
      `\`${suggestionsHeadingFor(bar)}\` at most, never under \`## Bugs\`. Quoted from the task body:`,
      "",
      acceptedScope,
    );
  }
  return [...lines, ""];
}

export function reviewMission(
  task: Task,
  agent: Agent,
  workdir: string,
  baseBranch: string,
  config: RepoOSConfig,
  options: ReviewMissionOptions = {},
): string {
  const handoffCheck = options.handoffCheck ?? "passed";
  // #0765: tell the reviewer whether browser UI verification applies, so it is
  // never sent looking for a console log a command-target task cannot produce.
  const uiMode = options.uiVerification ?? "none";
  const failedEvidenceRepairs = readEvidenceGapRepairAttempts(config, task.id);
  const spec = task.body.trim().slice(0, SPEC_CHARS);
  const role = agent.instructions?.trim();
  const storyContext = buildStoryContext(task, config);
  const priorPasses = reviewPassesSoFar(task);
  const repeatedClassThreshold = reviewHumanFlagThreshold(config);
  const repeatedClasses = priorPasses >= repeatedClassThreshold;
  const blockingBar = reviewBlockingBar(task, config);
  const freezeAfter = reviewFreezeThreshold(config);
  const acceptedScope = acceptedScopeSection(task.body);
  const suggestionsHeading = suggestionsHeadingFor(blockingBar);
  const earlierReportsDir = trackedReviewsDir({ ...config, root: workdir }, task.id);
  const legacyEarlierReportsDir = join(
    config.root,
    config.cacheDir || ".repoos",
    "reviews",
    task.id,
  );
  const engineeringReportLoad = loadEngineeringReports({ ...config, root: workdir }, task.id);
  const engineeringReport = engineeringReportLoad.reports.at(-1);
  const parts: string[] = [];
  if (role) parts.push(role, "");
  parts.push(
    "You are the REVIEW agent for RepoOS. A human is about to sign this task off and",
    "wants your read on it first. Your job is to inspect the finished implementation",
    "and write ONE short report they can read while reviewing. You do not approve",
    "anything and you do not finish the task — the human does.",
    "",
    `Task #${task.id}: ${task.title}`,
    `Worktree (read-only for you): ${workdir}`,
    `Branch under review: ${task.branch || "(none)"} · base branch: ${baseBranch}`,
    ...(options.deltaSinceApprovedSha
      ? [
          "",
          "## Delta review scope (#0834)",
          "",
          `This is a **delta-only** review: the human already approved the feature at commit \`${options.deltaSinceApprovedSha.slice(0, 12)}\`.`,
          "Inspect ONLY what changed in engineer self-check checkpoint commit(s) since then.",
          `Use \`git diff ${options.deltaSinceApprovedSha}..HEAD\` and \`git log ${options.deltaSinceApprovedSha}..HEAD --oneline\`.`,
          "Do not re-litigate the already-approved work unless the delta clearly breaks it.",
        ]
      : []),
    "",
    "## The task spec",
    "",
    "The spec quoted below is authoritative. The copy of this task's markdown file",
    "in the worktree may lag the board copy on `main` (status and frontmatter sync",
    "through RepoOS on `main` only) — judge against THIS prompt, not the file on disk.",
    "",
    spec || "(the task file has no body)",
    "",
    ...(storyContext ? [storyContext, ""] : []),
    "## Engineering report (required review context)",
    "",
    ...(engineeringReport
      ? [
          `Engineering round ${engineeringReport.round} · ${engineeringReport.at} · ${engineeringReport.agent} · ${engineeringReport.model}`,
          `Report source commit: \`${engineeringReport.sourceSha}\`; report base tree: \`${engineeringReport.baseSha}\`.`,
          options.engineeringReportMatches === false
            ? "STALE REPORT: code has changed since this report's source commit. Do not treat its rationale or change summary as evidence; identify the missing current-round report in Edge cases."
            : "The server verified that this report source matches the reviewed code tree, apart from report and task bookkeeping.",
          "Read the report below and consider the engineer's rationale, experiments, blockers, and limitations in your verdict.",
          "Confirm the source commit is the reviewed implementation tree; if the report is missing or does not match the reviewed diff, say so under Edge cases and do not treat its claims as evidence.",
          ...(engineeringReportLoad.errors.length
            ? [
                `REPORT HISTORY ERROR: ${engineeringReportLoad.errors.join("; ")}. The history is incomplete and cannot vouch for the reviewed tree; report this under Edge cases.`,
              ]
            : []),
          "",
          engineeringReport.markdown,
        ]
      : [
          "No engineering report is available. Legacy work handed off before engineering reports were introduced can lack one; do not assume this task is legacy. If this is a new engineering round, report the missing required context as a bug and do not approve it. For confirmed legacy work, state that rationale and experiment context was unavailable.",
          ...(engineeringReportLoad.errors.length
            ? [
                `REPORT HISTORY ERROR: ${engineeringReportLoad.errors.join("; ")}. The stored reports could not be read, so this is not confirmed legacy work.`,
              ]
            : []),
        ]),
    "",
    "## Check gate at handoff",
    "",
    `Handoff check outcome: **${handoffCheck}**.`,
    ...(handoffCheck === "passed"
      ? [
          "The implementer ran `repoos check` and the gate passed before review — do NOT",
          "re-run the full build or test suite unless the diff clearly needs it; it is slow",
          "and usually adds nothing you cannot see from the code.",
        ]
      : [
          "The gate **skipped** — this repo has no check plan, so nothing was built or",
          "tested at handoff. Do NOT assume `repoos check` passed.",
          ...(() => {
            const proof = extractTaskProofCommands(task.body);
            if (proof.length === 0) {
              return [
                "No finite proof command is named in the task spec — rely on the diff,",
                "any screenshots, and your own spot-checks (read-only git/file commands only).",
              ];
            }
            return [
              "Run the task's named proof command(s) once in the worktree (finite commands",
              "only — no dev servers):",
              ...proof.map((c) => `- \`${c}\``),
            ];
          })(),
        ]),
    "",
    ...landablePromptSection(task.id, options.landable),
    "",
    ...blockingBarSection(blockingBar, priorPasses + 1, freezeAfter, acceptedScope),
    ...(failedEvidenceRepairs > 0
      ? [
          "## Headless native runner evidence",
          "After a failed evidence repair, do not demand another running-app screenshot",
          "solely because a Mac runner is demonstrably headless. Verify the recorded",
          "runner diagnosis and inspect labelled offscreen renders and test results for",
          "the changed view. Accept them only for the behavior they actually show;",
          "window behavior, missing required proof, and code defects still need evidence",
          "or a human-approved scope change. Never invent a runner diagnosis or proof.",
          "",
        ]
      : []),
    "## How to inspect it",
    "",
    `- \`git diff ${baseBranch}...HEAD\` and \`git log ${baseBranch}..HEAD --oneline\` in the`,
    "  worktree show exactly what changed. Start there.",
    "- Read the files the diff touches — judge the CODE, not just the diff hunks.",
    "- If the task changed UI, `repoos shot` captures (when present) live as PNGs",
    `  under \`${join(config.root, config.workDir || "work", ".attachments", task.id, "shots")}\` — the MAIN`,
    "  checkout, NOT the worktree — and render in the task drawer's Changes tab. The",
    "  task's own `## Shots` section lists what each capture shows. Shots are",
    "  captioned with why each exists (`declared: <label>` / `auto: matched <glob>`).",
    "  A `shots: skipped` note (tests-only or docs-only diff, no declared route) is",
    "  correct behavior, not a capture failure. Read them alongside the diff — they",
    "  are read-only evidence, never something you edit.",
    "- Check the implementation actually does what the spec asks, including every",
    "  acceptance criterion, and that its behaviour holds up beyond the happy path.",
    "- Look for real bugs: wrong logic, unhandled errors, races, resource leaks,",
    "  broken contracts with existing callers, missing or misleading tests.",
    "- Call out the edge cases that matter for this change (empty/missing input,",
    "  concurrency, failure of a dependency, first run, repeated run).",
    "- You may run read-only commands (git, reading files) and any proof commands",
    "  named above when the gate skipped.",
    "- Read the engineer transcript and task notes for claims of evidence. Flag as",
    "  **blocking** (under ## Bugs, not merely a suggestion) any invented or",
    "  impossible proof: physical-device sessions, network or performance",
    "  measurements, external accounts or third-party registrations marked",
    "  confirmed, or live API/backend responses with no stated safe read-only call",
    "  visible in the diff or transcript.",
    "- When the spec says read-only (or forbids writes), compare that to POST/PUT/",
    "  PATCH/DELETE calls, file writes, or state mutations visible in the diff and",
    "  transcript — forbidden writes are blocking.",
    "- Before judging the diff itself, check whether the task is still worth having.",
    "  Look at what has landed on the base branch and skim nearby recent tasks in",
    "  `work/` for signs the same problem was already solved elsewhere, requirements",
    "  shifted, or the task's premise no longer holds. A diff can be flawless and the",
    "  task still not worth merging as scoped — say so; don't just grade the code.",
    "",
    "## Earlier passes and the whole bug class",
    "",
    `- Earlier review reports live in \`${earlierReportsDir}\` (committed with the task,`,
    `  newest numbered pass first)${
      existsSync(legacyEarlierReportsDir)
        ? `; pre-#1013 passes may still be in \`${legacyEarlierReportsDir}\``
        : ""
    }. Read the newest ones before judging this pass, verify each finding`,
    "  was actually fixed, and never re-report a fixed item as new.",
    "- Report the WHOLE CLASS of every bug in this one report. Name its class",
    "  (lifecycle/teardown ordering, unhandled spawn errors, config-key",
    "  registration, import/export path rewriting, fallback handling, and the",
    "  like), then grep the diff and the files it touches for every other",
    "  instance — sibling paths, callers, config/schema/docs/test registrations,",
    ...(blockingBar === "full"
      ? [
          "  both sides of a fallback — and list them all under ## Bugs. Never hold an",
          "  instance back for a later pass.",
        ]
      : [
          "  both sides of a fallback — list every instance that meets the blocking bar",
          `  under ## Bugs and the rest under \`${suggestionsHeading}\`. Never hold a`,
          "  blocking instance back for a later pass.",
        ]),
    "- Separate code defects from evidence-only gaps: when the code is sound but a",
    "  capture is wrong or stale, use `EVIDENCE-GAP-ONLY` / `STALE-EVIDENCE-ONLY`",
    "  and check that each declared shot's target and route can really render its",
    "  declared state (a drawer route or state fixture on the wrong target is an",
    "  evidence gap, not a code bug).",
    "- Mergeability, the review lock, worktree cleanliness and task scope come from",
    "  the server-computed landing checklist above. Do not re-run those commands.",
    "- Anything you cannot check because of your sandbox (RepoOS server unreachable,",
    "  a temp-file error, no network, a missing tool) goes under",
    "  `## Could not verify (environment)`. It is not a bug, must not change the",
    "  verdict, and must not hold back `good to go` when the code is sound.",
    ...(repeatedClasses
      ? [
          "",
          "## Repeated review classes (required on this pass)",
          "",
          `This is pass ${priorPasses + 1}; the previous ${priorPasses} passes all needed work.`,
          "Open the report with one short paragraph BEFORE `## Verdict` beginning",
          "`Repeated review classes:` — list the classes earlier passes kept finding,",
          "say whether each is now fixed, and state that a human should look at the",
          "recurring pattern. Keep the section list below otherwise unchanged.",
        ]
      : []),
    "",
    "## Hard boundaries",
    "",
    "- Do NOT edit, create, or delete ANY file, including the task file.",
    "- Do NOT commit, push, merge, sync, or delete branches.",
    "- Do NOT change the task's status, and NEVER move it to `done` — the task stays",
    "  in `review` for the human. Approving, merging, and completing are not yours.",
    "- Do NOT start servers or long-running processes (no `bun run dev`, no `repoos serve`).",
    "- Do NOT use `pkill`, `killall`, or other pattern kills — they affect every matching process on the machine.",
    "- Your report MUST end with a parseable ## Verdict section — an incomplete report",
    "  with no verdict will be automatically retried once, then escalated.",
    "",
    ...uiVerificationEvidenceSection(uiMode, config, task),
    "",
    "## What to output",
    "",
    "Output ONLY the report, as markdown, with no preamble and no closing chatter.",
    "Keep it under 400 words — a reviewer reads this next to the diff. Use exactly",
    "these sections. Verdict and Relevance each require one of their labels; write",
    "When there are no bugs, write exactly `None found` under Bugs (no trailing period);",
    "use the same exact text under Edge cases or Suggestions when genuinely empty:",
    "",
    "## Verdict",
    "Open with EXACTLY one of these three verdict labels, an em dash, then at most",
    "120 characters explaining what blocks sign-off (details belong in Bugs below):",
    "",
    "`good to go` — the change is correct and complete.",
    "`needs some work` — the change is close, but has issues worth fixing first.",
    "`back to the drawing board` — the change is off the mark.",
    "If and only if the sole blocker is that otherwise usable UI evidence is stale",
    "for the reviewed HEAD, include the exact marker `STALE-EVIDENCE-ONLY` in the",
    "Verdict section. Never use it when code defects or any other blocker exists.",
    "If and only if the code is correct but handoff shots or verification evidence",
    "is missing or unusable (not stale — use `STALE-EVIDENCE-ONLY` for stale",
    `captures), include the exact marker \`${EVIDENCE_GAP_ONLY_MARKER}\` in the`,
    "Verdict section and list each missing or bad shot under ## Evidence. Never",
    "use it when code defects or any other blocker exists.",
    "",
    "## Relevance",
    "Open with EXACTLY one of these three labels, then one sentence explaining why.",
    "This is independent of code quality — a correct diff can still fail this check:",
    "",
    "`still relevant` — the task's premise holds; this is still worth landing.",
    "`no longer needed` — the problem is already solved (elsewhere, or superseded by",
    "other work since this task was written); recommend discarding instead of merging.",
    "`needs rescoping` — the premise partly holds, but the task description or",
    "acceptance criteria are stale given what's shipped since; a human should update",
    "the task before this is merged as-is.",
    "",
    "## Evidence",
    "When a native runner diagnosis establishes that it is headless, include",
    "`HEADLESS-RUNNER` and the diagnosis in Evidence so one failed repair can",
    "trigger reconsideration of labelled alternatives. Do not infer headlessness",
    "from a missing screenshot alone.",
    "When `EVIDENCE-GAP-ONLY` applies: each missing, blank, or wrong handoff shot",
    "(route/label) on its own line. Write `None` when not applicable.",
    "",
    "## Bugs",
    "Concrete defects, each beginning with a stable class label in this exact form: `- **Class: <short class name>** — <file and what goes wrong>`. Reuse the same class name across passes.",
    "List what you checked under ## Edge cases or its own heading, never under ## Bugs",
    "(unordered bullets after `None found` in Bugs are parsed as commentary, not findings).",
    "End this section with exactly one line: `No further findings of this class were found after grepping: <list>`.",
    "The list names the sibling paths, callers, config/schema/docs/test registrations and fallback sides you searched.",
    "",
    "## Edge cases",
    "Cases worth checking that the change may not handle.",
    "",
    suggestionsHeading,
    "Improvements worth making. Say so plainly when there are none.",
    "",
  );
  return parts.join("\n");
}

/**
 * Render the findings sections the auto-bounce path sends to the engineer.
 * Sections that say there is nothing to report (`None found.`, `No bugs
 * found`, an empty section, …) are omitted entirely, so harmless reviewer
 * phrasing never reaches the engineer as a bug list (#0894).
 */
export function reviewFindingsMessage(markdown: string): string {
  const sections = extractReviewReportSections(markdown);
  const parts: string[] = [];
  for (const [heading, body] of [
    ["## Bugs", sections.bugs],
    ["## Edge cases", sections.edgeCases],
    ["## Suggestions", sections.suggestions],
  ] as const) {
    if (body) parts.push(heading, body, "");
  }
  return parts.join("\n");
}

/**
 * The mission handed to the review agent for a follow-up chat turn. The human
 * asked a question about the review; the reviewer answers in the same read-only
 * style, grounded in the task spec, its own previous report (when one exists),
 * and the actual code. It still never touches the repo beyond reading.
 */
export function reviewFollowupMission(
  task: Task,
  agent: Agent,
  workdir: string,
  baseBranch: string,
  text: string,
  previousReport: ReviewReport | null,
  config: RepoOSConfig,
): string {
  const spec = task.body.trim().slice(0, SPEC_CHARS);
  const role = agent.instructions?.trim();
  const storyContext = buildStoryContext(task, config);
  const parts: string[] = [];
  if (role) parts.push(role, "");
  parts.push(
    "You are the REVIEW agent for RepoOS, continuing an earlier review conversation.",
    "A human is asking a follow-up question about your review of a task. Answer it",
    "directly and concisely, grounded in the actual code. You still do not approve",
    "anything and you do not finish the task — the human does.",
    "",
    `Task #${task.id}: ${task.title}`,
    `Worktree (read-only for you): ${workdir}`,
    `Branch under review: ${task.branch || "(none)"} · base branch: ${baseBranch}`,
    "",
    "## The task spec",
    "",
    spec || "(the task file has no body)",
    "",
    ...(storyContext ? [storyContext, ""] : []),
    ...(previousReport
      ? ["## Your previous review", "", previousReport.markdown.trim().slice(0, REPORT_CHARS), ""]
      : []),
    "## Hard boundaries",
    "",
    "- Do NOT edit, create, or delete ANY file, including the task file.",
    "- Do NOT commit, push, merge, sync, or delete branches.",
    "- Do NOT change the task's status, and NEVER move it to `done` — the task stays",
    "  in `review` for the human. Approving, merging, and completing are not yours.",
    "- Do NOT start servers or long-running processes.",
    "- Do NOT use `pkill`, `killall`, or other pattern kills — they affect every matching process on the machine.",
    "",
    "## What to output",
    "",
    "Answer the human's follow-up question in plain markdown, under 400 words. Quote",
    "specific files and lines where useful. If the question is about the verdict,",
    "say clearly whether it stays one of: `good to go`, `needs some work`, or",
    "`back to the drawing board`.",
    "",
    "## The human's question",
    "",
    text,
  );
  return parts.join("\n");
}

/**
 * What holds a review registration (#1083): a reviewer process still running,
 * a finished reviewer whose report is still being stored, or a run that has not
 * spawned its reviewer yet.
 */
type RegistrationPhase = "running" | "finalizing" | "preparing";

/** In-flight bookkeeping for one review run. */
interface Run {
  cancelled: boolean;
  /** When this registration was taken (ms epoch). Drives the stale-entry reaper (#1083). */
  startedAt: number;
  /**
   * Reviewer selected when this turn started. This keeps a task-level
   * override attached to the result even if global settings change mid-run.
   */
  agent?: Agent;
  /** Which turn is in flight: a fresh report ("run") or a follow-up chat ("chat"). */
  mode: "run" | "chat";
  /** True when the hard timeout fired (the child was killed). */
  timedOut?: boolean;
  /** Configured timeout that armed this run, in minutes (#1019). */
  timeoutMinutes?: number;
  /** The timeout timer, so it can be cleared on completion/cancel. */
  timer?: ReturnType<typeof setTimeout>;
  /** Post-handoff checkpoint delta review (#0834). */
  checkpointDelta?: boolean;
}

/** How long a guard revert stays claimable by the review trigger, in ms. */
const REVERT_CLAIM_MS = 30_000;

/**
 * Parse the verdict from the review report markdown. Delegates to the shared,
 * formatting-agnostic parser in `core/review-verdict.ts` — see that file's
 * doc comment for why (a strict backtick-only match here once silently
 * dropped a real "needs some work" verdict that the UI's badge, using the
 * same lenient logic this now shares, displayed correctly for #0402).
 */
function parseVerdict(
  markdown: string,
): "good to go" | "needs some work" | "back to the drawing board" | null {
  return parseVerdictLabel(markdown);
}

/**
 * Parse the relevance label from the review report markdown (whether the task
 * is still worth having, independent of the diff's code quality). Absent on
 * reports written before this section existed — callers must treat `null` as
 * "unknown", not as "still relevant". Delegates to the shared parser, same as
 * `parseVerdict` above.
 */
function parseRelevance(
  markdown: string,
): "still relevant" | "no longer needed" | "needs rescoping" | null {
  return parseReviewRelevance(markdown);
}

/**
 * Reconstruct the review report from a durable runner session's parsed
 * transcript (0288). This is the `runPrompt`-era `extractOneShotReportText`,
 * re-sourced from the entries the runner keeps in the review session so the
 * report can be built after a reload. Structured engines (opencode/claude/
 * qwen/codex/cursor) surface the final answer as the LAST `text` entry; the plain
 * path (kiro) keeps each line as an `{ s: "out", d }` entry whose `d` values
 * concatenate into the report.
 */
function extractReportFromSession(
  cli: string,
  lines: AgentOutputEntry[],
  fallback: string,
): string {
  let lastText = "";
  const outLines: string[] = [];
  for (const line of lines) {
    if ("type" in line && line.type === "text" && line.text) {
      lastText = line.text;
    } else if ("s" in line && line.s === "out" && line.d) {
      outLines.push(line.d);
    }
  }
  const structured = lastText.trim();
  if (structured) return structured;
  const plain = outLines.join("\n").trim();
  if (plain) {
    // extractOneShotReportText's non-JSON engines return the raw output as the
    // report; mirror that for kiro/plain sessions.
    return extractOneShotReportText(cli, plain) || plain;
  }
  return fallback;
}

/** Whether a durable review session produced enough output to count as a report. */
function sessionHasUsableOutput(cli: string, lines: AgentOutputEntry[]): boolean {
  for (const line of lines) {
    if ("type" in line && line.type === "text" && line.text.trim()) return true;
    if ("s" in line && line.s === "out" && line.d.trim()) return true;
  }
  return false;
}

/**
 * Best-effort failure text for a run that produced no report, mirroring
 * `runPrompt`'s old behaviour of surfacing the child's last stderr lines.
 */
function sessionErrorText(lines: AgentOutputEntry[], cli?: string): string {
  const errs: string[] = [];
  for (const line of lines) {
    if ("s" in line && line.s === "err" && line.d.trim()) errs.push(line.d.trim());
    else if ("type" in line && line.type === "sys" && line.d?.trim()) errs.push(line.d.trim());
  }
  if (errs.length === 0) return "no output produced";
  return enrichAgentFailureDetail(errs.slice(-3).join(" ").trim(), cli);
}

/**
 * The task id for a durable review session key (`review:<id>` → `<id>`).
 * Guards against keys that don't carry the prefix.
 */
function taskIdFromReviewKey(sessionKey: string): string {
  return sessionKey.startsWith(REVIEW_SESSION_ID_PREFIX)
    ? sessionKey.slice(REVIEW_SESSION_ID_PREFIX.length)
    : sessionKey;
}

/** Parse one stored review-report file (tracked or legacy cache mirror). */
function parseReviewReportFile(file: string, taskId: string): ReviewReport | null {
  let raw: string;
  try {
    raw = readFileSync(file, "utf8");
  } catch {
    return null;
  }
  const doc = parseDocument(raw);
  const str = (key: string): string => {
    const v = doc.data[key];
    return v === null || v === undefined ? "" : String(v);
  };
  const treeIdentity = str("tree_identity") || null;
  const timedOut = doc.data["timed_out"] === true || str("timed_out") === "true";
  const timeoutMinutesRaw = Number(str("timeout_minutes"));
  const timeoutMinutes =
    Number.isFinite(timeoutMinutesRaw) && timeoutMinutesRaw >= 1
      ? Math.floor(timeoutMinutesRaw)
      : undefined;
  return {
    id: str("task") || taskId,
    at: str("at"),
    agent: str("agent"),
    cli: str("cli"),
    model: str("model"),
    branch: str("branch"),
    state:
      str("state") === "failed" ? "failed" : str("state") === "incomplete" ? "incomplete" : "ok",
    ...(timedOut ? { timedOut: true } : {}),
    ...(timedOut && timeoutMinutes ? { timeoutMinutes } : {}),
    markdown: doc.body.trim(),
    ...(treeIdentity ? { treeIdentity } : {}),
  };
}

export class ReviewManager {
  private readonly completions = new Map<string, Promise<void>>();
  /** When each completion fence was taken (ms epoch), for the stale-entry reaper (#1083). */
  private readonly completionSince = new Map<string, number>();
  private readonly config: RepoOSConfig;
  private readonly emit: (e: RepoEvent) => void;
  private readonly runs = new Map<string, Run>();
  /**
   * Timeout retries spent on a task (#1019). The task frontmatter is the
   * durable record; this map makes the bound hold even before the live index
   * has observed the write, so one timeout can never become a retry loop.
   */
  private readonly timeoutRetries = new Map<string, number>();
  /** No-usable-report retries have their own persisted budget (#1108 review). */
  private readonly failedReportRetries = new Map<string, number>();
  /** Tasks the status guard just put back in `review`, by timestamp. */
  private readonly reverted = new Map<string, number>();
  /** AgentRunner to send auto-bounce messages to the engineer session. */
  private readonly runner?: AgentRunner;
  /**
   * Reflects a trusted write straight into the index (see server.ts's other
   * `applyFileChange(path, { guarded: true })` call sites). Without this the
   * revert below is only ever seen by the async file watcher, which under
   * load can fire the transition-into-review path twice for one write —
   * `claimRevert` is single-use, so the second, spurious firing starts a
   * second review the guard was supposed to prevent.
   */
  private readonly index?: LiveIndex;
  /**
   * Own logger rather than a constructor param (0187 review): the only call
   * site is `startServer`, and every review event is a task-lifecycle event —
   * it belongs on the same per-task log stream `logger.task()` already
   * writes to elsewhere, keyed by the same `config.root`.
   */
  private readonly logger: Logger;
  /** Database for recording review sessions. */
  private readonly db: RepoOSDb | null;
  /** Failure tl;dr trigger (#0570) — fire-and-forget diagnosis of `review-failed`. */
  private readonly onDiagnosableFailure?: (taskId: string, reason: string) => void;
  /** Server-owned, guarded UI evidence refresh used only for stale-only reports (#0772). */
  private readonly onStaleEvidenceRefresh?: (task: Task) => Promise<boolean>;
  /** Re-capture after `EVIDENCE-GAP-ONLY` reviews (#0831). */
  private readonly onEvidenceGapRepair?: (task: Task) => Promise<boolean>;
  /** Opt-in approval policy (#0686): fired when a run review finishes `good to go`. */
  private onCleanReviewVerdict?: (task: Task, report: ReviewReport) => void;
  /** Post-handoff checkpoint recovery (#0834): resume close-out after delta review. */
  private onCheckpointDeltaReviewVerdict?: (
    task: Task,
    report: ReviewReport,
    verdict: string,
  ) => void;

  constructor(
    config: RepoOSConfig,
    emit: (e: RepoEvent) => void,
    runner?: AgentRunner,
    index?: LiveIndex,
    onDiagnosableFailure?: (taskId: string, reason: string) => void,
    onStaleEvidenceRefresh?: (task: Task) => Promise<boolean>,
    onEvidenceGapRepair?: (task: Task) => Promise<boolean>,
  ) {
    this.config = config;
    this.emit = emit;
    this.runner = runner;
    this.index = index;
    this.onDiagnosableFailure = onDiagnosableFailure;
    this.onStaleEvidenceRefresh = onStaleEvidenceRefresh;
    this.onEvidenceGapRepair = onEvidenceGapRepair;
    this.logger = createLogger(config.root);
    this.db = getRepoOSDb(config.root);
  }

  /** Wire the approval-policy runner once server dependencies exist (#0686). */
  bindCleanReviewHandler(handler: (task: Task, report: ReviewReport) => void): void {
    this.onCleanReviewVerdict = handler;
  }

  bindCheckpointDeltaReviewHandler(
    handler: (task: Task, report: ReviewReport, verdict: string) => void,
  ): void {
    this.onCheckpointDeltaReviewVerdict = handler;
  }

  /** Whether an enabled review agent exists — the Agents page toggle. */
  enabled(): boolean {
    return resolveReviewer(this.config) !== null;
  }

  /**
   * Whether a review registration holds this task. An in-flight review is
   * tracked in the durable runner session (0288), so a review re-attached after
   * a reload still reads as running here. A registration with no live process
   * that has outlived the review timeout is stale: it is cleared first, so no
   * caller (route gate, watchdog, `review again`) is refused by it (#1083).
   */
  isRunning(taskId: string): boolean {
    this.reapStaleRegistration(taskId);
    return this.registration(taskId) !== null;
  }

  /**
   * How many reviews are in flight (the server's idle check).
   *
   * Count turns and completions once each, including adopted reviews whose
   * process has exited but whose report is still being stored. Counting the
   * runner separately would double-count adopted turns (0288 review round 2).
   * Stale registrations are reaped first so they cannot hold the idle check open.
   */
  runningCount(): number {
    const ids = new Set([...this.runs.keys(), ...this.completions.keys()]);
    for (const id of ids) this.reapStaleRegistration(id);
    return new Set([...this.runs.keys(), ...this.completions.keys()]).size;
  }

  /**
   * What holds a task's review registration, or null when nothing does. `live`
   * is whether a reviewer process (or its durable session, mid-finalize) still
   * exists — the signal that separates a real registration from a leaked one.
   */
  private registration(taskId: string): {
    since: number;
    pid: number | null;
    phase: RegistrationPhase;
  } | null {
    const run = this.runs.get(taskId);
    const fenced = this.completions.has(taskId);
    const key = this.reviewKey(taskId);
    // Nothing holds this task: answer without reconciling dead agents, which
    // reads the registry and probes pids (board reads call this once per task).
    const held = this.runner
      ? typeof this.runner.hasEntry === "function"
        ? this.runner.hasEntry(key)
        : this.runner.isRunning(key)
      : false;
    if (!run && !fenced && !held) return null;
    // A finalizing runner entry has already exited: it is not a live reviewer.
    const live = this.runner?.reviewProcessLive(key) ?? false;
    const entryPresent = this.runner?.isRunning(key) ?? false;
    const proc = live ? this.runner?.running().find((r) => r.id === key) : undefined;
    // A live process reports its own start time; otherwise the registration's.
    // Only a live registration reads this, so the reaper's age check is unaffected.
    const since =
      (proc ? Date.parse(proc.startedAt) : NaN) ||
      run?.startedAt ||
      this.completionSince.get(taskId) ||
      Date.now();
    const phase: RegistrationPhase = live
      ? "running"
      : fenced || entryPresent
        ? "finalizing"
        : "preparing";
    return { since, pid: proc && proc.pid > 0 ? proc.pid : null, phase };
  }

  /**
   * Clear a registration that has no live process once it is older than the
   * review timeout (#1083). A fresh one (still preparing, or finalizing a
   * just-finished turn) is left alone. Returns true when it cleared one.
   */
  private reapStaleRegistration(taskId: string): boolean {
    const reg = this.registration(taskId);
    if (!reg || reg.phase === "running") return false;
    if (Date.now() - reg.since <= reviewTimeoutMs(this.config)) return false;
    this.logger.task(
      taskId,
      "warn",
      "stale review registration cleared — no live reviewer process",
      {
        since: new Date(reg.since).toISOString(),
        phase: reg.phase,
      },
    );
    // A run still preparing has no process yet. Mark it cancelled before it is
    // dropped, so when its preparation resumes it stops rather than spawning.
    const run = this.runs.get(taskId);
    if (run) run.cancelled = true;
    this.dropRun(taskId, run);
    this.completions.delete(taskId);
    this.completionSince.delete(taskId);
    // A finalize that never settled leaves its runner entry behind. Drop it too,
    // or the runner would still refuse the next review for this task (#1083).
    this.runner?.abandonFinalizing(this.reviewKey(taskId));
    return true;
  }

  /**
   * Remove a run record and its timer, but only if it is still the registered
   * one. A resumed preparation that was cancelled must not delete a newer run
   * admitted after it (#1083).
   */
  private dropRun(taskId: string, run: Run | undefined): void {
    if (!run) return;
    if (run.timer) clearTimeout(run.timer);
    if (this.runs.get(taskId) === run) this.runs.delete(taskId);
  }

  /**
   * The refusal for a start request that finds a live registration. It names
   * what is running (pid, start time) so a human can tell a live reviewer from
   * a leaked one (#1083).
   */
  private refusalWhileRunning(taskId: string): string {
    const reg = this.registration(taskId);
    const since = reg ? new Date(reg.since).toISOString() : "unknown";
    const what =
      reg?.phase === "running"
        ? `pid ${reg.pid ?? "unknown"}`
        : reg?.phase === "finalizing"
          ? "reviewer exited, finalizing its report"
          : "preparing, no reviewer process yet";
    return `a review is already running for this task (${what}, since ${since})`;
  }

  /**
   * Claim the "this task is only back in `review` because the guard put it
   * there" marker, if it is fresh. The revert lands on disk as an ordinary
   * status change, so without this the trigger would start another review,
   * whose agent would move it to done again, forever.
   */
  claimRevert(taskId: string): boolean {
    const at = this.reverted.get(taskId);
    if (at === undefined) return false;
    this.reverted.delete(taskId);
    return Date.now() - at <= REVERT_CLAIM_MS;
  }

  /** Where a task's report lives. Derived cache — safe to delete. */
  path(taskId: string): string {
    return join(this.config.root, this.config.cacheDir, "reviews", `${taskId}.md`);
  }

  /** The stored report for a task, or null when none was ever written. */
  read(taskId: string): ReviewReport | null {
    const file = this.path(taskId);
    if (existsSync(file)) return parseReviewReportFile(file, taskId);
    // A fresh clone has no cache mirror: fall back to the newest tracked pass.
    const latest = listReviewPasses(this.config, taskId).at(-1);
    return latest ? parseReviewReportFile(latest.file, taskId) : null;
  }

  /** Stored report for one numbered pass (#0995 E4), or null when missing. */
  readPass(taskId: string, pass: number): ReviewReport | null {
    const file = findReviewPassFile(this.config, taskId, pass);
    return file ? parseReviewReportFile(file, taskId) : null;
  }

  /**
   * The synchronous gate both `run` and `send` share: is a review possible for
   * this task right now? Resolved before firing the async spawn so an HTTP
   * handler can answer "why not" without waiting for a prompt that will never
   * start.
   */
  async canRun(task: Task): Promise<{ ok: boolean; reason?: string }> {
    if (isEvidenceRefreshActive(task.id)) {
      return { ok: false, reason: "evidence refresh is in progress for this task" };
    }
    if (this.isRunning(task.id)) {
      return { ok: false, reason: this.refusalWhileRunning(task.id) };
    }
    if (task.hotfix) {
      return { ok: false, reason: "hotfix tasks skip diff-based review" };
    }
    const agent = resolveReviewerForTask(this.config, task);
    if (!agent) {
      return { ok: false, reason: "the review agent is disabled on the Agents page" };
    }
    const workdir = task.branch
      ? await getGitWorker(this.config.root).worktreePath(task.branch)
      : null;
    if (!workdir) {
      return { ok: false, reason: "the task has no worktree to review" };
    }
    return { ok: true };
  }

  /**
   * Same gate for a follow-up chat turn, which additionally needs a prior
   * conversation (a review must have run at least once).
   */
  async canSend(task: Task): Promise<{ ok: boolean; reason?: string }> {
    const base = await this.canRun(task);
    if (!base.ok) return base;
    if (!this.hasSession(task.id)) {
      return { ok: false, reason: "no review has run for this task — start a review first" };
    }
    return { ok: true };
  }

  /** Reserve before the first worker read, releasing skipped/failed starts. */
  private async prepareReview(
    taskId: string,
    mode: "run" | "chat",
    prepare: (run: Run) => Promise<ReviewRunResult>,
  ): Promise<ReviewRunResult> {
    const run: Run = { cancelled: false, mode, startedAt: Date.now() };
    this.runs.set(taskId, run);
    try {
      return await prepare(run);
    } finally {
      // A spawned turn owns a timeout and remains registered until completion.
      if (!run.timer && this.runs.get(taskId) === run) this.runs.delete(taskId);
    }
  }

  /**
   * Run the review agent against a task sitting in `review`.
   *
   * Skips silently (no event, no file) when the review agent is disabled or
   * the task has no worktree to inspect — "disabled means nothing happens" is
   * the contract, not "something happens quietly and fails".
   *
   * A fresh run every time: the reviewer conversation is reset, so the run is
   * a new assessment (the initial landing review, or a deliberate "Review
   * again"), never a continuation of the prior one (0110).
   */
  async run(task: Task, opts: ReviewRunOptions = {}): Promise<ReviewRunResult> {
    const trigger =
      opts.trigger ??
      (opts.manual ? REVIEW_RUN_TRIGGERS.EXPLICIT_AGAIN : REVIEW_RUN_TRIGGERS.STATUS_ENTER_REVIEW);
    if (isEvidenceRefreshActive(task.id)) {
      return { ok: false, reason: "evidence refresh is in progress for this task", trigger };
    }
    if (this.isRunning(task.id)) {
      return { ok: false, reason: this.refusalWhileRunning(task.id), trigger };
    }
    return this.prepareReview(task.id, "run", async (run) => {
      const stored = this.read(task.id);
      const auto = await decideReviewAutomation(
        this.config,
        task,
        stored as ReviewGuardReport | null,
        trigger,
      );
      if (auto.action === "skip") {
        this.logger.task(task.id, "info", `review skipped (${trigger}) — ${auto.reason}`);
        this.appendMarker(
          task.id,
          `review skipped (${reviewTriggerNote(trigger)}) — ${auto.reason}`,
        );
        if (auto.handBackToEngineer && stored) {
          const fresh = this.index?.getTask(task.id) ?? task;
          // Auto-bounce already moved open findings to the engineer; do not start a
          // second engineer turn from the same tree guard (#0865).
          if (fresh.status !== "active") {
            void this.handBackToEngineerForOpenFindings(task, stored).catch((err) => {
              console.error(
                `[repoos] uncaught error handing #${task.id} back to engineer: ${(err as Error).message}`,
              );
            });
          }
        }
        return { ok: false, skipped: true, reason: auto.reason, trigger };
      }
      const baseReviewer = resolveReviewerForTask(this.config, task);
      if (!baseReviewer) {
        this.logger.task(task.id, "info", "review skipped — agent disabled");
        return { ok: false, skipped: true, reason: "the review agent is disabled" };
      }
      // Automatic model routing (#0793): choose the reviewer configuration when
      // enabled. Off/shadow and human pins return the base reviewer unchanged,
      // and routing can never disable the review.
      let agent = baseReviewer;
      const baseBranch = (await getGitWorker(this.config.root).currentBranch()) ?? "main";
      const routed = await resolveRoutedAgent(
        { config: this.config },
        {
          role: "reviewer",
          task,
          base: baseReviewer,
          pinned:
            !!task.reviewAgentOverride ||
            !!task.reviewCliOverride ||
            isModelOverridePinned(task.reviewModelOverride),
          briefExtra: `Reviewing branch ${task.branch ?? "(none)"} against ${baseBranch}.`,
        },
      );
      if (routed.agent) agent = routed.agent;
      const workdir = task.branch
        ? await getGitWorker(this.config.root).worktreePath(task.branch)
        : null;
      if (!workdir) {
        this.logger.task(task.id, "info", "review skipped — no worktree", { branch: task.branch });
        return { ok: false, skipped: true, reason: "the task has no worktree to review" };
      }

      // Fresh run: drop any earlier conversation and its persisted copy so the
      // new report reads as a new assessment, not a continuation of the old one.
      this.resetReviewSession(task.id);

      run.agent = agent;
      this.emit({ type: "review", id: task.id, state: "running", at: now() });
      this.logger.task(task.id, "info", "review started", {
        agent: agent.name,
        cli: agent.cli,
        model: agent.model,
      });
      this.appendMarker(task.id, `review started — ${agent.name} (${agent.cli})`);

      const landable = await gatherLandable(this.config, task, this.read(task.id));
      const missionBase = reviewMission(task, agent, workdir, baseBranch, this.config, {
        handoffCheck: handoffCheckOutcomeForTask(this.config, task.id),
        uiVerification: await taskUiVerificationMode(this.config, task),
        landable,
        engineeringReportMatches: await engineeringReportMatchesReviewTree(
          this.config,
          task,
          workdir,
        ),
      });
      const uiNote = await this.uiVerificationSummary(task);
      const mission = uiNote
        ? `${missionBase}\n\n## Handoff UI verification (recorded at handoff)\n\n${uiNote}\n`
        : missionBase;
      // A cancel that landed before the spawn must not still start a run.
      if (run.cancelled) {
        this.dropRun(task.id, run);
        this.emit({ type: "review", id: task.id, state: "cancelled", at: now() });
        return { ok: false, skipped: true, reason: "review cancelled" };
      }
      this.spawnDurable(
        task.id,
        agent,
        mission,
        workdir,
        run,
        "run",
        undefined,
        this.reviewerSessionId(task),
      );
      return { ok: true };
    });
  }

  /**
   * Delta review after post-handoff engineer checkpoint recovery (#0834).
   * Does not replace the prior feature review at `approvedSha`.
   */
  async runCheckpointDelta(task: Task, approvedSha: string): Promise<ReviewRunResult> {
    if (this.isRunning(task.id)) {
      return { ok: false, reason: this.refusalWhileRunning(task.id) };
    }
    return this.prepareReview(task.id, "run", async (run) => {
      const baseReviewer = resolveReviewerForTask(this.config, task);
      if (!baseReviewer) {
        return { ok: false, skipped: true, reason: "the review agent is disabled" };
      }
      const workdir = task.branch
        ? await getGitWorker(this.config.root).worktreePath(task.branch)
        : null;
      if (!workdir) {
        return { ok: false, skipped: true, reason: "the task has no worktree to review" };
      }
      const baseBranch = (await getGitWorker(this.config.root).currentBranch()) ?? "main";
      let agent = baseReviewer;
      const routed = await resolveRoutedAgent(
        { config: this.config },
        {
          role: "reviewer",
          task,
          base: baseReviewer,
          pinned:
            !!task.reviewAgentOverride ||
            !!task.reviewCliOverride ||
            isModelOverridePinned(task.reviewModelOverride),
          briefExtra: `Delta review since approved handoff ${approvedSha.slice(0, 12)}.`,
        },
      );
      if (routed.agent) agent = routed.agent;

      this.resetReviewSession(task.id);
      run.agent = agent;
      run.checkpointDelta = true;
      this.emit({ type: "review", id: task.id, state: "running", at: now() });
      this.logger.task(task.id, "info", "checkpoint delta review started", {
        approvedSha,
        agent: agent.name,
      });
      this.appendMarker(
        task.id,
        `checkpoint delta review started — since ${approvedSha.slice(0, 8)}`,
      );

      const landable = await gatherLandable(this.config, task, this.read(task.id));
      const missionBase = reviewMission(task, agent, workdir, baseBranch, this.config, {
        handoffCheck: handoffCheckOutcomeForTask(this.config, task.id),
        uiVerification: await taskUiVerificationMode(this.config, task),
        deltaSinceApprovedSha: approvedSha,
        landable,
        engineeringReportMatches: await engineeringReportMatchesReviewTree(
          this.config,
          task,
          workdir,
        ),
      });
      const uiNote = await this.uiVerificationSummary(task);
      const mission = uiNote
        ? `${missionBase}\n\n## Handoff UI verification (recorded at handoff)\n\n${uiNote}\n`
        : missionBase;
      if (run.cancelled) {
        this.dropRun(task.id, run);
        this.emit({ type: "review", id: task.id, state: "cancelled", at: now() });
        return { ok: false, skipped: true, reason: "review cancelled" };
      }
      this.spawnDurable(
        task.id,
        agent,
        mission,
        workdir,
        run,
        "run",
        undefined,
        `${this.reviewerSessionId(task)}-checkpoint-delta`,
      );
      return { ok: true };
    });
  }

  /**
   * The stable id a fresh review pass runs under (#0639). It includes the pass
   * number so a deliberate "Review again" or a bounce starts a genuinely new
   * pi session (0110: a fresh assessment), while that pass's own chat turns
   * resume the same id. The base is the task + role, so a parse miss on the
   * launch still lands on a deterministic id rather than a cold session.
   */
  private reviewerSessionId(task: Task): string {
    return `${deterministicSessionId(task.id, "reviewer")}-${reviewPassesSoFar(task) + 1}`;
  }

  /**
   * Spawn (or re-start) a durable review turn in the AgentRunner and arm its
   * hard timeout. Completion is event-driven: `AgentRunner` fires `onReviewDone`
   * (0288), which lands in `handleReviewDone` — so a review that is in flight
   * across a server reload is finalized by the NEW process's `ReviewManager`
   * rather than dying with a `runPrompt` continuation.
   */
  private spawnDurable(
    taskId: string,
    agent: Agent,
    mission: string,
    workdir: string,
    run: Run,
    mode: "run" | "chat",
    humanEntry?: AgentOutputEntry,
    sessionId?: string,
  ): void {
    // A throwing spawn is a failed start like any other: it must release the
    // registration taken in `prepareReview`, not leave it to block the next
    // request (#1083).
    let started: StartResult | undefined;
    try {
      started = this.runner?.startReview(this.reviewKey(taskId), agent, mission, workdir, {
        reset: mode === "run",
        reviewKind: mode,
        humanEntry,
        ...(sessionId ? { sessionId } : {}),
      });
    } catch (error) {
      started = { ok: false, reason: (error as Error).message };
    }
    if (!started || !started.ok) {
      if (this.runs.get(taskId) === run) this.runs.delete(taskId);
      this.emit({
        type: "review",
        id: taskId,
        state: "failed",
        at: now(),
        error: started?.reason ?? "could not start the review",
      });
      this.appendMarker(taskId, `✗ review could not start: ${started?.reason ?? "unknown error"}`);
      this.logger.task(taskId, "error", "review failed to start", {
        error: started?.reason ?? "unknown",
      });
      return;
    }
    // A fresh spawn expresses fresh intent — drop any cancellation recorded by
    // an earlier (possibly pre-reload) abandon, so the new turn is not
    // instantly treated as cancelled.
    this.clearCancelled(taskId);
    run.timeoutMinutes = reviewTimeoutMinutes(this.config);
    run.timer = setTimeout(() => {
      run.timedOut = true;
      this.runner?.stop(this.reviewKey(taskId));
    }, run.timeoutMinutes * 60_000);
    run.timer.unref?.();
  }

  /**
   * Re-arm the hard review timeout for durable review sessions re-attached
   * from the previous server (0288). The spawning process's timer died with the
   * reload, so without this an adopted review could hang forever. Also registers
   * each adopted turn as a `Run` so cancellation and the run/chat mode keep
   * working across the handoff. Called once at boot, after the runner has
   * adopted still-alive review children.
   */
  armAdoptedTimeouts(): void {
    for (const r of this.runner?.running() ?? []) {
      if (!r.id.startsWith(REVIEW_SESSION_ID_PREFIX)) continue;
      const taskId = taskIdFromReviewKey(r.id);
      if (this.runs.has(taskId)) continue;
      const run: Run = {
        cancelled: this.isCancelled(taskId),
        startedAt: Date.now(),
        mode: this.runner?.reviewKindOf(r.id) ?? "run",
        timeoutMinutes: reviewTimeoutMinutes(this.config),
      };
      run.timer = setTimeout(
        () => {
          run.timedOut = true;
          this.runner?.stop(r.id);
        },
        (run.timeoutMinutes ?? reviewTimeoutMinutes(this.config)) * 60_000,
      );
      run.timer.unref?.();
      this.runs.set(taskId, run);
    }
  }

  /**
   * Re-spawn reviews that a real (non-reload) server shutdown killed. On
   * shutdown `handle.close()` runs `reviews.cancelAll()`, which SIGKILLs every
   * in-flight review agent (unlike the engineer, which is left running and
   * re-adopted by PID). The next boot's `adoptRunningAgents()` then finds
   * nothing to re-attach, so the task sits in `review` forever with a stale or
   * missing report. This closes that gap — the review equivalent of
   * `recoverPendingHandoffs()`.
   *
   * A task is re-reviewed when it is in `review`, has a reviewer enabled and a
   * worktree, is not already running/adopted, was not deliberately cancelled,
   * AND its stored report is missing or older than the branch's HEAD commit
   * (i.e. the engineer pushed a fix the report never saw). Runs are staggered
   * so a batch doesn't spawn every reviewer at once.
   *
   * Must be called AFTER the index has populated — it reads `index.getTasks()`.
   */
  async recoverInterruptedReviews(tasks: Task[]): Promise<void> {
    let delay = 0;
    for (const task of tasks) {
      if (task.status !== "review") continue;
      // #0657: an archived review task is parked — never auto-re-review it on
      // recovery, matching the watchdog/dispatch exclusions.
      if (task.isArchived) continue;
      if (this.isRunning(task.id)) continue;
      if (this.isCancelled(task.id)) continue;
      if (!task.branch) continue;
      if (!resolveReviewerForTask(this.config, task)) continue;
      const workdir = await getGitWorker(this.config.root).worktreePath(task.branch);
      if (!workdir) continue;

      const report = this.read(task.id);
      const currentIdentity = await reviewTreeIdentityForTask(this.config, task);
      let scheduleRecovery = !report;
      if (report?.state === "ok") {
        if (report.treeIdentity && currentIdentity && report.treeIdentity === currentIdentity) {
          const recoveryVerdict = parseVerdict(report.markdown);
          if (hasOpenReviewFindings(recoveryVerdict)) {
            void this.handBackToEngineerForOpenFindings(task, report).catch((err) => {
              console.error(
                `[repoos] recovery hand-back failed for #${task.id}: ${(err as Error).message}`,
              );
            });
          }
          continue;
        }
        if (!report.treeIdentity) {
          const headAtResult = await getGitWorker(this.config.root).runGit(
            workdir,
            ["log", "-1", "--format=%cI", "HEAD"],
            5_000,
          );
          const headAt = headAtResult.status === 0 ? headAtResult.stdout.trim() || null : null;
          scheduleRecovery =
            !report.at || (headAt !== null && Date.parse(report.at) < Date.parse(headAt));
        }
        if (!scheduleRecovery) continue;
      } else if (report && report.state !== "incomplete" && report.state !== "failed") {
        continue;
      } else if (report) {
        scheduleRecovery = true;
      }
      if (!scheduleRecovery) continue;

      this.appendMarker(
        task.id,
        report
          ? "re-reviewing — the previous review was interrupted and the branch has newer commits"
          : "re-reviewing — the previous review was interrupted before writing a report",
      );
      setTimeout(() => {
        // Guard again at fire time: a concurrent auto-review (engineer.exited)
        // or a human "Review again" may have started one in the interim.
        if (this.isRunning(task.id)) return;
        const fresh = this.index?.getTask(task.id) ?? task;
        if (fresh.status === "review" && !fresh.isArchived) {
          void this.run(fresh, { trigger: REVIEW_RUN_TRIGGERS.RECOVERY_INTERRUPTED });
        }
      }, delay).unref?.();
      delay += 3000;
    }
  }

  /** Durable review-turn completion hook (0288). */
  handleReviewDone(
    sessionKey: string,
    exitedCleanly = false,
    reviewKind?: "run" | "chat",
  ): Promise<void> {
    const taskId = taskIdFromReviewKey(sessionKey);
    const existing = this.completions.get(taskId);
    if (existing) return existing;
    // Publish the completion fence before any async work begins. This also
    // covers adopted turns that have no in-memory Run after a server reload.
    let resolve!: () => void;
    let reject!: (error: unknown) => void;
    const completion = new Promise<void>((done, failed) => {
      resolve = done;
      reject = failed;
    });
    this.completions.set(taskId, completion);
    this.completionSince.set(taskId, Date.now());
    // Release only the fence this call took: the reaper (#1083) may already
    // have cleared it, and a newer registration must not be dropped with it.
    const release = () => {
      if (this.completions.get(taskId) !== completion) return;
      this.runs.delete(taskId);
      this.completions.delete(taskId);
      this.completionSince.delete(taskId);
    };
    // Start immediately so synchronous cancellation/chat bookkeeping keeps its
    // ordering; the fence stays registered across every awaited worker read.
    void this.finalizeReviewDone(sessionKey, exitedCleanly, reviewKind).then(
      () => {
        release();
        resolve();
      },
      (error) => {
        release();
        reject(error);
      },
    );
    return completion;
  }

  private async finalizeReviewDone(
    sessionKey: string,
    exitedCleanly: boolean,
    reviewKind?: "run" | "chat",
  ): Promise<void> {
    const taskId = taskIdFromReviewKey(sessionKey);
    const run = this.runs.get(taskId);
    // The run/chat distinction and cancel state are persisted (reviewKind in
    // the durable registry, cancellation in the cancelled-marker file), so an
    // ADOPTED turn — whose `Run` record died with the previous process — is
    // finalized in the right mode and honoured if it was cancelled.
    const mode = reviewKind ?? run?.mode ?? "run";
    const cancelled = run?.cancelled ?? this.isCancelled(taskId);
    const timedOut = run?.timedOut ?? false;
    const checkpointDelta = run?.checkpointDelta ?? false;
    if (run) {
      if (run.timer) clearTimeout(run.timer);
    }

    if (cancelled) {
      this.clearCancelled(taskId);
      this.logger.task(taskId, "info", "review cancelled — task left review");
      this.emit({ type: "review", id: taskId, state: "cancelled", at: now() });
      return;
    }

    const task = this.index?.getTask(taskId) ?? null;
    // New runs retain an exact agent snapshot. On a post-reload completion,
    // the task file retains the per-task override, so never fall back to the
    // unrelated global reviewer.
    const agent = run?.agent ?? (task ? resolveReviewerForTask(this.config, task) : null);
    if (!task || !agent) {
      // Cannot finalize — no task/agent to build the report from (e.g. the task
      // was deleted). Surface it and leave the durable session intact.
      this.emit({
        type: "review",
        id: taskId,
        state: "failed",
        at: now(),
        error: "could not resolve the task or review agent after the review ran",
      });
      return;
    }

    const session = this.runner?.output(sessionKey) ?? null;
    const lines = session?.lines ?? [];

    if (mode === "run") {
      await this.finalizeRun(
        task,
        agent,
        lines,
        session,
        timedOut,
        checkpointDelta,
        run?.timeoutMinutes ?? reviewTimeoutMinutes(this.config),
      );
    } else {
      await this.finalizeChat(
        task,
        agent,
        lines,
        session,
        timedOut,
        run?.timeoutMinutes ?? reviewTimeoutMinutes(this.config),
      );
    }
  }

  /** Finalize a fresh review run from its durable session transcript. */
  private async finalizeRun(
    task: Task,
    agent: Agent,
    lines: AgentOutputEntry[],
    session: {
      accumulatedMs?: number;
      inputTokens?: number;
      outputTokens?: number;
      tokens?: number;
      costUsd?: number;
      createdAt?: string;
    } | null,
    timedOut: boolean,
    checkpointDelta = false,
    timeoutMinutes = reviewTimeoutMinutes(this.config),
  ): Promise<void> {
    const hasOutput = sessionHasUsableOutput(agent.cli, lines);
    const failure = classifyReviewRunFailure(timedOut, hasOutput);
    const ok = failure === "ok";
    const timeoutText = formatReviewTimeout(timeoutMinutes);
    const timeoutRetryScheduled = failure === "timeout" && this.canRetryTimedOutReview(task);
    const failedReportRetryScheduled =
      failure === "no-output" &&
      !this.isAutoRecoveryExcluded(task) &&
      this.failedReportRetryAttempts(task) <
        Math.max(0, Math.min(5, Math.floor(this.config.review?.failedReportRetries ?? 2)));
    const error =
      failure === "timeout"
        ? `the ${agent.cli} agent timed out after ${timeoutText}`
        : failure === "no-output"
          ? `the ${agent.cli} agent exited without output: ${sessionErrorText(lines, agent.cli)}`
          : undefined;
    const result: PromptResult = {
      ok,
      // The full raw transcript isn't kept; extract the report from the parsed
      // session so it is usable even after a reload rebuilt the transcript.
      output: ok ? extractReportFromSession(agent.cli, lines, "") : undefined,
      error,
      elapsedMs: session?.accumulatedMs ?? 0,
      inputTokens: session?.inputTokens,
      outputTokens: session?.outputTokens,
      totalTokens: session?.tokens,
      costUsd: session?.costUsd,
    };
    let reportText = result.output?.trim() ?? "";
    let clampReason: string | undefined;
    const hasReport = ok && reportText;
    if (hasReport) {
      const workdir = task.branch
        ? await getGitWorker(this.config.root).worktreePath(task.branch)
        : null;
      const verification = workdir
        ? await gatherReviewVerification(
            this.config,
            task,
            workdir,
            (await getGitWorker(this.config.root).currentBranch()) ?? "main",
          )
        : await gatherReviewVerificationWithoutWorktree(this.config, task);
      const applied = applyMechanicalReviewVerification(reportText, verification);
      reportText = applied.markdown;
      clampReason = applied.clampReason;
    }
    const environmentOnly = hasReport && reviewReportIsEnvironmentOnly(reportText);
    if (environmentOnly) {
      reportText = setReviewVerdictLine(reportText, "good to go");
    }
    const verdict = hasReport ? parseVerdict(reportText) : null;
    const state: ReviewReport["state"] = !hasReport ? "failed" : verdict ? "ok" : "incomplete";
    const timeoutRetryNote = timeoutRetryScheduled
      ? " An automatic retry will start shortly."
      : ` The automatic retry did not produce a report either; raise review.timeoutMinutes or choose a faster reviewer model, then use Review again.`;
    const body = !hasReport
      ? failure === "timeout"
        ? `Review timed out after ${timeoutText} before it produced a report.${timeoutRetryNote}`
        : `The review agent produced no report: ${error ?? "no report"}${failedReportRetryScheduled ? " An automatic retry will start shortly." : " Automatic retries are exhausted; human input is needed."}`
      : reportText;
    const treeIdentity = await reviewTreeIdentityForTask(this.config, task);
    const report: ReviewReport = {
      id: task.id,
      at: now(),
      agent: agent.name,
      cli: agent.cli,
      model: agent.model,
      branch: task.branch,
      state,
      ...(failure === "timeout" ? { timedOut: true, timeoutMinutes } : {}),
      markdown: body.slice(0, REPORT_CHARS),
      ...(clampReason ? { clampReason } : {}),
      ...(treeIdentity ? { treeIdentity } : {}),
      ...(environmentOnly ? { environmentOnly: true } : {}),
    };
    await this.write(report, task, timeoutRetryScheduled);
    const marker =
      state === "ok"
        ? "✓ review complete"
        : state === "incomplete"
          ? "⚠ review incomplete — no verdict in report"
          : failure === "timeout"
            ? `✗ review timed out after ${timeoutText} — no report${
                timeoutRetryScheduled ? "; retrying once automatically" : "; a human is needed"
              }`
            : `✗ review failed: ${error ?? "no report"}`;
    this.appendMarker(task.id, marker);
    if (state === "ok" || state === "incomplete") {
      this.resetReviewTimeoutRetries(task);
      this.resetFailedReportRetries(task);
    }
    if (state === "ok") {
      this.logger.task(task.id, "info", "review completed");
    } else if (state === "incomplete") {
      this.logger.task(task.id, "warn", "review incomplete — no parseable verdict");
      void this.scheduleIncompleteRetry(task);
    } else if (failure === "timeout" && timeoutRetryScheduled) {
      this.logger.task(task.id, "warn", "review timed out — retrying once", {
        timeoutMinutes,
      });
      this.scheduleTimeoutRetry(task, timeoutMinutes);
    } else if (failure === "no-output" && failedReportRetryScheduled) {
      const attempts = this.failedReportRetryAttempts(task) + 1;
      this.failedReportRetries.set(task.id, attempts);
      this.persistFailedReportRetries(task, attempts);
      this.appendMarker(
        task.id,
        `↻ automatically retrying review — previous pass produced no usable report (attempt ${attempts} of ${this.config.review?.failedReportRetries ?? 2})`,
      );
      const timer = setTimeout(() => {
        const current = this.index?.getTask(task.id) ?? task;
        if (
          !current ||
          current.status !== "review" ||
          this.isAutoRecoveryExcluded(current) ||
          current.needsInput
        )
          return;
        void this.run(current, { trigger: REVIEW_RUN_TRIGGERS.WATCHDOG_STUCK_REVIEW });
      }, 4_000);
      timer.unref?.();
    } else if (failure === "timeout") {
      this.logger.task(task.id, "error", "review timed out after its automatic retry", {
        timeoutMinutes,
      });
    } else {
      this.logger.task(task.id, "error", "review failed", { error: error ?? "no report" });
    }
    const sseState = state === "ok" ? "ready" : state === "incomplete" ? "incomplete" : "failed";
    this.emit({
      type: "review",
      id: task.id,
      state: sseState,
      at: report.at,
      ...(state === "failed" ? { error } : {}),
    });
    this.enforceStillInReview(task);

    // The review agent produced no report at all (crash, or a timeout whose
    // single automatic retry was already spent) — there's no verdict to
    // auto-bounce on and nothing for the engineer to act on, so bouncing would
    // just burn a round on silence. Escalate straight to a human, same as the
    // relevance-flag escalation below.
    if (
      state === "failed" &&
      !timeoutRetryScheduled &&
      !failedReportRetryScheduled &&
      !this.isAutoRecoveryExcluded(task) &&
      !task.needsInput
    ) {
      try {
        patchTaskFile(this.config, task.absPath, {
          needsInput: true,
          needsInputReason: "review-failed",
          needsInputDetail: error || undefined,
        });
        this.emit({
          type: "task.corrected",
          id: task.id,
          path: task.path,
          note: `Review agent failed to produce a report (${error ?? "unknown error"}) — needs a human to retry or investigate.`,
          at: now(),
        });
        // Schedule the tl;dr for this failure (#0570) — fire-and-forget, the
        // escalation above is already complete and must never wait on it.
        this.onDiagnosableFailure?.(task.id, "review-failed");
      } catch (err) {
        console.error(
          `[repoos] could not escalate failed review for #${task.id}: ${(err as Error).message}`,
        );
      }
    }

    // A review that finally comes back clean resolves the exact problem that
    // escalated this task to needsInput in the first place (the reviewer
    // crashing/timing out) — clear it so the task doesn't sit flagged forever
    // on a stale failure. Scoped to the reviewer-episode reasons (see
    // needsInputClearsOnSuccessfulReview): an unrelated needsInput (e.g. a CTO
    // policy question) must survive a review
    // that happens to succeed around the same time.
    if (state === "ok" && task.needsInput && needsInputClearsOnSuccessfulReview(task)) {
      try {
        patchTaskFile(this.config, task.absPath, { needsInput: false, needsInputReason: null });
      } catch (err) {
        console.error(
          `[repoos] could not clear stale needs_input for #${task.id}: ${(err as Error).message}`,
        );
      }
    }

    // Repeated review classes (#0872). Once a task has accumulated its
    // configured number of completed passes, the reviewer was told to open the
    // next report with a summary of the recurring bug classes; flag the task
    // for a human too. This is deliberately distinct from the auto-bounce
    // `review-rounds-exhausted` backstop: it counts every completed pass
    // (manual "Review again" included) rather than auto-bounces, and it fires
    // earlier so a human can decide before the loop burns another pass.
    if (
      state === "ok" &&
      verdict &&
      verdict !== "good to go" &&
      !checkpointDelta &&
      !environmentOnly
    ) {
      this.flagRepeatedReviewClasses(task);
    }

    // Auto-bounce if review is ok and verdict is not "good to go"
    // Fire-and-forget (don't await) so the review completion isn't delayed.
    //
    // A stale-only failure is the one exception (#0766): the change itself is
    // fine — only the handoff evidence is old — so bouncing the engineer would
    // burn a paid turn on nothing. It stays in review. When the automatic
    // recovery below is enabled the server refreshes the evidence and
    // re-reviews; otherwise the human uses the "Refresh evidence" action
    // (TaskCard.vue, shown on review). `autoBounce` is the only path here that
    // moves the task out of review, so skipping it leaves the status untouched.
    // Every other non-good verdict still bounces exactly as before, and this is
    // independent of the auto-refresh setting: a stale-only failure never
    // bounces.
    const autoRefreshStaleEvidence =
      shouldAutoRefreshStaleEvidence(this.config, reportText, verdict) &&
      !!this.onStaleEvidenceRefresh;
    const evidenceGapOnly = isEvidenceGapOnlyReview(reportText, verdict);
    if (state === "ok" && verdict && !environmentOnly) {
      if (verdict !== "good to go") {
        if (checkpointDelta) {
          this.afterCompletion(task.id, () =>
            this.onCheckpointDeltaReviewVerdict?.(task, report, verdict),
          );
        }
        if (!isStaleEvidenceOnlyReview(reportText, verdict) && !evidenceGapOnly) {
          this.autoBounce(task, report, verdict, session?.createdAt).catch((err) => {
            console.error(
              `[repoos] uncaught error in auto-bounce for #${task.id}: ${(err as Error).message}`,
            );
          });
        }
      } else {
        clearEvidenceGapRepairAttempts(this.config, task.id);
        if (checkpointDelta) {
          this.afterCompletion(task.id, () =>
            this.onCheckpointDeltaReviewVerdict?.(task, report, verdict),
          );
        } else {
          this.afterCompletion(task.id, () => this.onCleanReviewVerdict?.(task, report));
        }
      }
    }

    // Record the review session to the database
    this.recordReviewSession(task.id, agent, result, report.at, state === "ok");
    // Track every completed review pass with a parseable verdict (not failed,
    // empty, or incomplete output) so the badge D/R counters reflect reality.
    // See review_rounds
    // (auto-bounce bookkeeping, capped at MAX_AUTO_REVIEW_ROUNDS) vs
    // review_passes (all successful passes).
    if (state === "ok" && !environmentOnly) this.bumpReviewPasses(task);

    // Automatic stale-only recovery (#0772). Deferred to the next macrotask so
    // the review-completion path (SSE, session recording) finishes first and
    // the run is no longer registered as in flight — the refresh revalidates
    // live runs under its own locks anyway. The refresh callback itself takes
    // the same locks every engineer/review start takes, so a task that moved on
    // in the meantime is left alone.
    if (autoRefreshStaleEvidence) {
      setTimeout(() => {
        void this.refreshStaleEvidenceAndRereview(task);
      }, 0).unref?.();
    }
    if (evidenceGapOnly && state === "ok" && this.onEvidenceGapRepair) {
      setTimeout(() => {
        void this.repairEvidenceGapAndMaybeRereview(task, reportText);
      }, 0).unref?.();
    }
  }

  /** Close-out callbacks must observe the stored report and a released review fence. */
  private afterCompletion(taskId: string, callback: () => void): void {
    void (this.completions.get(taskId) ?? Promise.resolve()).then(callback).catch((err) => {
      this.logger.task(taskId, "error", `Review follow-up failed: ${(err as Error).message}`);
    });
  }

  private async repairEvidenceGapAndMaybeRereview(task: Task, reportText: string): Promise<void> {
    try {
      const refreshed = await this.onEvidenceGapRepair?.(task);
      if (refreshed) {
        const current = this.index?.getTask(task.id) ?? task;
        if (current.status === "review" && !current.isArchived) {
          this.logger.task(
            task.id,
            "info",
            "evidence-gap repair captured; starting one new review",
          );
          void this.run(current, { trigger: REVIEW_RUN_TRIGGERS.EVIDENCE_GAP_REREVIEW });
        }
        return;
      }
      const attempts = incrementEvidenceGapRepairAttempts(this.config, task.id);
      if (attempts < MAX_EVIDENCE_GAP_REPAIR_ATTEMPTS) {
        // A reviewer may flag a diagnosed headless runner for one reconsideration
        // of labelled alternative evidence after the first failed repair.
        const current = this.index?.getTask(task.id) ?? task;
        if (
          hasHeadlessRunnerEvidence(reportText) &&
          current.status === "review" &&
          !current.isArchived
        ) {
          void this.run(current, { trigger: REVIEW_RUN_TRIGGERS.EVIDENCE_GAP_REREVIEW });
        }
        return;
      }
      const current = this.index?.getTask(task.id) ?? task;
      if (current.needsInput && current.needsInputReason === "evidence-gap-exhausted") return;
      const detail = evidenceGapSummary(reportText);
      try {
        patchTaskFile(this.config, task.absPath, {
          needsInput: true,
          needsInputReason: "evidence-gap-exhausted",
          needsInputDetail: detail,
        });
      } catch (err) {
        console.error(
          `[repoos] could not flag evidence-gap exhaustion for #${task.id}: ${(err as Error).message}`,
        );
      }
      this.emit({
        type: "task.corrected",
        id: task.id,
        path: task.path,
        note: `Handoff evidence is still missing after ${MAX_EVIDENCE_GAP_REPAIR_ATTEMPTS} automatic re-captures — human needed.`,
        at: now(),
      });
    } catch (err) {
      this.logger.task(
        task.id,
        "warn",
        `automatic evidence-gap repair failed: ${(err as Error).message}`,
      );
    }
  }

  /**
   * Refresh stale evidence for a stale-only review and start exactly one new
   * review (#0772). The refresh callback owns the locking and revalidates the
   * task's status and live runs; this only re-reads the task and re-reviews when
   * the refresh reported success and the task is still a live review.
   */
  private async refreshStaleEvidenceAndRereview(task: Task): Promise<void> {
    try {
      const refreshed = await this.onStaleEvidenceRefresh?.(task);
      if (!refreshed) return;
      const current = this.index?.getTask(task.id) ?? task;
      if (current.status === "review" && !current.isArchived) {
        this.logger.task(task.id, "info", "stale-only evidence refreshed; starting one new review");
        void this.run(current, { trigger: REVIEW_RUN_TRIGGERS.STALE_EVIDENCE_REREVIEW });
      }
    } catch (err) {
      this.logger.task(
        task.id,
        "warn",
        `automatic stale-evidence refresh failed: ${(err as Error).message}`,
      );
    }
  }

  /**
   * Increment the `review_passes` frontmatter counter. Unlike `review_rounds`
   * (which counts only auto-bounced rounds and caps at MAX_AUTO_REVIEW_ROUNDS),
   * this counts every completed review pass — auto and manual ("Review again")
   * alike — so the UI badge (`D# · R#`) matches the true number of review
   * sessions.
   *
   * The write also bumps `updated_at` (a field the live index's `diff()`
   * watches, since it omits `extra`) and commits the file, so the drawer's
   * badge refreshes live and `main` stays clean/mergeable. Best-effort, never
   * fails.
   */
  private bumpReviewPasses(task: Task): void {
    try {
      const raw = readFileSync(task.absPath, "utf8");
      const doc = parseDocument(raw);
      const current = doc.data.review_passes as number | undefined;
      const passes =
        typeof current === "number" && Number.isFinite(current)
          ? Math.max(0, Math.floor(current))
          : 0;
      doc.data.review_passes = passes + 1;
      doc.data.updated_at = utcTimestamp();
      const keys = Object.keys(doc.data).filter((k) => k !== "review_passes" && k !== "updated_at");
      keys.unshift("updated_at", "review_passes");
      writeFileSync(task.absPath, serializeDocument(doc.data, `\n${doc.body}\n`, keys));
      commitTaskFile(this.config.root, task.absPath, `docs(${task.id}): update task`);
    } catch (err) {
      console.error(
        `[repoos] could not update review_passes for #${task.id}: ${(err as Error).message}`,
      );
    }
  }

  /** Record a review session to the database. Best-effort, never fails. */
  private recordReviewSession(
    taskId: string,
    agent: Agent,
    result: PromptResult,
    completedAt: string,
    success: boolean,
  ): void {
    if (!this.db) return;
    try {
      const sessionId = `review:${taskId}-${completedAt}`;
      const elapsedMs = result.elapsedMs ?? 0;
      const { costUsd, costSource } = reviewUsage(agent, result);
      this.db.upsertSession({
        sessionId,
        sessionType: "reviewer",
        taskId,
        agent: agent.name,
        model: agent.model,
        codingAgent: agent.cli,
        startedAt: new Date(Date.parse(completedAt) - elapsedMs).toISOString(),
        endedAt: completedAt,
        elapsedMs,
        inputTokens: result.inputTokens ?? undefined,
        outputTokens: result.outputTokens ?? undefined,
        totalTokens: result.totalTokens ?? undefined,
        cacheReadTokens: result.cacheReadTokens ?? undefined,
        cacheCreationTokens: result.cacheCreationTokens ?? undefined,
        turns: result.turns ?? undefined,
        costUsd,
        costSource,
        status: success ? "finished" : "errored",
        lastActivityAt: completedAt,
      });
    } catch {
      // Database recording is best-effort and must never crash.
    }
  }

  /**
   * Send a follow-up chat turn to the reviewer. The human's message joins the
   * reviewer conversation (never the engineer session), and the reviewer's
   * answer streams into the same conversation. Chat turns do not overwrite the
   * stored report — the verdict callout keeps describing the last full review.
   */
  async send(task: Task, text: string): Promise<ReviewRunResult> {
    if (this.isRunning(task.id)) {
      return { ok: false, reason: this.refusalWhileRunning(task.id) };
    }
    return this.prepareReview(task.id, "chat", async (run) => {
      const agent = resolveReviewerForTask(this.config, task);
      if (!agent) {
        return { ok: false, reason: "the review agent is disabled" };
      }
      const workdir = task.branch
        ? await getGitWorker(this.config.root).worktreePath(task.branch)
        : null;
      if (!workdir) {
        return { ok: false, reason: "the task has no worktree to review" };
      }
      const baseBranch = (await getGitWorker(this.config.root).currentBranch()) ?? "main";

      // The human's message starts the turn and streams into the reviewer
      // conversation under `review:<taskId>`.
      this.emitHumanEntry(task.id, { type: "human", text });

      run.agent = agent;
      this.emit({ type: "review", id: task.id, state: "running", at: now() });

      const mission = reviewFollowupMission(
        task,
        agent,
        workdir,
        baseBranch,
        text,
        this.read(task.id),
        this.config,
      );
      if (run.cancelled) {
        this.dropRun(task.id, run);
        this.emit({ type: "review", id: task.id, state: "cancelled", at: now() });
        return { ok: false, skipped: true, reason: "review cancelled" };
      }
      const humanEntry: AgentOutputEntry = { type: "human", text };
      this.spawnDurable(task.id, agent, mission, workdir, run, "chat", humanEntry);
      return { ok: true };
    });
  }

  /** Finalize a follow-up chat turn from its durable session transcript. */
  private finalizeChat(
    task: Task,
    agent: Agent,
    lines: AgentOutputEntry[],
    session: {
      accumulatedMs?: number;
      inputTokens?: number;
      outputTokens?: number;
      tokens?: number;
      costUsd?: number;
    } | null,
    timedOut: boolean,
    timeoutMinutes = reviewTimeoutMinutes(this.config),
  ): void {
    const hasOutput = sessionHasUsableOutput(agent.cli, lines);
    const failure = classifyReviewRunFailure(timedOut, hasOutput);
    const ok = failure === "ok";
    const error =
      failure === "timeout"
        ? `the ${agent.cli} agent timed out after ${formatReviewTimeout(timeoutMinutes)}`
        : failure === "no-output"
          ? `the ${agent.cli} agent exited without output: ${sessionErrorText(lines, agent.cli)}`
          : undefined;
    const result: PromptResult = {
      ok,
      output: ok ? extractReportFromSession(agent.cli, lines, "") : undefined,
      error,
      elapsedMs: session?.accumulatedMs ?? 0,
      inputTokens: session?.inputTokens,
      outputTokens: session?.outputTokens,
      totalTokens: session?.tokens,
      costUsd: session?.costUsd,
    };
    const completedAt = now();
    const success = result.ok;

    if (!result.ok) {
      this.appendMarker(
        task.id,
        `✗ the reviewer could not answer: ${result.error ?? "unknown error"}`,
      );
      this.emit({
        type: "review",
        id: task.id,
        state: "failed",
        at: completedAt,
        ...(result.error ? { error: result.error } : {}),
      });
      this.enforceStillInReview(task);
      this.recordReviewChatTurn(task.id, agent, result, completedAt, false);
      return;
    }

    this.emit({ type: "review", id: task.id, state: "ready", at: completedAt });
    this.enforceStillInReview(task);
    this.recordReviewChatTurn(task.id, agent, result, completedAt, true);
  }

  /** Record a review chat turn to the database. Best-effort, never fails. */
  private recordReviewChatTurn(
    taskId: string,
    agent: Agent,
    result: PromptResult,
    completedAt: string,
    success: boolean,
  ): void {
    if (!this.db) return;
    try {
      const sessionId = `review:${taskId}-chat-${completedAt}`;
      const elapsedMs = result.elapsedMs ?? 0;
      const { costUsd, costSource } = reviewUsage(agent, result);
      this.db.upsertSession({
        sessionId,
        sessionType: "reviewer",
        taskId,
        agent: agent.name,
        model: agent.model,
        codingAgent: agent.cli,
        startedAt: new Date(Date.parse(completedAt) - elapsedMs).toISOString(),
        endedAt: completedAt,
        elapsedMs,
        inputTokens: result.inputTokens ?? undefined,
        outputTokens: result.outputTokens ?? undefined,
        totalTokens: result.totalTokens ?? undefined,
        cacheReadTokens: result.cacheReadTokens ?? undefined,
        cacheCreationTokens: result.cacheCreationTokens ?? undefined,
        turns: result.turns ?? undefined,
        costUsd,
        costSource,
        status: success ? "finished" : "errored",
        lastActivityAt: completedAt,
      });
    } catch {
      // Database recording is best-effort and must never crash.
    }
  }

  /** The retained reviewer conversation for a task, or [] when none exists. */
  session(taskId: string): AgentOutputEntry[] {
    const session = this.runner?.output(this.reviewKey(taskId));
    if (session) return session.lines;
    return [];
  }

  /**
   * Abandon a task's review: kill the child if one is running and mark the run
   * cancelled so it writes nothing. Called when the task leaves `review` by a
   * human route (the close-out, a status change from the API), where both the
   * report and the status guard have stopped being relevant — and where the
   * worktree is about to be removed out from under the child.
   */
  cancel(taskId: string): void {
    const run = this.runs.get(taskId);
    const key = this.reviewKey(taskId);
    if (!run && !this.completions.has(taskId) && !this.runner?.isRunning(key)) return;
    if (run) run.cancelled = true;
    // Persist the cancellation so it survives a reload: an adopted review whose
    // `Run` record died with the previous process must still finalize as
    // "cancelled", never as a spurious failed report (0288).
    this.markCancelled(taskId);
    // Stop the durable child by PID (works for adopted, proc-less, entries too).
    try {
      this.runner?.stop(key);
    } catch {
      /* already gone */
    }
    // Drop the runner entry of a finalize whose child already exited (#1083).
    this.runner?.abandonFinalizing(key);
    // Drop the run now, even when the child is already gone and will never
    // report its exit (#1083). A live child still finalizes as cancelled through
    // the marker above. A completion fence is left alone: its own finalize
    // releases it, and the reaper clears it if that finalize never settles.
    this.dropRun(taskId, run);
  }

  /** Cancel every in-flight review (server shutdown). */
  cancelAll(): void {
    for (const id of [...this.runs.keys()]) this.cancel(id);
    // Also stop adopted review sessions re-attached after a reload (0288).
    for (const r of this.runner?.running() ?? []) {
      if (r.id.startsWith(REVIEW_SESSION_ID_PREFIX))
        this.cancel(r.id.slice(REVIEW_SESSION_ID_PREFIX.length));
    }
  }

  // ---- Durable "cancelled review" marker (0288) ----
  //
  // `this.runs` is per-server-process bookkeeping that dies on a reload. A
  // human abandoning a review (task leaving `review`, server shutdown) records
  // the task in a small durable marker file so that even an ADOPTED review —
  // re-attached by the next process with no `Run` record — finalizes as
  // cancelled rather than writing a spurious failed report.

  private cancelledFilePath(): string {
    return join(this.config.root, this.config.cacheDir, "reviews", ".cancelled.json");
  }

  private readCancelled(): Set<string> {
    try {
      const raw = readFileSync(this.cancelledFilePath(), "utf8");
      const parsed = JSON.parse(raw) as { taskIds?: string[] };
      return new Set(Array.isArray(parsed.taskIds) ? parsed.taskIds : []);
    } catch {
      return new Set();
    }
  }

  private writeCancelled(ids: Set<string>): void {
    try {
      const file = this.cancelledFilePath();
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify({ taskIds: [...ids] }));
    } catch {
      /* best-effort — a lost marker only risks a spurious failed report */
    }
  }

  private isCancelled(taskId: string): boolean {
    return this.readCancelled().has(taskId);
  }

  private markCancelled(taskId: string): void {
    const ids = this.readCancelled();
    ids.add(taskId);
    this.writeCancelled(ids);
  }

  private clearCancelled(taskId: string): void {
    const ids = this.readCancelled();
    if (!ids.has(taskId)) return;
    ids.delete(taskId);
    this.writeCancelled(ids);
  }

  /**
   * Send open findings to the engineer without starting another review (#0865).
   * Idempotent while the engineer is already running on an `active` task.
   */
  private async handBackToEngineerForOpenFindings(task: Task, report: ReviewReport): Promise<void> {
    if (!this.runner) return;
    const fresh = this.index?.getTask(task.id) ?? task;
    if (fresh.status !== "review" && fresh.status !== "active") return;
    if (this.runner.isRunning(fresh.id)) return;
    const verdict = parseVerdict(report.markdown);
    if (!verdict || verdict === "good to go") return;
    await this.autoBounce(task, report, verdict, undefined, { incrementRound: false });
  }

  /**
   * Flag a task for a human once it has exceeded its review-pass budget
   * (#0872). The reviewer's next report already carries the repeated-class
   * summary; this makes the same signal visible on the board. Distinct from
   * `review-rounds-exhausted`, which counts only auto-bounces and is capped.
   */
  private flagRepeatedReviewClasses(task: Task): void {
    const threshold = reviewHumanFlagThreshold(this.config);
    const priorPasses = reviewPassesSoFar(task);
    if (priorPasses < threshold) return;
    // Re-read the file rather than trusting the pre-run snapshot: this review
    // may already have cleared a stale flag above, and a different (e.g. CTO)
    // flag must survive. Re-flagging our own reason refreshes the pass count.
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
      /* fall back to the snapshot — best-effort flag, never fails the review */
    }
    if (current.needsInput) {
      if (
        current.needsInputReason !== "review-human-attention" &&
        !needsInputClearsOnSuccessfulReview(current)
      ) {
        return;
      }
    }
    const detail =
      `Review pass ${priorPasses + 1} still found issues (human flag after ${threshold} passes). ` +
      "The reviewer was asked to summarise the repeated bug classes — read the newest report and " +
      "decide whether to keep iterating or rescope.";
    try {
      patchTaskFile(this.config, current.absPath, {
        needsInput: true,
        needsInputReason: "review-human-attention",
        needsInputDetail: detail,
      });
      this.emit({
        type: "task.corrected",
        id: current.id,
        path: current.path,
        note: `Review pass ${priorPasses + 1}: repeated classes flagged for a human after ${threshold} passes.`,
        at: now(),
      });
    } catch (err) {
      console.error(
        `[repoos] could not flag repeated review classes for #${task.id}: ${(err as Error).message}`,
      );
    }
  }

  /**
   * Auto-bounce logic: if the verdict is "needs some work" or "back to the
   * drawing board" and we haven't exceeded the max rounds, send the findings
   * back to the engineer session and increment the review_rounds counter.
   */
  private async autoBounce(
    task: Task,
    report: ReviewReport,
    verdict: string,
    reviewStartedAt?: string,
    opts: { incrementRound?: boolean } = {},
  ): Promise<void> {
    const incrementRound = opts.incrementRound !== false;
    if (!this.runner || verdict === "good to go") {
      return;
    }
    if (verdict !== "needs some work" && verdict !== "back to the drawing board") {
      return;
    }

    // A relevance flag means the task itself is the problem, not the diff —
    // bouncing back to the engineer to "fix" an obsolete task just burns a
    // review round on nothing. Escalate to a human instead.
    const relevance = parseRelevance(report.markdown);
    if (relevance && relevance !== "still relevant") {
      const note = `Reviewer flagged this task's relevance as "${relevance}" — needs a human scoping decision, not further engineering. See the review report.`;
      this.emit({
        type: "task.corrected",
        id: task.id,
        path: task.path,
        note,
        at: now(),
      });
      console.log(`[repoos] auto-bounce skipped for #${task.id}: relevance=${relevance}`);
      return;
    }

    const engineerSession = this.runner.output(task.id);

    // Get current review_rounds count
    let reviewRounds = task.extra?.review_rounds as number | undefined;
    if (typeof reviewRounds !== "number") reviewRounds = 0;

    // Check if we've exceeded the max rounds
    if (reviewRounds >= MAX_AUTO_REVIEW_ROUNDS) {
      const note = `The reviewer sent this back to the engineer ${MAX_AUTO_REVIEW_ROUNDS} times and still found issues. Human review needed.`;
      // The indexed task passed into autoBounce is refreshed after dismissal.
      // Compare the live activity log with this durable review session's start
      // time so only a dismissal during this review suppresses the escalation.
      // Keep this read and the patch below synchronous so a same-process HTTP
      // dismissal cannot interleave between the check and write.
      let current: Task;
      try {
        current = parseTask({
          content: readFileSync(task.absPath, "utf8"),
          absPath: task.absPath,
          root: this.config.root,
          defaultStatus: this.config.defaultStatus,
          defaultAssignee: this.config.defaultAssignee,
        });
        const startedAtMs = reviewStartedAt ? Date.parse(reviewStartedAt) : Number.NaN;
        // Task activity timestamps have one-second precision; round the
        // session timestamp down to the same precision before comparing.
        const dismissalCutoffMs = Math.floor(startedAtMs / 1000) * 1000;
        const dismissedDuringRun =
          Number.isFinite(startedAtMs) &&
          current.body.split("\n").some((line) => {
            const match = line.match(NEEDS_INPUT_DISMISSED_LINE_RE);
            return Boolean(match && Date.parse(match[1]) >= dismissalCutoffMs);
          });
        if (dismissedDuringRun) {
          console.log(
            `[repoos] exhausted review flag dismissed during review for #${task.id}; leaving it cleared`,
          );
          // Visible on the task itself, not just the server log (#0546
          // review suggestion) — the dismiss's own activity line already
          // says a human acted; this says why the flag didn't come right
          // back, which is the whole point of the suppression.
          try {
            const recorded = parseTask({
              content: readFileSync(task.absPath, "utf8"),
              absPath: task.absPath,
              root: this.config.root,
              defaultStatus: this.config.defaultStatus,
              defaultAssignee: this.config.defaultAssignee,
            });
            recordChange(
              recorded,
              "exhausted-review flag left cleared: dismissed during this review",
            );
            writeFileSync(task.absPath, serializeTask(recorded));
            commitTaskFile(this.config.root, task.absPath, `docs(${task.id}): update task`);
          } catch (err) {
            console.error(
              `[repoos] could not record suppression note for #${task.id}: ${(err as Error).message}`,
            );
          }
          return;
        }
      } catch (err) {
        console.error(
          `[repoos] could not check dismissal before flagging #${task.id}: ${(err as Error).message}`,
        );
        // Fail SAFE, not silent (#0546 review): a parse/read error on the
        // dismissal check must not quietly drop the whole escalation — fall
        // through and flag from the pre-run `task` snapshot, exactly what
        // the code always did before this suppression existed. Worst case
        // this re-raises a flag a human just dismissed — the ORIGINAL bug
        // this task exists to fix, not a new one — which is far better than
        // an exhausted-rounds task silently sitting in review with no
        // signal at all because a transient read glitch hit this catch.
        current = task;
      }
      // Nothing is running or retrying from here on, so say so on the task
      // instead of leaving it silently parked in review. Preserve any current
      // needs_input flag with a different cause. An underspecified flag is a
      // body-quality signal, not a review-episode signal — let exhausted rounds
      // take priority.
      if (
        !current.needsInput ||
        needsInputClearsOnSuccessfulReview(current) ||
        current.needsInputReason === UNDERSPECIFIED_NEEDS_INPUT_REASON
      ) {
        const verdictDetail = verdictSummaryForNeedsInput(report.markdown);
        try {
          patchTaskFile(this.config, task.absPath, {
            needsInput: true,
            needsInputReason: "review-rounds-exhausted",
            needsInputDetail: verdictDetail,
          });
        } catch (err) {
          console.error(
            `[repoos] could not flag exhausted review rounds for #${task.id}: ${(err as Error).message}`,
          );
        }
      }
      this.emit({
        type: "task.corrected",
        id: task.id,
        path: task.path,
        note,
        at: now(),
      });
      console.log(`[repoos] auto-bounce max rounds reached for #${task.id}`);
      return;
    }

    // Extract the report sections
    const sections = extractReviewReportSections(report.markdown);
    const messageParts: string[] = [];
    messageParts.push(
      `The automated review found the following (review round ${reviewRounds + 1}):`,
    );
    messageParts.push("");
    // #0762: name the mechanical clamp explicitly and up front, so an engineer
    // without drawer access can see WHY a clean agent verdict came back as
    // `needs some work` and act on it directly.
    if (report.clampReason) {
      messageParts.push("## Why this was sent back");
      messageParts.push(
        `Automated verification clamped the reviewer's verdict: ${report.clampReason}`,
      );
      messageParts.push("");
    }

    const findings = reviewFindingsMessage(report.markdown);
    if (findings) messageParts.push(findings);

    messageParts.push(
      `Please fix the issues and re-handoff to review (review round ${reviewRounds + 2}).`,
    );
    const message = messageParts.join("\n");

    // Start the engineer before changing the task state. If the session cannot
    // resume, leaving the task in review is honest and does not consume a
    // review round. Once it does start, the task MUST leave review: otherwise
    // Move to done is blocked by a real engineer process that the board still
    // presents as sign-off-ready (#0239).
    try {
      const agent = resolveReviewerForTask(this.config, task);
      if (!agent) return;

      // Get the engineer agent
      const { resolveAgentForTask } = await import("./agents.js");
      const baseEngineer = resolveAgentForTask(this.config, task);
      if (!baseEngineer) return;

      // Automatic model routing on handback (#0793): compare continuing the
      // existing engineer configuration with switching or escalating, using the
      // findings and attempt history. Infrastructure / gate-setup failures are
      // never attributed to the model. The decision is recorded either way.
      const priorSwitches =
        typeof task.extra?.routing_switches === "number" ? task.extra.routing_switches : 0;
      const priorEscalations =
        typeof task.extra?.routing_escalations === "number" ? task.extra.routing_escalations : 0;
      const routed = await resolveRoutedAgent(
        { config: this.config },
        {
          role: "engineer",
          task,
          base: baseEngineer,
          pinned:
            isModelOverridePinned(task.modelOverride) || !!task.cliOverride || !!task.agentOverride,
          briefExtra:
            `Review round ${reviewRounds + 1} findings:\n` +
            `Bugs:\n${sections.bugs ?? "(none)"}\n` +
            `Edge cases:\n${sections.edgeCases ?? "(none)"}`,
          handback: {
            findings: {
              bugs: !!sections.bugs,
              edgeCases: !!sections.edgeCases,
              suggestions: !!sections.suggestions,
              blocking: true,
            },
            // A mechanical clamp is a gate/verification failure, not the model's.
            failureKind: report.clampReason ? "gate-setup" : "review-findings",
            attempts: reviewRounds,
            switches: priorSwitches,
            escalations: priorEscalations,
          },
        },
      );
      // A cross-harness switch cannot safely resume the engineer's session id,
      // so only a same-harness model change is applied to the resume turn. The
      // decision record still shows the recommendation and why it was kept.
      let engineerAgent = routed.agent ?? baseEngineer;
      if (engineerAgent.cli !== baseEngineer.cli) engineerAgent = baseEngineer;

      let sent = engineerSession
        ? this.runner.send(task.id, message, engineerAgent, { skipBoardDivergence: true })
        : { ok: false as const, reason: "engineer session is not resumable" };
      const workdir = task.branch
        ? await getGitWorker(this.config.root).worktreePath(task.branch)
        : null;
      if (!sent.ok && task.branch && workdir) {
        const started = this.runner.start(task, task.branch, engineerAgent, {
          cwd: workdir,
          resumePreamble: message,
          freshSession: !engineerSession,
        });
        sent = started.ok ? { ok: true as const, pid: started.pid } : started;
      }
      if (!sent.ok) {
        const note = `Auto-bounce could not start the engineer: ${sent.reason ?? "unknown error"}`;
        this.emit({
          type: "task.corrected",
          id: task.id,
          path: task.path,
          note,
          at: now(),
        });
        console.log(`[repoos] auto-bounce blocked for #${task.id}: ${note}`);
        return;
      }

      // Increment the counter in task frontmatter.
      const newRounds = incrementRound ? reviewRounds + 1 : reviewRounds;

      // Update the review_rounds counter in the task file
      try {
        const raw = readFileSync(task.absPath, "utf8");
        const doc = parseDocument(raw);
        if (incrementRound) doc.data.review_rounds = newRounds;
        const newSwitches = priorSwitches + (routed.handback?.action === "switch" ? 1 : 0);
        const newEscalations = priorEscalations + (routed.handback?.action === "escalate" ? 1 : 0);
        if (newSwitches > 0) doc.data.routing_switches = newSwitches;
        if (newEscalations > 0) doc.data.routing_escalations = newEscalations;
        const rest = Object.keys(doc.data).filter(
          (k) => k !== "review_rounds" && k !== "routing_switches" && k !== "routing_escalations",
        );
        const keys = [
          "review_rounds",
          ...(newSwitches > 0 ? ["routing_switches"] : []),
          ...(newEscalations > 0 ? ["routing_escalations"] : []),
          ...rest,
        ];
        writeFileSync(task.absPath, serializeDocument(doc.data, `\n${doc.body}\n`, keys));
      } catch (err) {
        console.error(
          `[repoos] could not update review_rounds for #${task.id}: ${(err as Error).message}`,
        );
        return;
      }

      // A successful auto-bounce is engineering work, not a review task. This
      // status write also records an activity entry and commits the updated
      // review-round counter. The live index observes it and keeps the board
      // and completion guards in sync.
      const current = this.index?.getTask(task.id) ?? task;
      if (current.status === "review") {
        patchTaskFile(this.config, task.absPath, { status: "active" });
      }

      this.emit({
        type: "task.corrected",
        id: task.id,
        path: task.path,
        note: incrementRound
          ? `Auto-bounce sent review findings (round ${newRounds}) to engineer`
          : "Review findings sent to engineer — no new review until the tree changes",
        at: now(),
      });
      console.log(`[repoos] auto-bounce sent findings for #${task.id}, round ${newRounds}`);
    } catch (err) {
      const note = `Auto-bounce failed: ${(err as Error).message}`;
      this.emit({
        type: "task.corrected",
        id: task.id,
        path: task.path,
        note,
        at: now(),
      });
      console.error(`[repoos] auto-bounce error for #${task.id}: ${(err as Error).message}`);
    }
  }

  // ---- reviewer conversation (isolated from the engineer session) ----
  //
  // The durable reviewer conversation lives in the AgentRunner session under
  // the `review:<taskId>` key (0288), NOT in this manager — so it survives a
  // server reload and stays isolated from the engineer's session under the
  // plain task id (0110). The manager only reaches into that session to read
  // it (`session`) and to append trusted markers / the human's text.

  /** The runner session key (== SSE event id) for a task's reviewer chat. */
  private reviewKey(taskId: string): string {
    return `${REVIEW_SESSION_ID_PREFIX}${taskId}`;
  }

  /** Whether a review conversation exists for the task (memory or persisted). */
  private hasSession(taskId: string): boolean {
    return this.runner?.hasSession(this.reviewKey(taskId)) ?? false;
  }

  /** Drop the task's durable conversation, in memory and on disk. */
  private resetReviewSession(taskId: string): void {
    this.runner?.clearSession(this.reviewKey(taskId));
  }

  /**
   * Emit the human's follow-up text under the review session id. The durable
   * transcript records it too (via the runner session's `humanEntry`), and the
   * live SSE stream is emitted here because the runner does not surface a
   * seeded human entry on spawn.
   */
  private emitHumanEntry(taskId: string, entry: AgentOutputEntry): void {
    this.emit({
      type: "agent.output",
      id: this.reviewKey(taskId),
      entry,
      stream: "out",
      at: now(),
    });
  }

  /** Append a trusted system marker into the durable review transcript. */
  private appendMarker(taskId: string, text: string): void {
    // Delegate to the runner so the marker is recorded in the durable session
    // AND streamed under `review:<taskId>` (runner.system emits agent.output).
    this.runner?.system(this.reviewKey(taskId), text);
  }

  /**
   * Persist a report in three places (#1013): the committed tracked copy in the
   * task worktree, a numbered cache mirror, and the latest cache mirror the Dev
   * and Review tabs read while the task is still in review.
   */
  private async write(report: ReviewReport, task: Task, timeoutRetrying = false): Promise<void> {
    const worktree = task.branch
      ? await getGitWorker(this.config.root).worktreePath(task.branch)
      : null;
    // Allocate from both the branch (canonical, may be a fresh clone) and the
    // local cache (pre-#1013 history), so a pass number is never reused.
    const pass = Math.max(
      allocateReviewPassNumber(this.config, report.id),
      worktree ? allocateReviewPassNumber({ ...this.config, root: worktree }, report.id) : 0,
    );
    const legacyPassFile = join(
      this.config.root,
      this.config.cacheDir || ".repoos",
      "reviews",
      report.id,
      `${pass}.md`,
    );
    const latestFile = this.path(report.id);
    const data: Record<string, unknown> = {
      task: report.id,
      pass,
      at: report.at,
      agent: report.agent,
      cli: report.cli,
      model: report.model,
      branch: report.branch,
      state: report.state,
      ...(report.timedOut ? { timed_out: true } : {}),
      ...(report.timedOut && report.timeoutMinutes
        ? { timeout_minutes: report.timeoutMinutes }
        : {}),
      ...(report.treeIdentity ? { tree_identity: report.treeIdentity } : {}),
    };
    const body = `\n${report.markdown}\n`;
    const keys = ["task", "pass", ...REPORT_KEYS.filter((k) => k !== "task")];
    const passDocument = serializeDocument(data, body, keys);
    const latestData: Record<string, unknown> = {
      task: report.id,
      at: report.at,
      agent: report.agent,
      cli: report.cli,
      model: report.model,
      branch: report.branch,
      state: report.state,
      ...(report.timedOut ? { timed_out: true } : {}),
      ...(report.timedOut && report.timeoutMinutes
        ? { timeout_minutes: report.timeoutMinutes }
        : {}),
      ...(report.treeIdentity ? { tree_identity: report.treeIdentity } : {}),
    };
    try {
      mkdirSync(dirname(legacyPassFile), { recursive: true });
      writeFileSync(legacyPassFile, passDocument);
      mkdirSync(dirname(latestFile), { recursive: true });
      writeFileSync(latestFile, serializeDocument(latestData, body, REPORT_KEYS));
    } catch (err) {
      console.error(
        `[repoos] could not write the review for #${report.id}: ${(err as Error).message}`,
      );
    }
    if (worktree && task.branch && task.hotfix !== true) {
      const persisted = await persistTrackedReviewReport({
        config: this.config,
        worktree,
        branch: task.branch,
        taskId: report.id,
        pass,
        content: passDocument,
      });
      if (persisted.error) {
        console.error(
          `[repoos] could not commit the review report for #${report.id}: ${persisted.error}`,
        );
      }
    }
    const verdict = parseVerdict(report.markdown);
    try {
      patchTaskFile(this.config, task.absPath, {
        note: reviewPassActivitySummary(
          pass,
          report.state,
          verdict,
          report.clampReason,
          report.timedOut
            ? {
                minutes: report.timeoutMinutes ?? reviewTimeoutMinutes(this.config),
                retrying: timeoutRetrying,
              }
            : undefined,
        ),
      });
    } catch {
      /* best-effort */
    }
  }

  /** Retries spent on this task, preferring the in-process guard (#1019). */
  private timeoutRetryAttempts(task: Pick<Task, "id" | "extra">): number {
    const inMemory = this.timeoutRetries.get(task.id);
    return inMemory !== undefined ? inMemory : reviewTimeoutRetryAttempts(task);
  }

  private failedReportRetryAttempts(task: Pick<Task, "id" | "extra">): number {
    const inMemory = this.failedReportRetries.get(task.id);
    return inMemory !== undefined ? inMemory : reviewFailedReportRetryAttempts(task);
  }

  /** Automatic reviewer recovery is inert for tasks deliberately owned by a human. */
  private isAutoRecoveryExcluded(task: Task): boolean {
    return !canAutoRecoverFailedReview(task, this.runner?.isPaused(task.id) === true);
  }

  private canRetryTimedOutReview(task: Pick<Task, "id" | "extra">): boolean {
    return this.timeoutRetryAttempts(task) < 1;
  }

  /**
   * One automatic retry after a hard review timeout (#1019). The counter is
   * persisted before the timer so a server reload cannot reset the bound, and
   * a successful/incomplete pass clears it for the next timeout episode.
   * Always marks the retry in the task activity so it is never silent.
   */
  private scheduleTimeoutRetry(task: Task, timeoutMinutes: number): void {
    if (!this.canRetryTimedOutReview(task)) return;
    this.timeoutRetries.set(task.id, 1);
    this.persistReviewTimeoutRetries(task, 1);
    const timer = setTimeout(() => {
      const current = this.index?.getTask(task.id) ?? task;
      if (!current || current.status !== "review" || current.isArchived) return;
      this.appendMarker(
        task.id,
        `↻ automatically retrying review — previous pass timed out after ${formatReviewTimeout(
          timeoutMinutes,
        )}`,
      );
      void this.run(current, { trigger: REVIEW_RUN_TRIGGERS.TIMEOUT_RETRY });
    }, 4_000);
    timer.unref?.();
  }

  /** Clear the timeout-retry counter once a pass actually produced a report. */
  private resetReviewTimeoutRetries(task: Task): void {
    const attempts = this.timeoutRetryAttempts(task);
    this.timeoutRetries.set(task.id, 0);
    if (attempts > 0) this.persistReviewTimeoutRetries(task, 0);
  }

  private resetFailedReportRetries(task: Task): void {
    const attempts = this.failedReportRetryAttempts(task);
    this.failedReportRetries.set(task.id, 0);
    if (attempts > 0) this.persistFailedReportRetries(task, 0);
  }

  /** Best-effort durable no-usable-report retry counter, distinct from timeout retries. */
  private persistFailedReportRetries(task: Task, retries: number): void {
    try {
      const raw = readFileSync(task.absPath, "utf8");
      const doc = parseDocument(raw);
      doc.data.review_failed_report_retries = retries;
      doc.data.updated_at = utcTimestamp();
      const keys = Object.keys(doc.data).filter(
        (k) => k !== "review_failed_report_retries" && k !== "updated_at",
      );
      keys.unshift("updated_at", "review_failed_report_retries");
      writeFileSync(task.absPath, serializeDocument(doc.data, `\n${doc.body}\n`, keys));
      commitTaskFile(
        this.config.root,
        task.absPath,
        `docs(${task.id}): ${retries ? "failed review retry" : "reset failed review retry"}`,
      );
    } catch {
      /* best-effort — the in-memory guard still bounds the retries */
    }
  }

  /** Best-effort durable timeout-retry counter (task frontmatter). */
  private persistReviewTimeoutRetries(task: Task, retries: number): void {
    try {
      const raw = readFileSync(task.absPath, "utf8");
      const doc = parseDocument(raw);
      doc.data.review_timeout_retries = retries;
      doc.data.updated_at = utcTimestamp();
      const keys = Object.keys(doc.data).filter(
        (k) => k !== "review_timeout_retries" && k !== "updated_at",
      );
      keys.unshift("updated_at", "review_timeout_retries");
      writeFileSync(task.absPath, serializeDocument(doc.data, `\n${doc.body}\n`, keys));
      commitTaskFile(
        this.config.root,
        task.absPath,
        `docs(${task.id}): ${retries ? "review timeout retry" : "reset review timeout retry"}`,
      );
    } catch {
      /* best-effort — the in-memory guard still bounds the retries */
    }
  }

  /** Auto-retry once when the reviewer exits without a verdict (#0680). */
  private scheduleIncompleteRetry(task: Task): void {
    let retries = task.extra?.incomplete_review_retries as number | undefined;
    if (typeof retries !== "number") retries = 0;
    if (retries >= 1) return;
    const timer = setTimeout(() => {
      const current = this.index?.getTask(task.id);
      if (!current || current.status !== "review") return;
      void (async () => {
        try {
          const raw = readFileSync(task.absPath, "utf8");
          const doc = parseDocument(raw);
          doc.data.incomplete_review_retries = retries + 1;
          writeFileSync(task.absPath, serializeDocument(doc.data, `\n${doc.body}\n`));
          commitTaskFile(
            this.config.root,
            task.absPath,
            `docs(${task.id}): incomplete review retry`,
          );
        } catch {
          /* best-effort */
        }
        this.appendMarker(
          task.id,
          "↻ automatically retrying review — previous pass had no verdict",
        );
        await this.run(current, { trigger: REVIEW_RUN_TRIGGERS.INCOMPLETE_RETRY });
      })();
    }, 4_000);
    timer.unref?.();
  }

  /** List numbered review pass summaries for the drawer (#0680). */
  listPasses(taskId: string): ReturnType<typeof listReviewPasses> {
    return listReviewPasses(this.config, taskId);
  }

  /** UI handoff gate evidence path content for missions. */
  async uiVerificationSummary(task: Task): Promise<string | null> {
    const evidence = readUiHandoffGateEvidence(this.config, task.id);
    if (!evidence) return null;
    // #0755: tie the evidence to the tree this review will use. The capture
    // recorded the tree it ran on (`sourceIdentity`); the worktree's HEAD now
    // is the reviewed tree. A mismatch is stale evidence — say so plainly, and
    // never present it as verification of the reviewed HEAD. HEAD movement that
    // is provably pure task bookkeeping (#0766) does not count as a mismatch:
    // work-file commits land after the capture and change nothing the captures
    // describe.
    const worktree = task.branch
      ? await getGitWorker(this.config.root).worktreePath(task.branch)
      : null;
    const headResult = await getGitWorker(this.config.root).runGit(worktree ?? this.config.root, [
      "rev-parse",
      "--short",
      "HEAD",
    ]);
    const reviewedHead = headResult.status === 0 ? headResult.stdout.trim() : null;
    const treeStatus = await effectiveHandoffTreeStatus(
      worktree ?? this.config.root,
      evidence,
      reviewedHead,
      this.config,
    );
    const staleNote = handoffTreeNote(treeStatus, evidence, reviewedHead);
    // #0734: surface the exact capture URL, assertion outcomes, and the tested
    // tree/plan identity so the reviewer can tie evidence to the diff, and can
    // see plainly when required visual evidence is missing or wrong.
    const identity: string[] = [];
    if (evidence.sourceIdentity) identity.push(`tested tree ${evidence.sourceIdentity}`);
    if (worktree) identity.push(worktree);
    if (evidence.evidenceDir) identity.push(`PNGs at ${evidence.evidenceDir}`);
    const identityLine = identity.length ? ` (${identity.join(" · ")})` : "";
    const staleLine = staleNote ? `\n${staleNote}` : "";
    if (evidence.issues.length > 0) {
      const lines = evidence.issues
        .slice(0, 8)
        .map((i) => `- [${i.kind}] ${i.message}`)
        .join("\n");
      return (
        `Handoff UI verification (${evidence.at})${identityLine} recorded ${evidence.issues.length} issue(s) ` +
        `(this task should not have reached review — investigate):\n${lines}${staleLine}`
      );
    }
    const captureDetails = evidence.captureDetails ?? [];
    const commandCaptures = evidence.commandCaptures ?? [];
    const webLine = captureDetails
      .map((c) => {
        const asserts =
          c.assertionsChecked > 0
            ? `, ${c.assertionsPassed}/${c.assertionsChecked} assertion(s) passed`
            : "";
        const warns = c.targetWarnings?.length
          ? `, ${c.targetWarnings.length} target warning(s)`
          : "";
        return `${c.label ?? `${c.target}${c.route}`} → ${c.url}${asserts}${warns}`;
      })
      .join("; ");
    const commandLine = commandCaptures.map(formatCommandCaptureEvidence).join("; ");
    const warnLine = evidence.warnings?.length
      ? `\nShot warnings (non-blocking): ${evidence.warnings.slice(0, 4).join("; ")}`
      : "";
    // #0765: a command-only task has no browser console, so say exactly that
    // rather than the web "zero console errors" phrasing.
    const header = captureDetails.length
      ? `${evidence.captures} capture(s), zero console errors recorded at capture time.`
      : `${evidence.captures} command capture(s) — no browser console (command targets).`;
    return (
      `Handoff UI verification (${evidence.at})${identityLine}: ${header}` +
      (webLine ? `\nCaptures: ${webLine}` : "") +
      (commandLine ? `\nCommand captures: ${commandLine}` : "") +
      warnLine +
      staleLine
    );
  }

  /**
   * Defense in depth for the one thing the review agent must never do. If the
   * task file says `done` when the review ends, the reviewer moved it there:
   * every human route out of `review` cancels the run first, so a live run can
   * only be looking at a task a human has not touched. Put it back and say so.
   */
  private enforceStillInReview(task: Task): void {
    if (!existsSync(task.absPath)) return;
    let current: Task;
    try {
      current = parseTask({
        content: readFileSync(task.absPath, "utf8"),
        absPath: task.absPath,
        root: this.config.root,
        defaultStatus: this.config.defaultStatus,
        defaultAssignee: this.config.defaultAssignee,
      });
    } catch {
      return;
    }
    if (current.status !== "done") return;
    this.reverted.set(task.id, Date.now());
    try {
      patchTaskFile(this.config, task.absPath, { status: "review" });
    } catch (err) {
      this.reverted.delete(task.id);
      console.error(`[repoos] could not revert #${task.id} to review: ${(err as Error).message}`);
      return;
    }
    // Reflect the revert into the index immediately (trusted write — see the
    // constructor comment on `index`), instead of leaving it to the async
    // file watcher, which can otherwise process the transition twice under
    // load and burn the single-use revert claim on a spurious first firing.
    void this.index?.applyFileChange(task.absPath, { guarded: true });
    const note =
      "the review agent moved this task to done — only a human signs a task off, " +
      "so it was put back in review";
    this.emit({ type: "task.corrected", id: task.id, path: task.path, note, at: now() });
    console.error(`[repoos] reverted task #${task.id} to review — ${note}`);
  }
}
