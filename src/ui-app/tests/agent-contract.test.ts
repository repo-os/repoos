import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  DEFAULT_PROBE_MODELS,
  resolveProbeModel,
  runAdapterContract,
  withProbeModelArgs,
} from "../../core/agent-contract";
import { KNOWN_AGENTS } from "../../core/detect";

const FAKE_OPENCODE = `#!/usr/bin/env node
// Fixture opencode binary for the adapter contract suite. Proves the shapes
// RepoOS relies on (agents.ts): --version, --help, models listing, and a
// headless \`run --format json\` that streams one event per line and requires
// --auto. Cancellation probes SIGTERM this process, which node handles by
// terminating immediately. Set REPOOS_CONTRACT_BROKEN=1 to simulate a harness
// that starts but streams garbage.
const fs = require("fs");
const log = process.env.REPOOS_CONTRACT_LOG;
if (log) {
  try { fs.appendFileSync(log, JSON.stringify(process.argv.slice(2)) + "\\n"); } catch {}
}
const sub = process.argv[2];
if (sub === "--version") { process.stdout.write("opencode v2.4.1\\n"); process.exit(0); }
if (sub === "--help") { process.stdout.write("Usage: opencode [command]\\n\\nCommands: run, serve, auth, models\\n"); process.exit(0); }
if (sub === "models") { process.stdout.write("opencode-go/big-pickle\\nopencode-go/mimo-v2.5\\n"); process.exit(0); }
if (sub === "run") {
  if (!process.argv.includes("--auto")) { process.stderr.write("missing --auto\\n"); process.exit(2); }
  if (process.env.REPOOS_CONTRACT_BROKEN === "1") {
    process.stdout.write("this is not a JSON event stream\\n");
    process.exit(1);
  }
  process.stdout.write(JSON.stringify({ type: "session.id", sessionID: "sess-123" }) + "\\n");
  process.stdout.write(JSON.stringify({ type: "step_start", sessionID: "sess-123", part: { type: "step_start" } }) + "\\n");
  process.stdout.write(JSON.stringify({ type: "text", sessionID: "sess-123", part: { type: "text", text: "OK" } }) + "\\n");
  process.stdout.write(JSON.stringify({ type: "step_finish", sessionID: "sess-123", part: { type: "step_finish" } }) + "\\n");
  // One-shot probes exit as soon as their complete stream is written. The
  // cancellation probe stays alive until signalled, so it still exercises a
  // live run without adding a one-second delay to every one-shot.
  if (process.env.REPOOS_AGENT_CONTRACT_CANCEL_PROBE === "1") setInterval(() => {}, 1000);
  else process.exit(0);
  return;
}
process.stdout.write("unknown subcommand: " + sub + "\\n");
process.exit(1);
`;

const FAKE_CRUSH = `#!/usr/bin/env node
// Fixture crush binary for the adapter contract suite. Crush has no JSON mode:
// 'run --quiet' prints plain assistant text and exits, the session id is only
// available post-run via 'session list --json', and non-interactive runs
// auto-approve with no flag. Cancellation must use SIGINT; node terminates on it.
const fs = require("fs");
const log = process.env.REPOOS_CONTRACT_LOG;
if (log) {
  try { fs.appendFileSync(log, JSON.stringify(process.argv.slice(2)) + "\\n"); } catch {}
}
const args = process.argv.slice(2);
if (args[0] === "--version") { process.stdout.write("crush version v0.97.1\\n"); process.exit(0); }
if (args[0] === "--help") { process.stdout.write("Usage: crush [command]\\n\\nCommands: run\\n"); process.exit(0); }
if (args[0] === "models") { process.stdout.write("aihubmix/DeepSeek-V3\\nopencode-go/big-pickle\\n"); process.exit(0); }
if (args[0] === "run") {
  process.stdout.write("OK\\n");
  if (process.env.REPOOS_AGENT_CONTRACT_CANCEL_PROBE === "1") setInterval(() => {}, 1000);
  else process.exit(0);
  return;
}
process.stdout.write("unknown subcommand: " + args[0] + "\\n");
process.exit(1);
`;

