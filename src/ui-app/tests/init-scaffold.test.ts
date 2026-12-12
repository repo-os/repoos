import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  REPOOS_AGENTS_SECTION_MARKER,
  areaVocabularyTomlAddition,
  canaryUnderRootRuntimeDir,
  parseDocsFromArgs,
  detectMeaningfulRepoContent,
  isMeaningfulRepoPath,
  parseStarterOption,
  parseInitFlags,
  quoteBlock,
  repoHasMeaningfulContent,
  repoOSAgentsSectionAddition,
  scaffoldInto,
  validateNamespace,
} from "../../commands/init";
import { scaffoldStarterDocs, checkDocsWiringAt } from "../../core/project-docs";
import { findRepoRoot, loadConfig } from "../../core/config";
import { parseTask } from "../../core/task";
import { rmFixture } from "./helpers";

const roots: string[] = [];

function scratch(): string {
  const root = mkdtempSync(join(tmpdir(), "repoos-init-"));
  roots.push(root);
  return root;
}

function readTask(root: string, rel: string) {
  const absPath = join(root, rel);
  return parseTask({
    content: readFileSync(absPath, "utf8"),
    absPath,
    root,
    defaultStatus: "inbox",
    defaultAssignee: "unassigned",
  });
}

afterEach(() => {
  for (const root of roots.splice(0)) rmFixture(root);
});

describe("validateNamespace", () => {
  it("accepts empty string as root", () => {
    expect(validateNamespace("")).toBe("");
  });

  it("accepts / as root", () => {
    expect(validateNamespace("/")).toBe("");
  });

  it("accepts plain namespace", () => {
    expect(validateNamespace("repoos")).toBe("repoos");
  });

  it("accepts nested namespace", () => {
    expect(validateNamespace(".meta/repoos")).toBe(".meta/repoos");
  });

  it("strips trailing slashes", () => {
    expect(validateNamespace("repoos/")).toBe("repoos");
    expect(validateNamespace(".meta/repoos/")).toBe(".meta/repoos");
    expect(validateNamespace("a/b/c/")).toBe("a/b/c");
  });

  it("rejects absolute paths other than /", () => {
    expect(validateNamespace("/etc")).toContain("!");
    expect(validateNamespace("/repoos")).toContain("!");
  });

  it("rejects parent traversal", () => {
    expect(validateNamespace("../repoos")).toContain("!");
    expect(validateNamespace("repoos/..")).toContain("!");
  });

  it("rejects ./ prefix", () => {
    expect(validateNamespace("./repoos")).toContain("!");
    expect(validateNamespace("./a/b")).toContain("!");
  });

  it("rejects unsafe characters", () => {
    expect(validateNamespace("repo os")).toContain("!");
    expect(validateNamespace("repoos!")).toContain("!");
    expect(validateNamespace("repoos@home")).toContain("!");
  });

  it("rejects bare dot (cwd) with a message that names what was typed", () => {
    const result = validateNamespace(".");
    expect(result).toContain("!");
    // Regression: the message used to read "! is not a valid namespace…" with
    // no reference to the input, because the leading "." was left out.
    expect(result.slice(1)).toMatch(/^\. is not a valid namespace/);
  });

  it("trims whitespace", () => {
    expect(validateNamespace("  repoos  ")).toBe("repoos");
  });

  it("rejects a namespace that collides with a root marker file", () => {
    // repoos.toml and AGENTS.md must stay at the repo root — a namespace with
    // either name would make mkdir hit ENOTDIR against that existing file.
    expect(validateNamespace("repoos.toml")).toContain("!");
    expect(validateNamespace("AGENTS.md")).toContain("!");
    expect(validateNamespace("AGENTS.md/nested")).toContain("!");
  });
});

describe("parseDocsFromArgs", () => {
  it("splits --docs-from and --force off the positional name", () => {
    expect(parseDocsFromArgs(["myapp", "--docs-from", "/tmp/docs"])).toEqual({
      positional: ["myapp"],
      docsFrom: "/tmp/docs",
      force: false,
    });
  });

  it("accepts --docs-from=<path>", () => {
    expect(parseDocsFromArgs(["--docs-from=~/d.zip"])).toEqual({
      positional: [],
      docsFrom: "~/d.zip",
      force: false,
    });
  });

  it("collects --force", () => {
    expect(parseDocsFromArgs(["--force", "--docs-from", "x"])).toEqual({
      positional: [],
      docsFrom: "x",
      force: true,
    });
  });

  it("treats a missing --docs-from value as absent, not as a name", () => {
    expect(parseDocsFromArgs(["--docs-from"])).toEqual({
      positional: [],
      docsFrom: null,
      force: false,
    });
    expect(parseDocsFromArgs(["--docs-from", "--force"])).toEqual({
      positional: [],
      docsFrom: null,
      force: true,
    });
  });
});

describe("parseStarterOption (#0671)", () => {
  it("returns no starter when the flag is absent, preserving other args", () => {
    expect(parseStarterOption([])).toEqual({ rest: [] });
    expect(parseStarterOption(["myproject"])).toEqual({ rest: ["myproject"] });
  });

  it("parses --starter value and removes it from the remaining args", () => {
    expect(parseStarterOption(["--starter", "codebase"])).toEqual({
      starter: "codebase",
      rest: [],
    });
    expect(parseStarterOption(["myproject", "--starter", "vision"])).toEqual({
      starter: "vision",
      rest: ["myproject"],
    });
  });

  it("parses the --starter=value form", () => {
    expect(parseStarterOption(["--starter=vision"])).toEqual({ starter: "vision", rest: [] });
  });

  it("rejects an unknown starter and sets a nonzero exit code", () => {
    const prev = process.exitCode;
    try {
      const result = parseStarterOption(["--starter", "nonsense"]);
      expect(result.starter).toBeUndefined();
      expect(process.exitCode).toBe(1);
    } finally {
      process.exitCode = prev;
    }
  });
});

