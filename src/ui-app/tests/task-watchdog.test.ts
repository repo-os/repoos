/**
 * Watchdog tests (#0180): an active task whose agent process is dead or
 * stalled — killed mid-turn, exited without a handoff, or never started — is
 * surfaced: the reason is recorded in the Activity log and the task leaves the
 * silent `active` state (to `review` when its worktree holds work, else back
 * to `ready`). Guards: never fires while the server is mid-reload, never
 * disturbs a deliberately paused task, and surfaces a task at most once.
 *
 * The E2E tests drive a real AgentRunner against a fake `opencode` binary on a
 * fixture PATH, reproducing the #0172 "agent went silent and never handed
 * off" shape and the "killed mid-turn" shape (#0154/#0155 signal bugs).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
  existsSync,
  readdirSync,
  utimesSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { AgentRunner, HANDOFF_READY_SIGNAL } from "../../server/agents";
import { LiveIndex } from "../../server/live-index";
import { isDiagnosableReason } from "../../server/debug-tldr";
import {
  TaskWatchdog,
  isStuckActiveTask,
  isStuckReviewTask,
  repeatedEngineerBlocker,
  hasRecentWorktreeActivity,
  suggestNextStep,
  classifyDeadAgentReason,
  autoTransitionTarget,
  handoffSinceLastCommit,
} from "../../server/task-watchdog";
import { parseTask } from "../../core/task";
import {
  localCheckLockRoot,
  playwrightLockRoot,
  localFallbackSerializeLockRoot,
} from "../../core/cross-process-slots";
import { HANDOFF_DEADLINE_MS } from "../../server/handoff";
import { beginHandoffStatus, readHandoffStatus } from "../../server/handoff-status";
import {
  writeQueueMarker,
  readQueueMarkers,
  type LocalQueueKind,
} from "../../core/local-queue-marker";
import { worktreePathForBranch } from "../../core/git";
import { createRepoOS } from "../../core/repoos";
import {
  ENGINEER_STALL_RESUME_LOG_KEY,
  serializeEngineerStallResumeLog,
} from "../../core/engineer-crash-recovery";
import type { Agent, RepoOSConfig, Task } from "../../core/types";
import type { ReviewReport } from "../../server/review";
import { waitFor } from "./helpers";

/** Fake `opencode`: records its argv, prints a line, exits (clean or not). */
const FAKE_OPENCODE = `#!/usr/bin/env node
const fs = require("fs");
fs.appendFileSync(process.env.REPOOS_WATCHDOG_LOG, JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }) + "\\n");
process.stdout.write("fake agent output\\n");
const sleepMs = Number(process.env.REPOOS_WATCHDOG_SLEEP_MS || 0);
if (sleepMs > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, sleepMs);
if (process.env.REPOOS_WATCHDOG_HANDOFF === "1") process.stdout.write("${HANDOFF_READY_SIGNAL}\\n");
if (process.env.REPOOS_WATCHDOG_FAIL === "1") process.exit(1);
`;

interface Fx {
  root: string;
  bin: string;
  log: string;
  taskPath: string;
  config: RepoOSConfig;
  clean: () => void;
}

/** An `active` task file whose only Activity entry is the status transition. */
function taskMd(transitionAgeMs: number): string {
  const ts = new Date(Date.now() - transitionAgeMs).toISOString();
  return `---
id: "0001"
title: "Stuck task"
type: feature
status: active
priority: p2
area: server
assigned_to: ai
branch: feat/x
---
## Problem
Stuck.

## Activity

- ${ts} · status inbox→active
`;
}

/** Like taskMd, but with a real (recent) work entry after the transition. */
function taskMdWithFreshActivity(transitionAgeMs: number, freshAgeMs: number): string {
  const transition = new Date(Date.now() - transitionAgeMs).toISOString();
  const fresh = new Date(Date.now() - freshAgeMs).toISOString();
  return `---
id: "0001"
title: "Fresh task"
type: feature
status: active
priority: p2
area: server
assigned_to: ai
branch: feat/x
---
## Problem
Working.

## Activity

- ${transition} · status inbox→active
- ${fresh} · some real work happened
`;
}

/** A `review` task whose only Activity entry is the transition INTO review. */
function reviewTaskMd(transitionAgeMs: number): string {
  const ts = new Date(Date.now() - transitionAgeMs).toISOString();
  return `---
id: "0001"
title: "Review-stuck task"
type: feature
status: review
priority: p2
area: server
assigned_to: ai
branch: feat/x
---
## Problem
Needs review.

## Activity

- ${ts} · status active→review
`;
}

/** Minimal fake `ReviewManager` surface the watchdog depends on (#0286). */
function makeFakeReviews(opts: { report?: ReviewReport | null; isRunning?: boolean } = {}) {
  const runs: { task: Task; at: number }[] = [];
  return {
    reviews: {
      isRunning: () => opts.isRunning ?? false,
      read: () => opts.report ?? null,
      run: async (task: Task) => {
        runs.push({ task, at: Date.now() });
        return { ok: true };
      },
    },
    runs,
  };
}

/** Fixture whose task file is a `review` task (overwrites makeFx's active one). */
function makeReviewFx(transitionAgeMs: number): Fx {
  const fx = makeFx(transitionAgeMs);
  writeFileSync(fx.taskPath, reviewTaskMd(transitionAgeMs));
  return fx;
}

interface GitFxOptions {
  /** Create the task's branch worktree with a committed change (→ review). */
  committedWork?: boolean;
}

function git(root: string, args: string[]): void {
  execFileSync("git", args, { cwd: root, stdio: "ignore" });
}

/**
 * Recursively set every file and directory under `dir` to `when`. A worktree
 * checks out the whole tree at HEAD, so "committedWork" fixtures nest files
 * (e.g. the repo's own work/ dir) below the top level — a shallow backdate of
 * just readdirSync(dir)'s top-level entries leaves those nested files with
 * their real, fresh checkout-time mtime, which silently defeats a test that's
 * trying to simulate a genuinely stale worktree.
 */
function backdateTree(dir: string, when: Date): void {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === ".git") continue;
    const full = join(dir, e.name);
    if (e.isDirectory()) backdateTree(full, when);
    utimesSync(full, when, when);
  }
}

/** Fixture without git: no worktree/platform for the task's branch exists. */
function makeFx(transitionAgeMs: number): Fx {
  const root = mkdtempSync(join(tmpdir(), "repoos-watchdog-"));
  const bin = join(root, "bin");
  mkdirSync(bin, { recursive: true });
  mkdirSync(join(root, "work"), { recursive: true });
  writeFileSync(join(bin, "opencode"), FAKE_OPENCODE, { mode: 0o755 });
  const taskPath = join(root, "work", "0001-stuck.md");
  writeFileSync(taskPath, taskMd(transitionAgeMs));
  const repoos = createRepoOS(root);
  // These tests measure watchdog behaviour, not the host's memory/load. With
  // the guard on (the default) a loaded runner queues `start()` for `pressure`
  // and the turn never reaches the exit the watchdog is waiting on (#0891).
  repoos.config.pressureGuard = { enabled: false };
  return {
    root,
    bin,
    log: join(root, "spawns.log"),
    taskPath,
    config: repoos.config,
    clean: () => rmSync(root, { recursive: true, force: true }),
  };
}

/** Fixture inside a real git repo, optionally with a task worktree of work. */
function makeGitFx(transitionAgeMs: number, opts: GitFxOptions = {}): Fx {
  const fx = makeFx(transitionAgeMs);
  git(fx.root, ["init", "-q"]);
  git(fx.root, ["config", "user.email", "t@example.com"]);
  git(fx.root, ["config", "user.name", "Test"]);
  git(fx.root, ["add", "work/0001-stuck.md"]);
  git(fx.root, ["commit", "-q", "-m", "init"]);
  const wtDir = join(dirname(fx.root), `${basename(fx.root)}-worktrees`, "feat", "x");
  if (opts.committedWork) {
    git(fx.root, ["worktree", "add", "-q", "-b", "feat/x", wtDir, "HEAD"]);
    writeFileSync(join(wtDir, "src.ts"), "export const worked = true;\n");
    git(wtDir, ["add", "src.ts"]);
    git(wtDir, ["commit", "-q", "-m", "feat: work done"]);
  }
  const prevClean = fx.clean;
  fx.clean = () => {
    prevClean();
    rmSync(join(dirname(fx.root), `${basename(fx.root)}-worktrees`), {
      recursive: true,
      force: true,
    });
  };
  return fx;
}

function parseTaskAt(fx: Fx): Task {
  return parseTask({
    content: readFileSync(fx.taskPath, "utf8"),
    absPath: fx.taskPath,
    root: fx.config.root,
    defaultStatus: fx.config.defaultStatus,
    defaultAssignee: fx.config.defaultAssignee,
  });
}

function spawns(fx: Fx): Array<{ args: string[]; cwd: string }> {
  if (!existsSync(fx.log)) return [];
  const text = readFileSync(fx.log, "utf8").trim();
  if (!text) return [];
  return text.split("\n").map((line) => JSON.parse(line) as { args: string[]; cwd: string });
}

const engineer: Agent = { name: "engineer", cli: "opencode", model: "default", enabled: true };

