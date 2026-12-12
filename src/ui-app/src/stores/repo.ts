import { computed, reactive, ref } from "vue";
import { defineStore } from "pinia";
import { api, API_TIMEOUT_MS, ApiError, JSON_OPTS } from "../api";
import { keepSameList } from "../lib/boardVisibility";
import type { DeclaredShot } from "../../../core/shot-plan.js";
import {
  checkUiBuild,
  clearOfflineOnStreamBack,
  isstaleDismissed,
  showStaleUi,
  uiRecoveryState,
} from "../lib/uiRecovery";
import {
  clearAttachmentUploadState,
  markAttachmentUploadFailed,
  markAttachmentUploading,
} from "../lib/attachment-upload-ui";
import { useUiStore, type PendingScreenshot } from "./ui";
import { useNotificationsStore, type NotificationType } from "./notifications";
import { useNoticesStore } from "./notices";
import { useRemindersStore } from "./reminders";
import { describeCloseOutFailure } from "../lib/closeOutFailure";
import { builtInRunNotice } from "../lib/builtInRunNotice";
import { retryCountFrom } from "../lib/retryHints";
import {
  applyShotPreviewFixture,
  isShotPreviewCaptureActive,
  readShotPreviewFixtureFromLocation,
  seedShotPreviewDebugLogs,
  shotFixturePinnedGitStatus,
  shotFixturePinnedIntegration,
  shotFixturePinnedSystemStats,
  shotFixturePinnedTaskRemoteActivity,
  shotFixtureSchedules,
  shotPreviewSkipsRemoteEventsFetch,
  shotPreviewSkipsHandoffStatusFetch,
  shotFixtureSeedsLiveTaskChecks,
  shotPreviewSkipsServerBackedTaskRecord,
  shotPreviewSkipsTaskLogsFetch,
} from "../lib/shot-preview-fixtures";
import { SHOT_PREVIEW_FIXTURE_TASK_ID } from "../../../core/shot-fixtures.js";
import { mergeTaskCheckRuns } from "../lib/task-check-runs";
import { useNow } from "../composables/useNow";
import { sseReconnectDelay } from "../lib/sse-backoff";
import { isHoldActive, taskIsHeld } from "../../../core/task-selection.js";
import { doneAtFromActivity } from "../../../core/task.js";
import type { StoryListSortOrder } from "../../../core/stories.js";
import type {
  AgentOutputEntry,
  AgentSessionStats,
  AutoEngineeringState,
  BoardIndex,
  BoardUsageStats,
  UsageRange,
  Counts,
  CtoState,
  Health,
  IntegrationPipelineSnapshot,
  LandableResult,
  RemoteTaskActivity,
  RemoteValidationEvent,
  RepoEvent,
  RepoIndex,
  RepoStatus,
  ReviewReport,
  ReviewState,
  ScreenshotMeta,
  ShotMeta,
  Status,
  SystemStats,
  Task,
  TaskCheckRun,
  TaskLogEntry,
  StoryDefinitionRecord,
  TaskUsageStats,
  UiHandoffVerificationEvidence,
} from "../types";
import type { Input } from "../../../core/input.js";

export interface FeedItem {
  key: number;
  msg: string;
  color: string;
  kind: string;
  time: string;
}

export interface ToastItem {
  id: number;
  message: string;
  type: "error" | "success" | "info";
}

/** One in-flight or failed input attachment upload (#0664). */
export interface InputAttachmentUploadJob {
  /** Groups uploads from one New input submit. */
  batchId: string;
  inputId: string;
  attachment: PendingScreenshot;
}

/** Summary returned by the review→done close-out endpoint. */
export interface DoneResult {
  ok: boolean;
  merged: boolean;
  alreadyMerged?: boolean;
  conflicts: string[];
  ff: boolean;
  drifted?: boolean;
  /** #0834: close-out did not start — an automatic checkpoint recovery did. */
  checkpointRecovery?: boolean;
  check?: {
    ok: boolean;
    detail?: string;
    stage?: string;
    command?: string;
    exitCode?: number | null;
    output?: string;
  };
  error?: string;
  task?: Task;
}

/**
 * Which checkout a move-to-done is blocked on: the main checkout, whose dirty
 * files would abort the merge (0204), or the task's own worktree, whose dirty
 * files close-out would delete (0512).
 */
export type DirtyScope = "main" | "worktree";

/** The uncommitted files blocking a move-to-done, and where they live. */
export interface DirtyCheckout {
  files: string[];
  scope: DirtyScope;
}

/**
 * Marker rethrown by `completeTask` when the server reports uncommitted files
 * blocking the close-out (0204 on `main`, 0512 in the task worktree). The
 * caller renders a confirmation modal offering "Commit & continue" / "Cancel";
 * until the user chooses, the task stays in review. Carries the dirty file list
 * and which checkout it is, so the modal can show and word them.
 */
/** Move-to-done refused because the worktree diverged from the handoff snapshot (#0598). */
export class WorktreeHandoffConflictError extends Error {
  readonly taskId: string;
  constructor(taskId: string, message: string) {
    super(message);
    this.name = "WorktreeHandoffConflictError";
    this.taskId = taskId;
  }
}

/** One file changed since handoff, with its `+added / -removed` line counts. */
export interface WorktreeHandoffFile {
  path: string;
  added: number;
  removed: number;
  /** Task markdown under the work dir — grouped after the source changes. */
  taskFile: boolean;
}

export interface WorktreeHandoffConflict {
  message: string;
  dirtyFiles?: string[];
  files?: WorktreeHandoffFile[];
  /** True when the server could not compute the diff; `files` is then absent. */
  filesUnavailable?: boolean;
}

export class DirtyCheckoutError extends Error {
  readonly taskId: string;
  readonly dirtyFiles: string[];
  readonly scope: DirtyScope;
  constructor(taskId: string, dirtyFiles: string[], scope: DirtyScope = "main") {
    super(
      scope === "worktree"
        ? `the task worktree has ${dirtyFiles.length} uncommitted file${dirtyFiles.length === 1 ? "" : "s"} that close-out would delete`
        : `main has ${dirtyFiles.length} uncommitted file${dirtyFiles.length === 1 ? "" : "s"} blocking close-out`,
    );
    this.name = "DirtyCheckoutError";
    this.taskId = taskId;
    this.dirtyFiles = dirtyFiles;
    this.scope = scope;
  }
}

/**
 * A failed review→done close-out, kept scoped to the task that produced it so
 * both the board card and the task panel render the same inline error directly
 * below the button the user pressed — never under a different task.
 */
export interface DoneError {
  message: string;
  conflicts: string[];
  step: string;
  /** Per-failure guidance; replaces the default conflict hint when set. */
  hint?: string;
  /** Newline-preserving check/build output excerpt for the expanded panel. */
  detail?: string;
  /** Fixed tl;dr for failure kinds the Debugger skips; `tldr` wins when set. */
  summary?: string;
  /**
   * Repo-relative path to the durable log of the failed check's full output
   * (#0428), shown so the untruncated transcript is reachable from the task.
   */
  logPath?: string;
  /** ISO 8601 time the failure was recorded (SSE `at` or client capture). */
  failedAt?: string;
  mainChangedSinceFailure?: boolean;
  /** Debugger one-line tl;dr for this failure (#0595). */
  tldr?: string;
  /** One-click repair for environment failures (#0674). */
  action?: "refresh-install-retry";
}

/**
 * Marker thrown by `completeTask` on failure. The caller renders the inline
 * error (already stored per task) instead of a global toast, so `onError` can
 * skip the toast for exactly this kind of failure and nothing else.
 */
export class MoveToDoneError extends Error {
  readonly taskId: string;
  constructor(taskId: string, message: string) {
    super(message);
    this.name = "MoveToDoneError";
    this.taskId = taskId;
  }
}

/** Pull the conflicting file names out of the server's close-out error. */
export { extractConflicts } from "../lib/closeOutFailure";

/** The `/api/integration-jobs` fields the done-error hydration reads. */
interface IntegrationJobSummary {
  taskId: string;
  phase: string;
  reason?: string;
  logPath?: string;
  failedPhase?: string;
  failedAt?: string;
  debugTldr?: string;
  mainChangedSinceFailure?: boolean;
}

/** A task branch's merge conflict against main, as a diff-shaped patch. */
export interface MergeConflictReport {
  ok: boolean;
  conflicted: boolean;
  patch: string;
  files: string[];
  truncated: boolean;
  error?: string;
}

/** Identifies one failure so a dismissal only hides that failure, not the next. */
function doneErrorKey(err: DoneError): string {
  return (err.detail ?? err.message).slice(0, 300);
}

const DONE_ERROR_DISMISSED_KEY = "repoos.doneError.dismissed";