const FAKE_PI = `#!/usr/bin/env node
// Fixture pi binary for the adapter contract suite. pi streams strict JSONL in
// --mode json (session header, message, tool, usage events), lists models with
// --list-models, and does not prompt for approval in a non-interactive run.
// Cancellation probes SIGTERM, which node handles by terminating immediately.
const fs = require("fs");
const log = process.env.REPOOS_CONTRACT_LOG;
const args = process.argv.slice(2);
if (log) {
  try { fs.appendFileSync(log, JSON.stringify(args) + "\\n"); } catch {}
}
if (args.includes("--version")) { process.stdout.write("0.99.2\\n"); process.exit(0); }
if (args.includes("--help")) { process.stdout.write("Usage: pi [options] [messages...]\\n\\nOptions: --mode, --print, --session\\n"); process.exit(0); }
if (args.includes("--list-models")) { process.stdout.write("google/gemini-2.5-pro\\nanthropic/claude-sonnet-4\\n"); process.exit(0); }
if (args.includes("--mode")) {
  process.stdout.write(JSON.stringify({ type: "session", version: 3, id: "sess-123" }) + "\\n");
  process.stdout.write(JSON.stringify({ type: "turn_start" }) + "\\n");
  process.stdout.write(JSON.stringify({ type: "message_update", assistantMessageEvent: { type: "text_start", contentIndex: 0 } }) + "\\n");
  process.stdout.write(JSON.stringify({ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "OK" } }) + "\\n");
  process.stdout.write(JSON.stringify({ type: "message_update", assistantMessageEvent: { type: "text_end", contentIndex: 0, content: "OK" } }) + "\\n");
  process.stdout.write(JSON.stringify({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "OK" }] } }) + "\\n");
  process.stdout.write(JSON.stringify({ type: "turn_end" }) + "\\n");
  if (process.env.REPOOS_AGENT_CONTRACT_CANCEL_PROBE === "1") setInterval(() => {}, 1000);
  else process.exit(0);
  return;
}
process.stdout.write("unknown subcommand: " + args[0] + "\\n");
process.exit(1);
`;

const FAKE_MUSE = `#!/usr/bin/env node
// Fixture muse binary for the adapter contract suite. muse exec --json streams
// one MSP-envelope JSON object per line (stream.id carries the session id,
// run.output.delta the answer, run.terminal.completed the terminal record,
// run.usage the per-turn tokens). --session-id mints-or-resumes one session.
// Cancellation probes SIGTERM, which node handles by terminating immediately.
const fs = require("fs");
const log = process.env.REPOOS_CONTRACT_LOG;
const args = process.argv.slice(2);
if (log) {
  try { fs.appendFileSync(log, JSON.stringify(args) + "\\n"); } catch {}
}
if (args.includes("--version")) { process.stdout.write("Muse Code 1.4.14 (1.4.14-R7309.1)\\n"); process.exit(0); }
if (args.includes("--help")) { process.stdout.write("muse - interactive terminal coding agent\\n\\nUsage: muse [OPTIONS] <COMMAND>\\n\\nCommands: resume exec config model-profile\\n"); process.exit(0); }
if (args[0] === "exec") {
  const sidIndex = args.indexOf("--session-id");
  const streamId = sidIndex !== -1 && args[sidIndex + 1] ? args[sidIndex + 1] : "sess-muse";
  const rec = (payload_type, payload) => JSON.stringify({ schema_version: 1, stream: { kind: "session", id: streamId }, sequence: 1, payload_type, payload }) + "\\n";
  process.stdout.write(rec("run.model.configured", { kind: "run_model_configured", model_id: "muse-spark-1.3" }));
  process.stdout.write(rec("run.output.delta", { kind: "run_output_delta", text: "OK" }));
  process.stdout.write(rec("run.usage", { kind: "run_usage", models: [{ model: "muse-spark-1.3", input_tokens: 28767, cached_tokens: 0, output_tokens: 19, calls: 1 }] }));
  process.stdout.write(rec("run.terminal.completed", { kind: "run_terminal", terminal: "completed", text: "OK" }));
  if (process.env.REPOOS_AGENT_CONTRACT_CANCEL_PROBE === "1") setInterval(() => {}, 1000);
  else process.exit(0);
  return;
}
process.stdout.write("unknown subcommand: " + args[0] + "\\n");
process.exit(1);
`;

interface Fixture {
  bin: string;
  dir: string;
  log: string;
  clean: () => void;
}

const fixtures: Fixture[] = [];

function makeFixture(): Fixture {
  const dir = mkdtempSync(join(tmpdir(), "repoos-contract-test-"));
  const bin = join(dir, "opencode");
  writeFileSync(bin, FAKE_OPENCODE, { mode: 0o755 });
  const fx: Fixture = {
    bin,
    dir,
    log: join(dir, "argv.log"),
    clean: () => rmSync(dir, { recursive: true, force: true }),
  };
  fixtures.push(fx);
  return fx;
}