describe("repo content detection (#0671)", () => {
  describe("repoHasMeaningfulContent (pure)", () => {
    it("is false for an empty repo", () => {
      expect(repoHasMeaningfulContent([])).toBe(false);
    });

    it("is false for README, LICENSE and .gitignore only", () => {
      expect(repoHasMeaningfulContent(["README.md", "LICENSE", ".gitignore", ".env.example"])).toBe(
        false,
      );
    });

    it("is false for RepoOS's own scaffold", () => {
      expect(
        repoHasMeaningfulContent([
          "repoos.toml",
          "AGENTS.md",
          "work/0001-set-up-repoos.md",
          "docs/architecture.md",
          ".repoos/canary.txt",
          "repoos/work/0002-read-the-codebase.md",
        ]),
      ).toBe(false);
    });

    it("is true once there are source files", () => {
      expect(repoHasMeaningfulContent(["src/index.ts"])).toBe(true);
    });

    it("is true for a manifest-like package.json + .gitignore", () => {
      // package.json is not boilerplate we ignore — it signals a real project.
      expect(repoHasMeaningfulContent(["package.json", ".gitignore"])).toBe(true);
    });

    it("is true for a monorepo package tree", () => {
      expect(
        repoHasMeaningfulContent(["packages/app/src/main.ts", "packages/lib/package.json"]),
      ).toBe(true);
    });

    it("does not treat a README inside a scaffold dir as content", () => {
      expect(isMeaningfulRepoPath("docs/README.md")).toBe(false);
      expect(isMeaningfulRepoPath("work/notes.md")).toBe(false);
    });
  });

  describe("detectMeaningfulRepoContent (filesystem)", () => {
    it("reports an empty directory as having no content", () => {
      expect(detectMeaningfulRepoContent(scratch())).toBe(false);
    });

    it("ignores README and RepoOS scaffold files", () => {
      const root = scratch();
      writeFileSync(join(root, "README.md"), "# hi\n");
      writeFileSync(join(root, ".gitignore"), "node_modules\n");
      writeFileSync(join(root, "repoos.toml"), 'workDir = "work"\n');
      writeFileSync(join(root, "AGENTS.md"), "# agents\n");
      expect(detectMeaningfulRepoContent(root)).toBe(false);
    });

    it("ignores a scaffolded layout's work/ and docs/ dirs", () => {
      const root = scratch();
      mkdirSync(join(root, "work"), { recursive: true });
      mkdirSync(join(root, "docs"), { recursive: true });
      writeFileSync(join(root, "work/0001-set-up-repoos.md"), "---\n---\n");
      writeFileSync(join(root, "docs/architecture.md"), "# arch\n");
      expect(detectMeaningfulRepoContent(root)).toBe(false);
    });

    it("detects source files at the top level and nested", () => {
      const a = scratch();
      writeFileSync(join(a, "main.rs"), "fn main() {}\n");
      expect(detectMeaningfulRepoContent(a)).toBe(true);

      const b = scratch();
      mkdirSync(join(b, "packages/app/src"), { recursive: true });
      writeFileSync(join(b, "packages/app/src/main.ts"), "export {};\n");
      expect(detectMeaningfulRepoContent(b)).toBe(true);
    });

    it("ignores generated directories like node_modules", () => {
      const root = scratch();
      mkdirSync(join(root, "node_modules/left-pad"), { recursive: true });
      writeFileSync(join(root, "node_modules/left-pad/index.js"), "module.exports = 1;\n");
      expect(detectMeaningfulRepoContent(root)).toBe(false);
    });
  });
});