describe("stuck detection", () => {
  it("recognizes the same explicit blocker in two consecutive engineer exits", () => {
    const entry =
      "engineer turn ended without a handoff: reason: exited with code 0 · last assistant: blocked on the RepoOS gate bug · stderr: (empty)";
    expect(repeatedEngineerBlocker(`${entry}\n${entry}`)).toBe("blocked on the RepoOS gate bug");
    expect(
      repeatedEngineerBlocker(
        `${entry}\n${entry.replace("RepoOS gate bug", "missing credentials")}`,
      ),
    ).toBeNull();
    expect(
      repeatedEngineerBlocker(
        `${entry}\nengineer turn ended without a handoff: last assistant: finished work · stderr: (empty)`,
      ),
    ).toBeNull();
  });
  it("scopes blocker reports to the current active episode and tolerates wording changes", () => {
    const old =
      "- 2026-12-22T10:00:00Z · status ready→active\nengineer turn ended without a handoff: last assistant: blocked by old blocker details here · stderr: (empty)\nengineer turn ended without a handoff: last assistant: blocked by old blocker details here · stderr: (empty)";
    const fresh =
      "- 2026-12-22T11:00:00Z · status review→active\nengineer turn ended without a handoff: last assistant: the secret scan rejects the same deterministic credential pattern · stderr: (empty)\nengineer turn ended without a handoff: last assistant: secret scanning rejects that deterministic credential pattern again · stderr: (empty)";
    expect(repeatedEngineerBlocker(`${old}\n${fresh}`)).toContain("secret scanning");
    expect(
      repeatedEngineerBlocker(`${old}\n${fresh.split("\n").slice(0, 2).join("\n")}`),
    ).toBeNull();
  });
  it("requires blocker language and starts a new pair after needs_input was surfaced", () => {
    const ordinary =
      "engineer turn ended without a handoff: last assistant: checks still running on host one · stderr: (empty)";
    expect(repeatedEngineerBlocker(`${ordinary}\n${ordinary}`)).toBeNull();
    const surfaced =
      "- 2026-12-22T10:00:00Z · status ready→active\n" +
      "engineer turn ended without a handoff: last assistant: blocked by secret scan in RepoOS · stderr: (empty)\n" +
      "engineer turn ended without a handoff: last assistant: blocked by secret scan in RepoOS · stderr: (empty)\n" +
      "- 2026-12-22T10:01:00Z · needs_input\n";
    expect(repeatedEngineerBlocker(surfaced)).toBeNull();
    expect(
      repeatedEngineerBlocker(
        `${surfaced}engineer turn ended without a handoff: last assistant: blocked by secret scan in RepoOS · stderr: (empty)\n` +
          "engineer turn ended without a handoff: last assistant: blocked by secret scan in RepoOS · stderr: (empty)",
      ),
    ).toBe("blocked by secret scan in RepoOS");
  });
  it("starts over once the flag was dismissed, however it was raised", () => {
    const report =
      "- 2026-12-22T10:00:00Z · engineer turn ended without a handoff: last assistant: blocked by secret scan in RepoOS · stderr: (empty)";
    for (const marker of [
      "watchdog: escalated to needs_input · reason",
      "needs_input (repeated-engineer-blocker) dismissed by human",
    ]) {
      const body = `${report}\n${report}\n- 2026-12-22T10:01:00Z · ${marker}\n`;
      expect(repeatedEngineerBlocker(body)).toBeNull();
    }
  });
  it("matches reworded reports that name the same blocker", () => {
    const report = (text: string) =>
      `engineer turn ended without a handoff: last assistant: ${text} · stderr: (empty)`;
    const first = report(
      "I'm blocked, and I'm not handing off. The merge-gate secret scan fails closed. **Blocker:** the secret scan fails closed on `src/ui-app/tests/stale.test.ts`. That file was added",
    );
    const second = report(
      "Still blocked, with nothing changed since my last five reports, so the gate would fail again. **Blocker:** the secret scan fails closed on `src/ui-app/tests/stale.test.ts`, a file added",
    );
    expect(repeatedEngineerBlocker(`${first}\n${second}`)).toContain("secret scan");
  });
  it("flags an active task with no activity past its transition for the threshold", () => {
    const now = Date.now();
    expect(isStuckActiveTask(taskMd(600_000), 5 * 60_000, now)).toBe(true);
    // Sub-threshold staleness is not yet "stuck".
    expect(isStuckActiveTask(taskMd(10_000), 60_000, now)).toBe(false);
  });

  it("does not flag a task with recent activity after its transition", () => {
    const now = Date.now();
    // 10 minutes since the transition, but a real work entry 30s ago.
    expect(isStuckActiveTask(taskMdWithFreshActivity(600_000, 30_000), 5 * 60_000, now)).toBe(
      false,
    );
  });

  it("does not flag a task with no status→active transition in its Activity log", () => {
    const now = Date.now();
    const body = taskMd(60_000).replace(
      /\n- .*?status inbox→active\n?/,
      "\n- 2020-01-01T00:00:00Z · created\n",
    );
    expect(isStuckActiveTask(body, 5 * 60_000, now)).toBe(false);
  });

  it("flags a review task with no activity past its transition for the threshold (#0286)", () => {
    const now = Date.now();
    expect(isStuckReviewTask(reviewTaskMd(600_000), 5 * 60_000, now)).toBe(true);
    // Sub-threshold staleness is not yet "stuck".
    expect(isStuckReviewTask(reviewTaskMd(10_000), 60_000, now)).toBe(false);
  });

  it("does not flag a review task with no status→review transition in its Activity log", () => {
    const now = Date.now();
    // An activity entry that is NOT a status→review transition must not count.
    const body = reviewTaskMd(600_000).replace(
      /\n- .*?status active→review\n?/,
      "\n- 2020-01-01T00:00:00Z · created\n",
    );
    expect(isStuckReviewTask(body, 5 * 60_000, now)).toBe(false);
  });

  it("does not flag a review task with recent activity after its transition", () => {
    const now = Date.now();
    const transition = new Date(Date.now() - 600_000).toISOString();
    const fresh = new Date(Date.now() - 30_000).toISOString();
    const body = `---\nid: "0001"\nstatus: review\n---\n## Activity\n\n- ${transition} · status active→review\n- ${fresh} · some real review work happened\n`;
    expect(isStuckReviewTask(body, 5 * 60_000, now)).toBe(false);
  });
});

describe("hasRecentWorktreeActivity (#0203)", () => {
  it("is true when a worktree file was modified within the staleness window", async () => {
    const fx = makeGitFx(600_000, { committedWork: true });
    try {
      // Uncommitted, freshly-written — the exact shape of a live agent
      // mid-edit, no commit yet.
      writeFileSync(
        join(dirname(fx.root), `${basename(fx.root)}-worktrees`, "feat", "x", "live.txt"),
        "editing now\n",
      );
      expect(await hasRecentWorktreeActivity(fx.root, "feat/x", 5 * 60_000, Date.now())).toBe(true);
    } finally {
      fx.clean();
    }
  });

  it("is false once nothing in the worktree has changed within the window", async () => {
    const fx = makeGitFx(600_000, { committedWork: true });
    try {
      const now = Date.now();
      // committedWork's file was written well before "now" in wall-clock
      // terms, but to make the boundary deterministic, use a threshold of 0.
      expect(await hasRecentWorktreeActivity(fx.root, "feat/x", 0, now)).toBe(false);
    } finally {
      fx.clean();
    }
  });

  it("is false when the task has no branch, or the branch has no worktree", async () => {
    const fx = makeGitFx(600_000);
    try {
      expect(await hasRecentWorktreeActivity(fx.root, undefined, 5 * 60_000, Date.now())).toBe(
        false,
      );
      expect(await hasRecentWorktreeActivity(fx.root, "feat/x", 5 * 60_000, Date.now())).toBe(
        false,
      );
    } finally {
      fx.clean();
    }
  });

  it("ignores node_modules and .git so a scan never pays for their size", async () => {
    const fx = makeGitFx(600_000, { committedWork: true });
    try {
      const wt = join(dirname(fx.root), `${basename(fx.root)}-worktrees`, "feat", "x");
      const nm = join(wt, "node_modules", "pkg");
      mkdirSync(nm, { recursive: true });
      writeFileSync(join(nm, "index.js"), "module.exports = {};\n");
      expect(await hasRecentWorktreeActivity(fx.root, "feat/x", 0, Date.now())).toBe(false);
    } finally {
      fx.clean();
    }
  });
});

describe("classifyDeadAgentReason", () => {
  it("classifies a task with no session at all as never-started", () => {
    const fx = makeFx(1000);
    const task = parseTaskAt(fx);
    const runner = { output: () => null } as unknown as AgentRunner;
    const cl = classifyDeadAgentReason(task, runner);
    expect(cl.kind).toBe("never-started");
    expect(cl.reason).toContain("never started");
    fx.clean();
  });

  it("classifies a persisted interrupted-turn as crashed", () => {
    const fx = makeFx(1000);
    writeFileSync(
      fx.taskPath,
      readFileSync(fx.taskPath, "utf8") +
        `- ${new Date().toISOString()} · handoff failed · agent turn was interrupted\n`,
    );
    const task = parseTaskAt(fx);
    const runner = { output: () => ({}) } as unknown as AgentRunner;
    const cl = classifyDeadAgentReason(task, runner);
    expect(cl.kind).toBe("crashed");
    expect(cl.reason).toContain("crashed or was interrupted");
    expect(cl.reason).toContain("agent turn was interrupted");
    fx.clean();
  });

  it("classifies a session that ran and ended without a handoff as exited", () => {
    const fx = makeFx(1000);
    const task = parseTaskAt(fx);
    const runner = {
      output: () => ({ lines: [], pending: "", bytes: 0 }),
    } as unknown as AgentRunner;
    const cl = classifyDeadAgentReason(task, runner);
    expect(cl.kind).toBe("exited-without-handoff");
    expect(cl.reason).toContain("exited without emitting the handoff signal");
    fx.clean();
  });
});