function makeCrushFixture(): Fixture {
  const dir = mkdtempSync(join(tmpdir(), "repoos-contract-crush-"));
  const bin = join(dir, "crush");
  writeFileSync(bin, FAKE_CRUSH, { mode: 0o755 });
  const fx: Fixture = {
    bin,
    dir,
    log: join(dir, "argv.log"),
    clean: () => rmSync(dir, { recursive: true, force: true }),
  };
  fixtures.push(fx);
  return fx;
}

function makePiFixture(): Fixture {
  const dir = mkdtempSync(join(tmpdir(), "repoos-contract-pi-"));
  const bin = join(dir, "pi");
  writeFileSync(bin, FAKE_PI, { mode: 0o755 });
  const fx: Fixture = {
    bin,
    dir,
    log: join(dir, "argv.log"),
    clean: () => rmSync(dir, { recursive: true, force: true }),
  };
  fixtures.push(fx);
  return fx;
}

function makeMuseFixture(): Fixture {
  const dir = mkdtempSync(join(tmpdir(), "repoos-contract-muse-"));
  const bin = join(dir, "muse");
  writeFileSync(bin, FAKE_MUSE, { mode: 0o755 });
  const fx: Fixture = {
    bin,
    dir,
    log: join(dir, "argv.log"),
    clean: () => rmSync(dir, { recursive: true, force: true }),
  };
  fixtures.push(fx);
  return fx;
}

/**
 * Generic deterministic fixture for every harness in the probe-model matrix.
 * Logs argv, answers version/help/models, and emits each harness's own output
 * shape so a full contract run passes while the test inspects the model args.
 */
function makeModelFixture(cli: string): Fixture {
  const slug = cli.replace(/\W+/g, "-");
  const dir = mkdtempSync(join(tmpdir(), `repoos-contract-model-${slug}-`));
  const bin = join(dir, slug);
  const version = cli === "opencode" ? "opencode v2.4.1" : `${cli} 1.2.3`;
  writeFileSync(
    bin,
    `#!/usr/bin/env node
const fs = require("fs");
const CLI = ${JSON.stringify(cli)};
const args = process.argv.slice(2);
const log = process.env.REPOOS_CONTRACT_LOG;
if (log) { try { fs.appendFileSync(log, JSON.stringify(args) + "\\n"); } catch {} }
const has = (flag) => args.includes(flag);
if (has("--version") || (args[0] === "version" && args.length === 1)) {
  process.stdout.write(${JSON.stringify(version)} + "\\n");
  process.exit(0);
}
if (has("--help")) {
  process.stdout.write("Usage: " + CLI + " [options]\\nCommands: run, chat, exec\\n");
  process.exit(0);
}
if (args[0] === "models" || has("--list-models")) {
  process.stdout.write("provider/cheap-model\\n");
  process.exit(0);
}
if (process.env.REPOOS_AGENT_CONTRACT_CANCEL_PROBE === "1") {
  process.stdout.write("ready\\n");
  setInterval(() => {}, 1000);
  return;
}
const write = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
if (CLI === "opencode") {
  write({ type: "session.id", sessionID: "sess-123" });
  write({ type: "step_start", sessionID: "sess-123", part: { type: "step_start" } });
  write({ type: "text", sessionID: "sess-123", part: { type: "text", text: "OK" } });
  write({ type: "step_finish", sessionID: "sess-123", part: { type: "step_finish" } });
} else if (CLI === "codex") {
  write({ type: "thread.started", thread_id: "sess-123" });
  write({ type: "item.completed", item: { type: "command_execution", exit_code: 0, aggregated_output: "REPOOS_CODEX_TOOL_PROBE" } });
  write({ type: "item.completed", item: { type: "agent_message", text: "OK" } });
} else if (CLI === "antigravity") {
  write({ event: "init", init: { conversation_id: "sess-123" } });
  write({ event: "result", result: { conversation_id: "sess-123", status: "SUCCESS", response: "OK" } });
} else if (CLI === "github copilot") {
  write({ type: "assistant.message", sessionId: "sess-123", data: { content: "OK" } });
} else if (CLI === "pi") {
  write({ type: "session", id: "sess-123" });
  write({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "OK" } });
  write({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "OK" }] } });
} else if (CLI === "muse") {
  const rec = (payload_type, payload) =>
    write({ schema_version: 1, stream: { kind: "session", id: "sess-muse" }, sequence: 1, payload_type, payload });
  rec("run.model.configured", {});
  rec("run.output.delta", { text: "OK" });
  rec("run.terminal.completed", { terminal: "completed", text: "OK" });
} else if (CLI === "kiro" || CLI === "crush") {
  process.stdout.write("OK\\n");
} else {
  // claude code, qwen code, cursor: claude-style stream-json
  write({ type: "system", session_id: "sess-123" });
  write({ type: "result", result: "OK" });
}
process.exit(0);
`,
    { mode: 0o755 },
  );
  const fx: Fixture = {
    bin,
    dir,
    log: join(dir, "argv.log"),
    clean: () => rmSync(dir, { recursive: true, force: true }),
  };
  fixtures.push(fx);
  return fx;
}

