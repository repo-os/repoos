/**
 * Read and mutate commands. Every command that touches the board — reads and
 * writes alike — goes through boardRepoOS(), which resolves to the MAIN
 * checkout even when run from inside a task's linked worktree. Task files
 * are the single source of truth, and there is only one copy of that source
 * of truth: the main checkout's. Never call createRepoOS() directly from a
 * board command (see boardRepoOS()'s own comment for why).
 */
import { readFileSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { createRepoOS } from "../core/repoos.js";
import { boardRoot, loadConfig, resolveColumnLabels } from "../core/config.js";
import { STATUSES, type Status, type Task } from "../core/types.js";
import { c, statusColor, priorityColor } from "../cli/colors.js";
import { patchTaskFile, type TaskPatch } from "../server/write.js";
import { flagTaskSpecFlagsIfNeededAsync } from "../server/task-underspecified-flag.js";
import { humanTaskGuideWarning, needsHumanStepFingerprint } from "../core/task-underspecified.js";
import { splitHumanStepTask, HumanStepSplitError } from "../server/human-step-split.js";
import { writeHandoffRequest, type HandoffRequest } from "../server/handoff-request.js";
import { closingOutRefusal, isTaskClosingOut } from "../server/close-out-lock.js";
import { isAncestor, worktreePathForBranch } from "../core/git.js";
import {
  declaredShotsSectionContent,
  parseShotPlan,
  validateDeclaredShotTargets,
} from "../core/shot-plan.js";
import { readBranchFixtureValidator } from "../core/shot-fixtures.js";
import { deleteTaskFile, PathGuardError, WriteError } from "../server/write.js";
import { resolveCliCreator } from "../core/record-creator.js";
import { removeTaskAttachments } from "../core/attachment-reference.js";
import { normalizeSectionHeading, replaceSection } from "../core/task.js";
import { attachScreenshots, readScreenshotFiles } from "./screenshot-flag.js";
import {
  NEW_FLAG_HELP,
  UPDATE_FLAG_HELP,
  flagSummary,
  flagUsageTokens,
  PRIORITY_USAGE,
  TYPE_USAGE,
} from "../cli/task-flags.js";

/**
 * The full valid value sets for `--priority` / `--type`, the flag-help maps,
 * and the generated usage lines for `new` / `update`. All of it is derived from
 * the ordered flag-help maps in `src/cli/task-flags.ts`, so `--help`, the usage
 * strings printed on a bad flag, and the accepted flags can never drift
 * (#0699). Re-exported because existing callers/tests import them from here.
 */
export {
  PRIORITY_USAGE,
  TYPE_USAGE,
  NEW_FLAG_HELP,
  UPDATE_FLAG_HELP,
  flagSummary,
  flagUsageTokens,
};

export const UPDATE_USAGE =
  "  Usage: repoos update <id> " + flagUsageTokens(UPDATE_FLAG_HELP).join(" ");

export const NEW_USAGE =
  '  Usage: repoos new "Task title" ' + flagUsageTokens(NEW_FLAG_HELP).join(" ");

/**
 * RepoOS facade rooted at the LIVE BOARD's checkout (the main checkout), even
 * when the CLI runs from inside a task worktree. Board-state reads must never
 * silently resolve to the worktree's own copy of the task files — that
 * false-positive stranded #0068 in `active`. A note is printed (to stderr, so
 * `--json` stdout stays clean) whenever resolution jumped to the main checkout,
 * so the behavior is never silent.
 */
function boardRepoOS() {
  const { root, fromWorktree } = boardRoot();
  if (fromWorktree) {
    console.error(
      c.yellow("  ⚠ ") +
        c.dim("running from inside a linked worktree — reading the MAIN checkout's board (") +
        c.cyan(root) +
        c.dim(")"),
    );
  }
  return createRepoOS(root);
}

function assigneeLabel(t: Task): string {
  if (t.assignee === "ai") return c.magenta("◆ AI");
  if (t.assignee === "human") return c.cyan("◇ " + (t.assignedTo || "human"));
  return c.dim("· unassigned");
}

function pad(s: string, n: number): string {
  // pad based on visible length (ignore ANSI)
  const visible = s.replace(/\x1b\[[0-9;]*m/g, "");
  return s + " ".repeat(Math.max(0, n - visible.length));
}

/** Truncate with ellipsis, then pad to column width (#0704). */
function truncatePad(s: string, n: number): string {
  const visible = s.replace(/\x1b\[[0-9;]*m/g, "");
  if (visible.length <= n) return pad(s, n);
  const cut = visible.slice(0, Math.max(1, n - 1)) + "…";
  return cut + " ".repeat(Math.max(0, n - cut.length));
}

interface ApiListTask {
  id: string;
  title: string;
  status: Status;
  priority: Task["priority"];
  area?: string;
  assignedTo?: string;
  isArchived?: boolean;
  archiveDetail?: string;
  assignee?: Task["assignee"];
}

async function listTasksViaApi(
  statusArg?: string,
): Promise<{ rootName: string; tasks: ApiListTask[] } | null> {
  try {
    const { RepoOsApi } = await import("../cli/repoos-api.js");
    const api = new RepoOsApi();
    const tasks: ApiListTask[] = [];
    let cursor: string | null = null;
    const fields = "id,title,status,priority,area,assignedTo,isArchived,archiveDetail";
    for (let page = 0; page < 40; page++) {
      const params = new URLSearchParams({ fields, limit: "500" });
      if (
        statusArg &&
        statusArg !== "archived" &&
        (STATUSES as readonly string[]).includes(statusArg)
      ) {
        params.set("status", statusArg);
      }
      if (cursor) params.set("cursor", cursor);
      const res = await api.request("GET", `/api/tasks?${params}`);
      const body = res.body as { tasks?: ApiListTask[]; nextCursor?: string | null };
      if (res.status !== 200 || !Array.isArray(body.tasks)) return null;
      tasks.push(...body.tasks);
      cursor = body.nextCursor ?? null;
      if (!cursor) break;
      if (page === 39) throw new Error("pagination exceeded 20,000 tasks");
    }
    const { root } = boardRoot();
    return { rootName: root.split("/").pop() ?? "repo", tasks };
  } catch (error) {
    console.warn(`[repoos] Server unavailable — using local index. Start with \`repoos serve\`.`);
    return null;
  }
}

function printTaskList(rootName: string, tasks: ApiListTask[], statusArg?: string): void {
  const archived = tasks.filter((t) => t.isArchived);
  if (tasks.length === 0) {
    console.log(
      c.dim("\n  No tasks yet. Create one with ") + c.cyan('repoos new "Title"') + c.dim(".\n"),
    );
    return;
  }
  if (statusArg === "archived") {
    console.log(c.bold("\n  " + rootName) + c.dim(`  ·  ${archived.length} archived\n`));
    for (const t of archived) {
      console.log(
        "    " +
          c.dim("#" + pad(t.id, 5)) +
          priorityColor(t.priority)(pad(t.priority, 4)) +
          truncatePad(t.title, 44) +
          c.dim(`${t.status} · `) +
          (t.archiveDetail ? c.dim(t.archiveDetail) : ""),
      );
    }
    console.log("");
    return;
  }
  const cols =
    statusArg && (STATUSES as readonly string[]).includes(statusArg)
      ? [statusArg as Status]
      : STATUSES.filter((s) => s !== "draft");
  console.log(c.bold("\n  " + rootName) + c.dim(`  ·  ${tasks.length - archived.length} tasks\n`));
  for (const status of cols) {
    const rows = tasks.filter((t) => t.status === status && !t.isArchived);
    if (rows.length === 0 && statusArg === undefined) continue;
    const sc = statusColor(status);
    console.log("  " + sc("● ") + c.bold(status.toUpperCase()) + c.dim(`  (${rows.length})`));
    for (const t of rows) {
      console.log(
        "    " +
          c.dim("#" + pad(t.id, 5)) +
          priorityColor(t.priority)(pad(t.priority, 4)) +
          truncatePad(t.title, 44) +
          pad(c.dim(t.area ?? ""), 12) +
          assigneeLabel({
            ...t,
            assignee: t.assignee ?? "unassigned",
            assignedTo: t.assignedTo ?? "",
          } as Task),
      );
    }
    console.log("");
  }
}

/** `repoos list [status]` — board overview or a single column. */
export async function cmdList(statusArg?: string): Promise<void> {
  const listStatuses = [...STATUSES.filter((status) => status !== "draft"), "archived"];
  if (
    statusArg !== undefined &&
    !listStatuses.includes(statusArg as (typeof listStatuses)[number])
  ) {
    console.error(
      c.red(`  Unknown list status: ${statusArg}. `) +
        c.dim(`Choose one of: ${listStatuses.join(" | ")}.`),
    );
    console.error(c.dim("  Usage: repoos list [status]"));
    process.exitCode = 1;
    return;
  }
  const remote = await listTasksViaApi(statusArg);
  if (remote) {
    printTaskList(remote.rootName, remote.tasks, statusArg);
    return;
  }
  const repoos = boardRepoOS();
  const idx = repoos.reindex();
  const cfg = loadConfig(idx.root);
  const hasCustomLabels = !!cfg.boardColumns && Object.keys(cfg.boardColumns).length > 0;
  const labels = hasCustomLabels ? resolveColumnLabels(cfg.boardColumns) : null;

  if (idx.taskCount === 0) {
    console.log(
      c.dim("\n  No tasks yet. Create one with ") + c.cyan('repoos new "Title"') + c.dim(".\n"),
    );
    return;
  }

  const archived = idx.tasks.filter((t) => t.isArchived);
  if (statusArg === "archived") {
    console.log(
      c.bold("\n  " + idx.root.split("/").pop()) + c.dim(`  ·  ${archived.length} archived\n`),
    );
    if (archived.length === 0) {
      console.log(c.dim("  No archived tasks.\n"));
      return;
    }
    for (const t of archived) {
      console.log(
        "    " +
          c.dim("#" + pad(t.id, 5)) +
          priorityColor(t.priority)(pad(t.priority, 4)) +
          truncatePad(t.title, 44) +
          c.dim(`${t.status} · `) +
          (t.archiveDetail ? c.dim(t.archiveDetail) : ""),
      );
    }
    console.log("");
    return;
  }

  const cols =
    statusArg && (STATUSES as readonly string[]).includes(statusArg)
      ? [statusArg as Status]
      : STATUSES.filter((s) => s !== "draft");
  const activeCount = idx.tasks.length - archived.length;

  console.log(c.bold("\n  " + idx.root.split("/").pop()) + c.dim(`  ·  ${activeCount} tasks\n`));

  for (const status of cols) {
    const tasks = idx.tasks.filter((t) => t.status === status && !t.isArchived);
    if (tasks.length === 0 && statusArg === undefined) continue;
    const sc = statusColor(status);
    const label = labels ? labels[status] : status.toUpperCase();
    console.log("  " + sc("● ") + c.bold(label) + c.dim(`  (${tasks.length})`));
    for (const t of tasks) {
      const line =
        "    " +
        c.dim("#" + pad(t.id, 5)) +
        priorityColor(t.priority)(pad(t.priority, 4)) +
        truncatePad(t.title, 44) +
        pad(c.dim(t.area), 12) +
        assigneeLabel(t);
      console.log(line);
    }
    console.log("");
  }
  if (archived.length > 0) {
    console.log(
      c.dim(`  ${archived.length} archived`) + c.dim("  ·  `repoos list archived` to show\n"),
    );
  }
}

/** `repoos show <id>` — full task detail. */
export function cmdShow(id?: string): void {
  if (!id) {
    console.error(c.red("  Usage: repoos show <id>"));
    process.exitCode = 1;
    return;
  }
  const repoos = boardRepoOS();
  const t = repoos.getTask(id);
  if (!t) {
    console.error(c.red(`  Task #${id} not found.`));
    process.exitCode = 1;
    return;
  }
  const sc = statusColor(t.status);
  console.log("\n  " + c.bold(t.title));
  console.log(
    "  " +
      c.dim(t.path) +
      "  " +
      sc("● " + t.status) +
      "  " +
      priorityColor(t.priority)(t.priority),
  );
  console.log(c.dim("  ─────────────────────────────────────────────────────────"));
  const row = (k: string, v: string) => console.log("  " + c.dim(pad(k, 12)) + v);
  row("id", t.id);
  row("type", t.type);
  row("area", t.area);
  row("assigned", assigneeLabel(t));
  row("branch", t.branch ? c.cyan(t.branch) : c.dim("—"));
  if (t.isArchived) {
    row("archived", c.yellow("yes") + (t.archiveDetail ? c.dim(`  ${t.archiveDetail}`) : ""));
  }
  if (t.git.branchExists) row("git", c.green("branch exists locally"));
  if (t.git.lastCommit)
    row("last commit", c.dim(t.git.lastCommit + "  " + (t.git.lastCommitAt ?? "")));
  if (t.created_at) row("created", t.created_at);
  if (t.updated_at) row("updated", t.updated_at);
  console.log(c.dim("  ─────────────────────────────────────────────────────────\n"));
  // print body, lightly indented
  for (const line of t.body.split("\n")) console.log("  " + line);
  console.log("");
}

/** "main" if it exists, else "master" if it exists, else null (fail open — the
 * caller skips the merge check rather than guessing wrong and blocking a
 * legitimate move). */
function detectMainBranch(root: string): string | null {
  for (const name of ["main", "master"]) {
    const run = spawnSync("git", ["show-ref", "--verify", "--quiet", `refs/heads/${name}`], {
      cwd: root,
      timeout: 4000,
    });
    if (run.status === 0) return name;
  }
  return null;
}

/**
 * True when this process is a managed agent working on `id` — the runner
 * injects `REPOOS_AGENT=1` into every managed agent process, and
 * `REPOOS_TASK_ID` / `REPOOS_RUN_ID` into a task turn (agents.ts). Both must
 * match: without the run id the recorded request could not be tied to a live
 * turn, and without the task id this would hijack `repoos mv` calls an agent
 * makes about some OTHER task. A human in their own shell has neither, so they
 * keep the plain status edit (which the server still runs through the same
 * finalization via the file-watch route).
 */
export function isRunnerSessionForTask(id: string): boolean {
  return (
    process.env.REPOOS_AGENT === "1" &&
    Boolean(process.env.REPOOS_RUN_ID) &&
    process.env.REPOOS_TASK_ID === id
  );
}

/**
 * #0507: record a handoff request instead of flipping `status: review`, when
 * the task's own agent is the one asking. Returns true when the request was
 * recorded and `cmdMv` must stop there. On failure it returns false so the
 * caller falls through to the ordinary status edit — worse, but never a dead
 * end for the agent mid-turn.
 */
function handoffRequestFromRunner(id: string): boolean {
  if (!isRunnerSessionForTask(id)) return false;
  const { root } = boardRoot();
  const request: HandoffRequest = {
    taskId: id,
    runId: process.env.REPOOS_RUN_ID as string,
    at: new Date().toISOString(),
    source: "repoos-mv",
  };
  if (!writeHandoffRequest(root, loadConfig(root).cacheDir, request)) {
    console.error(
      c.red(`  Could not record a handoff request for #${id} — `) +
        c.dim("RepoOS could not write its handoff-request file."),
    );
    console.error(
      c.dim(
        "  Falling back to a plain status edit, which SKIPS the checks and stops this " +
          "agent mid-turn. Prefer ending your turn and letting the reviewer pick it up.",
      ),
    );
    return false;
  }
  console.log(
    "  " +
      c.green("handoff requested ") +
      c.dim("#" + id) +
      c.dim(" —") +
      "\n" +
      c.dim("  RepoOS will run `repoos check`, pass the commit gate, and move this to review."),
  );
  console.log(c.dim("  `status:` was left alone — end your turn now; finalization runs on exit."));
  return true;
}

/**
 * `repoos mv <id> <status>` — change status (frontmatter edit).
 *
 * Two transitions are special-cased, because both are ones this command
 * cannot perform on its own.
 *
 * **`review` from inside the runner session for that same task (#0507)** does
 * NOT flip `status:`. It records a handoff request in the board's cache dir
 * (`.repoos/handoff-requests/<id>.json`) and exits 0; the runner picks that up
 * exactly like the `::repoos-handoff-ready::` signal and finalizes when the
 * turn ends — scoped `repoos check`, then the commit/vacuity gate, then
 * `review`. This is the single most-used route in practice: engineers reach for
 * it because the CTO nudge says "hand off to review" and the operating loop
 * says "set `status: review`". A bare frontmatter write is not a handoff — it
 * skips the check, and because the task leaves `active` the server stops the
 * very agent that asked, which `cleanup()` then books as a dev error (#0505,
 * #0499: "needs input" next to "waiting for human" on a task that passed
 * review). Detection is the runner's own marker — `REPOOS_AGENT=1` plus a
 * `REPOOS_TASK_ID` equal to the id being moved — so a human running the same
 * command in their own shell still gets a plain status edit, picked up by the
 * server and run through the same finalization via the file-watch route.
 *
 * `done` gets a narrow guard for the mirror-image reason (confirmed live,
 * 2026-09-17 — see #0399 and the #0185/#0389 incidents in this session):
 * unlike every other status, `done` claims the task's code is actually on
 * `main`. The server's own HTTP PATCH route already refuses a bare
 * `status: "done"` for exactly this reason (routes/tasks.ts) and forces callers
 * through `POST /api/tasks/:id/done`, the real close-out pipeline — but this CLI
 * command never went through that route to begin with, so it silently flips the
 * flag with zero merge awareness. If the task has a `branch` that still exists
 * locally and is NOT an ancestor of main, that branch's code is not merged into main;
 * refuse rather than mark it done from under the user. This intentionally fails
 * OPEN (allows the move) whenever it can't tell for sure — no branch recorded,
 * the branch was already deleted (the normal post-merge cleanup), or git can't
 * answer the ancestry question — so it never blocks the many legitimate `mv`
 * calls that have nothing to do with code at all.
 *
 * Every other status is a plain frontmatter edit. `updateStatus` (via
 * `rewrite()` in core/repoos.ts) always commits the task file in the main
 * checkout, so the write itself is never left as an untrusted dirty file. Note
 * that a move into `review` from OUTSIDE a runner session still goes through
 * the full server-side finalization — the server intercepts the file write and
 * runs the same check the handoff signal does, keeping the task `active` until
 * it passes.
 */
export function cmdMv(
  id?: string,
  status?: string,
  note?: string,
  opts: { force?: boolean } = {},
): void {
  if (!id || !status) {
    console.error(
      c.red('  Usage: repoos mv <id> <status> [--note "..."] [--force-not-merged]') +
        c.dim(`   (${STATUSES.join(" | ")})`),
    );
    process.exitCode = 1;
    return;
  }
  // Board-rooted, not cwd-rooted (#0202): an agent running this from inside
  // its own task worktree must still land the status change on the MAIN
  // checkout's task file — the only copy the live board ever reads. Writing
  // to the worktree's own copy (findRepoRoot() stops at the worktree's own
  // .git) is a silent no-op from the board's perspective.
  const repoos = boardRepoOS();
  try {
    // #0657: archived tasks are parked. Status moves on a shelved task are
    // almost always a mistake, and the dedicated unarchive route is the only
    // way back — refuse rather than silently change a hidden task's column.
    const existingBeforeMv = repoos.getTask(id);
    if (existingBeforeMv?.isArchived) {
      console.error(c.red(`  Refusing to move #${id} — `) + c.dim("the task is archived."));
      console.error(
        c.dim(
          "  Unarchive it first (from the app's Archived list, or POST /api/tasks/:id/unarchive).",
        ),
      );
      process.exitCode = 1;
      return;
    }
    // #0886: Move to done owns the task file until it settles. Refuse every
    // status move (and therefore the runner handoff request below) while the
    // close-out lock is present — a late engineer write is exactly what used to
    // re-serialize a mid-merge task file as `inbox`.
    const { root: boardRootPath } = boardRoot();
    if (isTaskClosingOut(boardRootPath, loadConfig(boardRootPath).cacheDir, id)) {
      console.error(c.red(`  Refusing to move #${id} — `) + c.dim(closingOutRefusal(id)));
      process.exitCode = 1;
      return;
    }
    const humanTask = existingBeforeMv?.assignee === "human";
    if (!humanTask && status === "review" && handoffRequestFromRunner(id)) return;
    if (!humanTask && status === "review") {
      console.error(
        c.dim(
          `  For a synchronous handoff with checks, use \`repoos review ${id}\` instead of \`repoos mv review\`.`,
        ),
      );
    }
    // #0896: never reopen a task whose work is already merged. A done task whose
    // branch is merged into main is finished; moving it back (as a driver once did
    // from a stale loop prompt, #0879) restarts engineers on shipped work.
    if (status !== "done" && !opts.force && existingBeforeMv?.assignee !== "human") {
      const doneTask = repoos.getTask(id);
      if (doneTask?.status === "done" && doneTask.branch) {
        const { root: doneRoot } = boardRoot();
        const doneBranchExists =
          spawnSync("git", ["show-ref", "--verify", "--quiet", `refs/heads/${doneTask.branch}`], {
            cwd: doneRoot,
            timeout: 4000,
          }).status === 0;
        const doneMain = doneBranchExists ? detectMainBranch(doneRoot) : null;
        if (doneMain && isAncestor(doneRoot, doneTask.branch, doneMain)) {
          console.error(
            c.red(`  Refusing to reopen #${id} — `) +
              c.dim(
                `it is done and branch "${doneTask.branch}" is already merged into ${doneMain}.`,
              ),
          );
          console.error(
            c.dim(
              `  Re-read the live state first (\`repoos list\`, \`git log ${doneMain} --grep ${id}\`). ` +
                `If it truly needs more work, file a follow-up task; pass --force-not-merged to override.`,
            ),
          );
          process.exitCode = 1;
          return;
        }
      }
    }
    if (status === "done" && !opts.force && !humanTask) {
      const existing = repoos.getTask(id);
      if (existing && existing.status !== "done" && existing.branch) {
        const { root } = boardRoot();
        const branchExists =
          spawnSync("git", ["show-ref", "--verify", "--quiet", `refs/heads/${existing.branch}`], {
            cwd: root,
            timeout: 4000,
          }).status === 0;
        const mainBranch = branchExists ? detectMainBranch(root) : null;
        const merged = mainBranch ? isAncestor(root, existing.branch, mainBranch) : null;
        if (merged === false) {
          console.error(
            c.red(`  Refusing to mark #${id} done — `) +
              c.dim(`branch "${existing.branch}" is not merged into ${mainBranch}.`),
          );
          console.error(
            c.dim(
              `  "repoos mv done" only flips the status flag; it never merges code. ` +
                `Use \`repoos done ${id}\` for the real close-out pipeline, or merge the branch into ${mainBranch} yourself first (see docs/close-out-pipeline.md), ` +
                `or pass --force-not-merged if you have already merged the code some other way.`,
            ),
          );
          process.exitCode = 1;
          return;
        }
      }
    }
    const closeNote =
      status === "done" && humanTask
        ? [`closed by ${process.env.USER ?? process.env.USERNAME ?? "RepoOS CLI"}`, note?.trim()]
            .filter(Boolean)
            .join(": ")
        : note;
    const t = repoos.updateStatus(id, status as Status, closeNote);
    console.log(
      "  " + c.green("moved ") + c.dim("#" + t.id) + " → " + statusColor(t.status)(t.status),
    );
    if (note && note.trim()) {
      console.log("  " + c.dim("note: ") + note.trim());
    }
  } catch (e) {
    console.error(c.red("  " + (e as Error).message));
    process.exitCode = 1;
  }
}

/**
 * `repoos note <id> "<text>"` — append a short, free-form note to a task's
 * activity log, so a PM/reviewer can send guidance back to the developer (or
 * record any free-form note) without rewriting the task body. The note is
 * recorded as its own activity entry and surfaces wherever the task's
 * history is shown. Board-rooted, not cwd-rooted (#0202) — see cmdMv.
 */
export function cmdNote(args: string[]): void {
  const [id, ...text] = args;
  const usage = '  Usage: repoos note <id> "<text>"';
  const note = text.join(" ").trim();
  if (!id || !note) {
    console.error(c.red(usage));
    process.exitCode = 1;
    return;
  }
  const repoos = boardRepoOS();
  try {
    const t = repoos.addNote(id, note);
    console.log("  " + c.green("note added ") + c.dim("#" + t.id));
    console.log("  " + c.dim("note: ") + note);
  } catch (e) {
    console.error(c.red("  " + (e as Error).message));
    process.exitCode = 1;
  }
}

export const UPDATE_FLAGS: Record<string, keyof TaskPatch> = {
  title: "title",
  area: "area",
  story: "story",
  "depends-on": "dependsOn",
  priority: "priority",
  type: "type",
  body: "body",
  branch: "branch",
  "assigned-to": "assignedTo",
  "human-step-override": "humanStepOverride",
  "needs-input": "needsInput",
  "needs-merge": "needsMerge",
  hold: "hold",
  paths: "paths",
  questions: "questions",
  section: "section",
  // #0684: per-task agent overrides, the same fields `PATCH /api/tasks/:id`
  // applies. Without these the only way to pin an engineer/model to a task was
  // a raw API call — and sending them to `/start` or `/message` was silently
  // ignored. An empty string clears the override back to the role default
  // (patchTaskFile treats a blank as null).
  agent: "agentOverride",
  cli: "cliOverride",
  model: "modelOverride",
  "pm-agent": "pmAgentOverride",
  "pm-cli": "pmCliOverride",
  "pm-model": "pmModelOverride",
  "review-agent": "reviewAgentOverride",
  "review-cli": "reviewCliOverride",
  "review-model": "reviewModelOverride",
};

/** Section headings a full `--body` replace must not silently drop (#0613). */
const SPEC_SECTION_NAMES = new Set([
  "Problem",
  "Desired UX",
  "Acceptance criteria",
  "Notes for AI",
]);

function branchFixtureValidatorForTask(
  task: Task,
  root: string,
): ((id: string) => boolean) | undefined {
  const worktreeDir = task.branch ? worktreePathForBranch(root, task.branch) : null;
  return readBranchFixtureValidator((path: string) => {
    try {
      return existsSync(path) ? readFileSync(path, "utf8") : null;
    } catch {
      return null;
    }
  }, worktreeDir);
}

/** Validate declarations before a CLI write can turn them into a blind `/` shot. */
function shotsError(
  body: string,
  fixtureValidator?: (id: string) => boolean,
  preview?: Parameters<typeof validateDeclaredShotTargets>[1],
  shot?: Parameters<typeof validateDeclaredShotTargets>[2],
): string | null {
  const parsed = parseShotPlan(body, fixtureValidator ? { fixtureValidator } : undefined);
  // #0866: a `state` fixture / app route on a target that cannot render it is
  // rejected when it is declared, not after a wrong-screen capture.
  const errors = [...parsed.errors, ...validateDeclaredShotTargets(parsed.shots, preview, shot)];
  return errors.length
    ? `Invalid ## Shots: ${errors.join("; ")}. Use --shots '<JSON list>' to format it automatically.`
    : null;
}

/**
 * Reject `--caption` flags that cannot pair with `--screenshot` by position (#0763,
 * #0899): a caption with no image is a mistake; more captions than images is too.
 */
function screenshotFlagError(screenshots: string[], captions: string[]): string | null {
  if (captions.length === 0) return null;
  if (screenshots.length === 0) return "--caption requires --screenshot";
  if (captions.length > screenshots.length) {
    return `--caption: ${captions.length} caption(s) but only ${screenshots.length} --screenshot image(s)`;
  }
  return null;
}

/** Accept raw JSON and write the exact fenced format the capture parser reads. */
function shotsSectionContent(
  raw: string,
  preview: ReturnType<typeof loadConfig>["preview"],
  shot?: ReturnType<typeof loadConfig>["shot"],
  task?: Task,
  root?: string,
): string {
  const body = `## Shots\n\n\`\`\`json\n${raw}\n\`\`\``;
  let fixtureValidator: ((id: string) => boolean) | undefined;
  if (task && root) {
    const worktreeDir = task.branch ? worktreePathForBranch(root, task.branch) : null;
    fixtureValidator = readBranchFixtureValidator((path: string) => {
      try {
        return existsSync(path) ? readFileSync(path, "utf8") : null;
      } catch {
        return null;
      }
    }, worktreeDir);
  }
  const parsed = parseShotPlan(body, fixtureValidator ? { fixtureValidator } : undefined);
  if (parsed.errors.length) {
    throw new Error(`Invalid --shots JSON: ${parsed.errors.join("; ")}`);
  }
  if (parsed.shots.length === 0) {
    return declaredShotsSectionContent([]);
  }
  const targetErrors = validateDeclaredShotTargets(parsed.shots, preview, shot);
  if (targetErrors.length) {
    throw new Error(`Invalid --shots target: ${targetErrors.join("; ")}`);
  }
  return declaredShotsSectionContent(parsed.shots);
}

/**
 * `repoos update <id> [--title ...] [--area ...] [--story ...] [--priority ...]
 *   [--type ...] [--body ... | --body -] [--branch ...] [--assigned-to ai|human]
 *   [--needs-input true|false] [--questions "Question one\nQuestion two"] [--depends-on ids]
 *   [--hold true|false] [--paths src/a.ts,src/b.ts]
 *   [--shots '<JSON list>' | --section "<heading>" --section-body ... | --force]`
 *
 * Writes directly via patchTaskFile (same path the server's PATCH route uses),
 * so it works with no HTTP round-trip and no session auth — this is the path
 * agents/scripts should use to edit task metadata instead of hitting the API.
 * `--body -` reads the new body from stdin, for large/multiline bodies.
 * `--shots '<JSON list>'` validates and formats `## Shots` without clobbering
 * the rest of the body. A full `--body` that drops spec headings (Problem /
 * Desired UX / Acceptance criteria / Notes for AI) is refused unless `--force`
 * is passed.
 */
export async function cmdUpdate(args: string[]): Promise<void> {
  const [id, ...rest] = args;
  const usage = UPDATE_USAGE;
  if (!id) {
    console.error(c.red(usage));
    process.exitCode = 1;
    return;
  }

  const patch: TaskPatch = {};
  let pendingSectionHeading: string | null = null;
  let pendingSectionContent: string | undefined;
  let pendingShots: string | undefined;
  const screenshots: string[] = [];
  const captions: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (!a.startsWith("--")) {
      console.error(c.red(`  Unexpected argument: ${a}\n${usage}`));
      process.exitCode = 1;
      return;
    }
    const key = a.slice(2);
    if (key === "clear-questions") {
      patch.questions = null;
      continue;
    }
    if (key === "force") {
      patch.force = true;
      continue;
    }
    // #0763 / #0899: repeatable — every image attaches; captions pair by position.
    if (key === "screenshot") {
      const raw = rest[++i];
      if (raw === undefined) {
        console.error(c.red("  Missing value for --screenshot"));
        process.exitCode = 1;
        return;
      }
      screenshots.push(raw);
      continue;
    }
    if (key === "caption") {
      const raw = rest[++i];
      if (raw === undefined) {
        console.error(c.red(`  Missing value for --caption\n${usage}`));
        process.exitCode = 1;
        return;
      }
      captions.push(raw);
      continue;
    }
    if (key === "section") {
      if (pendingSectionHeading !== null) {
        console.error(c.red("  --section takes a heading; repeat --section for a different one"));
        process.exitCode = 1;
        return;
      }
      const raw = rest[++i];
      if (raw === undefined) {
        console.error(c.red("  Missing value for --section"));
        process.exitCode = 1;
        return;
      }
      pendingSectionHeading = raw;
      continue;
    }
    if (key === "section-body") {
      const raw = rest[i + 1];
      if (raw !== undefined && !raw.startsWith("--")) {
        pendingSectionContent = raw === "-" ? readFileSync(0, "utf8") : raw;
        i++;
      } else {
        pendingSectionContent = readFileSync(0, "utf8");
      }
      continue;
    }
    if (key === "shots") {
      const raw = rest[++i];
      if (raw === undefined || pendingShots !== undefined) {
        console.error(c.red(`  Missing or repeated --shots value\n${usage}`));
        process.exitCode = 1;
        return;
      }
      pendingShots = raw === "-" ? readFileSync(0, "utf8") : raw;
      continue;
    }
    const field = UPDATE_FLAGS[key];
    if (!field) {
      console.error(c.red(`  Unknown flag --${key}\n${usage}`));
      process.exitCode = 1;
      return;
    }
    const raw = rest[++i];
    if (raw === undefined) {
      console.error(c.red(`  Missing value for --${key}`));
      process.exitCode = 1;
      return;
    }
    if (field === "needsInput" || field === "needsMerge") {
      if (raw !== "true" && raw !== "false") {
        console.error(
          c.red(
            `  --${field === "needsInput" ? "needs-input" : "needs-merge"} must be true or false`,
          ),
        );
        process.exitCode = 1;
        return;
      }
      if (field === "needsInput") patch.needsInput = raw === "true";
      else patch.needsMerge = raw === "true";
    } else if (field === "hold") {
      if (raw !== "true" && raw !== "false") {
        console.error(c.red("  --hold must be true or false"));
        process.exitCode = 1;
        return;
      }
      patch.hold = raw === "true";
    } else if (field === "paths") {
      patch.paths = parseListFlag(raw);
    } else if (field === "questions") {
      patch.questions = parseQuestions(raw);
    } else if (field === "dependsOn") {
      patch.dependsOn = parseListFlag(raw);
    } else {
      const value = field === "body" && raw === "-" ? readFileSync(0, "utf8") : raw;
      (patch[field] as string) = value;
    }
  }

  if (pendingSectionHeading === null && pendingSectionContent !== undefined) {
    console.error(c.red('  --section-body requires --section "<heading>"'));
    process.exitCode = 1;
    return;
  }

  if (pendingShots !== undefined && (pendingSectionHeading !== null || patch.body !== undefined)) {
    console.error(c.red("  --shots cannot be combined with --section or --body"));
    process.exitCode = 1;
    return;
  }

  if (pendingSectionHeading !== null) {
    if (patch.body !== undefined) {
      console.error(
        c.red(
          '  --section and --body are mutually exclusive; use --section "<heading>" --section-body "..."',
        ),
      );
      process.exitCode = 1;
      return;
    }
    patch.section = { heading: pendingSectionHeading, content: pendingSectionContent ?? "" };
  }

  if (
    Object.keys(patch).length === 0 &&
    pendingShots === undefined &&
    screenshots.length === 0 &&
    captions.length === 0
  ) {
    console.error(c.red("  No fields given.\n" + usage));
    process.exitCode = 1;
    return;
  }

  const captionError = screenshotFlagError(screenshots, captions);
  if (captionError) {
    console.error(c.red(`  ${captionError}`));
    process.exitCode = 1;
    return;
  }
  // #0763: validate every --screenshot up front. A missing, oversize, or
  // unsupported image is reported before the metadata patch is written, so a
  // bad flag never leaves a half-applied update.
  if (screenshots.length > 0) {
    const read = readScreenshotFiles(screenshots);
    if ("error" in read) {
      console.error(c.red(`  ${read.error}`));
      process.exitCode = 1;
      return;
    }
  }

  // Board-rooted, not cwd-rooted (#0202) — see cmdMv for why.
  const repoos = boardRepoOS();
  const task = repoos.getTask(id);
  if (!task) {
    console.error(c.red(`  Task #${id} not found.`));
    process.exitCode = 1;
    return;
  }
  // #0815: `--human-step-override "<reason>"` clears a `needs-human-step`
  // keyword match on purpose. Record the reason in the activity log and drop
  // the flag — but never clobber a different `needs_input` reason.
  if (patch.humanStepOverride !== undefined) {
    const reason = (patch.humanStepOverride ?? "").trim();
    if (reason) {
      if (patch.needsInput === true) {
        console.error(c.red("  --human-step-override cannot be combined with --needs-input true"));
        process.exitCode = 1;
        return;
      }
      if (task.needsInput && task.needsInputReason === "needs-human-step") {
        // Keep the human blocked if agent questions remain; only drop our reason.
        const hasQuestions = (task.questions?.length ?? 0) > 0;
        patch.needsInput = hasQuestions;
        patch.needsInputReason = null;
        patch.needsInputDetail = null;
      }
      patch.humanStepOverride = reason;
      patch.humanStepOverrideKey = needsHumanStepFingerprint(task.body);
      patch.humanStepOverrideBy = resolveCliCreator() ?? "cli";
      patch.note = `human-step override: ${reason}`;
    } else {
      patch.humanStepOverride = null;
      patch.note = "human-step override cleared";
    }
  }
  const fixtureValidator = branchFixtureValidatorForTask(task, repoos.config.root);
  if (
    patch.section &&
    normalizeSectionHeading(patch.section.heading).toLowerCase() === "## shots"
  ) {
    const error = shotsError(
      `## Shots\n\n${patch.section.content}`,
      fixtureValidator,
      repoos.config.preview,
      repoos.config.shot,
    );
    if (error) {
      console.error(c.red(`  ${error}`));
      process.exitCode = 1;
      return;
    }
  }
  if (patch.body !== undefined) {
    const error = shotsError(
      patch.body,
      fixtureValidator,
      repoos.config.preview,
      repoos.config.shot,
    );
    if (error) {
      console.error(c.red(`  ${error}`));
      process.exitCode = 1;
      return;
    }
  }
  if (pendingShots !== undefined) {
    try {
      patch.section = {
        heading: "Shots",
        content: shotsSectionContent(
          pendingShots,
          repoos.config.preview,
          repoos.config.shot,
          task,
          repoos.config.root,
        ),
      };
    } catch (error) {
      console.error(c.red(`  ${(error as Error).message}`));
      process.exitCode = 1;
      return;
    }
  }
  try {
    let updated = patchTaskFile(repoos.config, task.absPath, patch);
    // Keep direct CLI edits in lockstep with PATCH /api/tasks/:id: changing a
    // task body, section, or assignee can raise or clear the spec-owned
    // needs_input flag. Without this pass the UI and CLI leave different task
    // states for the same edit.
    if (patch.body !== undefined || patch.section !== undefined || patch.assignedTo !== undefined) {
      const flagged = await flagTaskSpecFlagsIfNeededAsync(repoos.config, updated);
      if (flagged) updated = flagged;
    }
    console.log("  " + c.green("updated ") + c.dim("#" + updated.id) + "  " + updated.title);
    if (updated.needsInput) {
      console.log(
        "  " +
          c.yellow("needs input ") +
          c.dim(updated.needsInputDetail || updated.needsInputReason || "waiting for a person"),
      );
    }
    const guideWarning = humanTaskGuideWarning(updated.assignee, updated.body);
    if (guideWarning) console.log("  " + c.yellow("warning: ") + c.dim(guideWarning));
  } catch (e) {
    console.error(c.red("  " + (e as Error).message));
    process.exitCode = 1;
  }
  // Attach after the metadata patch: numbering continues from whatever images
  // the task already has, and the URLs are printed so the caller can paste them.
  if (screenshots.length > 0) {
    const attached = attachScreenshots(repoos.config, task, screenshots, captions);
    if ("error" in attached) {
      console.error(c.red(`  failed to attach screenshot: ${attached.error}`));
      process.exitCode = 1;
    } else {
      console.log("  " + c.green("attached ") + c.dim(attached.metas.length + " screenshot(s)"));
      for (const meta of attached.metas) console.log("    " + c.cyan(meta.url));
    }
  }
}

/**
 * Accepted flags for `repoos new`, derived from the shared help map so the
 * parse surface and `--help` can never disagree (#0699).
 */
export const NEW_FLAGS = new Set(Object.keys(NEW_FLAG_HELP));

/** Comma-split, trimmed, non-empty list — shared by `--paths` and `--depends-on`. */
function parseListFlag(raw: string): string[] {
  return raw
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
}

function parseQuestions(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.every((q): q is string => typeof q === "string")) {
      return parsed.map((q) => q.trim()).filter(Boolean);
    }
  } catch {
    // Newline-delimited questions are the convenient CLI form.
  }
  return raw
    .split(/\r?\n|\\n/)
    .map((q) => q.trim())
    .filter(Boolean);
}