describe("scaffoldInto starter tasks", () => {
  it("leaves an inbox new-project starter after the done 0001", () => {
    const root = scratch();
    const { created } = scaffoldInto(root, "Squishy: a tiny social app", "", "new");

    expect(existsSync(join(root, "work/0001-set-up-repoos.md"))).toBe(true);
    expect(created).toContain("work/0002-flesh-out-the-vision.md");

    expect(readTask(root, "work/0001-set-up-repoos.md").status).toBe("done");

    const starter = readTask(root, "work/0002-flesh-out-the-vision.md");
    expect(starter.id).toBe("0002");
    // #0671: a seeded starter is a suggestion, not work to auto-run.
    expect(starter.status).toBe("inbox");
    expect(starter.createdBy).toBe("repoos-init");
    expect(starter.body).toContain("Squishy: a tiny social app");
    expect(starter.body).toContain("repoos new");
  });

  it("keeps every line of a multi-line description inside the quote", () => {
    const root = scratch();
    const desc = "Build **Neung**.\n\n- Android only\n- Kotlin";
    scaffoldInto(root, desc, "", "new");
    const starter = readTask(root, "work/0002-flesh-out-the-vision.md");
    expect(starter.body).toContain(quoteBlock(desc));
    expect(quoteBlock(desc)).toBe("> Build **Neung**.\n>\n> - Android only\n> - Kotlin");
  });

  it("notes when no description was given rather than faking one", () => {
    const root = scratch();
    scaffoldInto(root, "", "", "new");
    const starter = readTask(root, "work/0002-flesh-out-the-vision.md");
    expect(starter.status).toBe("inbox");
    expect(starter.createdBy).toBe("repoos-init");
    expect(starter.body).toMatch(/no description was given/i);
  });

  it("seeds the read-the-codebase starter as inbox when the repo has source", () => {
    const root = scratch();
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "src/index.ts"), "export const x = 1;\n");
    scaffoldInto(root, "", "", "existing");
    const starter = readTask(root, "work/0002-read-the-codebase.md");
    expect(starter.status).toBe("inbox");
    expect(starter.createdBy).toBe("repoos-init");
    expect(starter.title).toMatch(/this codebase/i);
    expect(starter.body).toContain("repoos new");
  });

  it("seeds the vision starter in an effectively empty existing repo (#0671)", () => {
    const root = scratch();
    const { created } = scaffoldInto(root, "", "", "existing");
    expect(created).toContain("work/0002-flesh-out-the-vision.md");
    expect(existsSync(join(root, "work/0002-read-the-codebase.md"))).toBe(false);
    const starter = readTask(root, "work/0002-flesh-out-the-vision.md");
    expect(starter.status).toBe("inbox");
    expect(starter.createdBy).toBe("repoos-init");
  });

  it("honors an explicit starter override on the existing path", () => {
    const root = scratch();
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "src/index.ts"), "export const x = 1;\n");
    // The repo has source, but --starter vision forces the product-vision body.
    const { starter } = scaffoldInto(root, "", "", "existing", [], false, "vision");
    expect(starter).toBe("vision");
    expect(existsSync(join(root, "work/0002-flesh-out-the-vision.md"))).toBe(true);
    expect(existsSync(join(root, "work/0002-read-the-codebase.md"))).toBe(false);
  });

  it("numbers the starter after tasks already on the board", () => {
    const root = scratch();
    mkdirSync(join(root, "work"), { recursive: true });
    writeFileSync(join(root, "work/0001-existing.md"), "---\nid: '0001'\n---\n");
    writeFileSync(join(root, "work/0002-existing.md"), "---\nid: '0002'\n---\n");
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "src/main.ts"), "export {};\n");

    const { created } = scaffoldInto(root, "", "", "existing");
    expect(created).toContain("work/0003-read-the-codebase.md");
  });

  it("respects the repoos/ namespace layout", () => {
    const root = scratch();
    scaffoldInto(root, "desc", "repoos", "new");
    expect(existsSync(join(root, "repoos/work/0002-flesh-out-the-vision.md"))).toBe(true);
  });

  it("scaffolds the canary counter file and gitignore exception", () => {
    const root = scratch();
    const { created } = scaffoldInto(root, "", "", "new");
    expect(created).toContain(".repoos/canary.txt");
    expect(readFileSync(join(root, ".repoos/canary.txt"), "utf8")).toBe("0");
    const gi = readFileSync(join(root, ".gitignore"), "utf8");
    expect(gi).toContain(".repoos/*");
    expect(gi).toContain("!.repoos/canary.txt");
  });

  it("is idempotent — a re-run creates nothing", () => {
    const root = scratch();
    scaffoldInto(root, "desc", "", "new");
    const { created } = scaffoldInto(root, "desc", "", "new");
    expect(created).toEqual([]);
  });

  it("defaults to namespaced repoos/ layout for fresh existing-repo init", () => {
    const root = scratch();
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "src/index.ts"), "export {};\n");
    const { created } = scaffoldInto(root, "", "repoos", "existing");

    expect(created).toContain("repoos.toml");
    expect(created).toContain("repoos/work/");
    expect(created).toContain("repoos/docs/");
    expect(existsSync(join(root, "repoos/work/0001-set-up-repoos.md"))).toBe(true);
    expect(existsSync(join(root, "repoos/work/0002-read-the-codebase.md"))).toBe(true);
  });

  it("persists workDir/docsDir/cacheDir in repoos.toml for namespaced layout", () => {
    const root = scratch();
    scaffoldInto(root, "", "repoos", "new");
    const toml = readFileSync(join(root, "repoos.toml"), "utf8");
    expect(toml).toContain('workDir = "repoos/work"');
    expect(toml).toContain('docsDir = "repoos/docs"');
    expect(toml).toContain('cacheDir = "repoos/.repoos"');
  });

  it("scaffolds new tasks as AI-assigned (#0776)", () => {
    const root = scratch();
    scaffoldInto(root, "", "", "new");
    const toml = readFileSync(join(root, "repoos.toml"), "utf8");
    expect(toml).toContain('defaultStatus = "inbox"');
    expect(toml).toContain('defaultAssignee = "ai"');
  });

  it("keeps stories, inputs and skills under the namespace too (#0703)", () => {
    // A `repoos/` layout that leaves skillsDir/inputsDir/storiesDir at their
    // top-level defaults scatters RepoOS files back to the repo root — the
    // field report's root `stories/` directory.
    const root = scratch();
    scaffoldInto(root, "", "repoos", "new");
    const toml = readFileSync(join(root, "repoos.toml"), "utf8");
    expect(toml).toContain('skillsDir = "repoos/skills"');
    expect(toml).toContain('storiesDir = "repoos/stories"');
    expect(toml).toContain('inputsDir = "repoos/inputs"');
  });

  it("keeps schedules and reminders under the namespace too (#0860)", () => {
    const root = scratch();
    scaffoldInto(root, "", "repoos", "new");
    const toml = readFileSync(join(root, "repoos.toml"), "utf8");
    expect(toml).toContain('schedulesDir = "repoos/schedules"');
    expect(toml).toContain('remindersDir = "repoos/reminders"');
  });

  it("does not write storiesDir/inputsDir/skillsDir for the root layout", () => {
    const root = scratch();
    scaffoldInto(root, "", "", "new");
    const toml = readFileSync(join(root, "repoos.toml"), "utf8");
    expect(toml).not.toContain("storiesDir");
    expect(toml).not.toContain("inputsDir");
    expect(toml).not.toContain("skillsDir");
    expect(toml).not.toContain("schedulesDir");
    expect(toml).not.toContain("remindersDir");
  });

  it("gitignores node_modules/ and local env overrides (#0703)", () => {
    const root = scratch();
    scaffoldInto(root, "", "", "new");
    const gi = readFileSync(join(root, ".gitignore"), "utf8");
    expect(gi).toContain("node_modules/");
    expect(gi).toContain(".env*.local");
  });

  it("does not write workDir/docsDir to repoos.toml for root layout", () => {
    const root = scratch();
    scaffoldInto(root, "", "", "new");
    const toml = readFileSync(join(root, "repoos.toml"), "utf8");
    expect(toml).not.toContain("workDir");
    expect(toml).not.toContain("docsDir");
  });

  it("supports custom namespace paths", () => {
    const root = scratch();
    const { created } = scaffoldInto(root, "", ".meta/repoos", "existing");

    expect(created).toContain("repoos.toml");
    expect(created).toContain(".meta/repoos/work/");
    expect(created).toContain(".meta/repoos/docs/");
    expect(existsSync(join(root, ".meta/repoos/work/0001-set-up-repoos.md"))).toBe(true);

    const toml = readFileSync(join(root, "repoos.toml"), "utf8");
    expect(toml).toContain('workDir = ".meta/repoos/work"');
    expect(toml).toContain('docsDir = ".meta/repoos/docs"');
    expect(toml).toContain('cacheDir = ".meta/repoos/.repoos"');
  });

  it("AGENTS.md references configured workDir and docsDir", () => {
    const root = scratch();
    scaffoldInto(root, "", "repoos", "new");
    const agents = readFileSync(join(root, "AGENTS.md"), "utf8");
    expect(agents).toContain("repoos/work/");
    expect(agents).toContain("repoos/docs/");
  });

  it("AGENTS.md uses root paths when namespace is empty", () => {
    const root = scratch();
    scaffoldInto(root, "", "", "new");
    const agents = readFileSync(join(root, "AGENTS.md"), "utf8");
    expect(agents).toContain("`work/`");
    expect(agents).toContain("`docs/`");
  });

  it("AGENTS.md points Android projects to shared host guidance", () => {
    const root = scratch();
    scaffoldInto(root, "", "", "new");
    const agents = readFileSync(join(root, "AGENTS.md"), "utf8");
    expect(agents).toContain("share one host emulator and apply host-wide Gradle limits");
    expect(agents).toContain("https://docs.repoos.org/shared-android-host");
  });

  it.each(["new project", "existing instructions"])(
    "%s receives shared iOS host guidance",
    (path) => {
      let agents: string | null;
      if (path === "new project") {
        const root = scratch();
        scaffoldInto(root, "", "", "new");
        agents = readFileSync(join(root, "AGENTS.md"), "utf8");
      } else {
        agents = repoOSAgentsSectionAddition("# Existing project instructions\n");
      }
      expect(agents).toContain("reuse a persistent simulator and coordinate its users");
      expect(agents).toContain("https://docs.repoos.org/shared-ios-host");
    },
  );

  it("AGENTS.md tells agents not to invent evidence (#0698)", () => {
    const root = scratch();
    scaffoldInto(root, "", "", "new");
    const agents = readFileSync(join(root, "AGENTS.md"), "utf8");
    expect(agents).toMatch(/never invent evidence/i);
    expect(agents).toMatch(/human-only/i);
  });

  it("AGENTS.md tells agents not to invent resource gates (#0940)", () => {
    const root = scratch();
    scaffoldInto(root, "", "", "new");
    const agents = readFileSync(join(root, "AGENTS.md"), "utf8");
    expect(agents).toMatch(/never invent resource gates/i);
    expect(agents).toMatch(/pressureGuard/);
  });

  it("AGENTS.md makes the configured repoos.toml paths authoritative", () => {
    const root = scratch();
    scaffoldInto(root, "", "repoos", "new");
    const agents = readFileSync(join(root, "AGENTS.md"), "utf8");

    // #0586: an agent moved docs/ to the root against docsDir = "repoos/docs".
    // The scaffolded instructions must forbid relocating config-owned paths and
    // route a mismatch to the human instead of a directory move.
    expect(agents).toContain("`repoos.toml` owns the layout");
    expect(agents).toMatch(/authoritative/i);
    expect(agents).toMatch(/never move/i);
    expect(agents).toMatch(/human\s+approval/i);
    expect(agents).toContain("`repoos/work/`");
    expect(agents).toContain("`repoos/docs/`");
  });

  it("starter task references configured docsDir", () => {
    const root = scratch();
    scaffoldInto(root, "my project", "repoos", "new");
    const starter = readTask(root, "repoos/work/0002-flesh-out-the-vision.md");
    expect(starter.body).toContain("repoos/docs/");
  });

  it("existing-repo starter task references configured docsDir in title", () => {
    const root = scratch();
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "src/index.ts"), "export {};\n");
    scaffoldInto(root, "", "repoos", "existing");
    const starter = readTask(root, "repoos/work/0002-read-the-codebase.md");
    expect(starter.title).toContain("repoos/docs/");
  });

  it("the vision starter tells the agent to read existing docs first", () => {
    const root = scratch();
    scaffoldInto(root, "desc", "repoos", "new");
    const starter = readTask(root, "repoos/work/0002-flesh-out-the-vision.md");
    expect(starter.body).toMatch(/docs already exist in `repoos\/docs\/`, read them first/i);
  });

  it("does not scaffold starter docs unless asked", () => {
    const root = scratch();
    scaffoldInto(root, "desc", "", "new");
    expect(existsSync(join(root, "docs/README.md"))).toBe(false);
  });

  it("writes starter docs into the configured docsDir when requested", () => {
    const root = scratch();
    scaffoldInto(root, "desc", "repoos", "new");
    const result = scaffoldStarterDocs(join(root, "repoos/docs"));
    expect(result.created).toContain("README.md");
    expect(existsSync(join(root, "repoos/docs/product.md"))).toBe(true);
  });

  it("scaffold + starter docs pass the doctor docs-wiring check out of the box", () => {
    const root = scratch();
    scaffoldInto(root, "desc", "", "new");
    scaffoldStarterDocs(join(root, "docs"));
    const findings = checkDocsWiringAt(root, "docs", 2);
    expect(findings.map((f) => f.id)).toEqual(["layout.docs-wiring"]);
    expect(findings[0].level).toBe("pass");
  });

  it("existing-repo starter tells the reader to switch to the vision task when the repo is empty", () => {
    const root = scratch();
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "src/index.ts"), "export {};\n");
    scaffoldInto(root, "", "", "existing");
    const starter = readTask(root, "work/0002-read-the-codebase.md");
    expect(starter.body).toMatch(/actually empty/i);
    expect(starter.body).toContain("--starter vision");
  });

  it("aborts cleanly instead of throwing when a file blocks the namespace directory", () => {
    const root = scratch();
    // A plain file named "repoos" blocks mkdir("repoos/work") with ENOTDIR.
    writeFileSync(join(root, "repoos"), "not a directory");

    // ensureDir's ENOTDIR branch sets process.exitCode as a side effect for
    // the real CLI process; restore it so this test doesn't leak a nonzero
    // exit code into the vitest process running the suite.
    const prevExitCode = process.exitCode;
    let created: string[] = [];
    try {
      expect(() => {
        created = scaffoldInto(root, "", "repoos", "new").created;
      }).not.toThrow();
      expect(created).not.toContain("repoos/work/");
      expect(existsSync(join(root, "repoos/work/0001-set-up-repoos.md"))).toBe(false);
    } finally {
      process.exitCode = prevExitCode;
    }
  });
});

