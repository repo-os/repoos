import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  utimesSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { rmFixture } from "./helpers";
import { join, dirname } from "node:path";
import {
  ensureWorktree,
  linkInheritedEnv,
  worktreeStatus,
  worktreeStatusAsync,
  resetWorktree,
  removeWorktree,
  shouldTuneRepoForScaleAtStartup,
  stopFsmonitorDaemon,
  tuneRepoForScale,
  listWorktrees,
  dirtyFiles,
  filterIgnorableMainDirtyPaths,
  isLocalAttachmentPath,
  blockingMainDirtyPaths,
  mainDirtyFilesForCloseOut,
  uncommittedWorkFiles,
  commitDirtyFiles,
  mergeBranch,
  GitDirtyCheckError,
  commitTaskFile,
  branchChangedPaths,
  preflightMerge,
} from "../../core/git.js";
import { worktreesDir } from "../../core/config.js";

function git(root: string, args: string[]): string {
  return execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
}

function makeRepo(): { root: string; clean: () => void } {
  const root = mkdtempSync(join(tmpdir(), "repoos-wt-test-"));
  git(root, ["init", "-q"]);
  git(root, ["config", "user.email", "t@example.com"]);
  git(root, ["config", "user.name", "Test"]);
  git(root, ["commit", "--allow-empty", "-m", "init"]);
  return { root, clean: () => rmFixture(root) };
}