/**
 * Resolve `repoos new`'s assignee from `--assigned-to` / `--ai` / `--human`
 * (#0815). Returns `{ value: undefined }` when none was given (the configured
 * default applies), or `{ error }` for a conflicting or unknown selection.
 */
function resolveNewAssignee(flags: Record<string, string | boolean>): {
  value?: string;
  error?: string;
} {
  const selectors = [
    flags.ai ? "--ai" : null,
    flags.human ? "--human" : null,
    typeof flags["assigned-to"] === "string" ? "--assigned-to" : null,
  ].filter((s): s is string => s !== null);
  if (selectors.length > 1) {
    return { error: `Use only one of --ai, --human, --assigned-to (got ${selectors.join(", ")})` };
  }
  let raw: string | undefined;
  if (flags.human) raw = "human";
  else if (flags.ai) raw = "ai";
  else if (typeof flags["assigned-to"] === "string") raw = flags["assigned-to"];
  if (raw === undefined) return {};
  const value = raw.trim().toLowerCase();
  if (value !== "ai" && value !== "human") {
    return { error: `--assigned-to must be one of: ai, human (got "${raw}")` };
  }
  return { value };
}

/**
 * `repoos new <title> [--ai] [--needs-input true] [--questions "..."]
 *   [--depends-on ids] [--hold true|false] [--paths a,b] [...]`
 *
 * Accepted flags and their help are the `NEW_FLAG_HELP` map; see `--help`.
 */