describe("queued-message recovery wiring (#1015)", () => {
  it("offers an active task with a queued message to the runner", async () => {
    const fx = makeFx(600_000);
    const id = parseTaskAt(fx).id;
    const index = new LiveIndex(fx.config);
    index.refreshAll();
    const recovered: string[] = [];
    const runner = {
      hasQueuedMessages: (taskId: string) => taskId === id,
      recoverSilentEngineerWithQueuedMessage: async (taskId: string) => {
        recovered.push(taskId);
        return true;
      },
    } as unknown as AgentRunner;
    try {
      const watchdog = new TaskWatchdog(fx.config, index, runner, 600_000);
      await (
        watchdog as unknown as { recoverSilentEngineerQueues(): Promise<void> }
      ).recoverSilentEngineerQueues();
      expect(recovered).toEqual([id]);
    } finally {
      fx.clean();
    }
  });

  it("does not offer a task with no queued message", async () => {
    const fx = makeFx(600_000);
    const index = new LiveIndex(fx.config);
    index.refreshAll();
    const recovered: string[] = [];
    const runner = {
      hasQueuedMessages: () => false,
      recoverSilentEngineerWithQueuedMessage: async (taskId: string) => {
        recovered.push(taskId);
        return true;
      },
    } as unknown as AgentRunner;
    try {
      const watchdog = new TaskWatchdog(fx.config, index, runner, 600_000);
      await (
        watchdog as unknown as { recoverSilentEngineerQueues(): Promise<void> }
      ).recoverSilentEngineerQueues();
      expect(recovered).toEqual([]);
    } finally {
      fx.clean();
    }
  });

  it.each([
    ["held", (body: string) => body.replace("assigned_to: ai", "assigned_to: ai\ntags: [hold]")],
    ["human-assigned", (body: string) => body.replace("assigned_to: ai", "assigned_to: human")],
  ])("does not offer a %s task for queued-message recovery", async (_label, updateTask) => {
    const fx = makeFx(600_000);
    writeFileSync(fx.taskPath, updateTask(taskMd(600_000)));
    const index = new LiveIndex(fx.config);
    index.refreshAll();
    const id = parseTaskAt(fx).id;
    const recovered: string[] = [];
    const runner = {
      hasQueuedMessages: () => true,
      recoverSilentEngineerWithQueuedMessage: async (taskId: string) => {
        recovered.push(taskId);
        return true;
      },
    } as unknown as AgentRunner;
    try {
      const watchdog = new TaskWatchdog(fx.config, index, runner, 600_000);
      await (
        watchdog as unknown as { recoverSilentEngineerQueues(): Promise<void> }
      ).recoverSilentEngineerQueues();
      expect(recovered).toEqual([]);
    } finally {
      fx.clean();
    }
  });
});

describe("autoTransitionTarget", () => {
  it("returns ready for a task with no branch", async () => {
    const fx = makeFx(1000);
    const task = { ...parseTaskAt(fx), branch: "" };
    expect(await autoTransitionTarget(fx.config, task)).toBe("ready");
    fx.clean();
  });

  it("returns ready when the branch has no worktree holding work", async () => {
    const fx = makeGitFx(1000);
    expect(await autoTransitionTarget(fx.config, parseTaskAt(fx))).toBe("ready");
    fx.clean();
  });

  it("returns review when the branch worktree holds committed work (#0172 never-commit shape)", async () => {
    const fx = makeGitFx(1000, { committedWork: true });
    expect(await autoTransitionTarget(fx.config, parseTaskAt(fx))).toBe("review");
    fx.clean();
  });
});

describe("suggestNextStep", () => {
  it("matches known failure shapes and falls back to a generic note", () => {
    expect(suggestNextStep("agent turn was interrupted")).toMatch(/interrupted/);
    expect(suggestNextStep("stalled past the timeout")).toMatch(/DEFAULT_STALL_TIMEOUT_MS/);
    expect(suggestNextStep("an answer is waiting on your approval")).toMatch(/permission/);
    expect(suggestNextStep("handoff signal was not detected")).toContain(
      "::repoos-handoff-ready::",
    );
    expect(suggestNextStep("mystery failure")).toMatch(/resume the session manually/);
  });
});

