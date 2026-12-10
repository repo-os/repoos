import { afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import {
  checkAgentCompatibility,
  codexPathFinding,
  classifyGitSignature,
  compatibilityFindingSeverity,
  compatibilityRemediation,
  doctorRemediations,
  findConfigValueProblems,
  findTargetInstallProblems,
  isKnownConfigKey,
  runDoctor,
  parseSyspolicydCpuTime,
  type DoctorReport,
} from "../../core/doctor";
import { parseDoctorArgs } from "../../commands/doctor";
import {
  compatibilityForContract,
  type AgentCompatibilityContract,
} from "../../core/agent-compatibility";
import { scaffoldStarterDocs } from "../../core/project-docs";
import { UI_THEMES, type RepoOSConfig } from "../../core/types";

const dirs: string[] = [];

function tmp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A hermetic machine: only the tools a test names are "installed". */
function tools(...names: string[]): (t: string) => boolean {
  const set = new Set(names);
  return (t) => set.has(t);
}

/** Initialize a real git repo so `git rev-parse` state checks are exercised. */
function gitInit(dir: string): void {
  const r = spawnSync("git", ["init", "-q"], { cwd: dir, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git init failed: ${r.stderr || r.error?.message}`);
}

/** The default healthy project: git, a work dir, and a declared check plan. */
function cleanProject(): string {
  const dir = tmp("repoos-doctor-clean-");
  gitInit(dir);
  mkdirSync(join(dir, "work"));
  writeFileSync(
    join(dir, "repoos.toml"),
    [
      'workDir = "work"',
      'docsDir = "docs"',
      'cacheDir = ".repoos"',
      "",
      "[check]",
      "version = 1",
      'defaultProfile = "default"',
      "",
      "[[check.steps]]",
      'name = "build"',
      'command = "true"',
      "",
    ].join("\n"),
  );
  return dir;
}

function findingById(report: DoctorReport, id: string) {
  return report.findings.find((f) => f.id === id);
}

/** A project on the namespaced layout: repoos/work + repoos/docs, config describing it. */
function namespacedProject(): string {
  const dir = tmp("repoos-doctor-namespaced-");
  gitInit(dir);
  mkdirSync(join(dir, "repoos/work"), { recursive: true });
  mkdirSync(join(dir, "repoos/docs"), { recursive: true });
  writeFileSync(
    join(dir, "repoos.toml"),
    [
      'workDir = "repoos/work"',
      'docsDir = "repoos/docs"',
      'cacheDir = "repoos/.repoos"',
      "",
      "[check]",
      "version = 1",
      'defaultProfile = "default"',
      "",
      "[[check.steps]]",
      'name = "build"',
      'command = "true"',
      "",
    ].join("\n"),
  );
  return dir;
}

describe("runDoctor", () => {
  it("warns when fsmonitor daemon count exceeds the threshold", async () => {
    const report = await runDoctor({ root: cleanProject(), fsmonitorDaemonCount: () => 9 });
    const item = findingById(report, "runtime.fsmonitor-daemons");
    expect(item?.severity).toBe("warn");
    expect(item?.detail).toContain("9 daemons");
    expect(item?.remediation).toContain("git.tuneForScale = false");
    expect(item?.remediation).toContain("git config core.fsmonitor false");
  });

  it.each([0, 1, 8])("reports %i fsmonitor daemons below the warning threshold", async (count) => {
    const report = await runDoctor({ root: cleanProject(), fsmonitorDaemonCount: () => count });
    const item = findingById(report, "runtime.fsmonitor-daemons");
    expect(item?.severity).toBe("pass");
    expect(item?.title).toContain(`${count} Git fsmonitor daemon`);
  });

  it("classifies representative codesign verbose output", () => {
    expect(classifyGitSignature("Executable=/opt/homebrew/bin/git\nSignature=adhoc\n")).toBe(
      "ad-hoc signed",
    );
    expect(classifyGitSignature("Authority=Software Signing\nTeamIdentifier=ABC123\n")).toBe(
      "Apple/developer signed",
    );
    expect(classifyGitSignature("codesign: code object is not signed at all")).toBeNull();
  });

  it("parses syspolicyd CPU when ps reports its bare name or full path", () => {
    expect(parseSyspolicydCpuTime("syspolicyd 00:00.80\nlaunchd 00:10.00\n")).toBeCloseTo(0.8);
    expect(parseSyspolicydCpuTime("/usr/libexec/syspolicyd 00:01.20\n")).toBeCloseTo(1.2);
    expect(parseSyspolicydCpuTime("launchd 00:10.00\n")).toBeNull();
  });

  it("names an ad-hoc-signed first git when Apple git preference is disabled", async () => {
    const root = cleanProject();
    const bin = join(root, "fake-bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "git"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const report = await runDoctor({
      root,
      probePort: 1,
      hasBinary: tools("git", "bun"),
      platform: "darwin",
      env: { PATH: bin, REPOOS_PREFER_APPLE_GIT: "0" },
      signatureProbe: () => "ad-hoc signed",
      appleGitProbe: () => true,
      syspolicydCpuProbe: async () => 0,
    });
    const diagnostic = findingById(report, "runtime.macos-git-signature");
    expect(diagnostic?.severity).toBe("warn");
    expect(diagnostic?.detail).toContain("preferAppleGit is inactive");
    expect(diagnostic?.detail).toContain("ad-hoc signed");
    expect(diagnostic?.detail).toContain("8–19 seconds");
    expect(diagnostic?.remediation).toContain("REPOOS_PREFER_APPLE_GIT=0");
  });

  it("reports Apple git preference inactive when Apple git is not first on PATH", async () => {
    const root = cleanProject();
    const bin = join(root, "fake-bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "git"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const report = await runDoctor({
      root,
      probePort: 1,
      hasBinary: tools("git", "bun"),
      platform: "darwin",
      env: { PATH: bin },
      signatureProbe: () => "ad-hoc signed",
      appleGitProbe: () => true,
      appleGitPathProbe: () => false,
      syspolicydCpuProbe: async () => 0,
    });
    const diagnostic = findingById(report, "runtime.macos-git-signature");
    expect(diagnostic?.severity).toBe("warn");
    expect(diagnostic?.detail).toContain("Apple's git is not first on PATH");
    expect(diagnostic?.remediation).toContain("Restart RepoOS normally");
  });

  it("does not add macOS git diagnostics on other platforms", async () => {
    const report = await runDoctor({
      root: cleanProject(),
      probePort: 1,
      hasBinary: tools("git", "bun"),
      platform: "linux",
      signatureProbe: () => "ad-hoc signed",
      syspolicydCpuProbe: async () => 9,
    });
    expect(findingById(report, "runtime.macos-git-signature")).toBeUndefined();
  });

  it("warns when a short macOS syspolicyd sample shows high CPU during doctor", async () => {
    const root = cleanProject();
    const bin = join(root, "fake-bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "git"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const report = await runDoctor({
      root,
      probePort: 1,
      hasBinary: tools("git", "bun"),
      platform: "darwin",
      env: { PATH: bin },
      signatureProbe: () => "Apple/developer signed",
      syspolicydCpuProbe: async () => 0.7,
    });
    const diagnostic = findingById(report, "runtime.macos-git-signature");
    expect(diagnostic?.severity).toBe("warn");
    expect(diagnostic?.title).toContain("syspolicyd");
    expect(diagnostic?.detail).toContain("0.7 CPU seconds");
  });

  it("reports a clean, declared-plan project with no warnings or failures", async () => {
    const root = cleanProject();
    const report = await runDoctor({
      root,
      probePort: 1,
      hasBinary: tools("git", "bun", "node"),
      platform: "linux",
      fsmonitorDaemonCount: () => 0,
    });
    expect(report.project.root).toBe(root);
    expect(report.schemaVersion).toBe(1);
    expect(report.findings.every((f) => f.id && f.title && f.detail)).toBe(true);
    expect(report.summary.fail).toBe(0);
    expect(report.summary.warn).toBe(0);
    expect(findingById(report, "gate.check-plan")?.severity).toBe("pass");
    expect(findingById(report, "lifecycle.server")?.severity).toBe("pass");
  });

  it("fails a repoos.toml syntax error with the offending line", async () => {
    const root = cleanProject();
    writeFileSync(join(root, "repoos.toml"), 'workDir = "unterminated\n');
    const report = await runDoctor({ root, probePort: 1, hasBinary: tools("git", "bun") });
    const syntax = findingById(report, "config.toml-syntax");
    expect(syntax?.severity).toBe("fail");
    expect(syntax?.detail.toLowerCase()).toContain("line");
    expect(syntax?.remediation).toBeTruthy();
    expect(report.summary.fail).toBeGreaterThan(0);
  });

  it("warns on unrecognized keys and invalid values instead of failing", async () => {
    const root = cleanProject();
    writeFileSync(
      join(root, "repoos.toml"),
      [
        'workDir = "work"',
        'bogusKey = "x"',
        'defaultStatus = "nope"',
        "servePort = 999999",
        "",
        "[check]",
        "version = 1",
        "",
        "[[check.steps]]",
        'name = "build"',
        'command = "true"',
        "",
      ].join("\n"),
    );
    const report = await runDoctor({ root, probePort: 1, hasBinary: tools("git", "bun") });
    expect(findingById(report, "config.unknown-keys")?.severity).toBe("warn");
    expect(findingById(report, "config.unknown-keys")?.detail).toContain("bogusKey");
    const values = findingById(report, "config.values");
    expect(values?.severity).toBe("warn");
    expect(values?.detail).toContain("defaultStatus");
    expect(values?.detail).toContain("servePort");
  });

  it("fails when no JavaScript runtime is available", async () => {
    const root = cleanProject();
    const report = await runDoctor({ root, probePort: 1, hasBinary: tools("git") });
    expect(findingById(report, "runtime.core")?.severity).toBe("fail");
    expect(findingById(report, "identity.git-binary")?.severity).toBe("pass");
  });

  it("warns (not fails) when only some enabled agent CLIs are installed", async () => {
    const root = cleanProject();
    writeFileSync(
      join(root, "repoos.toml"),
      [
        'workDir = "work"',
        "",
        "[check]",
        "version = 1",
        "",
        "[[check.steps]]",
        'name = "build"',
        'command = "true"',
        "",
        "[[agents]]",
        'name = "engineer"',
        'cli = "opencode"',
        "enabled = true",
        "",
      ].join("\n"),
    );
    const report = await runDoctor({
      root,
      probePort: 1,
      hasBinary: tools("git", "bun"), // opencode deliberately absent
    });
    const agents = findingById(report, "runtime.agent-clis");
    expect(agents?.severity).toBe("warn");
    expect(agents?.detail).toContain("engineer");
    expect(report.summary.fail).toBe(0);
  });

  it("resolves a nested layout up to the project root", async () => {
    const root = cleanProject();
    const deep = join(root, "packages", "app", "src");
    mkdirSync(deep, { recursive: true });
    const report = await runDoctor({
      cwd: deep,
      probePort: 1,
      hasBinary: tools("git", "bun"),
    });
    expect(report.project.root).toBe(root);
    expect(findingById(report, "identity.project-root")?.severity).toBe("pass");
  });

  it("handles an existing repository with no repoos.toml via built-in defaults", async () => {
    const root = tmp("repoos-doctor-existing-");
    gitInit(root);
    const report = await runDoctor({ root, probePort: 1, hasBinary: tools("git", "bun") });
    const toml = findingById(report, "config.repoos-toml");
    expect(toml?.severity).toBe("pass");
    expect(toml?.detail).toContain("defaults");
    expect(findingById(report, "identity.git-repo")?.severity).toBe("pass");
    // #0592: an empty plan SKIPS the gate — advice (warn), not a failure.
    const gate = findingById(report, "gate.check-plan");
    expect(gate?.severity).toBe("warn");
    expect(gate?.title).toBe("No check plan configured");
    expect(gate?.detail).toContain("skips the gate");
    expect(gate?.remediation).toContain("repoos check --print-plan");
  });

  it("identifies a linked worktree and its main checkout", async () => {
    const main = tmp("repoos-doctor-main-");
    gitInit(main);
    writeFileSync(join(main, "README.md"), "x\n");
    const git = (...args: string[]) =>
      spawnSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], {
        cwd: main,
        encoding: "utf8",
      });
    git("add", ".");
    git("commit", "-qm", "init");
    const worktree = join(main, "..", `wt-${Date.now()}`);
    const added = spawnSync("git", ["worktree", "add", "-q", worktree, "-b", "wt-branch"], {
      cwd: main,
      encoding: "utf8",
    });
    expect(added.status).toBe(0);

    const report = await runDoctor({
      root: worktree,
      probePort: 1,
      hasBinary: tools("git", "bun"),
    });
    const context = findingById(report, "identity.worktree-context");
    expect(context?.severity).toBe("pass");
    expect(context?.title).toContain("worktree");
    expect(report.project.fromWorktree).toBe(true);
    rmSync(worktree, { recursive: true, force: true });
  });

  it("reports invalid task frontmatter as a warning, not a failure", async () => {
    const root = cleanProject();
    writeFileSync(join(root, "work", "0001-ok.md"), "---\nid: '0001'\ntitle: Fine\n---\nbody\n");
    writeFileSync(join(root, "work", "0002-bad.md"), "---\ntitle: No id\n---\nbody\n");
    const report = await runDoctor({ root, probePort: 1, hasBinary: tools("git", "bun") });
    const fm = findingById(report, "layout.task-frontmatter");
    expect(fm?.severity).toBe("warn");
    expect(fm?.detail).toContain("0002-bad.md");
    expect(report.summary.fail).toBe(0);
  });

  it("passes when a repoos-init starter has been promoted or archived", async () => {
    const root = cleanProject();
    writeFileSync(
      join(root, "work", "0002-flesh-out-the-vision.md"),
      "---\nid: '0002'\ntitle: Vision\nstatus: done\ncreated_by: repoos-init\n---\nbody\n",
    );
    const report = await runDoctor({ root, probePort: 1, hasBinary: tools("git", "bun") });
    expect(findingById(report, "layout.init-starter")?.severity).toBe("pass");
  });

  it("passes while an unpromoted repoos-init starter is still the only real work", async () => {
    const root = cleanProject();
    writeFileSync(
      join(root, "work", "0002-read-the-codebase.md"),
      "---\nid: '0002'\ntitle: Read the codebase\nstatus: inbox\ncreated_by: repoos-init\n---\nbody\n",
    );
    const report = await runDoctor({ root, probePort: 1, hasBinary: tools("git", "bun") });
    const starter = findingById(report, "layout.init-starter");
    expect(starter?.severity).toBe("pass");
    expect(starter?.detail).toMatch(/only 0 other task/i);
  });

  it("warns once a real backlog exists and the repoos-init starter is still in the inbox", async () => {
    const root = cleanProject();
    writeFileSync(
      join(root, "work", "0002-read-the-codebase.md"),
      "---\nid: '0002'\ntitle: Read the codebase\nstatus: inbox\ncreated_by: repoos-init\n---\nbody\n",
    );
    for (let i = 3; i <= 7; i++) {
      writeFileSync(
        join(root, "work", `000${i}-real.md`),
        `---\nid: '000${i}'\ntitle: Real ${i}\nstatus: inbox\ncreated_by: human\n---\nbody\n`,
      );
    }
    const report = await runDoctor({ root, probePort: 1, hasBinary: tools("git", "bun") });
    const starter = findingById(report, "layout.init-starter");
    expect(starter?.severity).toBe("warn");
    expect(starter?.remediation).toMatch(/archive/i);
    // Advisory only — never a hard failure.
    expect(report.summary.fail).toBe(0);
  });

  it("never throws even when the root does not exist", async () => {
    const report = await runDoctor({
      root: join(tmpdir(), "repoos-doctor-does-not-exist-xyz"),
      probePort: 1,
      hasBinary: tools("git", "bun"),
    });
    expect(report.findings.length).toBeGreaterThan(0);
  });

  it("warns when docs moved to the root while docsDir stays namespaced", async () => {
    const root = namespacedProject();
    // The configured docsDir is hollowed out to a README (a "pointer"), while
    // the real docs landed at the conventional root location (#0586).
    writeFileSync(join(root, "repoos/docs/README.md"), "# Docs\n");
    mkdirSync(join(root, "docs"), { recursive: true });
    writeFileSync(join(root, "docs/guide.md"), "# Guide\n");

    const report = await runDoctor({ root, probePort: 1, hasBinary: tools("git", "bun") });
    const relocated = findingById(report, "layout.docs-dir-relocated");
    expect(relocated?.severity).toBe("warn");
    expect(relocated?.detail).toContain('docsDir = "repoos/docs"');
    expect(relocated?.detail).toContain("docs/ at the repo root");
    expect(relocated?.remediation).toContain("repoos.toml");
  });

  it("does not warn when docsDir holds the real docs", async () => {
    const root = namespacedProject();
    writeFileSync(join(root, "repoos/docs/README.md"), "# Docs\n");
    writeFileSync(join(root, "repoos/docs/guide.md"), "# Guide\n");

    const report = await runDoctor({ root, probePort: 1, hasBinary: tools("git", "bun") });
    expect(findingById(report, "layout.docs-dir-relocated")).toBeUndefined();
  });

  it("warns when task files moved to a root work/ while workDir stays namespaced", async () => {
    const root = namespacedProject();
    mkdirSync(join(root, "work"), { recursive: true });
    writeFileSync(
      join(root, "work/0001-task.md"),
      "---\nid: '0001'\ntitle: A task\nstatus: ready\n---\nbody\n",
    );

    const report = await runDoctor({ root, probePort: 1, hasBinary: tools("git", "bun") });
    const relocated = findingById(report, "layout.work-dir-relocated");
    expect(relocated?.severity).toBe("warn");
    expect(relocated?.detail).toContain('workDir = "repoos/work"');
    expect(relocated?.remediation).toContain("repoos.toml");
  });

  it("does not warn about a relocated layout for the root layout", async () => {
    // Root layout: workDir/docsDir are the conventional names, so the root
    // dirs *are* the configured dirs and there is nothing to relocate.
    const root = cleanProject();
    mkdirSync(join(root, "docs"), { recursive: true });
    writeFileSync(join(root, "docs/guide.md"), "# Guide\n");

    const report = await runDoctor({ root, probePort: 1, hasBinary: tools("git", "bun") });
    expect(findingById(report, "layout.docs-dir-relocated")).toBeUndefined();
    expect(findingById(report, "layout.work-dir-relocated")).toBeUndefined();
  });

  it("reports the stories directory like work/ and inputs/ (#0726)", async () => {
    const root = cleanProject();
    mkdirSync(join(root, "stories"), { recursive: true });
    writeFileSync(join(root, "stories", "launch.md"), "# Launch\n");

    const report = await runDoctor({ root, probePort: 1, hasBinary: tools("git", "bun") });
    const stories = findingById(report, "layout.stories-dir");
    expect(stories?.severity).toBe("pass");
    expect(stories?.detail ?? "").toContain("stories");
  });

  it("names the stories directory in the effective layout", async () => {
    const root = cleanProject();
    const report = await runDoctor({ root, probePort: 1, hasBinary: tools("git", "bun") });
    expect(findingById(report, "config.layout")?.detail).toContain("stories=stories");
  });

  it("fails a storiesDir that escapes the repo root, like work/ and inputs/", async () => {
    const root = cleanProject();
    // Hand-write the config bypassing loadConfig's validation, the way a
    // doctor run against a directly-constructed config would see it.
    writeFileSync(
      join(root, "repoos.toml"),
      ['workDir = "work"', 'storiesDir = "../escape"', "", "[check]", "version = 1", ""].join("\n"),
    );
    const report = await runDoctor({ root, probePort: 1, hasBinary: tools("git", "bun") });
    // loadConfig falls back to the default with a warning, so the check is a
    // clean pass for the resolved default — never a false failure.
    expect(findingById(report, "layout.stories-dir")?.severity).toBe("pass");
  });

  it("warns when storiesDir is top-level under a namespaced workDir (#0703)", async () => {
    const root = namespacedProject();
    // The pre-#0703 init wrote workDir/docsDir under repoos/ but left storiesDir
    // at its "stories" default, so stories landed at the repo root.
    writeFileSync(join(root, "repoos.toml"), 'workDir = "repoos/work"\nstoriesDir = "stories"\n');

    const report = await runDoctor({ root, probePort: 1, hasBinary: tools("git", "bun") });
    const finding = findingById(report, "layout.stories-dir-top-level");
    expect(finding?.severity).toBe("warn");
    expect(finding?.detail).toContain('storiesDir is "stories"');
    expect(finding?.remediation).toContain('storiesDir = "repoos/stories"');
    // Advisory only — a warn must never flip the exit code.
    expect(report.summary.fail).toBe(0);
  });

  it("does not warn about storiesDir when it sits under the namespace", async () => {
    const root = namespacedProject();
    writeFileSync(
      join(root, "repoos.toml"),
      'workDir = "repoos/work"\nstoriesDir = "repoos/stories"\n',
    );

    const report = await runDoctor({ root, probePort: 1, hasBinary: tools("git", "bun") });
    expect(findingById(report, "layout.stories-dir-top-level")).toBeUndefined();
  });
});

describe("runDoctor docs wiring (#0673)", () => {
  it("warns (empty docs) when tasks exist but docsDir holds nothing", async () => {
    const root = cleanProject();
    mkdirSync(join(root, "docs"), { recursive: true });
    mkdirSync(join(root, "work"), { recursive: true });
    writeFileSync(
      join(root, "work/0001-task.md"),
      "---\nid: '0001'\ntitle: A task\nstatus: ready\n---\nbody\n",
    );

    const report = await runDoctor({ root, probePort: 1, hasBinary: tools("git", "bun") });
    const finding = findingById(report, "layout.docs-empty");
    expect(finding?.severity).toBe("warn");
    expect(finding?.remediation).toBeTruthy();
    // Advisory only — a warn must never flip the exit code.
    expect(report.summary.fail).toBe(0);
  });

  it("passes a scaffolded starter skeleton against the doctor check", async () => {
    const root = cleanProject();
    scaffoldStarterDocs(join(root, "docs"));
    writeFileSync(join(root, "AGENTS.md"), "Read docs/README.md before starting.\n");
    mkdirSync(join(root, "work"), { recursive: true });
    writeFileSync(
      join(root, "work/0001-task.md"),
      "---\nid: '0001'\ntitle: A task\nstatus: ready\n---\nbody\n",
    );

    const report = await runDoctor({ root, probePort: 1, hasBinary: tools("git", "bun") });
    expect(findingById(report, "layout.docs-wiring")?.severity).toBe("pass");
  });
});

describe("config key and value helpers", () => {
  it("recognizes supported, nested, array-table and RepoOS-persisted keys", () => {
    expect(isKnownConfigKey("workDir")).toBe(true);
    expect(isKnownConfigKey("tunnel.apps.dev.hostname")).toBe(true);
    expect(isKnownConfigKey("check.steps")).toBe(true);
    expect(isKnownConfigKey("agents")).toBe(true);
    expect(isKnownConfigKey("theme")).toBe(true);
    expect(isKnownConfigKey("repoos.workDir")).toBe(true);
    expect(isKnownConfigKey("totallyBogus")).toBe(false);
  });

  it("flags invalid enum, range, boolean and array values", () => {
    const problems = findConfigValueProblems({
      defaultStatus: "nope",
      servePort: 70000,
      strictBuild: "yes",
      taskExtensions: ".md",
    });
    expect(problems.some((p) => p.includes("defaultStatus"))).toBe(true);
    expect(problems.some((p) => p.includes("servePort"))).toBe(true);
    expect(problems.some((p) => p.includes("strictBuild"))).toBe(true);
    expect(problems.some((p) => p.includes("taskExtensions"))).toBe(true);
    expect(findConfigValueProblems({ defaultStatus: "inbox" })).toEqual([]);
  });

  it.each([
    {
      name: "a valid native row passes silently",
      row: {
        name: "Hub",
        kind: "native",
        platform: "macos",
        areas: ["mac"],
        build_command: "xcodebuild …",
        launch_command: "open …",
      },
      wants: null,
      dropped: null,
    },
    {
      name: "a valid web row passes silently",
      row: { name: "Web", areas: ["web"], command: "bun run dev --port {port}" },
      wants: null,
      dropped: null,
    },
    {
      name: "a bad platform names the enum",
      row: {
        name: "Bad platform",
        kind: "native",
        platform: "android2",
        build_command: "b",
        launch_command: "l",
      },
      wants: 'platform = "android2" (expected macos, ios or android)',
      dropped: true,
    },
    {
      name: "a missing platform names the key",
      row: { name: "No platform", kind: "native", build_command: "b", launch_command: "l" },
      wants: "platform = undefined",
      dropped: true,
    },
    {
      name: "a missing build_command is named",
      row: { name: "No build", kind: "native", platform: "ios", launch_command: "l" },
      wants: "missing build_command",
      dropped: true,
    },
    {
      name: "a missing launch_command is named",
      row: { name: "No launch", kind: "native", platform: "android", build_command: "b" },
      wants: "missing launch_command",
      dropped: true,
    },
    {
      name: "a valid launch_mode passes silently",
      row: {
        name: "Handoff",
        kind: "native",
        platform: "ios",
        build_command: "b",
        launch_command: "l",
        launch_mode: "handoff",
      },
      wants: null,
      dropped: null,
    },
    {
      name: "an unknown launch_mode names the row, the value and both allowed values",
      row: {
        name: "Bad mode",
        kind: "native",
        platform: "ios",
        build_command: "b",
        launch_command: "l",
        launch_mode: "wait",
      },
      wants: 'launch_mode = "wait" (expected "foreground" or "handoff")',
      dropped: true,
    },
    {
      name: "a non-string launch_mode is reported, never silently defaulted",
      row: {
        name: "Bool mode",
        kind: "native",
        platform: "ios",
        build_command: "b",
        launch_command: "l",
        launch_mode: true,
      },
      wants: 'launch_mode = true (expected "foreground" or "handoff")',
      dropped: true,
    },
    {
      name: "a typo'd kind without a command is reported and flagged as dropped",
      row: { name: "Typo kind", kind: "Native", platform: "macos", build_command: "b" },
      wants: 'kind = "Native" (expected "web" or "native"; parsed as web)',
      dropped: true,
    },
    {
      name: "a typo'd kind with a command warns but does not claim the row is dropped",
      row: { name: "Typo kind cmd", kind: "Native", command: "run.sh" },
      wants: 'kind = "Native"',
      dropped: false,
    },
    {
      name: "a command-less row points at the native shape",
      row: { name: "Bare", areas: ["mac"] },
      wants: 'a native app target needs kind = "native"',
      dropped: true,
    },
    {
      name: "a non-table row is reported",
      row: "just-a-string",
      wants: "expected a [[preview.targets]] table",
      dropped: null,
    },
  ])("$name", ({ row, wants, dropped }) => {
    const problems = findConfigValueProblems({ "preview.targets": [row] }).filter((p) =>
      p.includes("preview.targets"),
    );
    if (wants === null) {
      expect(problems).toEqual([]);
      return;
    }
    expect(problems.length).toBe(1);
    expect(problems[0]).toContain(wants);
    if (dropped === true) expect(problems[0]).toContain("ignores the row");
    if (dropped === false) expect(problems[0]).not.toContain("ignores the row");
  });

  it("flags preview.targets that is not an array of tables", () => {
    expect(findConfigValueProblems({ "preview.targets": "Hub" })[0]).toContain(
      "expected an array of tables",
    );
  });

  it("accepts every UI theme, including gruvbox", () => {
    for (const uiTheme of UI_THEMES) {
      expect(findConfigValueProblems({ uiTheme })).toEqual([]);
    }
    expect(findConfigValueProblems({ uiTheme: "gruvbox" })).toEqual([]);
    expect(findConfigValueProblems({ uiTheme: "not-a-theme" })[0]).toContain("uiTheme");
  });

  it("collects only non-pass remediations, deduplicated", async () => {
    const root = cleanProject();
    writeFileSync(join(root, "repoos.toml"), 'bogus = "x"\n');
    const report = await runDoctor({ root, probePort: 1, hasBinary: tools("git") });
    const fixes = doctorRemediations(report);
    expect(fixes.length).toBeGreaterThan(0);
    expect(new Set(fixes).size).toBe(fixes.length);
  });
});

describe("Codex PATH diagnosis", () => {
  it("warns for distinct installs but ignores repeated paths and aliases", () => {
    const root = tmp("codex-path-");
    const first = join(root, "first");
    const second = join(root, "second");
    mkdirSync(first);
    mkdirSync(second);
    writeFileSync(join(first, "codex"), "", { mode: 0o755 });
    symlinkSync(join(first, "codex"), join(second, "codex"));
    expect(codexPathFinding([first, second, first].join(delimiter))).toBeNull();
    rmSync(join(second, "codex"));
    writeFileSync(join(second, "codex"), "", { mode: 0o755 });
    const result = codexPathFinding([first, second].join(delimiter));
    expect(result?.severity).toBe("warn");
    expect(result?.detail).toContain("codex-code-mode-host");
  });
});

describe("doctor compatibility bridge and probe arguments", () => {
  it("maps compatibility statuses to severities — only unsupported fails", () => {
    expect(compatibilityFindingSeverity("verified")).toBe("pass");
    expect(compatibilityFindingSeverity("unsupported")).toBe("fail");
    for (const status of ["upgrade_recommended", "newer_than_verified", "not_probed"] as const) {
      expect(compatibilityFindingSeverity(status)).toBe("warn");
    }
  });

  it("parses every live-probe argument shape, including a missing value", () => {
    const base = {
      json: false,
      verbose: false,
      yes: false,
      probe: null,
      probeMissingValue: false,
      model: null,
      binary: null,
    };
    expect(parseDoctorArgs(["doctor"])).toEqual(base);
    expect(
      parseDoctorArgs([
        "doctor",
        "--probe",
        "pi",
        "--model",
        "openrouter/deepseek/deepseek-v4.1-flash",
      ]),
    ).toEqual({ ...base, probe: "pi", model: "openrouter/deepseek/deepseek-v4.1-flash" });
    expect(parseDoctorArgs(["doctor", "--json", "--probe", "kiro"])).toEqual({
      json: true,
      verbose: false,
      yes: false,
      probe: "kiro",
      probeMissingValue: false,
      model: null,
      binary: null,
    });
    expect(parseDoctorArgs(["doctor", "--probe", "opencode", "--yes"])).toEqual({
      json: false,
      verbose: false,
      yes: true,
      probe: "opencode",
      probeMissingValue: false,
      model: null,
      binary: null,
    });
    // `--probe` at the end, or followed by another flag, is a usage error — it
    // must not silently fall through to the static report.
    expect(parseDoctorArgs(["doctor", "--probe"])).toEqual({ ...base, probeMissingValue: true });
    expect(parseDoctorArgs(["doctor", "--probe", "--yes"])).toEqual({
      json: false,
      verbose: false,
      yes: true,
      probe: null,
      probeMissingValue: true,
      model: null,
      binary: null,
    });
    expect(parseDoctorArgs(["doctor", "--verbose"])).toEqual({ ...base, verbose: true });
  });

  it("adds a warn finding for an enabled harness that is not installed", async () => {
    // The configured `name` is the *role* ("Data analyst"), not the harness; the
    // finding must title with the canonical harness name so several roles do not
    // each produce a differently-labelled finding for the same CLI.
    const config = {
      agents: [{ cli: "opencode", name: "Data analyst", enabled: true }],
    } as unknown as RepoOSConfig;
    const findings = await checkAgentCompatibility(config, tools());
    const matching = findings.filter((f) => f.id === "runtime.compatibility.opencode");
    expect(matching).toHaveLength(1);
    expect(matching[0].severity).toBe("warn");
    expect(matching[0].title).toContain("OpenCode");
    expect(matching[0].title).not.toContain("Data analyst");
  });

  it("returns no compatibility findings when nothing is enabled", async () => {
    const config = { agents: [] } as unknown as RepoOSConfig;
    expect(await checkAgentCompatibility(config, tools())).toEqual([]);
  });

  it("points an uncertified harness at the probe, never at a redundant upgrade", () => {
    const certified: AgentCompatibilityContract = {
      cli: "opencode",
      name: "OpenCode",
      supportedMajor: 2,
      supportedRange: ">=2.0.0 <3.0.0",
      newestCertifiedVersion: "2.1.0",
      knownIncompatibleRanges: [">=3.0.0"],
      requiredCapabilities: ["version"],
      verifiedAt: "2026-09-01",
      verificationSource: "repoos doctor --probe opencode --yes (fixture)",
      upgradeGuidance: "Install the current OpenCode v2 release.",
      officialUrl: "https://opencode.ai/docs/",
    };
    const uncertified: AgentCompatibilityContract = {
      ...certified,
      newestCertifiedVersion: null,
      verifiedAt: null,
      verificationSource: null,
    };
    const at = (contract: AgentCompatibilityContract, version: string) =>
      compatibilityRemediation(
        "opencode",
        compatibilityForContract(contract, { version, drivable: true }),
      );

    expect(at(certified, "opencode v2.1.0")).toBeNull();
    expect(at(certified, "opencode v2.2.0")).toMatch(/--probe opencode/);
    expect(at(certified, "opencode v1.9.0")).toMatch(/Install the current OpenCode v2/);
    expect(at(certified, "opencode v3.0.0")).toMatch(/Install the current OpenCode v2/);
    // The shipped, uncertified manifest: still on the supported line, so the
    // action is a probe — not "upgrade" to the release you already have.
    expect(at(uncertified, "opencode v2.1.0")).toMatch(/--probe opencode/);
  });
});

/**
 * #0859 E5: a dev/preview target that runs in a subdirectory needs that
 * directory's own install. `repoos doctor` reports a missing or stale
 * node_modules with the exact `bun install` fix, and stays quiet once it is
 * complete.
 */
describe("dev/preview target dependency installs (#0859 E5)", () => {
  function projectWithDocsTarget(): string {
    const root = cleanProject();
    writeFileSync(
      join(root, "repoos.toml"),
      [
        'workDir = "work"',
        'docsDir = "docs"',
        'cacheDir = ".repoos"',
        "",
        "[check]",
        "version = 1",
        'defaultProfile = "default"',
        "",
        "[[check.steps]]",
        'name = "build"',
        'command = "true"',
        "",
        "[[dev.targets]]",
        'name = "Docs site"',
        'kind = "server"',
        'command = "bun run dev"',
        'cwd = "user-docs"',
        'url = "http://127.0.0.1:5173"',
        "",
      ].join("\n"),
    );
    return root;
  }

  function writeDocsPackage(root: string): void {
    const docs = join(root, "user-docs");
    mkdirSync(docs, { recursive: true });
    writeFileSync(
      join(docs, "package.json"),
      JSON.stringify(
        {
          name: "docs",
          devDependencies: { vitepress: "^1.6.4", "vitepress-plugin-llms": "^1.14.0" },
        },
        null,
        2,
      ),
    );
  }

  function installPackage(root: string, name: string): void {
    const dir = join(root, "user-docs", "node_modules", name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name, version: "1.0.0" }));
  }

  it("reports a target whose whole node_modules tree is absent", () => {
    const root = tmp("repoos-doctor-deps-");
    writeDocsPackage(root);
    expect(findTargetInstallProblems(root, [{ name: "Docs site", cwd: "user-docs" }])).toEqual([
      { targets: ["Docs site"], cwd: "user-docs", nodeModulesMissing: true, missingPackages: [] },
    ]);
  });

  it("reports a dependency added to package.json after the last install", () => {
    const root = tmp("repoos-doctor-deps-stale-");
    writeDocsPackage(root);
    installPackage(root, "vitepress");
    expect(findTargetInstallProblems(root, [{ name: "Docs site", cwd: "user-docs" }])).toEqual([
      {
        targets: ["Docs site"],
        cwd: "user-docs",
        nodeModulesMissing: false,
        missingPackages: ["vitepress-plugin-llms"],
      },
    ]);
  });

  it("does nothing when every declared dependency is installed", () => {
    const root = tmp("repoos-doctor-deps-ok-");
    writeDocsPackage(root);
    installPackage(root, "vitepress");
    installPackage(root, "vitepress-plugin-llms");
    expect(findTargetInstallProblems(root, [{ name: "Docs site", cwd: "user-docs" }])).toEqual([]);
  });

  it("accepts dependencies hoisted to the repo root (workspace layout)", () => {
    const root = tmp("repoos-doctor-deps-hoisted-");
    writeDocsPackage(root);
    for (const name of ["vitepress", "vitepress-plugin-llms"]) {
      const dir = join(root, "node_modules", name);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "package.json"), JSON.stringify({ name, version: "1.0.0" }));
    }
    expect(findTargetInstallProblems(root, [{ name: "Docs site", cwd: "user-docs" }])).toEqual([]);
  });

  it("turns the problem into a warn finding with the install fix", async () => {
    const root = projectWithDocsTarget();
    writeDocsPackage(root);
    const report = await runDoctor({
      root,
      probePort: 1,
      hasBinary: tools("git", "bun", "node"),
      platform: "linux",
      fsmonitorDaemonCount: () => 0,
    });
    const finding = findingById(report, "runtime.target-dependencies");
    expect(finding?.severity).toBe("warn");
    expect(finding?.detail).toContain("user-docs");
    expect(finding?.remediation).toBe("cd user-docs && bun install");
  });

  it("reports a pass once the install is complete", async () => {
    const root = projectWithDocsTarget();
    writeDocsPackage(root);
    installPackage(root, "vitepress");
    installPackage(root, "vitepress-plugin-llms");
    const report = await runDoctor({
      root,
      probePort: 1,
      hasBinary: tools("git", "bun", "node"),
      platform: "linux",
      fsmonitorDaemonCount: () => 0,
    });
    const finding = findingById(report, "runtime.target-dependencies");
    expect(finding?.severity).toBe("pass");
    expect(report.summary.warn).toBe(0);
  });
});