export async function cmdNew(args: string[]): Promise<void> {
  const usage = NEW_USAGE;
  const flags: Record<string, string | boolean> = {};
  const screenshots: string[] = [];
  const captions: string[] = [];
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!a.startsWith("--")) {
      positional.push(a);
      continue;
    }
    const key = a.slice(2);
    if (!NEW_FLAGS.has(key)) {
      console.error(c.red(`  Unknown flag --${key}\n${usage}`));
      process.exitCode = 1;
      return;
    }
    if (key === "ai" || key === "human") {
      flags[key] = true;
      continue;
    }
    const raw = args[++i];
    if (raw === undefined) {
      console.error(c.red(`  Missing value for --${key}\n${usage}`));
      process.exitCode = 1;
      return;
    }
    if (key === "hold" && raw !== "true" && raw !== "false") {
      console.error(c.red("  --hold must be true or false"));
      process.exitCode = 1;
      return;
    }
    // #0763 / #0899: repeatable — collect every image and caption by position.
    if (key === "screenshot") {
      screenshots.push(raw);
      continue;
    }
    if (key === "caption") {
      captions.push(raw);
      continue;
    }
    flags[key] = (key === "body" || key === "shots") && raw === "-" ? readFileSync(0, "utf8") : raw;
  }
  const title = positional.join(" ").trim();
  if (!title) {
    console.error(c.red(usage));
    process.exitCode = 1;
    return;
  }
  // #0815: `--assigned-to ai|human` plus the `--ai` / `--human` shorthands.
  // Validate before creating anything so a bad selector never leaves a task.
  const assigneeChoice = resolveNewAssignee(flags);
  if (assigneeChoice.error) {
    console.error(c.red(`  ${assigneeChoice.error}`));
    process.exitCode = 1;
    return;
  }
  const humanStepOverride =
    typeof flags["human-step-override"] === "string"
      ? flags["human-step-override"].trim() || undefined
      : undefined;
  let body = (flags.body as string) || "";
  // #0763: validate --caption/--screenshot BEFORE creating anything, so a bad
  // flag or a missing/oversize/unsupported image never leaves a half-made task.
  const captionError = screenshotFlagError(screenshots, captions);
  if (captionError) {
    console.error(c.red(`  ${captionError}`));
    process.exitCode = 1;
    return;
  }
  if (screenshots.length > 0) {
    const read = readScreenshotFiles(screenshots);
    if ("error" in read) {
      console.error(c.red(`  ${read.error}`));
      process.exitCode = 1;
      return;
    }
  }
  const repoos = boardRepoOS();
  try {
    const error = shotsError(body, undefined, repoos.config.preview, repoos.config.shot);
    if (error) throw new Error(error);
    if (typeof flags.shots === "string") {
      if (/(?:^|\n)##\s*Shots\b/i.test(body)) {
        throw new Error("--shots cannot be combined with an existing ## Shots section in --body");
      }
      body = replaceSection(
        body,
        "Shots",
        shotsSectionContent(flags.shots, repoos.config.preview, repoos.config.shot),
      );
    }
  } catch (error) {
    console.error(c.red(`  ${(error as Error).message}`));
    process.exitCode = 1;
    return;
  }
  // Board-rooted, not cwd-rooted (#0202) — see cmdMv for why. Otherwise a
  // task created from inside a worktree lands in that worktree's own work/
  // dir and is invisible to the real board entirely.
  let t: Task;
  try {
    t = repoos.createTask({
      title,
      createdBy: resolveCliCreator(repoos.config.root),
      type: (flags.type as string) || undefined,
      area: (flags.area as string) || undefined,
      story: (flags.story as string) || undefined,
      dependsOn:
        typeof flags["depends-on"] === "string" ? parseListFlag(flags["depends-on"]) : undefined,
      priority: (flags.priority as string) || undefined,
      assignedTo: assigneeChoice.value,
      humanStepOverride,
      body: body || undefined,
      needsInput: flags["needs-input"] === "true",
      hold: flags.hold === undefined ? undefined : flags.hold === "true",
      paths: typeof flags.paths === "string" ? parseListFlag(flags.paths) : undefined,
      questions: flags.questions ? parseQuestions(flags.questions as string) : undefined,
    });
  } catch (error) {
    console.error(c.red(`  ${(error as Error).message}`));
    process.exitCode = 1;
    return;
  }
  console.log(
    "  " + c.green("created ") + c.dim("#" + t.id) + "  " + t.title + c.dim("  → " + t.path),
  );
  const guideWarning = humanTaskGuideWarning(t.assignee, t.body);
  if (guideWarning) console.log("  " + c.yellow("warning: ") + c.dim(guideWarning));
  // #0763: store the supplied images under work/.attachments/<id>/ (gitignored)
  // and extend ## Screenshots before the task file is committed. A storage
  // failure is reported loudly — never silent — and the task minus images stays.
  if (screenshots.length > 0) {
    const attached = attachScreenshots(repoos.config, t, screenshots, captions);
    if ("error" in attached) {
      console.error(c.red(`  failed to attach screenshot: ${attached.error}`));
      process.exitCode = 1;
    } else {
      const refreshed = repoos.getTask(t.id);
      if (refreshed) t = refreshed;
      console.log("  " + c.green("attached ") + c.dim(attached.metas.length + " screenshot(s)"));
      for (const meta of attached.metas) console.log("    " + c.cyan(meta.url));
    }
  }
  // #0668: `repoos new` writes the task directly (no server in the loop), so it
  // assesses the stub itself. The boot sweep is the backstop for tasks created
  // while the server was down or by another client.
  // Awaited BEFORE the first commit (#0909 review): with `humanStepCheck` on the
  // model path is async, and a fire-and-forget assessment can land after the
  // commit, leaving `needs_input` only on disk until a later patch or the boot sweep.
  const flagged = await flagTaskSpecFlagsIfNeededAsync(repoos.config, t);
  if (flagged) {
    console.log(
      "  " +
        c.yellow("needs input ") +
        c.dim("task body is underspecified — ") +
        flagged.needsInputDetail,
    );
  }
  const res = repoos.commitNewFile(t.absPath, `docs(${t.id}): add task ${t.title}`);
  if (res.ok) {
    console.log("  " + c.green("committed ") + c.dim(res.hash ?? ""));
  } else {
    console.log("  " + c.yellow("warning: ") + c.dim("file left uncommitted — ") + res.reason);
  }
}