describe("TaskWatchdog", () => {
  let runner: AgentRunner | null;
  let oldPath: string;

  afterEach(() => {
    runner?.dispose();
    runner = null;
    delete process.env.REPOOS_WATCHDOG_LOG;
    delete process.env.REPOOS_WATCHDOG_HANDOFF;
    delete process.env.REPOOS_WATCHDOG_FAIL;
    delete process.env.REPOOS_WATCHDOG_SLEEP_MS;
    if (oldPath !== undefined) process.env.PATH = oldPath;
  });

  it("does not surface an active task with a pending handoff on disk (#0501)", async () => {
    const fx = makeFx(10_000);
    mkdirSync(join(fx.root, ".repoos"), { recursive: true });
    writeFileSync(
      join(fx.root, ".repoos", "pending-handoffs.json"),
      JSON.stringify({
        requests: [{ taskId: "0001", runId: "r1", branch: "feat/x", workdir: fx.root }],
      }),
    );
    const index = new LiveIndex(fx.config);
    index.refreshAll();
    runner = new AgentRunner(fx.config, () => {});
    const watchdog = new TaskWatchdog(fx.config, index, runner, 1000);

    await watchdog.checkNow();

    const task = parseTaskAt(fx);
    expect(task.status).toBe("active");
    expect(task.needsInput).toBe(false);
    fx.clean();
  });

  it("never surfaces an archived active task, even when stale (#0657)", async () => {
    const fx = makeFx(10_000);
    // Mark the active task archived in-place: the same stale shape the test
    // above surfaces, but parked.
    writeFileSync(
      fx.taskPath,
      readFileSync(fx.taskPath, "utf8").replace(
        "branch: feat/x\n",
        "branch: feat/x\nis_archived: true\n",
      ),
    );
    const index = new LiveIndex(fx.config);
    index.refreshAll();
    runner = new AgentRunner(fx.config, () => {});
    const watchdog = new TaskWatchdog(fx.config, index, runner, 1000);

    await watchdog.checkNow();

    const task = parseTaskAt(fx);
    expect(task.status).toBe("active");
    expect(task.needsInput).toBe(false);
    expect(readFileSync(fx.taskPath, "utf8")).not.toContain("watchdog:");
    fx.clean();
  });

  it("never surfaces a held active task, even when stale (#0960)", async () => {
    const fx = makeFx(10_000);
    // A held active task: parked out of ALL automation, including the watchdog's
    // auto-resume. The same stale shape the test above surfaces, but inert.
    writeFileSync(
      fx.taskPath,
      readFileSync(fx.taskPath, "utf8").replace(
        "branch: feat/x\n",
        "branch: feat/x\nhold: true\nhold_reason: waiting on design\n",
      ),
    );
    const index = new LiveIndex(fx.config);
    index.refreshAll();
    runner = new AgentRunner(fx.config, () => {});
    const watchdog = new TaskWatchdog(fx.config, index, runner, 1000);

    await watchdog.checkNow();

    const task = parseTaskAt(fx);
    expect(task.status).toBe("active");
    expect(task.isHeld).toBe(true);
    expect(task.holdReason).toBe("waiting on design");
    expect(readFileSync(fx.taskPath, "utf8")).not.toContain("watchdog:");
    fx.clean();
  });

  it("surfaces an active task whose agent never started → ready, with the reason recorded (acceptance 2)", async () => {
    const fx = makeFx(10_000); // went active 10s ago, past the 1s threshold
    const index = new LiveIndex(fx.config);
    index.refreshAll();
    runner = new AgentRunner(fx.config, () => {});
    const watchdog = new TaskWatchdog(fx.config, index, runner, 1000);

    await watchdog.checkNow();

    const body = readFileSync(fx.taskPath, "utf8");
    const task = parseTaskAt(fx);
    expect(task.status).toBe("ready");
    expect(task.needsInput).toBe(false);
    expect(body).toContain("watchdog: auto-surfaced stuck task");
    expect(body).toContain("status active→ready");
    expect(body).toContain("agent never started");
    expect(spawns(fx)).toHaveLength(0); // never a forced re-spawn
    fx.clean();
  });

  it("re-surfaces a task that gets stuck a SECOND time, after an earlier surface + restart (#0271 follow-up, confirmed bug: task #0243)", async () => {
    const fx = makeFx(10_000);
    // Simulate a task that was already surfaced once, then restarted to
    // active again (by a human, or a fresh run) — and is now stuck a
    // second time. The OLD marker from the first, already-resolved session
    // must not permanently block the watchdog from ever catching this task
    // again; before the #0271 fix it did, silently, forever (#0243 sat
    // `active` for 4+ days this way).
    const firstTransition = new Date(Date.now() - 3_600_000).toISOString(); // 1h ago
    const surfaced = new Date(Date.now() - 3_500_000).toISOString();
    const secondTransition = new Date(Date.now() - 10_000).toISOString(); // 10s ago, past the 1s threshold
    const body = `---
id: "0001"
title: "Restarted after a prior surface"
type: feature
status: active
priority: p2
area: server
assigned_to: ai
branch: feat/x
---
## Problem
Stuck twice.

## Activity

- ${firstTransition} · status inbox→active
- ${surfaced} · watchdog: auto-surfaced stuck task · status active→ready · agent never started · next step: resume manually
- ${secondTransition} · status ready→active
`;
    writeFileSync(fx.taskPath, body);
    const index = new LiveIndex(fx.config);
    index.refreshAll();
    runner = new AgentRunner(fx.config, () => {});
    const watchdog = new TaskWatchdog(fx.config, index, runner, 1000);

    await watchdog.checkNow();

    const after = readFileSync(fx.taskPath, "utf8");
    const task = parseTaskAt(fx);
    expect(task.status).toBe("ready"); // surfaced AGAIN, not silently left active
    // Exactly one NEW surface marker after the second transition — the old
    // one from the first session is still there too (append-only log), so
    // this must count occurrences, not just presence.
    const surfaceCount = (after.match(/watchdog: auto-surfaced stuck task/g) ?? []).length;
    expect(surfaceCount).toBe(2);
    fx.clean();
  });

  it("surfaces a task whose agent was killed mid-turn → ready, showing why (acceptance 1)", async () => {
    const fx = makeFx(10_000);
    oldPath = process.env.PATH ?? "";
    process.env.PATH = `${fx.bin}:${oldPath}`;
    process.env.REPOOS_WATCHDOG_LOG = fx.log;
    process.env.REPOOS_WATCHDOG_HANDOFF = "1";
    process.env.REPOOS_WATCHDOG_FAIL = "1";
    try {
      const index = new LiveIndex(fx.config);
      index.refreshAll();
      runner = new AgentRunner(fx.config, () => {});
      const watchdog = new TaskWatchdog(fx.config, index, runner, 1000);

      // An agent starts, reaches the handoff boundary, then its process is
      // killed (exit 1) — the interrupted turn is persisted to the task log.
      const start = runner.start(parseTaskAt(fx), "feat/x", engineer, { cwd: fx.root });
      expect(start.ok).toBe(true);
      await waitFor(() => !runner!.isRunning("0001"), "crashed turn exits");
      await waitFor(() => {
        const body = readFileSync(fx.taskPath, "utf8");
        return /needs_input:\s*true/.test(body);
      }, "handoff exit escalated without server finalization");

      const body = readFileSync(fx.taskPath, "utf8");
      const task = parseTaskAt(fx);
      expect(task.status).toBe("active");
      expect(task.needsInput).toBe(true);
      expect(body).toContain("after requesting handoff");
      await watchdog.checkNow();
      expect(parseTaskAt(fx).needsInput).toBe(true);
      expect(spawns(fx)).toHaveLength(1); // the original turn only — no re-spawn
    } finally {
      fx.clean();
    }
  });

  it("on exited-without-handoff, auto-resumes the SAME session instead of immediately surfacing (#0271 follow-up)", async () => {
    const fx = makeGitFx(10_000, { committedWork: true });
    oldPath = process.env.PATH ?? "";
    process.env.PATH = `${fx.bin}:${oldPath}`;
    process.env.REPOOS_WATCHDOG_LOG = fx.log;
    try {
      const index = new LiveIndex(fx.config);
      index.refreshAll();
      runner = new AgentRunner(fx.config, () => {});
      const watchdog = new TaskWatchdog(fx.config, index, runner, 1000);

      // A session ran, did the work (committed in the worktree) and exited
      // without emitting the handoff signal — the #0172 shape.
      const start = runner.start(parseTaskAt(fx), "feat/x", engineer, { cwd: fx.root });
      expect(start.ok).toBe(true);
      await waitFor(() => !runner!.isRunning("0001"), "turn exits without handoff");
      await new Promise((r) => setTimeout(r, 1200));

      await watchdog.checkNow();

      // NOT surfaced yet — a retry was scheduled instead (task #0268 sat
      // surfaced-but-unresumed until a human noticed; this is what replaces
      // that).
      expect(parseTaskAt(fx).status).toBe("active");
      expect(readFileSync(fx.taskPath, "utf8")).not.toContain("watchdog: auto-surfaced");
      expect(spawns(fx)).toHaveLength(1); // retry hasn't fired yet (3s delay)

      // The scheduled retry fires ~3s later and resumes the SAME session —
      // a second spawn, and the retry count is persisted to the file.
      await waitFor(
        () => spawns(fx).length === 2,
        "automatic retry spawns a resumed session",
        6000,
      );
      expect(readFileSync(fx.taskPath, "utf8")).toContain("handoff_signal_retry_count: 1");
      expect(parseTaskAt(fx).status).toBe("active");
    } finally {
      fx.clean();
    }
  }, 15_000);

  it("after the legacy signal retries are exhausted, a clean exit is auto-resumed by the watchdog (#0888)", async () => {
    const fx = makeGitFx(10_000, { committedWork: true });
    oldPath = process.env.PATH ?? "";
    process.env.PATH = `${fx.bin}:${oldPath}`;
    process.env.REPOOS_WATCHDOG_LOG = fx.log;
    const launches: string[] = [];
    try {
      const index = new LiveIndex(fx.config);
      index.refreshAll();
      runner = new AgentRunner(fx.config, () => {});
      const watchdog = new TaskWatchdog(fx.config, index, runner, 1000, {
        launch: async (_deps, _task, instruction) => {
          launches.push(instruction);
          return { ok: true as const };
        },
      });

      // Original turn: exits without handoff.
      expect(runner.start(parseTaskAt(fx), "feat/x", engineer, { cwd: fx.root }).ok).toBe(true);
      await waitFor(() => !runner!.isRunning("0001"), "turn 1 exits without handoff");
      await new Promise((r) => setTimeout(r, 1200));
      await watchdog.checkNow(); // schedules legacy retry 1

      await waitFor(() => spawns(fx).length === 2, "retry 1 spawns", 6000);
      await waitFor(
        () => !runner!.isRunning("0001"),
        "turn 2 (retry 1) exits without handoff — same fake binary, same behavior",
      );
      await new Promise((r) => setTimeout(r, 1200));
      await watchdog.checkNow(); // schedules legacy retry 2 (cap: 2)

      await waitFor(() => spawns(fx).length === 3, "retry 2 spawns", 6000);
      expect(readFileSync(fx.taskPath, "utf8")).toContain("handoff_signal_retry_count: 2");
      await waitFor(() => !runner!.isRunning("0001"), "turn 3 (retry 2) exits without handoff");
      await new Promise((r) => setTimeout(r, 1200));
      // The legacy budget is spent; #0888's bounded resume takes over instead
      // of surfacing the task for a human.
      await watchdog.checkNow();
      await waitFor(() => launches.length === 1, "watchdog resumes the stalled clean exit");
      expect(launches[0]).toContain("ended cleanly without requesting a handoff");

      const body = readFileSync(fx.taskPath, "utf8");
      const task = parseTaskAt(fx);
      expect(task.status).toBe("active");
      expect(task.needsInput).toBe(false);
      expect(body).toContain(
        "watchdog: auto-resumed engineer after a clean exit without a handoff",
      );
      expect(body).toContain("engineer_stall_resume_log:");
      expect(spawns(fx)).toHaveLength(3); // the original turn + exactly 2 legacy retries
    } finally {
      fx.clean();
    }
  }, 30_000);

  it("never touches a task whose agent is legitimately paused", async () => {
    const fx = makeFx(10_000);
    const index = new LiveIndex(fx.config);
    index.refreshAll();
    runner = new AgentRunner(fx.config, () => {});
    const watchdog = new TaskWatchdog(fx.config, index, runner, 1000);

    runner.markPaused("0001"); // the human paused it; it stays active on purpose
    await watchdog.checkNow();

    const task = parseTaskAt(fx);
    expect(task.status).toBe("active");
    expect(readFileSync(fx.taskPath, "utf8")).not.toContain("watchdog:");
    expect(spawns(fx)).toHaveLength(0);
    fx.clean();
  });

  it("skips the whole scan while the server is mid-reload", async () => {
    const fx = makeFx(10_000);
    const index = new LiveIndex(fx.config);
    index.refreshAll();
    runner = new AgentRunner(fx.config, () => {});
    let canRun = false; // the reload manager reports a handover in flight
    const watchdog = new TaskWatchdog(fx.config, index, runner, 1000, { canRun: () => canRun });

    await watchdog.checkNow();
    expect(readFileSync(fx.taskPath, "utf8")).not.toContain("watchdog:");

    // Handover done — the next scan runs.
    canRun = true;
    await watchdog.checkNow();
    expect(readFileSync(fx.taskPath, "utf8")).toContain("watchdog: auto-surfaced stuck task");
    fx.clean();
  });

  it("surfaces a stuck task exactly once — never a transition loop", async () => {
    const fx = makeFx(10_000);
    const index = new LiveIndex(fx.config);
    index.refreshAll();
    runner = new AgentRunner(fx.config, () => {});
    const watchdog = new TaskWatchdog(fx.config, index, runner, 1000);

    await watchdog.checkNow();
    const body1 = readFileSync(fx.taskPath, "utf8");
    expect(body1.match(/watchdog: auto-surfaced stuck task/g)).toHaveLength(1);
    expect(parseTaskAt(fx).status).toBe("ready");

    await watchdog.checkNow();
    const body2 = readFileSync(fx.taskPath, "utf8");
    expect(body2.match(/watchdog: auto-surfaced stuck task/g)).toHaveLength(1);
    expect(parseTaskAt(fx).status).toBe("ready");
    fx.clean();
  });

  it("falls back to needsInput escalation when autoTransition is disabled (task stays active)", async () => {
    const fx = makeFx(10_000);
    const index = new LiveIndex(fx.config);
    index.refreshAll();
    runner = new AgentRunner(fx.config, () => {});
    const watchdog = new TaskWatchdog(fx.config, index, runner, 1000, { autoTransition: false });

    await watchdog.checkNow();

    const body = readFileSync(fx.taskPath, "utf8");
    const task = parseTaskAt(fx);
    expect(task.status).toBe("active");
    expect(task.needsInput).toBe(true);
    expect(body).toContain("watchdog: escalated to needs_input");
    expect(body).toContain("agent never started");
    expect(spawns(fx)).toHaveLength(0);
    fx.clean();
  });

  it("does not touch a task with a running agent or a fresh activity entry", async () => {
    const fx = makeFx(10_000);
    oldPath = process.env.PATH ?? "";
    process.env.PATH = `${fx.bin}:${oldPath}`;
    process.env.REPOOS_WATCHDOG_LOG = fx.log;
    try {
      const index = new LiveIndex(fx.config);
      index.refreshAll();
      runner = new AgentRunner(fx.config, () => {});
      const watchdog = new TaskWatchdog(fx.config, index, runner, 1000);

      // A running agent turn is never a "stuck" task — keep the fake agent
      // alive long enough that the scan provably sees it running.
      process.env.REPOOS_WATCHDOG_SLEEP_MS = "2000";
      runner.start(parseTaskAt(fx), "feat/x", engineer, { cwd: fx.root });
      await waitFor(() => spawns(fx).length === 1, "initial turn spawn logged");
      await watchdog.checkNow();
      expect(spawns(fx)).toHaveLength(1);
      delete process.env.REPOOS_WATCHDOG_SLEEP_MS;
      await waitFor(() => !runner!.isRunning("0001"), "turn exits");

      // Now that the process is gone, a FRESH activity entry keeps the task out
      // of watchdog range (agent did real work recently).
      const fresh = taskMdWithFreshActivity(600_000, 100);
      writeFileSync(fx.taskPath, fresh);
      index.applyFileChange(fx.taskPath);
      await watchdog.checkNow();
      expect(spawns(fx)).toHaveLength(1);
      expect(readFileSync(fx.taskPath, "utf8")).not.toContain("watchdog:");
    } finally {
      fx.clean();
    }
  });

  it("does not surface a task whose registry entry is gone but its worktree has fresh files (#0203)", async () => {
    // Reproduces the exact reported shape: an agent that "kept running... and
    // kept writing source files" got surfaced as dead anyway. `isRunning()`
    // is a plain in-memory Map — it reports false whenever the registry
    // doesn't know about the task, which is true after every server restart
    // (#0214) and is exactly what this test simulates: a fresh AgentRunner
    // with NO entry for this task, so `isRunning()` is unconditionally false,
    // while the worktree shows genuinely recent file activity.
    const fx = makeGitFx(600_000, { committedWork: true }); // Activity log is stale
    try {
      const wt = join(dirname(fx.root), `${basename(fx.root)}-worktrees`, "feat", "x");
      writeFileSync(join(wt, "still-editing.ts"), "export const inProgress = true;\n");

      const index = new LiveIndex(fx.config);
      index.refreshAll();
      runner = new AgentRunner(fx.config, () => {}); // empty registry — no entry for 0001
      // Staleness threshold must comfortably exceed the wall-clock cost of the
      // setup between the writeFileSync above and the mtime scan inside
      // checkNow() (LiveIndex build + a `git worktree list` subprocess). A tight
      // 1000ms window here made the test flaky on a loaded machine — the freshly
      // written file's mtime aged past the window before the scan read it, so
      // the worktree-freshness suppression looked broken when it was not. The
      // task's own activity log is 600_000ms stale, so isStuckActiveTask still
      // fires and the worktree-freshness path is still what this test exercises.
      const watchdog = new TaskWatchdog(fx.config, index, runner, 5 * 60_000);

      await watchdog.checkNow();

      expect(readFileSync(fx.taskPath, "utf8")).not.toContain("watchdog:");
      expect(parseTaskAt(fx).status).toBe("active"); // untouched
    } finally {
      fx.clean();
    }
  });

  it("still surfaces a genuinely dead task with a stale worktree and an empty registry", async () => {
    // With #0993, a long-idle active task with no engineer is restarted before the
    // old auto-surface-to-review path runs. Same stale worktree setup as before.
    const fx = makeGitFx(600_000, { committedWork: true });
    try {
      const wt =
        worktreePathForBranch(fx.root, "feat/x") ??
        join(dirname(fx.root), `${basename(fx.root)}-worktrees`, "feat", "x");
      backdateTree(wt, new Date(Date.now() - 600_000));

      const index = new LiveIndex(fx.config);
      index.refreshAll();
      runner = new AgentRunner(fx.config, () => {});
      const watchdog = new TaskWatchdog(fx.config, index, runner, 1000);

      await watchdog.checkNow();

      const body = readFileSync(fx.taskPath, "utf8");
      expect(body).toContain("watchdog: restarting engineer after 10m with no live process");
      expect(parseTaskAt(fx).status).toBe("active");
    } finally {
      fx.clean();
    }
  });

  it("auto-retries a dead reviewer once, leaving a trail, and stays in review (#0286)", async () => {
    const fx = makeReviewFx(10_000); // sat in review 10s past the 1s threshold
    const index = new LiveIndex(fx.config);
    index.refreshAll();
    runner = new AgentRunner(fx.config, () => {});
    const { reviews, runs } = makeFakeReviews(); // no report, nothing running
    const watchdog = new TaskWatchdog(fx.config, index, runner, 1000, { reviews });

    await watchdog.checkNow();

    // A fresh reviewer run was kicked off (the watchdog's recovery action) —
    // the same "Review again" the human would click — and an Activity trail was
    // left so the retry is visible and bounded.
    expect(runs).toHaveLength(1);
    expect(runs[0].task.id).toBe("0001");
    const body = readFileSync(fx.taskPath, "utf8");
    expect(body).toContain("watchdog: auto-retried dead reviewer session");
    // Engineer state is untouched: the task stays in `review`.
    expect(parseTaskAt(fx).status).toBe("review");
    fx.clean();
  });

  it("does not touch a review task whose reviewer is legitimately running (#0286)", async () => {
    const fx = makeReviewFx(10_000);
    const index = new LiveIndex(fx.config);
    index.refreshAll();
    runner = new AgentRunner(fx.config, () => {});
    const { reviews, runs } = makeFakeReviews({ isRunning: true });
    const watchdog = new TaskWatchdog(fx.config, index, runner, 1000, { reviews });

    await watchdog.checkNow();

    expect(runs).toHaveLength(0);
    expect(readFileSync(fx.taskPath, "utf8")).not.toContain("watchdog:");
    fx.clean();
  });

  it("does not touch a review task that already has a report for THIS round (its review completed) (#0286)", async () => {
    const fx = makeReviewFx(10_000);
    const index = new LiveIndex(fx.config);
    index.refreshAll();
    runner = new AgentRunner(fx.config, () => {});
    // A report written AFTER the current →review transition means this round's
    // review completed — not stuck, even a failed one already surfaces itself.
    const completedAt = new Date(Date.now() - 5_000).toISOString(); // post-transition (10s ago)
    const { reviews, runs } = makeFakeReviews({
      report: { id: "0001", at: completedAt, state: "ok", markdown: "# Verdict" } as ReviewReport,
    });
    const watchdog = new TaskWatchdog(fx.config, index, runner, 1000, { reviews });

    await watchdog.checkNow();

    expect(runs).toHaveLength(0);
    expect(readFileSync(fx.taskPath, "utf8")).not.toContain("watchdog:");
    fx.clean();
  });

  it("recovers a dead reviewer even when a STALE report from a PRIOR round exists (#0286 round 2)", async () => {
    // The report file is never cleared between review rounds (#0110 resets only
    // the conversation, not the report). So a task that re-entered `review`
    // after an earlier completed round will still read back that old report —
    // it must NOT be taken as evidence this round's review completed, or the
    // watchdog could never recover a second dead reviewer for the same task.
    const fx = makeReviewFx(10_000);
    // The stale report's `at` precedes the current →review transition.
    const staleAt = new Date(Date.now() - 3_600_000).toISOString();
    const { reviews, runs } = makeFakeReviews({
      report: { id: "0001", at: staleAt, state: "ok", markdown: "# Old verdict" } as ReviewReport,
    });
    const index = new LiveIndex(fx.config);
    index.refreshAll();
    runner = new AgentRunner(fx.config, () => {});
    const watchdog = new TaskWatchdog(fx.config, index, runner, 1000, { reviews });

    await watchdog.checkNow();

    // A stale report is ignored — the current dead reviewer is retried once.
    expect(runs).toHaveLength(1);
    expect(readFileSync(fx.taskPath, "utf8")).toContain(
      "watchdog: auto-retried dead reviewer session",
    );
    fx.clean();
  });

  it("escalates to needsInput after the single auto-retry is exhausted with no recovery (#0286)", async () => {
    // The review episode already shows one watchdog auto-retry (from an earlier
    // scan) and the reviewer is still dead — no report. A second stuck episode
    // must not retry forever: escalate to the human, tracked in the log.
    const fx = makeReviewFx(10_000);
    const retried = new Date(Date.now() - 60_000).toISOString();
    writeFileSync(
      fx.taskPath,
      reviewTaskMd(10_000).replace(
        /\n- .*?status active→review\n?/,
        `\n- ${retried} · status active→review\n- ${retried} · watchdog: auto-retried dead reviewer session · starting a fresh review\n`,
      ),
    );
    const index = new LiveIndex(fx.config);
    index.refreshAll();
    runner = new AgentRunner(fx.config, () => {});
    const { reviews, runs } = makeFakeReviews(); // still no report
    const watchdog = new TaskWatchdog(fx.config, index, runner, 1000, { reviews });

    await watchdog.checkNow();

    expect(runs).toHaveLength(0); // no further retry — bounded at one
    const task = parseTaskAt(fx);
    expect(task.status).toBe("review");
    expect(task.needsInput).toBe(true);
    expect(readFileSync(fx.taskPath, "utf8")).toContain("watchdog: escalated to needs_input");

    // A second scan stays silent — the escalation is stable, not a transition loop.
    await watchdog.checkNow();
    expect(runs).toHaveLength(0);
    expect(parseTaskAt(fx).needsInput).toBe(true);
    fx.clean();
  });

  it("hands the escalation to the failure tl;dr trigger (#0570)", async () => {
    // Same shape as the escalation test above: a review task whose reviewer
    // died with the one auto-retry already spent. The watchdog's hook is how
    // the tl;dr pass is scheduled off watchdog escalations — a wiring gap here
    // would leave `watchdog-stuck` / `check-failed-after-retries` failures
    // without a tl;dr while every other gate still passes green.
    const fx = makeReviewFx(10_000);
    const retried = new Date(Date.now() - 60_000).toISOString();
    writeFileSync(
      fx.taskPath,
      reviewTaskMd(10_000).replace(
        /\n- .*?status active→review\n?/,
        `\n- ${retried} · status active→review\n- ${retried} · watchdog: auto-retried dead reviewer session · starting a fresh review\n`,
      ),
    );
    const index = new LiveIndex(fx.config);
    index.refreshAll();
    runner = new AgentRunner(fx.config, () => {});
    const { reviews } = makeFakeReviews(); // still no report
    const fires: { id: string; reason: string }[] = [];
    const watchdog = new TaskWatchdog(fx.config, index, runner, 1000, {
      reviews,
      onDiagnosableFailure: (id, reason) => fires.push({ id, reason }),
    });

    await watchdog.checkNow();

    const task = parseTaskAt(fx);
    expect(task.needsInput).toBe(true);
    expect(fires).toEqual([{ id: task.id, reason: task.needsInputReason }]);
    // The reason handed over is one the tl;dr pass can actually diagnose.
    expect(isDiagnosableReason(task.needsInputReason)).toBe(true);
    // A stable escalation must not schedule the pass twice.
    await watchdog.checkNow();
    expect(fires).toHaveLength(1);
    fx.clean();
  });

  it("leaves a review task alone when no review manager is wired (#0286)", async () => {
    const fx = makeReviewFx(10_000);
    const index = new LiveIndex(fx.config);
    index.refreshAll();
    runner = new AgentRunner(fx.config, () => {});
    const watchdog = new TaskWatchdog(fx.config, index, runner, 1000); // no `reviews`

    await watchdog.checkNow();

    expect(readFileSync(fx.taskPath, "utf8")).not.toContain("watchdog:");
    expect(parseTaskAt(fx).status).toBe("review");
    fx.clean();
  });

  it("resumes a clean exit without a handoff through the shared engineer launch (#0888)", async () => {
    const fx = makeFx(10_000);
    // A clean turn ended without a handoff 10s after the task went active.
    writeFileSync(
      fx.taskPath,
      readFileSync(fx.taskPath, "utf8") +
        `- ${new Date(Date.now() - 9000).toISOString()} · engineer turn ended without a handoff: the turn exited cleanly and did not request review\n`,
    );
    const index = new LiveIndex(fx.config);
    index.refreshAll();
    runner = new AgentRunner(fx.config, () => {});
    const launches: string[] = [];
    const watchdog = new TaskWatchdog(fx.config, index, runner, 1000, {
      launch: async (_deps, _task, instruction) => {
        launches.push(instruction);
        return { ok: true as const };
      },
    });

    await watchdog.checkNow();
    await waitFor(() => launches.length === 1, "watchdog resumes the clean exit");

    expect(launches[0]).toContain("ended cleanly without requesting a handoff");
    const body = readFileSync(fx.taskPath, "utf8");
    expect(body).toContain("watchdog: auto-resumed engineer after a clean exit without a handoff");
    expect(body).toContain("engineer_stall_resume_log:");
    expect(parseTaskAt(fx).status).toBe("active");
    expect(parseTaskAt(fx).needsInput).toBe(false);
    fx.clean();
  });

  it("always resumes a deferred handoff so the queued message is read (#0888)", async () => {
    const fx = makeFx(10_000);
    writeFileSync(
      fx.taskPath,
      readFileSync(fx.taskPath, "utf8") +
        `- ${new Date(Date.now() - 9000).toISOString()} · handoff_deferred: 2 queued message(s) must be read before review\n`,
    );
    const index = new LiveIndex(fx.config);
    index.refreshAll();
    runner = new AgentRunner(fx.config, () => {});
    const launches: string[] = [];
    const watchdog = new TaskWatchdog(fx.config, index, runner, 1000, {
      launch: async (_deps, _task, instruction) => {
        launches.push(instruction);
        return { ok: true as const };
      },
    });

    await watchdog.checkNow();
    await waitFor(() => launches.length === 1, "watchdog resumes the deferred handoff");

    expect(launches[0]).toContain("message(s) were still queued");
    expect(readFileSync(fx.taskPath, "utf8")).toContain(
      "watchdog: auto-resumed engineer to read a deferred handoff message",
    );
    fx.clean();
  });

  it("surfaces needs_input after the clean-exit resume cap instead of looping (#0888)", async () => {
    // The resume log is episode-scoped: seed records INSIDE the current
    // `→active` episode (a 10-minute episode) so all three count toward the cap.
    const fx = makeFx(600_000);
    const now = Date.now();
    const seeded = serializeEngineerStallResumeLog([
      { at: new Date(now - 60_000).toISOString(), reason: "clean-exit-without-handoff" },
      { at: new Date(now - 120_000).toISOString(), reason: "clean-exit-without-handoff" },
      { at: new Date(now - 180_000).toISOString(), reason: "clean-exit-without-handoff" },
    ]);
    writeFileSync(
      fx.taskPath,
      readFileSync(fx.taskPath, "utf8")
        .replace(
          "branch: feat/x\n",
          `branch: feat/x\n${ENGINEER_STALL_RESUME_LOG_KEY}: '${seeded}'\n`,
        )
        .trimEnd() +
        `\n- ${new Date(now - 9000).toISOString()} · engineer turn ended without a handoff\n`,
    );
    const index = new LiveIndex(fx.config);
    index.refreshAll();
    runner = new AgentRunner(fx.config, () => {});
    let launched = 0;
    const watchdog = new TaskWatchdog(fx.config, index, runner, 1000, {
      launch: async () => {
        launched++;
        return { ok: true as const };
      },
    });

    await watchdog.checkNow();
    await waitFor(() => parseTaskAt(fx).needsInput, "watchdog surfaces at the resume cap");

    const task = parseTaskAt(fx);
    expect(task.status).toBe("active");
    expect(task.needsInputReason).toBe("watchdog-stuck");
    expect(launched).toBe(0);
    expect(readFileSync(fx.taskPath, "utf8")).toContain("watchdog: escalated to needs_input");
    fx.clean();
  });

  it("never resumes a human-assigned task, even with a clean-exit marker (#0888)", async () => {
    const fx = makeFx(10_000);
    writeFileSync(
      fx.taskPath,
      readFileSync(fx.taskPath, "utf8").replace("assigned_to: ai", "assigned_to: human").trimEnd() +
        `\n- ${new Date(Date.now() - 9000).toISOString()} · engineer turn ended without a handoff\n`,
    );
    const index = new LiveIndex(fx.config);
    index.refreshAll();
    runner = new AgentRunner(fx.config, () => {});
    const launches: string[] = [];
    const watchdog = new TaskWatchdog(fx.config, index, runner, 1000, {
      launch: async (_deps, _task, instruction) => {
        launches.push(instruction);
        return { ok: true as const };
      },
    });

    await watchdog.checkNow();

    expect(launches).toHaveLength(0);
    expect(readFileSync(fx.taskPath, "utf8")).not.toContain("watchdog: auto-resumed");
    fx.clean();
  });

  it("never resumes a task whose latest turn a person stopped (#0888)", async () => {
    const fx = makeFx(10_000);
    // A session exists, so the dead-session classifier alone would call this a
    // clean exit; the durable stop marker is what must veto the resume.
    writeFileSync(
      fx.taskPath,
      readFileSync(fx.taskPath, "utf8") +
        `- ${new Date(Date.now() - 12000).toISOString()} · engineer turn ended without a handoff\n` +
        `- ${new Date(Date.now() - 9000).toISOString()} · engineer stopped by request\n`,
    );
    const index = new LiveIndex(fx.config);
    index.refreshAll();
    const fakeRunner = {
      isRunning: () => false,
      releasePhantomForStart: () => false,
      isPaused: () => false,
      isHandoffInFlight: () => false,
      hasPendingHandoff: () => false,
      output: () => "a session exists",
      dispose: () => {},
    } as unknown as AgentRunner;
    const launches: string[] = [];
    const watchdog = new TaskWatchdog(fx.config, index, fakeRunner, 1000, {
      launch: async (_deps, _task, instruction) => {
        launches.push(instruction);
        return { ok: true as const };
      },
    });

    await watchdog.checkNow();

    expect(launches).toHaveLength(0);
    const body = readFileSync(fx.taskPath, "utf8");
    expect(body).not.toContain("watchdog: auto-resumed");
    expect(body).not.toContain("engineer_stall_resume_log:");
    fx.clean();
  });

  it("clears a phantom runner registry entry instead of treating it as a live turn (#0863/#0888)", async () => {
    const fx = makeFx(10_000);
    writeFileSync(
      fx.taskPath,
      readFileSync(fx.taskPath, "utf8") +
        `- ${new Date(Date.now() - 9000).toISOString()} · engineer turn ended without a handoff\n`,
    );
    const index = new LiveIndex(fx.config);
    index.refreshAll();
    let phantomCleared = 0;
    let running = true;
    const fakeRunner = {
      isRunning: () => running,
      releasePhantomForStart: () => {
        phantomCleared++;
        running = false;
        return true;
      },
      isPaused: () => false,
      isHandoffInFlight: () => false,
      hasPendingHandoff: () => false,
      output: () => null,
      dispose: () => {},
    } as unknown as AgentRunner;
    const launches: string[] = [];
    const watchdog = new TaskWatchdog(fx.config, index, fakeRunner, 1000, {
      launch: async (_deps, _task, instruction) => {
        launches.push(instruction);
        return { ok: true as const };
      },
    });

    await watchdog.checkNow();
    await waitFor(() => launches.length === 1, "phantom no longer masks the stall");

    expect(phantomCleared).toBe(1);
    expect(launches[0]).toContain("ended cleanly");
    fx.clean();
  });

  it("does not count a review from an earlier episode as a handoff since the last commit (#0888)", async () => {
    const fx = makeFx(10_000);
    // ready→active, then active→review, then bounced review→active. The only
    // review transition predates the CURRENT active episode, so it is not a
    // handoff of the work this episode is doing.
    writeFileSync(
      fx.taskPath,
      `---
id: "0001"
title: "Bounced review"
type: feature
status: active
priority: p2
area: server
assigned_to: ai
branch: feat/x
---
## Problem
Findings to address.

## Activity

- 2026-10-21T11:00:00Z · status ready→active
- 2026-10-21T11:10:00Z · status active→review
- 2026-10-21T11:20:00Z · status review→active
`,
    );
    expect(await handoffSinceLastCommit(fx.config, parseTaskAt(fx))).toBe(false);
    fx.clean();
  });
});