describe("scaffoldInto gitignore — runtime state and .DS_Store (#0599)", () => {
  function git(root: string, args: string[]): string {
    return execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  }

  /** git check-ignore -q: exit 0 = ignored, 1 = not ignored. */
  function isIgnored(root: string, path: string): boolean {
    return spawnSync("git", ["check-ignore", "-q", path], { cwd: root }).status === 0;
  }

  function gitScratch(): string {
    const root = scratch();
    git(root, ["init", "-q", "-b", "main"]);
    git(root, ["config", "user.email", "t@example.com"]);
    git(root, ["config", "user.name", "Test"]);
    return root;
  }

  function gitignoreLines(root: string): string[] {
    return readFileSync(join(root, ".gitignore"), "utf8")
      .split(/\r?\n/)
      .map((l) => l.trim());
  }

  it("keeps the root-layout canary pairing verbatim and does not duplicate the ignore", () => {
    const root = scratch();
    scaffoldInto(root, "", "", "new");
    expect(canaryUnderRootRuntimeDir(".repoos")).toBe(true);
    const lines = gitignoreLines(root);
    expect(lines).toContain(".repoos/*");
    expect(lines).toContain("!.repoos/canary.txt");
    // The cache-dir rule IS the root-runtime rule here; the extra entry must
    // not be appended on top of it.
    expect(lines.filter((l) => l === ".repoos/*")).toHaveLength(1);
    expect(lines).toContain(".DS_Store");
  });

  it("namespaced init also ignores the root .repoos/ runtime directory", () => {
    const root = scratch();
    scaffoldInto(root, "", "repoos", "new");
    expect(canaryUnderRootRuntimeDir("repoos/.repoos")).toBe(false);
    const lines = gitignoreLines(root);
    // Canary pairing intact, plus the root runtime dir and macOS metadata.
    expect(lines).toContain("repoos/.repoos/*");
    expect(lines).toContain("!repoos/.repoos/canary.txt");
    expect(lines).toContain(".repoos/*");
    expect(lines).toContain(".DS_Store");
  });

  it("skips the root runtime ignore when the cache dir lives inside root .repoos/", () => {
    // Namespace ".repoos" puts the cache dir at .repoos/.repoos — a blanket
    // root ignore would swallow the canary's parent directory and defeat the
    // negation, so init leaves that layout's pairing alone.
    const root = scratch();
    scaffoldInto(root, "", ".repoos", "new");
    const lines = gitignoreLines(root);
    expect(lines).toContain(".repoos/.repoos/*");
    expect(lines).toContain("!.repoos/.repoos/canary.txt");
    expect(lines).not.toContain(".repoos/*");
    expect(lines).toContain(".DS_Store");
  });

  it("fresh namespaced init: runtime db, logs and nested .DS_Store never reach git status; canary stays tracked", () => {
    const root = gitScratch();
    scaffoldInto(root, "", "repoos", "new");

    // Commit the scaffold so the tree starts clean; the canary counter ships
    // tracked because init's gitignore negation re-includes it.
    git(root, ["add", "-A"]);
    git(root, ["commit", "-q", "-m", "init"]);
    expect(git(root, ["status", "--porcelain"])).toBe("");

    // Simulate serving RepoOS here + Finder metadata on macOS: the runtime
    // database under the configured cacheDir, hardcoded root-level runtime
    // state, and .DS_Store files at arbitrary depth.
    writeFileSync(join(root, "repoos/.repoos/repoos.db"), "");
    mkdirSync(join(root, ".repoos"), { recursive: true });
    writeFileSync(join(root, ".repoos/repoos.db"), "");
    mkdirSync(join(root, ".repoos/logs"), { recursive: true });
    writeFileSync(join(root, ".repoos/logs/system.log"), "");
    writeFileSync(join(root, ".DS_Store"), "");
    writeFileSync(join(root, "repoos/work/.DS_Store"), "");

    expect(git(root, ["status", "--porcelain"])).toBe("");
    expect(isIgnored(root, "repoos/.repoos/repoos.db")).toBe(true);
    expect(isIgnored(root, ".repoos/repoos.db")).toBe(true);
    expect(isIgnored(root, ".repoos/logs/system.log")).toBe(true);
    expect(isIgnored(root, "repoos/work/.DS_Store")).toBe(true);
    // The canary exception still outranks both ignore globs.
    expect(isIgnored(root, "repoos/.repoos/canary.txt")).toBe(false);
    expect(git(root, ["ls-files", "--", "repoos/.repoos/canary.txt"])).toBe(
      "repoos/.repoos/canary.txt",
    );
  });

  it("fresh root-layout init: runtime db and nested .DS_Store ignored; canary stays tracked", () => {
    const root = gitScratch();
    scaffoldInto(root, "", "", "new");

    git(root, ["add", "-A"]);
    git(root, ["commit", "-q", "-m", "init"]);
    expect(git(root, ["status", "--porcelain"])).toBe("");

    writeFileSync(join(root, ".repoos/repoos.db"), "");
    writeFileSync(join(root, ".repoos/.DS_Store"), "");
    writeFileSync(join(root, "work/.DS_Store"), "");

    expect(git(root, ["status", "--porcelain"])).toBe("");
    expect(isIgnored(root, ".repoos/repoos.db")).toBe(true);
    expect(isIgnored(root, ".repoos/.DS_Store")).toBe(true);
    expect(isIgnored(root, "work/.DS_Store")).toBe(true);
    expect(isIgnored(root, ".repoos/canary.txt")).toBe(false);
    expect(git(root, ["ls-files", "--", ".repoos/canary.txt"])).toBe(".repoos/canary.txt");
  });
});

