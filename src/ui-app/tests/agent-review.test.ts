/**
 * 0101 — the review agent runs before human sign-off.
 *
 * A task landing in `review` gets an automatic, read-only agent review whose
 * short report is available to the human reviewer. The review agent supports
 * the sign-off; it never performs it, so the task stays in `review` and only a
 * human moves it to `done`.
 *
 * Drives the real HTTP server against a fixture git repo and a fake `opencode`
 * binary standing in for the review agent, so the assertions are about what
 * RepoOS actually spawns, writes, and serves — not about mocks.
 */
import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { startServer, type ServerHandle } from "../../server/server";
import { WAIT_FOR_POLL_MS, WAIT_FOR_TIMEOUT_MS, waitFor } from "./helpers";

/** Review finalization + bumpReviewPasses can exceed the default poll ceiling under full-suite load. */
const REVIEW_PASS_WAIT_MS = 240_000;

interface Fixture {
  root: string;
  bin: string;
  log: string;
  worktrees: string;
  clean: () => void;
}

function git(root: string, args: string[]): void {
  execFileSync("git", args, { cwd: root, stdio: "ignore" });
}

/**
 * A fixture repo with a fake `opencode` on PATH. `body` is the JS the fake
 * runs after logging its argv — that is how each test scripts what the review
 * agent "does" (print a report, or misbehave).
 */
function makeFixture(body = ""): Fixture {
  const root = mkdtempSync(join(tmpdir(), "repoos-review-"));
  const bin = join(root, "bin");
  mkdirSync(bin, { recursive: true });
  mkdirSync(join(root, "work"), { recursive: true });
  writeFileSync(
    join(bin, "opencode"),
    `#!/usr/bin/env node
const fs = require("fs");
fs.appendFileSync(process.env.REPOOS_FAKEBIN_LOG, JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }) + "\\n");
${body}
`,
    { mode: 0o755 },
  );
  writeFileSync(
    join(bin, "qwen"),
    `#!/usr/bin/env node
require("node:fs").appendFileSync(process.env.REPOOS_FAKEBIN_ENGINEER_LOG, "engineer resumed\\n");
`,
    { mode: 0o755 },
  );
  git(root, ["init", "-q"]);
  git(root, ["config", "user.email", "t@example.com"]);
  git(root, ["config", "user.name", "Test"]);
  git(root, ["commit", "--allow-empty", "-m", "init"]);
  // Spawn behaviour must not depend on the host's memory state (#0900): with
  // the guard on (the default), a runner whose swap is over the limit queues
  // the review/engineer turn for `pressure` and every wait here times out.
  // The guard has its own suite; this one measures review finalization.
  writeFileSync(join(root, "repoos.toml"), "[pressureGuard]\nenabled = false\n");
  const worktrees = join(dirname(root), `${basename(root)}-worktrees`);
  return {
    root,
    bin,
    log: join(root, "spawns.log"),
    worktrees,
    clean: () => {
      rmSync(root, { recursive: true, force: true });
      rmSync(worktrees, { recursive: true, force: true });
    },
  };
}

/** A report the fake agent prints on stdout, as a real reviewer would. */
const REPORT = [
  "## Verdict",
  "good to go — the change is sound; nothing blocks sign-off.",
  "",
  "## Bugs",
  "- src/thing.ts: the empty-list case throws instead of returning [].",
  "",
  "## Edge cases",
  "- Two agents finishing at once.",
  "",
  "## Suggestions",
  "- Name the timeout constant.",
].join("\n");

const printReport = `process.stdout.write(${JSON.stringify(REPORT)} + "\\n");`;

async function api(
  server: ServerHandle,
  method: string,
  path: string,
  body?: Record<string, unknown>,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`${server.url}${path}`, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
}

/** Spawn records written by the fake binary. */
interface SpawnRecord {
  args: string[];
  cwd: string;
}
function spawns(fx: Fixture): SpawnRecord[] {
  if (!existsSync(fx.log)) return [];
  return readFileSync(fx.log, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as SpawnRecord);
}

/** Fake-bin spawns for the automatic reviewer only (not engineer resume turns). */
function reviewAgentSpawns(fx: Fixture): SpawnRecord[] {
  return spawns(fx).filter((s) =>
    s.args.some((a) => typeof a === "string" && a.includes("You are the REVIEW agent")),
  );
}

/** Create a task with a real worktree on its branch, ready to land in review. */
async function taskWithWorktree(
  server: ServerHandle,
  fx: Fixture,
  title: string,
): Promise<{ id: string; absPath: string; branch: string; worktree: string }> {
  const created = await api(server, "POST", "/api/tasks", { title, status: "active" });
  expect(created.status).toBe(201);
  const id = created.body.id as string;
  const branch = `feat/${id}-review`;
  const worktree = join(fx.worktrees, branch);
  git(fx.root, ["worktree", "add", "-q", "-b", branch, worktree]);
  // #0210: a transition into `review` auto-commits the worktree's real work
  // (and rejects empty worktrees). Give it an implementation file so the PATCH
  // behaves like a trusted handoff and genuinely lands in review.
  writeFileSync(join(worktree, "implementation.txt"), "implemented\n");
  mkdirSync(join(worktree, ".repoos", "engineering-report-drafts"), { recursive: true });
  writeFileSync(
    join(worktree, ".repoos", "engineering-report-drafts", `${id}.md`),
    "## TL;DR\nSummary.\n\n## Work and rationale\nImplemented.\n\n## Approaches tried\nTested.\n\n## Challenges and blockers\nNone.\n\n## Key learnings\nKeep coverage.\n",
  );
  const patched = await api(server, "PATCH", `/api/tasks/${id}`, { branch });
  expect(patched.status).toBe(200);
  return { id, absPath: created.body.absPath as string, branch, worktree };
}

interface ReviewResponse {
  ok: boolean;
  running: boolean;
  enabled: boolean;
  review: {
    id: string;
    at: string;
    agent: string;
    cli: string;
    branch: string;
    state: string;
    markdown: string;
  } | null;
  /** The reviewer conversation, isolated from the engineer session. */
  lines: Array<{ type?: string; s?: string; d?: string; text?: string }>;
}

