/**
 * #0734 — required visual evidence: meaningful assertions, plan-fingerprint
 * reuse, and the reviewer's missing-evidence rule. Pure/unit level: no browser.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { execSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildCapturePlan,
  describeShotAssertion,
  parseShotPlan,
  sameDeclaredShot,
  shotPlanFingerprint,
} from "../../core/shot-plan";
import {
  evaluateShotAssertions,
  evaluateShotAssertion,
  formatAssertionSummary,
  type AssertionPage,
} from "../../core/shot-assertions";
import { reviewMission } from "../../server/review";
import { preflightUiEvidence } from "../../server/ui-handoff-gate";
import { reusableAutoCaptures } from "../../server/shot-capture";
import * as shotCapture from "../../server/shot-capture";
import * as shotStore from "../../server/shots";
import type { ShotMeta } from "../../server/shots";
import type { Agent, RepoOSConfig, Task } from "../../core/types";

function bodyWithShots(json: string): string {
  return ["## Problem", "", "prose", "", "## Shots", "", "```json", json, "```", ""].join("\n");
}

/** A page whose `evaluate` answers with a fixed {count,text} for any selector. */
function fakePage(probe: { count: number; text: string }): AssertionPage {
  return {
    async evaluate<T>(): Promise<T> {
      return probe as unknown as T;
    },
  };
}

describe("declared shot assertions (#0734)", () => {
  it("parses a well-formed assert list", () => {
    const { shots, errors } = parseShotPlan(
      bodyWithShots('[{"route":"/","assert":[{"selector":".row","minCount":2,"label":"rows"}]}]'),
    );
    expect(errors).toEqual([]);
    expect(shots[0]?.assert).toEqual([{ selector: ".row", minCount: 2, label: "rows" }]);
  });

  it("rejects an assertion with nothing to check", () => {
    const { shots, errors } = parseShotPlan(
      bodyWithShots('[{"route":"/","assert":[{"label":"nothing"}]}]'),
    );
    expect(shots).toEqual([]);
    expect(errors[0]).toMatch(/needs a "selector" and\/or "text"/);
  });

  it("rejects count and minCount together", () => {
    const { errors } = parseShotPlan(
      bodyWithShots('[{"route":"/","assert":[{"selector":".x","count":1,"minCount":1}]}]'),
    );
    expect(errors[0]).toMatch(/either "count" or "minCount"/);
  });

  it("carries assertions into capture entries and the fingerprint", () => {
    const { shots } = parseShotPlan(
      bodyWithShots('[{"route":"/","label":"Board","assert":[{"selector":".row","minCount":1}]}]'),
    );
    const plan = buildCapturePlan(["default"], shots);
    expect(plan.entries[0]?.assert).toHaveLength(1);
    const fp1 = shotPlanFingerprint(plan.entries);
    // A plan with a DIFFERENT assertion fingerprints differently, so a stale
    // capture can never be reused for it.
    const other = buildCapturePlan(
      ["default"],
      [{ route: "/", label: "Board", assert: [{ selector: ".row", minCount: 3 }] }],
    );
    expect(shotPlanFingerprint(other.entries)).not.toBe(fp1);
  });

  it("fingerprints a dark theme differently from its light twin (#0778)", () => {
    // A light capture must never satisfy a dark declaration: the theme is
    // part of the plan identity, so re-declaring an existing shot in the other
    // theme forces a fresh capture instead of reusing light evidence.
    const light = buildCapturePlan(["default"], [{ route: "/", label: "Shot" }]);
    const dark = buildCapturePlan(["default"], [{ route: "/", label: "Shot", theme: "dark" }]);
    expect(shotPlanFingerprint(light.entries)).not.toBe(shotPlanFingerprint(dark.entries));
  });

  it("treats two declarations as different when only their assertions differ", () => {
    const a = { route: "/", assert: [{ selector: ".row", minCount: 1 }] };
    const b = { route: "/", assert: [{ selector: ".row", minCount: 2 }] };
    expect(sameDeclaredShot(a, b)).toBe(false);
    expect(sameDeclaredShot(a, a)).toBe(true);
  });

  it("describes an assertion for failure details", () => {
    expect(describeShotAssertion({ selector: ".row", minCount: 2, label: "rows present" })).toBe(
      "rows present · selector .row · at least 2",
    );
    expect(describeShotAssertion({ text: "Saved", optional: true })).toBe(
      'text "Saved" · (optional)',
    );
  });
});