function runInvocations(fx: Fixture): string[][] {
  return readSpawnLog(fx).filter((args) => {
    if (args.includes("--version") || args.includes("--help") || args.includes("--list-models")) {
      return false;
    }
    if (args.length === 1 && (args[0] === "version" || args[0] === "models")) return false;
    return true;
  });
}

function readSpawnLog(fx: Fixture): string[][] {
  if (!existsSync(fx.log)) return [];
  return readFileSync(fx.log, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as string[]);
}

afterAll(() => {
  for (const fx of fixtures) fx.clean();
  delete process.env.REPOOS_CONTRACT_LOG;
  delete process.env.REPOOS_CONTRACT_BROKEN;
});

describe("Codex shell probe", () => {
  it.each([true, false])(
    "requires successful command output (tool succeeds: %s)",
    async (success) => {
      const fx = makeFixture();
      writeFileSync(
        fx.bin,
        `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args.includes("--version")) { console.log("codex 0.175.0"); process.exit(0); }
if (args.includes("--help")) { console.log("Usage: codex exec"); process.exit(0); }
if (process.env.REPOOS_AGENT_CONTRACT_CANCEL_PROBE) setInterval(() => {}, 1000);
else {
 console.log(JSON.stringify({type:"thread.started", thread_id:"test"}));
 if (${success} && args.some(a => a.includes("REPOOS_CODEX_TOOL_PROBE")) && args.includes("--dangerously-bypass-approvals-and-sandbox"))
   console.log(JSON.stringify({type:"item.completed", item:{type:"command_execution", exit_code:0, aggregated_output:"REPOOS_CODEX_TOOL_PROBE"}}));
 console.log(JSON.stringify({type:"item.completed", item:{type:"agent_message", text:"OK"}}));
}`,
        { mode: 0o755 },
      );
      const result = await runAdapterContract({ cli: "codex", bin: fx.bin, mode: "fixture" });
      expect(result.capabilities.find((c) => c.id === "headless-one-shot")?.ok).toBe(success);
      expect(result.passed).toBe(success);
    },
  );
});