describe("ensureWorktree", () => {
  it("creates a worktree for a new branch without touching the main checkout", () => {
    const { root, clean } = makeRepo();
    try {
      const before = git(root, ["branch", "--show-current"]);

      const res = ensureWorktree(root, "feat/one");

      expect(res.ok).toBe(true);
      expect(res.created).toBe(true);
      expect(res.path).toBe(realpathSync(join(worktreesDir(root), "feat/one")));
      expect(git(root, ["branch", "--show-current"])).toBe(before);
      expect(git(root, ["worktree", "list", "--porcelain"])).toContain(res.path);
    } finally {
      clean();
    }
  });

  it("includes git's stderr in the failure reason (#0584)", () => {
    const { root, clean } = makeRepo();
    try {
      const res = ensureWorktree(root, "bad..name");

      expect(res.ok).toBe(false);
      expect(res.reason).toMatch(/^could not create worktree: .*not a valid branch name/);
    } finally {
      clean();
    }
  });

  it("is idempotent: a second call reuses the same worktree path", () => {
    const { root, clean } = makeRepo();
    try {
      const first = ensureWorktree(root, "feat/one");
      expect(first.ok).toBe(true);

      const second = ensureWorktree(root, "feat/one");

      expect(second.ok).toBe(true);
      expect(second.created).toBe(false);
      expect(second.path).toBe(first.path);
    } finally {
      clean();
    }
  });

  it("reuses an existing worktree for a branch, even on the second start", () => {
    const { root, clean } = makeRepo();
    try {
      const created = ensureWorktree(root, "feat/one");
      expect(created.created).toBe(true);

      const again = ensureWorktree(root, "feat/one");

      expect(again.created).toBe(false);
      expect(again.path).toBe(created.path);
      expect(git(root, ["worktree", "list"]).split("\n").filter(Boolean)).toHaveLength(2);
    } finally {
      clean();
    }
  });

  it("returns the main checkout when the branch is already checked out there", () => {
    const { root, clean } = makeRepo();
    try {
      git(root, ["checkout", "-b", "feat/current"]);

      const res = ensureWorktree(root, "feat/current");

      expect(res.ok).toBe(true);
      expect(res.created).toBe(false);
      expect(res.path).toBe(root);
      expect(git(root, ["branch", "--show-current"])).toBe("feat/current");
    } finally {
      clean();
    }
  });

  it("heals a worktree cut before the task's own file landed on main", () => {
    // Reproduces the #0151 incident: a worktree/branch got created (or was
    // left over from an earlier aborted start) from a main HEAD that
    // predates the task file's own commit. Once that worktree exists,
    // reuse alone never notices the task file is missing — every future
    // start/resume would hand the agent (and finalization) a worktree
    // without the very file it's supposed to work from.
    const { root, clean } = makeRepo();
    try {
      const wt = ensureWorktree(root, "feat/late-task");
      expect(wt.created).toBe(true);

      // The task file lands on main AFTER the worktree already exists.
      const taskRel = "work/0151-example.md";
      mkdirSync(join(root, "work"), { recursive: true });
      writeFileSync(join(root, taskRel), "status: active\n");
      git(root, ["add", "--", taskRel]);
      git(root, ["commit", "-m", "docs(0151): add task"]);
      expect(existsSync(join(wt.path, taskRel))).toBe(false);

      const resumed = ensureWorktree(root, "feat/late-task", taskRel);

      expect(resumed.ok).toBe(true);
      expect(resumed.created).toBe(false);
      expect(resumed.path).toBe(wt.path);
      expect(existsSync(join(resumed.path, taskRel))).toBe(true);
      expect(readFileSync(join(resumed.path, taskRel), "utf8")).toBe("status: active\n");
      // Healed as a real commit on the worktree's branch, not a dirty file.
      expect(git(resumed.path, ["status", "--porcelain", "--", taskRel])).toBe("");
    } finally {
      clean();
    }
  });

  it("does not touch a worktree that already has its own copy of the task file", () => {
    const { root, clean } = makeRepo();
    try {
      const taskRel = "work/0002-example.md";
      mkdirSync(join(root, "work"), { recursive: true });
      writeFileSync(join(root, taskRel), "status: ready\n");
      git(root, ["add", "--", taskRel]);
      git(root, ["commit", "-m", "docs(0002): add task"]);

      const wt = ensureWorktree(root, "feat/has-file", taskRel);
      expect(wt.created).toBe(true);
      // The worktree's own copy diverges from main after the branch is cut —
      // this must never be overwritten by the heal.
      writeFileSync(join(wt.path, taskRel), "status: active\n");
      git(wt.path, ["add", "--", taskRel]);
      git(wt.path, ["commit", "-m", "docs(0002): update task"]);

      const resumed = ensureWorktree(root, "feat/has-file", taskRel);

      expect(readFileSync(join(resumed.path, taskRel), "utf8")).toBe("status: active\n");
    } finally {
      clean();
    }
  });

  it("fails soft when the directory is not a git repository", () => {
    const root = mkdtempSync(join(tmpdir(), "repoos-wt-nogit-"));

    try {
      const res = ensureWorktree(root, "feat/one");

      expect(res.ok).toBe(false);
      expect(res.created).toBe(false);
      expect(res.reason).toMatch(/not a git repository/i);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

/**
 * `.env` inheritance is opt-in per repo (#0373): a repo with
 * `[worktrees] inheritEnv = true` gets the main checkout's gitignored `.env`
 * symlinked into each task worktree, so a worktree-local preview that needs
 * local secrets can boot. Off by default — no worktree behavior changes.
 */
describe("ensureWorktree .env inheritance (#0373)", () => {
  // Opt a repo in AND make sure `.env` is gitignored — both are prerequisites:
  // `linkInheritedEnv` refuses to link a secret into a committable path.
  function optIn(root: string): void {
    writeFileSync(join(root, ".gitignore"), ".env\n");
    writeFileSync(join(root, "repoos.toml"), "[worktrees]\ninheritEnv = true\n");
    git(root, ["add", ".gitignore", "repoos.toml"]);
    git(root, ["commit", "-m", "opt in to worktree .env"]);
  }

  it("does not link .env by default, even when the main checkout has one", () => {
    const { root, clean } = makeRepo();
    try {
      writeFileSync(join(root, ".env"), "SECRET=1\n");

      const wt = ensureWorktree(root, "feat/no-env");

      expect(wt.ok).toBe(true);
      expect(existsSync(join(wt.path, ".env"))).toBe(false);
    } finally {
      clean();
    }
  });

  it("symlinks the main checkout's .env when the repo opts in", () => {
    const { root, clean } = makeRepo();
    try {
      optIn(root);
      writeFileSync(join(root, ".env"), "REPOOS_RESEND_API_KEY=secret\n");

      const wt = ensureWorktree(root, "feat/with-env");

      const wtEnv = join(wt.path, ".env");
      expect(lstatSync(wtEnv).isSymbolicLink()).toBe(true);
      expect(readFileSync(wtEnv, "utf8")).toBe("REPOOS_RESEND_API_KEY=secret\n");
      // One source of truth: a later change to the main file is visible.
      writeFileSync(join(root, ".env"), "REPOOS_RESEND_API_KEY=updated\n");
      expect(readFileSync(wtEnv, "utf8")).toContain("updated");
    } finally {
      clean();
    }
  });

  it("stays a silent no-op when opted in but the main checkout has no .env", () => {
    const { root, clean } = makeRepo();
    try {
      optIn(root);

      const wt = ensureWorktree(root, "feat/missing-env");

      expect(wt.ok).toBe(true);
      expect(existsSync(join(wt.path, ".env"))).toBe(false);
    } finally {
      clean();
    }
  });

  it("refuses to link when the repo has not gitignored .env", () => {
    const { root, clean } = makeRepo();
    try {
      // Opted in, but `.gitignore` does not cover `.env`: linking would put a
      // secret in a committable path, so it is skipped rather than risk it.
      writeFileSync(join(root, "repoos.toml"), "[worktrees]\ninheritEnv = true\n");
      writeFileSync(join(root, ".env"), "SECRET=1\n");

      const wt = ensureWorktree(root, "feat/unguarded-env");

      expect(existsSync(join(wt.path, ".env"))).toBe(false);
      expect(git(wt.path, ["status", "--porcelain"])).toBe("");
    } finally {
      clean();
    }
  });

  it("links the opt-in .env when an existing worktree is reused", () => {
    const { root, clean } = makeRepo();
    try {
      writeFileSync(join(root, ".gitignore"), ".env\n");
      git(root, ["add", ".gitignore"]);
      git(root, ["commit", "-m", "ignore .env"]);
      const wt = ensureWorktree(root, "feat/reuse-env");
      expect(existsSync(join(wt.path, ".env"))).toBe(false);

      // Opt in only after the worktree already exists.
      writeFileSync(join(root, "repoos.toml"), "[worktrees]\ninheritEnv = true\n");
      writeFileSync(join(root, ".env"), "KEY=value\n");

      const again = ensureWorktree(root, "feat/reuse-env");

      expect(again.created).toBe(false);
      expect(lstatSync(join(again.path, ".env")).isSymbolicLink()).toBe(true);
    } finally {
      clean();
    }
  });

  it("repairs a lost link when called directly (the preview path's use)", () => {
    const { root, clean } = makeRepo();
    try {
      optIn(root);
      writeFileSync(join(root, ".env"), "SECRET=1\n");
      const wt = ensureWorktree(root, "feat/preview-repair");
      const wtEnv = join(wt.path, ".env");
      expect(lstatSync(wtEnv).isSymbolicLink()).toBe(true);

      // Simulate the link being lost (a `git clean`, or a worktree cut before
      // the repo opted in): a preview request repairs it without a task start.
      rmSync(wtEnv);
      linkInheritedEnv(root, wt.path);

      expect(lstatSync(wtEnv).isSymbolicLink()).toBe(true);
      expect(readFileSync(wtEnv, "utf8")).toBe("SECRET=1\n");
    } finally {
      clean();
    }
  });

  it("repoints a dangling link instead of failing with EEXIST", () => {
    const { root, clean } = makeRepo();
    try {
      optIn(root);
      writeFileSync(join(root, ".env"), "FRESH=1\n");
      const wt = ensureWorktree(root, "feat/dangling-env");
      const wtEnv = join(wt.path, ".env");

      // Replace the good link with one pointing at a file that no longer
      // exists — a dangling symlink the old existsSync check could not see.
      rmSync(wtEnv);
      symlinkSync(join(root, "gone.env"), wtEnv, "file");
      expect(existsSync(wtEnv)).toBe(false);

      linkInheritedEnv(root, wt.path);

      expect(lstatSync(wtEnv).isSymbolicLink()).toBe(true);
      expect(readFileSync(wtEnv, "utf8")).toBe("FRESH=1\n");
    } finally {
      clean();
    }
  });

  it("keeps the inherited .env gitignored in the worktree", () => {
    const { root, clean } = makeRepo();
    try {
      optIn(root);
      writeFileSync(join(root, ".env"), "SECRET=1\n");

      const wt = ensureWorktree(root, "feat/ignored-env");

      expect(lstatSync(join(wt.path, ".env")).isSymbolicLink()).toBe(true);
      expect(git(wt.path, ["check-ignore", ".env"])).toBe(".env");
      expect(git(wt.path, ["status", "--porcelain"])).toBe("");
    } finally {
      clean();
    }
  });
});

describe("worktreeStatus", () => {
  it("reports no worktree when the branch has none", () => {
    const { root, clean } = makeRepo();
    try {
      expect(worktreeStatus(root, "feat/ghost")).toEqual({ path: null, dirty: false });
    } finally {
      clean();
    }
  });

  it("reports the path and a clean state for a fresh linked worktree", () => {
    const { root, clean } = makeRepo();
    try {
      const wt = ensureWorktree(root, "feat/one");
      expect(wt.ok).toBe(true);

      const status = worktreeStatus(root, "feat/one");

      expect(status.path).toBe(wt.path);
      expect(status.dirty).toBe(false);
    } finally {
      clean();
    }
  });

  it("marks the worktree dirty when it has uncommitted changes", () => {
    const { root, clean } = makeRepo();
    try {
      const wt = ensureWorktree(root, "feat/one");
      writeFileSync(join(wt.path, "work-in-progress.txt"), "draft\n");

      const status = worktreeStatus(root, "feat/one");

      expect(status.path).toBe(wt.path);
      expect(status.dirty).toBe(true);
    } finally {
      clean();
    }
  });

  it("marks the worktree dirty when the branch has commits ahead of base", () => {
    const { root, clean } = makeRepo();
    try {
      const wt = ensureWorktree(root, "feat/one");
      writeFileSync(join(wt.path, "committed.txt"), "done\n");
      git(wt.path, ["add", "-A"]);
      git(wt.path, ["commit", "-m", "work"]);

      const status = worktreeStatus(root, "feat/one");

      expect(status.dirty).toBe(true);
    } finally {
      clean();
    }
  });

  it("never treats the main checkout as a task worktree", () => {
    const { root, clean } = makeRepo();
    try {
      git(root, ["checkout", "-b", "feat/current"]);

      expect(worktreeStatus(root, "feat/current")).toEqual({ path: null, dirty: false });
    } finally {
      clean();
    }
  });
});

describe("resetWorktree", () => {
  it("removes the worktree and branch so the next ensure creates a clean one", () => {
    const { root, clean } = makeRepo();
    try {
      const wt = ensureWorktree(root, "feat/one");
      writeFileSync(join(wt.path, "work-in-progress.txt"), "draft\n");
      expect(worktreeStatus(root, "feat/one").dirty).toBe(true);

      expect(resetWorktree(root, "feat/one")).toBe(true);

      expect(worktreeStatus(root, "feat/one")).toEqual({ path: null, dirty: false });
      const fresh = ensureWorktree(root, "feat/one");
      expect(fresh.ok).toBe(true);
      expect(fresh.created).toBe(true);
      expect(worktreeStatus(root, "feat/one").dirty).toBe(false);
    } finally {
      clean();
    }
  });

  it("is a no-op success when the branch has no worktree or branch", () => {
    const { root, clean } = makeRepo();
    try {
      expect(resetWorktree(root, "feat/ghost")).toBe(true);
    } finally {
      clean();
    }
  });

  it("refuses to reset the main checkout", () => {
    const { root, clean } = makeRepo();
    try {
      const branch = git(root, ["branch", "--show-current"]);

      expect(resetWorktree(root, branch)).toBe(false);
    } finally {
      clean();
    }
  });
});

describe("shouldTuneRepoForScaleAtStartup", () => {
  it("allows tuning only on the main checkout when enabled", () => {
    const { root, clean } = makeRepo();
    try {
      const wt = ensureWorktree(root, "feat/tune-gate");
      expect(shouldTuneRepoForScaleAtStartup({ root, tuneForScale: true })).toBe(true);
      expect(shouldTuneRepoForScaleAtStartup({ root: wt.path, tuneForScale: true })).toBe(false);
      expect(
        shouldTuneRepoForScaleAtStartup({
          root,
          tuneForScale: true,
          previewChild: true,
        }),
      ).toBe(false);
      expect(
        shouldTuneRepoForScaleAtStartup({
          root,
          tuneForScale: true,
          previewOverrides: true,
        }),
      ).toBe(false);
      expect(shouldTuneRepoForScaleAtStartup({ root, tuneForScale: false })).toBe(false);
      expect(shouldTuneRepoForScaleAtStartup({ root })).toBe(false);
    } finally {
      clean();
    }
  });
});

describe("tuneRepoForScale", () => {
  it("preserves explicit false values and only defaults unset keys", () => {
    const { root, clean } = makeRepo();
    try {
      git(root, ["config", "core.fsmonitor", "false"]);
      git(root, ["config", "core.untrackedCache", "false"]);
      tuneRepoForScale(root);
      expect(git(root, ["config", "--get", "core.fsmonitor"])).toBe("false");
      expect(git(root, ["config", "--get", "core.untrackedCache"])).toBe("false");
      git(root, ["config", "--unset", "core.fsmonitor"]);
      git(root, ["config", "--unset", "core.untrackedCache"]);
      tuneRepoForScale(root, false);
      expect(() => git(root, ["config", "--get", "core.fsmonitor"])).toThrow();
      tuneRepoForScale(root);
      expect(git(root, ["config", "--get", "core.fsmonitor"])).toBe("true");
    } finally {
      // `tuneRepoForScale` may have started a real daemon for this fixture;
      // stop it before deleting the checkout so the suite leaves none behind.
      stopFsmonitorDaemon(root);
      clean();
    }
  });
});

describe("removeWorktree", () => {
  it("stops fsmonitor when a clean worktree is removed", () => {
    const { root, clean } = makeRepo();
    try {
      git(root, ["config", "core.fsmonitor", "true"]);
      const wt = ensureWorktree(root, "feat/fsmonitor-stop");
      const stopped: string[] = [];
      expect(
        removeWorktree(root, "feat/fsmonitor-stop", {
          stopFsmonitor: (path) => stopped.push(path),
        }),
      ).toBe(true);
      expect(stopped).toEqual([wt.path]);
    } finally {
      clean();
    }
  });

  it("stops a daemon even when fsmonitor is disabled or unset", () => {
    const { root, clean } = makeRepo();
    try {
      const off = ensureWorktree(root, "feat/fsmonitor-off");
      const stopped: string[] = [];
      expect(
        removeWorktree(root, "feat/fsmonitor-off", {
          stopFsmonitor: (path) => stopped.push(path),
        }),
      ).toBe(true);
      expect(stopped).toEqual([off.path]);

      git(root, ["config", "core.fsmonitor", "false"]);
      const explicitOff = ensureWorktree(root, "feat/fsmonitor-explicit-off");
      expect(
        removeWorktree(root, "feat/fsmonitor-explicit-off", {
          stopFsmonitor: (path) => stopped.push(path),
        }),
      ).toBe(true);
      expect(stopped).toEqual([off.path, explicitOff.path]);
    } finally {
      clean();
    }
  });

  it("stops fsmonitor with the checkout as cwd using the supplied git runner", () => {
    const calls: unknown[][] = [];
    stopFsmonitorDaemon("/tmp/checkout", ((...args: unknown[]) => {
      calls.push(args);
      return {} as never;
    }) as never);
    expect(calls[0]?.[0]).toBe("git");
    expect(calls[0]?.[1]).toEqual(["fsmonitor--daemon", "stop"]);
    expect((calls[0]?.[2] as { cwd: string }).cwd).toBe("/tmp/checkout");
  });

  it("leaves a dirty worktree's daemon alone when removal is refused", () => {
    const { root, clean } = makeRepo();
    try {
      git(root, ["config", "core.fsmonitor", "true"]);
      const wt = ensureWorktree(root, "feat/fsmonitor-dirty");
      writeFileSync(join(wt.path, "scratch.txt"), "uncommitted\n");
      const stopped: string[] = [];
      expect(
        removeWorktree(root, "feat/fsmonitor-dirty", {
          stopFsmonitor: (path) => stopped.push(path),
        }),
      ).toBe(false);
      expect(stopped).toEqual([]);
      expect(existsSync(join(wt.path, "scratch.txt"))).toBe(true);
    } finally {
      clean();
    }
  });

  it("heals a worktree whose directory was deleted out from under it", () => {
    const { root, clean } = makeRepo();
    try {
      const wt = ensureWorktree(root, "feat/one");
      rmSync(wt.path, { recursive: true, force: true });
      // Metadata is still registered until something prunes it.
      expect(listWorktrees(root).some((w) => w.branch === "feat/one")).toBe(true);

      expect(removeWorktree(root, "feat/one")).toBe(true);
      expect(listWorktrees(root).some((w) => w.branch === "feat/one")).toBe(false);
    } finally {
      clean();
    }
  });

  it("is a no-op success when the branch has no worktree", () => {
    const { root, clean } = makeRepo();
    try {
      expect(removeWorktree(root, "feat/ghost")).toBe(true);
    } finally {
      clean();
    }
  });

  it("refuses to remove the main checkout", () => {
    const { root, clean } = makeRepo();
    try {
      const branch = git(root, ["branch", "--show-current"]);
      expect(removeWorktree(root, branch)).toBe(false);
      expect(existsSync(join(root, ".git"))).toBe(true);
    } finally {
      clean();
    }
  });

  it("refuses a worktree with a modified tracked file and keeps it on disk (#0512)", () => {
    const { root, clean } = makeRepo();
    try {
      const wt = ensureWorktree(root, "feat/one");
      writeFileSync(join(root, "seed.txt"), "v1\n");
      git(root, ["add", "seed.txt"]);
      git(root, ["commit", "-m", "seed"]);
      git(wt.path, ["merge", "--ff-only", "main"]);
      writeFileSync(join(wt.path, "seed.txt"), "uncommitted edit\n");

      expect(removeWorktree(root, "feat/one")).toBe(false);

      // Nothing was deleted — not the directory, not the file, not the branch.
      expect(existsSync(join(wt.path, "seed.txt"))).toBe(true);
      expect(readFileSync(join(wt.path, "seed.txt"), "utf8")).toBe("uncommitted edit\n");
      expect(listWorktrees(root).some((w) => w.branch === "feat/one")).toBe(true);
      expect(git(root, ["branch", "--list", "feat/one"])).toContain("feat/one");
    } finally {
      clean();
    }
  });

  it("refuses a worktree with an untracked file and keeps it (#0512)", () => {
    const { root, clean } = makeRepo();
    try {
      const wt = ensureWorktree(root, "feat/one");
      writeFileSync(join(wt.path, "scratch.txt"), "untracked\n");

      expect(removeWorktree(root, "feat/one")).toBe(false);

      expect(existsSync(join(wt.path, "scratch.txt"))).toBe(true);
      expect(listWorktrees(root).some((w) => w.branch === "feat/one")).toBe(true);
    } finally {
      clean();
    }
  });

  it("removes a worktree holding only ignored files, unforced (#0512)", () => {
    // The normal case: a task worktree carries `dist/` and `node_modules/`,
    // both gitignored. Not forcing must not make ordinary cleanup fail.
    const { root, clean } = makeRepo();
    try {
      const wt = ensureWorktree(root, "feat/one");
      writeFileSync(join(wt.path, ".gitignore"), "dist/\nnode_modules/\n");
      git(wt.path, ["add", ".gitignore"]);
      git(wt.path, ["commit", "-m", "ignore build output"]);
      mkdirSync(join(wt.path, "dist"));
      mkdirSync(join(wt.path, "node_modules"));
      writeFileSync(join(wt.path, "dist", "app.js"), "built\n");
      writeFileSync(join(wt.path, "node_modules", "dep.js"), "vendored\n");

      expect(removeWorktree(root, "feat/one")).toBe(true);

      expect(existsSync(wt.path)).toBe(false);
      expect(listWorktrees(root).some((w) => w.branch === "feat/one")).toBe(false);
    } finally {
      clean();
    }
  });

  it("removes a dirty worktree only with force: true (#0512)", () => {
    const { root, clean } = makeRepo();
    try {
      const wt = ensureWorktree(root, "feat/one");
      writeFileSync(join(wt.path, "scratch.txt"), "untracked\n");

      expect(removeWorktree(root, "feat/one", { force: true })).toBe(true);

      expect(existsSync(wt.path)).toBe(false);
      expect(listWorktrees(root).some((w) => w.branch === "feat/one")).toBe(false);
    } finally {
      clean();
    }
  });

  it("keeps a half-deleted worktree's leftovers when a non-forced removal cannot tell it is clean", () => {
    // Stale registration + a directory git cannot read a status from: the
    // `rm -rf` fallback is skipped, because "unknown" is not "nothing to lose".
    const { root, clean } = makeRepo();
    try {
      const wt = ensureWorktree(root, "feat/one");
      rmSync(join(wt.path, ".git"), { recursive: true, force: true });
      writeFileSync(join(wt.path, "leftover.txt"), "unreadable checkout\n");

      expect(removeWorktree(root, "feat/one")).toBe(false);

      expect(existsSync(join(wt.path, "leftover.txt"))).toBe(true);
    } finally {
      clean();
    }
  });

  it("refuses a half-removed worktree with only HEAD-present deletions, then force removes (#0609)", () => {
    const { root, clean } = makeRepo();
    try {
      const wt = ensureWorktree(root, "feat/one");
      for (const name of ["a.txt", "b.txt", "c.txt"]) {
        writeFileSync(join(wt.path, name), `${name}\n`);
        git(wt.path, ["add", name]);
      }
      git(wt.path, ["commit", "-m", "tracked files"]);
      git(root, ["merge", "--no-ff", "-m", "merge feat/one", "feat/one"]);

      rmSync(join(wt.path, "a.txt"));
      rmSync(join(wt.path, "b.txt"));

      expect(removeWorktree(root, "feat/one")).toBe(false);
      expect(removeWorktree(root, "feat/one", { force: true })).toBe(true);
      expect(listWorktrees(root).some((w) => w.branch === "feat/one")).toBe(false);
    } finally {
      clean();
    }
  });
});

describe("uncommittedWorkFiles (#0609)", () => {
  it("omits worktree-only deletions for paths still at branch HEAD when asked", async () => {
    const { root, clean } = makeRepo();
    try {
      const wt = ensureWorktree(root, "feat/one");
      writeFileSync(join(wt.path, "keep.txt"), "v1\n");
      git(wt.path, ["add", "keep.txt"]);
      git(wt.path, ["commit", "-m", "add keep"]);
      rmSync(join(wt.path, "keep.txt"));

      expect(await dirtyFiles(wt.path)).toContain("keep.txt");
      expect(await uncommittedWorkFiles(wt.path)).toContain("keep.txt");
      expect(
        await uncommittedWorkFiles(wt.path, {}, { omitWorktreeDeletionsPresentAtRef: "feat/one" }),
      ).toEqual([]);
    } finally {
      clean();
    }
  });

  it("still reports a real modification when omitting HEAD deletions", async () => {
    const { root, clean } = makeRepo();
    try {
      const wt = ensureWorktree(root, "feat/one");
      writeFileSync(join(wt.path, "keep.txt"), "v1\n");
      git(wt.path, ["add", "keep.txt"]);
      git(wt.path, ["commit", "-m", "add keep"]);
      writeFileSync(join(wt.path, "keep.txt"), "dirty\n");

      expect(
        await uncommittedWorkFiles(wt.path, {}, { omitWorktreeDeletionsPresentAtRef: "feat/one" }),
      ).toContain("keep.txt");
    } finally {
      clean();
    }
  });
});

describe("uncommittedWorkFiles ignores RepoOS-provisioned paths (#1135)", () => {
  /**
   * A worktree whose branch predates main's `.env` ignore rule — the shape a
   * stalled removal leaves behind (main's ignore rules gone from the tree while
   * the `.env` symlink RepoOS provisioned stays). `git status` there reports
   * `?? .env` even though main ignores it and the link is RepoOS's own.
   */
  function setup(root: string, branch: string): string {
    writeFileSync(join(root, "tracked.local"), "tracked\n");
    writeFileSync(join(root, "README.md"), "hi\n");
    git(root, ["add", "README.md", "tracked.local"]);
    git(root, ["commit", "-m", "base"]);
    const wt = ensureWorktree(root, branch);
    expect(wt.ok).toBe(true);
    // Main moves ahead with the ignore rules and the real file they cover.
    writeFileSync(join(root, ".gitignore"), ".env\n*.local\nlocal-only.log\n");
    writeFileSync(join(root, ".env"), "SECRET=1\n");
    git(root, ["add", ".gitignore"]);
    git(root, ["commit", "-m", "ignore local files"]);
    // Exactly what `linkInheritedEnv` creates for an opted-in repo.
    symlinkSync(join(root, ".env"), join(wt.path, ".env"), "file");
    return wt.path;
  }

  it("drops the inherited .env symlink but keeps a real uncommitted file", async () => {
    const { root, clean } = makeRepo();
    try {
      const wtPath = setup(root, "feat/env");
      writeFileSync(join(wtPath, "real-work.txt"), "not committed\n");

      // The bug: close-out saw the RepoOS-created link as leftover work.
      expect(await uncommittedWorkFiles(wtPath)).toEqual([".env", "real-work.txt"]);
      expect(await uncommittedWorkFiles(wtPath, {}, { ignoreProvisionedFromMain: root })).toEqual([
        "real-work.txt",
      ]);
    } finally {
      clean();
    }
  });

  it("drops an untracked path main already gitignores", async () => {
    const { root, clean } = makeRepo();
    try {
      const wtPath = setup(root, "feat/ignored");
      writeFileSync(join(wtPath, "local-only.log"), "scratch\n");

      expect(await uncommittedWorkFiles(wtPath)).toEqual([".env", "local-only.log"]);
      expect(await uncommittedWorkFiles(wtPath, {}, { ignoreProvisionedFromMain: root })).toEqual(
        [],
      );
    } finally {
      clean();
    }
  });

  it("keeps a symlink that points somewhere other than main", async () => {
    const { root, clean } = makeRepo();
    try {
      const wtPath = setup(root, "feat/own-link");
      writeFileSync(join(wtPath, "own-target.txt"), "task data\n");
      symlinkSync(join(wtPath, "own-target.txt"), join(wtPath, "own-link"), "file");

      const files = await uncommittedWorkFiles(wtPath, {}, { ignoreProvisionedFromMain: root });
      expect(files).toContain("own-link");
      expect(files).toContain("own-target.txt");
      expect(files).not.toContain(".env");
    } finally {
      clean();
    }
  });

  it("keeps a tracked modification even when main's ignore rules match it", async () => {
    const { root, clean } = makeRepo();
    try {
      const wtPath = setup(root, "feat/tracked");
      writeFileSync(join(wtPath, "tracked.local"), "changed\n");

      // Only untracked paths can be provisioned; a tracked edit is always work.
      expect(await uncommittedWorkFiles(wtPath, {}, { ignoreProvisionedFromMain: root })).toEqual([
        "tracked.local",
      ]);
    } finally {
      clean();
    }
  });
});

describe("main dirty paths for close-out (#0713)", () => {
  it("treats live task markdown as non-blocking, but not source/config/reports (#1020)", () => {
    expect(
      blockingMainDirtyPaths(["work/1015-a.md", "work/1017-b.md"], { workDir: "work" }),
    ).toEqual([]);
    expect(
      blockingMainDirtyPaths(
        [
          "work/1015-a.md",
          "src/a.ts",
          "repoos.toml",
          "work/reports/1015/round-1.json",
          "reminders/0001-a.md",
          "stories/launch.md",
        ],
        { workDir: "work" },
      ),
    ).toEqual([
      "src/a.ts",
      "work/reports/1015/round-1.json",
      "reminders/0001-a.md",
      "stories/launch.md",
    ]);
    expect(
      blockingMainDirtyPaths(["repoos.toml"], { workDir: "work" }, { repoosTomlUnparseable: true }),
    ).toEqual(["repoos.toml"]);
    // A custom work dir still resolves task markdown, never a nested `.md`.
    expect(
      blockingMainDirtyPaths(["repoos/work/1-a.md", "repoos/work/.attachments/1/a.png"], {
        workDir: "repoos/work",
      }),
    ).toEqual(["repoos/work/.attachments/1/a.png"]);
  });

  it("recognizes attachment trees under configurable work and inputs dirs", () => {
    expect(isLocalAttachmentPath("work/.attachments/0713/shots/a.png")).toBe(true);
    expect(isLocalAttachmentPath("inputs/.attachments/in-1/shot.png")).toBe(true);
    expect(
      isLocalAttachmentPath("repoos/work/.attachments/1/a.png", { workDir: "repoos/work" }),
    ).toBe(true);
    expect(isLocalAttachmentPath("work/0713.md")).toBe(false);
    expect(isLocalAttachmentPath("src/foo.ts")).toBe(false);
  });

  it("mainDirtyFilesForCloseOut omits cache and attachment churn", async () => {
    const { root, clean } = makeRepo();
    try {
      mkdirSync(join(root, "work", ".attachments", "0999", "shots"), { recursive: true });
      writeFileSync(join(root, "work", ".attachments", "0999", "shots", "default-1.png"), "png");
      mkdirSync(join(root, "inputs", ".attachments", "in-1"), { recursive: true });
      writeFileSync(join(root, "inputs", ".attachments", "in-1", "dark.png"), "png");
      mkdirSync(join(root, ".repoos", "logs"), { recursive: true });
      writeFileSync(join(root, ".repoos", "logs", "system.log"), "log\n");
      writeFileSync(join(root, "blocking.txt"), "real work\n");

      const raw = await dirtyFiles(root, { untrackedFiles: "all" });
      expect(raw).toContain("work/.attachments/0999/shots/default-1.png");
      expect(raw).toContain("blocking.txt");

      const filtered = filterIgnorableMainDirtyPaths(raw, {
        workDir: "work",
        inputsDir: "inputs",
        cacheDir: ".repoos",
      });
      expect(filtered).toEqual(["blocking.txt"]);

      expect(
        await mainDirtyFilesForCloseOut(root, { workDir: "work", inputsDir: "inputs" }),
      ).toEqual(["blocking.txt"]);
    } finally {
      clean();
    }
  });

  it("omits repoos.toml when the only change is an automatic usage pause (#0998)", async () => {
    const { root, clean } = makeRepo();
    try {
      const head = `maxActiveTasks = 2\n\n[[budget.allowlist]]\ncli = "opencode"\nmodels = ["go"]\n`;
      writeFileSync(join(root, "repoos.toml"), head);
      git(root, ["add", "repoos.toml"]);
      git(root, ["commit", "-m", "config"]);

      writeFileSync(
        join(root, "repoos.toml"),
        `${head}pausedModels = [{ model = "go", pausedReason = "out of usage since 10:30" }]\n`,
      );
      expect(await mainDirtyFilesForCloseOut(root)).toEqual([]);

      writeFileSync(join(root, "repoos.toml"), `maxActiveTasks = 4\n\n${head}`);
      expect(await mainDirtyFilesForCloseOut(root)).toEqual(["repoos.toml"]);

      writeFileSync(
        join(root, "repoos.toml"),
        `${head}paused = true\npausedReason = "shipping"\npausedModels = [{ model = "go", pausedReason = "out of usage since 10:30" }]\n`,
      );
      expect(await mainDirtyFilesForCloseOut(root)).toEqual(["repoos.toml"]);

      writeFileSync(join(root, "repoos.toml"), "[[budget.allowlist\n");
      expect(await mainDirtyFilesForCloseOut(root)).toEqual(["repoos.toml"]);

      writeFileSync(join(root, "repoos.toml"), `${head}notARealSetting = true\n`);
      expect(await mainDirtyFilesForCloseOut(root)).toEqual(["repoos.toml"]);

      writeFileSync(join(root, "repoos.toml"), `# human note\n${head}`);
      expect(await mainDirtyFilesForCloseOut(root)).toEqual(["repoos.toml"]);

      writeFileSync(join(root, "src-wip.ts"), "export {}\n");
      writeFileSync(join(root, "repoos.toml"), head);
      expect(await mainDirtyFilesForCloseOut(root)).toEqual(["src-wip.ts"]);
    } finally {
      clean();
    }
  });

  it("ignores only appended watchdog check-wait bookkeeping in tracked task files", async () => {
    const { root, clean } = makeRepo();
    try {
      mkdirSync(join(root, "work"), { recursive: true });
      const path = join(root, "work", "0999-watchdog-task.md");
      const initial = `---\nid: "0999"\ntitle: Watchdog task\nneeds_input: false\n---\n\n## Activity\n\n- 2026-11-01T00:00:00Z · created · user\n`;
      writeFileSync(path, initial);
      git(root, ["add", "work/0999-watchdog-task.md"]);
      git(root, ["commit", "-m", "seed task"]);

      writeFileSync(
        path,
        `---\nid: "0999"\ntitle: Watchdog task\nneeds_input: true\nneeds_input_reason: check-wait\nneeds_input_detail: "waiting: checks for 10 minutes"\nupdated_at: "2026-11-01T00:10:00Z"\n---\n\n## Activity\n\n- 2026-11-01T00:00:00Z · created · user\n- 2026-11-01T00:10:00Z · watchdog: check wait escalated · waiting: checks for 10 minutes · next step: investigate the abnormal wait; the flag clears when the check starts\n`,
      );
      expect(await mainDirtyFilesForCloseOut(root)).toEqual([]);

      writeFileSync(
        path,
        `---\nid: "0999"\ntitle: Human edit\nneeds_input: true\nneeds_input_reason: check-wait\nneeds_input_detail: "waiting: checks for 10 minutes"\nupdated_at: "2026-11-01T00:10:00Z"\n---\n\n## Activity\n\n- 2026-11-01T00:00:00Z · created · user\n- 2026-11-01T00:10:00Z · watchdog: check wait escalated · waiting: checks for 10 minutes · next step: investigate the abnormal wait; the flag clears when the check starts\n`,
      );
      expect(await mainDirtyFilesForCloseOut(root)).toEqual(["work/0999-watchdog-task.md"]);

      writeFileSync(
        path,
        `---\nid: "0999"\ntitle: Human edit\ncustom_machine_field: yes\nneeds_input: true\nneeds_input_reason: check-wait\nneeds_input_detail: "waiting: checks for 10 minutes"\nupdated_at: "2026-11-01T00:10:00Z"\n---\n\n## Activity\n\n- 2026-11-01T00:00:00Z · created · user\n- 2026-11-01T00:10:00Z · watchdog: check wait escalated · waiting: checks for 10 minutes · next step: investigate the abnormal wait; the flag clears when the check starts\n`,
      );
      expect(await mainDirtyFilesForCloseOut(root)).toEqual(["work/0999-watchdog-task.md"]);

      writeFileSync(
        path,
        `---\nid: "0999"\ntitle: Human edit\nneeds_input: true\nneeds_input_reason: check-wait\nneeds_input_detail: "waiting: checks for 10 minutes"\nupdated_at: "2026-11-01T00:10:00Z"\n---\n\n## Activity\n\n- 2026-11-01T00:00:00Z · created · user\n- 2026-11-01T00:10:00Z · watchdog: check wait escalated · waiting: checks for 10 minutes · next step: investigate the abnormal wait; the flag clears when the check starts\n- 2026-11-01T00:11:00Z · human note\n`,
      );
      expect(await mainDirtyFilesForCloseOut(root)).toEqual(["work/0999-watchdog-task.md"]);

      writeFileSync(path, "not a task file\n");
      expect(await mainDirtyFilesForCloseOut(root)).toEqual(["work/0999-watchdog-task.md"]);
    } finally {
      clean();
    }
  });
});

describe("dirtyFiles / commitDirtyFiles (0204)", () => {
  it("reports a clean tree as empty", async () => {
    const { root, clean } = makeRepo();
    try {
      expect(await dirtyFiles(root)).toEqual([]);
    } finally {
      clean();
    }
  });

  it("lists tracked modifications and untracked files in repo-relative form", async () => {
    const { root, clean } = makeRepo();
    try {
      writeFileSync(join(root, "tracked.txt"), "v2\n");
      git(root, ["add", "tracked.txt"]);
      git(root, ["commit", "-m", "add tracked"]);
      writeFileSync(join(root, "tracked.txt"), "dirty\n");
      writeFileSync(join(root, "untracked.txt"), "new\n");

      const files = await dirtyFiles(root);
      expect(files).toContain("tracked.txt");
      expect(files).toContain("untracked.txt");
    } finally {
      clean();
    }
  });

  it("reports a renamed file under its new path", async () => {
    const { root, clean } = makeRepo();
    try {
      writeFileSync(join(root, "old.txt"), "v1\n");
      git(root, ["add", "old.txt"]);
      git(root, ["commit", "-m", "add old"]);
      git(root, ["mv", "old.txt", "new.txt"]);

      const files = await dirtyFiles(root);
      expect(files).toContain("new.txt");
    } finally {
      clean();
    }
  });

  it("commits every dirty file in a single checkpoint commit", async () => {
    const { root, clean } = makeRepo();
    try {
      git(root, ["config", "user.email", "t@example.com"]);
      git(root, ["config", "user.name", "Test"]);
      writeFileSync(join(root, "tracked.txt"), "v2\n");
      git(root, ["add", "tracked.txt"]);
      git(root, ["commit", "-m", "add tracked"]);
      writeFileSync(join(root, "tracked.txt"), "dirty\n");
      writeFileSync(join(root, "untracked.txt"), "new\n");

      const committed = await commitDirtyFiles(root, "chore: checkpoint before close-out (#0204)");
      expect(committed).toContain("tracked.txt");
      expect(committed).toContain("untracked.txt");
      expect(await dirtyFiles(root)).toEqual([]);
      expect(git(root, ["log", "-1", "--format=%s"])).toBe(
        "chore: checkpoint before close-out (#0204)",
      );
    } finally {
      clean();
    }
  });

  it("is a no-op when the tree is already clean", async () => {
    const { root, clean } = makeRepo();
    try {
      expect(await commitDirtyFiles(root, "checkpoint")).toEqual([]);
    } finally {
      clean();
    }
  });

  it("refuses to checkpoint while a merge is in progress", async () => {
    const { root, clean } = makeRepo();
    try {
      git(root, ["branch", "other"]);
      writeFileSync(join(root, "ours.txt"), "ours\n");
      git(root, ["add", "ours.txt"]);
      git(root, ["commit", "-qm", "ours"]);
      git(root, ["checkout", "-q", "other"]);
      writeFileSync(join(root, "theirs.txt"), "theirs\n");
      git(root, ["add", "theirs.txt"]);
      git(root, ["commit", "-qm", "theirs"]);
      git(root, ["checkout", "-q", "-"]);
      git(root, ["merge", "--no-commit", "other"]);

      await expect(commitDirtyFiles(root, "checkpoint")).rejects.toThrow(/in progress/);
      expect(git(root, ["rev-parse", "--verify", "MERGE_HEAD"])).toBeTruthy();
    } finally {
      clean();
    }
  });
});

describe("commitTaskFile commits only the task file (#0353)", () => {
  it("keeps task A bookkeeping on main while task B has its own worktree", () => {
    const { root, clean } = makeRepo();
    const taskB = `${root}-task-b`;
    try {
      mkdirSync(join(root, "work"), { recursive: true });
      const taskAPath = join(root, "work", "0950-task-a.md");
      writeFileSync(taskAPath, "before\n");
      git(root, ["add", "work/0950-task-a.md"]);
      git(root, ["commit", "-qm", "add task A"]);
      git(root, ["branch", "feat/task-b"]);
      git(root, ["worktree", "add", "-q", taskB, "feat/task-b"]);

      const mainBefore = git(root, ["rev-parse", "HEAD"]);
      const taskBBefore = git(taskB, ["rev-parse", "HEAD"]);
      writeFileSync(taskAPath, "before\n- activity recorded\n");
      expect(commitTaskFile(root, taskAPath, "docs(0950): record activity")).toBe(true);

      expect(git(root, ["rev-parse", "HEAD"])).not.toBe(mainBefore);
      expect(git(taskB, ["rev-parse", "HEAD"])).toBe(taskBBefore);
      expect(git(taskB, ["diff", "--name-only"])).toBe("");
      expect(git(root, ["show", "--name-only", "--format=", "HEAD"])).toBe("work/0950-task-a.md");
    } finally {
      try {
        git(root, ["worktree", "remove", "--force", taskB]);
      } catch {
        rmSync(taskB, { recursive: true, force: true });
      }
      clean();
    }
  });

  it("refuses commits from a preview child", () => {
    const { root, clean } = makeRepo();
    const oldPreview = process.env.REPOOS_PREVIEW_CHILD;
    try {
      mkdirSync(join(root, "work"), { recursive: true });
      const taskPath = join(root, "work", "0950-task.md");
      writeFileSync(taskPath, "bookkeeping\n");
      process.env.REPOOS_PREVIEW_CHILD = "1";

      expect(commitTaskFile(root, taskPath, "docs(0950): record activity")).toBe(false);
      expect(git(root, ["log", "-1", "--format=%s"])).toBe("init");
      expect(git(root, ["status", "--porcelain", "--", "work/0950-task.md"])).toContain(
        "?? work/0950-task.md",
      );
    } finally {
      if (oldPreview === undefined) delete process.env.REPOOS_PREVIEW_CHILD;
      else process.env.REPOOS_PREVIEW_CHILD = oldPreview;
      clean();
    }
  });

  it("leaves an unrelated staged file staged and commits just the task file", () => {
    const { root, clean } = makeRepo();
    try {
      writeFileSync(join(root, "unrelated.txt"), "keep me staged\n");
      git(root, ["add", "unrelated.txt"]);

      const taskPath = join(root, "work", "0353-task.md");
      mkdirSync(join(root, "work"), { recursive: true });
      writeFileSync(taskPath, "---\nid: 0353\n---\nbody\n");

      const ok = commitTaskFile(root, taskPath, "docs(0353): update task");
      expect(ok).toBe(true);

      // The commit contains only the task file.
      expect(git(root, ["show", "--name-only", "--format=", "HEAD"])).toBe("work/0353-task.md");
      // The unrelated file is still staged, not committed.
      expect(git(root, ["diff", "--cached", "--name-only"])).toBe("unrelated.txt");
    } finally {
      clean();
    }
  });

  it("commits a tracked task-file modification without touching staged work", () => {
    const { root, clean } = makeRepo();
    try {
      mkdirSync(join(root, "work"), { recursive: true });
      const taskPath = join(root, "work", "0353-task.md");
      writeFileSync(taskPath, "v1\n");
      git(root, ["add", "work/0353-task.md"]);
      git(root, ["commit", "-m", "add task"]);

      writeFileSync(join(root, "other.txt"), "staged\n");
      git(root, ["add", "other.txt"]);
      writeFileSync(taskPath, "v2\n");

      expect(commitTaskFile(root, taskPath, "docs(0353): update task")).toBe(true);
      expect(git(root, ["show", "--name-only", "--format=", "HEAD"])).toBe("work/0353-task.md");
      expect(git(root, ["diff", "--cached", "--name-only"])).toBe("other.txt");
    } finally {
      clean();
    }
  });
});

describe("dirtyFiles fails closed (#0211)", () => {
  it("throws GitDirtyCheckError on a directory that is not a git repo, not []", async () => {
    const notARepo = mkdtempSync(join(tmpdir(), "repoos-not-repo-"));
    try {
      await expect(dirtyFiles(notARepo)).rejects.toBeInstanceOf(GitDirtyCheckError);
    } finally {
      rmSync(notARepo, { recursive: true, force: true });
    }
  });

  it("throws GitDirtyCheckError on a corrupted git repo, not []", async () => {
    const { root, clean } = makeRepo();
    try {
      // Corrupt the git dir so `git status` fails with a non-zero exit.
      writeFileSync(join(root, ".git", "HEAD"), "garbage\n");
      await expect(dirtyFiles(root)).rejects.toBeInstanceOf(GitDirtyCheckError);
    } finally {
      clean();
    }
  });

  it("returns [] only for a genuinely clean tracked tree", async () => {
    const { root, clean } = makeRepo();
    try {
      writeFileSync(join(root, "a.txt"), "v1\n");
      git(root, ["add", "a.txt"]);
      git(root, ["commit", "-m", "add a"]);
      expect(await dirtyFiles(root)).toEqual([]);
    } finally {
      clean();
    }
  });
});

/**
 * mergeBranch conflict reporting (#0271).
 *
 * A close-out merge into a candidate reset to main must never surface the
 * task's own bookkeeping as a hard conflict, and when a REAL source conflict
 * sits alongside that bookkeeping, the reported conflicts must name the real
 * culprit — not the task file that the close-out is supposed to auto-resolve.
 */
function commitFile(dir: string, name: string, content: string, msg: string): void {
  mkdirSync(dirname(join(dir, name)), { recursive: true });
  writeFileSync(join(dir, name), content);
  git(dir, ["add", "--", name]);
  git(dir, ["commit", "-m", msg]);
}

describe("mergeBranch conflict reporting (#0271)", () => {
  it("auto-resolves when the only divergence is the task file's own bookkeeping", async () => {
    const { root, clean } = makeRepo();
    try {
      const wt = ensureWorktree(root, "feat/task120");
      expect(wt.ok).toBe(true);
      const wtPath = wt.path!;

      // Branch: real source change + the task's own file at review status.
      commitFile(wtPath, "src/genuine.ts", "export const a = 1;\n", "branch: source change");
      commitFile(
        wtPath,
        "work/0120-some-task.md",
        "---\nid: '0120'\nstatus: review\n---\nbody\n",
        "branch: task file",
      );

      // Main: the task file gains NEWER bookkeeping + a concurrent task edit.
      commitFile(
        root,
        "work/0120-some-task.md",
        "---\nid: '0120'\nstatus: done\n---\nbody\nupdated on main\n",
        "main: task bookkeeping",
      );
      commitFile(
        root,
        "work/0099-other.md",
        "---\nid: '0099'\n---\nother\n",
        "main: concurrent edit",
      );

      // Candidate reset to main, mirroring validateCandidate's syncCandidate.
      const candidate = ensureWorktree(root, "repoos/integrate/0120");
      expect(candidate.ok).toBe(true);
      const candPath = candidate.path!;
      git(candPath, ["reset", "--hard", "main"]);

      const result = await mergeBranch(candPath, "feat/task120", {
        autoResolve: ["dist/", "work/0120-some-task.md"],
        autoResolveOurs: ["work/"],
      });

      expect(result.merged).toBe(true);
      expect(result.conflicts).toEqual([]);
      // The branch's source change landed in the candidate.
      expect(git(candPath, ["show", "HEAD:src/genuine.ts"])).toContain("a = 1");
    } finally {
      clean();
    }
  });

  it("names only the real source culprit when a genuine conflict sits alongside task-file bookkeeping", async () => {
    const { root, clean } = makeRepo();
    try {
      const wt = ensureWorktree(root, "feat/task120");
      expect(wt.ok).toBe(true);
      const wtPath = wt.path!;

      commitFile(wtPath, "src/genuine.ts", "export const a = 1;\n", "branch: source change");
      commitFile(
        wtPath,
        "work/0120-some-task.md",
        "---\nid: '0120'\nstatus: review\n---\nbody\n",
        "branch: task file",
      );

      // Main: the task file gains bookkeeping AND a genuinely competing edit of
      // the same source file the branch changed.
      commitFile(
        root,
        "work/0120-some-task.md",
        "---\nid: '0120'\nstatus: done\n---\nbody\nupdated on main\n",
        "main: task bookkeeping",
      );
      commitFile(root, "src/genuine.ts", "export const b = 2;\n", "main: genuine competing change");

      const candidate = ensureWorktree(root, "repoos/integrate/0120");
      expect(candidate.ok).toBe(true);
      const candPath = candidate.path!;
      git(candPath, ["reset", "--hard", "main"]);

      const result = await mergeBranch(candPath, "feat/task120", {
        autoResolve: ["dist/", "work/0120-some-task.md"],
        autoResolveOurs: ["work/"],
      });

      expect(result.merged).toBe(false);
      // The reported conflict is the REAL blocker, never the task file the
      // close-out is meant to auto-resolve (#0271).
      expect(result.conflicts).toEqual(["src/genuine.ts"]);
      expect(result.reason).toMatch(/merge conflict/);
      // The failed merge was aborted — nothing half-applied.
      expect(git(candPath, ["status", "--porcelain"])).toBe("");
    } finally {
      clean();
    }
  });

  it("auto-resolves reminder and schedule conflicts to main's copy (#0860)", async () => {
    const { root, clean } = makeRepo();
    try {
      const wt = ensureWorktree(root, "feat/task120");
      expect(wt.ok).toBe(true);
      const wtPath = wt.path!;

      // Branch: real source change plus stale edits of server-written
      // reminder/schedule files.
      commitFile(wtPath, "src/genuine.ts", "export const a = 1;\n", "branch: source change");
      commitFile(
        wtPath,
        "reminders/00000000-0000-4000-8000-000000000001.md",
        "BRANCH\n",
        "branch: stale reminder",
      );
      commitFile(wtPath, "schedules/0001-daily.md", "BRANCH\n", "branch: stale schedule");

      // Main: the same files gained newer, authoritative content.
      commitFile(
        root,
        "reminders/00000000-0000-4000-8000-000000000001.md",
        "MAIN\n",
        "main: reminder",
      );
      commitFile(root, "schedules/0001-daily.md", "MAIN\n", "main: schedule");

      const candidate = ensureWorktree(root, "repoos/integrate/0120");
      expect(candidate.ok).toBe(true);
      const candPath = candidate.path!;
      git(candPath, ["reset", "--hard", "main"]);

      const result = await mergeBranch(candPath, "feat/task120", {
        autoResolve: ["dist/", "work/0120-some-task.md"],
        autoResolveOurs: ["work/", "inputs/", "stories/", "reminders/", "schedules/"],
      });

      expect(result.merged).toBe(true);
      expect(result.conflicts).toEqual([]);
      // Main's copies won; the branch's source change still landed.
      expect(
        git(candPath, ["show", "HEAD:reminders/00000000-0000-4000-8000-000000000001.md"]),
      ).toBe("MAIN");
      expect(git(candPath, ["show", "HEAD:schedules/0001-daily.md"])).toBe("MAIN");
      expect(git(candPath, ["show", "HEAD:src/genuine.ts"])).toContain("a = 1");
    } finally {
      clean();
    }
  });

  it("auto-resolves a stories/ conflict to main's copy (#0726)", async () => {
    const { root, clean } = makeRepo();
    try {
      const wt = ensureWorktree(root, "feat/task120");
      expect(wt.ok).toBe(true);
      const wtPath = wt.path!;

      // Branch: real source change + a stale edit of another, main-owned story
      // definition.
      commitFile(wtPath, "src/genuine.ts", "export const a = 1;\n", "branch: source change");
      commitFile(wtPath, "stories/launch.md", "# Launch — BRANCH\n", "branch: stale story");

      // Main: the same story gained newer, authoritative content.
      commitFile(root, "stories/launch.md", "# Launch — MAIN\n", "main: story definition");

      const candidate = ensureWorktree(root, "repoos/integrate/0120");
      expect(candidate.ok).toBe(true);
      const candPath = candidate.path!;
      git(candPath, ["reset", "--hard", "main"]);

      // The five managed bookkeeping dirs are the close-out's `autoResolveOurs`
      // set (bookkeepingKeepOursPrefixes), so a conflict here keeps main's copy
      // instead of blocking the merge.
      const result = await mergeBranch(candPath, "feat/task120", {
        autoResolve: ["dist/", "work/0120-some-task.md"],
        autoResolveOurs: ["work/", "inputs/", "stories/", "reminders/", "schedules/"],
      });

      expect(result.merged).toBe(true);
      expect(result.conflicts).toEqual([]);
      // Main's story content won; the branch's source change still landed.
      expect(git(candPath, ["show", "HEAD:stories/launch.md"])).toBe("# Launch — MAIN");
      expect(git(candPath, ["show", "HEAD:src/genuine.ts"])).toContain("a = 1");
    } finally {
      clean();
    }
  });
});

describe("branchChangedPaths (#0727)", () => {
  function commitFile(root: string, rel: string, content: string, message: string): void {
    const full = join(root, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
    git(root, ["add", rel]);
    git(root, ["commit", "-q", "-m", message]);
  }

  it("returns the branch's own changed paths vs its merge-base with main", async () => {
    const { root, clean } = makeRepo();
    try {
      git(root, ["branch", "-M", "main"]);
      commitFile(root, "docs/base.md", "base\n", "base");
      git(root, ["checkout", "-q", "-b", "feat/x"]);
      commitFile(root, "docs/x.md", "x\n", "branch change");
      // main moves on; that file must not be counted as the branch's own work.
      git(root, ["checkout", "-q", "main"]);
      commitFile(root, "src/other.ts", "export const x = 1;\n", "main only");
      git(root, ["checkout", "-q", "feat/x"]);

      const paths = await branchChangedPaths(root, "feat/x", "main");
      expect(paths).toEqual(["docs/x.md"]);
    } finally {
      clean();
    }
  });

  it("returns null when the merge-base cannot be read", async () => {
    const { root, clean } = makeRepo();
    try {
      expect(await branchChangedPaths(root, "does-not-exist", "main")).toBeNull();
    } finally {
      clean();
    }
  });
});

describe("observational worktree status (#0737)", () => {
  it("does not refresh the staging index during synchronous or asynchronous reads", async () => {
    const { root, clean } = makeRepo();
    try {
      const wt = ensureWorktree(root, "feat/status-read");
      expect(wt.ok).toBe(true);
      const path = wt.path!;
      writeFileSync(join(path, "tracked.txt"), "unchanged\n");
      git(path, ["add", "tracked.txt"]);
      git(path, ["commit", "-m", "tracked fixture"]);
      const indexPath = git(path, ["rev-parse", "--path-format=absolute", "--git-path", "index"]);
      const before = readFileSync(indexPath);
      // Force status to inspect a changed stat cache without changing content.
      const future = new Date(Date.now() + 60_000);
      utimesSync(join(path, "tracked.txt"), future, future);
      expect(
        worktreeStatus(root, "feat/status-read", { baseBranch: "feat/status-read" }).dirty,
      ).toBe(false);
      expect(readFileSync(indexPath)).toEqual(before);
      expect(
        (await worktreeStatusAsync(root, "feat/status-read", { baseBranch: "feat/status-read" }))
          .dirty,
      ).toBe(false);
      expect(readFileSync(indexPath)).toEqual(before);
    } finally {
      clean();
    }
  });
});

describe("read-only merge preflight (#0737)", () => {
  it("preserves a concurrent task write, index and HEAD", async () => {
    const { root, clean } = makeRepo();
    try {
      mkdirSync(join(root, "work"));
      const file = join(root, "work", "0001.md");
      writeFileSync(file, "status: review\n");
      git(root, ["add", "."]);
      git(root, ["commit", "-m", "task"]);
      const base = git(root, ["branch", "--show-current"]);
      git(root, ["checkout", "-b", "feat/preflight"]);
      writeFileSync(join(root, "feature.txt"), "feature\n");
      git(root, ["add", "."]);
      git(root, ["commit", "-m", "feature"]);
      git(root, ["checkout", base]);
      writeFileSync(join(root, "staged.txt"), "owner edit\n");
      git(root, ["add", "staged.txt"]);
      const index = readFileSync(join(root, ".git", "index"));
      const head = git(root, ["rev-parse", "HEAD"]);
      const pending = preflightMerge(root, "feat/preflight");
      writeFileSync(file, "status: active\n");
      expect(await pending).toMatchObject({ ok: true, conflicts: [] });
      expect(readFileSync(file, "utf8")).toBe("status: active\n");
      expect(readFileSync(join(root, ".git", "index"))).toEqual(index);
      expect(git(root, ["rev-parse", "HEAD"])).toBe(head);
      expect(existsSync(join(root, "feature.txt"))).toBe(false);
      expect(existsSync(join(root, ".git", "MERGE_HEAD"))).toBe(false);
    } finally {
      clean();
    }
  });
  it("reports conflict paths without changing main", async () => {
    const { root, clean } = makeRepo();
    try {
      const file = join(root, "same.txt");
      writeFileSync(file, "base\n");
      git(root, ["add", "."]);
      git(root, ["commit", "-m", "base"]);
      const base = git(root, ["branch", "--show-current"]);
      git(root, ["checkout", "-b", "feat/conflict"]);
      writeFileSync(file, "feature\n");
      git(root, ["commit", "-am", "feature"]);
      git(root, ["checkout", base]);
      writeFileSync(file, "main\n");
      git(root, ["commit", "-am", "main"]);
      expect(await preflightMerge(root, "feat/conflict")).toMatchObject({
        ok: false,
        conflicts: ["same.txt"],
      });
      expect(
        await preflightMerge(root, "feat/conflict", { autoResolve: ["same.txt"] }),
      ).toMatchObject({ ok: true, conflicts: [] });
      expect(readFileSync(file, "utf8")).toBe("main\n");
      expect(existsSync(join(root, ".git", "MERGE_HEAD"))).toBe(false);
    } finally {
      clean();
    }
  });
});