describe("evaluateShotAssertions (#0734)", () => {
  it("passes when the selector matches at least the minimum", async () => {
    const report = await evaluateShotAssertions(fakePage({ count: 3, text: "one two" }), [
      { selector: ".row", minCount: 2, label: "rows" },
    ]);
    expect(report.failures).toEqual([]);
    expect(report.outcomes[0]?.passed).toBe(true);
    expect(formatAssertionSummary(report)).toBe("1/1 assertion(s) passed");
  });

  it("blocks when a required selector matches nothing", async () => {
    const outcome = await evaluateShotAssertion(fakePage({ count: 0, text: "" }), {
      selector: ".review-row",
      label: "review rows present",
    });
    expect(outcome.passed).toBe(false);
    expect(outcome.blocking).toBe(true);
    expect(outcome.detail).toContain("matched 0 element(s)");
  });

  it("enforces an exact count", async () => {
    const outcome = await evaluateShotAssertion(fakePage({ count: 2, text: "" }), {
      selector: ".row",
      count: 5,
    });
    expect(outcome.passed).toBe(false);
    expect(outcome.detail).toContain("expected exactly 5");
  });

  it("checks required text", async () => {
    const pass = await evaluateShotAssertion(fakePage({ count: 1, text: "Saved changes" }), {
      selector: ".banner",
      text: "saved",
    });
    expect(pass.passed).toBe(true);
    const fail = await evaluateShotAssertion(fakePage({ count: 1, text: "Error" }), {
      selector: ".banner",
      text: "saved",
    });
    expect(fail.passed).toBe(false);
    expect(fail.detail).toContain('does not contain "saved"');
  });

  it("records an optional failure without blocking", async () => {
    const report = await evaluateShotAssertions(fakePage({ count: 0, text: "" }), [
      { selector: ".maybe", optional: true },
    ]);
    expect(report.outcomes[0]?.passed).toBe(false);
    expect(report.outcomes[0]?.blocking).toBe(false);
    expect(report.failures).toEqual([]);
  });

  it("checks a text-only assertion against the whole body", async () => {
    const outcome = await evaluateShotAssertion(fakePage({ count: 1, text: "No reviews yet" }), {
      text: "no reviews yet",
    });
    expect(outcome.passed).toBe(true);
  });
});

describe("stale capture reuse (#0734)", () => {
  const shot = (over: Partial<ShotMeta>): ShotMeta => ({
    name: "x-1.png",
    target: "web",
    path: "work/.attachments/1/shots/x-1.png",
    url: "/api/tasks/1/shots/x-1.png",
    size: 10,
    mime: "image/png",
    capturedAt: "2026-01-01T00:00:00Z",
    origin: "auto",
    ...over,
  });

  it("reuses a capture bound to the same plan and tree", () => {
    const shots = [shot({ planFingerprint: "fp-1", sourceIdentity: "abc" })];
    expect(reusableAutoCaptures(shots, "fp-1", "abc")).toHaveLength(1);
  });

  it("does NOT reuse a capture whose plan fingerprint changed", () => {
    const shots = [shot({ planFingerprint: "fp-old", sourceIdentity: "abc" })];
    expect(reusableAutoCaptures(shots, "fp-new", "abc")).toEqual([]);
  });

  it("does NOT reuse a capture from a different tested tree", () => {
    const shots = [shot({ planFingerprint: "fp-1", sourceIdentity: "old" })];
    expect(reusableAutoCaptures(shots, "fp-1", "new")).toEqual([]);
  });

  it("reuses a different commit when the caller proved only bookkeeping changed", () => {
    const shots = [shot({ planFingerprint: "fp-1", sourceIdentity: "old" })];
    expect(reusableAutoCaptures(shots, "fp-1", "new", new Set(["old"]))).toHaveLength(1);
  });

  it("does NOT reuse a pre-#0734 capture with no fingerprint", () => {
    const shots = [shot({})];
    expect(reusableAutoCaptures(shots, "fp-1", "abc")).toEqual([]);
  });
});