export const SPLIT_USAGE = "  Usage: repoos split <id>";

/** `repoos split <id>` — move `[human]` acceptance criteria to a held human task (#0909). */
export async function cmdSplit(args: string[]): Promise<void> {
  const id = args[0]?.trim();
  if (!id || args.length > 1) {
    console.error(c.red(SPLIT_USAGE));
    process.exitCode = 1;
    return;
  }
  const repoos = boardRepoOS();
  const task = repoos.getTask(id);
  if (!task) {
    console.error(c.red(`  Task #${id} not found.`));
    process.exitCode = 1;
    return;
  }
  try {
    const actor = resolveCliCreator() ?? "cli";
    const result = await splitHumanStepTask(repoos.config, task, actor);
    console.log(
      "  " +
        c.green("split ") +
        c.dim(`#${result.source.id} — human steps → `) +
        c.cyan(`#${result.humanTask.id}`),
    );
    const guideWarning = humanTaskGuideWarning(result.humanTask.assignee, result.humanTask.body);
    if (guideWarning) console.log("  " + c.yellow("warning: ") + c.dim(guideWarning));
  } catch (err) {
    const message = err instanceof HumanStepSplitError ? err.message : (err as Error).message;
    console.error(c.red(`  ${message}`));
    process.exitCode = 1;
  }
}