function taskMdWithIdenticalCheckFailures(
  transitionAgeMs: number,
  failureDetail: string,
  count: number,
  headSha: string,
): string {
  const ts = new Date(Date.now() - transitionAgeMs).toISOString();
  const failures = Array.from({ length: count }, (_, i) => {
    const lineTs = `2026-10-0${(i % 9) + 1}T12:00:0${i}Z`;
    return `- ${lineTs} · handoff failed · api handoff failed at check · ${failureDetail}`;
  }).join("\n");
  return `---
id: "0001"
title: "Stuck task"
type: feature
status: active
priority: p2
area: server
assigned_to: ai
branch: feat/x
last_handoff_failure_sha: ${headSha}
---
## Problem
Stuck.

## Activity

- ${ts} · status inbox→active
${failures}
`;
}

describe("identical handoff failure loop (#0693)", () => {
  it("parks after three identical check failures instead of surfacing to review", async () => {
    const fx = makeGitFx(600_000, { committedWork: true });
    const wtDir = join(dirname(fx.root), `${basename(fx.root)}-worktrees`, "feat", "x");
    const head = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: wtDir,
      encoding: "utf8",
    }).trim();
    writeFileSync(
      fx.taskPath,
      taskMdWithIdenticalCheckFailures(600_000, "Type error: StorageStatus", 3, head),
    );
    git(fx.root, ["add", fx.taskPath]);
    git(fx.root, ["commit", "-q", "-m", "task failures"]);
    const stale = new Date(Date.now() - 600_000);
    backdateTree(wtDir, stale);

    const index = new LiveIndex(fx.config);
    index.refreshAll();
    const runner = new AgentRunner(fx.config, () => {});
    const watchdog = new TaskWatchdog(fx.config, index, runner, 1000);
    await watchdog.checkNow();

    const body = readFileSync(fx.taskPath, "utf8");
    expect(body).not.toContain("watchdog: auto-surfaced stuck task");
    expect(body).toContain("parked after 3 identical handoff validation failures");
    expect(parseTaskAt(fx).needsInputReason).toBe("identical-handoff-failures");
    expect(parseTaskAt(fx).needsInputDetail).toBe("Type error: StorageStatus");
    fx.clean();
  });

  it("restarts a dead engineer once with the failure text before parking", async () => {
    const fx = makeGitFx(600_000, { committedWork: true });
    const wtDir = join(dirname(fx.root), `${basename(fx.root)}-worktrees`, "feat", "x");
    const head = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: wtDir,
      encoding: "utf8",
    }).trim();
    writeFileSync(
      fx.taskPath,
      taskMdWithIdenticalCheckFailures(600_000, "Type error: StorageStatus", 1, head),
    );
    const stale = new Date(Date.now() - 600_000);
    backdateTree(wtDir, stale);

    const prevPath = process.env.PATH ?? "";
    process.env.PATH = `${fx.bin}:${prevPath}`;
    process.env.REPOOS_WATCHDOG_LOG = fx.log;
    try {
      const index = new LiveIndex(fx.config);
      index.refreshAll();
      const runner = new AgentRunner(fx.config, () => {});
      const watchdog = new TaskWatchdog(fx.config, index, runner, 1000);
      await watchdog.checkNow();

      const body = readFileSync(fx.taskPath, "utf8");
      expect(body).toContain("restarted engineer after identical check failure");
      expect(body).not.toContain("watchdog: auto-surfaced stuck task");
      await waitFor(() => spawns(fx).length >= 1, "engineer restart spawns", 6000);
    } finally {
      delete process.env.REPOOS_WATCHDOG_LOG;
      process.env.PATH = prevPath;
      fx.clean();
    }
  }, 15_000);
});