async function getReview(server: ServerHandle, id: string): Promise<ReviewResponse> {
  const res = await fetch(`${server.url}/api/tasks/${id}/review`);
  return (await res.json()) as ReviewResponse;
}

async function waitForReviewRunning(
  server: ServerHandle,
  id: string,
  running: boolean,
): Promise<void> {
  const deadline = Date.now() + WAIT_FOR_TIMEOUT_MS;
  while ((await getReview(server, id)).running !== running) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for review running=${running}`);
    await new Promise((resolve) => setTimeout(resolve, WAIT_FOR_POLL_MS));
  }
}

/**
 * #0737: the automatic reviewer can finish before server finalization releases
 * its in-flight slot (`handoffsInFlight` / `pendingHandoff`). A second
 * `PATCH status: review` while the slot is held returns 409, not 202 — the
 * harness must wait for `pendingHandoff === false`, not only `review.running`.
 */
async function waitForHandoffSlotReleased(server: ServerHandle, id: string): Promise<void> {
  await waitForAsync(async () => {
    const task = await api(server, "GET", `/api/tasks/${id}`);
    return task.body.pendingHandoff === false;
  }, "handoff slot released");
}

/** Async poll for an observable outcome (the reviewer runs are fire-and-forget). */
async function waitForAsync(
  fn: () => Promise<boolean>,
  label: string,
  timeoutMs = WAIT_FOR_TIMEOUT_MS,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await fn())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, WAIT_FOR_POLL_MS));
  }
}

/**
 * #0507: a move into `review` is a REQUEST, not a write — the server runs the
 * handoff finalization and only that writes `status: review`, so the reviewer
 * is not triggered by the PATCH but by the finalization landing.
 *
 * `skipChecks` is used so these fixtures never shell out to a real
 * `repoos check`; nothing here is about the check. The wait is the real one,
 * because every assertion downstream — the review trigger, auto-bounce, the
 * reviewer chat — hangs off the actual transition.
 *
 * The budget is generous on purpose. Even with the check skipped, the
 * finalization resolves the worktree, runs the commit/vacuity gate and writes
 * two task files: ~10 `git` subprocess spawns. Each one costs ~200ms inside a
 * vitest worker under Bun versus ~4ms in a plain process, so this is a few
 * seconds of pure test-harness overhead, and a busy machine multiplies it. A
 * real hang is unbounded, so the ceilings below still catch one; tight ones only
 * caught the harness — which is how this read as a "finalization that never
 * completes" bug for a while. Every test that calls this helper therefore also
 * carries a 90s per-test timeout.
 */
async function requestReview(server: ServerHandle, id: string, absPath?: string): Promise<void> {
  const res = await api(server, "PATCH", `/api/tasks/${id}`, {
    status: "review",
    skipChecks: true,
  });
  expect(res.status).toBe(202);
  expect(res.body.status).toBe("active");
  const deadline = Date.now() + 30_000;
  while ((await api(server, "GET", `/api/tasks/${id}`)).body.status !== "review") {
    if (Date.now() > deadline) {
      // Say what the board says AND what the file says. `pendingHandoff` true
      // means the finalization is still running; false with status `active`
      // means it finished and something moved the task back (or refused it) —
      // and the file's Activity log is where that reason is recorded.
      const t = await api(server, "GET", `/api/tasks/${id}`);
      const tail = absPath ? `\n--- file ---\n${readFileSync(absPath, "utf8")}` : "";
      throw new Error(
        `timed out waiting for #${id} to reach review (status=${t.body.status}, ` +
          `pendingHandoff=${t.body.pendingHandoff})${tail}`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/**
 * Ask for review where the reviewer's verdict is expected to bounce the task
 * straight back to `active`.
 *
 * These two tests cannot wait for an observable `review` state, and the reason
 * is worth recording: the finalization writes `status: review`, the review
 * agent runs, and the auto-bounce writes `active` again — all inside a single
 * poll interval at this harness's timing. A `requestReview` here fails
 * intermittently for a reason that has nothing to do with the code under test,
 * and asserting on a state that exists for milliseconds is asserting on nothing.
 *
 * So wait for the CONSEQUENCE, which is unambiguous: `review_rounds: 1` is only
 * ever written by a completed review run on a task that reached `review`, so it
 * proves the finalization ran AND the review triggered on the transition. The
 * per-test assertions that follow check the rest of the shape.
 */
async function requestReviewExpectingBounce(
  server: ServerHandle,
  task: { id: string; absPath: string },
): Promise<void> {
  const res = await api(server, "PATCH", `/api/tasks/${task.id}`, {
    status: "review",
    skipChecks: true,
  });
  expect(res.status).toBe(202);
  expect(res.body.status).toBe("active");
  const deadline = Date.now() + 30_000;
  while (!/^review_rounds: 1$/m.test(readFileSync(task.absPath, "utf8"))) {
    if (Date.now() > deadline) {
      throw new Error(
        `timed out waiting for #${task.id} to be auto-bounced back to active ` +
          `(file: ${readFileSync(task.absPath, "utf8").split("\n## ")[0]})`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/** Run `fn` with the fixture's fake binaries on PATH and the server booted. */
async function withServer(fx: Fixture, fn: (server: ServerHandle) => Promise<void>): Promise<void> {
  const oldPath = process.env.PATH ?? "";
  const oldEngineerLog = process.env.REPOOS_FAKEBIN_ENGINEER_LOG;
  process.env.PATH = `${fx.bin}:${oldPath}`;
  process.env.REPOOS_FAKEBIN_LOG = fx.log;
  process.env.REPOOS_FAKEBIN_ENGINEER_LOG = `${fx.log}.engineer`;
  const server = await startServer({ root: fx.root, host: "127.0.0.1", port: 0 });
  try {
    await fn(server);
  } finally {
    process.env.PATH = oldPath;
    delete process.env.REPOOS_FAKEBIN_LOG;
    delete process.env.REPOOS_FAKEBIN_TASKFILE;
    delete process.env.REPOOS_FAKEBIN_REVIEW_STARTED;
    delete process.env.REPOOS_FAKEBIN_REVIEW_RELEASE;
    if (oldEngineerLog === undefined) delete process.env.REPOOS_FAKEBIN_ENGINEER_LOG;
    else process.env.REPOOS_FAKEBIN_ENGINEER_LOG = oldEngineerLog;
    await server.close();
    fx.clean();
  }
}

describe("agent review before human sign-off (#0101)", () => {
  it("gates follow-up creation before the freeze and rejects Land anyway without an eligible review", async () => {
    const report = [
      "## Verdict",
      "needs some work because a concrete bug remains.",
      "",
      "## Bugs",
      "- **Class: fixture-blocker** — src/example.ts has a blocking defect.",
      "No further findings of this class were found after grepping: src/example.ts",
      "",
      "## Relevance",
      "needs rescoping — hold the task for a human while this test checks the review action guards.",
      "",
      "## Suggestions",
      "- Consider a follow-up improvement.",
    ].join("\n");
    const fx = makeFixture(`process.stdout.write(${JSON.stringify(report)} + "\\n");`);
    await withServer(fx, async (server) => {
      const task = await taskWithWorktree(server, fx, "Review action route gates");
      await requestReview(server, task.id, task.absPath);
      await waitForAsync(
        async () => (await getReview(server, task.id)).review?.state === "ok",
        "review report",
      );
      await waitForHandoffSlotReleased(server, task.id);
      // Exercise the land-anyway guard before auto-bounce can move the task to
      // `active` (full-suite load on remote validators widens that window).
      const landAnyway = await api(server, "POST", `/api/tasks/${task.id}/done`, {
        landAnywayReason: "Accept the remaining non-blocking risk",
      });
      expect(landAnyway.status).toBe(409);
      expect(landAnyway.body.error).toMatch(/current needs-some-work review with no blocking Bugs/);

      const followup = await api(server, "POST", `/api/tasks/${task.id}/review/followup`);
      expect(followup.status).toBe(409);
      expect(followup.body.error).toMatch(/after the 4-pass review freeze/);
    });
  }, 90_000);

  it("reviews the implementation when a task lands in review and stores the report", async () => {
    const fx = makeFixture(
      `if (process.argv.includes("--auto")) setTimeout(() => ${printReport}, 1000); else ${printReport}`,
    );
    await withServer(fx, async (server) => {
      const task = await taskWithWorktree(server, fx, "Review me");

      // Model an exited engineer with a durable transcript: if the pass notice
      // were queued, the runner would have everything needed to resume it.
      const sessionsDir = join(fx.root, ".repoos", "sessions");
      mkdirSync(sessionsDir, { recursive: true });
      const sessionAt = new Date().toISOString();
      writeFileSync(
        join(sessionsDir, `${task.id}.json`),
        JSON.stringify({
          version: 1,
          lines: [],
          engine: "opencode",
          workdir: task.worktree,
          createdAt: sessionAt,
          agent: "engineer",
          model: "default",
          cli: "opencode",
          updatedAt: sessionAt,
        }),
      );

      // Model the pass notice already parked for the idle engineer. A
      // successful handoff must leave it queued while the reviewer starts;
      // otherwise the notice resumes the engineer and bounces the task.
      const queuedPath = join(fx.root, ".repoos", "queued-messages.json");
      writeFileSync(
        queuedPath,
        JSON.stringify({
          entries: [
            {
              id: task.id,
              messages: [
                {
                  text: "handoff passed — task is now in review",
                  agent: { name: "engineer", cli: "opencode", model: "default", enabled: true },
                  opts: {},
                  queuedAt: sessionAt,
                },
              ],
            },
          ],
        }),
      );

      await requestReview(server, task.id, task.absPath);

      const reportFile = join(fx.root, ".repoos", "reviews", `${task.id}.md`);
      await waitForAsync(async () => {
        const review = await getReview(server, task.id);
        return review.running && reviewAgentSpawns(fx).length === 1;
      }, "reviewer starts while task is in review");
      expect((await api(server, "GET", `/api/tasks/${task.id}`)).body.status).toBe("review");
      const queuedWhileReviewing = JSON.parse(readFileSync(queuedPath, "utf8")) as {
        entries: Array<{ id: string; messages: Array<{ text: string }> }>;
      };
      expect(queuedWhileReviewing.entries.find((entry) => entry.id === task.id)?.messages).toEqual([
        expect.objectContaining({ text: "handoff passed — task is now in review" }),
      ]);

      await waitFor(() => existsSync(reportFile), "the review report is written");

      // The agent was pointed at the task's own worktree, with permission
      // gating resolved — a prompt nobody can answer would hang the review.
      // --dir was removed in opencode v2; working directory is set via spawn cwd.
      const spawn = spawns(fx).find((s) => s.args.includes("--auto"));
      expect(spawn).toBeDefined();
      expect(reviewAgentSpawns(fx)).toHaveLength(1);
      expect(spawns(fx).filter((s) => !s.args.includes("--auto"))).toEqual([]);
      expect((await api(server, "GET", `/api/tasks/${task.id}`)).body.status).toBe("review");
      // realpath-normalized: on macOS the fixture's /var path is git's
      // /private/var path, and the review still runs in the right worktree.
      expect(realpathSync(spawn!.cwd)).toBe(realpathSync(task.worktree));
      expect(spawn!.args).toContain("--auto");

      // The mission asks for the things a human needs at sign-off, and draws
      // the line the review agent must not cross.
      const mission = spawn!.args.join(" ");
      expect(mission).toContain("Review me");
      expect(mission).toMatch(/bugs/i);
      expect(mission).toMatch(/edge case/i);
      expect(mission).toMatch(/suggestion/i);
      expect(mission).toMatch(/NEVER move it to `done`/);
      expect(mission).toMatch(/Do NOT edit, create, or delete ANY file/);

      // The report is on disk and served to the human reviewer.
      const stored = readFileSync(reportFile, "utf8");
      expect(stored).toContain("## Verdict");
      expect(stored).toContain("the empty-list case throws");
      const served = await getReview(server, task.id);
      expect(served.ok).toBe(true);
      expect(served.enabled).toBe(true);
      expect(served.review?.state).toBe("ok");
      expect(served.review?.branch).toBe(task.branch);
      expect(served.review?.markdown).toContain("## Suggestions");

      // The review leaves the task exactly where the human needs it.
      await waitFor(
        () => /^status: review$/m.test(readFileSync(task.absPath, "utf8")),
        "task status is review",
      );
      await waitFor(
        () => /^review_passes: 1$/m.test(readFileSync(task.absPath, "utf8")),
        "first review pass is counted",
        REVIEW_PASS_WAIT_MS,
      );
      await waitForAsync(async () => {
        const after = await api(server, "GET", `/api/tasks/${task.id}`);
        return after.body.status === "review";
      }, "index shows review");
    });
  }, 90_000);

  it("reviews again after a human returns a task for a new engineering round", async () => {
    const fx = makeFixture(printReport);
    await withServer(fx, async (server) => {
      const task = await taskWithWorktree(server, fx, "Review each handoff");
      await requestReview(server, task.id, task.absPath);
      await waitForReviewRunning(server, task.id, false);
      await waitForHandoffSlotReleased(server, task.id);
      expect(readFileSync(task.absPath, "utf8")).toMatch(/^review_passes: 1$/m);

      const returned = await api(server, "PATCH", `/api/tasks/${task.id}`, { status: "active" });
      expect(returned.status).toBe(200);
      expect(returned.body.status, readFileSync(task.absPath, "utf8")).toBe("active");
      writeFileSync(join(task.worktree, "implementation.txt"), "revised implementation\n");
      writeFileSync(
        join(task.worktree, ".repoos", "engineering-report-drafts", `${task.id}.md`),
        "## TL;DR\nRevision.\n\n## Work and rationale\nUpdated.\n\n## Approaches tried\nTested.\n\n## Challenges and blockers\nNone.\n\n## Key learnings\nKeep coverage.\n",
      );
      await requestReview(server, task.id, task.absPath);
      await waitFor(
        () => /^review_passes: 2$/m.test(readFileSync(task.absPath, "utf8")),
        "the second automatic review completes",
        REVIEW_PASS_WAIT_MS,
      );
      await waitFor(
        () => spawns(fx).filter((s) => s.args.includes("--auto")).length === 2,
        "two automatic review runs spawned",
        REVIEW_PASS_WAIT_MS,
      );
    });
  }, 90_000);

  it("runs no review when the review agent is disabled on the Agents page", async () => {
    const fx = makeFixture(printReport);
    writeFileSync(
      join(fx.root, "repoos.toml"),
      [
        "[pressureGuard]",
        "enabled = false",
        "[[agents]]",
        'name = "engineer"',
        'cli = "opencode"',
        'model = "default"',
        "enabled = true",
        "[[agents]]",
        'name = "reviewer"',
        'cli = "opencode"',
        'model = "default"',
        "enabled = false",
      ].join("\n"),
    );
    await withServer(fx, async (server) => {
      const task = await taskWithWorktree(server, fx, "Do not review me");

      await requestReview(server, task.id, task.absPath);

      await waitFor(() => spawns(fx).length === 0, "no review agent spawned when disabled");
      expect(existsSync(join(fx.root, ".repoos", "reviews", `${task.id}.md`))).toBe(false);

      const served = await getReview(server, task.id);
      expect(served.enabled).toBe(false);
      expect(served.review).toBeNull();

      // "Review again" surfaces the same disabled gate instead of quietly doing nothing.
      const again = await api(server, "POST", `/api/tasks/${task.id}/review/again`);
      expect(again.status).toBe(400);
      expect(again.body.error).toMatch(/disabled/i);
    });
  }, 90_000);

  it("puts the task back in review if the review agent moves it to done", async () => {
    // A review agent that oversteps: it marks the task done before reporting.
    const fx = makeFixture(
      `const f = process.env.REPOOS_FAKEBIN_TASKFILE;
fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace(/^status: review$/m, "status: done"));
${printReport}`,
    );
    await withServer(fx, async (server) => {
      const task = await taskWithWorktree(server, fx, "Overstepping reviewer");
      process.env.REPOOS_FAKEBIN_TASKFILE = task.absPath;

      await requestReview(server, task.id, task.absPath);

      await waitFor(
        () => existsSync(join(fx.root, ".repoos", "reviews", `${task.id}.md`)),
        "the review report is written",
      );
      await waitFor(
        () => /^status: review$/m.test(readFileSync(task.absPath, "utf8")),
        "the task is put back in review",
      );

      // And it stays there: the revert must not trigger another review that
      // would move it to done again.
      await waitFor(
        () => spawns(fx).filter((s) => s.args.includes("--auto")).length === 1,
        "only one automatic review run",
      );
      expect(readFileSync(task.absPath, "utf8")).toMatch(/^status: review$/m);
    });
  }, 90_000);

  it("records the failure when the review agent produces nothing", async () => {
    const fx = makeFixture(`process.stderr.write("boom\\n"); process.exit(3);`);
    await withServer(fx, async (server) => {
      const task = await taskWithWorktree(server, fx, "Failing reviewer");

      await requestReview(server, task.id, task.absPath);
      await waitFor(
        () => existsSync(join(fx.root, ".repoos", "reviews", `${task.id}.md`)),
        "the failure is recorded",
      );

      const served = await getReview(server, task.id);
      expect(served.review?.state).toBe("failed");
      expect(served.review?.markdown).toContain("boom");
      // A failed review never blocks or moves the human's task.
      expect(readFileSync(task.absPath, "utf8")).toMatch(/^status: review$/m);
      expect(readFileSync(task.absPath, "utf8")).not.toMatch(/^review_passes:/m);
    });
  }, 90_000);

  it("persists partial output as incomplete when no verdict is present", async () => {
    const partial = [
      "## Verdict",
      "Still weighing whether the empty-list case is handled.",
      "",
      "## Bugs",
      "- (agent stopped before finishing)",
    ].join("\n");
    const fx = makeFixture(`process.stdout.write(${JSON.stringify(partial)} + "\\n");`);
    await withServer(fx, async (server) => {
      const task = await taskWithWorktree(server, fx, "Partial reviewer");

      await requestReview(server, task.id, task.absPath);
      await waitFor(
        () => existsSync(join(fx.root, ".repoos", "reviews", `${task.id}.md`)),
        "the partial report is written",
      );

      const served = await getReview(server, task.id);
      expect(served.review?.state).toBe("incomplete");
      expect(served.review?.markdown).toContain("Still weighing");
      await waitFor(
        () => /^status: review$/m.test(readFileSync(task.absPath, "utf8")),
        "task stays in review after incomplete review",
      );
      expect(readFileSync(task.absPath, "utf8")).not.toMatch(/^review_passes:/m);
      await waitForAsync(async () => {
        const row = await api(server, "GET", `/api/tasks/${task.id}`);
        return row.body.status === "review";
      }, "index shows review after incomplete review");
      await waitFor(
        () => spawns(fx).some((s) => s.args.includes("--auto")),
        "an automatic review run",
        REVIEW_PASS_WAIT_MS,
      );
      expect(spawns(fx).filter((s) => s.args.includes("--auto"))).toHaveLength(1);
      await waitFor(
        () => !spawns(fx).some((s) => s.args.join(" ").includes("automated review found")),
        "no auto-bounce after incomplete review",
        REVIEW_PASS_WAIT_MS,
      );

      const again = await api(server, "POST", `/api/tasks/${task.id}/review/again`);
      expect(again.status).toBe(200);
    });
  }, 360_000);

  it("clears needs_input immediately when Review again is clicked (#0565)", async () => {
    const fx = makeFixture(`process.stderr.write("boom\\n"); process.exit(3);`);
    // This test covers the manual retry action after the task is surfaced to a
    // human. Disable automatic failed-report retries so it exercises that
    // exhausted-retries state deterministically.
    writeFileSync(
      join(fx.root, "repoos.toml"),
      "[pressureGuard]\nenabled = false\n\n[review]\nfailedReportRetries = 0\n",
    );
    await withServer(fx, async (server) => {
      const task = await taskWithWorktree(server, fx, "Review again clears banner");
      await requestReview(server, task.id, task.absPath);
      // Wait for the review run itself to fail, not merely for `needs_input` to
      // be set: a stub task is now flagged at creation (#0668), so the flag is
      // already present before the review even starts. Waiting on the flag would
      // race the run and hit `runner.isRunning` in `/review/again` (409).
      await waitForAsync(async () => {
        const served = await getReview(server, task.id);
        return served.review?.state === "failed";
      }, "the review run failed");
      await waitForAsync(async () => {
        const row = await api(server, "GET", `/api/tasks/${task.id}`);
        return row.body.needsInput === true;
      }, "the index reports needs_input before Review again");

      const again = await api(server, "POST", `/api/tasks/${task.id}/review/again`);
      expect(again.status, JSON.stringify(again.body)).toBe(200);
      expect((again.body as { task?: { needsInput?: boolean } }).task?.needsInput).toBe(false);
      expect(readFileSync(task.absPath, "utf8")).toContain("cleared for review again by");
      await waitForReviewRunning(server, task.id, true);
    });
  }, 90_000);

  it("rejects move-to-done while automatic review is still running without cancelling it", async () => {
    // The fake reviewer must outlive the 409 assertions below, and the index
    // must observe it running, so it may not finish early. This was flaky at
    // 500ms: under full-suite load the review completed between the
    // `/review` poll and the `/api/index` read, so `running` flipped to false
    // and the assertion below failed (0199).
    const fx = makeFixture(`setTimeout(() => { ${printReport} }, 3000);`);
    await withServer(fx, async (server) => {
      const task = await taskWithWorktree(server, fx, "Wait for reviewer");
      // The review's process itself is the authoritative in-flight signal;
      // wait for it so this assertion cannot race the trigger.
      await requestReview(server, task.id, task.absPath);
      await waitForReviewRunning(server, task.id, true);

      // `/api/index` is rebuilt asynchronously after the review starts, so the
      // running flag may not be visible on the first read. Poll until the
      // index itself reports the review running instead of asserting once —
      // the review stays alive for 3s, so the window cannot close early.
      let indexed: Record<string, unknown> | undefined;
      const deadline = Date.now() + WAIT_FOR_TIMEOUT_MS;
      while (true) {
        const index = await api(server, "GET", "/api/index");
        indexed = (index.body.tasks as Array<Record<string, unknown>>).find(
          (t) => t.id === task.id,
        );
        if ((indexed?.automaticReview as { running?: boolean } | undefined)?.running === true)
          break;
        if (Date.now() > deadline)
          throw new Error("timed out waiting for task index to report review running");
        await new Promise((resolve) => setTimeout(resolve, WAIT_FOR_POLL_MS));
      }
      expect(indexed?.automaticReview).toEqual({ running: true, enabled: true });

      const blocked = await api(server, "POST", `/api/tasks/${task.id}/done`);
      expect(blocked.status).toBe(409);
      expect(blocked.body.error).toMatch(/automatic review to finish/i);
      expect(readFileSync(task.absPath, "utf8")).toMatch(/^status: review$/m);

      // Drag/drop uses PATCH today in older clients. The server must give that
      // route the same 409 rather than silently cancelling the reviewer and
      // turning the task into done.
      const dragged = await api(server, "PATCH", `/api/tasks/${task.id}`, { status: "done" });
      expect(dragged.status).toBe(409);
      expect(dragged.body.error).toMatch(/automatic review to finish/i);
      expect(readFileSync(task.absPath, "utf8")).toMatch(/^status: review$/m);

      await waitForReviewRunning(server, task.id, false);
      const completedReview = await getReview(server, task.id);
      expect(completedReview.review?.state, JSON.stringify(completedReview.review)).toBe("ok");
    });
  }, 90_000);

  it("has nothing to review for a task with no worktree", async () => {
    const fx = makeFixture(printReport);
    await withServer(fx, async (server) => {
      const created = await api(server, "POST", "/api/tasks", {
        title: "No worktree",
        status: "active",
      });
      const id = created.body.id as string;

      // #0507 makes this unreachable as a *transition*, which is the point: a
      // task with no branch has nothing to commit and nothing to check, so the
      // handoff finalization refuses it and the task stays `active`. The
      // reviewer therefore has nothing to review, for a stronger reason than
      // before — not "it landed in review and found no worktree" but "it never
      // landed in review at all".
      const res = await api(server, "PATCH", `/api/tasks/${id}`, {
        status: "review",
        skipChecks: true,
      });
      expect(res.status).toBe(202);
      await waitForAsync(async () => {
        const row = await api(server, "GET", `/api/tasks/${id}`);
        return row.body.status === "active";
      }, "task stays active when there is no branch to finalize");
      await waitFor(() => spawns(fx).length === 0, "no review agent spawned without a worktree");
      const served = await getReview(server, id);
      expect(served.enabled).toBe(true);
      expect(served.review).toBeNull();
      // The refusal is recorded, not swallowed.
      expect(readFileSync(created.body.absPath as string, "utf8")).toMatch(
        /no branch to finalize from/,
      );
    });
  });

  it("'Review again' starts a fresh review run that replaces the report", async () => {
    const reportA = [
      "## Verdict",
      "good to go — the change is complete.",
      "",
      "## Relevance",
      "still relevant — the task is worth landing.",
      "",
      "## Bugs",
      "- FIRST RUN MARKER",
      "",
      "## Edge cases",
      "- none found",
      "",
      "## Suggestions",
      "- none found",
    ].join("\n");
    const reportB = [
      "## Verdict",
      "needs some work — see Bugs.",
      "",
      "## Relevance",
      "still relevant — the task is worth landing.",
      "",
      "## Bugs",
      "- SECOND RUN MARKER: the retry still fails.",
      "",
      "## Edge cases",
      "- none found",
      "",
      "## Suggestions",
      "- none found",
    ].join("\n");
    const fx = makeFixture(`
const mission = process.argv.join(" ");
const isReview = mission.includes("You are the REVIEW agent");
if (!isReview) { process.stdout.write("engineer resumed\\n"); process.exit(0); }
let n = 0;
const log = process.env.REPOOS_FAKEBIN_LOG;
try {
  const lines = fs.readFileSync(log, "utf8").split("\\n").filter(Boolean);
  n = lines.filter((line) => {
    try {
      const rec = JSON.parse(line);
      return rec.args.some((a) => String(a).includes("You are the REVIEW agent"));
    } catch { return false; }
  }).length;
} catch (e) {}
if (n <= 1) process.stdout.write(${JSON.stringify(reportA)} + "\\n");
else process.stdout.write(${JSON.stringify(reportB)} + "\\n");
`);
    await withServer(fx, async (server) => {
      const task = await taskWithWorktree(server, fx, "Re-review me");
      await requestReview(server, task.id, task.absPath);
      await waitFor(
        () => existsSync(join(fx.root, ".repoos", "reviews", `${task.id}.md`)),
        "the first review report is written",
      );
      await waitForReviewRunning(server, task.id, false);

      const again = await api(server, "POST", `/api/tasks/${task.id}/review/again`);
      expect(again.status).toBe(200);
      expect(again.body.ok).toBe(true);

      // The fresh run replaces the report and drops the prior conversation.
      await waitForAsync(
        async () =>
          (await getReview(server, task.id)).review?.markdown.includes("SECOND RUN MARKER") ??
          false,
        "the fresh report replaces the old one",
        REVIEW_PASS_WAIT_MS,
      );
      const served = await getReview(server, task.id);
      expect(served.review?.markdown).toContain("SECOND RUN MARKER");
      expect(served.review?.markdown).not.toContain("FIRST RUN MARKER");
      expect(served.lines.some((l) => l.d?.includes("FIRST RUN MARKER"))).toBe(false);
      // Every completed review run (auto + manual "Review again") bumps the
      // true per-pass counter used by the D# · R# badge.
      // The counter is written just after the report lands, so wait for it
      // rather than reading once (flaked on fast hosts).
      await waitFor(
        () => /^review_passes: 2$/m.test(readFileSync(task.absPath, "utf8")),
        "the second review pass is counted",
        REVIEW_PASS_WAIT_MS,
      );
      await waitFor(
        () => reviewAgentSpawns(fx).length === 2,
        "two automatic review runs spawned",
        REVIEW_PASS_WAIT_MS,
      );
      expect(readFileSync(task.absPath, "utf8")).toMatch(/^review_passes: 2$/m);
    });
  }, 240_000);

  it("returns a task to active when review findings are auto-bounced to the engineer", async () => {
    const needsWorkReport = [
      "## Verdict",
      "`needs some work` — fix the issue below.",
      "",
      "## Bugs",
      "- Fix the missing status transition.",
      "",
      "## Edge cases",
      "- none found",
      "",
      "## Suggestions",
      "- Add a regression test.",
    ].join("\n");
    const fx = makeFixture(`
const mission = process.argv.join(" ");
if (mission.includes("automated review found")) process.stdout.write("engineer resumed\\n");
else process.stdout.write(${JSON.stringify(needsWorkReport)} + "\\n");
`);
    await withServer(fx, async (server) => {
      const task = await taskWithWorktree(server, fx, "Auto-bounce status");
      const started = await api(server, "POST", `/api/tasks/${task.id}/start`);
      expect(started.status).toBe(200);
      await waitForAsync(async () => {
        const output = await api(server, "GET", `/api/tasks/${task.id}/output`);
        return Array.isArray(output.body.lines) && output.body.lines.length > 0;
      }, "an engineer session is available to resume");
      await waitForAsync(async () => {
        const response = await fetch(`${server.url}/api/agents/running`);
        const running = (await response.json()) as { tasks: Array<{ id: string }> };
        return !running.tasks.some((entry) => entry.id === task.id);
      }, "the initial engineer turn exits");
      await requestReviewExpectingBounce(server, task);

      await waitFor(
        () => /^status: active$/m.test(readFileSync(task.absPath, "utf8")),
        "task returned to active after auto-bounce",
      );
      const taskFile = readFileSync(task.absPath, "utf8");
      expect(taskFile).toMatch(/^review_rounds: 1$/m);
      // The passing auto-review run also counted as one full review pass.
      expect(taskFile).toMatch(/^review_passes: 1$/m);
      expect(taskFile).toContain("status review→active");
      await waitFor(
        () => spawns(fx).some((s) => s.args.join(" ").includes("automated review found")),
        "engineer resumed with auto-bounce findings",
      );
    });
  }, 90_000);

  it("flags needs_input instead of parking silently once auto-bounce rounds are used up", async () => {
    const needsWorkReport = [
      "## Verdict",
      "`needs some work` — one defect remains.",
      "",
      "## Bugs",
      "- A real defect.",
      "",
      "## Edge cases",
      "- none found",
      "",
      "## Suggestions",
      "- none found",
    ].join("\n");
    const fx = makeFixture(`process.stdout.write(${JSON.stringify(needsWorkReport)} + "\\n");`);
    await withServer(fx, async (server) => {
      const task = await taskWithWorktree(server, fx, "Rounds exhausted");
      const started = await api(server, "POST", `/api/tasks/${task.id}/start`);
      expect(started.status).toBe(200);
      await waitForAsync(
        async () => {
          const output = await api(server, "GET", `/api/tasks/${task.id}/output`);
          return Array.isArray(output.body.lines) && output.body.lines.length > 0;
        },
        "an engineer session is available to resume",
        120_000,
      );
      await waitForAsync(async () => {
        const response = await fetch(`${server.url}/api/agents/running`);
        const running = (await response.json()) as { tasks: Array<{ id: string }> };
        return !running.tasks.some((entry) => entry.id === task.id);
      }, "the initial engineer turn exits");
      // Fixture task file: pretend both automatic rounds were already spent.
      const before = readFileSync(task.absPath, "utf8");
      writeFileSync(task.absPath, before.replace(/^---\n/, "---\nreview_rounds: 2\n"));
      await requestReview(server, task.id, task.absPath);
      await waitFor(
        () =>
          /^needs_input_reason: review-rounds-exhausted$/m.test(readFileSync(task.absPath, "utf8")),
        "needs_input is raised when the round cap is hit",
      );
      const taskFile = readFileSync(task.absPath, "utf8");
      expect(taskFile).toMatch(/^needs_input_reason: review-rounds-exhausted$/m);
      expect(taskFile).toMatch(/^needs_input_detail:.*needs some work/m);
      expect(taskFile).not.toMatch(/needs_input_detail:.*Human review needed/);
      expect(taskFile).toMatch(/^status: review$/m);
      // Still parked in review — no further automatic bounce.
      await waitFor(
        () => !spawns(fx).some((s) => s.args.join(" ").includes("automated review found")),
        "no auto-bounce after rounds exhausted",
      );
    });
  }, 150_000);

  it("does not exhaust rounds for a reviewer that only reports sandbox limits (#0910)", async () => {
    const environmentReport = [
      "## Verdict",
      "needs some work — I could not confirm landability.",
      "",
      "## Bugs",
      "None found.",
      "",
      "## Could not verify (environment)",
      "repoos landable could not reach the server; git merge-tree could not create a temp file.",
    ].join("\n");
    const fx = makeFixture(`process.stdout.write(${JSON.stringify(environmentReport)} + "\\n");`);
    await withServer(fx, async (server) => {
      const task = await taskWithWorktree(server, fx, "Sandbox-only review issue");
      writeFileSync(
        task.absPath,
        readFileSync(task.absPath, "utf8").replace(/^---\n/, "---\nreview_rounds: 2\n"),
      );
      await requestReview(server, task.id, task.absPath);
      await waitFor(
        () => existsSync(join(fx.root, ".repoos", "reviews", `${task.id}.md`)),
        "the environment-only report is written",
      );
      await waitForReviewRunning(server, task.id, false);

      const stored = readFileSync(join(fx.root, ".repoos", "reviews", `${task.id}.md`), "utf8");
      const taskFile = readFileSync(task.absPath, "utf8");
      expect(stored).toMatch(/good to go/i);
      expect(stored).toContain("Could not verify (environment)");
      expect(taskFile).toMatch(/^review_rounds: 2$/m);
      expect(taskFile).not.toContain("review-rounds-exhausted");
      expect(taskFile).toMatch(/^status: review$/m);
    });
  }, 90_000);

  it("does not re-raise an exhausted-rounds flag dismissed during the review", async () => {
    const needsWorkReport = [
      "## Verdict",
      "`needs some work` — one defect remains.",
      "",
      "## Bugs",
      "- A real defect.",
      "",
      "## Edge cases",
      "- none found",
      "",
      "## Suggestions",
      "- none found",
    ].join("\n");
    const fx = makeFixture(`
const started = process.env.REPOOS_FAKEBIN_REVIEW_STARTED;
const release = process.env.REPOOS_FAKEBIN_REVIEW_RELEASE;
const finish = () => process.stdout.write(${JSON.stringify(needsWorkReport)} + "\\n");
if (!started || !release) finish();
else {
  fs.writeFileSync(started, "ready");
  if (fs.existsSync(release)) finish();
  else {
    const watcher = fs.watch(require("path").dirname(release), () => {
      if (fs.existsSync(release)) {
        watcher.close();
        finish();
      }
    });
  }
}
`);
    await withServer(fx, async (server) => {
      const reviewStarted = `${fx.log}.review-started`;
      const reviewRelease = `${fx.log}.review-release`;
      const task = await taskWithWorktree(server, fx, "Dismiss during exhausted review");
      const started = await api(server, "POST", `/api/tasks/${task.id}/start`);
      expect(started.status).toBe(200);
      await waitForAsync(async () => {
        const output = await api(server, "GET", `/api/tasks/${task.id}/output`);
        return Array.isArray(output.body.lines) && output.body.lines.length > 0;
      }, "an engineer session is available to resume");
      await waitForAsync(async () => {
        const response = await fetch(`${server.url}/api/agents/running`);
        const running = (await response.json()) as { tasks: Array<{ id: string }> };
        return !running.tasks.some((entry) => entry.id === task.id);
      }, "the initial engineer turn exits");

      process.env.REPOOS_FAKEBIN_REVIEW_STARTED = reviewStarted;
      process.env.REPOOS_FAKEBIN_REVIEW_RELEASE = reviewRelease;
      const before = readFileSync(task.absPath, "utf8");
      writeFileSync(task.absPath, before.replace(/^---\n/, "---\nreview_rounds: 2\n"));
      const flagExhausted = await api(server, "PATCH", `/api/tasks/${task.id}`, {
        needsInput: true,
        needsInputReason: "review-rounds-exhausted",
      });
      expect(flagExhausted.status).toBe(200);
      await requestReview(server, task.id, task.absPath);
      await waitForReviewRunning(server, task.id, true);
      await waitFor(
        () => existsSync(reviewStarted),
        "the fake reviewer is waiting at the dismissal gate",
      );

      const dismissed = await api(server, "POST", `/api/tasks/${task.id}/needs-input/dismiss`);
      expect(dismissed.status).toBe(200);
      writeFileSync(reviewRelease, "continue");
      await waitForReviewRunning(server, task.id, false);
      await waitForAsync(
        async () => getReview(server, task.id).then((review) => review.review !== null),
        "the in-flight review report to be written",
      );
      const completedReview = await getReview(server, task.id);
      expect(completedReview.review?.state, JSON.stringify(completedReview.review)).toBe("ok");

      const taskFile = readFileSync(task.absPath, "utf8");
      expect(taskFile).not.toMatch(/^needs_input: true$/m);
      expect(taskFile).not.toMatch(/^needs_input_reason: review-rounds-exhausted$/m);
      expect(taskFile).toContain("needs_input (review-rounds-exhausted) dismissed by");
      // The suppression itself is visible on the task, not just the server
      // log (#0546 review suggestion) — otherwise "why didn't it come back"
      // is unanswerable from the task's own history.
      expect(taskFile).toContain(
        "exhausted-review flag left cleared: dismissed during this review",
      );
    });
  }, 90_000);

  it("returns a task to active when the verdict is back to the drawing board", async () => {
    const rejectReport = [
      "## Verdict",
      "`back to the drawing board` — the approach does not match the spec.",
      "",
      "## Bugs",
      "- Wrong abstraction for the feature.",
      "",
      "## Edge cases",
      "- none found",
      "",
      "## Suggestions",
      "- Rescope before more code.",
    ].join("\n");
    const fx = makeFixture(`
const mission = process.argv.join(" ");
if (mission.includes("automated review found")) process.stdout.write("engineer resumed\\n");
else process.stdout.write(${JSON.stringify(rejectReport)} + "\\n");
`);
    await withServer(fx, async (server) => {
      const task = await taskWithWorktree(server, fx, "Auto-bounce reject");
      const started = await api(server, "POST", `/api/tasks/${task.id}/start`);
      expect(started.status).toBe(200);
      await waitForAsync(async () => {
        const output = await api(server, "GET", `/api/tasks/${task.id}/output`);
        return Array.isArray(output.body.lines) && output.body.lines.length > 0;
      }, "an engineer session is available to resume");
      await waitForAsync(async () => {
        const response = await fetch(`${server.url}/api/agents/running`);
        const running = (await response.json()) as { tasks: Array<{ id: string }> };
        return !running.tasks.some((entry) => entry.id === task.id);
      }, "the initial engineer turn exits");
      await requestReviewExpectingBounce(server, task);

      await waitFor(
        () => /^status: active$/m.test(readFileSync(task.absPath, "utf8")),
        "task active after auto-bounce reject path",
      );
      const taskFile = readFileSync(task.absPath, "utf8");
      expect(taskFile).toMatch(/^review_rounds: 1$/m);
      expect(taskFile).toMatch(/^review_passes: 1$/m);
      await waitFor(
        () => spawns(fx).some((s) => s.args.join(" ").includes("automated review found")),
        "engineer resumed after auto-bounce",
      );
    });
  }, 90_000);

  it("routes reviewer chat to its own session and serves the conversation", async () => {
    const report = [
      "## Verdict",
      "good to go — looks right.",
      "",
      "## Bugs",
      "- None found",
      "",
      "## Edge cases",
      "- None found",
      "",
      "## Suggestions",
      "- None found",
    ].join("\n");
    const reply = "The empty-list case is handled by the early return in src/thing.ts.";
    const fx = makeFixture(`
let n = 0;
try { n = fs.readFileSync(process.env.REPOOS_FAKEBIN_LOG, "utf8").split("\\n").filter(Boolean).length; } catch (e) {}
if (n <= 1) process.stdout.write(${JSON.stringify(report)} + "\\n");
else process.stdout.write(${JSON.stringify(reply)} + "\\n");
`);
    await withServer(fx, async (server) => {
      const task = await taskWithWorktree(server, fx, "Chat with reviewer");
      await requestReview(server, task.id, task.absPath);
      await waitFor(
        () => existsSync(join(fx.root, ".repoos", "reviews", `${task.id}.md`)),
        "the review report is written",
      );
      await waitForReviewRunning(server, task.id, false);

      // Reject an empty follow-up before any process is spawned.
      const empty = await api(server, "POST", `/api/tasks/${task.id}/review/message`, {
        text: "  ",
      });
      expect(empty.status).toBe(400);

      const sent = await api(server, "POST", `/api/tasks/${task.id}/review/message`, {
        text: "why did you flag the empty list?",
      });
      expect(sent.status).toBe(200);

      // The conversation is served with the human turn and the reviewer reply.
      await waitForAsync(
        async () =>
          (await getReview(server, task.id)).lines.some((l) => l.d?.includes("early return")),
        "the reviewer's reply arrives",
      );

      // The follow-up reached the reviewer as a continuation mission. Read the
      // log only after the reply landed, so the child has written its argv.
      const reviewSpawns = spawns(fx).filter((s) => s.args.includes("--auto"));
      const mission = reviewSpawns[reviewSpawns.length - 1]?.args.join(" ") ?? "";
      expect(mission).toMatch(/continuing an earlier review conversation/i);
      expect(mission).toMatch(/why did you flag the empty list/);

      const served = await getReview(server, task.id);
      expect(
        served.lines.some(
          (l) => l.type === "human" && l.text === "why did you flag the empty list?",
        ),
      ).toBe(true);
      expect(served.lines.some((l) => l.d?.includes("early return"))).toBe(true);

      // A chat turn never overwrites the stored report...
      expect(served.review?.markdown).toContain("good to go");
      // ...and never leaks into the engineer session output.
      const output = await api(server, "GET", `/api/tasks/${task.id}/output`);
      expect(output.body.lines).toEqual([]);
    });
  }, 90_000);
});