describe("scaffoldInto gitignore — screenshot attachments (#0682)", () => {
  function git(root: string, args: string[]): string {
    return execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  }

  function isIgnored(root: string, path: string): boolean {
    return spawnSync("git", ["check-ignore", "-q", path], { cwd: root }).status === 0;
  }

  function gitScratch(): string {
    const root = scratch();
    git(root, ["init", "-q", "-b", "main"]);
    git(root, ["config", "user.email", "t@example.com"]);
    git(root, ["config", "user.name", "Test"]);
    return root;
  }

  it("root layout ignores work/.attachments/ and inputs/.attachments/", () => {
    const root = scratch();
    scaffoldInto(root, "", "", "new");
    const lines = readFileSync(join(root, ".gitignore"), "utf8")
      .split(/\r?\n/)
      .map((l) => l.trim());
    expect(lines).toContain("work/.attachments/");
    expect(lines).toContain("inputs/.attachments/");
  });

  it("namespaced layout ignores repoos/work/.attachments/ and repoos/inputs/.attachments/", () => {
    const root = scratch();
    scaffoldInto(root, "", "repoos", "new");
    const lines = readFileSync(join(root, ".gitignore"), "utf8")
      .split(/\r?\n/)
      .map((l) => l.trim());
    expect(lines).toContain("repoos/work/.attachments/");
    // Inputs follow the namespace too (#0703), so the rule tracks the
    // configured dir instead of a top-level `inputs/`.
    expect(lines).toContain("repoos/inputs/.attachments/");
  });

  it("a `repoos shot` attachment never dirties a fresh project", () => {
    const root = gitScratch();
    scaffoldInto(root, "", "repoos", "new");
    git(root, ["add", "-A"]);
    git(root, ["commit", "-q", "-m", "init"]);
    expect(git(root, ["status", "--porcelain"])).toBe("");

    mkdirSync(join(root, "repoos/work/.attachments"), { recursive: true });
    writeFileSync(join(root, "repoos/work/.attachments/shot.png"), "png");
    mkdirSync(join(root, "repoos/inputs/.attachments"), { recursive: true });
    writeFileSync(join(root, "repoos/inputs/.attachments/shot.png"), "png");

    expect(git(root, ["status", "--porcelain"])).toBe("");
    expect(isIgnored(root, "repoos/work/.attachments/shot.png")).toBe(true);
    expect(isIgnored(root, "repoos/inputs/.attachments/shot.png")).toBe(true);
  });

  it("is idempotent — a re-run does not duplicate the attachment rules", () => {
    const root = scratch();
    scaffoldInto(root, "", "repoos", "new");
    scaffoldInto(root, "", "repoos", "new");
    const lines = readFileSync(join(root, ".gitignore"), "utf8")
      .split(/\r?\n/)
      .map((l) => l.trim());
    expect(lines.filter((l) => l === "repoos/work/.attachments/")).toHaveLength(1);
    expect(lines.filter((l) => l === "repoos/inputs/.attachments/")).toHaveLength(1);
  });
});