describe("adapter contract suite", () => {
  it("passes every seam against a deterministic fixture opencode v2 binary", async () => {
    const fx = makeFixture();
    process.env.REPOOS_CONTRACT_LOG = fx.log;
    const result = await runAdapterContract({
      cli: "opencode",
      bin: fx.bin,
      mode: "fixture",
    });
    delete process.env.REPOOS_CONTRACT_LOG;

    expect(result.passed).toBe(true);
    expect(result.mode).toBe("fixture");
    expect(result.evidence).toContain("adapter contract suite passed 8/8");
    const ids = result.capabilities.map((c) => c.id);
    expect(ids).toEqual([
      "version",
      "help",
      "model-discovery",
      "headless-one-shot",
      "structured-events",
      "auto-permissions",
      "session-continuation",
      "cancellation",
    ]);
    for (const cap of result.capabilities) {
      expect(cap.ok, `${cap.id} should pass: ${cap.detail}`).toBe(true);
    }
  });

  it("drives the documented invocation shapes (--auto one-shot, --session resume)", async () => {
    const fx = makeFixture();
    process.env.REPOOS_CONTRACT_LOG = fx.log;
    await runAdapterContract({ cli: "opencode", bin: fx.bin, mode: "fixture" });
    delete process.env.REPOOS_CONTRACT_LOG;

    const runs = readSpawnLog(fx).filter((args) => args[0] === "run");
    const firstRun = runs.find((args) => !args.includes("--session"));
    const resume = runs.find((args) => args.includes("--session"));
    expect(firstRun).toBeDefined();
    expect(firstRun).toContain("--format");
    expect(firstRun).toContain("--auto"); // --dir removed in opencode v2; cwd is set via spawn option
    expect(resume).toBeDefined();
    expect(resume).toContain("sess-123"); // the session id the fixture emitted
  });

  it("passes every seam against a deterministic fixture crush binary (two documented skips)", async () => {
    const fx = makeCrushFixture();
    process.env.REPOOS_CONTRACT_LOG = fx.log;
    const result = await runAdapterContract({ cli: "crush", bin: fx.bin, mode: "fixture" });
    delete process.env.REPOOS_CONTRACT_LOG;

    expect(result.passed).toBe(true);
    expect(result.evidence).toContain("adapter contract suite passed 8/8");
    expect(result.detectedVersion).toEqual([0, 97, 1]);
    const byId = new Map(result.capabilities.map((c) => [c.id, c]));
    for (const cap of result.capabilities) {
      expect(cap.ok, `${cap.id} should pass: ${cap.detail}`).toBe(true);
    }
    // Crush has no structured stream and no session id during a run; both are
    // documented skips rather than failures.
    expect(byId.get("structured-events")?.detail).toMatch(/skipped:/);
    expect(byId.get("session-continuation")?.detail).toMatch(/skipped:/);
    // Auto-approval is a property of the non-interactive mode, not a flag.
    expect(byId.get("auto-permissions")?.detail).toMatch(/accepts no bypass flag/);
    // Cancellation is exercised with SIGINT, not SIGTERM.
    expect(byId.get("cancellation")?.detail).toMatch(/SIGINT stopped the run/);
  });

  it("drives crush's documented invocation shapes (run --quiet, models, --version, --help)", async () => {
    const fx = makeCrushFixture();
    process.env.REPOOS_CONTRACT_LOG = fx.log;
    await runAdapterContract({ cli: "crush", bin: fx.bin, mode: "fixture" });
    delete process.env.REPOOS_CONTRACT_LOG;

    const argv = readSpawnLog(fx);
    const firstRun = argv.find((args) => args[0] === "run" && !args.includes("--session"));
    expect(firstRun).toBeDefined();
    expect(firstRun).toContain("--quiet");
    expect(firstRun).not.toContain("--continue");
    expect(argv.some((args) => args[0] === "models")).toBe(true);
    expect(argv.some((args) => args[0] === "--version")).toBe(true);
    expect(argv.some((args) => args[0] === "--help")).toBe(true);
    // session-continuation is a documented skip, so the probe never resumes; the
    // real driver's resume shape is asserted in agent-drivers.test.ts.
    expect(argv.some((args) => args[0] === "run" && args.includes("--session"))).toBe(false);
  });

  it("passes every seam against a deterministic fixture pi binary", async () => {
    const fx = makePiFixture();
    process.env.REPOOS_CONTRACT_LOG = fx.log;
    const result = await runAdapterContract({ cli: "pi", bin: fx.bin, mode: "fixture" });
    delete process.env.REPOOS_CONTRACT_LOG;

    expect(result.passed).toBe(true);
    expect(result.evidence).toContain("adapter contract suite passed 8/8");
    expect(result.detectedVersion).toEqual([0, 99, 2]);
    const byId = new Map(result.capabilities.map((c) => [c.id, c]));
    for (const cap of result.capabilities) {
      expect(cap.ok, `${cap.id} should pass: ${cap.detail}`).toBe(true);
    }
    // pi's JSONL stream is first-class: structured events and session
    // continuation are real probes, not skips.
    expect(byId.get("structured-events")?.ok).toBe(true);
    expect(byId.get("session-continuation")?.ok).toBe(true);
    // Auto-approval is a property of the non-interactive mode, not a flag.
    expect(byId.get("auto-permissions")?.detail).toMatch(/accepts no bypass flag/);
  });

  it("drives pi's documented invocation shapes (--mode json, --list-models, --session)", async () => {
    const fx = makePiFixture();
    process.env.REPOOS_CONTRACT_LOG = fx.log;
    await runAdapterContract({ cli: "pi", bin: fx.bin, mode: "fixture" });
    delete process.env.REPOOS_CONTRACT_LOG;

    const argv = readSpawnLog(fx);
    const firstRun = argv.find((args) => args.includes("--mode") && !args.includes("--session"));
    expect(firstRun).toBeDefined();
    expect(firstRun).toContain("json");
    const resume = argv.find((args) => args.includes("--session"));
    expect(resume).toBeDefined();
    expect(resume).toContain("sess-123");
    expect(argv.some((args) => args.includes("--list-models"))).toBe(true);
    expect(argv.some((args) => args.includes("--version"))).toBe(true);
    expect(argv.some((args) => args.includes("--help"))).toBe(true);
  });

  it("places muse model flags after `exec`, never before it", async () => {
    // `muse --model m exec ...` makes muse read "exec" as a prompt and reject
    // --json (live probe, 2026-11-05). The fixture only accepts args[0] === "exec".
    const fx = makeMuseFixture();
    const result = await runAdapterContract({
      cli: "muse",
      bin: fx.bin,
      mode: "fixture",
      model: "muse-spark-1.3",
    });
    expect(result.passed, result.evidence ?? undefined).toBe(true);

    const withModel = withProbeModelArgs(
      { modelAfterSubcommand: true },
      ["--model", "m"],
      ["exec", "--json", "hi"],
    );
    expect(withModel).toEqual(["exec", "--model", "m", "--json", "hi"]);
    expect(withProbeModelArgs({}, ["--model", "m"], ["run", "hi"])).toEqual([
      "--model",
      "m",
      "run",
      "hi",
    ]);
    expect(withProbeModelArgs({ modelAfterSubcommand: true }, [], ["exec"])).toEqual(["exec"]);
  });

  it("passes every seam against a deterministic fixture muse binary", async () => {
    const fx = makeMuseFixture();
    process.env.REPOOS_CONTRACT_LOG = fx.log;
    const result = await runAdapterContract({ cli: "muse", bin: fx.bin, mode: "fixture" });
    delete process.env.REPOOS_CONTRACT_LOG;

    expect(result.passed).toBe(true);
    expect(result.evidence).toContain("adapter contract suite passed 8/8");
    expect(result.detectedVersion).toEqual([1, 4, 14]);
    const byId = new Map(result.capabilities.map((c) => [c.id, c]));
    for (const cap of result.capabilities) {
      expect(cap.ok, `${cap.id} should pass: ${cap.detail}`).toBe(true);
    }
    // No skips: the MSP-envelope stream carries structured events and the
    // envelope's stream id doubles as the resumable session id.
    expect(byId.get("structured-events")?.ok).toBe(true);
    expect(byId.get("session-continuation")?.ok).toBe(true);
    // The approval flag is explicit per-turn mode, not a blanket bypass.
    expect(byId.get("auto-permissions")?.detail).toMatch(/--approval-mode/);
    // Cancellation keeps the default SIGTERM (confirmed live: it stops a run
    // promptly with no orphaned children).
    expect(byId.get("cancellation")?.detail).toMatch(/SIGTERM stopped the run/);
  });

  it("drives muse's documented invocation shapes (exec --json, --session-id resume)", async () => {
    const fx = makeMuseFixture();
    process.env.REPOOS_CONTRACT_LOG = fx.log;
    await runAdapterContract({ cli: "muse", bin: fx.bin, mode: "fixture" });
    delete process.env.REPOOS_CONTRACT_LOG;

    const argv = readSpawnLog(fx);
    const firstRun = argv.find((args) => args[0] === "exec" && !args.includes("--session-id"));
    expect(firstRun).toBeDefined();
    expect(firstRun).toContain("--json");
    expect(firstRun).toContain("--trust-workspace");
    expect(firstRun).toContain("--approval-mode");
    expect(firstRun?.[firstRun.indexOf("--approval-mode") + 1]).toBe("never");
    expect(firstRun).not.toContain("--yolo");
    // muse has no model-listing subcommand, so the probe never asks for one.
    expect(argv.some((args) => args[0] === "models")).toBe(false);
    const resume = argv.find((args) => args.includes("--session-id"));
    expect(resume).toBeDefined();
    // The resume carries the session id the fixture's one-shot emitted.
    expect(resume).toContain("sess-muse");
    expect(argv.some((args) => args.includes("--version"))).toBe(true);
    expect(argv.some((args) => args.includes("--help"))).toBe(true);
  });

  it("reports honest per-seam failures when the harness starts but streams garbage", async () => {
    const fx = makeFixture();
    process.env.REPOOS_CONTRACT_BROKEN = "1";
    const result = await runAdapterContract({ cli: "opencode", bin: fx.bin, mode: "fixture" });
    delete process.env.REPOOS_CONTRACT_BROKEN;

    expect(result.passed).toBe(false);
    const byId = new Map(result.capabilities.map((c) => [c.id, c]));
    // A harness whose one-shot streams garbage must fail every seam downstream
    // of that run — but independent seams that still work stay honest.
    expect(byId.get("headless-one-shot")?.ok).toBe(false);
    expect(byId.get("structured-events")?.ok).toBe(false);
    expect(byId.get("auto-permissions")?.ok).toBe(false);
    expect(byId.get("session-continuation")?.ok).toBe(false);
    expect(byId.get("version")?.ok).toBe(true);
    expect(byId.get("help")?.ok).toBe(true);
    expect(byId.get("model-discovery")?.ok).toBe(true);
    // The broken fixture exits on its own before SIGTERM lands, so cancellation
    // is honestly "not exercised" rather than a false pass (and must not stall
    // for the full waitForExit window).
    expect(byId.get("cancellation")?.ok).toBe(false);
    expect(byId.get("cancellation")?.detail).toMatch(/not exercised/i);
    expect(result.evidence).toBeNull();
  });

  it("degrades gracefully for a harness with no registered templates", async () => {
    // A synthetic cli name that has no contract templates; the framework must
    // say so rather than crash.
    const result = await runAdapterContract({ cli: "no-such-harness", mode: "fixture" });
    expect(result.passed).toBe(false);
    expect(result.capabilities[0].detail).toMatch(/no contract command templates/i);
  });

  it("degrades gracefully when the binary is missing", async () => {
    const result = await runAdapterContract({
      cli: "opencode",
      bin: join(tmpdir(), "definitely-not-an-opencode"),
      mode: "fixture",
    });
    expect(result.passed).toBe(false);
    expect(result.capabilities[0].detail).toMatch(/not found/);
  });

  it("never removes a caller-provided working directory", async () => {
    const fx = makeFixture();
    const workDir = mkdtempSync(join(tmpdir(), "repoos-contract-cwd-"));
    try {
      await runAdapterContract({
        cli: "opencode",
        bin: fx.bin,
        mode: "fixture",
        workDir,
      });
      expect(existsSync(workDir)).toBe(true);
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  });
});

interface ProbeModelCase {
  cli: string;
  pin: string | null;
  /** Leading args every run/resume/cancel invocation must start with on the default pin. */
  defaultPrefix: string[];
  override: string;
  /** Leading args on the explicit --model override. */
  overridePrefix: string[];
}

const PROBE_MODEL_CASES: ProbeModelCase[] = [
  {
    cli: "opencode",
    pin: DEFAULT_PROBE_MODELS.opencode,
    defaultPrefix: ["run", "--model", DEFAULT_PROBE_MODELS.opencode],
    override: "opencode-go/test-model",
    overridePrefix: ["run", "--model", "opencode-go/test-model"],
  },
  {
    cli: "claude code",
    pin: DEFAULT_PROBE_MODELS["claude code"],
    defaultPrefix: ["--model", DEFAULT_PROBE_MODELS["claude code"]],
    override: "claude-test-model",
    overridePrefix: ["--model", "claude-test-model"],
  },
  {
    cli: "qwen code",
    pin: DEFAULT_PROBE_MODELS["qwen code"],
    defaultPrefix: ["--model", DEFAULT_PROBE_MODELS["qwen code"]],
    override: "qwen-test-flash",
    overridePrefix: ["--model", "qwen-test-flash"],
  },
  {
    cli: "kiro",
    pin: DEFAULT_PROBE_MODELS.kiro,
    defaultPrefix: ["chat", "--model", DEFAULT_PROBE_MODELS.kiro],
    override: "claude-haiku-4.5",
    overridePrefix: ["chat", "--model", "claude-haiku-4.5"],
  },
  {
    cli: "codex",
    pin: DEFAULT_PROBE_MODELS.codex,
    defaultPrefix: ["--model", DEFAULT_PROBE_MODELS.codex],
    override: "gpt-5.6-luna",
    overridePrefix: ["--model", "gpt-5.6-luna"],
  },
  {
    cli: "cursor",
    pin: DEFAULT_PROBE_MODELS.cursor,
    defaultPrefix: ["--model", DEFAULT_PROBE_MODELS.cursor],
    override: "composer-test",
    overridePrefix: ["--model", "composer-test"],
  },
  {
    cli: "antigravity",
    pin: DEFAULT_PROBE_MODELS.antigravity,
    defaultPrefix: ["--model", DEFAULT_PROBE_MODELS.antigravity],
    override: "gemini-test-flash",
    overridePrefix: ["--model", "gemini-test-flash"],
  },
  {
    cli: "github copilot",
    pin: DEFAULT_PROBE_MODELS["github copilot"],
    // Legacy Auto efficiency alias maps to Auto · Balance (#1088).
    defaultPrefix: ["--model", "auto", "--auto-tier", "balance"],
    override: "gpt-6-luna",
    overridePrefix: ["--model", "gpt-6-luna", "--reasoning-effort", "low"],
  },
  {
    cli: "crush",
    // Crush model ids are provider-qualified per user config: no portable pin,
    // so the probe uses crush's configured default unless --model is passed.
    pin: null,
    defaultPrefix: ["run", "--quiet"],
    override: "provider/test-model",
    overridePrefix: ["run", "--model", "provider/test-model"],
  },
  {
    cli: "pi",
    pin: DEFAULT_PROBE_MODELS.pi,
    // provider/model splits into --provider and --model like agents.ts.
    defaultPrefix: ["--provider", "openrouter", "--model", "deepseek/deepseek-v4.1-flash"],
    override: "openrouter/openai/gpt-6-luna",
    overridePrefix: ["--provider", "openrouter", "--model", "openai/gpt-6-luna"],
  },
  {
    cli: "muse",
    pin: DEFAULT_PROBE_MODELS.muse,
    defaultPrefix: ["exec", "--model", DEFAULT_PROBE_MODELS.muse],
    override: "muse-spark-1.2",
    overridePrefix: ["exec", "--model", "muse-spark-1.2"],
  },
];

describe("probe model pins", () => {
  it("pins every known harness except crush (which has no portable model id)", () => {
    const pinned = Object.keys(DEFAULT_PROBE_MODELS).sort();
    const known = KNOWN_AGENTS.map((agent) => agent.cli)
      .filter((cli) => cli !== "crush")
      .sort();
    expect(pinned).toEqual(known);
  });

  it("resolves explicit, pinned, default and harness-default models", () => {
    expect(resolveProbeModel("claude code", "live", "explicit-model")).toBe("explicit-model");
    expect(resolveProbeModel("claude code", "fixture")).toBe(DEFAULT_PROBE_MODELS["claude code"]);
    expect(resolveProbeModel("claude code", "live", "default")).toBeNull();
    expect(resolveProbeModel("crush", "live")).toBeNull();
    expect(DEFAULT_PROBE_MODELS.crush).toBeUndefined();
  });

  it.each(PROBE_MODEL_CASES)(
    "$cli passes the pinned cheap model by default and honors --model",
    async ({ cli, pin, defaultPrefix, override, overridePrefix }) => {
      const fx = makeModelFixture(cli);
      process.env.REPOOS_CONTRACT_LOG = fx.log;
      try {
        const defaultResult = await runAdapterContract({ cli, bin: fx.bin, mode: "fixture" });
        expect(defaultResult.passed, JSON.stringify(defaultResult.capabilities)).toBe(true);
        expect(defaultResult.model).toBe(pin);
        const defaultRuns = runInvocations(fx);
        expect(defaultRuns.length).toBeGreaterThan(0);
        for (const args of defaultRuns) {
          expect(
            args.slice(0, defaultPrefix.length),
            `default ${cli} argv: ${args.join(" ")}`,
          ).toEqual(defaultPrefix);
          if (pin === null) expect(args).not.toContain("--model");
        }

        writeFileSync(fx.log, "");
        const overrideResult = await runAdapterContract({
          cli,
          bin: fx.bin,
          mode: "fixture",
          model: override,
        });
        expect(overrideResult.passed, JSON.stringify(overrideResult.capabilities)).toBe(true);
        expect(overrideResult.model).toBe(override);
        const overrideRuns = runInvocations(fx);
        expect(overrideRuns.length).toBeGreaterThan(0);
        for (const args of overrideRuns) {
          expect(
            args.slice(0, overridePrefix.length),
            `override ${cli} argv: ${args.join(" ")}`,
          ).toEqual(overridePrefix);
        }
      } finally {
        delete process.env.REPOOS_CONTRACT_LOG;
      }
    },
    20_000,
  );
});