function readDismissedDoneErrors(): Record<string, string> {
  try {
    const v = JSON.parse(localStorage.getItem(DONE_ERROR_DISMISSED_KEY) ?? "{}");
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

function writeDismissedDoneErrors(map: Record<string, string>): void {
  try {
    localStorage.setItem(DONE_ERROR_DISMISSED_KEY, JSON.stringify(map));
  } catch {
    /* ignore quota / privacy-mode failures */
  }
}

function rememberDismissedDoneError(id: string, key: string): void {
  writeDismissedDoneErrors({ ...readDismissedDoneErrors(), [id]: key });
}

function forgetDismissedDoneError(id: string): void {
  const map = readDismissedDoneErrors();
  if (!(id in map)) return;
  delete map[id];
  writeDismissedDoneErrors(map);
}

/** Cap on retained transcript lines per task in the client. */
const OUTPUT_MAX_LINES = 2000;

/**
 * Cap on the streamed text a single check run (or the test suite) keeps in
 * memory (#1018). The Debug/Checks tabs render a tail, and the progress marker
 * is found via `lastIndexOf`, so keeping the tail is enough — while a check
 * that prints megabytes over a multi-hour session can no longer grow the tab's
 * heap without bound.
 */
const CHECK_OUTPUT_MAX_CHARS = 400_000;
const TEST_RUN_OUTPUT_MAX_CHARS = 500_000;
/** Runs retained per task; older rows are history the Debug tab need not replay. */
const TASK_CHECK_RUNS_MAX = 25;

/**
 * Append `item` to a live transcript buffer in place. Replacing the whole
 * record (`{...outputs.value, [id]: [...lines, entry].slice(-N)}`) once per
 * streamed line copied up to 2000 entries and invalidated every subscriber on
 * every line — O(n) per event is what made a long streaming session expensive
 * (#1018). Pushing and trimming in place is O(1) amortised.
 */
function appendCapped<T>(list: T[], item: T, max: number): T[] {
  list.push(item);
  if (list.length > max) list.splice(0, list.length - max);
  return list;
}

/** Keep only the tail of a streamed log string. */
function capTail(text: string, max: number): string {
  return text.length > max ? text.slice(text.length - max) : text;
}

/**
 * Prefix on the SSE id used to stream a task's reviewer conversation. The
 * engineer session streams under the plain task id; reviewer output streams
 * under `review:<taskId>` so the two conversations never mix (0110).
 */
const REVIEW_SESSION_PREFIX = "review:";

/**
 * SSE id of the CTO board-monitor conversation (0174). Its `agent.output`
 * events stream under this id so they never mix with task transcripts; the
 * panel renders them from the store's `cto.lines` buffer.
 */
const CTO_SESSION_ID = "cto:board";

export const STATUS_COLORS: Record<string, string> = {
  draft: "#a3a9bd",
  inbox: "#566081",
  ready: "#39e0ff",
  active: "#9d7bff",
  review: "#ffb454",
  done: "#4ef0a8",
};

export const statusColor = (s: string): string => STATUS_COLORS[s] ?? "#566081";

/**
 * PM chat "canned questions" offered above the compose box, keyed by task
 * status. Only statuses with a defined set show chips; others show none.
 */
/** Canned PM prompt for stub tasks — shared by the PM tab chips and needs-input banner. */
export const PM_FLESH_OUT_CANNED_MESSAGE = "Can you flesh this out?";
export { PM_SPLIT_HUMAN_STEP_MESSAGE as PM_SPLIT_HUMAN_STEP_CANNED_MESSAGE } from "../../../core/task-underspecified.js";

export const PM_CANNED_MESSAGES: Partial<Record<Status, string[]>> = {
  draft: [PM_FLESH_OUT_CANNED_MESSAGE, "Suggest how to turn this stub into a complete task."],
  inbox: [PM_FLESH_OUT_CANNED_MESSAGE, "Suggest how to turn this stub into a complete task."],
  ready: [PM_FLESH_OUT_CANNED_MESSAGE, "Suggest how to turn this stub into a complete task."],
  active: ["What's going on with this task?", "What's wrong?", "What should I do next?"],
  review: ["What's blocking this from being done?", "Is this actually ready?"],
};

export const pmCannedMessagesFor = (s: string): string[] => PM_CANNED_MESSAGES[s as Status] ?? [];

/**
 * The human-action reasons a task earns on the "Needs your attention" panel,
 * in display order. Empty when the task needs nothing from a human. Reasons
 * dedupe upstream: a task is listed once even when it matches several.
 */
export function humanNeedsReasons(
  t: Pick<Task, "assignee" | "status" | "needsInput" | "needsMerge">,
): string[] {
  const reasons: string[] = [];
  if (t.assignee === "human" && t.status !== "done") reasons.push("assigned to you");
  // A finished task needs nothing more; stale flags left by metadata-only moves
  // to done must not keep it listed.
  if (t.needsInput && t.status !== "done") reasons.push("needs input");
  if (t.needsMerge && t.status !== "done") reasons.push("merge needed");
  if (t.status === "review") reasons.push("awaiting sign-off");
  return reasons;
}

/** One row of the "Needs your attention" panel: the task plus its reasons. */
export interface HumanNeedsItem {
  task: Task;
  reasons: string[];
}

export interface Column {
  id: "draft" | "inbox" | "ready" | "active" | "review" | "done";
  label: string;
  color: string;
}

export const COLUMNS: Column[] = [
  { id: "inbox", label: "Inbox", color: "#566081" },
  { id: "ready", label: "Ready", color: "#39e0ff" },
  { id: "active", label: "Active", color: "#9d7bff" },
  { id: "review", label: "Review", color: "#ffb454" },
  { id: "done", label: "Done", color: "#4ef0a8" },
];

/** Default colors for each status ID. */
const COLUMN_COLORS: Record<string, string> = Object.fromEntries(
  COLUMNS.map((c) => [c.id, c.color]),
);
COLUMN_COLORS.draft = STATUS_COLORS.draft;

/** Build the COLUMNS array with labels applied from config. */
export function columnsWithLabels(labels: Record<string, string>): Column[] {
  return COLUMNS.map((c) => ({ ...c, label: labels[c.id] ?? c.label }));
}

/** Build the draft column with its label from config. */
export function draftColumnWithLabel(labels: Record<string, string>): Column {
  return { id: "draft", label: labels.draft ?? "Draft", color: STATUS_COLORS.draft };
}

/** Sort modes for work-page task columns. "recent" sorts by updated_at desc,
 * "current" keeps the backend's status/priority/id order, and the task-number
 * modes compare the numeric task id (e.g. 0468) rather than its string form.
 * "status" (#0560, story panel only) orders by pipeline stage — see
 * `STATUS_PIPELINE`.
 */
export type SortOrder = "recent" | "current" | "taskNumberNewest" | "taskNumberOldest" | "status";

export const SORT_ORDER_OPTIONS: { value: SortOrder; label: string }[] = [
  { value: "recent", label: "Most recently updated" },
  { value: "current", label: "Priority level" },
  { value: "taskNumberNewest", label: "Task number newest" },
  { value: "taskNumberOldest", label: "Task number oldest" },
  { value: "status", label: "Status" },
];

/**
 * Dropdown options for the *work board* (#0560). The board shares
 * `SORT_ORDER_OPTIONS` with the story panel except for the `status` mode,
 * which the story panel Tasks tab introduced — the board is grouped by status
 * columns already, so a status sort there would be meaningless. Board
 * behavior stays exactly as it was before that mode existed.
 */
export const BOARD_SORT_ORDER_OPTIONS = SORT_ORDER_OPTIONS.filter((o) => o.value !== "status");

/** Stories page list (#0536): work-board options minus priority. */
export type { StoryListSortOrder };

export const STORIES_PAGE_SORT_ORDER_OPTIONS: { value: StoryListSortOrder; label: string }[] =
  BOARD_SORT_ORDER_OPTIONS.filter((o) => o.value !== "current") as {
    value: StoryListSortOrder;
    label: string;
  }[];

/**
 * Pipeline order used by the `status` sort mode (#0560), from first to final
 * stage. This is the same order `STATUS_ORDER` renders in on the story panel
 * and work page; it lives here beside the sort that consumes it.
 */
const STATUS_PIPELINE: Status[] = ["draft", "inbox", "ready", "active", "review", "done"];

const SORT_ORDER_KEY = "repoos.board.sortOrder";
const STORY_SORT_ORDER_KEY = "repoos.storyPanel.sortOrder";
const STORIES_PAGE_SORT_ORDER_KEY = "repoos.storiesPage.sortOrder";
const STORIES_PAGE_HIDE_COMPLETED_KEY = "repoos.storiesPage.hideCompleted";
const BOARD_USAGE_RANGE_KEY = "repoos.board.usageRange";
const NEW_VERSION_KEY = "repoos.newVersion";

const DEFAULT_BOARD_USAGE_RANGE: UsageRange = "7d";

function readBoardUsageRange(): UsageRange {
  try {
    const raw = localStorage.getItem(BOARD_USAGE_RANGE_KEY);
    if (raw === null) return DEFAULT_BOARD_USAGE_RANGE;
    return raw === "1d" || raw === "7d" || raw === "30d" || raw === "all"
      ? raw
      : DEFAULT_BOARD_USAGE_RANGE;
  } catch {
    return DEFAULT_BOARD_USAGE_RANGE;
  }
}

function writeBoardUsageRange(range: UsageRange): void {
  try {
    localStorage.setItem(BOARD_USAGE_RANGE_KEY, range);
  } catch {
    /* ignore quota / privacy-mode failures */
  }
}

/**
 * Done-task acknowledgement (0278). A task that just landed in `done` keeps a
 * persistent highlight + "Acknowledge" button until the human clicks it. The
 * acked ids are persisted so a reload doesn't re-flag tasks already
 * acknowledged.
 *
 * The window bounds which already-done tasks flag on a fresh load: only ones
 * whose done-transition happened recently, so archive/history done cards never
 * permanently highlight. Slide in through `updated_at`, which the server writes
 * on every transition (and is the done time for a task that was finished while
 * the tab was closed).
 */
const DONE_ACKED_KEY = "repoos.done.acked";
const DONE_ACK_WINDOW_MS = 24 * 60 * 60 * 1000;

function readDoneAcked(): Set<string> {
  try {
    const raw = localStorage.getItem(DONE_ACKED_KEY);
    if (raw === null) return new Set();
    const v = JSON.parse(raw);
    return new Set(Array.isArray(v) ? v.filter((x) => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}

function writeDoneAcked(ids: Set<string>): void {
  try {
    localStorage.setItem(DONE_ACKED_KEY, JSON.stringify([...ids]));
  } catch {
    /* ignore quota / privacy-mode failures */
  }
}

/**
 * AI-created card acknowledgement (0320). A card the PM agent just finished
 * fleshing out keeps a persistent violet "newly created" highlight until the
 * human clicks Acknowledge — mirroring the done-task mechanism (0278) with a
 * different color, and persisted so the highlight survives reloads.
 *
 * Two sets drive it. `pending` holds ids of freeform creates whose PM agent
 * is still fleshing the draft out (creation in flight — no highlight yet).
 * When the flesh-out lands, the server promotes the draft to the default
 * status; the SSE `task.updated` diff (draft -> non-draft) moves the id into
 * `unacked`, which is what the card highlight reads. The `refresh()`
 * reconciliation covers a tab that missed the SSE event entirely (closed or
 * disconnected while the agent ran): the board snapshot is authoritative, so
 * any pending id that already left `draft` promotes on load.
 *
 * Client-side only, like 0278: no frontmatter/API changes, and the sets only
 * ever gain ids from freeform creates initiated in this browser, so manually
 * created cards can never flag.
 */
const AI_CREATE_PENDING_KEY = "repoos.aiCreate.pending";
const AI_CREATE_UNACKED_KEY = "repoos.aiCreate.unacked";

function readIdSet(key: string): Set<string> {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return new Set();
    const v = JSON.parse(raw);
    return new Set(Array.isArray(v) ? v.filter((x) => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}

function writeIdSet(key: string, ids: Set<string>): void {
  try {
    localStorage.setItem(key, JSON.stringify([...ids]));
  } catch {
    /* ignore quota / privacy-mode failures */
  }
}

function readSortOrderFromKey(key: string): SortOrder {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return "recent";
    const v = JSON.parse(raw);
    return v === "recent" ||
      v === "current" ||
      v === "taskNumberNewest" ||
      v === "taskNumberOldest" ||
      v === "status"
      ? v
      : "recent";
  } catch {
    return "recent";
  }
}

function readSortOrder(): SortOrder {
  return readSortOrderFromKey(SORT_ORDER_KEY);
}

function readStorySortOrder(): SortOrder {
  return readSortOrderFromKey(STORY_SORT_ORDER_KEY);
}

function readStoriesPageSortOrder(): StoryListSortOrder {
  try {
    const raw = localStorage.getItem(STORIES_PAGE_SORT_ORDER_KEY);
    if (raw === null) return "recent";
    const v = JSON.parse(raw);
    return v === "recent" || v === "taskNumberNewest" || v === "taskNumberOldest" ? v : "recent";
  } catch {
    return "recent";
  }
}

/**
 * Stories page "Hide Completed Stories" toggle (#1016). Defaults to `false`
 * (show everything), preserving the page's behaviour before the filter
 * existed; once the human toggles it, the choice persists like the sort order
 * above so a reload does not silently reveal completed stories again.
 */
function readStoriesPageHideCompleted(): boolean {
  try {
    const raw = localStorage.getItem(STORIES_PAGE_HIDE_COMPLETED_KEY);
    if (raw === null) return false;
    return JSON.parse(raw) === true;
  } catch {
    return false;
  }
}

function taskNumberValue(task: Pick<Task, "id">): number {
  const raw = task.id.trim();
  if (!/^\d+$/.test(raw)) return Number.NEGATIVE_INFINITY;
  const value = Number.parseInt(raw, 10);
  return Number.isFinite(value) ? value : Number.NEGATIVE_INFINITY;
}

const TASK_PRIORITY_RANK: Record<string, number> = { p0: 0, p1: 1, p2: 2, p3: 3 };

/** Sort a task list by the given mode. Used by the story panel; the work board's
 *  "Priority level" mode keeps backend order per column and only uses the other
 *  modes here via `byStatus()`. When `columnStatus` is `done` and order is
 *  `recent`, sorts by the last activity-log transition into done (#0995). */
export function sortTasks(tasks: Task[], order: SortOrder, columnStatus?: string): Task[] {
  const copy = [...tasks];
  switch (order) {
    case "recent":
      if (columnStatus === "done") {
        // Derive each key once. Scanning the body inside the comparator repeats
        // the activity-log regex on every comparison, which is most of the
        // Done column's cost on a board with ~1000 done tasks (#1251).
        const keyed = copy.map((t) => ({
          task: t,
          at: doneAtFromActivity(t.body) ?? t.updated_at ?? t.created_at ?? "",
        }));
        keyed.sort((a, b) => {
          if (!a.at) return b.at ? 1 : 0;
          if (!b.at) return -1;
          return b.at.localeCompare(a.at);
        });
        return keyed.map((k) => k.task);
      }
      return copy.sort((a, b) => {
        if (!a.updated_at) return b.updated_at ? 1 : 0;
        if (!b.updated_at) return -1;
        return b.updated_at.localeCompare(a.updated_at);
      });
    case "taskNumberNewest":
      return copy.sort((a, b) => {
        const na = taskNumberValue(a);
        const nb = taskNumberValue(b);
        if (na === nb) return 0;
        if (!Number.isFinite(na)) return 1;
        if (!Number.isFinite(nb)) return -1;
        return nb - na;
      });
    case "taskNumberOldest":
      return copy.sort((a, b) => {
        const na = taskNumberValue(a);
        const nb = taskNumberValue(b);
        if (na === nb) return 0;
        if (!Number.isFinite(na)) return 1;
        if (!Number.isFinite(nb)) return -1;
        return na - nb;
      });
    case "current":
      return copy.sort((a, b) => {
        const pa = TASK_PRIORITY_RANK[a.priority] ?? 99;
        const pb = TASK_PRIORITY_RANK[b.priority] ?? 99;
        if (pa !== pb) return pa - pb;
        return 0;
      });
    case "status":
      return copy.sort((a, b) => statusRank(a.status) - statusRank(b.status));
    default:
      return copy;
  }
}

/**
 * Pipeline-stage rank of a status for the `status` sort mode (#0560). Equal
 * ranks return 0, which with the stable `Array.prototype.sort` keeps each
 * status group in its existing order. A status outside the pipeline (unknown
 * or added later without updating `STATUS_PIPELINE`) sorts after all known
 * stages rather than throwing.
 */
function statusRank(status: string): number {
  const rank = STATUS_PIPELINE.indexOf(status as Status);
  return rank === -1 ? STATUS_PIPELINE.length : rank;
}

/** The persisted "new version available" notice, or null. */
function readNewVersion(): { hash: string; buildAt: string | null } | null {
  try {
    const raw = localStorage.getItem(NEW_VERSION_KEY);
    if (raw === null) return null;
    const v = JSON.parse(raw);
    if (v && typeof v.hash === "string") {
      return { hash: v.hash, buildAt: typeof v.buildAt === "string" ? v.buildAt : null };
    }
  } catch {
    /* ignore corrupt/private-mode storage */
  }
  return null;
}

/**
 * True while a handoff capture is rendering the client-only shot fixture task
 * (#0819). The fixture seeds shots, handoff evidence and diff state into the
 * store, so the drawer must not fetch them from the server: the id does not
 * exist there and the resulting 404s fail the handoff UI gate.
 *
 * Capture-only and id-scoped: a normal session (no `?shotState=`) is never
 * affected, and a real task id is never skipped.
 */
function isSeededShotFixtureTask(id: string): boolean {
  return (
    typeof window !== "undefined" && shotPreviewSkipsServerBackedTaskRecord(window.location, id)
  );
}

export const useRepoStore = defineStore("repo", () => {
  const holdNow = useNow();
  const origin = window.location.origin;
  const loading = ref(true);
  /** A successful, current board response has been applied. */
  const boardLoaded = ref(false);
  /** Initial board load failure kept separate from an empty, successful board. */
  const boardLoadError = ref<string | null>(null);
  let boardRefreshRequestId = 0;
  const connected = ref(false);
  /**
   * Debounced "the event stream is genuinely down" signal for the header
   * indicator. `connected` flips false the instant EventSource fires `onerror`,
   * but two of those aren't real outages worth alarming about:
   *   - the page-load window before the first `onopen` — the stream is
   *     *connecting*, not down (and init()'s /api/health already succeeded);
   *   - a transient drop the browser auto-retries within ~3s, after which
   *     every reconnect runs a full refresh() so nothing is missed.
   * So this only goes true after a REAL stream error (`onerror` actually
   * fired — not merely "hasn't opened yet") that then persists past the grace
   * window. The red dot in TopBar reads this, not `connected`.
   */
  const streamDown = ref(false);
  let sseErrored = false;
  let streamDownTimer: ReturnType<typeof setTimeout> | null = null;
  const STREAM_DOWN_GRACE_MS = 3000;
  function markStreamHealthy(): void {
    sseErrored = false;
    if (streamDownTimer) {
      clearTimeout(streamDownTimer);
      streamDownTimer = null;
    }
    streamDown.value = false;
  }
  function markStreamError(): void {
    sseErrored = true;
    if (streamDownTimer || streamDown.value) return;
    streamDownTimer = setTimeout(() => {
      streamDownTimer = null;
      if (sseErrored) streamDown.value = true; // still errored, still not reconnected
    }, STREAM_DOWN_GRACE_MS);
  }
  const health = ref<Health | null>(null);
  const tasks = ref<Task[]>([]);
  const storyDefinitions = ref<StoryDefinitionRecord[]>([]);
  const counts = reactive<Counts>({ draft: 0, inbox: 0, ready: 0, active: 0, review: 0, done: 0 });
  const feed = reactive<FeedItem[]>([]);
  const eventCount = ref(0);
  /**
   * Repo root checkout git state for the sidebar row (#0584). `null` until
   * the first payload; `ok: false` is the fail-closed "unknown" — never show
   * it as clean. Live updates arrive as SSE `repo.status`, with focus,
   * visibility, reconnect and a slow interval as backstops.
   */
  const gitStatus = ref<RepoStatus | null>(null);
  /** Backstop poll: covers changes no trigger saw (an external `git commit`
   *  on a machine the watcher missed, a dropped SSE frame). While visible. */
  const GIT_STATUS_POLL_MS = 45_000;
  /**
   * How long the clean→dirty edge is held back (#0584). RepoOS writes a task
   * file and commits it as `docs(NNNN):` moments later, so a naive indicator
   * strobes between those two moments; a real uncommitted change still shows
   * within this window.
   */
  const GIT_DIRTY_DEBOUNCE_MS = 2000;
  let gitStatusInflight: Promise<void> | null = null;
  let gitStatusDirtyTimer: ReturnType<typeof setTimeout> | null = null;
  let gitStatusDirtySince: number | null = null;
  let gitStatusBackstopsStarted = false;
  const flashId = ref<string | null>(null);
  interface TransitionState {
    id: string;
    from: string;
    to: string;
  }
  const transitionState = ref<TransitionState | null>(null);
  /** The task currently being drag-started on the board, or null between
   *  drags. Shared (rather than read from dataTransfer) because dataTransfer's
   *  actual payload is unreadable during dragover/dragenter in most browsers
   *  — only at drop — so a column can't otherwise tell what's being dragged
   *  over it in time to show a valid/invalid cue. */
  const draggingTask = ref<Task | null>(null);
  function setDraggingTask(task: Task | null): void {
    draggingTask.value = task;
  }
  const runningIds = ref<string[]>([]);
  /** Server-confirmed deliberate pauses; separate from a task with no process. */
  const pausedIds = ref<string[]>([]);
  /** Ids waiting for a free maxConcurrentAgents slot — will spawn automatically. */
  const queuedIds = ref<string[]>([]);
  /** Why each queued id is waiting — pressure vs maxConcurrentAgents (#0836). */
  const queuedAgentMeta = ref<Record<string, { reason: "pressure" | "slot"; detail: string }>>({});
  /** Local check / Playwright / pressure queue markers from disk (#0836). */
  const resourceQueueMarkers = ref<
    import("../../../core/local-queue-marker.js").LocalQueueMarker[]
  >([]);
  /** Active local check slots, including holders whose task-check row is absent. */
  const localCheckSlotHolders = ref<
    {
      slot: number;
      pid?: number;
      ageMs: number;
      heartbeatAgeMs: number;
      dead: boolean;
      wedged: boolean;
      meta?: Record<string, unknown>;
    }[]
  >([]);
  let localCheckSlotsFetchedAt = 0;
  let localCheckSlotsRequest: Promise<void> | null = null;
  async function refreshLocalCheckSlots(force = false): Promise<void> {
    if (localCheckSlotsRequest) return localCheckSlotsRequest;
    if (!force && Date.now() - localCheckSlotsFetchedAt < 4_000) return;
    localCheckSlotsRequest = (async () => {
      try {
        const result = await api<{ holders: typeof localCheckSlotHolders.value }>(
          "/api/local-check-slots",
        );
        localCheckSlotHolders.value = Array.isArray(result.holders) ? result.holders : [];
        localCheckSlotsFetchedAt = Date.now();
      } catch {
        /* slot ownership is best-effort; check history and handoff status remain */
      } finally {
        localCheckSlotsRequest = null;
      }
    })();
    return localCheckSlotsRequest;
  }
  function localCheckSlotForTask(
    taskId: string,
    nowMs = Date.now(),
  ): { ageMs: number; heartbeatAgeMs: number } | null {
    const holder = localCheckSlotHolders.value.find(
      (item) =>
        item.pid &&
        !item.dead &&
        item.meta?.kind === "local-check" &&
        String(item.meta.taskId ?? "") === taskId,
    );
    if (!holder) return null;
    const elapsedSinceFetch = Math.max(0, nowMs - localCheckSlotsFetchedAt);
    return {
      ageMs: holder.ageMs + elapsedSinceFetch,
      heartbeatAgeMs: holder.heartbeatAgeMs + elapsedSinceFetch,
    };
  }
  /**
   * Messages waiting to be read when a busy task/chat's turn ends (#0821),
   * keyed by task id or chat session key. Hydrated from `/api/agents/queued` so
   * a queued send that outlives the turn it was waiting on stays visible.
   */
  const queuedMessages = ref<
    Record<
      string,
      {
        count: number;
        queuedAt: string;
        overdue: boolean;
        items: import("../../../core/queued-message-ui.js").QueuedMessageDetail[];
      }
    >
  >({});
  /** Server-authoritative start time for a live agent turn, keyed by task id. */
  const runningSince = ref<Record<string, string>>({});
  /** Most recent streamed agent output, keyed by task id (a useful "really active" cue). */
  const agentActivityAt = ref<Record<string, string>>({});
  /** When each task's agent last exited (ms timestamp), for the "paused" grace period. */
  const agentExitedAt = ref<Record<string, number>>({});
  /**
   * Debounce timers for paused notifications (0100). When an agent exits on an
   * active task we wait briefly before firing "paused" — if a new turn starts
   * (agent.running) or the task status changes (e.g. handoff to review), the
   * timer is cancelled. This prevents false "paused" notifications on every
   * normal turn boundary and on the server-side race where agent.exited is
   * emitted before the handoff's task.updated.
   */
  const pendingPauseTimers = ref<Record<string, ReturnType<typeof setTimeout>>>({});
  const PAUSE_DEBOUNCE_MS = 3000;
  const outputs = ref<Record<string, AgentOutputEntry[]>>({});
  /** Live run telemetry per task (time/tokens/cost/stalled), keyed by task id. */
  const agentStats = ref<Record<string, AgentSessionStats>>({});
  /** Live step of the review→done close-out, keyed by task id. */
  const doneSteps = ref<Record<string, string>>({});
  /**
   * #0834: a post-handoff checkpoint recovery is running for this task (the
   * branch moved after handoff only by WIP self-check commits, and the gate +
   * delta review are re-running before close-out resumes). Fed by the /done 202
   * and the server's `checkpoint-recovery*` progress events, so the card can
   * say what is happening instead of leaving the task silently in review.
   */
  const checkpointRecovery = ref<Record<string, boolean>>({});
  /** Whether an automatic checkpoint recovery is running for this task (#0834). */
  const checkpointRecoveryFor = (id: string): boolean => checkpointRecovery.value[id] === true;
  function setCheckpointRecovery(id: string, active: boolean): void {
    const next = { ...checkpointRecovery.value };
    if (active) next[id] = true;
    else delete next[id];
    checkpointRecovery.value = next;
  }
  /** Last failed review→done close-out per task id (inline error card). */
  const doneErrors = ref<Record<string, DoneError>>({});
  /**
   * #0507: live step of the handoff finalization that moves a task to `review`,
   * keyed by task id. Separate from `doneSteps` because the two pipelines are
   * different work with different vocabulary, and a task can be in one while the
   * other has never run: `handoff:check` must read "Running checks…", not fall
   * through the close-out map's "Merging branch…" default.
   */
  const handoffSteps = ref<Record<string, string>>({});
  const handoffStatuses = ref<
    Record<
      string,
      {
        state: string;
        step: string | null;
        updatedAt: string | null;
        startedAt?: string | null;
        attempt: number;
        stale?: boolean;
        reason?: string | null;
        /** `reason` is the plain-English wait while a running check holds the worktree (#1082). */
        progress: (TaskCheckRun & { reason?: string | null }) | null;
        machine: string | null;
      }
    >
  >({});
  async function refreshHandoffStatus(id: string): Promise<void> {
    // Shot fixtures are client-only tasks. Keep their seeded handoff state
    // intact instead of polling an id that does not exist on the preview API.
    if (isSeededShotFixtureTask(id)) return;
    if (typeof window !== "undefined" && shotPreviewSkipsHandoffStatusFetch(window.location, id))
      return;
    try {
      const status = await api<{
        state: string;
        step: string | null;
        updatedAt: string | null;
        startedAt?: string | null;
        attempt: number;
        stale?: boolean;
        progress?: TaskCheckRun | null;
        machine?: string | null;
      }>(`/api/tasks/${id}/handoff-status`);
      handoffStatuses.value = {
        ...handoffStatuses.value,
        [id]: { ...status, progress: status.progress ?? null, machine: status.machine ?? null },
      };
      if (status.state === "running" && status.step)
        handoffSteps.value = { ...handoffSteps.value, [id]: status.step };
      else if (["passed", "failed", "deferred", "superseded"].includes(status.state)) {
        const steps = { ...handoffSteps.value };
        delete steps[id];
        handoffSteps.value = steps;
      }
    } catch {
      /* status polling is best effort; live SSE remains available */
    }
  }
  /** Why a handoff finalization failed, per task id. Cleared on the next ask. */
  const handoffErrors = ref<Record<string, string>>({});
  /** Uncommitted files blocking a move-to-done, per task id (0204, extended to
   * the task worktree by #0512). Empty when no confirmation is pending. The
   * modal reads this and the caller clears it via `clearDirtyCheckout` on
   * Cancel (or it is overwritten by the next run). */
  const dirtyCheckouts = ref<Record<string, DirtyCheckout>>({});
  const worktreeHandoffConflicts = ref<Record<string, WorktreeHandoffConflict>>({});
  /** The review agent's report per task, hydrated on demand + via SSE. */
  const reviews = ref<Record<string, ReviewState>>({});
  /** The CTO board monitor (0174): live state hydrated from `/api/cto` + SSE. */
  const cto = ref<CtoState>({ running: false, enabled: false, report: null, lines: [] });
  /** Diff statistics per task: files changed, additions, deletions. */
  const diffStats = ref<
    Record<string, { filesChanged: number; additions: number; deletions: number }>
  >({});
  /** Full patch diffs per task. */
  const diffs = ref<Record<string, { patch: string; truncated: boolean } | null>>({});
  /**
   * Drawer loads that failed, keyed `<kind>:<taskId>`. The loaders below stay
   * best-effort so one endpoint can't break the board, but without this record
   * the drawer can't tell "still loading" from "failed", and a failed load sat
   * on its spinner or empty-state copy forever (#1264).
   */
  const drawerLoadFailed = ref<Record<string, boolean>>({});
  type DrawerLoadKind = "diff" | "diff-stats" | "review" | "usage";
  function setDrawerLoad(kind: DrawerLoadKind, id: string, failed: boolean): void {
    drawerLoadFailed.value = { ...drawerLoadFailed.value, [`${kind}:${id}`]: failed };
  }
  const drawerLoadFailedFor = (kind: DrawerLoadKind, id: string): boolean =>
    drawerLoadFailed.value[`${kind}:${id}`] === true;
  /** Live merge conflict (task branch vs main) per task; undefined until first load. */
  const mergeConflicts = ref<Record<string, MergeConflictReport | undefined>>({});
  /** Landing pre-checks (#0867) per task; undefined until first load. */
  const landable = ref<Record<string, LandableResult | undefined>>({});
  /** Client-observed fetch/seed time for the current landing pre-check result. */
  const landableFetchedAt = ref<Record<string, string | undefined>>({});
  /** Captured preview shots per task (#0582), hydrated on demand. */
  const shots = ref<Record<string, ShotMeta[]>>({});
  /** Area/target mismatch warning per task (#0582), from the shots response. */
  const shotWarnings = ref<Record<string, string | undefined>>({});
  /** Handoff UI verification evidence per task (#0680), from the API. */
  const uiVerificationEvidence = ref<
    Record<string, UiHandoffVerificationEvidence | null | undefined>
  >({});
  /** Historical usage totals for a task (incl. role breakdown), keyed by id. */
  const taskUsage = ref<Record<string, TaskUsageStats | null>>({});
  /** Board-level usage totals (overall + per-role + per-day, 0230). */
  const boardUsage = ref<BoardUsageStats | null>(null);
  /** Board usage is fetched separately from the board payload. Keep its state
   * explicit so a failed optional request is not mistaken for invisible UI. */
  const boardUsageLoading = ref(false);
  const boardUsageError = ref<string | null>(null);
  /** The usage window currently displayed (0334). Restored from localStorage on
   * load; first visit defaults to one week (#0554). */
  const boardUsageRange = ref<UsageRange>(readBoardUsageRange());
  /** Live system resource stats from the SSE stream. */
  const systemStats = ref<SystemStats | null>(null);
  /** Live integration-pipeline snapshot for the pinned status bar (0207). */
  const integration = ref<IntegrationPipelineSnapshot | null>(null);
  /** Live auto-engineering mode state (0124), fed by SSE + hydrated via API. */
  const autoEng = ref<AutoEngineeringState | null>(null);
  /** Full test-suite run state (Checks → Test Suite tab),
   *  fed by SSE + hydrated via API on load (so a client that connects mid-run
   *  sees it immediately rather than waiting for the next chunk). */
  const testRun = reactive<{
    running: boolean;
    startedAt: string | null;
    finishedAt: string | null;
    code: number | null;
    output: string;
  }>({ running: false, startedAt: null, finishedAt: null, code: null, output: "" });
  /** Per-task `repoos check` history (Debug tab, 0310): handoff-finalize +
   *  MTD merge-gate runs, fed by SSE + hydrated via API when the tab opens.
   *  Each run keeps its streamed output, so the list and each buffer are
   *  capped (#1018) — a long-lived tab must not grow with every check ever
   *  seen. */
  const taskChecks = ref<Record<string, TaskCheckRun[]>>({});
  /** Live remote run/queue detail per task (#0897), hydrated with the checks. */
  const taskRemoteActivity = ref<Record<string, RemoteTaskActivity | null>>({});
  /** Per-task log entries (Debug tab, 0310), hydrated via API when the tab opens. */
  const taskLogs = ref<Record<string, TaskLogEntry[]>>({});
  /** Per-task structured remote-validation events (#0568 Debug tab): which host
   *  ran, the exit code, and any infra/config error. Hydrated when the tab opens. */
  const taskRemoteEvents = ref<Record<string, RemoteValidationEvent[]>>({});
  const sortOrder = ref<SortOrder>(readSortOrder());
  const storySortOrder = ref<SortOrder>(readStorySortOrder());
  const storiesPageSortOrder = ref<StoryListSortOrder>(readStoriesPageSortOrder());
  /** Stories page filter (#1016): when true, completed stories are hidden. */
  const storiesPageHideCompleted = ref<boolean>(readStoriesPageHideCompleted());
  /** Done-task ids the human has acknowledged (0278). Persisted; a task whose
   *  id is here stays un-highlighted across reloads. */
  const doneAcked = ref<Set<string>>(readDoneAcked());
  /** Freeform-create ids whose PM flesh-out is still in flight (0320). Persisted. */
  const aiCreatePending = ref<Set<string>>(readIdSet(AI_CREATE_PENDING_KEY));
  /** Draft task ids the freeform PM flesh-out is actively working on (0335).
   *  Deliberately in-memory only — the server's registry dies with it, so a
   *  page reload reconciles from the index/`/api/board` payload instead of a
   *  persisted set that could outlive the actual run. */
  const pmWorkingIds = ref<Set<string>>(new Set());
  /** Task ids whose failure tl;dr the Debugger is generating right now
   *  (#0570). In-memory only, like `pmWorkingIds`: the state lives on the
   *  server for seconds at most, so a page reload reconciles to "not
   *  diagnosing" instead of a stale hint. */
  const tldrDiagnosingIds = ref<Set<string>>(new Set());
  /** Ready-task ids whose Start work request is in flight or awaiting the
   *  status flip to `active` (#0822). In-memory only — reconciles on reload. */
  const startWorkPendingIds = ref<Set<string>>(new Set());
  const startWorkPendingTimers: Record<string, ReturnType<typeof setTimeout>> = {};
  const START_WORK_PENDING_MAX_MS = 45_000;
  /** AI-created card ids awaiting the human's acknowledgement (0320). Persisted;
   *  an id here keeps the violet "newly created" highlight across reloads. */
  const aiCreateUnacked = ref<Set<string>>(readIdSet(AI_CREATE_UNACKED_KEY));
  /** Dismissible toasts stacked at the top-right. */
  const toasts = ref<ToastItem[]>([]);
  /**
   * A newer build parked on disk by a close-out (0143). Persisted so a page
   * reload does not drop the notice; cleared when the running server actually
   * serves that build.
   */
  const newVersion = ref<{ hash: string; buildAt: string | null } | null>(readNewVersion());
  /** True from clicking the notice until the reload swap reconnects. */
  const restarting = ref(false);

  let feedKey = 0;
  let toastId = 0;
  let es: EventSource | null = null;
  /**
   * SSE reconnect state (#1018). We take reconnection away from EventSource's
   * fixed `retry:` cadence so a server restart — or a proxy dropping the
   * stream — cannot make every open tab retry in lockstep and pile full board
   * refreshes into the server's boot window. `sseAttempt` counts consecutive
   * failures and resets on a real open/frame; the delay is exponential with
   * full jitter.
   */
  let sseAttempt = 0;
  let sseReconnectTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * When init()'s own index fetch completed, or 0 once consumed. Lets the FIRST
   * SSE open skip its refresh: init() fetched the index moments earlier and the
   * payload is ~1 MB at 200 tasks, so refetching it doubled the largest transfer
   * of a page load for data that could not have changed.
   *
   * Time-bounded rather than a plain flag, because the skip is only sound while
   * the two are genuinely adjacent. If the connection took a while to open,
   * events emitted in that window were never delivered and never replayed, so
   * the refresh has to happen. Reconnects always refresh — the stamp is cleared
   * after the first open.
   */
  let initRefreshAt = 0;
  /** Longest gap between init()'s fetch and the first SSE open that can be treated as "nothing happened". */
  const INIT_REFRESH_REUSE_MS = 2000;
  /**
   * Retry for the board refresh that runs on every SSE open (#1244). Frames
   * missed while the stream was down are never replayed, so a refresh that
   * failed on reconnect is not corrected by any later frame. On a quiet repo
   * that meant the pre-outage counts and error stayed up indefinitely. The
   * retry uses the stream's jittered backoff and is cancelled by a stream error,
   * because the next open refreshes again anyway.
   */
  let boardRetryTimer: ReturnType<typeof setTimeout> | null = null;
  let boardRetryAttempt = 0;
  let flashTimer: ReturnType<typeof setTimeout> | null = null;
  let transitionTimer: ReturnType<typeof setTimeout> | null = null;

  const repoName = computed(() => (health.value ? health.value.projectName : ""));
  const branch = computed(() => (health.value ? health.value.branch : null));
  const workDir = computed(() => (health.value ? health.value.workDir : "work"));
  const total = computed(() => tasks.value.length);
  const aiTasks = computed(() =>
    tasks.value.filter((t) => t.assignee === "ai" && t.status !== "done"),
  );

  /** Priority rank for the needs-you sort: p0 first, then p1/p2/p3. */
  const PRIORITY_RANK = TASK_PRIORITY_RANK;
  /** Tasks a human must act on (0125), deduped, priority-first then newest. */
  const humanNeeds = computed<HumanNeedsItem[]>(() => {
    const items: HumanNeedsItem[] = [];
    const seen = new Set<string>();
    for (const t of tasks.value) {
      // Archived tasks are parked (#0657): they never demand human action.
      if (t.isArchived) continue;
      const reasons = humanNeedsReasons(t);
      if (!reasons.length || seen.has(t.id)) continue;
      seen.add(t.id);
      items.push({ task: t, reasons });
    }
    return items.sort((a, b) => {
      const pa = PRIORITY_RANK[a.task.priority] ?? 99;
      const pb = PRIORITY_RANK[b.task.priority] ?? 99;
      if (pa !== pb) return pa - pb;
      const ua = a.task.updated_at ?? a.task.created_at ?? "";
      const ub = b.task.updated_at ?? b.task.created_at ?? "";
      return ub.localeCompare(ua);
    });
  });

  const fmtDate = (s: string | null): string => (s ? new Date(s).toLocaleString() : "—");

  /**
   * The board's per-status task lists, derived once per tasks/sort-order change
   * (#1018). `byStatus` used to filter and re-sort the entire task list on
   * every call, and `BoardColumn` calls it from its template twice per render
   * (list + empty check) for every column — at hundreds of tasks that was
   * thousands of comparisons per repaint. A computed keeps the same public
   * function API but makes repeated reads O(1).
   */
  const byStatusCache = computed<Record<string, Task[]>>(() => {
    const groups: Record<string, Task[]> = {};
    for (const task of tasks.value) {
      // Archived tasks are parked (#0657) and never appear in a column; they
      // live in `archivedTasks` instead.
      if (task.isArchived) continue;
      (groups[task.status] ??= []).push(task);
    }
    if (sortOrder.value !== "current") {
      for (const status of Object.keys(groups)) {
        groups[status] = sortTasks(groups[status], sortOrder.value, status);
      }
    }
    return groups;
  });
  const NO_TASKS: Task[] = [];
  const byStatus = (s: string): Task[] => byStatusCache.value[s] ?? NO_TASKS;

  /** Archived tasks (#0657) for the work queue's collapsible Archived list. */
  const archivedTasks = computed<Task[]>(() =>
    tasks.value
      .filter((t) => t.isArchived)
      .sort((a, b) => (b.updated_at ?? "").localeCompare(a.updated_at ?? "")),
  );

  /** Human-assigned tasks (#0816) for the work queue's collapsible Human list:
   *  the tasks carrying the violet human chip that still need a person. A done
   *  task needs nothing more, and an archived task is parked (it lives in
   *  `archivedTasks`), so both are excluded — the same "assigned to you" test
   *  `humanNeedsReasons` uses. */
  const humanTasks = computed<Task[]>(() =>
    tasks.value
      .filter((t) => t.assignee === "human" && t.status !== "done" && !t.isArchived)
      .sort((a, b) => (b.updated_at ?? "").localeCompare(a.updated_at ?? "")),
  );

  /** Held tasks (#0960) for the work queue's collapsible Held list: tasks
   *  parked out of ALL automation. Uses `isHoldActive` (tag-aware and
   *  expiry-aware) so a `hold` tag surfaces here exactly as the flag does, and
   *  a hold whose auto-release time has passed is no longer shown. */
  let heldList: Task[] = [];
  const heldTasks = computed<Task[]>(() => {
    const held: Task[] = [];
    for (const t of tasks.value) {
      if (t.status === "done" || t.isArchived) continue;
      // Short-circuit before reading the clock (#1018): with no held task the
      // computed then has no dependency on the one-second clock and is not
      // invalidated every second.
      if (taskIsHeld(t) && isHoldActive(t, holdNow.value)) held.push(t);
    }
    held.sort((a, b) => (b.updated_at ?? "").localeCompare(a.updated_at ?? ""));
    heldList = keepSameList(held, heldList);
    return heldList;
  });

  function setSortOrder(order: SortOrder): void {
    sortOrder.value = order;
    try {
      localStorage.setItem(SORT_ORDER_KEY, JSON.stringify(order));
    } catch {
      /* ignore quota / privacy-mode failures */
    }
  }

  function setStorySortOrder(order: SortOrder): void {
    storySortOrder.value = order;
    try {
      localStorage.setItem(STORY_SORT_ORDER_KEY, JSON.stringify(order));
    } catch {
      /* ignore quota / privacy-mode failures */
    }
  }

  function setStoriesPageSortOrder(order: StoryListSortOrder): void {
    storiesPageSortOrder.value = order;
    try {
      localStorage.setItem(STORIES_PAGE_SORT_ORDER_KEY, JSON.stringify(order));
    } catch {
      /* ignore quota / privacy-mode failures */
    }
  }

  function setStoriesPageHideCompleted(value: boolean): void {
    storiesPageHideCompleted.value = value;
    try {
      localStorage.setItem(STORIES_PAGE_HIDE_COMPLETED_KEY, JSON.stringify(value));
    } catch {
      /* ignore quota / privacy-mode failures */
    }
  }

  /**
   * True when a `done` task's highlight should still show: it became done
   * recently enough to be "fresh" AND the human hasn't acknowledged it.
   * Only ever true for `done` status.
   */
  function doneRecently(t: Pick<Task, "status" | "updated_at">): boolean {
    if (t.status !== "done") return false;
    const at = t.updated_at;
    if (!at || Number.isNaN(Date.parse(at))) return false;
    return Date.now() - Date.parse(at) < DONE_ACK_WINDOW_MS;
  }

  /** True when the task card should render the persistent "just done" highlight. */
  function needsAck(t: Pick<Task, "id" | "status" | "updated_at">): boolean {
    return doneRecently(t) && !doneAcked.value.has(t.id);
  }

  /** The number of unacked fresh-done tasks, for the Done column cap badge. */
  const doneAckCount = computed(() => {
    let n = 0;
    for (const t of tasks.value) if (needsAck(t)) n++;
    return n;
  });

  /** Clear the persistent highlight for a done task (human clicked Acknowledge). */
  function acknowledge(id: string): void {
    if (doneAcked.value.has(id)) return;
    const next = new Set(doneAcked.value);
    next.add(id);
    doneAcked.value = next;
    writeDoneAcked(next);
  }

  // Keep the in-memory ack set in sync across tabs (0278): another tab
  // acknowledging a done task must clear its highlight here too.
  if (typeof window !== "undefined") {
    window.addEventListener("storage", (ev) => {
      if (ev.key === DONE_ACKED_KEY) {
        doneAcked.value = readDoneAcked();
      } else if (ev.key === AI_CREATE_PENDING_KEY) {
        aiCreatePending.value = readIdSet(AI_CREATE_PENDING_KEY);
      } else if (ev.key === AI_CREATE_UNACKED_KEY) {
        aiCreateUnacked.value = readIdSet(AI_CREATE_UNACKED_KEY);
      }
    });
  }

  /** A freeform create actually spawned the PM agent (not the no-pm-agent or
   *  agent-failed fallback) — remember the draft so the card can flag when
   *  the flesh-out lands (0320). */
  function markAiCreatePending(id: string): void {
    if (aiCreatePending.value.has(id)) return;
    const next = new Set(aiCreatePending.value);
    next.add(id);
    aiCreatePending.value = next;
    writeIdSet(AI_CREATE_PENDING_KEY, next);
  }

  /**
   * A pending id is resolved without the "newly created" highlight (0320
   * review fix): the PM run failed server-side, or this tab itself moved the
   * stale draft. Either way the human demonstrably knows the task exists —
   * promoting it here would flag the card at the exact moment they act on it.
   */
  function dropAiCreatePending(id: string): void {
    if (!aiCreatePending.value.has(id)) return;
    const next = new Set(aiCreatePending.value);
    next.delete(id);
    aiCreatePending.value = next;
    writeIdSet(AI_CREATE_PENDING_KEY, next);
  }

  /** The AI creation completed — the flesh-out promoted the draft out of
   *  `draft` — so the card enters its persistent "newly created" highlight
   *  until acknowledged (0320). */
  function promoteAiCreated(id: string): void {
    if (aiCreatePending.value.has(id)) {
      const nextPending = new Set(aiCreatePending.value);
      nextPending.delete(id);
      aiCreatePending.value = nextPending;
      writeIdSet(AI_CREATE_PENDING_KEY, nextPending);
    }
    if (aiCreateUnacked.value.has(id)) return;
    const next = new Set(aiCreateUnacked.value);
    next.add(id);
    aiCreateUnacked.value = next;
    writeIdSet(AI_CREATE_UNACKED_KEY, next);
  }

  /** True when the card should render the persistent "newly created" highlight. */
  function needsCreateAck(id: string): boolean {
    return aiCreateUnacked.value.has(id);
  }

  /** Clear the AI-created highlight (human clicked Acknowledge). */
  function acknowledgeCreate(id: string): void {
    if (!aiCreateUnacked.value.has(id)) return;
    const next = new Set(aiCreateUnacked.value);
    next.delete(id);
    aiCreateUnacked.value = next;
    writeIdSet(AI_CREATE_UNACKED_KEY, next);
  }

  /** Treat a successful human task action as an implicit acknowledgement. */
  function acknowledgeHumanTaskAction(id: string): void {
    acknowledgeCreate(id);
  }

  /**
   * Reconcile the persisted pending set against a fresh board snapshot
   * (0320). A tab closed or disconnected while the PM agent ran missed the
   * SSE transition, so on (re)load any pending id whose task already left
   * `draft` promotes into the unacked highlight, and an id whose task
   * vanished (deleted while pending) is dropped. A no-op with nothing pending.
   */
  function reconcileAiCreatePending(): void {
    if (aiCreatePending.value.size === 0) return;
    const nextPending = new Set<string>();
    const nextUnacked = new Set(aiCreateUnacked.value);
    let promoted = false;
    for (const id of aiCreatePending.value) {
      const t = tasks.value.find((x) => x.id === id);
      if (!t) continue; // deleted while pending — drop
      if (t.status === "draft") {
        nextPending.add(id); // still being fleshed out
        continue;
      }
      if (!nextUnacked.has(id)) {
        nextUnacked.add(id);
        promoted = true;
      }
    }
    aiCreatePending.value = nextPending;
    writeIdSet(AI_CREATE_PENDING_KEY, nextPending);
    if (promoted) {
      aiCreateUnacked.value = nextUnacked;
      writeIdSet(AI_CREATE_UNACKED_KEY, nextUnacked);
    }
  }

  function recount(): void {
    const c: Counts = { draft: 0, inbox: 0, ready: 0, active: 0, review: 0, done: 0 };
    // Archived tasks are hidden from the column counters (#0657).
    for (const t of tasks.value) if (!t.isArchived) c[t.status] = (c[t.status] ?? 0) + 1;
    Object.assign(counts, c);
  }

  /**
   * Feed entries render as HTML; escape free text (story names, agent errors,
   * task titles, notes, rules, preview URLs). Coerces missing fields to "" so a
   * partial SSE payload can't throw inside the event handler.
   */
  function escapeHtml(text: unknown): string {
    return String(text ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  }

  function pushFeed(msg: string, color: string, kind: string): void {
    feed.unshift({ key: feedKey++, msg, color, kind, time: new Date().toTimeString().slice(0, 8) });
    if (feed.length > 30) feed.pop();
  }

  const TOAST_TIMEOUT = 6000;
  /** Recent toast messages with timestamps, used to suppress duplicates. */
  const recentToasts = new Map<string, number>();
  const DEDUP_WINDOW_MS = 100;

  function pushToast(message: string, type: ToastItem["type"] = "error"): ToastItem | null {
    const key = `${type}:${message}`;
    const now = Date.now();
    const last = recentToasts.get(key);
    if (last && now - last < DEDUP_WINDOW_MS) return null;
    recentToasts.set(key, now);
    const id = ++toastId;
    const toast = { id, message, type };
    toasts.value.unshift(toast);
    if (toasts.value.length > 5) toasts.value.pop();
    setTimeout(() => removeToast(id), TOAST_TIMEOUT);
    return toast;
  }

  function removeToast(id: number): void {
    toasts.value = toasts.value.filter((t) => t.id !== id);
  }

  function flash(id: string): void {
    flashId.value = id;
    if (flashTimer) clearTimeout(flashTimer);
    flashTimer = setTimeout(() => {
      if (flashId.value === id) flashId.value = null;
    }, 1200);
  }

  function startTransition(id: string, from: string, to: string): void {
    transitionState.value = { id, from, to };
    if (transitionTimer) clearTimeout(transitionTimer);
    transitionTimer = setTimeout(() => {
      transitionState.value = null;
    }, 800);
  }

  /**
   * Store or clear the inline move-to-done error for a task. A fresh failure
   * (anything but a refresh-time re-hydration) forgets an earlier dismissal, so
   * hitting the same error again is never hidden.
   */
  function setDoneError(
    id: string,
    err: DoneError | null,
    opts: { hydrated?: boolean } = {},
  ): void {
    const next = { ...doneErrors.value };
    if (err === null) delete next[id];
    else {
      next[id] = err;
      if (!opts.hydrated) forgetDismissedDoneError(id);
    }
    doneErrors.value = next;
  }

  /**
   * The user dismissed this task's move-to-done error: hide it, and remember
   * which failure it was so a page refresh does not bring it back.
   */
  function dismissDoneError(id: string): void {
    const err = doneErrors.value[id];
    if (err) rememberDismissedDoneError(id, doneErrorKey(err));
    setDoneError(id, null);
  }

  /**
   * A failed close-out job survives a refresh on the server; re-surface its
   * error (unless the user dismissed that exact failure) so it cannot be
   * forgotten and hit again. The live SSE path and this one build the same
   * `DoneError` from the same (phase, reason).
   */
  async function refreshDoneErrors(): Promise<void> {
    try {
      const r = await api<{ ok: boolean; jobs: IntegrationJobSummary[] }>("/api/integration-jobs");
      const dismissed = readDismissedDoneErrors();
      for (const job of r.jobs ?? []) {
        if (job.phase !== "failed" || !job.reason) continue;
        const existing = doneErrors.value[job.taskId];
        if (existing) {
          setDoneError(
            job.taskId,
            { ...existing, mainChangedSinceFailure: job.mainChangedSinceFailure },
            { hydrated: true },
          );
          continue;
        }
        const task = tasks.value.find((t) => t.id === job.taskId);
        if (task && task.status !== "review") continue;
        const err: DoneError = {
          ...describeCloseOutFailure(job.failedPhase, job.reason),
          logPath: job.logPath,
          failedAt: job.failedAt,
          mainChangedSinceFailure: job.mainChangedSinceFailure,
          tldr: job.debugTldr,
        };
        if (dismissed[job.taskId] === doneErrorKey(err)) continue;
        setDoneError(job.taskId, err, { hydrated: true });
      }
    } catch {
      /* non-fatal — the live SSE path still reports new failures */
    }
  }

  /** The inline move-to-done error for a task, or null when none is pending. */
  const doneErrorFor = (id: string): DoneError | null => doneErrors.value[id] ?? null;

  /** Store or clear a failed handoff-finalization reason for a task (0507). */
  function setHandoffError(id: string, message: string | null): void {
    const next = { ...handoffErrors.value };
    if (message === null) delete next[id];
    else next[id] = message;
    handoffErrors.value = next;
  }

  /** Why this task's last handoff finalization failed, or null. */
  const handoffErrorFor = (id: string): string | null => handoffErrors.value[id] ?? null;

  /**
   * True while a handoff finalization is in flight for a task: the server has
   * claimed the slot (so `pendingHandoff` reads true) but has not yet written
   * `status: review`. This is the "running checks…" state the task card shows.
   */
  function handoffInFlight(id: string): boolean {
    const handoff = handoffStatuses.value[id];
    if (handoff?.state === "running") return handoff.stale !== true;
    if (handoff && ["passed", "failed", "deferred", "superseded"].includes(handoff.state))
      return false;
    const step = handoffSteps.value[id];
    if (step) return step !== "done" && step !== "failed" && step !== "superseded";
    // After a reload SSE has not replayed `handoff:*`, but the hydrated check
    // runs still show a finalization gate in flight.
    return (taskChecks.value[id] ?? []).some((r) => r.running && r.kind === "handoff-finalize");
  }

  /** Uncommitted files pending a move-to-done decision (0204/#0512), or [] when the modal is not needed. */
  const dirtyFilesFor = (id: string): string[] => dirtyCheckouts.value[id]?.files ?? [];

  /** Which checkout the pending uncommitted files are in — `main` (0204) or the
   *  task's worktree (#0512). The modal words itself from this. */
  const dirtyScopeFor = (id: string): DirtyScope => dirtyCheckouts.value[id]?.scope ?? "main";

  /** Clear the pending uncommitted-changes confirmation for a task (user chose Cancel). */
  function clearDirtyCheckout(id: string): void {
    const next = { ...dirtyCheckouts.value };
    delete next[id];
    dirtyCheckouts.value = next;
  }

  function clearWorktreeHandoffConflict(id: string): void {
    const next = { ...worktreeHandoffConflicts.value };
    delete next[id];
    worktreeHandoffConflicts.value = next;
  }

  function worktreeHandoffConflictFor(id: string): WorktreeHandoffConflict | null {
    return worktreeHandoffConflicts.value[id] ?? null;
  }

  async function discardWorktreeHandoffEdits(t: Task): Promise<void> {
    const r = await api<{ ok: boolean; error?: string }>(
      `/api/tasks/${t.id}/worktree-handoff/discard`,
      { method: "POST" },
    );
    if (!r.ok) {
      const message = r.error ?? "could not discard post-handoff edits";
      pushToast(message, "error");
      throw new Error(message);
    }
    clearWorktreeHandoffConflict(t.id);
  }

  async function sendBackFromHandoffConflict(t: Task): Promise<void> {
    await patchTask(t.id, {
      status: "active",
      note: "sent back after worktree changed post-handoff",
    });
    clearWorktreeHandoffConflict(t.id);
    acknowledgeHumanTaskAction(t.id);
  }

  /**
   * Fire an attention notification for a monitored state transition (0100):
   * review-ready, paused, stuck, or needs-attention. Only the user's enabled
   * channels (bell sound / push) run, gated per event type. Best-effort —
   * never throws into the SSE pipeline.
   */
  function notifyAttention(type: NotificationType, t: Task): void {
    const notifications = useNotificationsStore();
    if (!notifications.types[type]) return;
    const label = `#${t.id} · ${t.title}`;
    if (type === "review") {
      void notifications.notify(type, "Task ready for review", label);
    } else if (type === "paused") {
      void notifications.notify(type, "Task paused", label);
    } else if (type === "stuck") {
      void notifications.notify(type, "Task looks stuck", label);
    } else if (type === "autoApproved") {
      void notifications.notify(type, "Auto-approved by policy", label);
    } else {
      void notifications.notify(type, "Task needs attention", label);
    }
  }

  function applyEvent(e: RepoEvent): void {
    eventCount.value++;
    if (e.type === "repo.status") {
      // Sidebar git-state row (#0584). The server emits this only when the
      // computed state differs, so applying it is all the reconciliation
      // there is — no feed entry, this indicator is always on screen.
      applyGitStatus(e.status);
      return;
    }
    if (e.type === "story.definitionsChanged") {
      void refresh();
      return;
    }
    if (e.type === "bookkeeping.recovered") {
      pushToast(`Recovered and committed ${e.paths.join(", ")}`, "success");
      return;
    }
    if (e.type === "input.enriched") {
      // Background PM enrichment (#0628): the POST returned the raw input and
      // the PM wrote title/type/area afterwards — swap it in place so the
      // Inputs view shows the AI-written title without a manual refresh. An
      // id the store has not seen (another tab created it) falls back to a
      // refetch. Either way, the in-progress spinner (#0631) clears. When the
      // event carries a stale creation-time snapshot (failure before #0631 r4),
      // keep the newer local row (#0631 r4).
      const idx = inputs.value.findIndex((i) => i.id === e.id);
      if (idx >= 0) {
        const local = inputs.value[idx];
        if (e.input.updatedAt >= local.updatedAt) inputs.value[idx] = e.input;
      } else void refreshInputs();
      markEnriched(e.id);
      window.dispatchEvent(new Event("repoos:inputs-updated"));
      return;
    }
    if (e.type === "story.pmFinished") {
      // The New story pane acknowledges immediately and the PM fleshes the
      // story out in the background, so report the outcome here.
      if (e.ok) {
        const n = e.taggedTaskIds.length;
        pushFeed(
          `<b>story ready</b> ${escapeHtml(e.name)}${n ? ` — ${n} existing task${n === 1 ? "" : "s"} added` : ""}`,
          "#7dd3a8",
          "story.pmFinished",
        );
      } else {
        const reason = e.reason ?? "unknown error";
        pushFeed(
          `<b>PM agent failed</b> on a new story — kept as written: ${escapeHtml(reason)}`,
          "#ffb454",
          "story.pmFinished",
        );
        pushToast(`PM agent couldn't flesh out the new story — kept as written: ${reason}`);
      }
      return;
    }
    if (e.type === "hello") {
      // Every SSE (re)connect announces a server. If this server already runs
      // the build the notice points at, a reload landed (or the server was
      // restarted into it) — clear the notice. Otherwise it persists. A
      // replacement server also loses old SSE `agent.exited` events, so
      // reconcile the authoritative running set here to avoid phantom
      // “coding…” indicators after a reload.
      void reconcileVersion();
      void fetchRunning();
      void fetchQueued();
      // A close-out outcome that fired while this tab was disconnected is not
      // replayed (#0640); pull the durable list so the bell can catch up.
      void useNoticesStore().pollCloseOutOutcomes();
      void useNoticesStore().pollAttention();
      return;
    }
    if (e.type === "build.available") {
      // A close-out parked a newer build on disk (0143). The server keeps
      // serving the current build until the user clicks the notice.
      setNewVersion(e.hash, e.buildAt);
      pushFeed(`<b>new build</b> available — restart to apply`, "#39e0ff", "build.available");
      return;
    }
    if (e.type === "reload.failed") {
      // The reload swap failed and the old server kept serving (no outage).
      // Release the "Restarting…" state so the notice stays actionable.
      restarting.value = false;
      const reason = typeof e.reason === "string" && e.reason ? `: ${e.reason}` : "";
      pushToast(
        e.restartNeeded === true
          ? `Restart needed${reason} — automatic reload stopped after repeated failures`
          : `Restart failed${reason} — the server kept running the current build`,
        "error",
      );
      if (e.restartNeeded === true) {
        pushFeed(
          `<b>restart needed</b> — automatic reload stopped after repeated failures`,
          "#ff6b6b",
          "reload.failed",
        );
      }
      return;
    }
    if (e.type === "close-out.outcome") {
      // A Move to done finished (#0640). The notices store owns the bell feed,
      // dedupe and dismiss state; hand it the durable outcome verbatim. The
      // list endpoint backfills the same events on load/reconnect, so this is
      // only the live path.
      useNoticesStore().ingestCloseOutOutcome(e.outcome);
      return;
    }
    if (e.type === "attention.updated") {
      void useNoticesStore().pollAttention();
      return;
    }
    if (e.type === "reminder.changed") {
      void useRemindersStore().refresh();
      return;
    }
    if (e.type === "schedule.changed") {
      void refreshSchedules();
      return;
    }
    if (e.type === "schedule.run") {
      void refreshSchedules();
      if (e.ok && e.taskId) {
        pushToast(`Scheduled task created #${e.taskId}`, "info");
        void refresh();
      } else if (!e.ok) {
        pushToast(e.error ?? "Scheduled run failed", "error");
      }
      return;
    }
    if (e.type === "built-in.run") {
      // A built-in agent finished (0439). Scheduled runs are otherwise
      // invisible, so this toast is the only signal the human gets — and it
      // carries the finding count whether or not a task was filed.
      const noun = e.findings === 1 ? "1 finding" : `${e.findings} findings`;
      pushToast(builtInRunNotice(e), "info");
      if (e.runDoc) {
        pushFeed(
          `<b>${escapeHtml(e.label || e.agent)}</b> ${noun} — ${escapeHtml(e.runDoc)}`,
          "#39e0ff",
          "built-in.run",
        );
      }
      return;
    }
    if (e.type === "task.created") {
      if (!tasks.value.find((t) => t.id === e.task.id)) tasks.value.push(e.task);
      recount();
      if (e.task.dependsOn?.length) void refresh().catch(onError);
      pushFeed(
        `<b>created</b> #${e.task.id} ${escapeHtml(e.task.title)}`,
        "#4ef0a8",
        "task.created",
      );
      flash(e.task.id);
    } else if (e.type === "task.updated") {
      const i = tasks.value.findIndex((t) => t.id === e.task.id);
      const before = i >= 0 ? tasks.value[i] : null;
      const prevStatus = e.prev?.status;
      const statusChanged =
        prevStatus !== undefined && prevStatus !== e.task.status && before !== null;
      if (e.task.status !== "active") {
        pausedIds.value = pausedIds.value.filter((id) => id !== e.task.id);
      }
      // The server's index has no preview state, so carry the drawer's live
      // preview across updates (it only changes via `preview` events).
      // The retry counters live in `extra` on the full Task the SSE payload
      // carries (unlike the board fetch, which has them as first-class
      // fields) — derive all three the same way toBoardTask() does (#0385),
      // so the auto-repair messaging updates live without a reload.
      const checkRetryCount = retryCountFrom(e.task, "check") ?? before?.checkRetryCount ?? 0;
      const mergeConflictRetryCount =
        retryCountFrom(e.task, "mergeConflict") ?? before?.mergeConflictRetryCount ?? 0;
      const handoffSignalRetryCount =
        retryCountFrom(e.task, "handoffSignal") ?? before?.handoffSignalRetryCount ?? 0;
      const merged = {
        ...e.task,
        preview: e.task.preview ?? before?.preview ?? null,
        blockedBy: e.task.blockedBy ?? before?.blockedBy ?? [],
        // Preview target candidates are attached by GET /api/board and
        // /api/tasks/:id, not the SSE payload — carry them across updates so
        // the drawer's picker doesn't vanish on a background task.updated (#0379).
        previewTargets: e.task.previewTargets ?? before?.previewTargets ?? [],
        checkRetryCount,
        mergeConflictRetryCount,
        handoffSignalRetryCount,
      };
      if (i >= 0) tasks.value[i] = merged;
      else tasks.value.push(merged);
      if (merged.status !== "ready") clearStartWorkPendingLocal(e.task.id);
      const ui = useUiStore();
      // Sync the drawer's copy without re-deriving the tab: a background
      // update (e.g. the debounced agent+model override save) must not bounce
      // the user off the pm/dev/review tab they're viewing (0312).
      if (ui.active && ui.active.id === e.task.id) ui.syncActive(merged);
      recount();
      // A persisted tl;dr (or a cleared failure) supersedes the "diagnosing…"
      // hint — the SSE pass events can arrive out of order around a refresh.
      if (merged.debugTldr || !merged.needsInput) clearTldrDiagnosingLocal(e.task.id);
      // AI-created card (0320): the PM agent's flesh-out lands as a
      // draft -> default-status patch, and that transition is the
      // "creation completed" moment — move the card into its persistent
      // highlight. Only ids this browser marked at create time qualify, so
      // manually created tasks are never affected.
      if (
        prevStatus === "draft" &&
        e.task.status !== "draft" &&
        aiCreatePending.value.has(e.task.id)
      ) {
        promoteAiCreated(e.task.id);
      }
      // A close-out error only makes sense while the task is still in review;
      // once it leaves review (done, moved back, etc.) the stale card would
      // mislead, so drop it.
      if (e.task.status !== "review") setDoneError(e.task.id, null);
      // The close-out confirmation records (dirty checkout 0204/#0512, handoff
      // conflict #0598/#0834) only make sense while the task sits in review.
      // Drop them when it leaves, so a stale record can't open the app-level
      // dialog for a task that already moved on.
      if (e.task.status !== "review") {
        if (dirtyCheckouts.value[e.task.id]) clearDirtyCheckout(e.task.id);
        if (worktreeHandoffConflicts.value[e.task.id]) clearWorktreeHandoffConflict(e.task.id);
      }
      const changed = Object.keys(e.prev ?? {});
      const statusBit =
        e.prev && e.prev.status !== undefined
          ? ` → <span style="color:${statusColor(e.task.status)}">${e.task.status}</span>`
          : "";
      pushFeed(
        `<b>updated</b> #${e.task.id}${statusBit} <span style="color:var(--txt-faint)">(${changed.join(", ")})</span>`,
        statusColor(e.task.status),
        "task.updated",
      );
      flash(e.task.id);
      if (statusChanged) {
        startTransition(e.task.id, prevStatus!, e.task.status);
        // #1338: entering or leaving review replaces the handoff record.
        if (e.task.status === "review" || prevStatus === "review") {
          void refreshHandoffStatus(e.task.id);
        }
      }
      if (
        (statusChanged && (prevStatus === "done" || e.task.status === "done")) ||
        e.prev?.dependsOn !== undefined
      ) {
        void refresh().catch(onError);
      }
      // Attention notifications (0100): only on a genuine transition, never on
      // page load for a task that already sits in a monitored state.
      //
      // A "stuck" transition is detected from the watchdog's own activity
      // marker rather than a status pair. The watchdog surfaces a stuck task
      // into `review` whenever its worktree holds reviewable work (the common
      // case) or into `ready` when it has none, and escalates a stuck task to
      // `needsInput` when auto-transition is off — so no single status change
      // uniquely identifies "stuck". Its marker, written into the task body on
      // every surface/escalation, is the authoritative signal. Keying off it
      // also means a manual `active`->`review` handoff (or an `active`->`ready`
      // rollback) is never misreported as stuck.
      const prevNeedsInput = e.prev?.needsInput;
      const watchdogStuck =
        before &&
        /watchdog: auto-surfaced stuck task|watchdog: escalated to needs_input/i.test(
          e.task.body ?? "",
        );
      if (watchdogStuck) {
        notifyAttention("stuck", e.task);
      } else if (before && statusChanged && prevStatus === "active" && e.task.status === "review") {
        notifyAttention("review", e.task);
      } else if (before && prevNeedsInput === false && e.task.needsInput === true) {
        // A user-set needs-attention flag (the `needsInput` marker is what the
        // watchdog escalation does NOT carry).
        notifyAttention("needsInput", e.task);
      }
    } else if (e.type === "task.deleted") {
      tasks.value = tasks.value.filter((t) => t.id !== e.id);
      const ui = useUiStore();
      if (ui.active && ui.active.id === e.id) ui.close();
      setDoneError(e.id, null);
      clearPmWorkingLocal(e.id);
      clearStartWorkPendingLocal(e.id);
      recount();
      void refresh().catch(onError);
      pushFeed(`<b>deleted</b> #${e.id}`, "#ff6b7d", "task.deleted");
    } else if (e.type === "task.aiCreateFailed") {
      // The PM flesh-out for a freeform create failed server-side (0320
      // review fix): the draft is kept with its original prompt and nothing
      // will promote it. Clear the pending id in every tab so a later manual
      // draft -> board move cannot falsely flag the card as newly created.
      const wasPending = aiCreatePending.value.has(e.id);
      dropAiCreatePending(e.id);
      if (wasPending) {
        // The server captures a specific reason (a CLI error, a usage-limit
        // rejection, unparseable output, ...) and puts it on this very
        // event — show it instead of a generic "failed" with no clue why,
        // which used to hide even a clean, actionable error like a Cursor
        // usage-limit message.
        pushFeed(
          `<b>PM agent failed</b> on #${e.id} — draft kept as-is: ${escapeHtml(e.reason)}`,
          "#ffb454",
          "task.aiCreateFailed",
        );
      }
    } else if (e.type === "task.pmWorking") {
      // The PM agent started fleshing this draft out (0335) — show the live
      // "PM is working" indicator on the card and in the task panel.
      markPmWorkingLocal(e.id);
      pushFeed(`<b>PM is working</b> on #${e.id}`, "#9d7bff", "task.pmWorking");
    } else if (e.type === "task.pmFinished") {
      // The PM flesh-out ended — success or failure (0335). The server emits
      // this on every exit path, so the indicator can never get stuck.
      clearPmWorkingLocal(e.id);
    } else if (e.type === "task.debugTldr") {
      // The Debugger is generating (or gave up on) the failure tl;dr (#0570).
      // `finished` fires on every exit path, so the "diagnosing…" hint in the
      // drawer can never get stuck.
      if (e.state === "started") markTldrDiagnosingLocal(e.id);
      else clearTldrDiagnosingLocal(e.id);
    } else if (e.type === "task.doneErrorTldr") {
      const existing = doneErrors.value[e.id];
      if (existing) {
        setDoneError(e.id, { ...existing, tldr: e.tldr });
      }
    } else if (e.type === "agent.running") {
      if (!runningIds.value.includes(e.id)) {
        runningIds.value = [...runningIds.value, e.id];
      }
      pausedIds.value = pausedIds.value.filter((id) => id !== e.id);
      // Cancel any pending "paused" debounce — a new turn is starting.
      if (pendingPauseTimers.value[e.id]) {
        clearTimeout(pendingPauseTimers.value[e.id]);
        const next = { ...pendingPauseTimers.value };
        delete next[e.id];
        pendingPauseTimers.value = next;
      }
      runningSince.value = { ...runningSince.value, [e.id]: e.at };
      agentActivityAt.value = { ...agentActivityAt.value, [e.id]: e.at };
      clearStartWorkPendingLocal(e.id);
      pushFeed(`<b>agent coding</b> on #${e.id}`, "#9d7bff", "agent.running");
    } else if (e.type === "agent.queued") {
      clearStartWorkPendingLocal(e.id);
      if (!queuedIds.value.includes(e.id)) {
        queuedIds.value = [...queuedIds.value, e.id];
      }
      if (e.reason && e.detail) {
        queuedAgentMeta.value = {
          ...queuedAgentMeta.value,
          [e.id]: { reason: e.reason, detail: e.detail },
        };
      }
    } else if (e.type === "agent.dequeued") {
      queuedIds.value = queuedIds.value.filter((x) => x !== e.id);
      if (queuedAgentMeta.value[e.id]) {
        const next = { ...queuedAgentMeta.value };
        delete next[e.id];
        queuedAgentMeta.value = next;
      }
    } else if (e.type === "agent.output") {
      if (e.id === CTO_SESSION_ID) {
        // CTO board-monitor conversation output — routed to the CTO panel's
        // lines buffer, never into a task transcript.
        cto.value.lines = appendCapped(cto.value.lines, e.entry, OUTPUT_MAX_LINES);
        return;
      }
      if (e.id.startsWith(REVIEW_SESSION_PREFIX)) {
        // Reviewer conversation output — routed to the review lines buffer,
        // never into the engineer transcript.
        const tid = e.id.slice(REVIEW_SESSION_PREFIX.length);
        const state = reviews.value[tid];
        if (!state) return;
        state.lines = appendCapped(state.lines ?? [], e.entry, OUTPUT_MAX_LINES);
        return;
      }
      const prev = outputs.value[e.id];
      if (prev) {
        appendCapped(prev, e.entry, OUTPUT_MAX_LINES);
      } else {
        outputs.value[e.id] = [e.entry];
      }
      // Mutate the map in place: a spread here copied a key per task for every
      // streamed line and invalidated every reader of the map (#1018).
      agentActivityAt.value[e.id] = new Date().toISOString();
    } else if (e.type === "agent.stats") {
      agentStats.value = { ...agentStats.value, [e.id]: e.stats };
    } else if (e.type === "agent.exited") {
      const wasRunning = runningIds.value.includes(e.id);
      runningIds.value = runningIds.value.filter((x) => x !== e.id);
      runningSince.value = Object.fromEntries(
        Object.entries(runningSince.value).filter(([id]) => id !== e.id),
      );
      agentActivityAt.value = { ...agentActivityAt.value, [e.id]: e.at };
      agentExitedAt.value = { ...agentExitedAt.value, [e.id]: Date.now() };
      // A deliberate pause (0100): a running agent stops on a task that stays
      // `active` (and neither needs input nor handed off to review).  Instead
      // of firing immediately we debounce — a new turn (agent.running) or a
      // status change (task.updated for the handoff) will cancel the timer.
      // This avoids two races:
      //  1. Every normal turn boundary emits agent.exited while the task
      //     remains active; the next agent.running cancels the pending timer.
      //  2. On a handoff the server emits agent.exited *before* the
      //     handoff's task.updated (active→review); the timer fires after
      //     3 s and sees the task is no longer active, so no false "paused".
      if (wasRunning) {
        const timer = setTimeout(() => {
          const next = { ...pendingPauseTimers.value };
          delete next[e.id];
          pendingPauseTimers.value = next;
          const exited = tasks.value.find((t) => t.id === e.id);
          if (exited && exited.status === "active" && !exited.needsInput) {
            notifyAttention("paused", exited);
          }
        }, PAUSE_DEBOUNCE_MS);
        const prev = pendingPauseTimers.value[e.id];
        if (prev) clearTimeout(prev);
        pendingPauseTimers.value = { ...pendingPauseTimers.value, [e.id]: timer };
      }
      // #0444: an idle agent gets no status line at all. The running state is
      // conveyed by the pulsing AiChatThinking indicator, which simply stops
      // being rendered once the agent exits. The feed entry below is the whole
      // record; the transcript itself stays clean.
      pushFeed(`<b>agent stopped</b> on #${e.id}`, "#ffb454", "agent.exited");
    } else if (e.type === "task.progress") {
      // #0507: `handoff:*` is the OTHER pipeline — the finalization that moves
      // a task to `review`. Keep it out of `doneSteps` so its vocabulary is
      // never read through the close-out map's labels.
      if (e.step.startsWith("handoff:")) {
        const stage = e.step.slice("handoff:".length);
        handoffSteps.value = { ...handoffSteps.value, [e.id]: stage };
        if (stage === "failed") {
          const detail = e.detail ?? "handoff finalization failed";
          setHandoffError(e.id, detail);
          // One toast, not a permanent badge: the task stays `active`, so the
          // card keeps showing the agent's own state and the reason lives in
          // the activity log and the transcript. Re-asking clears it.
          pushToast(`#${e.id} stayed active — ${detail}`, "error");
        } else if (stage === "done") {
          setHandoffError(e.id, null);
        }
        // #1338: every terminal stage rewrites the server's handoff record, so
        // re-read it; otherwise the store keeps a stale `running` snapshot.
        if (["done", "failed", "superseded", "deferred", "review"].includes(stage)) {
          void refreshHandoffStatus(e.id);
        }
      } else if (e.step.startsWith("checkpoint-recovery")) {
        // #0834: keep the post-handoff checkpoint recovery vocabulary out of
        // `doneSteps` (its default label would read "Merging branch…"). Only
        // the bare step means recovery is running; the terminal `-done`,
        // `-failed` and `-cancelled` steps clear it.
        setCheckpointRecovery(e.id, e.step === "checkpoint-recovery");
      } else {
        doneSteps.value = { ...doneSteps.value, [e.id]: e.step };
      }
      // Background close-out failure (0199): the /done POST only enqueues the
      // job, so a later failure arrives here as an SSE event. Surface it as the
      // inline done error the card/drawer already render. A failed checkpoint
      // recovery (#0834) stays in `review`, so it needs the same inline error —
      // otherwise the task just sits there with no signal.
      if ((e.step === "failed" || e.step === "checkpoint-recovery-failed") && e.detail) {
        // Background close-out failure (0199, 0215): the /done POST only
        // enqueues the job, so a later failure arrives here as an SSE event.
        // The job's failing `phase` (when known) and its `reason` drive the
        // message, so a `check failed` reason never reads like a conflict.
        //
        // A failure for a task that is already `done` is moot (#0289): the
        // task finished through an earlier close-out and this is a duplicate
        // or stale job. Surfacing it would leave a permanent, misleading
        // error badge on an already-finished task, so skip it.
        if (tasks.value.find((t) => t.id === e.id)?.status !== "done") {
          setDoneError(e.id, {
            ...describeCloseOutFailure(e.phase, e.detail),
            logPath: e.logPath,
            failedAt: e.at,
            tldr: e.tldr,
          });
          void refreshDoneErrors();
        }
      }
    } else if (e.type === "task.corrected") {
      // The server patched the main copy to match the worktree's committed
      // state because the agent's fail-safe checklist silently failed — worth
      // surfacing, not papering over.
      pushFeed(
        `<b>board self-healed</b> #${e.id} — ${escapeHtml(e.note)}`,
        "#ffb454",
        "task.corrected",
      );
    } else if (e.type === "task.autoApproved") {
      const t = tasks.value.find((task) => task.id === e.id);
      if (t) notifyAttention("autoApproved", t);
      pushFeed(
        `<b>auto-approved</b> #${e.id} — ${escapeHtml(e.rule)}`,
        "#3dd68c",
        "task.autoApproved",
      );
    } else if (e.type === "preview") {
      // A preview started or stopped for a task: reflect it on the stored task
      // and, when the drawer is open on that task, on the drawer's copy.
      const i = tasks.value.findIndex((t) => t.id === e.id);
      if (i >= 0) {
        const updated = { ...tasks.value[i], preview: e.preview };
        tasks.value[i] = updated;
        const ui = useUiStore();
        if (ui.active && ui.active.id === e.id) ui.syncActive(updated);
      }
      pushFeed(
        e.preview
          ? e.preview.starting
            ? `<b>preview building</b> for #${e.id}`
            : `<b>preview</b> #${e.id} at <span class="mono">${escapeHtml(e.preview.url)}</span>`
          : `<b>preview stopped</b> for #${e.id}`,
        e.preview && !e.preview.starting ? "#39e0ff" : "#ffb454",
        "preview",
      );
    } else if (e.type === "review") {
      // The review agent started or finished on a task in review. Mark it live
      // immediately, then pull the finished report from the server.
      const prev = reviews.value[e.id];
      reviews.value = {
        ...reviews.value,
        [e.id]: {
          running: e.state === "running",
          enabled: true,
          report: prev?.report ?? null,
          lines: prev?.lines ?? [],
        },
      };
      if (e.state === "running") {
        pushFeed(`<b>agent review</b> started on #${e.id}`, "#ffb454", "review");
      } else if (e.state !== "cancelled") {
        void loadReview(e.id);
        pushFeed(
          e.state === "ready"
            ? `<b>agent review</b> ready for #${e.id}`
            : e.state === "incomplete"
              ? `<b>agent review incomplete</b> on #${e.id} — no verdict in report`
              : `<b>agent review failed</b> on #${e.id}${e.error ? ` — ${escapeHtml(e.error)}` : ""}`,
          e.state === "ready" ? "#39e0ff" : e.state === "incomplete" ? "#ffb454" : "#ff6b7d",
          "review",
        );
      }
    } else if (e.type === "cto") {
      // The CTO monitor started or finished a pass. Track it live; when a run
      // ends (ready/failed/cancelled) pull the authoritative report, which is
      // written only once the run completes.
      cto.value = { ...cto.value, running: e.state === "running" };
      if (e.state !== "running") {
        void loadCTO();
      }
    } else if (e.type === "index.rebuilt") {
      void refresh();
    } else if (e.type === "config.changed") {
      // `repoos.toml` changed on disk (a hand edit, or a close-out merge to the
      // primary branch) and the server re-read it (#0681). Refresh the board and
      // the open drawer so config-derived state — notably the task's
      // `previewTargets` — reflects the new preview config without a restart.
      void refresh();
      const ui = useUiStore();
      if (
        ui.active?.id &&
        !(typeof window !== "undefined" && isShotPreviewCaptureActive(window.location))
      ) {
        void fetchTask(ui.active.id)
          .then((t) => {
            if (ui.active?.id === t.id) ui.syncActive(t);
          })
          .catch(() => {
            /* the drawer refetches on demand */
          });
      }
    } else if (e.type === "system.stats") {
      // A hidden tab renders nothing; applying a 5-second system sample there
      // only schedules paint work the browser throttles anyway (#1018). The
      // next visible sample lands within 5s of returning.
      if (typeof document === "undefined" || document.visibilityState !== "hidden") {
        systemStats.value = shotFixturePinnedSystemStats() ?? e.stats;
      }
    } else if (e.type === "auto-engineering.state") {
      autoEng.value = e.state;
    } else if (e.type === "integration") {
      // #0782: a preview shot fixture pins its seeded pipeline snapshot, so a
      // live SSE update cannot replace it mid-capture (the card would fall
      // back to the real idle pipeline before the screenshot).
      integration.value = shotFixturePinnedIntegration() ?? e.pipeline;
    } else if (e.type === "test-run.started") {
      testRun.running = true;
      testRun.startedAt = e.at;
      testRun.finishedAt = null;
      testRun.code = null;
      testRun.output = "";
    } else if (e.type === "test-run.output") {
      testRun.output = capTail(testRun.output + e.chunk, TEST_RUN_OUTPUT_MAX_CHARS);
    } else if (e.type === "test-run.done") {
      testRun.running = false;
      testRun.finishedAt = e.at;
      testRun.code = e.code;
    } else if (e.type === "task-check.started") {
      const runs = taskChecks.value[e.taskId] ?? (taskChecks.value[e.taskId] = []);
      runs.push({
        id: e.checkId,
        taskId: e.taskId,
        kind: e.checkKind,
        startedAt: e.at,
        finishedAt: null,
        durationMs: null,
        running: true,
        passed: null,
        code: null,
        output: "",
        scope: e.scope,
        machine: e.machine,
        lastProgressAt: e.at,
      });
      if (runs.length > TASK_CHECK_RUNS_MAX) runs.splice(0, runs.length - TASK_CHECK_RUNS_MAX);
    } else if (e.type === "task-check.output") {
      const run = taskChecks.value[e.taskId]?.find((r) => r.id === e.checkId);
      if (run) {
        run.lastProgressAt = e.at;
        run.output = capTail(run.output + e.chunk, CHECK_OUTPUT_MAX_CHARS);
        const marker = "::repoos-check-progress::";
        const at = run.output.lastIndexOf(marker);
        if (at >= 0) {
          const line = run.output.slice(at + marker.length).split(/\r?\n/, 1)[0];
          try {
            const p = JSON.parse(line) as {
              stepsDone?: number;
              stepsTotal?: number;
              testsDone?: number;
              testsTotal?: number;
              testsPass?: number;
              currentStep?: number;
              stepName?: string | null;
              attempt?: number;
              reason?: string;
            };
            run.stepsDone = p.stepsDone ?? run.stepsDone;
            run.stepsTotal = p.stepsTotal ?? run.stepsTotal;
            run.testsDone = p.testsDone ?? run.testsDone;
            run.testsTotal = p.testsTotal ?? run.testsTotal;
            run.testsPass = p.testsPass ?? run.testsPass;
            run.currentStep = p.currentStep ?? run.currentStep;
            run.stepName = p.stepName ?? run.stepName;
            if (Object.hasOwn(p, "testsDone")) run.testsDone = p.testsDone ?? null;
            if (Object.hasOwn(p, "testsTotal")) run.testsTotal = p.testsTotal ?? null;
            if (Object.hasOwn(p, "testsPass")) run.testsPass = p.testsPass ?? null;
            run.attempt = p.attempt ?? run.attempt;
            run.attemptReason = p.reason ?? run.attemptReason;
          } catch {
            /* record may span SSE chunks */
          }
        }
      }
    } else if (e.type === "task-check.done") {
      const run = taskChecks.value[e.taskId]?.find((r) => r.id === e.checkId);
      if (run) {
        run.running = false;
        run.finishedAt = e.at;
        run.durationMs = e.durationMs;
        run.code = e.code;
        run.passed = e.passed;
        run.skipped = e.skipped;
        run.scope = e.scope;
        run.machine = e.machine;
      }
      // #1338: a finished check changes the handoff record (running → passed /
      // superseded); without a re-read the card kept "Reviewing … stale".
      void refreshHandoffStatus(e.taskId);
    }
  }

  /** Hydrate auto-engineering state after a refresh/SSE gap (0124). */
  async function refreshAutoEng(): Promise<void> {
    try {
      autoEng.value = await api<AutoEngineeringState>("/api/auto-engineering/state");
    } catch {
      /* non-fatal — the panel falls back to its empty state */
    }
  }

  /** Hydrate the integration-pipeline snapshot after a refresh/SSE gap (0207). */
  async function refreshIntegration(): Promise<void> {
    try {
      const r = await api<{ ok: boolean; pipeline: IntegrationPipelineSnapshot }>(
        "/api/integration/pipeline",
      );
      if (r.pipeline) integration.value = shotFixturePinnedIntegration() ?? r.pipeline;
    } catch {
      /* non-fatal — the bar falls back to its idle state */
    }
  }

  /**
   * Retry a failed integration job (0207). Reuses the server's existing retry
   * path (re-enqueue as a fresh queued job). Best-effort: non-fatal errors are
   * surfaced as a toast for the caller to catch.
   */
  async function refreshInstallAndRetryIntegration(taskId: string): Promise<void> {
    await api(`/api/integration/pipeline/refresh-install/${taskId}`, JSON_OPTS("POST", {}));
    setDoneError(taskId, null);
    await refreshIntegration();
  }

  async function retryIntegration(taskId: string): Promise<void> {
    await api<{ ok: boolean }>(`/api/integration/pipeline/retry/${taskId}`, { method: "POST" });
  }

  /**
   * Stop an in-flight close-out (#0459). The server cancels the integration
   * job (aborting a running build/check and tearing down only the throwaway
   * candidate), leaving the task in `review` with its branch intact. We drop
   * the task from the local pipeline snapshot right away so the drawer's
   * "Move to done" is actionable without waiting for the next SSE frame.
   */
  async function cancelDone(taskId: string): Promise<void> {
    await api<{ ok: boolean }>(`/api/tasks/${taskId}/done/cancel`, { method: "POST" });
    const snap = integration.value;
    if (snap) {
      const wasActive = snap.active?.taskId === taskId;
      const queue = snap.queue.filter((q) => q !== taskId);
      // A job cancelled while validating alongside the active one (#1275) leaves
      // the running list too, or the pipeline keeps showing it as running.
      const parallel = snap.parallel?.filter((p) => p.taskId !== taskId);
      integration.value = {
        ...snap,
        active: wasActive ? null : snap.active,
        queue,
        parallel: parallel?.length ? parallel : undefined,
        empty: wasActive ? queue.length === 0 && !parallel?.length : snap.empty,
      };
    }
    setDoneError(taskId, null);
  }

  /** Hydrate test-run state after a refresh/SSE gap — picks up a run already
   *  in progress (or its last result) rather than showing empty until the
   *  next chunk arrives. */
  async function refreshTestRun(): Promise<void> {
    try {
      const r = await api<{
        running: boolean;
        startedAt: string | null;
        finishedAt: string | null;
        code: number | null;
        output: string;
      }>("/api/system/run-tests");
      testRun.running = r.running;
      testRun.startedAt = r.startedAt;
      testRun.finishedAt = r.finishedAt;
      testRun.code = r.code;
      testRun.output = r.output;
    } catch {
      /* non-fatal — the panel falls back to its empty state */
    }
  }

  /** Starts a full `bun run test` run. Output/completion arrive over SSE
   *  (test-run.output / test-run.done), not in this response. */
  async function startTestRun(): Promise<void> {
    const r = await api<{ ok: boolean; error?: string }>("/api/system/run-tests", {
      method: "POST",
    });
    if (!r.ok) {
      const message = r.error ?? "could not start the test run";
      pushToast(message, "error");
      throw new Error(message);
    }
  }

  /** Runs the full gate on the configured remote validation runner. */
  async function startRemoteTestRun(): Promise<void> {
    const r = await api<{ ok: boolean; error?: string }>("/api/system/run-tests", {
      method: "POST",
      body: JSON.stringify({ remote: true }),
    });
    if (!r.ok) {
      const message = r.error ?? "could not start the remote test run";
      pushToast(message, "error");
      throw new Error(message);
    }
  }

  /** Hydrate a task's check history (Debug tab, 0310) — picks up runs already
   *  recorded, including one currently in progress, rather than waiting for
   *  the next SSE event.
   *
   *  `remoteOnly` refreshes just the live remote run/queue detail (#0897): the
   *  drawer polls it every few seconds while a gate is in flight, and replacing
   *  `taskChecks` from that poll would overwrite the in-memory SSE run with a
   *  server copy that may not include it yet (#0897 review). */
  async function refreshTaskChecks(taskId: string, opts?: { remoteOnly?: boolean }): Promise<void> {
    // The checks progress fixture seeds its own live run; the fixture task is
    // not present in the preview server's task index (#1047).
    if (isSeededShotFixtureTask(taskId)) return;
    try {
      const r = await api<{
        ok: boolean;
        runs: TaskCheckRun[];
        remote?: RemoteTaskActivity | null;
      }>(`/api/tasks/${taskId}/checks`);
      const keepProgressShot =
        taskId === SHOT_PREVIEW_FIXTURE_TASK_ID &&
        typeof window !== "undefined" &&
        isShotPreviewCaptureActive(window.location) &&
        shotFixtureSeedsLiveTaskChecks(readShotPreviewFixtureFromLocation(window.location));
      if (!opts?.remoteOnly && !keepProgressShot) {
        taskChecks.value[taskId] = mergeTaskCheckRuns(taskChecks.value[taskId], r.runs);
      }
      // A drawer shot fixture pins its remote detail; a preview board's real
      // 404/empty response must not wipe the seeded state (#0897).
      taskRemoteActivity.value[taskId] =
        shotFixturePinnedTaskRemoteActivity(taskId) ?? r.remote ?? null;
    } catch {
      /* non-fatal — the Debug tab falls back to whatever SSE has delivered */
    }
  }

  /** Hydrate a task's log entries (Debug tab, 0310). */
  async function refreshTaskLogs(taskId: string): Promise<void> {
    if (typeof window !== "undefined" && shotPreviewSkipsTaskLogsFetch(window.location, taskId)) {
      seedShotPreviewDebugLogs(
        {
          tasks: tasks.value,
          taskLogs: taskLogs.value,
          taskRemoteEvents: taskRemoteEvents.value,
        },
        taskId,
      );
      return;
    }
    try {
      const r = await api<{ ok: boolean; logs: TaskLogEntry[] }>(`/api/tasks/${taskId}/logs`);
      taskLogs.value[taskId] = r.logs;
    } catch {
      /* non-fatal — the Debug tab falls back to its empty state */
    }
  }

  /** Hydrate a task's structured remote-validation events (#0568 Debug tab). */
  async function refreshTaskRemoteEvents(taskId: string): Promise<void> {
    if (
      typeof window !== "undefined" &&
      shotPreviewSkipsRemoteEventsFetch(window.location, taskId)
    ) {
      seedShotPreviewDebugLogs(
        {
          tasks: tasks.value,
          taskLogs: taskLogs.value,
          taskRemoteEvents: taskRemoteEvents.value,
        },
        taskId,
      );
      return;
    }
    try {
      const r = await api<{ ok: boolean; events: RemoteValidationEvent[] }>(
        `/api/tasks/${taskId}/remote-validation/events`,
      );
      taskRemoteEvents.value[taskId] = r.events;
    } catch {
      /* non-fatal — the Debug tab falls back to its empty state */
    }
  }

  /** True when a status is readable and lists at least one uncommitted file. */
  function gitStatusIsDirty(status: RepoStatus | null): boolean {
    return !!status && status.ok && status.dirty.length > 0;
  }

  /**
   * Everything the row renders *except* dirtiness. A change here is real news
   * (a new head, a branch switch, git becoming readable) and must never be
   * held back by the churn debounce — only a pure clean→dirty edge is.
   */
  function gitStatusCore(status: RepoStatus): string {
    return JSON.stringify([
      status.ok,
      status.branch,
      status.detached,
      status.baseBranch,
      status.head,
    ]);
  }

  /**
   * Store a fresh git-state payload (#0584), holding back only the
   * clean→dirty edge so RepoOS's own write-then-commit churn never strobes
   * the row. Everything else (clean, branch change, unknown) applies at once,
   * and so does the very first payload — there is nothing to debounce against.
   */
  function applyGitStatus(next: RepoStatus): void {
    // A `repo:dirtyMain` capture pins the status so the async initial fetch
    // (and any SSE push) cannot flip the seeded dirty checkout to clean
    // mid-capture (#1030). Only preview fixtures write this.
    const pinned = shotFixturePinnedGitStatus();
    if (pinned) {
      gitStatus.value = pinned;
      return;
    }
    const previous = gitStatus.value;
    if (gitStatusDirtyTimer) {
      clearTimeout(gitStatusDirtyTimer);
      gitStatusDirtyTimer = null;
    }
    const pureDirtyEdge =
      previous !== null &&
      gitStatusIsDirty(next) &&
      !gitStatusIsDirty(previous) &&
      gitStatusCore(previous) === gitStatusCore(next);
    if (pureDirtyEdge) {
      const now = Date.now();
      gitStatusDirtySince = gitStatusDirtySince ?? now;
      // The hold is measured from the FIRST dirty sighting, so a stream of
      // writes cannot keep pushing it out forever.
      const remaining = Math.max(0, GIT_DIRTY_DEBOUNCE_MS - (now - gitStatusDirtySince));
      gitStatusDirtyTimer = setTimeout(() => {
        gitStatusDirtyTimer = null;
        gitStatusDirtySince = null;
        gitStatus.value = next;
      }, remaining);
      return;
    }
    gitStatusDirtySince = null;
    gitStatus.value = next;
  }

  /**
   * Ask the server for the current git state. Concurrent callers share one
   * request (and the server coalesces the git work behind it), so N triggers
   * firing together still cost one round trip.
   */
  async function refreshGitStatus(): Promise<void> {
    if (gitStatusInflight) return gitStatusInflight;
    const run = (async () => {
      try {
        applyGitStatus(await api<RepoStatus>("/api/repo/status"));
      } catch {
        // Keep the last known payload; its `computedAt` ages out to `unknown`
        // on its own, so a fetch failure can never look like "still clean".
      }
    })();
    gitStatusInflight = run;
    try {
      await run;
    } finally {
      gitStatusInflight = null;
    }
  }

  /**
   * Commit every change in the repo root checkout on its current branch (the
   * sidebar popup's Commit button). Throws the server's refusal (with any
   * pre-commit hook output on `ApiError.body`) for the dialog to show.
   */
  async function commitRepoRoot(
    message: string,
  ): Promise<{ ok: boolean; branch: string; sha: string; files: number }> {
    const r = await api<{ ok: boolean; branch: string; sha: string; files: number }>(
      "/api/repo/commit",
      JSON_OPTS("POST", { message }),
    );
    void refreshGitStatus();
    return r;
  }

  /**
   * Backstops for the push path (#0584): refetch when the tab regains focus
   * or becomes visible, on SSE reconnect (`hello`), and on a slow interval —
   * a stale `clean` is worse than no indicator, so no path may leave one up
   * indefinitely.
   */
  function startGitStatusBackstops(): void {
    if (gitStatusBackstopsStarted) return;
    gitStatusBackstopsStarted = true;
    const refetch = (): void => {
      void refreshGitStatus();
    };
    window.addEventListener("focus", refetch);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") refetch();
    });
    setInterval(() => {
      if (document.visibilityState === "visible") refetch();
    }, GIT_STATUS_POLL_MS);
  }

  function cancelBoardRetry(): void {
    if (boardRetryTimer) {
      clearTimeout(boardRetryTimer);
      boardRetryTimer = null;
    }
  }

  /**
   * Board refresh for an SSE open, retried until it lands (#1244). A board that
   * loads also retracts an offline banner left by a timed-out refresh: the
   * server has just answered, so "offline" would contradict the visible board.
   */
  function refreshBoardOnOpen(): void {
    cancelBoardRetry();
    refresh().then(
      () => {
        boardRetryAttempt = 0;
        clearOfflineOnStreamBack();
      },
      () => {
        boardRetryTimer = setTimeout(() => {
          boardRetryTimer = null;
          refreshBoardOnOpen();
        }, sseReconnectDelay(boardRetryAttempt++));
      },
    );
  }

  function connectSSE(): void {
    if (sseReconnectTimer) {
      clearTimeout(sseReconnectTimer);
      sseReconnectTimer = null;
    }
    if (es) {
      es.close();
      es = null;
    }
    const source = new EventSource(origin + "/api/events");
    es = source;
    source.onopen = () => {
      // A real connection reset the backoff: the next outage starts from the
      // base delay again instead of the cap reached by an earlier storm.
      sseAttempt = 0;
      connected.value = true;
      markStreamHealthy();
      // #1226: the stream is back, so the "server is offline" recovery banner
      // is no longer true — drop it without waiting for a focus/navigation
      // health probe.
      clearOfflineOnStreamBack();
      // Events emitted while EventSource reconnects are not replayed. Refresh
      // the server-authoritative index on every open so a reviewer that
      // started, finished, or failed during that gap cannot leave a stale card
      // or disabled/enabled done action behind.
      //
      // The one exception is the very first open of a page load, when init()
      // fetched the index moments earlier and no gap existed to miss events in.
      // Refetching there doubled the largest payload the app transfers. If
      // init()'s refresh failed, or the connection was slow enough that events
      // could have been missed, the stamp does not qualify and this still runs.
      const reusable = initRefreshAt > 0 && Date.now() - initRefreshAt < INIT_REFRESH_REUSE_MS;
      initRefreshAt = 0;
      if (reusable) {
        /* init() just fetched it and no gap existed to miss events in */
      } else {
        refreshBoardOnOpen();
      }
      void refreshAutoEng().catch(() => {
        /* non-fatal hydration */
      });
      void loadCTO().catch(() => {
        /* non-fatal hydration */
      });
      void refreshIntegration().catch(() => {
        /* non-fatal hydration */
      });
      void refreshDoneErrors();
      // Reconnect is a documented miss-window for SSE frames (#0584): the
      // `repo.status` event that kept the sidebar git row live may have fired
      // while this tab was down, and it is not replayed.
      void refreshGitStatus();
      // The running map is independent from task status. Reconcile it on every
      // connection so a missed `agent.running` frame can never leave a review
      // card saying "waiting for human" while its engineer is still working.
      void fetchRunning();
      void fetchQueued();
      // `input.enriched` is not replayed across reconnect; refresh inputs when
      // this tab is still waiting on background enrichment (#0631).
      if (enrichingInputs.size > 0) void refreshInputs();
    };
    source.onerror = () => {
      connected.value = false;
      markStreamError();
      // EventSource retries by itself at the server's fixed `retry:` cadence.
      // Close it and run an exponential, jittered reconnect instead so a
      // restarting server does not get every tab back at the same instant
      // (#1018). Each reconnect still refreshes the index after open.
      source.close();
      // The next open refreshes the board, so a pending retry would only race it.
      cancelBoardRetry();
      if (sseReconnectTimer) return;
      const delay = sseReconnectDelay(sseAttempt++);
      sseReconnectTimer = setTimeout(() => {
        sseReconnectTimer = null;
        connectSSE();
      }, delay);
    };
    for (const t of [
      "hello",
      "index.rebuilt",
      "input.enriched",
      "reminder.changed",
      "schedule.changed",
      "schedule.run",
      "task.created",
      "task.updated",
      "task.deleted",
      "task.aiCreateFailed",
      "task.pmWorking",
      "story.definitionsChanged",
      "story.pmFinished",
      "task.pmFinished",
      "task.progress",
      "task.corrected",
      "task.autoApproved",
      "task.debugTldr",
      "task.doneErrorTldr",
      "bookkeeping.recovered",
      "auto-engineering.state",
      "agent.queued",
      "agent.dequeued",
      "preview",
      "review",
      "cto",
      "agent.running",
      "agent.exited",
      "agent.output",
      "agent.stats",
      "system.stats",
      "build.available",
      "reload.failed",
      "config.changed",
      "integration",
      "test-run.started",
      "test-run.output",
      "test-run.done",
      "task-check.started",
      "task-check.output",
      "task-check.done",
      "built-in.run",
      "repo.status",
      "close-out.outcome",
      "attention.updated",
    ]) {
      source.addEventListener(t, (ev: MessageEvent) => {
        connected.value = true;
        markStreamHealthy(); // a frame arrived — the stream is demonstrably up
        // #1226 review round 1: frames prove the stream is back just as much
        // as `onopen` does — and the offline banner can be up while frames
        // still arrive (any api() timeout raises it). Clear it here too; the
        // function is a no-op for stale banners and manual reloads.
        clearOfflineOnStreamBack();
        try {
          applyEvent(JSON.parse(ev.data) as RepoEvent);
        } catch {
          /* ignore malformed frames */
        }
      });
    }
  }

  async function refresh(): Promise<void> {
    const requestId = ++boardRefreshRequestId;
    let idx: BoardIndex;
    try {
      idx = await api<BoardIndex>("/api/board");
      if (requestId === boardRefreshRequestId) boardLoadError.value = null;
    } catch (err) {
      if (requestId === boardRefreshRequestId) {
        boardLoadError.value = err instanceof Error ? err.message : "Could not load project tasks.";
      }
      throw err;
    }
    // Concurrent refreshes can finish out of order. Only the latest request is
    // authoritative for both the visible load error and the board snapshot.
    if (requestId !== boardRefreshRequestId) return;
    // /api/board has no preview state; keep any live previews across rebuilds.
    const previews = new Map(tasks.value.map((t) => [t.id, t.preview] as const));
    // Preserve full bodies already in the store (from SSE task.updated events).
    // Only fall back to bodyPreview for tasks we haven't seen before.
    const existingBodies = new Map(tasks.value.map((t) => [t.id, t.body] as const));
    tasks.value = idx.tasks.map((t) => ({
      ...t,
      preview: t.preview ?? previews.get(t.id) ?? null,
      // Use existing full body if we have it; otherwise use the preview from the board response.
      body: existingBodies.has(t.id) ? (existingBodies.get(t.id) ?? "") : (t.bodyPreview ?? ""),
      extra: {},
      // The board payload carries the compact per-task agent/model overrides
      // so a card can show and edit effective assignments without the drawer.
      agentOverride: t.agentOverride ?? null,
      cliOverride: t.cliOverride ?? null,
      modelOverride: t.modelOverride ?? null,
      pmAgentOverride: t.pmAgentOverride ?? null,
      pmCliOverride: t.pmCliOverride ?? null,
      pmModelOverride: t.pmModelOverride ?? null,
      reviewAgentOverride: t.reviewAgentOverride ?? null,
      reviewCliOverride: t.reviewCliOverride ?? null,
      reviewModelOverride: t.reviewModelOverride ?? null,
      releasedAt: t.releasedAt ?? null,
    })) as unknown as Task[];
    for (const t of tasks.value) {
      if (t.status !== "ready") clearStartWorkPendingLocal(t.id);
      // #0834: reconcile the checkpoint-recovery hint with the server — a
      // recovery started before this (re)load keeps showing, and a finished
      // one clears, without waiting for an SSE replay.
      setCheckpointRecovery(t.id, t.checkpointRecovery === true);
    }
    // A close-out error only belongs to a task that is still in review; drop any
    // re-hydrated before the board loaded (the hydration ran ahead of this fetch).
    for (const id of Object.keys(doneErrors.value)) {
      if (!tasks.value.some((t) => t.id === id && t.status === "review")) setDoneError(id, null);
    }
    // The open drawer holds its own copy of the task; bring it along too.
    void useUiStore().refreshActive();
    // Index hydration is the recovery path after reconnecting while a review
    // was running. Cards get their live activity state immediately; reports
    // would otherwise lazy-load from the drawer on open (0291).
    const hydratedReviews: Record<string, ReviewState> = {};
    for (const task of idx.tasks) {
      if (task.status !== "review") continue;
      if (!task.automaticReview) continue;
      hydratedReviews[task.id] = {
        running: task.automaticReview.running,
        enabled: task.automaticReview.enabled,
        report: reviews.value[task.id]?.report ?? null,
        lines: reviews.value[task.id]?.lines ?? [],
      };
    }
    reviews.value = { ...reviews.value, ...hydratedReviews };
    // 0291: a completed review's SSE event can be lost when the server reloads
    // in the middle of it. Events are not replayed across an EventSource
    // reconnect, so the board card's verdict badge would show the previous
    // round's verdict indefinitely. Recovery: for every task still in `review`
    // and NOT currently being reviewed after a reconnect, pull the
    // authoritative report again (bounded — only completed reviews, never the
    // whole history, and never while a review is live). Fire-and-forget so
    // hydration isn't blocked; the verdict badge updates when the fetch lands.
    for (const task of idx.tasks) {
      if (
        task.status === "review" &&
        task.automaticReview?.enabled &&
        !task.automaticReview.running
      ) {
        void loadReview(task.id);
      }
    }
    // AI-created cards (0320): promote pending ids whose creation completed
    // while this tab couldn't see the SSE stream (see reconcileAiCreatePending).
    reconcileAiCreatePending();
    // PM-working indicator (0335): the board payload carries the live flag,
    // so a page load / reconnect reconciles the in-memory set with the
    // server's registry — an in-flight run survives the reload, a stale id
    // (run finished or task deleted while disconnected) is dropped.
    pmWorkingIds.value = new Set(idx.tasks.filter((t) => t.pmWorking).map((t) => t.id));
    storyDefinitions.value = idx.storyDefinitions ?? [];
    Object.assign(counts, idx.counts);
    boardLoaded.value = true;
    // The rebuild above replaced the whole task list, dropping any client-only
    // fixture card an active ?shotState capture had seeded (#0782 pins the
    // pipeline for the same reason). Re-apply at the very end — after the
    // doneError cleanup above — so the seeded card and its state survive an
    // SSE-triggered refresh for the whole capture window (#0834).
    if (
      typeof window !== "undefined" &&
      health.value?.isPreviewBuild &&
      isShotPreviewCaptureActive(window.location)
    ) {
      const fixture = readShotPreviewFixtureFromLocation(window.location);
      if (fixture) applyShotPreviewFixture(useRepoStore(), fixture);
    }
  }

  async function fetchTask(id: string): Promise<Task> {
    return api<Task>(`/api/tasks/${id}`);
  }

  async function patchTask(id: string, fields: Record<string, unknown>): Promise<Task> {
    const task = await api<Task>(`/api/tasks/${id}`, JSON_OPTS("PATCH", fields));
    // A successful status or assignment edit is an acknowledgement by the
    // human using this UI. Do not infer this from task.updated SSE events:
    // those also carry PM-agent changes.
    if ("status" in fields || "assignee" in fields) acknowledgeHumanTaskAction(id);
    return task;
  }

  /**
   * Ask the running server whether a newer build is parked and whether it
   * already serves it. On SSE `hello` (every connect/reconnect) and page load
   * this is the reliable path to discover a parked build the one-shot
   * `build.available` event may have arrived while we were disconnected:
   *
   * - When health reports a parked build NEWER than the running one, SET the
   *   notice (the "new version available" banner) — the tab missed the event.
   * - When the running build already serves the parked build, or is at least
   *   as new as it, CLEAR the notice (a reload landed, or the server restarted
   *   into it). A normal dev build can auto-reload the server into something
   *   newer than the parked one (0143 parks only close-out builds); timestamps
   *   tell: once the running build is at least as new as the parked one, the
   *   notice has no value left.
   */
  async function reconcileVersion(): Promise<void> {
    try {
      const h = await api<Health>("/api/health");
      health.value = h;
      const clientBuild =
        window.__REPOOS_BUILD_HASH__ ??
        document.querySelector('meta[name="repoos-build-hash"]')?.getAttribute("content") ??
        null;
      if (
        clientBuild &&
        h.buildHash &&
        clientBuild !== h.buildHash &&
        !isstaleDismissed(h.buildHash)
      ) {
        clearNewVersion();
        showStaleUi(window.location.pathname + window.location.search, h.buildHash, h.buildAt);
        return;
      }
      const v = newVersion.value;
      // Normalize against servers/tests that predate these fields.
      const parkedHash =
        typeof h.buildAvailableHash === "string" && h.buildAvailableHash !== ""
          ? h.buildAvailableHash
          : null;
      const parkedAt = parkedHash === null ? null : (h.buildAvailableAt ?? null);

      if (parkedHash !== null) {
        const runningServesParked = h.buildHash !== null && h.buildHash === parkedHash;
        const runningAtLeastAsNew =
          h.buildAt !== null &&
          parkedAt !== null &&
          new Date(h.buildAt).getTime() >= new Date(parkedAt).getTime();
        if (runningServesParked || runningAtLeastAsNew) {
          clearNewVersion();
          return;
        }
        // The parked build is newer than the running one — surface the notice,
        // or keep it when it already points at this build.
        if (!v || v.hash !== parkedHash) setNewVersion(parkedHash, parkedAt);
        return;
      }

      // No parked build reported: reconcile any persisted notice against the
      // running build so a reload that already landed clears it.
      if (!v) return;
      const sameHash = h.buildHash !== null && h.buildHash === v.hash;
      const atLeastAsNew =
        h.buildAt !== null &&
        v.buildAt !== null &&
        new Date(h.buildAt).getTime() >= new Date(v.buildAt).getTime();
      if (sameHash || atLeastAsNew) clearNewVersion();
    } catch {
      /* server unreachable — keep the notice and the restarting state */
    }
  }

  /** Persist the "new version available" notice (survives a page reload). */
  function setNewVersion(hash: string, buildAt: string | null): void {
    if (uiRecoveryState().kind === "stale") return;
    const v = { hash, buildAt };
    newVersion.value = v;
    try {
      localStorage.setItem(NEW_VERSION_KEY, JSON.stringify(v));
    } catch {
      /* ignore quota / privacy-mode failures */
    }
  }

  function clearNewVersion(): void {
    newVersion.value = null;
    restarting.value = false;
    try {
      localStorage.removeItem(NEW_VERSION_KEY);
    } catch {
      /* ignore quota / privacy-mode failures */
    }
  }

  /**
   * Trigger a server reload into the parked build (0143). The reload swap drops
   * SSE; the reconnect's hello handler reconciles and clears the notice once
   * the server reports the new build. When the server already runs the current
   * build (a reload landed while the tab was open elsewhere), clear directly.
   */
  async function restartServer(): Promise<void> {
    restarting.value = true;
    try {
      const r = await api<{ state: string; reason?: string }>("/api/server/restart", {
        method: "POST",
        timeoutMs: API_TIMEOUT_MS,
      });
      if (r.state === "not-stale") {
        clearNewVersion();
        pushToast("Server already runs the current build", "info");
      } else if (r.state === "reloading") {
        pushToast("Reloading server into the new build…", "info");
      } else {
        restarting.value = false;
        // Deferred: an agent turn or the close-out pipeline itself is still
        // running. The reload will apply once the server is idle.
        pushToast("Reload deferred — the server is busy right now", "info");
      }
    } catch (err) {
      restarting.value = false;
      const message = err instanceof Error ? err.message : String(err);
      pushToast(message, "error");
    }
  }

  async function setStatus(t: Task, status: string, note?: string): Promise<void> {
    if (t.status === status && !note) return;
    // 0320 review fix: this tab moving a pending AI-created draft out of
    // `draft` is the human acting on the card — not the PM flesh-out
    // completing. Drop the pending id BEFORE the patch so the SSE echo of
    // this very patch cannot promote it into a false "newly created"
    // highlight (the usual reason a pending draft is moved by hand is that
    // the PM run already failed and left the draft stale).
    if (t.status === "draft" && status !== "draft") dropAiCreatePending(t.id);
    try {
      await patchTask(t.id, note ? { status, note } : { status });
      // Moving a review task anywhere (other than through the done workflow)
      // invalidates any close-out error shown on its card.
      if (status !== "review") setDoneError(t.id, null);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      pushToast(message, "error");
      throw err;
    }
  }

  /**
   * #0507: ask RepoOS to move a task to `review`. This is a REQUEST, not a
   * status write — the server runs the handoff finalization (scoped
   * `repoos check` → commit gate → `review`) and the task stays `active` with
   * a "running checks…" state until that succeeds.
   *
   * `skipChecks` is the human override the Review confirm modal offers, and is
   * deliberately the only way to reach `review` without the check: it is
   * recorded in the task's activity log, and Move-to-done still runs the full
   * gate before merging. `origin` is which affordance asked, for the log.
   */
  async function requestReview(
    t: Task,
    opts: { skipChecks?: boolean; origin?: "ui-review" | "board-drag" } = {},
  ): Promise<void> {
    try {
      await patchTask(t.id, {
        status: "review",
        skipChecks: opts.skipChecks === true,
        origin: opts.origin ?? "ui-review",
      });
      // The task has NOT moved yet. Say so once, plainly, rather than letting
      // the button look like it did nothing while a check runs.
      setHandoffError(t.id, null);
      pushToast(
        opts.skipChecks
          ? `Committing #${t.id} and moving it to review…`
          : `Running checks on #${t.id} — it moves to review when they pass`,
        "info",
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      pushToast(message, "error");
      throw err;
    }
  }
  const isRunning = (id: string): boolean => runningIds.value.includes(id);
  const isPaused = (id: string): boolean => pausedIds.value.includes(id);

  const isQueued = (id: string): boolean => queuedIds.value.includes(id);

  /** True while the freeform PM flesh-out is working on this draft (0335). */
  const pmWorkingFor = (id: string): boolean => pmWorkingIds.value.has(id);

  /** True while the Debugger is generating this task's failure tl;dr (#0570). */
  const debugTldrWorkingFor = (id: string): boolean => tldrDiagnosingIds.value.has(id);

  /** Flag a task as being diagnosed by the tl;dr pass right now (#0570). */
  function markTldrDiagnosingLocal(id: string): void {
    if (tldrDiagnosingIds.value.has(id)) return;
    const next = new Set(tldrDiagnosingIds.value);
    next.add(id);
    tldrDiagnosingIds.value = next;
  }

  /** Clear the tl;dr "diagnosing" hint — every pass exit path (#0570). */
  function clearTldrDiagnosingLocal(id: string): void {
    if (!tldrDiagnosingIds.value.has(id)) return;
    const next = new Set(tldrDiagnosingIds.value);
    next.delete(id);
    tldrDiagnosingIds.value = next;
  }

  /** Flag a draft as being fleshed out by the PM agent right now (0335). */
  function markPmWorkingLocal(id: string): void {
    if (pmWorkingIds.value.has(id)) return;
    const next = new Set(pmWorkingIds.value);
    next.add(id);
    pmWorkingIds.value = next;
  }

  /** Clear the PM flesh-out flag — every run exit path (0335). */
  function clearPmWorkingLocal(id: string): void {
    if (!pmWorkingIds.value.has(id)) return;
    const next = new Set(pmWorkingIds.value);
    next.delete(id);
    pmWorkingIds.value = next;
  }

  const isStartWorkPending = (id: string): boolean => startWorkPendingIds.value.has(id);

  function markStartWorkPendingLocal(id: string): void {
    if (startWorkPendingIds.value.has(id)) return;
    const next = new Set(startWorkPendingIds.value);
    next.add(id);
    startWorkPendingIds.value = next;
  }

  function clearStartWorkPendingWatchdog(id: string): void {
    const timer = startWorkPendingTimers[id];
    if (!timer) return;
    clearTimeout(timer);
    delete startWorkPendingTimers[id];
  }

  function clearStartWorkPendingLocal(id: string): void {
    clearStartWorkPendingWatchdog(id);
    if (!startWorkPendingIds.value.has(id)) return;
    const next = new Set(startWorkPendingIds.value);
    next.delete(id);
    startWorkPendingIds.value = next;
  }

  function scheduleStartWorkPendingWatchdog(id: string): void {
    clearStartWorkPendingWatchdog(id);
    startWorkPendingTimers[id] = setTimeout(() => {
      if (!startWorkPendingIds.value.has(id)) return;
      clearStartWorkPendingLocal(id);
      pushToast(
        "Start work is taking longer than expected — refresh the board if the task did not move.",
        "info",
      );
    }, START_WORK_PENDING_MAX_MS);
  }

  /** Returns false when a start is already pending for this id (#0822). */
  function tryAcquireStartWorkPending(id: string): boolean {
    if (startWorkPendingIds.value.has(id)) return false;
    markStartWorkPendingLocal(id);
    return true;
  }

  /** Preview shots and unit tests — seeds the Starting… card/drawer state (#0822). */
  function seedStartWorkPending(id: string): void {
    markStartWorkPendingLocal(id);
  }

  /** Start an agent turn; `clean` discards the dirty worktree and restarts fresh. */
  async function startWork(
    t: Task,
    mode: "resume" | "fresh" | "clean" = "resume",
    instruction?: string,
    overrideDependencies = false,
  ): Promise<void> {
    if (!tryAcquireStartWorkPending(t.id)) return;
    const fromReady = t.status === "ready";
    try {
      const r = await api<{ ok: boolean; reason?: string }>(
        `/api/tasks/${t.id}/start`,
        JSON_OPTS("POST", { mode, instruction, overrideDependencies }),
      );
      if (!r.ok) {
        clearStartWorkPendingLocal(t.id);
        const message = r.reason ?? "could not start work";
        pushToast(message, "error");
        throw new Error(message);
      }
      acknowledgeHumanTaskAction(t.id);
      pausedIds.value = pausedIds.value.filter((id) => id !== t.id);
      if (t.status === "active") clearStartWorkPendingLocal(t.id);
      else if (fromReady) scheduleStartWorkPendingWatchdog(t.id);
    } catch (err) {
      clearStartWorkPendingLocal(t.id);
      throw err;
    }
  }

  async function pauseWork(t: Task): Promise<void> {
    const r = await api<{ ok: boolean; reason?: string }>(`/api/tasks/${t.id}/pause`, {
      method: "POST",
    });
    if (!r.ok) {
      const message = r.reason ?? "could not pause work";
      pushToast(message, "error");
      throw new Error(message);
    }
    acknowledgeHumanTaskAction(t.id);
    if (!pausedIds.value.includes(t.id)) pausedIds.value = [...pausedIds.value, t.id];
  }

  async function cancelStalledCheck(taskId: string): Promise<void> {
    const result = await api<{ ok: boolean; detail?: string; error?: string }>(
      `/api/tasks/${taskId}/cancel-check`,
      { method: "POST" },
    );
    if (!result.ok) throw new Error(result.error ?? result.detail ?? "could not cancel the check");
    pushToast(result.detail ?? "Check cancelled", "info");
    await refreshTaskChecks(taskId);
  }

  /** Active/review -> ready: stop any live agent/review, keep the worktree. */
  async function abandonWork(t: Task): Promise<void> {
    const r = await api<{ ok: boolean; reason?: string }>(`/api/tasks/${t.id}/abandon`, {
      method: "POST",
    });
    if (!r.ok) {
      const message = r.reason ?? "could not abandon work";
      pushToast(message, "error");
      throw new Error(message);
    }
    acknowledgeHumanTaskAction(t.id);
  }

  /** Done -> ready: clears the stale branch reference so the next Start work
   *  derives a fresh one, since close-out already deleted the old branch. */
  async function reopenTask(t: Task): Promise<void> {
    const r = await api<{ ok: boolean; reason?: string }>(`/api/tasks/${t.id}/reopen`, {
      method: "POST",
    });
    if (!r.ok) {
      const message = r.reason ?? "could not reopen task";
      pushToast(message, "error");
      throw new Error(message);
    }
    acknowledgeHumanTaskAction(t.id);
  }

  /**
   * Shelve the task (#0657). The status, branch and worktree are untouched —
   * it is only hidden from the board and every automatic scanner. The server
   * refuses while a live agent/review/preview/close-out holds the task, so a
   * half-stopped run can never be orphaned. `detail` is an optional reason.
   */
  async function archiveTask(t: Task, detail?: string): Promise<void> {
    const r = await api<{ ok: boolean; error?: string }>(
      `/api/tasks/${t.id}/archive`,
      JSON_OPTS("POST", { detail: detail ?? "" }),
    );
    if (!r.ok) {
      const message = r.error ?? "could not archive task";
      pushToast(message, "error");
      throw new Error(message);
    }
    acknowledgeHumanTaskAction(t.id);
    pushToast(`Archived #${t.id}`, "info");
  }

  /** Restore an archived task to its existing status column (#0657). */
  async function unarchiveTask(t: Task): Promise<void> {
    const r = await api<{ ok: boolean; error?: string; warning?: string }>(
      `/api/tasks/${t.id}/unarchive`,
      { method: "POST" },
    );
    if (!r.ok) {
      const message = r.error ?? "could not unarchive task";
      pushToast(message, "error");
      throw new Error(message);
    }
    acknowledgeHumanTaskAction(t.id);
    pushToast(r.warning ?? `Unarchived #${t.id} — restored to ${t.status}`, "info");
  }

  async function activateHotfix(
    t: Task,
    hotfixTarget: "branch" | "main" = "branch",
  ): Promise<void> {
    const r = await api<{ ok: boolean; reason?: string }>(
      `/api/tasks/${t.id}/hotfix`,
      JSON_OPTS("POST", { hotfixTarget }),
    );
    if (!r.ok) {
      const message = r.reason ?? "could not activate hotfix";
      pushToast(message, "error");
      throw new Error(message);
    }
    acknowledgeHumanTaskAction(t.id);
  }

  /**
   * Review→done close-out. On failure the error is kept on the task (the
   * caller renders it inline below the button) and no global toast is shown;
   * on success any previous inline error is cleared.
   *
   * Dirty-checkout guard (0204, 0512): when the server reports uncommitted
   * files blocking the close-out — on `main` they would abort the merge, in the
   * task worktree they would be deleted with it — and the caller has not opted
   * in via `commitDirty`, the file list is stored per task and a
   * `DirtyCheckoutError` is thrown so the caller can show the confirmation modal.
   */
  async function completeTask(
    t: Task,
    opts: { commitDirty?: boolean; landAnywayReason?: string } = {},
  ): Promise<DoneResult> {
    // Never forward anything but a non-empty string as the Land anyway reason
    // (a click event once leaked in here and the server refused the request).
    const landAnywayReason =
      typeof opts.landAnywayReason === "string" && opts.landAnywayReason.trim()
        ? opts.landAnywayReason
        : undefined;
    const raw = await fetch(`/api/tasks/${t.id}/done`, {
      method: "POST",
      ...(opts.commitDirty || landAnywayReason
        ? {
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              ...(opts.commitDirty ? { commitDirty: true } : {}),
              ...(landAnywayReason ? { landAnywayReason } : {}),
            }),
          }
        : {}),
    });
    let body: Partial<DoneResult> & {
      needsCommit?: boolean;
      dirtyFiles?: string[];
      dirtyScope?: DirtyScope;
      dirtyCheckFailed?: boolean;
      worktreeChangedAfterHandoff?: boolean;
      files?: WorktreeHandoffFile[];
      filesUnavailable?: boolean;
      resolutions?: string[];
      message?: string;
    } = {};
    try {
      body = (await raw.json()) as Partial<DoneResult> & {
        needsCommit?: boolean;
        dirtyFiles?: string[];
        dirtyScope?: DirtyScope;
        dirtyCheckFailed?: boolean;
        worktreeChangedAfterHandoff?: boolean;
        files?: WorktreeHandoffFile[];
        filesUnavailable?: boolean;
        resolutions?: string[];
        message?: string;
      };
    } catch {
      body = {};
    }
    // #0834: HEAD moved after handoff only by engineer self-check checkpoint
    // commits — the server started (or found running) an automatic gate +
    // delta re-review instead of refusing. That is success, not a failure:
    // close-out resumes itself once the delta review is good to go.
    if (raw.status === 202 && body.checkpointRecovery) {
      setCheckpointRecovery(t.id, true);
      acknowledgeHumanTaskAction(t.id);
      setDoneError(t.id, null);
      pushToast(
        body.message ?? `#${t.id} — re-running the handoff gate and a delta review`,
        "info",
      );
      return {
        ok: true,
        merged: false,
        conflicts: [],
        ff: false,
        checkpointRecovery: true,
      };
    }
    if (raw.status === 409 && body.worktreeChangedAfterHandoff) {
      const message = body.error ?? "worktree changed after handoff";
      worktreeHandoffConflicts.value = {
        ...worktreeHandoffConflicts.value,
        [t.id]: {
          message,
          dirtyFiles: body.dirtyFiles,
          files: body.files,
          filesUnavailable: body.filesUnavailable,
        },
      };
      // The rejection type changed: the pending dirty-file decision is
      // superseded, so drop it and leave one pending decision for the task.
      clearDirtyCheckout(t.id);
      throw new WorktreeHandoffConflictError(t.id, message);
    }
    // Dirty-checkout guard (0204/#0512): the server returns 409 + needsCommit
    // when a checkout has uncommitted files and the user has not opted in via
    // commitDirty.
    if (raw.status === 409 && body.needsCommit && Array.isArray(body.dirtyFiles)) {
      // #0211: when the dirty check itself failed (error/timeout) the file list
      // is unknown, so "Commit & continue" would be guessing. Surface the plain
      // actionable error instead of the commit modal.
      if (body.dirtyCheckFailed) {
        const message = body.error ?? "could not verify main is clean before close-out";
        const mapped = describeCloseOutFailure(undefined, message);
        setDoneError(t.id, {
          ...mapped,
          step: doneSteps.value[t.id] ?? mapped.step,
          failedAt: new Date().toISOString(),
        });
        throw new MoveToDoneError(t.id, message);
      }
      const scope: DirtyScope = body.dirtyScope === "worktree" ? "worktree" : "main";
      dirtyCheckouts.value = {
        ...dirtyCheckouts.value,
        [t.id]: { files: body.dirtyFiles, scope },
      };
      // One pending decision per task: a fresh dirty record supersedes any
      // earlier conflict record for the same close-out.
      clearWorktreeHandoffConflict(t.id);
      throw new DirtyCheckoutError(t.id, body.dirtyFiles, scope);
    }
    const r = body as DoneResult;
    if (!raw.ok || !r.ok) {
      const message = r.error ?? raw.statusText ?? "could not complete task";
      const mapped = describeCloseOutFailure(undefined, message);
      setDoneError(t.id, {
        ...mapped,
        step: doneSteps.value[t.id] ?? mapped.step,
        failedAt: new Date().toISOString(),
      });
      throw new MoveToDoneError(t.id, message);
    }
    acknowledgeHumanTaskAction(t.id);
    setDoneError(t.id, null);
    // Success: the pending decision is resolved. Drop the record instead of
    // leaving an empty one so it stays a pure "dialog needed" signal for the
    // close-out confirmation dialogs.
    clearDirtyCheckout(t.id);
    return r;
  }

  /**
   * Replace the client's transcript for a task from the server buffer, and
   * hydrate its live stats — the server is the source of truth for elapsed
   * time / stall state, so (re)opening the Agent tab always reflects the
   * CURRENT state even if the tab missed every SSE event while it was closed.
   */
  async function loadOutput(id: string): Promise<void> {
    try {
      const r = await api<{ ok: boolean; lines: AgentOutputEntry[]; stats?: AgentSessionStats }>(
        `/api/tasks/${id}/output`,
      );
      if (r.ok) outputs.value = { ...outputs.value, [id]: r.lines };
      if (r.stats) agentStats.value = { ...agentStats.value, [id]: r.stats };
    } catch {
      /* endpoint unavailable — transcript is best-effort */
    }
  }

  /**
   * Fetch the agent's review of a task. Best-effort: a task with no review
   * (agent disabled, never reviewed) simply has no report to show.
   */
  async function loadReview(id: string): Promise<void> {
    // The shot fixture seeds the review history; a fetch for the synthetic id
    // would replace it with an empty state (#1279).
    if (isSeededShotFixtureTask(id)) return;
    try {
      const r = await api<{
        ok: boolean;
        running: boolean;
        enabled: boolean;
        freezeAfterPasses?: number;
        review: ReviewReport | null;
        history?: ReviewState["history"];
        lines?: AgentOutputEntry[];
      }>(`/api/tasks/${id}/review`);
      if (!r.ok) {
        setDrawerLoad("review", id, true);
        return;
      }
      reviews.value = {
        ...reviews.value,
        [id]: {
          running: r.running,
          enabled: r.enabled,
          freezeAfterPasses: r.freezeAfterPasses ?? 4,
          report: r.review,
          history: r.history ?? [],
          lines: r.lines ?? [],
        },
      };
      setDrawerLoad("review", id, false);
    } catch {
      /* endpoint unavailable — the review is advisory, never blocking */
      setDrawerLoad("review", id, true);
    }
  }

  /** The review state for a task, or null when it has not been fetched. */
  const reviewFor = (id: string): ReviewState | null => reviews.value[id] ?? null;

  /**
   * Fetch the CTO board monitor's state (0174): enabled/running flags, the
   * latest report, and the persisted conversation. Best-effort — a disabled or
   * never-run CTO simply yields its empty state.
   */
  async function loadCTO(): Promise<void> {
    try {
      const r = await api<{
        ok: boolean;
        enabled: boolean;
        running: boolean;
        report: { markdown: string; at: string } | null;
        lines?: AgentOutputEntry[];
      }>("/api/cto");
      if (!r.ok) return;
      cto.value = {
        running: r.running,
        enabled: r.enabled,
        report: r.report,
        lines: r.lines ?? [],
      };
    } catch {
      /* endpoint unavailable — the panel falls back to its empty state */
    }
  }

  // A board mounts one card per task, and each card asks for its diff stats —
  // 500+ concurrent requests, each possibly a git spawn on the server. They
  // saturate the browser's per-host connection limit, so the request that
  // matters (the drawer's full task fetch) queued behind them for seconds
  // after a reload. Run card requests through a small pool instead, and let the
  // drawer's own request jump the line.
  const DIFF_STATS_CONCURRENCY = 3;
  const diffStatsQueue: string[] = [];
  /** Ids queued OR in flight — a repeat request for either is redundant. */
  const diffStatsQueued = new Set<string>();
  let diffStatsRunning = 0;

  async function fetchDiffStats(id: string): Promise<void> {
    try {
      const r = await api<{
        ok: boolean;
        stats: { filesChanged: number; additions: number; deletions: number };
        noBranch?: boolean;
        noWorktree?: boolean;
      }>(`/api/tasks/${id}/diff-stats`);
      setDrawerLoad("diff-stats", id, !r.ok);
      if (r.ok) {
        diffStats.value = {
          ...diffStats.value,
          [id]: r.stats,
        };
      }
    } catch {
      /* endpoint unavailable — diff stats are nice-to-have */
      setDrawerLoad("diff-stats", id, true);
    }
  }

  function pumpDiffStats(): void {
    while (diffStatsRunning < DIFF_STATS_CONCURRENCY && diffStatsQueue.length > 0) {
      const id = diffStatsQueue.shift() as string;
      diffStatsRunning++;
      void fetchDiffStats(id).finally(() => {
        diffStatsQueued.delete(id);
        diffStatsRunning--;
        pumpDiffStats();
      });
    }
  }

  /**
   * Load diff statistics for a task. Best-effort. Requests are pooled; pass
   * `priority` (the open drawer's task) to run next instead of waiting behind
   * the board's cards.
   */
  function loadDiffStats(id: string, opts: { priority?: boolean } = {}): Promise<void> {
    // The shot fixture renders a card for a task the server doesn't know (#0819).
    if (isSeededShotFixtureTask(id)) return Promise.resolve();
    if (diffStatsQueued.has(id)) {
      const at = diffStatsQueue.indexOf(id);
      if (opts.priority && at > 0) {
        diffStatsQueue.splice(at, 1);
        diffStatsQueue.unshift(id);
      }
      return Promise.resolve();
    }
    diffStatsQueued.add(id);
    if (opts.priority) diffStatsQueue.unshift(id);
    else diffStatsQueue.push(id);
    pumpDiffStats();
    return Promise.resolve();
  }

  /** Get diff stats for a task, or undefined if not yet fetched. */
  const diffStatsFor = (id: string) => diffStats.value[id] ?? undefined;

  /**
   * Seed diff stats for one task without a request. Used by the shot-preview
   * fixtures (#0776): the capture board renders a card for a task the server
   * doesn't know, so there is nothing to fetch.
   */
  function seedDiffStats(
    id: string,
    stats: { filesChanged: number; additions: number; deletions: number },
  ): void {
    diffStats.value = { ...diffStats.value, [id]: stats };
  }

  /**
   * Seed landing pre-checks for one task without a request. Used by the
   * shot-preview fixture (#0867): the capture board's fake task has no server
   * record, so `/api/tasks/9999/landable` cannot answer.
   */
  function seedLandable(id: string, result: LandableResult): void {
    landable.value = { ...landable.value, [id]: result };
    landableFetchedAt.value = { ...landableFetchedAt.value, [id]: new Date().toISOString() };
  }

  /**
   * Seed a pending worktree-handoff conflict without a real 409. Used by the
   * shot-preview fixture (#0810): the modal only opens from a failed Move to
   * done, which a capture cannot trigger.
   */
  function seedWorktreeHandoffConflict(id: string, conflict: WorktreeHandoffConflict): void {
    worktreeHandoffConflicts.value = { ...worktreeHandoffConflicts.value, [id]: conflict };
  }

  /**
   * Seed captured shots and their handoff verification evidence for one task
   * without a request (#0819). The Changes tab's shot rows, verdict icons and
   * screenshot viewer header all read these; a capture cannot trigger a real
   * handoff, so the preview fixture seeds them directly.
   */
  function seedShotEvidence(
    id: string,
    shotList: ShotMeta[],
    evidence: UiHandoffVerificationEvidence | null,
  ): void {
    shots.value = { ...shots.value, [id]: shotList };
    uiVerificationEvidence.value = { ...uiVerificationEvidence.value, [id]: evidence };
  }

  /**
   * Load a task's durable usage totals (time/tokens/cost + role breakdown,
   * 0230). Best-effort — a task with no recorded sessions just yields no data.
   */
  async function loadTaskUsage(id: string): Promise<void> {
    try {
      const r = await api<{ ok: boolean; stats: TaskUsageStats | null }>(`/api/tasks/${id}/stats`);
      setDrawerLoad("usage", id, !r.ok);
      if (r.ok) taskUsage.value = { ...taskUsage.value, [id]: r.stats ?? null };
    } catch {
      /* endpoint unavailable — usage is nice-to-have */
      setDrawerLoad("usage", id, true);
    }
  }

  /** Usage totals for a task, or null when none have been fetched/recorded. */
  const taskUsageFor = (id: string) => taskUsage.value[id];

  /**
   * Load board-level usage totals (overall + per-role + per-day, 0230) for the
   * selected usage window (0334). Passing a range both switches the selection
   * and fetches it; omitting it refetches the current one (Retry). Best-effort
   * — surfaces empty when telemetry is unavailable. A response for an abandoned
   * range (the user switched again mid-flight) is discarded so the panel never
   * renders numbers from a window it is no longer showing.
   */
  async function loadBoardUsage(range?: UsageRange): Promise<void> {
    const requested = range ?? boardUsageRange.value;
    const prev = boardUsageRange.value;
    boardUsageRange.value = requested;
    if (requested !== prev) writeBoardUsageRange(requested);
    boardUsageLoading.value = true;
    boardUsageError.value = null;
    try {
      const r = await api<{ ok: boolean; stats: BoardUsageStats }>(
        `/api/stats/board?range=${requested}`,
      );
      if (boardUsageRange.value !== requested) return;
      if (r.ok && r.stats) boardUsage.value = r.stats;
      else boardUsageError.value = "The server did not return usage data.";
    } catch (err) {
      if (boardUsageRange.value !== requested) return;
      boardUsageError.value = err instanceof Error ? err.message : "Unable to load usage data.";
    } finally {
      if (boardUsageRange.value === requested) boardUsageLoading.value = false;
    }
  }

  /** Load the full patch diff for a task. Best-effort. */
  async function loadDiff(id: string): Promise<void> {
    // The shot fixture seeds just enough client state; a fetch would 404 (#0819).
    if (isSeededShotFixtureTask(id)) return;
    try {
      const r = await api<{
        ok: boolean;
        diff: { patch: string; truncated: boolean };
        noBranch?: boolean;
        noWorktree?: boolean;
      }>(`/api/tasks/${id}/diff`);
      setDrawerLoad("diff", id, !r.ok);
      if (r.ok) {
        diffs.value = {
          ...diffs.value,
          [id]: r.diff,
        };
      }
    } catch {
      /* endpoint unavailable — diff is nice-to-have */
      setDrawerLoad("diff", id, true);
    }
  }

  /**
   * Compute the task branch's merge conflict against main (the Debug tab's
   * Merge conflict view). Recomputed on every call so it reflects the current
   * main; a failed fetch leaves the previous report in place.
   */
  async function loadMergeConflict(id: string): Promise<void> {
    try {
      const r = await api<{ ok: boolean; conflict: MergeConflictReport }>(
        `/api/tasks/${id}/merge-conflict`,
      );
      if (r.ok) mergeConflicts.value = { ...mergeConflicts.value, [id]: r.conflict };
    } catch {
      /* endpoint unavailable — the view shows its loading/empty state */
    }
  }

  /** Get the full diff for a task, or undefined if not yet fetched. */
  const diffFor = (id: string) => diffs.value[id] ?? undefined;

  /**
   * Load the read-only landing pre-checks for a task (#0867). Best-effort:
   * the drawer shows its checklist when this succeeds and simply omits it when
   * the endpoint is unavailable (older server, transient failure).
   */
  async function loadLandable(id: string): Promise<void> {
    if (isSeededShotFixtureTask(id)) return;
    try {
      const r = await api<LandableResult>(`/api/tasks/${id}/landable`);
      // Older servers and generic test doubles answer 200 without the
      // checklist shape; storing that would crash the drawer's template.
      if (!r || !Array.isArray(r.checks) || !r.summary) return;
      landable.value = { ...landable.value, [id]: r };
      landableFetchedAt.value = { ...landableFetchedAt.value, [id]: new Date().toISOString() };
    } catch {
      /* endpoint unavailable — the checklist is advisory */
    }
  }

  /** Latest landing pre-checks for a task, or undefined until loaded. */
  const landableFor = (id: string) => landable.value[id] ?? undefined;
  const landableFetchedAtFor = (id: string) => landableFetchedAt.value[id] ?? undefined;

  /**
   * Load the task's captured preview shots and mismatch warning (#0582).
   * Best-effort: the endpoint is a nice-to-have for the drawer's UI-changes
   * section and its warning, never a blocker.
   */
  async function loadShots(id: string): Promise<void> {
    // The shot fixture seeds its list client-side; a fetch would 404 (#0819).
    if (isSeededShotFixtureTask(id)) return;
    try {
      const r = await api<{ ok: boolean; shots: ShotMeta[]; warning?: string }>(
        `/api/tasks/${id}/shots`,
      );
      if (r.ok) {
        shots.value = { ...shots.value, [id]: r.shots ?? [] };
        shotWarnings.value = { ...shotWarnings.value, [id]: r.warning };
      }
    } catch {
      /* endpoint unavailable — shots and the warning are nice-to-have */
    }
  }

  /** Handoff UI verification evidence for the Changes tab (#0680). */
  async function loadUiVerification(id: string): Promise<void> {
    // The shot fixture seeds its evidence client-side; a fetch would 404 (#0819).
    if (isSeededShotFixtureTask(id)) return;
    try {
      const r = await api<{ ok: boolean; evidence: UiHandoffVerificationEvidence | null }>(
        `/api/tasks/${id}/ui-verification`,
      );
      if (r.ok) {
        uiVerificationEvidence.value = {
          ...uiVerificationEvidence.value,
          [id]: r.evidence ?? null,
        };
      }
    } catch {
      /* best-effort */
    }
  }

  async function refreshEvidence(
    id: string,
  ): Promise<{ ok: boolean; error?: string; refreshed?: boolean }> {
    try {
      const r = await api<{
        ok: boolean;
        error?: string;
        detail?: string;
        refreshed?: boolean;
      }>(`/api/tasks/${id}/verify`, JSON_OPTS("POST", {}));
      await Promise.all([loadShots(id), loadUiVerification(id)]);
      if (!r.ok) {
        return {
          ok: false,
          error: r.detail ?? r.error ?? "evidence refresh completed with verification issues",
        };
      }
      return { ok: true, refreshed: r.refreshed !== false };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  }

  const uiVerificationFor = (id: string): UiHandoffVerificationEvidence | null | undefined =>
    uiVerificationEvidence.value[id];

  /** Captured shots for a task (empty until loaded). */
  const shotsFor = (id: string): ShotMeta[] => shots.value[id] ?? [];
  /** Area/target mismatch warning for a task, or undefined when none loaded. */
  const shotWarningFor = (id: string): string | undefined => shotWarnings.value[id];

  /**
   * Add shot from the task drawer (#0627): declare one entry and have the
   * server capture it immediately (5–30s). The entry is the declared shot's
   * own plain fields — never raw JSON. The structured error (with `busy` for
   * the one-preview cap) is returned so the modal keeps open and keeps the
   * reason; a success refreshes the shot list so the new image appears.
   */
  async function addShot(
    id: string,
    entry: DeclaredShot,
  ): Promise<{ ok: true; warning?: string } | { ok: false; error: string; busy?: boolean }> {
    try {
      const r = await api<{
        ok: boolean;
        shot?: ShotMeta;
        warning?: string;
        error?: string;
        busy?: boolean;
      }>(`/api/tasks/${id}/shots`, JSON_OPTS("POST", entry));
      if (r.ok) {
        await loadShots(id);
        return { ok: true, ...(r.warning ? { warning: r.warning } : {}) };
      }
      return { ok: false, error: r.error ?? "capture failed", ...(r.busy ? { busy: true } : {}) };
    } catch (err) {
      // A non-2xx structured answer (the 409 busy slot) arrives as an
      // ApiError carrying the body — keep its busy flag for the modal.
      if (err instanceof ApiError) {
        const busy = (err.body as { busy?: boolean } | null)?.busy === true;
        return { ok: false, error: err.message, ...(busy ? { busy: true } : {}) };
      }
      return { ok: false, error: (err as Error).message };
    }
  }

  /**
   * Delete one captured shot (#0627): the PNG, its manifest entry, and any
   * matching `## Shots` declaration, so re-handoff cannot resurrect it.
   * Refreshes the shot list; the activity note is server-written.
   */
  async function deleteShot(
    id: string,
    name: string,
  ): Promise<{ ok: true; warning?: string } | { ok: false; error: string }> {
    try {
      const r = await api<{
        ok: boolean;
        error?: string;
        warning?: string;
      }>(`/api/tasks/${id}/shots/${encodeURIComponent(name)}`, { method: "DELETE" });
      if (r.ok) {
        await loadShots(id);
        return { ok: true, ...(r.warning ? { warning: r.warning } : {}) };
      }
      return { ok: false, error: r.error ?? "delete failed" };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  }

  /**
   * Merge main into a task's branch (the "sync with main" action). Reuses the
   * same sync path the server already runs automatically on entry into review
   * for the large-divergence case — this lets the user trigger it on demand for
   * any task with a worktree, not just review tasks. Refreshes diff
   * stats/patch on success so the Changes tab reflects the merged state.
   */
  async function syncTaskBranch(id: string): Promise<void> {
    const r = await api<{ ok: boolean; conflicts?: string[]; error?: string }>(
      `/api/tasks/${id}/sync`,
      { method: "POST" },
    );
    if (!r.ok) {
      const message = r.conflicts?.length
        ? `Rebase hit conflicts in: ${r.conflicts.join(", ")}`
        : (r.error ?? "could not sync with main");
      pushToast(message, "error");
      throw new Error(message);
    }
    pushToast("Synced with main", "success");
    await Promise.all([loadDiffStats(id), loadDiff(id)]);
  }

  /** Drop a retained transcript buffer (e.g. a finished freeform run). */
  function clearOutput(id: string): void {
    if (!outputs.value[id]) return;
    const next = { ...outputs.value };
    delete next[id];
    outputs.value = next;
  }

  async function sendMessage(id: string, text: string): Promise<{ queued: boolean }> {
    const r = await api<{ ok: boolean; reason?: string; queued?: boolean }>(
      `/api/tasks/${id}/message`,
      JSON_OPTS("POST", { text }),
    );
    if (!r.ok) {
      const message = r.reason ?? "could not send message";
      pushToast(message, "error");
      throw new Error(message);
    }
    return { queued: Boolean(r.queued) };
  }

  /** Start a fresh review run against the task's current worktree state. */
  async function reviewAgain(id: string): Promise<void> {
    const r = await api<{ ok: boolean; reason?: string; task?: Task }>(
      `/api/tasks/${id}/review/again`,
      {
        method: "POST",
      },
    );
    if (!r.ok) {
      const message = r.reason ?? "could not start a fresh review";
      pushToast(message, "error");
      throw new Error(message);
    }
    if (r.task) {
      const i = tasks.value.findIndex((t) => t.id === id);
      if (i >= 0) tasks.value[i] = r.task;
      const ui = useUiStore();
      if (ui.active?.id === id) ui.syncActive(r.task);
    }
  }

  /** Keep a provably unchanged review verdict, then enqueue the normal close-out. */
  async function keepReviewAndMerge(t: Task): Promise<void> {
    const result = await api<{ ok: boolean; error?: string }>(`/api/tasks/${t.id}/review/keep`, {
      method: "POST",
    });
    if (!result.ok) throw new Error(result.error ?? "could not keep review verdict");
    await completeTask(t);
  }

  /** Force-remove a worktree close-out kept, delete its merged branch, clear the flag. */
  async function clearKeptWorktree(id: string): Promise<Task> {
    const task = await api<Task>(`/api/tasks/${id}/clear-worktree`, { method: "POST" });
    const i = tasks.value.findIndex((t) => t.id === id);
    if (i >= 0) tasks.value[i] = task;
    return task;
  }

  /** Clear `needs_input` when the human handled the situation elsewhere (#0511). */
  async function dismissNeedsInput(id: string): Promise<Task> {
    const task = await api<Task>(`/api/tasks/${id}/needs-input/dismiss`, { method: "POST" });
    const i = tasks.value.findIndex((t) => t.id === id);
    if (i >= 0) tasks.value[i] = task;
    return task;
  }

  /**
   * Send a follow-up to the reviewer. Routed to the reviewer's own session,
   * never to the engineer session.
   */
  async function sendReviewMessage(id: string, text: string): Promise<void> {
    const r = await api<{ ok: boolean; reason?: string }>(
      `/api/tasks/${id}/review/message`,
      JSON_OPTS("POST", { text }),
    );
    if (!r.ok) {
      const message = r.reason ?? "could not send message to the reviewer";
      pushToast(message, "error");
      throw new Error(message);
    }
  }

  /** Hydrate the running marker on reload so a running agent is never phantom. */
  async function fetchRunning(): Promise<void> {
    // Preview fixtures seed the exact running/paused state a handoff shot
    // needs. A real runner snapshot would replace that seed during capture,
    // making healthy coding cards appear Paused (#1058).
    if (typeof window !== "undefined" && isShotPreviewCaptureActive(window.location)) return;
    try {
      const r = await api<{
        tasks: { id: string; startedAt: string; lastOutputAt?: string | null }[];
        pausedTasks?: string[];
      }>("/api/agents/running");
      runningIds.value = r.tasks.map((t) => t.id);
      pausedIds.value = r.pausedTasks ?? [];
      runningSince.value = Object.fromEntries(r.tasks.map((t) => [t.id, t.startedAt]));
      agentActivityAt.value = {
        ...agentActivityAt.value,
        ...Object.fromEntries(r.tasks.map((t) => [t.id, t.lastOutputAt ?? t.startedAt])),
      };
    } catch {
      /* endpoint unavailable — running state is best-effort */
    }
  }

  /** Hydrate the queued marker on reload — mirrors fetchRunning() above. */
  async function fetchQueued(): Promise<void> {
    // A handoff capture keeps the fixture-seeded queue: the SSE reconnect
    // fires this right after the fixture applies, and a real (empty) queue
    // would wipe the state the shot exists to show (#0821).
    if (typeof window !== "undefined" && isShotPreviewCaptureActive(window.location)) return;
    try {
      const r = await api<{
        tasks: {
          id: string;
          queuedAt: string;
          reason?: "pressure" | "slot";
          detail?: string;
        }[];
        messages?: {
          id: string;
          count: number;
          queuedAt: string;
          overdue: boolean;
          items?: import("../../../core/queued-message-ui.js").QueuedMessageDetail[];
        }[];
      }>("/api/agents/queued");
      queuedIds.value = r.tasks.map((t) => t.id);
      queuedAgentMeta.value = Object.fromEntries(
        r.tasks
          .filter((t) => t.reason && t.detail)
          .map((t) => [t.id, { reason: t.reason!, detail: t.detail! }]),
      );
      queuedMessages.value = Object.fromEntries(
        (r.messages ?? []).map((m) => [
          m.id,
          {
            count: m.count,
            queuedAt: m.queuedAt,
            overdue: m.overdue,
            items: m.items ?? [],
          },
        ]),
      );
      const rq = await api<{
        markers: import("../../../core/local-queue-marker.js").LocalQueueMarker[];
      }>("/api/resource-queues");
      resourceQueueMarkers.value = rq.markers ?? [];
    } catch {
      /* endpoint unavailable — queued state is best-effort */
    }
  }

  /** Start a read-only preview of the task's worktree on its own port.
   *  `target` names which matching preview target to serve when the task's
   *  area resolves to more than one (#0379). */
  async function startPreview(
    t: Task,
    target?: string,
  ): Promise<{ port: number; url: string; label?: string }> {
    return api<{ port: number; url: string; label?: string }>(`/api/tasks/${t.id}/preview`, {
      ...JSON_OPTS("POST", target ? { target } : {}),
    });
  }

  /** Stop the task's preview. Idempotent — safe to call when none is running. */
  async function stopPreview(t: Task): Promise<void> {
    await api(`/api/tasks/${t.id}/preview/stop`, { method: "POST" });
  }

  async function createTask(form: {
    title: string;
    type: string;
    priority: string;
    area: string;
    assignedTo: string;
    dependsOn?: string[];
    status?: Status;
    body?: string;
    /** Story tag (#0555) — the server normalizes it with `normalizeStoryName`. */
    story?: string;
  }): Promise<Task> {
    return api<Task>("/api/tasks", JSON_OPTS("POST", form));
  }

  /** Persist one pending screenshot on an existing task (0123). */
  async function uploadScreenshot(
    taskId: string,
    s: PendingScreenshot,
  ): Promise<{ ok: true; attachment: ScreenshotMeta }> {
    const data = s.dataUrl.split(",")[1] ?? "";
    return api<{ ok: true; attachment: ScreenshotMeta }>(
      `/api/tasks/${taskId}/attachments`,
      JSON_OPTS("POST", { name: s.name, mime: s.mime, data }),
    );
  }

  async function uploadStoryScreenshot(storyKey: string, s: PendingScreenshot): Promise<void> {
    const data = s.dataUrl.split(",")[1] ?? "";
    await api(
      `/api/stories/${encodeURIComponent(storyKey)}/attachments`,
      JSON_OPTS("POST", { name: s.name, mime: s.mime, data }),
    );
  }

  /**
   * Freeform create: routes the explanation through the PM agent server-side.
   * `runId` (optional) tags the streamed `agent.output` events the server
   * emits for this run, so the caller can show the PM agent's output live.
   * `inputId` (optional, #0382) carries an input's attachments onto the new
   * task so a freeform task created from a resolved input is self-contained
   * (sits in its own `## Screenshots` and isn't affected by later input
   * deletion).
   * `story` (optional, #0555) tags the new task with the story it is being
   * created from — sent as `story` so the draft carries the tag from the start
   * and the PM agent's later flesh-out cannot drop it.
   */
  async function createFreeformTask(
    explanation: string,
    runId?: string,
    overrides?: { agent?: string; cli?: string; model?: string },
    inputId?: string,
    story?: string,
  ): Promise<{
    ok: boolean;
    fallback?: boolean;
    fallbackReason?: "no-pm-agent" | "agent-failed";
    reason?: string;
    task: Task;
  }> {
    const body: Record<string, unknown> = { explanation };
    if (runId) body.runId = runId;
    if (overrides?.agent) body.agentOverride = overrides.agent;
    if (overrides?.cli) body.cliOverride = overrides.cli;
    if (overrides?.model) body.modelOverride = overrides.model;
    if (inputId) body.inputId = inputId;
    if (story) body.story = story;
    const r = await api<{
      ok: boolean;
      fallback?: boolean;
      fallbackReason?: "no-pm-agent" | "agent-failed";
      reason?: string;
      task: Task;
    }>("/api/tasks/freeform", JSON_OPTS("POST", body));
    if (!r.ok) {
      const message = r.reason ?? "could not create task";
      pushToast(message, "error");
      throw new Error(message);
    }
    // AI-created card (0320): when the PM agent was actually spawned (not the
    // no-pm-agent / agent-failed fallback, where nothing further will happen),
    // remember the draft so the store can flag the card when the flesh-out
    // lands. Fallback drafts were effectively created without AI and never flag.
    if (!r.fallback) {
      markAiCreatePending(r.task.id);
      // 0335: the server marks the run in flight before responding, so the
      // response task already carries pmWorking — set the local flag here in
      // case the SSE event races this HTTP response.
      if (r.task.pmWorking) markPmWorkingLocal(r.task.id);
    }
    return r;
  }

  async function deleteTask(id: string): Promise<void> {
    await api(`/api/tasks/${id}`, { method: "DELETE" });
  }

  /** Create a document manually with the provided path and content. */
  async function createDocument(
    form: { path: string; content: string } | { path: string; contentBase64: string },
  ): Promise<{ ok: true }> {
    return api<{ ok: true }>("/api/docs/create", JSON_OPTS("POST", form));
  }

  const inputs = ref<Input[]>([]);
  const schedules = ref<import("../../../core/schedule.js").TaskSchedule[]>([]);
  const schedulesError = ref("");

  /**
   * Inputs created in this tab whose background PM enrichment has not landed
   * yet (#0631). The POST returns the raw input immediately (#0628) with an
   * `enriching` flag (a PM agent actually started), and every terminal
   * outcome — success, unparseable reply, failure — arrives as an SSE
   * `input.enriched` event that clears the pending state. The per-id timeout
   * is a pure backstop for a lost SSE stream, not the normal exit path.
   */
  const enrichingInputs = reactive(new Set<string>());
  let inputsRefreshVersion = 0;
  let latestInputsRefresh: Promise<boolean> | null = null;
  const enrichTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const ENRICH_PENDING_TIMEOUT_MS = 180_000; // backstop only — see below
  /**
   * Ids whose `input.enriched` already arrived. The server starts enriching
   * before the POST returns, so completion can in principle be processed
   * around registration (e.g. between awaits during attachment uploads);
   * once seen, a later `markEnriching` must not re-arm a stale spinner.
   */
  const enrichedSeen = new Set<string>();
  function markEnriching(id: string): void {
    if (enrichedSeen.has(id)) return;
    enrichingInputs.add(id);
    const prev = enrichTimers.get(id);
    if (prev) clearTimeout(prev);
    enrichTimers.set(
      id,
      setTimeout(() => {
        enrichingInputs.delete(id);
        enrichTimers.delete(id);
      }, ENRICH_PENDING_TIMEOUT_MS),
    );
  }
  function markEnriched(id: string): void {
    enrichedSeen.add(id);
    const t = enrichTimers.get(id);
    if (t) {
      clearTimeout(t);
      enrichTimers.delete(id);
    }
    enrichingInputs.delete(id);
  }

  /**
   * After a missed `input.enriched` frame (SSE reconnect), the inputs list is
   * authoritative: `enriching: false` means the background run finished and the
   * row carries the current on-disk fields (#0631 review).
   */
  function reconcileEnrichmentPending(): void {
    if (enrichingInputs.size === 0) return;
    for (const id of [...enrichingInputs]) {
      const row = inputs.value.find((i) => i.id === id) as
        | (Input & { enriching?: boolean })
        | undefined;
      if (!row) {
        markEnriched(id);
        continue;
      }
      if (row.enriching === false) markEnriched(id);
    }
  }

  async function refreshSchedules(): Promise<void> {
    try {
      schedules.value =
        await api<import("../../../core/schedule.js").TaskSchedule[]>("/api/schedules");
      schedulesError.value = "";
    } catch (err) {
      schedulesError.value = err instanceof Error ? err.message : "Could not load schedules";
    }
    // #1005 — a `?shotState=agents:scheduledSeeded` capture must survive a live
    // refresh. An SSE `schedule.changed`/`schedule.run` event calls this and
    // would otherwise overwrite the seeded rows mid-capture; board fixtures
    // re-apply on index refresh for the same reason (#0782).
    if (typeof window !== "undefined" && health.value?.isPreviewBuild) {
      const seeded = shotFixtureSchedules(readShotPreviewFixtureFromLocation(window.location));
      if (seeded) schedules.value = seeded;
    }
  }

  async function createSchedule(
    body: Record<string, unknown>,
  ): Promise<import("../../../core/schedule.js").TaskSchedule> {
    const created = await api<import("../../../core/schedule.js").TaskSchedule>(
      "/api/schedules",
      JSON_OPTS("POST", body),
    );
    schedules.value = [...schedules.value.filter((s) => s.id !== created.id), created].sort(
      (a, b) => a.id.localeCompare(b.id),
    );
    return created;
  }

  async function patchSchedule(
    id: string,
    body: Record<string, unknown>,
  ): Promise<import("../../../core/schedule.js").TaskSchedule> {
    const updated = await api<import("../../../core/schedule.js").TaskSchedule>(
      `/api/schedules/${id}`,
      JSON_OPTS("PATCH", body),
    );
    const idx = schedules.value.findIndex((s) => s.id === id);
    if (idx >= 0) schedules.value[idx] = updated;
    else schedules.value.push(updated);
    return updated;
  }

  async function deleteSchedule(id: string): Promise<void> {
    await api(`/api/schedules/${id}`, { method: "DELETE" });
    schedules.value = schedules.value.filter((s) => s.id !== id);
  }

  async function runSchedule(id: string): Promise<void> {
    await api(`/api/schedules/${id}/run`, JSON_OPTS("POST", { manual: true }));
    await refreshSchedules();
    await refresh();
  }

  async function refreshInputs(): Promise<boolean> {
    const version = ++inputsRefreshVersion;
    const hadPending = enrichingInputs.size > 0;
    const request = (async (): Promise<boolean> => {
      try {
        const nextInputs = await api<(Input & { enriching?: boolean })[]>("/api/inputs");
        // Startup, SSE backstops, and view refreshes may overlap. Keep the
        // newest requested snapshot authoritative even if an older request
        // finishes later.
        if (version !== inputsRefreshVersion) return (await latestInputsRefresh) ?? true;
        inputs.value = nextInputs;
        reconcileEnrichmentPending();
        if (hadPending) window.dispatchEvent(new Event("repoos:inputs-updated"));
        return true;
      } catch {
        /* leave existing value in place on error */
        if (version !== inputsRefreshVersion) return (await latestInputsRefresh) ?? false;
        return false;
      }
    })();
    latestInputsRefresh = request;
    return request;
  }
  /** @deprecated use repo.inputs + repo.refreshInputs() */
  async function loadInputs(): Promise<Input[]> {
    return api<Input[]>("/api/inputs");
  }
  async function createInput(text: string): Promise<Input & { enriching?: boolean }> {
    // The POST response carries `enriching` (#0631): whether a configured PM
    // agent actually started background enrichment. Without it the client
    // would show a false spinner for inputs the server will never enrich.
    return api<Input & { enriching?: boolean }>("/api/inputs", JSON_OPTS("POST", { text }));
  }
  async function updateInput(id: string, status: string): Promise<Input> {
    return patchInput(id, { status });
  }
  async function patchInput(
    id: string,
    patch: { status?: string; text?: string; title?: string; type?: string; area?: string },
  ): Promise<Input> {
    const updated = await api<Input>(`/api/inputs/${id}`, JSON_OPTS("PATCH", patch));
    const idx = inputs.value.findIndex((i) => i.id === id);
    if (idx >= 0) inputs.value[idx] = updated;
    return updated;
  }
  /**
   * Record how an input was resolved and move it to `processed`. `resolution`
   * is `task` (with the created task's id) or `none` (no action taken). The
   * server persists the outcome in the input file, so it survives a reload.
   * Announces the refresh so any mounted Inputs view reloads its list.
   */
  async function resolveInput(
    id: string,
    resolution: "task" | "none",
    taskId = "",
  ): Promise<Input> {
    const updated = await api<Input>(
      `/api/inputs/${id}/resolve`,
      JSON_OPTS("POST", { resolution, taskId }),
    );
    void refreshInputs();
    window.dispatchEvent(new Event("repoos:inputs-updated"));
    return updated;
  }
  /**
   * Delete an input (#0634): the server removes the markdown file (and its
   * gitignored attachments). Inputs are not in the live index, so refresh the
   * local list here and announce it — same pattern as `resolveInput`.
   */
  async function deleteInput(id: string): Promise<void> {
    await api(`/api/inputs/${id}`, { method: "DELETE" });
    markEnriched(id);
    await refreshInputs();
    window.dispatchEvent(new Event("repoos:inputs-updated"));
  }

  async function uploadInputAttachment(id: string, s: PendingScreenshot): Promise<void> {
    await api(
      `/api/inputs/${id}/attachments`,
      JSON_OPTS("POST", { name: s.name, data: s.dataUrl.split(",")[1] ?? "" }),
    );
    void refreshInputs();
  }

  const inputAttachmentUploads = reactive<InputAttachmentUploadJob[]>([]);

  function removeInputAttachmentUploadJob(job: InputAttachmentUploadJob): void {
    const idx = inputAttachmentUploads.indexOf(job);
    if (idx >= 0) inputAttachmentUploads.splice(idx, 1);
  }

  async function runInputAttachmentUpload(job: InputAttachmentUploadJob): Promise<void> {
    markAttachmentUploading(job.attachment);
    try {
      await uploadInputAttachment(job.inputId, job.attachment);
      removeInputAttachmentUploadJob(job);
      clearAttachmentUploadState(job.attachment);
    } catch (err) {
      markAttachmentUploadFailed(job.attachment, err);
      onError(err);
    }
  }

  async function retryInputAttachmentUpload(job: InputAttachmentUploadJob): Promise<void> {
    await runInputAttachmentUpload(job);
  }

  function dismissInputAttachmentUpload(job: InputAttachmentUploadJob): void {
    removeInputAttachmentUploadJob(job);
    clearAttachmentUploadState(job.attachment);
  }

  function inputAttachmentUploadsForBatch(batchId: string): InputAttachmentUploadJob[] {
    return inputAttachmentUploads.filter((j) => j.batchId === batchId);
  }

  function outstandingInputAttachmentUploads(): InputAttachmentUploadJob[] {
    return inputAttachmentUploads.filter(
      (j) => j.attachment.uploadPhase === "uploading" || j.attachment.uploadPhase === "failed",
    );
  }

  /**
   * Upload one task screenshot with visible uploading / failed state (#0664).
   * Returns true when the server accepted the attachment.
   */
  async function uploadTaskScreenshot(taskId: string, s: PendingScreenshot): Promise<boolean> {
    markAttachmentUploading(s);
    try {
      await uploadScreenshot(taskId, s);
      clearAttachmentUploadState(s);
      return true;
    } catch (err) {
      markAttachmentUploadFailed(s, err);
      onError(err);
      return false;
    }
  }

  /**
   * Create an input in the background on behalf of the New input panel: POST
   * the text, upload each attachment against the created id, then announce the
   * refresh. The panel hands this off and immediately shows its acknowledgment
   * state (0325), so a failure after the user moved on is surfaced here through
   * the global error channel instead of the panel. While the input has not yet
   * been created, the capture is restored for retry (only if the user has not
   * started a new one); once created, a retry would duplicate it.
   */
  async function submitInput(
    text: string,
    attachments: PendingScreenshot[],
    batchId = `input-${Date.now()}`,
  ): Promise<void> {
    const ui = useUiStore();
    let created = false;
    try {
      const input = await createInput(text);
      created = true;
      // Track enrichment immediately, before the attachment uploads: the
      // server already started the background PM call when the POST returned,
      // so the pending state must not depend on the uploads that follow. A
      // failed upload must not drop tracking (the input is still enriching),
      // and enrichment finishing during a slow upload still clears the
      // indicator via `input.enriched` (#0631, review round 2). The server
      // only sets `enriching` when a PM agent actually started (#0631 r3);
      // the timeout below is a pure SSE-loss backstop — the terminal outcome
      // always arrives as an `input.enriched` event, success or failure.
      if (input.enriching) markEnriching(input.id);
      for (const s of attachments) {
        const job: InputAttachmentUploadJob = { batchId, inputId: input.id, attachment: s };
        inputAttachmentUploads.push(job);
        await runInputAttachmentUpload(job);
      }
      window.dispatchEvent(new Event("repoos:inputs-updated"));
    } catch (err) {
      onError(err);
      if (!created) {
        if (!ui.inputText.trim()) ui.inputText = text;
        if (!ui.inputScreenshots.length && attachments.length)
          ui.inputScreenshots.push(...attachments);
      }
    }
  }

  /** Create a document via the PM agent from a freeform description. */
  async function createFreeformDocument(
    description: string,
    runId?: string,
    overrides?: { agent?: string; cli?: string; model?: string },
  ): Promise<{
    ok: boolean;
    fallback?: boolean;
    fallbackReason?: "no-pm-agent" | "agent-failed";
    reason?: string;
    path?: string;
  }> {
    const body: Record<string, unknown> = { description };
    if (runId) body.runId = runId;
    if (overrides?.agent) body.agentOverride = overrides.agent;
    if (overrides?.cli) body.cliOverride = overrides.cli;
    if (overrides?.model) body.modelOverride = overrides.model;
    const r = await api<{
      ok: boolean;
      fallback?: boolean;
      fallbackReason?: "no-pm-agent" | "agent-failed";
      reason?: string;
      path?: string;
    }>("/api/docs/freeform", JSON_OPTS("POST", body));
    if (!r.ok) {
      const message = r.reason ?? "could not create document";
      pushToast(message, "error");
      throw new Error(message);
    }
    return r;
  }

  /** Create a story definition via the PM agent (#0486). */
  async function createFreeformStory(
    input: { name?: string; description: string },
    runId?: string,
    overrides?: { agent?: string; cli?: string; model?: string },
  ): Promise<{
    ok: boolean;
    /** True when the PM agent is now fleshing the story out in the background. */
    pending?: boolean;
    definition?: StoryDefinitionRecord;
    reason?: string;
  }> {
    const body: Record<string, unknown> = {
      name: input.name ?? "",
      description: input.description,
    };
    if (runId) body.runId = runId;
    if (overrides?.agent) body.agentOverride = overrides.agent;
    if (overrides?.cli) body.cliOverride = overrides.cli;
    if (overrides?.model) body.modelOverride = overrides.model;
    const r = await api<{
      ok: boolean;
      pending?: boolean;
      definition?: StoryDefinitionRecord;
      reason?: string;
      warning?: string;
    }>("/api/stories/freeform", JSON_OPTS("POST", body));
    if (!r.ok) {
      throw new Error(r.reason ?? "could not create story");
    }
    if (r.definition) {
      const next = [
        ...storyDefinitions.value.filter((d) => d.key !== r.definition!.key),
        r.definition,
      ];
      storyDefinitions.value = next.sort((a, b) => a.name.localeCompare(b.name));
    } else {
      await refresh();
    }
    if (r.warning) pushToast(r.warning, "error");
    return r;
  }

  /**
   * Delete a registered story's definition (#0634). The server emits
   * `story.definitionsChanged`, which the SSE handler turns into a full
   * refresh — the derived roll-up then drops (or de-registers) the story
   * without a reload. Only callable for registered stories; tag-only ones
   * have no definition file and the panel hides the button.
   */
  async function deleteStory(key: string): Promise<void> {
    await api(`/api/stories/${encodeURIComponent(key)}`, { method: "DELETE" });
    // Optimistic: drop the definition locally so the panel's story disappears
    // even if the SSE event races or is missed; the event refresh reconciles.
    storyDefinitions.value = storyDefinitions.value.filter((d) => d.key !== key);
  }

  /** Create a skill manually (name + description + body) or from an uploaded SKILL.md (name + content). */
  async function createSkill(form: {
    name: string;
    description?: string;
    body?: string;
    content?: string;
  }): Promise<{ ok: true; path?: string }> {
    return api<{ ok: true; path?: string }>("/api/skills/create", JSON_OPTS("POST", form));
  }

  /** Create a skill via the PM agent from a freeform description. */
  async function createFreeformSkill(
    description: string,
    runId?: string,
    overrides?: { cli?: string; model?: string },
  ): Promise<{ ok: boolean; reason?: string; path?: string }> {
    const body: Record<string, unknown> = { description };
    if (runId) body.runId = runId;
    if (overrides?.cli) body.cliOverride = overrides.cli;
    if (overrides?.model) body.modelOverride = overrides.model;
    const r = await api<{ ok: boolean; reason?: string; path?: string }>(
      "/api/skills/freeform",
      JSON_OPTS("POST", body),
    );
    if (!r.ok) {
      const message = r.reason ?? "could not create skill";
      pushToast(message, "error");
      throw new Error(message);
    }
    return r;
  }

  function onError(err: unknown): void {
    const message = err instanceof Error ? err.message : String(err);
    pushFeed(
      `<span style="color:var(--red)">error: ${escapeHtml(message)}</span>`,
      "#ff6b7d",
      "error",
    );
    // A failed move-to-done is surfaced inline on the task; a toast for it
    // would duplicate the visible error and detach it from the action. A
    // dirty-checkout guard (0204/#0512) is surfaced by the confirmation modal
    // instead.
    if (
      err instanceof MoveToDoneError ||
      err instanceof DirtyCheckoutError ||
      err instanceof WorktreeHandoffConflictError
    ) {
      return;
    }
    pushToast(message, "error");
  }

  async function init(): Promise<void> {
    const refreshRequestAtStart = boardRefreshRequestId;
    try {
      health.value = await api<Health>("/api/health");
      await refresh();
      initRefreshAt = Date.now();
      await fetchRunning();
      await fetchQueued();
      // A persisted notice from before this page load: reconcile it against
      // the running server so a reload that already landed clears it.
      void reconcileVersion();
      void refreshInputs();
    } catch (err) {
      // refresh() owns errors from /api/board and sequences concurrent loads.
      // Keep this catch for failures before refresh starts (such as /api/health).
      if (refreshRequestAtStart === boardRefreshRequestId) {
        boardLoadError.value = err instanceof Error ? err.message : "Could not load project tasks.";
      }
    } finally {
      loading.value = false;
      // Sidebar git row (#0584), in `finally` so a failed first fetch still
      // arms its recovery path: hydrate the row and start the focus /
      // visibility / interval backstops. Until the first payload lands the
      // row renders `unknown`, which is the honest answer anyway.
      void refreshGitStatus();
      startGitStatusBackstops();
    }
    connectSSE();
  }

  return {
    origin,
    loading,
    boardLoaded,
    boardLoadError,
    connected,
    streamDown,
    health,
    tasks,
    storyDefinitions,
    counts,
    feed,
    eventCount,
    gitStatus,
    refreshGitStatus,
    commitRepoRoot,
    flashId,
    transitionState,
    draggingTask,
    setDraggingTask,
    runningIds,
    pausedIds,
    queuedIds,
    queuedAgentMeta,
    resourceQueueMarkers,
    localCheckSlotHolders,
    refreshLocalCheckSlots,
    localCheckSlotForTask,
    queuedMessages,
    runningSince,
    agentActivityAt,
    agentExitedAt,
    outputs,
    agentStats,
    doneSteps,
    doneErrors,
    doneErrorFor,
    checkpointRecovery,
    checkpointRecoveryFor,
    setCheckpointRecovery,
    handoffSteps,
    handoffStatuses,
    refreshHandoffStatus,
    handoffErrors,
    handoffErrorFor,
    handoffInFlight,
    setHandoffError,
    requestReview,
    dirtyFilesFor,
    dirtyScopeFor,
    dirtyCheckouts,
    worktreeHandoffConflicts,
    clearDirtyCheckout,
    worktreeHandoffConflictFor,
    clearWorktreeHandoffConflict,
    discardWorktreeHandoffEdits,
    sendBackFromHandoffConflict,
    reviews,
    sortOrder,
    storySortOrder,
    storiesPageSortOrder,
    storiesPageHideCompleted,
    doneAcked,
    doneAckCount,
    needsAck,
    acknowledge,
    aiCreatePending,
    aiCreateUnacked,
    markAiCreatePending,
    needsCreateAck,
    acknowledgeCreate,
    toasts,
    systemStats,
    autoEng,
    refreshAutoEng,
    integration,
    refreshIntegration,
    refreshDoneErrors,
    dismissDoneError,
    retryIntegration,
    refreshInstallAndRetryIntegration,
    cancelDone,
    testRun,
    refreshTestRun,
    startTestRun,
    startRemoteTestRun,
    taskChecks,
    taskRemoteActivity,
    refreshTaskChecks,
    taskLogs,
    refreshTaskLogs,
    taskRemoteEvents,
    refreshTaskRemoteEvents,
    newVersion,
    restarting,
    pushToast,
    removeToast,
    setSortOrder,
    setStorySortOrder,
    setStoriesPageSortOrder,
    setStoriesPageHideCompleted,
    restartServer,
    clearNewVersion,
    repoName,
    branch,
    workDir,
    total,
    aiTasks,
    humanNeeds,
    fmtDate,
    byStatus,
    archivedTasks,
    humanTasks,
    heldTasks,
    statusColor,
    connectSSE,
    refresh,
    fetchTask,
    setStatus,
    patchTask,
    createTask,
    uploadScreenshot,
    uploadStoryScreenshot,
    uploadTaskScreenshot,
    inputAttachmentUploads,
    inputAttachmentUploadsForBatch,
    outstandingInputAttachmentUploads,
    retryInputAttachmentUpload,
    dismissInputAttachmentUpload,
    createFreeformTask,
    deleteTask,
    createDocument,
    inputs,
    schedules,
    schedulesError,
    refreshSchedules,
    createSchedule,
    patchSchedule,
    deleteSchedule,
    runSchedule,
    enrichingInputs,
    isEnriching: (id: string) => enrichingInputs.has(id),
    /** Exposed for tests (and potential cross-store use): apply a server event. */
    applyEvent,
    refreshInputs,
    loadInputs,
    createInput,
    updateInput,
    patchInput,
    resolveInput,
    deleteInput,
    uploadInputAttachment,
    submitInput,
    createFreeformDocument,
    createFreeformStory,
    deleteStory,
    createSkill,
    createFreeformSkill,
    isRunning,
    isPaused,
    isQueued,
    pmWorkingFor,
    debugTldrWorkingFor,
    isStartWorkPending,
    seedStartWorkPending,
    startWork,
    pauseWork,
    cancelStalledCheck,
    abandonWork,
    reopenTask,
    archiveTask,
    unarchiveTask,
    activateHotfix,
    completeTask,
    loadOutput,
    clearOutput,
    loadReview,
    reviewFor,
    cto,
    loadCTO,
    loadDiffStats,
    diffStatsFor,
    seedDiffStats,
    seedLandable,
    seedWorktreeHandoffConflict,
    seedShotEvidence,
    taskUsage,
    loadTaskUsage,
    taskUsageFor,
    boardUsage,
    boardUsageLoading,
    boardUsageError,
    boardUsageRange,
    loadBoardUsage,
    loadDiff,
    diffFor,
    drawerLoadFailedFor,
    loadMergeConflict,
    mergeConflicts,
    loadLandable,
    landable,
    landableFor,
    landableFetchedAtFor,
    loadShots,
    loadUiVerification,
    refreshEvidence,
    shotsFor,
    shotWarningFor,
    uiVerificationFor,
    addShot,
    deleteShot,
    syncTaskBranch,
    sendMessage,
    reviewAgain,
    keepReviewAndMerge,
    dismissNeedsInput,
    clearKeptWorktree,
    sendReviewMessage,
    fetchRunning,
    fetchQueued,
    startPreview,
    stopPreview,
    onError,
    init,
  };
});