export const RM_USAGE = "  Usage: repoos rm <id> --yes";

/** `repoos rm <id> --yes` — delete a task file (same path as DELETE /api/tasks/:id). */
export async function cmdRm(args: string[]): Promise<void> {
  let id: string | undefined;
  let confirmed = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--yes" || a === "-y") confirmed = true;
    else if (!a.startsWith("--") && !id) id = a;
    else {
      console.error(c.red(`  Unknown argument: ${a}\n${RM_USAGE}`));
      process.exitCode = 1;
      return;
    }
  }
  if (!id) {
    console.error(c.red(RM_USAGE));
    process.exitCode = 1;
    return;
  }
  if (!confirmed) {
    console.error(
      c.red("  Refusing to delete without --yes.") +
        c.dim(" This removes the task file from the repo (same as the UI Delete button)."),
    );
    process.exitCode = 1;
    return;
  }
  const repoos = boardRepoOS();
  const task = repoos.getTask(id);
  if (!task) {
    console.error(c.red(`  Task #${id} not found.`));
    process.exitCode = 1;
    return;
  }
  try {
    await deleteTaskFile(repoos.config, task.absPath);
    removeTaskAttachments(
      repoos.config,
      task.id,
      repoos
        .getTasks()
        .filter((candidate) => candidate.id !== task.id)
        .map((candidate) => candidate.body),
      repoos
        .getTasks()
        .filter((candidate) => candidate.id !== task.id)
        .map((candidate) => candidate.id),
    );
    console.log("  " + c.green("deleted ") + c.dim("#" + task.id) + "  " + task.title);
  } catch (err) {
    if (err instanceof PathGuardError || err instanceof WriteError) {
      console.error(c.red(`  ${err.message}`));
    } else {
      console.error(c.red(`  ${(err as Error).message}`));
    }
    process.exitCode = 1;
  }
}

/** `repoos index [--json]` — rebuild cache; optionally print machine-readable JSON. */
export function cmdIndex(args: string[]): void {
  const repoos = boardRepoOS();
  const idx = repoos.reindex();
  if (args.includes("--json")) {
    console.log(JSON.stringify(idx, null, 2));
    return;
  }
  console.log(
    "  " +
      c.green("indexed ") +
      idx.taskCount +
      c.dim(" tasks  ·  cache → " + repoos.config.cacheDir + "/index.json"),
  );
  const parts = STATUSES.map((s) => statusColor(s)(s) + c.dim(" " + idx.counts[s]));
  console.log("  " + parts.join(c.dim("  ·  ")));
}