describe("areaVocabularyTomlAddition — existing-repo areas prompt (#0587)", () => {
  it("appends real [[areas]] rows an existing repoos.toml round-trips", () => {
    const root = scratch();
    const base = 'workDir = "work"\n';
    writeFileSync(join(root, "repoos.toml"), base);
    writeFileSync(
      join(root, "repoos.toml"),
      base + areaVocabularyTomlAddition(["web", "docs"], false),
    );
    expect(loadConfig(root).areas).toEqual([{ name: "web" }, { name: "docs" }]);
  });

  it("keeps the preview-target skeleton commented and references the areas", () => {
    const addition = areaVocabularyTomlAddition(["landing"], true);
    expect(addition).toContain("[[areas]]");
    expect(addition).toContain("# [[preview.targets]]");
    expect(addition).toContain('# areas = ["landing"]');
    expect(addition).toContain("# [[shot.targets]]");
    // Real (uncommented) preview rows would route previews the repo has not set up.
    expect(addition).not.toMatch(/^\[\[preview\.targets\]\]/m);
    expect(addition).not.toMatch(/^\[\[shot\.targets\]\]/m);
  });

  it("is empty when there are no areas to add, so nothing is appended", () => {
    expect(areaVocabularyTomlAddition([], true)).toBe("");
  });
});