describe("ui evidence preflight (#0734)", () => {
  const temps: string[] = [];
  afterEach(() => {
    vi.restoreAllMocks();
    for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
  });

  function task(body: string): { config: RepoOSConfig; task: Task } {
    const root = mkdtempSync(join(tmpdir(), "repoos-preflight-"));
    temps.push(root);
    mkdirSync(join(root, "work"), { recursive: true });
    const config = {
      root,
      cacheDir: ".repoos",
      workDir: "work",
      uiVerification: { enabled: true },
      preview: { targets: [{ name: "web", paths: ["src/ui-app/**"], command: "echo" }] },
    } as unknown as RepoOSConfig;
    return {
      config,
      task: {
        id: "0734pf",
        title: "t",
        path: "work/0734pf.md",
        absPath: join(root, "work/0734pf.md"),
        status: "active",
        branch: "feat/x",
        area: "web",
        body,
      } as Task,
    };
  }

  it("blocks before the expensive suite when required assertions cannot resolve", async () => {
    const { config, task: t } = task(
      bodyWithShots('[{"route":"/","assert":[{"selector":".row"}]}]'),
    );
    // The plan stands down entirely (e.g. no preview target resolved) — but the
    // task REQUIRES visual assertions, so the preflight must still block.
    vi.spyOn(shotCapture, "planAutoCapture").mockResolvedValue({
      reason: "the declared shots could not resolve a preview target",
    });
    const result = await preflightUiEvidence(config, t);
    expect(result.ok).toBe(false);
    expect(result.detail).toMatch(/required visual assertions/);
  });

  it("blocks on a malformed assertion declaration", async () => {
    const { config, task: t } = task(bodyWithShots('[{"route":"/","assert":[{"label":"x"}]}]'));
    const result = await preflightUiEvidence(config, t);
    expect(result.ok).toBe(false);
    expect(result.detail).toMatch(/malformed/);
  });

  it("passes when no required assertions are declared", async () => {
    const { config, task: t } = task("");
    vi.spyOn(shotCapture, "planAutoCapture").mockResolvedValue({
      reason: "no UI change to capture",
    });
    const result = await preflightUiEvidence(config, t);
    expect(result.ok).toBe(true);
    expect(result.skipped).toBe(true);
  });

  it("keeps a prior capture reusable after bookkeeping-only HEAD movement", async () => {
    const root = mkdtempSync(join(tmpdir(), "repoos-preflight-bookkeeping-"));
    temps.push(root);
    mkdirSync(join(root, "work"), { recursive: true });
    const git = (command: string) =>
      execSync(command, {
        cwd: root,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
    git("git init -b main");
    git("git config user.email test@example.com");
    git("git config user.name Test");
    writeFileSync(join(root, "README.md"), "base\n");
    git("git add README.md && git commit -q -m base");
    const capturedSha = git("git rev-parse --short HEAD");
    writeFileSync(join(root, "work/0861.md"), "activity\n");
    git("git add work/0861.md && git commit -q -m 'docs(0861): update task'");
    const config = {
      root,
      cacheDir: ".repoos",
      workDir: "work",
      uiVerification: { enabled: true },
      preview: { command: "echo", targets: [{ name: "Docs site", paths: ["user-docs/**"] }] },
    } as unknown as RepoOSConfig;
    const task = {
      id: "0861",
      title: "t",
      path: "work/0861.md",
      absPath: join(root, "work/0861.md"),
      status: "active",
      branch: "main",
      area: "docs",
      body: bodyWithShots('[{"target":"default","route":"/","state":"drawer:shotEvidence"}]'),
    } as Task;
    const entries = [
      {
        target: "default",
        route: "/",
        label: "Changes tab",
        provenance: { kind: "declared" as const, label: "Changes tab" },
      },
    ];
    const fingerprint = shotPlanFingerprint(entries);
    vi.spyOn(shotCapture, "planAutoCapture").mockResolvedValue({
      entries,
      errors: [],
      skips: [],
      collapsed: [],
    });
    vi.spyOn(shotStore, "localShotStore").mockReturnValue({
      list: () => [
        {
          name: "prior.png",
          target: "default",
          path: "work/.attachments/0861/shots/prior.png",
          url: "/prior.png",
          size: 1,
          mime: "image/png",
          capturedAt: "2026-10-20T00:00:00Z",
          origin: "auto",
          sourceIdentity: capturedSha,
          planFingerprint: fingerprint,
        },
      ],
    } as never);

    const result = await preflightUiEvidence(config, task);
    expect(result.ok).toBe(true);
    expect(result.detail).not.toContain("prior handoff capture(s)");
  });

  it("keeps an explicitly declared default RepoOS target when Docs paths also match", async () => {
    const root = mkdtempSync(join(tmpdir(), "repoos-explicit-default-shot-"));
    temps.push(root);
    execSync("git init -b main", { cwd: root, stdio: "ignore" });
    execSync("git config user.email test@example.com", { cwd: root, stdio: "ignore" });
    execSync("git config user.name Test", { cwd: root, stdio: "ignore" });
    mkdirSync(join(root, "user-docs"), { recursive: true });
    writeFileSync(join(root, "user-docs/page.md"), "base\n");
    execSync("git add user-docs/page.md && git commit -q -m base", { cwd: root, stdio: "ignore" });
    const worktree = join(root, "feature-worktree");
    execSync(`git -C ${root} worktree add -qb feat/shot ${worktree}`, { stdio: "ignore" });
    writeFileSync(join(worktree, "user-docs/page.md"), "updated docs\n");
    execSync(`git -C ${worktree} commit -qam docs`, { stdio: "ignore" });
    const config = {
      root,
      workDir: "work",
      preview: {
        command: "echo main app",
        targets: [
          { name: "Docs site", areas: ["docs"], paths: ["user-docs/**"], command: "echo docs" },
        ],
      },
    } as unknown as RepoOSConfig;
    const task = {
      id: "shot-default",
      title: "t",
      path: "work/shot-default.md",
      absPath: join(worktree, "work/shot-default.md"),
      status: "active",
      branch: "feat/shot",
      area: "docs",
      body: bodyWithShots('[{"target":"default","route":"/","state":"drawer:shotEvidence"}]'),
    } as Task;
    const plan = await shotCapture.planAutoCapture(config, task);
    expect("reason" in plan).toBe(false);
    if (!("reason" in plan))
      expect(plan.entries[0]).toMatchObject({ target: "default", route: "/" });
  });
});

describe("reviewMission missing-evidence rule (#0734, #0765)", () => {
  const temps: string[] = [];
  afterEach(() => {
    for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
  });

  function mission(options: { uiVerification?: "browser" | "command" | "missing" | "none" }) {
    const root = mkdtempSync(join(tmpdir(), "repoos-mission-"));
    temps.push(root);
    mkdirSync(join(root, "work"), { recursive: true });
    const config = {
      root,
      cacheDir: ".repoos",
      workDir: "work",
    } as unknown as RepoOSConfig;
    const task = {
      id: "0734",
      title: "t",
      path: "work/0734.md",
      absPath: join(root, "work/0734.md"),
      status: "review",
      branch: "feat/x",
      area: "web",
      body: "## Problem\nsomething",
    } as Task;
    const agent = { name: "reviewer", cli: "claude", instructions: "" } as unknown as Agent;
    return {
      root,
      task,
      text: reviewMission(task, agent, join(root, "wt"), "main", config, options),
    };
  }

  it("forbids good-to-go while browser visual proof is absent and names the evidence path", () => {
    const { root, text } = mission({ uiVerification: "browser" });
    expect(text).toMatch(/Do NOT write `good to go` while saying visual proof is/);
    expect(text).toContain(join(root, "work/.attachments/0734/shots"));
    expect(text).toContain(join(root, ".repoos/ui-verification/0734.json"));
    expect(text).toContain("MAIN");
    expect(text).toContain("Browser UI verification applies to this task");
    expect(text).toContain("console log");
  });

  it("tells a command-target task browser verification does not apply (#0765)", () => {
    const { root, text } = mission({ uiVerification: "command" });
    expect(text).toContain("Browser UI verification does **not** apply to this task");
    expect(text).toContain("COMMAND targets");
    expect(text).toContain("There is NO browser page and NO");
    expect(text).toContain("NOT an evidence gap");
    // The evidence path is still named so the reviewer can read the record...
    expect(text).toContain(join(root, ".repoos/ui-verification/0734.json"));
    // ...but the reviewer is told there is NO browser page or console to block on.
    expect(text).not.toContain("Browser UI verification applies to this task");
    expect(text).not.toMatch(/recorded console log looks acceptable/);
  });

  it("tells a no-capture task not to expect evidence (#0765)", () => {
    const { text } = mission({ uiVerification: "none" });
    expect(text).toContain("No UI capture applies to this task");
    expect(text).toContain("Do not block on a missing browser console record");
    expect(text).not.toContain("Browser UI verification applies to this task");
  });

  it("requires evidence for a visible change without screenshots", () => {
    const { text } = mission({ uiVerification: "missing" });
    expect(text).toContain("visible change, no screenshots");
    expect(text).toContain("concrete manual visual check");
    expect(text).toContain("request the evidence under `needs some work`");
  });
});
