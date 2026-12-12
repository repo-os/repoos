/**
 * Publish-time dirty-main guard regression test (#0211).
 *
 * Even with the enqueue-time guard fixed, main can be dirtied between enqueue
 * and publish (validation runs minutes-long builds). The publish step must
 * re-check main and surface an actionable failure instead of merging into a
 * dirty tree (or failing later with git's raw "would be overwritten" message).
 */
import { describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { rmFixture } from "./helpers";
import { ensureWorktree, listWorktrees, removeWorktree } from "../../core/git.js";
import * as gitModule from "../../core/git.js";
import { createJobCoordinator } from "../../server/integration-job.js";
import { createRepositoryLock, createRootLock } from "../../server/repo-lock.js";
import {
  CloseOutOrchestrator,
  mainDriftIsBookkeepingOnly,
} from "../../server/integration-orchestrator.js";
import type { RepoOSConfig } from "../../core/types.js";
import { parseDocument } from "../../core/frontmatter.js";

function git(root: string, args: string[]): string {
  return execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
}

function makeRepo(): { root: string; clean: () => void } {
  const root = mkdtempSync(join(tmpdir(), "repoos-pub-guard-"));
  git(root, ["init", "-q"]);
  git(root, ["config", "user.email", "t@example.com"]);
  git(root, ["config", "user.name", "Test"]);
  git(root, ["config", "init.defaultBranch", "main"]);
  // .repoos/ is gitignored in the real repo (job/lock files live there and
  // must never show up as "dirty main") — match that here so this fixture's
  // dirty-file checks reflect production, not an artifact of a bare `git
  // init` with no .gitignore.
  writeFileSync(join(root, ".gitignore"), ".repoos/\n");
  writeFileSync(join(root, "README.md"), "hi\n");
  git(root, ["add", "README.md", ".gitignore"]);
  git(root, ["commit", "-m", "init"]);
  git(root, ["branch", "-M", "main"]);
  return { root, clean: () => rmFixture(root) };
}

describe("publish-time dirty-main guard (#0211)", () => {
  it("refuses publication while a hotfix owns the main checkout", async () => {
    const { root, clean } = makeRepo();
    try {
      const branch = "repoos/integrate/T2";
      expect(ensureWorktree(root, branch).ok).toBe(true);
      const coordinator = createJobCoordinator(root);
      coordinator.enqueue({ id: "T2", branch } as any);
      coordinator.updateJob("T2", { phase: "publishing" });
      const rootLock = createRootLock(root);
      expect(rootLock.acquire("H1", "hotfix")).toBe(true);

      const orchestrator = new CloseOutOrchestrator(
        { root, workDir: "work", cacheDir: ".repoos" } as RepoOSConfig,
        coordinator,
        createRepositoryLock(root),
        rootLock,
      );
      const result = await orchestrator.processNext();

      expect(result.ok).toBe(false);
      expect(result.reason).toMatch(/held by hotfix.*#H1/i);
      expect(rootLock.getHolder()).toEqual({ taskId: "H1", kind: "hotfix" });
    } finally {
      clean();
    }
  }, 120_000);

  it("refuses to publish into a dirty main with an actionable reason and does not merge", async () => {
    const { root, clean } = makeRepo();
    try {
      // Build a validated candidate: a worktree+branch ahead of main.
      const branch = "repoos/integrate/T1";
      const wt = ensureWorktree(root, branch);
      expect(wt.ok).toBe(true);
      writeFileSync(join(wt.path, "feature.txt"), "new\n");
      git(wt.path, ["add", "feature.txt"]);
      git(wt.path, ["commit", "-m", "candidate work"]);
      const mainSha = git(root, ["rev-parse", "main"]);
      const candidateSha = git(wt.path, ["rev-parse", "HEAD"]);

      // Restore main to the candidate base so the merge would otherwise apply.
      // Simpler: candidate is ahead of main; capture main as the base.
      const coordinator = createJobCoordinator(root);
      const task = {
        id: "T1",
        branch,
      } as any;
      coordinator.enqueue(task);
      coordinator.updateJob("T1", {
        phase: "publishing",
        startedAt: new Date().toISOString(),
        baseMainSha: mainSha,
        branchSha: candidateSha,
        candidateSha,
      });

      // Dirty main at publish time.
      writeFileSync(join(root, "dirty.txt"), "uncommitted\n");

      const orchestrator = new CloseOutOrchestrator(
        { root, workDir: "work", cacheDir: ".repoos" } as RepoOSConfig,
        coordinator,
        createRepositoryLock(root),
        createRootLock(root),
      );

      const front = coordinator.peekNext();
      expect(front?.phase).toBe("publishing");
      const result = await orchestrator.processNext();

      expect(result.ok).toBe(false);
      expect(result.reason).toMatch(/uncommitted file/i);
      expect(result.reason).not.toMatch(/overwritten by merge/i);
      // The candidate was NOT merged into main.
      expect(git(root, ["rev-parse", "main"])).toBe(mainSha);
    } finally {
      clean();
    }
  });

  it("publishes when the only dirty files on main are shot captures under work/.attachments (#0713)", async () => {
    const { root, clean } = makeRepo();
    try {
      mkdirSync(join(root, "work"), { recursive: true });
      const branch = "repoos/integrate/T-shot";
      const wt = ensureWorktree(root, branch);
      expect(wt.ok).toBe(true);
      writeFileSync(join(wt.path, "feature.txt"), "new\n");
      git(wt.path, ["add", "feature.txt"]);
      git(wt.path, ["commit", "-m", "candidate work"]);
      const mainSha = git(root, ["rev-parse", "main"]);
      const candidateSha = git(wt.path, ["rev-parse", "HEAD"]);

      const coordinator = createJobCoordinator(root);
      coordinator.enqueue({ id: "T-shot", branch } as any);
      coordinator.updateJob("T-shot", {
        phase: "publishing",
        startedAt: new Date().toISOString(),
        baseMainSha: mainSha,
        branchSha: candidateSha,
        candidateSha,
      });

      const shotDir = join(root, "work", ".attachments", "0599", "shots");
      mkdirSync(shotDir, { recursive: true });
      writeFileSync(join(shotDir, "default-1.png"), "png\n");

      const orchestrator = new CloseOutOrchestrator(
        { root, workDir: "work", cacheDir: ".repoos" } as RepoOSConfig,
        coordinator,
        createRepositoryLock(root),
        createRootLock(root),
      );

      const result = await orchestrator.processNext();

      expect(result.ok).toBe(true);
      expect(git(root, ["rev-parse", "main"])).not.toBe(mainSha);
    } finally {
      clean();
    }
  });

  it("publishes past a watchdog check-wait activity delta without checkpointing the task file", async () => {
    const { root, clean } = makeRepo();
    try {
      mkdirSync(join(root, "work"), { recursive: true });
      const taskPath = join(root, "work", "0099-other-task.md");
      writeFileSync(
        taskPath,
        `---\nid: "0099"\ntitle: Other task\nneeds_input: false\n---\n\n## Activity\n\n- 2026-11-01T00:00:00Z · created · user\n`,
      );
      git(root, ["add", "work/0099-other-task.md"]);
      git(root, ["commit", "-m", "seed task"]);
      const branch = "repoos/integrate/T3";
      const wt = ensureWorktree(root, branch);
      expect(wt.ok).toBe(true);
      writeFileSync(join(wt.path, "feature.txt"), "new\n");
      git(wt.path, ["add", "feature.txt"]);
      git(wt.path, ["commit", "-m", "candidate work"]);
      const mainSha = git(root, ["rev-parse", "main"]);
      const candidateSha = git(wt.path, ["rev-parse", "HEAD"]);

      const coordinator = createJobCoordinator(root);
      coordinator.enqueue({ id: "T3", branch } as any);
      coordinator.updateJob("T3", {
        phase: "publishing",
        startedAt: new Date().toISOString(),
        baseMainSha: mainSha,
        branchSha: candidateSha,
        candidateSha,
      });

      // The watchdog's check-wait escalation changes only its state fields
      // and appends the exact machine-generated activity entry.
      writeFileSync(
        taskPath,
        `---\nid: "0099"\ntitle: Other task\nneeds_input: true\nneeds_input_reason: check-wait\nneeds_input_detail: "waiting: checks for 10 minutes"\nupdated_at: "2026-11-01T00:10:00Z"\n---\n\n## Activity\n\n- 2026-11-01T00:00:00Z · created · user\n- 2026-11-01T00:10:00Z · watchdog: check wait escalated · waiting: checks for 10 minutes · next step: investigate the abnormal wait; the flag clears when the check starts\n`,
      );

      const orchestrator = new CloseOutOrchestrator(
        { root, workDir: "work", cacheDir: ".repoos" } as RepoOSConfig,
        coordinator,
        createRepositoryLock(root),
        createRootLock(root),
      );

      const result = await orchestrator.processNext();

      expect(result.ok).toBe(true);
      expect(git(root, ["rev-parse", "main"])).not.toBe(mainSha);
      expect(git(root, ["status", "--porcelain"])).toContain("work/0099-other-task.md");
      expect(git(root, ["log", "--oneline", "-5"])).not.toMatch(/checkpoint bookkeeping\/config/);
    } finally {
      clean();
    }
  });

  it("checkpoints a task-file edit that arrives during publish preparation and preserves it (#1020)", async () => {
    const { root, clean } = makeRepo();
    try {
      mkdirSync(join(root, "work"), { recursive: true });
      const taskPath = join(root, "work", "0098-other-task.md");
      writeFileSync(
        taskPath,
        `---\nid: "0098"\ntitle: Other task\n---\n\n## Problem\n\nOriginal body.\n`,
      );
      git(root, ["add", "work/0098-other-task.md"]);
      git(root, ["commit", "-m", "seed task"]);

      const branch = "repoos/integrate/T3-race";
      const wt = ensureWorktree(root, branch);
      expect(wt.ok).toBe(true);
      writeFileSync(join(wt.path, "feature.txt"), "new\n");
      git(wt.path, ["add", "feature.txt"]);
      git(wt.path, ["commit", "-m", "candidate work"]);
      const mainSha = git(root, ["rev-parse", "main"]);
      const candidateSha = git(wt.path, ["rev-parse", "HEAD"]);

      const coordinator = createJobCoordinator(root);
      coordinator.enqueue({ id: "T3-race", branch } as any);
      coordinator.updateJob("T3-race", {
        phase: "publishing",
        startedAt: new Date().toISOString(),
        baseMainSha: mainSha,
        branchSha: candidateSha,
        candidateSha,
      });
      // An already-dirty live task file makes publish run its merge-tree
      // analysis, during which the second edit arrives.
      writeFileSync(join(root, "work", "0095-initial-churn.md"), "---\nid: 0095\n---\nbody\n");

      const originalOverwriteCheck = gitModule.dirtyPathsOverwrittenByMerge;
      const overwriteSpy = vi
        .spyOn(gitModule, "dirtyPathsOverwrittenByMerge")
        .mockImplementation(async (...args) => {
          const result = await originalOverwriteCheck(...args);
          writeFileSync(
            taskPath,
            readFileSync(taskPath, "utf8").replace("Original body.", "Human edit during publish."),
          );
          return result;
        });

      try {
        const orchestrator = new CloseOutOrchestrator(
          { root, workDir: "work", cacheDir: ".repoos" } as RepoOSConfig,
          coordinator,
          createRepositoryLock(root),
          createRootLock(root),
        );

        const result = await orchestrator.processNext();

        // A task file is live server-owned bookkeeping, not a source edit: the
        // publish step now checkpoints it instead of aborting a finished gate.
        expect(result.ok).toBe(true);
        expect(git(root, ["rev-parse", "main"])).not.toBe(mainSha);
        expect(readFileSync(taskPath, "utf8")).toContain("Human edit during publish.");
        expect(git(root, ["status", "--porcelain"])).toBe("");
      } finally {
        overwriteSpy.mockRestore();
      }
    } finally {
      vi.restoreAllMocks();
      clean();
    }
  });

  it("blocks when repoos.toml was already dirty and becomes unparseable during publish preparation (#1362)", async () => {
    const { root, clean } = makeRepo();
    try {
      const branch = "repoos/integrate/T3-toml-corrupt";
      const wt = ensureWorktree(root, branch);
      expect(wt.ok).toBe(true);
      writeFileSync(join(wt.path, "feature.txt"), "new\n");
      git(wt.path, ["add", "feature.txt"]);
      git(wt.path, ["commit", "-m", "candidate work"]);
      const mainSha = git(root, ["rev-parse", "main"]);
      const candidateSha = git(wt.path, ["rev-parse", "HEAD"]);

      writeFileSync(join(root, "repoos.toml"), 'theme = "dark"\n');

      const coordinator = createJobCoordinator(root);
      coordinator.enqueue({ id: "T3-toml-corrupt", branch } as any);
      coordinator.updateJob("T3-toml-corrupt", {
        phase: "publishing",
        startedAt: new Date().toISOString(),
        baseMainSha: mainSha,
        branchSha: candidateSha,
        candidateSha,
      });

      const originalOverwriteCheck = gitModule.dirtyPathsOverwrittenByMerge;
      const overwriteSpy = vi
        .spyOn(gitModule, "dirtyPathsOverwrittenByMerge")
        .mockImplementation(async (...args) => {
          const result = await originalOverwriteCheck(...args);
          writeFileSync(join(root, "repoos.toml"), 'theme = "dark"\n{{{not-valid-toml\n');
          return result;
        });

      try {
        const orchestrator = new CloseOutOrchestrator(
          { root, workDir: "work", cacheDir: ".repoos" } as RepoOSConfig,
          coordinator,
          createRepositoryLock(root),
          createRootLock(root),
        );

        const result = await orchestrator.processNext();

        expect(result.ok).toBe(false);
        expect(result.reason).toMatch(/repoos\.toml.*do not parse/i);
        expect(git(root, ["rev-parse", "main"])).toBe(mainSha);
      } finally {
        overwriteSpy.mockRestore();
      }
    } finally {
      vi.restoreAllMocks();
      clean();
    }
  });

  it("still blocks a source file that arrives during publish preparation", async () => {
    const { root, clean } = makeRepo();
    try {
      const branch = "repoos/integrate/T3-late-source";
      const wt = ensureWorktree(root, branch);
      expect(wt.ok).toBe(true);
      writeFileSync(join(wt.path, "feature.txt"), "new\n");
      git(wt.path, ["add", "feature.txt"]);
      git(wt.path, ["commit", "-m", "candidate work"]);
      const mainSha = git(root, ["rev-parse", "main"]);
      const candidateSha = git(wt.path, ["rev-parse", "HEAD"]);

      const coordinator = createJobCoordinator(root);
      coordinator.enqueue({ id: "T3-late-source", branch } as any);
      coordinator.updateJob("T3-late-source", {
        phase: "publishing",
        startedAt: new Date().toISOString(),
        baseMainSha: mainSha,
        branchSha: candidateSha,
        candidateSha,
      });
      // Trigger the merge-tree analysis that the source edit arrives during.
      mkdirSync(join(root, "work"), { recursive: true });
      writeFileSync(join(root, "work", "0095-initial-churn.md"), "---\nid: 0095\n---\nbody\n");

      const originalOverwriteCheck = gitModule.dirtyPathsOverwrittenByMerge;
      const overwriteSpy = vi
        .spyOn(gitModule, "dirtyPathsOverwrittenByMerge")
        .mockImplementation(async (...args) => {
          const result = await originalOverwriteCheck(...args);
          writeFileSync(join(root, "src-late.ts"), "export const late = 1;\n");
          return result;
        });

      try {
        const orchestrator = new CloseOutOrchestrator(
          { root, workDir: "work", cacheDir: ".repoos" } as RepoOSConfig,
          coordinator,
          createRepositoryLock(root),
          createRootLock(root),
        );

        const result = await orchestrator.processNext();

        expect(result.ok).toBe(false);
        expect(result.reason).toContain("src-late.ts");
        expect(git(root, ["rev-parse", "main"])).toBe(mainSha);
      } finally {
        overwriteSpy.mockRestore();
      }
    } finally {
      vi.restoreAllMocks();
      clean();
    }
  });

  it("checkpoints and publishes past a live task file dirty on main (#1020)", async () => {
    const { root, clean } = makeRepo();
    try {
      mkdirSync(join(root, "work"), { recursive: true });
      const taskPath = join(root, "work", "0097-live-task.md");
      writeFileSync(
        taskPath,
        `---\nid: "0097"\ntitle: Live task\nstatus: active\n---\n\n## Problem\n\nIn flight.\n`,
      );
      git(root, ["add", "work/0097-live-task.md"]);
      git(root, ["commit", "-m", "seed live task"]);

      const branch = "repoos/integrate/T-live-task";
      const wt = ensureWorktree(root, branch);
      expect(wt.ok).toBe(true);
      writeFileSync(join(wt.path, "feature.txt"), "new\n");
      git(wt.path, ["add", "feature.txt"]);
      git(wt.path, ["commit", "-m", "candidate work"]);
      const mainSha = git(root, ["rev-parse", "main"]);
      const candidateSha = git(wt.path, ["rev-parse", "HEAD"]);

      const coordinator = createJobCoordinator(root);
      coordinator.enqueue({ id: "T-live-task", branch } as any);
      coordinator.updateJob("T-live-task", {
        phase: "publishing",
        startedAt: new Date().toISOString(),
        baseMainSha: mainSha,
        branchSha: candidateSha,
        candidateSha,
      });

      // The live task's own file was rewritten by the server moments before
      // publish — exactly the #1004 shape (work/1015, work/1017).
      writeFileSync(
        taskPath,
        `---\nid: "0097"\ntitle: Live task\nstatus: active\n---\n\n## Problem\n\nIn flight.\n\n## Activity\n\n- 2026-11-03T16:08:00Z · status active→review\n`,
      );

      const orchestrator = new CloseOutOrchestrator(
        { root, workDir: "work", cacheDir: ".repoos" } as RepoOSConfig,
        coordinator,
        createRepositoryLock(root),
        createRootLock(root),
      );

      const result = await orchestrator.processNext();

      expect(result.ok).toBe(true);
      expect(git(root, ["rev-parse", "main"])).not.toBe(mainSha);
      expect(git(root, ["status", "--porcelain"])).toBe("");
      expect(git(root, ["log", "--oneline", "-5"])).toMatch(/checkpoint bookkeeping\/config/);
      // The live task's edit was checkpointed, not discarded or overwritten.
      expect(git(root, ["show", "HEAD:work/0097-live-task.md"])).toContain("active→review");
    } finally {
      clean();
    }
  });

  it("stashes a dirty task file the merge touches instead of checkpointing it (#1020)", async () => {
    const { root, clean } = makeRepo();
    try {
      mkdirSync(join(root, "work"), { recursive: true });
      const taskPath = join(root, "work", "0096-shared-task.md");
      writeFileSync(
        taskPath,
        `---\nid: "0096"\ntitle: Shared task\n---\n\n## Problem\n\nline one\nline two\nline three\n`,
      );
      git(root, ["add", "work/0096-shared-task.md"]);
      git(root, ["commit", "-m", "seed shared task"]);

      const branch = "repoos/integrate/T-shared-task";
      const wt = ensureWorktree(root, branch);
      expect(wt.ok).toBe(true);
      // The candidate branch changes the same task file the live writer touches.
      writeFileSync(
        join(wt.path, "work/0096-shared-task.md"),
        `---\nid: "0096"\ntitle: Shared task\n---\n\n## Problem\n\nBRANCH line one\nline two\nline three\n`,
      );
      writeFileSync(join(wt.path, "feature.txt"), "new\n");
      git(wt.path, ["add", "work/0096-shared-task.md", "feature.txt"]);
      git(wt.path, ["commit", "-m", "candidate edits the task file"]);
      const mainSha = git(root, ["rev-parse", "main"]);
      const candidateSha = git(wt.path, ["rev-parse", "HEAD"]);

      const coordinator = createJobCoordinator(root);
      coordinator.enqueue({ id: "T-shared-task", branch } as any);
      coordinator.updateJob("T-shared-task", {
        phase: "publishing",
        startedAt: new Date().toISOString(),
        baseMainSha: mainSha,
        branchSha: candidateSha,
        candidateSha,
      });

      // Main's live writer changed a different line. The merge overwrites the
      // file, so it must be stashed and reapplied — never silently committed.
      writeFileSync(
        taskPath,
        `---\nid: "0096"\ntitle: Shared task\n---\n\n## Problem\n\nline one\nline two\nLIVE line three\n`,
      );

      const orchestrator = new CloseOutOrchestrator(
        { root, workDir: "work", cacheDir: ".repoos" } as RepoOSConfig,
        coordinator,
        createRepositoryLock(root),
        createRootLock(root),
      );

      const result = await orchestrator.processNext();

      expect(result.ok).toBe(true);
      const merged = readFileSync(taskPath, "utf8");
      expect(merged).toContain("BRANCH line one");
      expect(merged).toContain("LIVE line three");
      expect(git(root, ["stash", "list"])).toBe("");
    } finally {
      clean();
    }
  });

  it("auto-checkpoints and publishes when the only dirty file is repoos.toml", async () => {
    // Same reasoning, one file over: repoos.toml is always written whole by
    // the settings API, never hand-edited mid-change — a dirty moment there
    // is the same class of routine, server-written churn as a task file.
    const { root, clean } = makeRepo();
    try {
      const branch = "repoos/integrate/T4";
      const wt = ensureWorktree(root, branch);
      expect(wt.ok).toBe(true);
      writeFileSync(join(wt.path, "feature.txt"), "new\n");
      git(wt.path, ["add", "feature.txt"]);
      git(wt.path, ["commit", "-m", "candidate work"]);
      const mainSha = git(root, ["rev-parse", "main"]);
      const candidateSha = git(wt.path, ["rev-parse", "HEAD"]);

      const coordinator = createJobCoordinator(root);
      coordinator.enqueue({ id: "T4", branch } as any);
      coordinator.updateJob("T4", {
        phase: "publishing",
        startedAt: new Date().toISOString(),
        baseMainSha: mainSha,
        branchSha: candidateSha,
        candidateSha,
      });

      mkdirSync(join(root, "work"), { recursive: true });
      const taskPath = join(root, "work", "T4-close-out.md");
      writeFileSync(
        taskPath,
        `---\nid: "T4"\ntitle: Close-out\nstatus: review\nassigned_to: ai\n---\n`,
      );
      git(root, ["add", "work/T4-close-out.md"]);
      git(root, ["commit", "-m", "task file"]);

      // A settings save landed on main mid-validation.
      writeFileSync(join(root, "repoos.toml"), 'theme = "dark"\n');

      const orchestrator = new CloseOutOrchestrator(
        { root, workDir: "work", cacheDir: ".repoos" } as RepoOSConfig,
        coordinator,
        createRepositoryLock(root),
        createRootLock(root),
      );

      const result = await orchestrator.processNext();

      expect(result.ok).toBe(true);
      expect(git(root, ["rev-parse", "main"])).not.toBe(mainSha);
      expect(git(root, ["status", "--porcelain"])).toBe("");
      expect(git(root, ["log", "--oneline", "-5"])).toMatch(/checkpoint bookkeeping\/config/);
      const taskBody = readFileSync(taskPath, "utf8");
      expect(taskBody).toMatch(/checkpoint-committed repoos\.toml on main during close-out/);
    } finally {
      clean();
    }
  });

  it("auto-checkpoints and publishes when the only dirty file is a story/input the server wrote (#0726)", async () => {
    // The stories/ and inputs/ dirs are server-written, main-owned bookkeeping
    // exactly like work/ — a dirty moment there is routine churn, not a signal
    // of ambiguous human work, so it must not block close-out.
    const { root, clean } = makeRepo();
    try {
      const branch = "repoos/integrate/T6";
      const wt = ensureWorktree(root, branch);
      expect(wt.ok).toBe(true);
      writeFileSync(join(wt.path, "feature.txt"), "new\n");
      git(wt.path, ["add", "feature.txt"]);
      git(wt.path, ["commit", "-m", "candidate work"]);
      const mainSha = git(root, ["rev-parse", "main"]);
      const candidateSha = git(wt.path, ["rev-parse", "HEAD"]);

      const coordinator = createJobCoordinator(root);
      coordinator.enqueue({ id: "T6", branch } as any);
      coordinator.updateJob("T6", {
        phase: "publishing",
        startedAt: new Date().toISOString(),
        baseMainSha: mainSha,
        branchSha: candidateSha,
        candidateSha,
      });

      // A story definition and an input capture the server wrote but has not
      // yet committed — the exact stale-write window the guard must tolerate.
      mkdirSync(join(root, "stories"), { recursive: true });
      mkdirSync(join(root, "inputs"), { recursive: true });
      writeFileSync(join(root, "stories", "launch.md"), "# Launch\n");
      writeFileSync(join(root, "inputs", "0007-email.md"), "# email\n");

      const orchestrator = new CloseOutOrchestrator(
        { root, workDir: "work", cacheDir: ".repoos" } as RepoOSConfig,
        coordinator,
        createRepositoryLock(root),
        createRootLock(root),
      );

      const result = await orchestrator.processNext();

      expect(result.ok).toBe(true);
      expect(git(root, ["rev-parse", "main"])).not.toBe(mainSha);
      expect(git(root, ["status", "--porcelain"])).toBe("");
      expect(git(root, ["log", "--oneline", "-5"])).toMatch(/checkpoint bookkeeping\/config/);
    } finally {
      clean();
    }
  });

  it("auto-checkpoints and publishes dirty reminder files, modified and untracked (#0860)", async () => {
    // Reminders are server-written, repo-native notes. Creating, snoozing or
    // completing one while a close-out is in flight must not block an
    // unrelated landing, exactly like a work/ task file.
    const { root, clean } = makeRepo();
    try {
      mkdirSync(join(root, "reminders"), { recursive: true });
      writeFileSync(
        join(root, "reminders", "00000000-0000-4000-8000-000000000001.md"),
        "tracked reminder\n",
      );
      git(root, ["add", "reminders"]);
      git(root, ["commit", "-m", "docs(reminders): seed"]);

      const branch = "repoos/integrate/T-reminder";
      const wt = ensureWorktree(root, branch);
      expect(wt.ok).toBe(true);
      writeFileSync(join(wt.path, "feature.txt"), "new\n");
      git(wt.path, ["add", "feature.txt"]);
      git(wt.path, ["commit", "-m", "candidate work"]);
      const mainSha = git(root, ["rev-parse", "main"]);
      const candidateSha = git(wt.path, ["rev-parse", "HEAD"]);

      const coordinator = createJobCoordinator(root);
      coordinator.enqueue({ id: "T-reminder", branch } as any);
      coordinator.updateJob("T-reminder", {
        phase: "publishing",
        startedAt: new Date().toISOString(),
        baseMainSha: mainSha,
        branchSha: candidateSha,
        candidateSha,
      });

      // Modified tracked note plus a brand-new untracked note — the exact
      // snooze/complete/create traffic that dirties main mid-close-out.
      writeFileSync(
        join(root, "reminders", "00000000-0000-4000-8000-000000000001.md"),
        "tracked reminder — snoozed\n",
      );
      writeFileSync(
        join(root, "reminders", "00000000-0000-4000-8000-000000000002.md"),
        "untracked reminder\n",
      );

      const orchestrator = new CloseOutOrchestrator(
        { root, workDir: "work", cacheDir: ".repoos" } as RepoOSConfig,
        coordinator,
        createRepositoryLock(root),
        createRootLock(root),
      );

      const result = await orchestrator.processNext();

      expect(result.ok).toBe(true);
      expect(git(root, ["rev-parse", "main"])).not.toBe(mainSha);
      expect(git(root, ["status", "--porcelain"])).toBe("");
      expect(git(root, ["log", "--oneline", "-5"])).toMatch(/checkpoint bookkeeping\/config/);
      expect(git(root, ["log", "--name-only", "-3"])).toContain(
        "reminders/00000000-0000-4000-8000-000000000002.md",
      );
    } finally {
      clean();
    }
  });

  it("auto-checkpoints and publishes dirty schedule files, modified and untracked (#0860)", async () => {
    // Schedule definitions are stamped by the server (`last_run_at`,
    // `last_occurrence_key`) with the same kind of routine churn.
    const { root, clean } = makeRepo();
    try {
      mkdirSync(join(root, "schedules"), { recursive: true });
      writeFileSync(join(root, "schedules", "0001-daily.md"), "tracked schedule\n");
      git(root, ["add", "schedules"]);
      git(root, ["commit", "-m", "docs(schedules): seed"]);

      const branch = "repoos/integrate/T-schedule";
      const wt = ensureWorktree(root, branch);
      expect(wt.ok).toBe(true);
      writeFileSync(join(wt.path, "feature.txt"), "new\n");
      git(wt.path, ["add", "feature.txt"]);
      git(wt.path, ["commit", "-m", "candidate work"]);
      const mainSha = git(root, ["rev-parse", "main"]);
      const candidateSha = git(wt.path, ["rev-parse", "HEAD"]);

      const coordinator = createJobCoordinator(root);
      coordinator.enqueue({ id: "T-schedule", branch } as any);
      coordinator.updateJob("T-schedule", {
        phase: "publishing",
        startedAt: new Date().toISOString(),
        baseMainSha: mainSha,
        branchSha: candidateSha,
        candidateSha,
      });

      writeFileSync(join(root, "schedules", "0001-daily.md"), "tracked schedule — ran\n");
      writeFileSync(join(root, "schedules", "0002-weekly.md"), "untracked schedule\n");

      const orchestrator = new CloseOutOrchestrator(
        { root, workDir: "work", cacheDir: ".repoos" } as RepoOSConfig,
        coordinator,
        createRepositoryLock(root),
        createRootLock(root),
      );

      const result = await orchestrator.processNext();

      expect(result.ok).toBe(true);
      expect(git(root, ["rev-parse", "main"])).not.toBe(mainSha);
      expect(git(root, ["status", "--porcelain"])).toBe("");
      expect(git(root, ["log", "--oneline", "-5"])).toMatch(/checkpoint bookkeeping\/config/);
    } finally {
      clean();
    }
  });

  it("still refuses when repoos.toml is dirty ALONGSIDE a non-bookkeeping file", async () => {
    // The allowlist is per-file, not "any dirty set that happens to include
    // an allowed file" — a genuinely ambiguous file riding along with
    // repoos.toml must still block.
    const { root, clean } = makeRepo();
    try {
      const branch = "repoos/integrate/T5";
      const wt = ensureWorktree(root, branch);
      expect(wt.ok).toBe(true);
      writeFileSync(join(wt.path, "feature.txt"), "new\n");
      git(wt.path, ["add", "feature.txt"]);
      git(wt.path, ["commit", "-m", "candidate work"]);
      const mainSha = git(root, ["rev-parse", "main"]);
      const candidateSha = git(wt.path, ["rev-parse", "HEAD"]);

      const coordinator = createJobCoordinator(root);
      coordinator.enqueue({ id: "T5", branch } as any);
      coordinator.updateJob("T5", {
        phase: "publishing",
        startedAt: new Date().toISOString(),
        baseMainSha: mainSha,
        branchSha: candidateSha,
        candidateSha,
      });

      writeFileSync(join(root, "repoos.toml"), 'theme = "dark"\n');
      writeFileSync(join(root, "src-file.ts"), "export const x = 1;\n");

      const orchestrator = new CloseOutOrchestrator(
        { root, workDir: "work", cacheDir: ".repoos" } as RepoOSConfig,
        coordinator,
        createRepositoryLock(root),
        createRootLock(root),
      );

      const result = await orchestrator.processNext();

      expect(result.ok).toBe(false);
      expect(result.reason).toMatch(/uncommitted file/i);
      expect(git(root, ["rev-parse", "main"])).toBe(mainSha);
    } finally {
      clean();
    }
  });
});

describe("close-out cleanup keeps a dirty feature worktree (#0512)", () => {
  // The close-out merge carries the branch's COMMITS. Anything the branch had
  // not committed was deleted along with the worktree, silently and untested.
  // Cleanup now refuses, keeps the worktree, and asks a human.
  const taskFile = (root: string, id: string): string => {
    const path = join(root, "work", `${id}-cleanup.md`);
    mkdirSync(join(root, "work"), { recursive: true });
    writeFileSync(
      path,
      `---\nid: "${id}"\ntitle: Cleanup fixture\ntype: bug\nstatus: review\npriority: p1\n` +
        `area: server\nassigned_to: ai\nbranch: feat/${id}\n---\n## Problem\n\nFixture body.\n`,
    );
    git(root, ["add", `work/${id}-cleanup.md`]);
    git(root, ["commit", "-m", `docs(${id}): add task`]);
    return path;
  };

  it("keeps the worktree and its uncommitted file, skips the branch delete, and flags needs_input", async () => {
    const { root, clean } = makeRepo();
    try {
      const id = "0512";
      const branch = `feat/${id}`;
      const path = taskFile(root, id);
      const wt = ensureWorktree(root, branch);
      expect(wt.ok).toBe(true);
      // The task's implementation, committed (this is what the merge carries).
      writeFileSync(join(wt.path, "feature.txt"), "implemented\n");
      git(wt.path, ["add", "feature.txt"]);
      git(wt.path, ["commit", "-m", "the work"]);
      // ...and a review-time fix that was never committed and never tested.
      writeFileSync(join(wt.path, "feature.txt"), "implemented\n// review fix\n");

      const coordinator = createJobCoordinator(root);
      coordinator.enqueue({ id, branch } as any);
      coordinator.updateJob(id, { phase: "cleanup", startedAt: new Date().toISOString() });

      const orchestrator = new CloseOutOrchestrator(
        { root, workDir: "work", cacheDir: ".repoos" } as RepoOSConfig,
        coordinator,
        createRepositoryLock(root),
        createRootLock(root),
      );

      const result = await orchestrator.processNext();

      // The close-out itself succeeded; the leftover is a question, not a failure.
      expect(result.ok).toBe(true);
      // Nothing was deleted.
      expect(listWorktrees(root).map((w) => w.branch)).toContain(branch);
      expect(existsSync(join(wt.path, "feature.txt"))).toBe(true);
      expect(readFileSync(join(wt.path, "feature.txt"), "utf8")).toContain("review fix");
      expect(git(root, ["branch", "--list", branch])).toContain(branch);
      // And a human is told, by name.
      const content = readFileSync(path, "utf8");
      expect(content).toMatch(/needs_input: true/);
      expect(content).toContain("feature.txt");
      expect(content).toMatch(/status: done/);
    } finally {
      clean();
    }
  });

  it("removes a CLEAN feature worktree and its branch as before", async () => {
    const { root, clean } = makeRepo();
    try {
      const id = "0513";
      const branch = `feat/${id}`;
      taskFile(root, id);
      const wt = ensureWorktree(root, branch);
      expect(wt.ok).toBe(true);
      writeFileSync(join(wt.path, "feature.txt"), "implemented\n");
      git(wt.path, ["add", "feature.txt"]);
      git(wt.path, ["commit", "-m", "the work"]);
      // The real cleanup runs after the publish merge, which is what makes the
      // branch deletable with `git branch -d`; the test jumps straight to the
      // cleanup phase, so stand that merge up here.
      git(root, ["merge", "--ff-only", branch]);

      const coordinator = createJobCoordinator(root);
      coordinator.enqueue({ id, branch } as any);
      coordinator.updateJob(id, { phase: "cleanup", startedAt: new Date().toISOString() });

      const orchestrator = new CloseOutOrchestrator(
        { root, workDir: "work", cacheDir: ".repoos" } as RepoOSConfig,
        coordinator,
        createRepositoryLock(root),
        createRootLock(root),
      );

      const result = await orchestrator.processNext();

      expect(result.ok).toBe(true);
      expect(existsSync(wt.path)).toBe(false);
      expect(listWorktrees(root).map((w) => w.branch)).not.toContain(branch);
      expect(git(root, ["branch", "--list", branch])).toBe("");
      expect(readFileSync(join(root, "work", `${id}-cleanup.md`), "utf8")).not.toMatch(
        /needs_input: true/,
      );
    } finally {
      clean();
    }
  });

  it("records merged_commit from job.branchSha when the feature branch is already gone (#0711)", async () => {
    const { root, clean } = makeRepo();
    try {
      const id = "0711";
      const branch = `feat/${id}`;
      taskFile(root, id);
      const wt = ensureWorktree(root, branch);
      expect(wt.ok).toBe(true);
      writeFileSync(join(wt.path, "feature.txt"), "implemented\n");
      git(wt.path, ["add", "feature.txt"]);
      git(wt.path, ["commit", "-m", "the work"]);
      const branchSha = git(wt.path, ["rev-parse", "HEAD"]);
      git(root, ["merge", "--ff-only", branch]);
      removeWorktree(root, branch, { force: true });
      git(root, ["branch", "-D", branch]);

      const coordinator = createJobCoordinator(root);
      expect(coordinator.enqueue({ id, branch } as any, { handoffSha: branchSha })).toBeTruthy();
      const updated = coordinator.updateJob(id, {
        phase: "cleanup",
        startedAt: new Date().toISOString(),
        branchSha,
        handoffSha: branchSha,
      });
      expect(updated?.branchSha).toBe(branchSha);
      expect(coordinator.getJob(id)?.branchSha).toBe(branchSha);

      const orchestrator = new CloseOutOrchestrator(
        { root, workDir: "work", cacheDir: ".repoos" } as RepoOSConfig,
        coordinator,
        createRepositoryLock(root),
        createRootLock(root),
      );

      const result = await orchestrator.processNext();

      expect(result.ok).toBe(true);
      const released = parseDocument(readFileSync(join(root, "work", `${id}-cleanup.md`), "utf8"));
      // Writer quotes only SHAs YAML would misread (#0711); compare the parsed value,
      // not the raw text, so a random SHA starting with 0 can't flake this.
      expect(released.data.merged_commit).toBe(branchSha);
    } finally {
      clean();
    }
  }, 30_000);

  it("force-removes a merged worktree when only HEAD-present deletions remain (#0609)", async () => {
    const { root, clean } = makeRepo();
    try {
      const id = "0609a";
      const branch = `feat/${id}`;
      const path = taskFile(root, id);
      const wt = ensureWorktree(root, branch);
      expect(wt.ok).toBe(true);
      writeFileSync(join(wt.path, "a.txt"), "a\n");
      writeFileSync(join(wt.path, "b.txt"), "b\n");
      git(wt.path, ["add", "a.txt", "b.txt"]);
      git(wt.path, ["commit", "-m", "tracked"]);
      git(root, ["merge", "--ff-only", branch]);
      rmSync(join(wt.path, "a.txt"));
      rmSync(join(wt.path, "b.txt"));

      const coordinator = createJobCoordinator(root);
      coordinator.enqueue({ id, branch } as any);
      coordinator.updateJob(id, { phase: "cleanup", startedAt: new Date().toISOString() });

      const orchestrator = new CloseOutOrchestrator(
        { root, workDir: "work", cacheDir: ".repoos" } as RepoOSConfig,
        coordinator,
        createRepositoryLock(root),
        createRootLock(root),
      );

      const result = await orchestrator.processNext();

      expect(result.ok).toBe(true);
      expect(existsSync(wt.path)).toBe(false);
      expect(listWorktrees(root).map((w) => w.branch)).not.toContain(branch);
      expect(readFileSync(path, "utf8")).not.toMatch(/needs_input: true/);
    } finally {
      clean();
    }
  });
});

describe("close-out candidate cleanup on failure (worktree leak)", () => {
  it("removes the repoos/integrate/<id> worktree + branch when the job fails", async () => {
    const { root, clean } = makeRepo();
    try {
      // Job for a task whose feature branch has no worktree — syncCandidate
      // creates the candidate worktree, then fails the "feature worktree not
      // found" check and routes through failOrReconcile.
      const coordinator = createJobCoordinator(root);
      coordinator.enqueue({ id: "T9", branch: "feat/t9" } as any);

      const orchestrator = new CloseOutOrchestrator(
        { root, workDir: "work", cacheDir: ".repoos" } as RepoOSConfig,
        coordinator,
        createRepositoryLock(root),
        createRootLock(root),
      );

      const result = await orchestrator.processNext();
      expect(result.ok).toBe(false);

      // The candidate must not outlive the failed job.
      const branches = listWorktrees(root).map((w) => w.branch);
      expect(branches).not.toContain("repoos/integrate/T9");
      expect(git(root, ["branch", "--list", "repoos/integrate/T9"])).toBe("");
    } finally {
      clean();
    }
  });
});

describe("publish-time main-drift retry cap (#0386)", () => {
  it("resyncs a few times on drift, then gives up instead of looping forever", async () => {
    // Real git operations (worktree add/remove, lock-acquire retries) up to
    // 8 times over — the default 5s test timeout isn't enough.
    // Reproduced live twice (#0376, #0382): main advancing (even just
    // unrelated task-bookkeeping commits) between validation and publish
    // repeatedly reset the job to "syncing" with no cap. This drives the
    // exact publish-time check directly rather than the full sync/validate
    // pipeline: after each reset, main is advanced by one commit and the
    // job is put back in "publishing" with the now-stale baseMainSha, so
    // every processNext() call hits the drift branch again.
    const { root, clean } = makeRepo();
    try {
      const branch = "repoos/integrate/T10";
      const wt = ensureWorktree(root, branch);
      expect(wt.ok).toBe(true);
      const candidateSha = git(wt.path, ["rev-parse", "HEAD"]);

      const coordinator = createJobCoordinator(root);
      coordinator.enqueue({ id: "T10", branch } as any);

      const orchestrator = new CloseOutOrchestrator(
        { root, workDir: "work", cacheDir: ".repoos" } as RepoOSConfig,
        coordinator,
        createRepositoryLock(root),
        createRootLock(root),
      );

      // Captured once, before any drift commits — every iteration below
      // advances main further, so this stays stale by construction without
      // needing to recompute it, exactly mirroring a job whose baseMainSha
      // was set once at sync time and never catches up.
      const staleMainSha = git(root, ["rev-parse", "main"]);

      let lastResult: { ok: boolean; reason?: string } = { ok: true };
      for (let i = 0; i < 8; i++) {
        // Advance main so baseMainSha is stale again, same as an unrelated
        // task's routine `docs(<id>): update task` commit landing.
        writeFileSync(join(root, `drift-${i}.txt`), "x\n");
        git(root, ["add", `drift-${i}.txt`]);
        git(root, ["commit", "-m", `drift ${i}`]);

        // The drift path removes the candidate worktree (real production
        // behavior — it's rebuilt during the "syncing" phase this test
        // skips over by jumping straight back to "publishing"). Recreate it
        // each iteration, or publishCandidate would fail on "candidate
        // worktree missing" instead of exercising the drift cap at all.
        if (i > 0) expect(ensureWorktree(root, branch).ok).toBe(true);

        coordinator.updateJob("T10", {
          phase: "publishing",
          startedAt: new Date().toISOString(),
          baseMainSha: staleMainSha,
          branchSha: candidateSha,
          candidateSha,
        });

        lastResult = await orchestrator.processNext();
        const job = coordinator.getJob("T10");

        if (job?.phase === "failed") {
          // Gave up — must not have looped past the cap.
          expect(i).toBeGreaterThanOrEqual(5); // MAX_PUBLISH_DRIFT_RETRIES
          expect(lastResult.reason).toMatch(/advanced \d+ times in a row/i);
          expect(lastResult.reason).toMatch(/giving up/i);
          return;
        }
        // Still retrying: back to syncing, drift count recorded.
        expect(job?.phase).toBe("syncing");
        expect(job?.publishDriftCount).toBe(i + 1);
      }
      throw new Error("expected the job to give up within 8 drift cycles, it never did");
    } finally {
      clean();
    }
  }, 30_000);
});

describe("main-drift booking-only classification (#0386)", () => {
  function commit(root: string, relPath: string, content: string, message: string): void {
    const abs = join(root, relPath);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
    git(root, ["add", relPath]);
    git(root, ["commit", "-m", message]);
  }

  it("classifies a work/*.md-only advance as bookkeeping (no resync)", async () => {
    const { root, clean } = makeRepo();
    try {
      const base = git(root, ["rev-parse", "main"]);
      commit(root, "work/9999-other.md", "# other\n", "docs(9999): update task");
      const head = git(root, ["rev-parse", "main"]);
      expect(
        await mainDriftIsBookkeepingOnly({
          root,
          baseMainSha: base,
          currentMainSha: head,
          dirs: { workDir: "work" },
        }),
      ).toBe(true);
    } finally {
      clean();
    }
  });

  it("requires a resync when the advance touches real source", async () => {
    const { root, clean } = makeRepo();
    try {
      const base = git(root, ["rev-parse", "main"]);
      commit(root, "src/feature.ts", "export const x = 1;\n", "feat: land something");
      const head = git(root, ["rev-parse", "main"]);
      expect(
        await mainDriftIsBookkeepingOnly({
          root,
          baseMainSha: base,
          currentMainSha: head,
          dirs: { workDir: "work" },
        }),
      ).toBe(false);
    } finally {
      clean();
    }
  });

  it("requires a resync when bookkeeping and code advance together", async () => {
    const { root, clean } = makeRepo();
    try {
      const base = git(root, ["rev-parse", "main"]);
      commit(root, "work/9999-other.md", "# other\n", "docs(9999): update task");
      commit(root, "src/feature.ts", "export const x = 1;\n", "feat: land something");
      const head = git(root, ["rev-parse", "main"]);
      expect(
        await mainDriftIsBookkeepingOnly({
          root,
          baseMainSha: base,
          currentMainSha: head,
          dirs: { workDir: "work" },
        }),
      ).toBe(false);
    } finally {
      clean();
    }
  });

  it("fails closed when the base commit does not exist", async () => {
    const { root, clean } = makeRepo();
    try {
      const head = git(root, ["rev-parse", "main"]);
      expect(
        await mainDriftIsBookkeepingOnly({
          root,
          baseMainSha: "0000000000000000000000000000000000000000",
          currentMainSha: head,
          dirs: { workDir: "work" },
        }),
      ).toBe(false);
    } finally {
      clean();
    }
  });
});

describe("main-drift bookkeeping classification, inputs/stories/dist (#0637)", () => {
  function commit(root: string, relPath: string, content: string, message: string): void {
    const abs = join(root, relPath);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
    git(root, ["add", relPath]);
    git(root, ["commit", "-m", message]);
  }

  it("classifies an inputs-only advance as bookkeeping", async () => {
    const { root, clean } = makeRepo();
    try {
      const base = git(root, ["rev-parse", "main"]);
      commit(root, "inputs/0007-email.md", "# email\n", "inputs(0007): capture");
      const head = git(root, ["rev-parse", "main"]);
      expect(
        await mainDriftIsBookkeepingOnly({
          root,
          baseMainSha: base,
          currentMainSha: head,
          dirs: {},
        }),
      ).toBe(true);
    } finally {
      clean();
    }
  });

  it("classifies a stories-only advance as bookkeeping", async () => {
    const { root, clean } = makeRepo();
    try {
      const base = git(root, ["rev-parse", "main"]);
      commit(root, "stories/email-launch.md", "# launch\n", 'docs(stories): add "Email launch"');
      const head = git(root, ["rev-parse", "main"]);
      expect(
        await mainDriftIsBookkeepingOnly({
          root,
          baseMainSha: base,
          currentMainSha: head,
          dirs: {},
        }),
      ).toBe(true);
    } finally {
      clean();
    }
  });

  it("classifies a dist-only advance as bookkeeping", async () => {
    const { root, clean } = makeRepo();
    try {
      const base = git(root, ["rev-parse", "main"]);
      commit(root, "dist/cli/index.js", "// compiled\n", "build: dist");
      const head = git(root, ["rev-parse", "main"]);
      expect(
        await mainDriftIsBookkeepingOnly({
          root,
          baseMainSha: base,
          currentMainSha: head,
          dirs: {},
        }),
      ).toBe(true);
    } finally {
      clean();
    }
  });

  it("classifies a mix of work/inputs/stories/dist as bookkeeping", async () => {
    const { root, clean } = makeRepo();
    try {
      const base = git(root, ["rev-parse", "main"]);
      commit(root, "work/9999-other.md", "# other\n", "docs(9999): update task");
      commit(root, "inputs/0008-second.md", "# two\n", "inputs(0008): resolved to task #0600");
      commit(root, "stories/pair.md", "# pair\n", 'docs(stories): add "Pair"');
      commit(root, "dist/ui/app.js", "// compiled\n", "build: dist");
      const head = git(root, ["rev-parse", "main"]);
      expect(
        await mainDriftIsBookkeepingOnly({
          root,
          baseMainSha: base,
          currentMainSha: head,
          dirs: {},
        }),
      ).toBe(true);
    } finally {
      clean();
    }
  });

  it("does NOT exempt docs/ — a docs change can alter a validation result", async () => {
    const { root, clean } = makeRepo();
    try {
      const base = git(root, ["rev-parse", "main"]);
      commit(root, "work/9999-other.md", "# other\n", "docs(9999): update task");
      commit(root, "docs/runbook.md", "# runbook\n", "docs: update runbook");
      const head = git(root, ["rev-parse", "main"]);
      expect(
        await mainDriftIsBookkeepingOnly({
          root,
          baseMainSha: base,
          currentMainSha: head,
          dirs: {},
        }),
      ).toBe(false);
    } finally {
      clean();
    }
  });

  it("classifies reminders-only and schedules-only advances as bookkeeping (#0860)", async () => {
    const { root, clean } = makeRepo();
    try {
      const base = git(root, ["rev-parse", "main"]);
      commit(
        root,
        "reminders/00000000-0000-4000-8000-000000000001.md",
        "reminder\n",
        "docs(reminders): snooze",
      );
      commit(root, "schedules/0001-daily.md", "schedule\n", "docs(schedules): stamp run");
      const head = git(root, ["rev-parse", "main"]);
      expect(
        await mainDriftIsBookkeepingOnly({
          root,
          baseMainSha: base,
          currentMainSha: head,
          dirs: {},
        }),
      ).toBe(true);
    } finally {
      clean();
    }
  });

  it("respects custom remindersDir and schedulesDir values (#0860)", async () => {
    const { root, clean } = makeRepo();
    try {
      const base = git(root, ["rev-parse", "main"]);
      commit(
        root,
        "repoos/reminders/00000000-0000-4000-8000-000000000001.md",
        "note\n",
        "reminder",
      );
      commit(root, "repoos/schedules/0001-daily.md", "schedule\n", "schedule");
      const head = git(root, ["rev-parse", "main"]);
      expect(
        await mainDriftIsBookkeepingOnly({
          root,
          baseMainSha: base,
          currentMainSha: head,
          dirs: { remindersDir: "repoos/reminders", schedulesDir: "repoos/schedules" },
        }),
      ).toBe(true);
      // The defaults stop covering these paths once custom dirs are configured.
      expect(
        await mainDriftIsBookkeepingOnly({
          root,
          baseMainSha: base,
          currentMainSha: head,
          dirs: {},
        }),
      ).toBe(false);
    } finally {
      clean();
    }
  });

  it("respects custom workDir/inputsDir/storiesDir values", async () => {
    const { root, clean } = makeRepo();
    try {
      const base = git(root, ["rev-parse", "main"]);
      commit(root, "board/0999-x.md", "# x\n", "docs(0999): update task");
      commit(root, "inbox/0010-y.md", "# y\n", "inbox(0010): capture");
      commit(root, "epics/slice.md", "# slice\n", "docs(epics): add slice");
      const head = git(root, ["rev-parse", "main"]);
      expect(
        await mainDriftIsBookkeepingOnly({
          root,
          baseMainSha: base,
          currentMainSha: head,
          dirs: { workDir: "board", inputsDir: "inbox", storiesDir: "epics" },
        }),
      ).toBe(true);
      // And the DEFAULT prefixes stop covering these paths once custom dirs
      // are configured — the exemption is config-derived, not constant.
      expect(
        await mainDriftIsBookkeepingOnly({
          root,
          baseMainSha: base,
          currentMainSha: head,
          dirs: {},
        }),
      ).toBe(false);
    } finally {
      clean();
    }
  });
});

describe("publish-time drift with bookkeeping-only advance (#0386)", () => {
  it("publishes directly instead of resyncing when main only gained task bookkeeping", async () => {
    // The observed root cause of #0376/#0382's loops: main picked up a burst
    // of `docs(<id>): update task` commits for unrelated tasks, each one
    // tripping the publish-time drift check and discarding a perfectly valid
    // candidate. A bookkeeping-only advance must publish straight through.
    const { root, clean } = makeRepo();
    try {
      const branch = "repoos/integrate/T12";
      const wt = ensureWorktree(root, branch);
      expect(wt.ok).toBe(true);
      writeFileSync(join(wt.path, "feature.txt"), "new\n");
      git(wt.path, ["add", "feature.txt"]);
      git(wt.path, ["commit", "-m", "candidate work"]);
      const candidateSha = git(wt.path, ["rev-parse", "HEAD"]);
      const staleMainSha = git(root, ["rev-parse", "main"]);

      // Main advances, but only with another task's bookkeeping file — no code
      // the candidate was validated against moves.
      mkdirSync(join(root, "work"), { recursive: true });
      writeFileSync(join(root, "work", "9999-other.md"), "# other\n");
      git(root, ["add", "work/9999-other.md"]);
      git(root, ["commit", "-m", "docs(9999): update task"]);
      const driftedMainSha = git(root, ["rev-parse", "main"]);
      expect(driftedMainSha).not.toBe(staleMainSha);

      const coordinator = createJobCoordinator(root);
      coordinator.enqueue({ id: "T12", branch } as any);
      coordinator.updateJob("T12", {
        phase: "publishing",
        startedAt: new Date().toISOString(),
        baseMainSha: staleMainSha,
        branchSha: candidateSha,
        candidateSha,
      });

      const orchestrator = new CloseOutOrchestrator(
        { root, workDir: "work", cacheDir: ".repoos" } as RepoOSConfig,
        coordinator,
        createRepositoryLock(root),
        createRootLock(root),
      );

      const result = await orchestrator.processNext();
      const job = coordinator.getJob("T12");

      expect(result.ok).toBe(true);
      expect(job?.phase).toBe("done");
      // Never resynced: no drift counter, and the base was advanced in place
      // to what was actually merged.
      expect(job?.publishDriftCount).toBeUndefined();
      expect(job?.baseMainSha).toBe(driftedMainSha);
      // The candidate's work landed on main, alongside the bookkeeping commit.
      expect(existsSync(join(root, "feature.txt"))).toBe(true);
      expect(existsSync(join(root, "work", "9999-other.md"))).toBe(true);
    } finally {
      clean();
    }
  }, 30_000);
});

describe("validate-phase main-advance resync still merges the branch (#0399)", () => {
  it("does not reach done with an un-merged candidate when main advanced mid-validation", async () => {
    // #0389 published as `done` (candidateSha === baseMainSha in its job file)
    // while a real 1346-line branch delta never reached main. Mechanism: when
    // main advanced *during* validating, validateCandidate discarded the
    // candidate and returned syncCandidate's result as SUCCESS, so processJob
    // promoted the now-empty candidate straight to publishing. The publish
    // merge was a no-op against bare main (candidateSha === baseMainSha) and
    // detectDroppedMerge — which compares main against the *candidate* branch
    // at publish time — saw no delta, so the class-#1 guard never fired.
    //
    // This drives the real phase machine the way the server's job loop does.
    const { root, clean } = makeRepo();
    try {
      // The task's feature branch carries a real delta (docs-only keeps the
      // gate cheap; the dropped-merge class is independent of path type).
      const feature = ensureWorktree(root, "feat/T20");
      expect(feature.ok).toBe(true);
      mkdirSync(join(feature.path, "docs"), { recursive: true });
      writeFileSync(join(feature.path, "docs", "feature.md"), "# feature\n");
      git(feature.path, ["add", "docs/feature.md"]);
      git(feature.path, ["commit", "-m", "feature work"]);
      const featureSha = git(feature.path, ["rev-parse", "HEAD"]);
      const oldMainSha = git(root, ["rev-parse", "main"]);

      // Candidate worktree reset to the pre-drift main, as `syncing` leaves it.
      const cand = ensureWorktree(root, "repoos/integrate/T20");
      expect(cand.ok).toBe(true);
      git(cand.path, ["reset", "--hard", "main"]);

      const coordinator = createJobCoordinator(root);
      coordinator.enqueue({ id: "T20", branch: "feat/T20" } as any);
      coordinator.updateJob("T20", {
        phase: "validating",
        startedAt: new Date().toISOString(),
        baseMainSha: oldMainSha,
        branchSha: featureSha,
        candidateSha: oldMainSha,
      });

      // Main advances after the candidate was synced, so validating sees drift.
      mkdirSync(join(root, "docs"), { recursive: true });
      writeFileSync(join(root, "docs", "drift.md"), "# drift\n");
      git(root, ["add", "docs/drift.md"]);
      git(root, ["commit", "-m", "docs: unrelated main advance"]);
      const driftedMainSha = git(root, ["rev-parse", "main"]);
      expect(driftedMainSha).not.toBe(oldMainSha);

      const orchestrator = new CloseOutOrchestrator(
        { root, workDir: "work", cacheDir: ".repoos" } as RepoOSConfig,
        coordinator,
        createRepositoryLock(root),
        createRootLock(root),
      );

      // Re-drive processNext until the job leaves the queue, the way the
      // server's triggerJobProcessing loop does while a job is still pending.
      for (let i = 0; i < 8; i++) {
        const job = coordinator.getJob("T20");
        if (!job || job.phase === "done" || job.phase === "failed") break;
        await orchestrator.processNext();
      }

      const job = coordinator.getJob("T20");
      expect(job?.phase).toBe("done");
      // The whole point: the branch's work must actually be on main, and the
      // recorded candidate must be a real merge — not bare main, which is the
      // `candidateSha === baseMainSha` signature #0389 left behind.
      expect(existsSync(join(root, "docs", "feature.md"))).toBe(true);
      expect(job?.candidateSha).not.toBe(job?.baseMainSha);
    } finally {
      clean();
    }
  }, 30_000);

  it("gives up after repeated validate-time drift instead of revalidating forever", async () => {
    // Same exposure as the publish-time resync (#0386): on a busy board a
    // stream of bookkeeping commits can invalidate every validation window, so
    // the resync must be capped rather than livelocking the job. One drift past
    // the cap must fail with an actionable reason.
    const { root, clean } = makeRepo();
    try {
      const feature = ensureWorktree(root, "feat/T21");
      expect(feature.ok).toBe(true);
      mkdirSync(join(feature.path, "docs"), { recursive: true });
      writeFileSync(join(feature.path, "docs", "feature.md"), "# feature\n");
      git(feature.path, ["add", "docs/feature.md"]);
      git(feature.path, ["commit", "-m", "feature work"]);

      const cand = ensureWorktree(root, "repoos/integrate/T21");
      expect(cand.ok).toBe(true);
      git(cand.path, ["reset", "--hard", "main"]);

      const coordinator = createJobCoordinator(root);
      coordinator.enqueue({ id: "T21", branch: "feat/T21" } as any);
      coordinator.updateJob("T21", {
        phase: "validating",
        startedAt: new Date().toISOString(),
        baseMainSha: git(root, ["rev-parse", "main"]),
        validateDriftCount: 5, // MAX_VALIDATE_DRIFT_RETRIES
      });

      // Main advances, so validating sees drift and would resync once more.
      mkdirSync(join(root, "docs"), { recursive: true });
      writeFileSync(join(root, "docs", "drift.md"), "# drift\n");
      git(root, ["add", "docs/drift.md"]);
      git(root, ["commit", "-m", "docs: unrelated main advance"]);

      const orchestrator = new CloseOutOrchestrator(
        { root, workDir: "work", cacheDir: ".repoos" } as RepoOSConfig,
        coordinator,
        createRepositoryLock(root),
        createRootLock(root),
      );

      const result = await orchestrator.processNext();
      const job = coordinator.getJob("T21");
      expect(result.ok).toBe(false);
      expect(job?.phase).toBe("failed");
      expect(job?.reason).toMatch(/advanced 6 times in a row while validating/i);
      expect(job?.reason).toMatch(/giving up/i);
    } finally {
      clean();
    }
  }, 30_000);
});

describe("validate-phase bookkeeping-only drift does not discard the candidate (#0633, #0637)", () => {
  it("completes with a single validation when main only gains inputs/work bookkeeping", async () => {
    // The #0633 timeline: a close-out's remote validation PASSED (260s), then
    // the server created two tasks from inputs (commits like
    // `inputs(<id>): capture`, `inputs(<id>): resolved to task #0634`). The
    // validate-time drift check had no bookkeeping exemption, so the passing
    // validation was thrown away, the whole gate re-ran on a rebuilt candidate
    // (282s), and the pipeline blew its 6-minute budget. Same class as
    // #0376/#0382, one phase earlier.
    const { root, clean } = makeRepo();
    try {
      const feature = ensureWorktree(root, "feat/T22");
      expect(feature.ok).toBe(true);
      mkdirSync(join(feature.path, "docs"), { recursive: true });
      writeFileSync(join(feature.path, "docs", "feature.md"), "# feature\n");
      git(feature.path, ["add", "docs/feature.md"]);
      git(feature.path, ["commit", "-m", "feature work"]);
      const featureSha = git(feature.path, ["rev-parse", "HEAD"]);
      const oldMainSha = git(root, ["rev-parse", "main"]);

      // Candidate worktree reset to the pre-drift main, as `syncing` leaves it.
      const cand = ensureWorktree(root, "repoos/integrate/T22");
      expect(cand.ok).toBe(true);
      git(cand.path, ["reset", "--hard", "main"]);

      const coordinator = createJobCoordinator(root);
      coordinator.enqueue({ id: "T22", branch: "feat/T22" } as any);
      coordinator.updateJob("T22", {
        phase: "validating",
        startedAt: new Date().toISOString(),
        baseMainSha: oldMainSha,
        branchSha: featureSha,
        candidateSha: oldMainSha,
      });

      // Main advances with ONLY bookkeeping: the server captures an input,
      // resolves it into a task, and stamps an unrelated task file. None of it
      // is code the candidate was validated against.
      mkdirSync(join(root, "inputs"), { recursive: true });
      mkdirSync(join(root, "work"), { recursive: true });
      writeFileSync(join(root, "inputs", "0634-email.md"), "# email\n");
      git(root, ["add", "inputs/0634-email.md"]);
      git(root, ["commit", "-m", "inputs(0634): capture"]);
      writeFileSync(join(root, "work", "0634-email-task.md"), "---\nid: 0634\n---\n");
      git(root, ["add", "work/0634-email-task.md"]);
      git(root, ["commit", "-m", "inputs(0634): resolved to task #0634"]);
      const driftedMainSha = git(root, ["rev-parse", "main"]);
      expect(driftedMainSha).not.toBe(oldMainSha);

      const orchestrator = new CloseOutOrchestrator(
        { root, workDir: "work", cacheDir: ".repoos" } as RepoOSConfig,
        coordinator,
        createRepositoryLock(root),
        createRootLock(root),
      );

      // Re-drive processNext until the job leaves the queue, the way the
      // server's triggerJobProcessing loop does while a job is still pending.
      for (let i = 0; i < 8; i++) {
        const job = coordinator.getJob("T22");
        if (!job || job.phase === "done" || job.phase === "failed") break;
        await orchestrator.processNext();
      }

      const job = coordinator.getJob("T22");
      expect(job?.phase).toBe("done");
      // The whole point: never resynced (a rebuilt candidate re-runs the full
      // gate), never drifted — the candidate validated ONCE, straight through.
      expect(job?.validateDriftCount).toBeUndefined();
      expect(job?.publishDriftCount).toBeUndefined();
      // The recorded base was advanced in place to what the merge landed on,
      // mirroring the publish-time escape hatch.
      expect(job?.baseMainSha).toBe(driftedMainSha);
      // The branch's work actually landed.
      expect(existsSync(join(root, "docs", "feature.md"))).toBe(true);
    } finally {
      clean();
    }
  }, 30_000);

  it("still discards the candidate when a src/ change lands on main mid-validation", async () => {
    // The inverse half of the contract: real code drift is NOT exempt — the
    // candidate is rebuilt and the drift counter increments, so
    // MAX_VALIDATE_DRIFT_RETRIES still bounds it.
    const { root, clean } = makeRepo();
    try {
      const feature = ensureWorktree(root, "feat/T23");
      expect(feature.ok).toBe(true);
      mkdirSync(join(feature.path, "docs"), { recursive: true });
      writeFileSync(join(feature.path, "docs", "feature.md"), "# feature\n");
      git(feature.path, ["add", "docs/feature.md"]);
      git(feature.path, ["commit", "-m", "feature work"]);

      const cand = ensureWorktree(root, "repoos/integrate/T23");
      expect(cand.ok).toBe(true);
      git(cand.path, ["reset", "--hard", "main"]);

      const coordinator = createJobCoordinator(root);
      coordinator.enqueue({ id: "T23", branch: "feat/T23" } as any);
      coordinator.updateJob("T23", {
        phase: "validating",
        startedAt: new Date().toISOString(),
        baseMainSha: git(root, ["rev-parse", "main"]),
      });

      // A competing src/ change lands on main while validating.
      mkdirSync(join(root, "src"), { recursive: true });
      writeFileSync(join(root, "src", "drift.ts"), "export const x = 1;\n");
      git(root, ["add", "src/drift.ts"]);
      git(root, ["commit", "-m", "feat: competing change"]);

      const orchestrator = new CloseOutOrchestrator(
        { root, workDir: "work", cacheDir: ".repoos" } as RepoOSConfig,
        coordinator,
        createRepositoryLock(root),
        createRootLock(root),
      );

      const result = await orchestrator.processNext();

      // Drift branch: resynced, NOT validated in place, and the counter moved.
      expect(result.ok).toBe(false);
      expect(result.reason).toMatch(/main advanced during validation/);
      const job = coordinator.getJob("T23");
      expect(job?.phase).toBe("syncing");
      expect(job?.validateDriftCount).toBe(1);
      expect(job?.baseMainSha).toBeNull();
    } finally {
      clean();
    }
  }, 30_000);
});