describe("existing AGENTS.md RepoOS guidance", () => {
  it("offers a small, marked addition without replacing existing instructions", () => {
    const existing = "# Project instructions\n\nRun pnpm test before opening a PR.\n";
    const addition = repoOSAgentsSectionAddition(existing);

    expect(addition).toContain(REPOOS_AGENTS_SECTION_MARKER);
    expect(existing + addition).toContain("Run pnpm test before opening a PR.");
    expect(existing + addition).toContain("Use the RepoOS UI or `repoos` commands");
  });

  it.each([
    ["marked appendix", `${REPOOS_AGENTS_SECTION_MARKER}\n\n## RepoOS\n`],
    ["fresh scaffold", "This repo uses **RepoOS** for task tracking.\n"],
    ["existing RepoOS wording", "This repository uses RepoOS for task tracking.\n"],
  ])("offers only the missing iOS guidance for %s, once", (_label, existing) => {
    const addition = repoOSAgentsSectionAddition(existing);
    expect(addition).toContain("https://docs.repoos.org/shared-ios-host");
    expect(addition).not.toContain(REPOOS_AGENTS_SECTION_MARKER);
    expect(repoOSAgentsSectionAddition(existing + addition)).toBeNull();
  });

  it("uses the configured workDir in the addition", () => {
    const existing = "# My project\n";
    const addition = repoOSAgentsSectionAddition(existing, "repoos/work");
    expect(addition).toContain("repoos/work/");
  });

  it("defaults to work/ when workDir is not specified", () => {
    const existing = "# My project\n";
    const addition = repoOSAgentsSectionAddition(existing);
    expect(addition).toContain("`work/`");
  });

  it("tells existing repos the configured layout is authoritative (#0586)", () => {
    const addition = repoOSAgentsSectionAddition("# My project\n", "repoos/work");
    expect(addition).not.toBeNull();
    expect(addition).toMatch(/repoos\.toml/);
    expect(addition).toMatch(/authoritative/i);
    expect(addition).toMatch(/never move/i);
  });
});

describe("parseInitFlags — non-interactive new-project flags (#0670)", () => {
  it("defaults to no new-project mode and the current directory", () => {
    const { options, error } = parseInitFlags([], true);
    expect(error).toBeNull();
    expect(options.nonInteractive).toBe(false);
    expect(options.projectDir).toBe("");
    expect(options.commit).toBe(true);
  });

  it("defaults --launch to the TTY state; non-interactive never launches", () => {
    expect(parseInitFlags([], true).options.launch).toBe(true);
    expect(parseInitFlags([], false).options.launch).toBe(false);
  });

  it("accepts --new (and --yes) and reads every documented flag", () => {
    const { options, error } = parseInitFlags(
      [
        "myproj",
        "--new",
        "--description",
        "A tiny app",
        "--areas",
        "web, api ,data",
        "--layout",
        "/",
        "--no-commit",
        "--no-launch",
        "--preview-stub",
        "--json",
      ],
      false,
    );
    expect(error).toBeNull();
    expect(options.nonInteractive).toBe(true);
    expect(options.projectDir).toBe("myproj");
    expect(options.description).toBe("A tiny app");
    expect(options.areas).toEqual(["web", "api", "data"]);
    expect(options.layout).toBe("");
    expect(options.commit).toBe(false);
    expect(options.launch).toBe(false);
    expect(options.previewStub).toBe(true);
    expect(options.json).toBe(true);
  });

  it("treats --yes as an alias for --new", () => {
    expect(parseInitFlags(["--yes"], false).options.nonInteractive).toBe(true);
  });

  it("reads --dir as an alternative to the positional name", () => {
    const { options } = parseInitFlags(["--dir", "sub/proj"], false);
    expect(options.projectDir).toBe("sub/proj");
  });

  it("rejects giving both a name and --dir", () => {
    const { error } = parseInitFlags(["a", "--dir", "b"], false);
    expect(error).toContain("!");
    expect(error).toContain("not both");
  });

  it("reports an unknown flag instead of silently ignoring it", () => {
    const { error } = parseInitFlags(["--bogus"], false);
    expect(error).toBe("!Unknown flag `--bogus`.");
  });

  it("reports a missing value for a flag that needs one", () => {
    expect(parseInitFlags(["--description"], false).error).toContain("needs a value");
    expect(parseInitFlags(["--areas"], false).error).toContain("needs a value");
    expect(parseInitFlags(["--dir"], false).error).toContain("needs a value");
  });

  it("rejects an invalid --layout namespace", () => {
    expect(parseInitFlags(["--layout", "/etc"], false).error).toContain("!");
  });

  it("reads an inline --description-file", () => {
    const root = scratch();
    const file = join(root, "desc.md");
    writeFileSync(file, "# Project\n\nSome **markdown**.\n");
    const { options } = parseInitFlags(["--description-file", file], false);
    expect(options.description).toBe("# Project\n\nSome **markdown**.");
  });

  it("reports an unreadable --description-file", () => {
    const { error } = parseInitFlags(["--description-file", "/no/such/file.md"], false);
    expect(error).toContain("Cannot read --description-file");
  });
});