describe("watchdog check-wait escalation (#0974)", () => {
  function marker(
    fx: Fx,
    kind: LocalQueueKind,
    sinceMsAgo: number,
    message = "waiting for a local check slot",
  ): void {
    writeQueueMarker(fx.root, fx.config.cacheDir ?? ".repoos", {
      taskId: "0001",
      kind,
      ahead: 0,
      position: 1,
      message,
      since: new Date(Date.now() - sinceMsAgo).toISOString(),
    });
  }

  it.each(["local-check", "playwright", "serialize", "pressure"] as const)(
    "keeps a 15-minute %s wait non-blocking behind a live holder",
    async (pool) => {
      const fx = makeFx(500);
      vi.stubEnv("REPOOS_LOCAL_CHECK_SLOT_HOME", fx.root);
      const kind = pool === "serialize" ? "local-check" : pool;
      marker(fx, kind, 15 * 60_000);
      const lockRoot =
        pool === "playwright"
          ? playwrightLockRoot(fx.root, ".repoos")
          : pool === "serialize"
            ? localFallbackSerializeLockRoot(fx.root, ".repoos")
            : localCheckLockRoot(fx.root, ".repoos");
      const slot = join(lockRoot, "0");
      mkdirSync(slot, { recursive: true });
      writeFileSync(join(slot, ".holder"), String(process.pid));
      writeFileSync(join(slot, ".meta.json"), "{}");
      if (pool === "serialize") {
        const [m] = readQueueMarkers(fx.root, ".repoos");
        writeQueueMarker(fx.root, ".repoos", { ...m, pool: "local-fallback-serialize" });
      }
      const index = new LiveIndex(fx.config);
      index.refreshAll();
      const runner = new AgentRunner(fx.config, () => {});
      try {
        await new TaskWatchdog(fx.config, index, runner, 1000).checkNow();
        expect(parseTaskAt(fx).needsInput).toBe(false);
        expect(readQueueMarkers(fx.root, ".repoos")).toHaveLength(1);
      } finally {
        runner.dispose();
        fx.clean();
        vi.unstubAllEnvs();
      }
    },
  );

  it.each(["dead", "stalled", "deadline"] as const)(
    "escalates an abnormal %s wait",
    async (reason) => {
      const fx = makeFx(500);
      vi.stubEnv("REPOOS_LOCAL_CHECK_SLOT_HOME", fx.root);
      marker(fx, "local-check", reason === "deadline" ? HANDOFF_DEADLINE_MS + 1000 : 15 * 60_000);
      const slot = join(localCheckLockRoot(fx.root, ".repoos"), "0");
      mkdirSync(slot, { recursive: true });
      writeFileSync(join(slot, ".holder"), String(reason === "dead" ? 2147483647 : process.pid));
      writeFileSync(join(slot, ".meta.json"), "{}");
      if (reason === "stalled") {
        const old = new Date(Date.now() - 31 * 60_000);
        utimesSync(slot, old, old);
      }
      const index = new LiveIndex(fx.config);
      index.refreshAll();
      const runner = new AgentRunner(fx.config, () => {});
      try {
        const watchdog = new TaskWatchdog(fx.config, index, runner, 1000);
        await watchdog.checkNow();
        expect(parseTaskAt(fx).needsInput).toBe(true);
        expect(parseTaskAt(fx).needsInputReason).toBe("check-wait");
        expect(parseTaskAt(fx).needsInputDetail).toContain(
          reason === "dead" ? "is dead" : reason === "stalled" ? "no progress" : "deadline",
        );
        const once = readFileSync(fx.taskPath, "utf8");
        await watchdog.checkNow();
        expect(readFileSync(fx.taskPath, "utf8")).toBe(once);
      } finally {
        runner.dispose();
        fx.clean();
        vi.unstubAllEnvs();
      }
    },
  );

  it("keeps a progressing holder non-blocking even when its monotonic heartbeat is small", async () => {
    // A heartbeat from a younger Bun process carries a small process-relative
    // monotonic value. The watchdog used to subtract it from its own uptime and
    // escalate a healthy, progressing holder as "no heartbeat" (#1032).
    const fx = makeFx(500);
    vi.stubEnv("REPOOS_LOCAL_CHECK_SLOT_HOME", fx.root);
    marker(fx, "local-check", 15 * 60_000);
    const slot = join(localCheckLockRoot(fx.root, ".repoos"), "0");
    mkdirSync(slot, { recursive: true });
    writeFileSync(join(slot, ".holder"), String(process.pid));
    writeFileSync(join(slot, ".meta.json"), "{}");
    const hrtime = vi.spyOn(process.hrtime, "bigint").mockReturnValue(6_000_000_000_000n);
    try {
      writeFileSync(
        join(slot, ".heartbeat.json"),
        JSON.stringify({ pid: process.pid + 1, wallMs: Date.now(), monotonicMs: 1 }),
      );
      const index = new LiveIndex(fx.config);
      index.refreshAll();
      const runner = new AgentRunner(fx.config, () => {});
      try {
        await new TaskWatchdog(fx.config, index, runner, 1000).checkNow();
        expect(parseTaskAt(fx).needsInput).toBe(false);
        expect(parseTaskAt(fx).needsInputReason).toBeUndefined();
        expect(readQueueMarkers(fx.root, ".repoos")).toHaveLength(1);
      } finally {
        runner.dispose();
      }
    } finally {
      hrtime.mockRestore();
      fx.clean();
      vi.unstubAllEnvs();
    }
  });

  it("clears a legacy check-wait flag while keeping a normal queue wait visible", async () => {
    const fx = makeFx(500);
    writeFileSync(
      fx.taskPath,
      readFileSync(fx.taskPath, "utf8").replace(
        "status: active",
        "status: active\nneeds_input: true\nneeds_input_reason: check-wait",
      ),
    );
    marker(fx, "pressure", 15 * 60_000);
    const index = new LiveIndex(fx.config);
    index.refreshAll();
    const runner = new AgentRunner(fx.config, () => {});
    try {
      await new TaskWatchdog(fx.config, index, runner, 1000).checkNow();
      expect(parseTaskAt(fx).needsInput).toBe(false);
      expect(readQueueMarkers(fx.root, ".repoos")).toHaveLength(1);
    } finally {
      runner.dispose();
      fx.clean();
    }
  });

  it("keeps unrelated human input requests while a check waits normally", async () => {
    const fx = makeFx(500);
    writeFileSync(
      fx.taskPath,
      readFileSync(fx.taskPath, "utf8").replace(
        "status: active",
        "status: active\nneeds_input: true\nneeds_input_reason: needs-human-step",
      ),
    );
    marker(fx, "pressure", 15 * 60_000);
    const index = new LiveIndex(fx.config);
    index.refreshAll();
    const runner = new AgentRunner(fx.config, () => {});
    try {
      await new TaskWatchdog(fx.config, index, runner, 1000).checkNow();
      expect(parseTaskAt(fx).needsInputReason).toBe("needs-human-step");
      expect(parseTaskAt(fx).needsInput).toBe(true);
    } finally {
      runner.dispose();
      fx.clean();
    }
  });

  it("does not escalate a wait under ten minutes", async () => {
    const fx = makeFx(500);
    // Hermetic slot root: without this the test reads ~/.repoos and can pick up
    // another process's holder, which is not what it is measuring.
    vi.stubEnv("REPOOS_LOCAL_CHECK_SLOT_HOME", fx.root);
    marker(fx, "local-check", 4 * 60_000);
    const index = new LiveIndex(fx.config);
    index.refreshAll();
    const runner = new AgentRunner(fx.config, () => {});
    const watchdog = new TaskWatchdog(fx.config, index, runner, 1000);

    await watchdog.checkNow();

    const task = parseTaskAt(fx);
    expect(task.needsInput).toBe(false);
    runner.dispose();
    fx.clean();
    vi.unstubAllEnvs();
  });

  it("clears the flag once the wait has ended and the check is running", async () => {
    const fx = makeFx(500);
    marker(fx, "pressure", HANDOFF_DEADLINE_MS + 1000);
    const index = new LiveIndex(fx.config);
    index.refreshAll();
    const runner = new AgentRunner(fx.config, () => {});
    const watchdog = new TaskWatchdog(fx.config, index, runner, 1000);

    await watchdog.checkNow();
    expect(parseTaskAt(fx).needsInput).toBe(true);

    // The gate acquired its slot: markers are gone. The escalation was
    // informational — it must clear itself, not linger for a human.
    rmSync(join(fx.root, fx.config.cacheDir ?? ".repoos", "queue-markers", "0001-pressure.json"));
    writeQueueMarker(fx.root, fx.config.cacheDir ?? ".repoos", {
      taskId: "9999",
      kind: "local-check",
      ahead: 0,
      position: 1,
      message: "another task's wait",
      since: new Date().toISOString(),
    });
    await watchdog.checkNow();

    const task = parseTaskAt(fx);
    expect(task.needsInput).toBe(false);
    expect(task.needsInputReason).toBeUndefined();
    expect(readQueueMarkers(fx.root, ".repoos").some((m) => m.taskId === "0001")).toBe(false);
    expect(readFileSync(fx.taskPath, "utf8")).toContain("watchdog: check wait ended");
    runner.dispose();
    fx.clean();
  });

  it("deletes a queue marker left by a dead process instead of flagging the task", async () => {
    // 2026-10-28: a 7-day-old pressure marker flagged done task #0001.
    const fx = makeFx(500);
    marker(fx, "pressure", 7 * 24 * 60 * 60_000, "memory compressor is holding 40% of RAM");
    const index = new LiveIndex(fx.config);
    index.refreshAll();
    const runner = new AgentRunner(fx.config, () => {});
    const watchdog = new TaskWatchdog(fx.config, index, runner, 1000);

    await watchdog.checkNow();

    expect(parseTaskAt(fx).needsInput).toBe(false);
    expect(
      existsSync(
        join(fx.root, fx.config.cacheDir ?? ".repoos", "queue-markers", "0001-pressure.json"),
      ),
    ).toBe(false);
    runner.dispose();
    fx.clean();
  });

  it("never flags a task that is not active or in review", async () => {
    const fx = makeFx(500);
    writeFileSync(
      fx.taskPath,
      readFileSync(fx.taskPath, "utf8").replace(/^status: \w+/m, "status: done"),
    );
    marker(fx, "local-check", 20 * 60_000);
    const index = new LiveIndex(fx.config);
    index.refreshAll();
    const runner = new AgentRunner(fx.config, () => {});
    const watchdog = new TaskWatchdog(fx.config, index, runner, 1000);

    await watchdog.checkNow();

    expect(parseTaskAt(fx).needsInput).toBe(false);
    runner.dispose();
    fx.clean();
  });

  it("leaves an already-flagged task alone", async () => {
    const fx = makeFx(500);
    marker(fx, "pressure", HANDOFF_DEADLINE_MS + 1000);
    const index = new LiveIndex(fx.config);
    index.refreshAll();
    const runner = new AgentRunner(fx.config, () => {});
    const watchdog = new TaskWatchdog(fx.config, index, runner, 1000);

    // First scan escalates; the flag carries needsInput so a later scan
    // (still waiting, note already present) must not duplicate the entry.
    await watchdog.checkNow();
    const bodyOnce = readFileSync(fx.taskPath, "utf8");
    await watchdog.checkNow();
    const bodyTwice = readFileSync(fx.taskPath, "utf8");
    expect(bodyTwice).toBe(bodyOnce);
    runner.dispose();
    fx.clean();
  });

  it("supersedes an orphan running handoff record on each scan (#1085)", async () => {
    const fx = makeFx(500);
    writeFileSync(
      fx.taskPath,
      readFileSync(fx.taskPath, "utf8").replace(/^status: active$/m, "status: review"),
    );
    const index = new LiveIndex(fx.config);
    index.refreshAll();
    const runner = new AgentRunner(fx.config, () => {});
    vi.spyOn(runner, "isHandoffInFlight").mockReturnValue(false);
    vi.spyOn(runner, "hasPendingHandoff").mockReturnValue(false);
    beginHandoffStatus(fx.config, "0001", { attemptKey: "orphan", step: "validate" });
    const watchdog = new TaskWatchdog(fx.config, index, runner, 1000);

    await watchdog.checkNow();

    expect(readHandoffStatus(fx.config, "0001").state).toBe("superseded");
    runner.dispose();
    fx.clean();
  });
});