const CLI_PATH = join(findRepoRoot(process.cwd()), "dist/cli/index.js");
const CLI_BUILT = existsSync(CLI_PATH);

describe.skipIf(!CLI_BUILT)("repoos init --new integration (no TTY) (#0670)", () => {
  function runInit(cwd: string, args: string[]): { status: number | null; out: string } {
    const res = spawnSync(process.execPath, [CLI_PATH, "init", ...args], {
      cwd,
      encoding: "utf8",
      // /dev/null stdin = no TTY; the child must not block on prompts.
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, NO_COLOR: "1" },
      timeout: 30_000,
    });
    return { status: res.status, out: (res.stdout ?? "") + (res.stderr ?? "") };
  }

  it("creates the project, seeds the vision starter, and honours the flags", () => {
    const root = scratch();
    const { status, out } = runInit(root, [
      "proj",
      "--new",
      "--description",
      "A tiny book-club app",
      "--areas",
      "web,api",
      "--no-launch",
    ]);

    expect(status).toBe(0);
    // Starter is the new-project one, not read-the-codebase.
    expect(existsSync(join(root, "proj/repoos/work/0002-flesh-out-the-vision.md"))).toBe(true);
    expect(existsSync(join(root, "proj/repoos/work/0002-read-the-codebase.md"))).toBe(false);

    const starter = readTask(root, "proj/repoos/work/0002-flesh-out-the-vision.md");
    expect(starter.body).toContain("A tiny book-club app");
    expect(loadConfig(join(root, "proj")).areas).toEqual([{ name: "web" }, { name: "api" }]);
    expect(out).toContain("Seeded starter task #0002");
    expect(out).toContain("repoos serve");
  }, 30_000);

  it("makes an initial commit by default and skips it with --no-commit", () => {
    const committed = scratch();
    expect(runInit(committed, ["a", "--new", "--no-launch"]).status).toBe(0);
    const log = execFileSync("git", ["log", "--oneline"], {
      cwd: join(committed, "a"),
      encoding: "utf8",
    });
    expect(log.trim().length).toBeGreaterThan(0);

    const uncommitted = scratch();
    expect(runInit(uncommitted, ["b", "--new", "--no-commit", "--no-launch"]).status).toBe(0);
    const log2 = spawnSync("git", ["log", "--oneline"], {
      cwd: join(uncommitted, "b"),
      encoding: "utf8",
    });
    // No commits yet → git exits non-zero with no revision.
    expect(log2.status).not.toBe(0);
  }, 30_000);

  it("refuses without --new and prints the actionable command, warning off git init", () => {
    const root = scratch();
    const { status, out } = runInit(root, ["whatever"]);
    expect(status).not.toBe(0);
    expect(out).toContain("Not a TTY");
    expect(out).toContain("repoos init <name> --new");
    expect(out).toMatch(/Do NOT run `git init` first/);
    expect(existsSync(join(root, "whatever"))).toBe(false);
  }, 30_000);

  it("refuses to overwrite a non-empty directory without --force", () => {
    const root = scratch();
    mkdirSync(join(root, "busy"), { recursive: true });
    writeFileSync(join(root, "busy/keep.txt"), "x");
    const refused = runInit(root, ["busy", "--new", "--no-launch"]);
    expect(refused.status).not.toBe(0);
    expect(refused.out).toContain("--force");
    expect(existsSync(join(root, "busy/repoos.toml"))).toBe(false);

    const forced = runInit(root, ["busy", "--new", "--force", "--no-launch"]);
    expect(forced.status).toBe(0);
    expect(existsSync(join(root, "busy/repoos.toml"))).toBe(true);
  }, 30_000);

  it("prints machine-readable JSON with --json", () => {
    const root = scratch();
    const { status, out } = runInit(root, ["j", "--new", "--json", "--no-launch"]);
    expect(status).toBe(0);
    const parsed = JSON.parse(out.slice(out.indexOf("{")));
    // macOS tmpdir can be /var → /private/var; compare the resolved path.
    expect(realpathSync(parsed.root)).toBe(realpathSync(join(root, "j")));
    expect(parsed.tasks).toEqual([{ id: "0002" }]);
    expect(Array.isArray(parsed.created)).toBe(true);
  }, 30_000);
});
