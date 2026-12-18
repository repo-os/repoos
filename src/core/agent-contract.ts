/**
 * Adapter contract suite for coding harnesses (#0466).
 *
 * A contract is a set of probes for the seams RepoOS actually depends on when
 * it drives a harness, not a full product test matrix: binary/version
 * detection, help/flag shape, model discovery, a controlled headless one-shot,
 * structured event parsing, permission/auto mode, session continuation, and
 * cancellation. Every probe runs against the installed (or a fake, in tests)
 * binary inside an isolated temporary directory.
 *
 * Modes:
 *   - fixture — every seam runs against a fake binary (deterministic, used by
 *     the test suite; no credentials or tokens involved).
 *   - live    — the same seams run against the real installed binary. The
 *     one-shot and resume probes may consume provider tokens, so callers MUST
 *     warn the user and gate on explicit opt-in (`repoos doctor --probe`
 *     does both); a probe never reads a project's task files or config.
 *
 * Start with OpenCode v2 (the only harness whose invocation shapes have been
 * verified against the adapter in `src/server/agents.ts`). Adding a harness is
 * a command-template entry plus fixture evidence, then certification — see
 * `docs/agent-compatibility.md`.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { copilotAutoTierModelArgs } from "./copilot-auto-tier.js";
import { copilotNamedModelArgs } from "./copilot-models.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  parseAgentVersion,
  type AgentCompatibilityContract,
  AGENT_COMPATIBILITY_MANIFEST,
} from "./agent-compatibility.js";
import { KNOWN_AGENTS, resolveAgentBinary, agentBinaryEnv } from "./detect.js";
import { sanitizeSpawnArgs } from "./spawn-args.js";

export type ContractCapabilityId =
  | "version"
  | "help"
  | "model-discovery"
  | "headless-one-shot"
  | "structured-events"
  | "auto-permissions"
  | "session-continuation"
  | "cancellation";

export interface ContractProbeResult {
  id: ContractCapabilityId;
  /** Human-readable seam name, aligned with the manifest's requiredCapabilities. */
  label: string;
  ok: boolean;
  detail: string;
}

export interface AdapterContractResult {
  cli: string;
  /** Binary the probe ran (resolved from PATH, or the fixture binary). */
  binary: string;
  mode: "fixture" | "live";
  /** Model the probe passed to run/resume, or null when the harness default is used. */
  model: string | null;
  passed: boolean;
  capabilities: ContractProbeResult[];
  durationMs: number;
  startedAt: string;
  /** Suggested manifest evidence when every seam passed. */
  evidence: string | null;
  /** Parsed semver triple from the version seam, or null when unparseable. */
  detectedVersion: [number, number, number] | null;
}

export interface AdapterContractOptions {
  cli: string;
  /** Explicit binary path (a fake binary in tests, or a real install). */
  bin?: string;
  /** live (default) runs real binary seams; fixture runs a fake binary. */
  mode?: "fixture" | "live";
  /** One-shot cwd; defaults to a fresh temp dir removed when done. */
  workDir?: string;
  /** Per-invocation ceiling; live one-shots can be slow. */
  timeoutMs?: number;
  /** Model passed to the one-shot and resume runs (`--model <id>`). Defaults to
   *  the harness's pinned cheap probe model; `"default"` asks for the harness's
   *  own configured default. Ignored where no `modelArgs` exists. */
  model?: string;
}

interface RunParseResult {
  sessionId: string | null;
  hasAnswer: boolean;
  recognized: number;
  total: number;
  detail: string;
}

interface ContractCommandTemplates {
  version: () => string[];
  help: () => string[];
  /** Returns args for model listing, or null when the CLI has no model-listing command. */
  models: () => string[] | null;
  run: (dir: string, prompt: string) => string[];
  /** Args that select a model, inserted at the front of run/resume argv. */
  modelArgs?: (model: string) => string[];
  /**
   * Insert `modelArgs` after the first argv token (the subcommand) instead of
   * at the front. Needed where a root-level option makes the CLI read the
   * subcommand as a prompt: `muse --model m exec …` runs the TUI with prompt
   * "exec"; `muse exec --model m …` is correct.
   */
  modelAfterSubcommand?: boolean;
  resume: (dir: string, sessionId: string, prompt: string) => string[];
  /** Parse run stdout to extract session id and confirm the harness answered. Defaults to opencode parser. */
  parseRun?: (stdout: string) => RunParseResult;
  /**
   * How this harness grants tool permission in a non-interactive run.
   * Default `"flag"`: one of the known auto flags must be present in the run
   * argv, and the seam fails when it is missing. `"mode"`: the harness
   * auto-approves by virtue of being non-interactive and accepts no flag (e.g.
   * crush) — the seam passes on a clean one-shot and says so.
   */
  autoPermissions?: "flag" | "mode";
  /**
   * Signal used to exercise the cancellation seam. Default `SIGTERM`; crush
   * needs `SIGINT` (SIGTERM orphans its tool subprocesses).
   */
  cancelSignal?: NodeJS.Signals;
  /**
   * Seams to auto-pass with a note rather than probe. Use for a CLI that
   * genuinely cannot satisfy a seam (e.g. kiro outputs no session ID during a
   * run, so session-continuation is captured post-run via the sessions list).
   */
  skipSeams?: Partial<Record<ContractCapabilityId, string>>;
}

/**
 * One-shot prompt safe for a contract probe: no task content, no project
 * reads, a single-word answer that proves the CLI round-trips. In live mode
 * this is the only thing that even touches a provider.
 */
const PROBE_PROMPT = "Reply with the single word OK.";
const CODEX_PROBE_PROMPT =
  "Run the shell command `printf REPOOS_CODEX_TOOL_PROBE` using your command execution tool, then reply with the single word OK.";

function codexToolSucceeded(stdout: string): boolean {
  return stdout.split("\n").some((line) => {
    try {
      const event = JSON.parse(line);
      const item = event.item;
      return (
        event.type === "item.completed" &&
        item?.type === "command_execution" &&
        item.exit_code === 0 &&
        typeof item.aggregated_output === "string" &&
        item.aggregated_output.includes("REPOOS_CODEX_TOOL_PROBE")
      );
    } catch {
      return false;
    }
  });
}

// ── per-harness run-output parsers ───────────────────────────────────────────

/**
 * Claude Code / Qwen Code / Cursor stream-json format.
 * System/init event carries `session_id`; result event carries text in `result`.
 */
function parseClaudeStyleRun(stdout: string): RunParseResult {
  const KNOWN = new Set(["system", "assistant", "user", "result", "tool_use", "tool_result"]);
  let sessionId: string | null = null;
  let hasAnswer = false;
  let recognized = 0;
  let total = 0;
  for (const line of stdout.split("\n")) {
    const t = line.trim();
    if (!t) continue;
    try {
      const ev = JSON.parse(t) as Record<string, unknown>;
      total++;
      if (typeof ev.session_id === "string" && ev.session_id) sessionId = ev.session_id;
      if (typeof ev.sessionId === "string" && ev.sessionId) sessionId = ev.sessionId;
      const type = typeof ev.type === "string" ? ev.type : "";
      if (KNOWN.has(type)) recognized++;
      if (type === "result" && typeof ev.result === "string" && /OK/i.test(ev.result)) {
        hasAnswer = true;
      }
      if (type === "assistant") {
        const msg = ev.message as Record<string, unknown> | undefined;
        const blocks = Array.isArray(msg?.content) ? (msg.content as unknown[]) : [];
        for (const b of blocks) {
          const block = b as Record<string, unknown>;
          if (block.type === "text" && typeof block.text === "string" && /OK/i.test(block.text)) {
            hasAnswer = true;
          }
        }
      }
    } catch {
      /* skip malformed lines */
    }
  }
  return {
    sessionId,
    hasAnswer,
    recognized,
    total,
    detail:
      total === 0
        ? "no JSON lines in output"
        : `${recognized}/${total} recognized events; answer found: ${hasAnswer}`,
  };
}

/**
 * Codex stream-json format (codex exec --json).
 * `thread.started` carries `thread_id`; `item.completed` carries `item.text`.
 */
function parseCodexRun(stdout: string): RunParseResult {
  let sessionId: string | null = null;
  let hasAnswer = false;
  let recognized = 0;
  let total = 0;
  for (const line of stdout.split("\n")) {
    const t = line.trim();
    if (!t) continue;
    try {
      const ev = JSON.parse(t) as Record<string, unknown>;
      total++;
      const type = typeof ev.type === "string" ? ev.type : "";
      if (typeof ev.thread_id === "string" && ev.thread_id) sessionId = ev.thread_id;
      if (typeof ev.session_id === "string" && ev.session_id) sessionId = ev.session_id;
      if (
        type === "thread.started" ||
        type === "item.updated" ||
        type === "item.completed" ||
        type === "turn.started" ||
        type === "turn.completed" ||
        type === "turn.failed" ||
        type === "error"
      ) {
        recognized++;
      }
      // `item.completed` is the primary answer event in codex exec --json.
      if (type === "item.completed" || type === "item.updated") {
        const item = ev.item as Record<string, unknown> | undefined;
        const text =
          typeof item?.text === "string" ? item.text : typeof ev.delta === "string" ? ev.delta : "";
        if (/OK/i.test(text)) hasAnswer = true;
      }
    } catch {
      /* skip */
    }
  }
  return {
    sessionId,
    hasAnswer,
    recognized,
    total,
    detail:
      total === 0
        ? "no JSON lines in output"
        : `${recognized}/${total} recognized events; answer found: ${hasAnswer}`,
  };
}

/**
 * Antigravity (agy) stream-json format.
 * `event: "init"` carries `init.conversation_id`; `event: "result"` carries `result.response`.
 */
function parseAgyRun(stdout: string): RunParseResult {
  let sessionId: string | null = null;
  let hasAnswer = false;
  let recognized = 0;
  let total = 0;
  for (const line of stdout.split("\n")) {
    const t = line.trim();
    if (!t) continue;
    try {
      const ev = JSON.parse(t) as Record<string, unknown>;
      total++;
      if (typeof ev.conversation_id === "string" && ev.conversation_id)
        sessionId = ev.conversation_id;
      const event = typeof ev.event === "string" ? ev.event : "";
      if (event === "init") {
        recognized++;
        const init = ev.init as Record<string, unknown> | undefined;
        if (typeof init?.conversation_id === "string" && init.conversation_id)
          sessionId = init.conversation_id;
      }
      if (event === "result") {
        recognized++;
        const res = ev.result as Record<string, unknown> | undefined;
        if (typeof res?.conversation_id === "string" && res.conversation_id)
          sessionId = res.conversation_id;
        if (
          res?.status === "SUCCESS" &&
          typeof res.response === "string" &&
          /OK/i.test(res.response)
        ) {
          hasAnswer = true;
        }
      }
      // One-shot --output-format json (envelope directly in root)
      if (ev.status === "SUCCESS" && typeof ev.response === "string" && /OK/i.test(ev.response)) {
        hasAnswer = true;
        recognized++;
      }
    } catch {
      /* skip */
    }
  }
  return {
    sessionId,
    hasAnswer,
    recognized,
    total,
    detail:
      total === 0
        ? "no JSON lines in output"
        : `${recognized}/${total} recognized events; answer found: ${hasAnswer}`,
  };
}

/**
 * Kiro raw-text mode (chat --no-interactive --trust-all-tools).
 * Kiro prints the answer as plain text, not JSON events.
 * Session ID is not available during the run; captured separately afterwards.
 */
function parseKiroRun(stdout: string): RunParseResult {
  const trimmed = stdout.trim();
  const hasAnswer = /OK/i.test(trimmed);
  return {
    sessionId: null,
    hasAnswer,
    recognized: trimmed ? 1 : 0,
    total: 1,
    detail: trimmed
      ? `kiro printed plain text (${trimmed.length} chars); answer found: ${hasAnswer}`
      : "kiro produced no output",
  };
}

/**
 * opencode v1 (1.x) — legacy flag shapes.
 * --dir <path> sets the working directory; --print <prompt> is the message.
 */
const OPENCODE_V1_CONTRACT: ContractCommandTemplates = {
  version: () => ["--version"],
  help: () => ["--help"],
  models: () => ["models"],
  modelArgs: (model) => (model && model !== "default" ? ["--model", model] : []),
  modelAfterSubcommand: true,
  run: (dir, prompt) => ["run", "--format", "json", "--dir", dir, "--auto", prompt],
  resume: (dir, sessionId, prompt) => [
    "run",
    "--format",
    "json",
    "--session",
    sessionId,
    "--dir",
    dir,
    "--auto",
    prompt,
  ],
};

/**
 * opencode v2 (2.x) — redesigned CLI. `run` is a subcommand, --dir is gone
 * (cwd is used instead), and --standalone spins a private server so no
 * background daemon is required during a probe.
 */
const OPENCODE_V2_CONTRACT: ContractCommandTemplates = {
  version: () => ["--version"],
  help: () => ["--help"],
  // models starts a transient server on its own; --standalone suppresses output.
  models: () => ["models"],
  modelArgs: (model) => (model && model !== "default" ? ["--model", model] : []),
  modelAfterSubcommand: true,
  run: (_dir, prompt) => ["run", "--format", "json", "--standalone", "--auto", prompt],
  resume: (_dir, sessionId, prompt) => [
    "run",
    "--format",
    "json",
    "--standalone",
    "--session",
    sessionId,
    "--auto",
    prompt,
  ],
};

/**
 * Select opencode contract templates based on the installed major version.
 * Falls back to v2 for unknown/unparseable versions (newer is the safer guess).
 */
function opencodeContract(binary: string): ContractCommandTemplates {
  try {
    const result = spawnSync(binary, ["--version"], {
      encoding: "utf8",
      timeout: 5000,
      env: agentBinaryEnv(binary, process.env),
    });
    const ver = parseAgentVersion(result.stdout ?? "");
    if (ver && ver[0] < 2) return OPENCODE_V1_CONTRACT;
  } catch {
    /* fall through */
  }
  return OPENCODE_V2_CONTRACT;
}

/** Claude Code (2.x) — `-p` print mode, stream-json events, `--dangerously-skip-permissions`. */
const CLAUDE_CODE_CONTRACT: ContractCommandTemplates = {
  version: () => ["--version"],
  help: () => ["--help"],
  // No standalone `models` subcommand — model listing is via the UI/config.
  models: () => null,
  modelArgs: (model) => (model && model !== "default" ? ["--model", model] : []),
  run: (_dir, prompt) => [
    "-p",
    prompt,
    "--output-format",
    "stream-json",
    "--verbose",
    "--dangerously-skip-permissions",
  ],
  resume: (_dir, sessionId, prompt) => [
    "-p",
    prompt,
    "--resume",
    sessionId,
    "--output-format",
    "stream-json",
    "--verbose",
    "--dangerously-skip-permissions",
  ],
  parseRun: parseClaudeStyleRun,
};

/**
 * Qwen Code — Claude-compatible interface.
 * `--yolo` is required in headless mode (same blast radius as --dangerously-skip-permissions).
 */
const QWEN_CODE_CONTRACT: ContractCommandTemplates = {
  version: () => ["--version"],
  help: () => ["--help"],
  models: () => null,
  // `-p` consumes the next argv token as the prompt, so keep --model before it
  // rather than using modelAfterSubcommand.
  modelArgs: (model) => (model && model !== "default" ? ["--model", model] : []),
  run: (_dir, prompt) => ["-p", prompt, "--output-format", "stream-json", "--yolo"],
  resume: (_dir, sessionId, prompt) => [
    "--resume",
    sessionId,
    "-p",
    prompt,
    "--output-format",
    "stream-json",
    "--yolo",
  ],
  parseRun: parseClaudeStyleRun,
};

/** Codex (OpenAI) — `exec` subcommand with `--json` structured output. */
const CODEX_CONTRACT: ContractCommandTemplates = {
  version: () => ["--version"],
  help: () => ["--help"],
  models: () => null,
  modelArgs: (model) => (model && model !== "default" ? ["--model", model] : []),
  run: (_dir, prompt) => ["exec", prompt, "--json", "--dangerously-bypass-approvals-and-sandbox"],
  // --approve-for-me must come before the `resume` subcommand (exec-level flag).
  resume: (_dir, sessionId, prompt) => [
    "exec",
    "--approve-for-me",
    "resume",
    sessionId,
    prompt,
    "--json",
  ],
  parseRun: parseCodexRun,
};

/** Cursor Agent — same claude-style stream-json, `--force` bypasses approval prompts. */
const CURSOR_CONTRACT: ContractCommandTemplates = {
  version: () => ["--version"],
  help: () => ["--help"],
  models: () => ["models"],
  modelArgs: (model) => (model && model !== "default" ? ["--model", model] : []),
  run: (_dir, prompt) => ["-p", prompt, "--output-format", "stream-json", "-f"],
  resume: (_dir, sessionId, prompt) => [
    "-p",
    prompt,
    "--resume",
    sessionId,
    "--output-format",
    "stream-json",
    "-f",
  ],
  parseRun: parseClaudeStyleRun,
};

/**
 * Kiro CLI — headless via `chat --no-interactive --trust-all-tools`.
 * Outputs plain text (no JSON events); session ID captured post-run via session list —
 * not available during the run, so session-continuation is skipped in the probe.
 */
const KIRO_CONTRACT: ContractCommandTemplates = {
  version: () => ["--version"],
  help: () => ["chat", "--help"],
  models: () => ["chat", "--list-models"],
  // --model is a `chat` subcommand flag in the Kiro driver; root-level placement
  // would make it read `chat` as a prompt.
  modelArgs: (model) => (model && model !== "default" ? ["--model", model] : []),
  modelAfterSubcommand: true,
  run: (_dir, prompt) => ["chat", "--no-interactive", "--trust-all-tools", prompt],
  resume: (_dir, sessionId, prompt) => [
    "chat",
    "--no-interactive",
    "--trust-all-tools",
    "--resume-id",
    sessionId,
    prompt,
  ],
  parseRun: parseKiroRun,
  skipSeams: {
    "session-continuation":
      "kiro does not emit a session id during a run; it is retrieved post-run via `kiro-cli chat --list-sessions --format json`",
    "structured-events":
      "kiro outputs plain text (not JSON events) in its default headless mode; ACP stream-json is available but not used by the RepoOS driver",
  },
};

/**
 * Crush raw-text mode (`crush run --quiet`). There is no machine-readable mode
 * (`--json` / `--format json` are unknown flags), so stdout carries assistant
 * text only — no session id, tool events, or usage. The session id is captured
 * post-run from `crush session list --json`, so session-continuation and
 * structured-events are skipped, exactly as for kiro.
 *
 * Non-interactive `run` sessions auto-approve every permission request with no
 * flag (`InitCoderAgentNonInteractive` calls `AutoApproveSession`), so the
 * auto-permissions seam is satisfied by the mode itself — `autoPermissions:
 * "mode"` records that honestly instead of inventing a flag the CLI rejects.
 * Cancellation must use SIGINT: SIGTERM has no handler and orphans the run's
 * tool subprocesses (SIGINT reaps them).
 */
function parseCrushRun(stdout: string): RunParseResult {
  const trimmed = stdout.trim();
  const hasAnswer = /OK/i.test(trimmed);
  return {
    sessionId: null,
    hasAnswer,
    recognized: trimmed ? 1 : 0,
    total: 1,
    detail: trimmed
      ? `crush printed plain text (${trimmed.length} chars); answer found: ${hasAnswer}`
      : "crush produced no output",
  };
}

const CRUSH_CONTRACT: ContractCommandTemplates = {
  version: () => ["--version"],
  help: () => ["--help"],
  models: () => ["models"],
  // `crush run --model <model-or-provider/model>`; the flag belongs after `run`.
  modelArgs: (model) => (model && model !== "default" ? ["--model", model] : []),
  modelAfterSubcommand: true,
  run: (_dir, prompt) => ["run", "--quiet", prompt],
  resume: (_dir, sessionId, prompt) => ["run", "--quiet", "--session", sessionId, prompt],
  parseRun: parseCrushRun,
  autoPermissions: "mode",
  // SIGTERM kills crush instantly but leaves its tool children reparented to
  // PID 1; SIGINT cancels gracefully and reaps them. See docs/agent-compatibility.md.
  cancelSignal: "SIGINT",
  skipSeams: {
    "session-continuation":
      "crush does not print a session id during a run; it is retrieved post-run via `crush session list --json`",
    "structured-events":
      "crush has no machine-readable stream (`run --json` and `run --format json` are unknown flags); stdout carries plain assistant text only",
  },
};

/**
 * pi (`pi --mode json`) event stream. The first record is a `session` header
 * carrying `id`; assistant text arrives at `message_end` (and incrementally as
 * `text_delta` inside `message_update`).
 */
function parsePiRun(stdout: string): RunParseResult {
  const KNOWN = new Set([
    "session",
    "agent_start",
    "agent_end",
    "agent_settled",
    "turn_start",
    "turn_end",
    "message_start",
    "message_update",
    "message_end",
    "tool_execution_start",
    "tool_execution_update",
    "tool_execution_end",
    "queue_update",
    "session_info_changed",
    "thinking_level_changed",
    "compaction_start",
    "compaction_end",
  ]);
  let sessionId: string | null = null;
  let hasAnswer = false;
  let recognized = 0;
  let total = 0;
  let assistantError = "";
  const contentText = (content: unknown): string => {
    if (typeof content === "string") return content;
    if (!Array.isArray(content)) return "";
    const parts: string[] = [];
    for (const block of content) {
      if (block && typeof block === "object") {
        const b = block as Record<string, unknown>;
        if (typeof b.text === "string") parts.push(b.text);
      }
    }
    return parts.join("\n");
  };
  for (const line of stdout.split("\n")) {
    const t = line.trim();
    if (!t) continue;
    try {
      const ev = JSON.parse(t) as Record<string, unknown>;
      total++;
      const type = typeof ev.type === "string" ? ev.type : "";
      if (KNOWN.has(type)) recognized++;
      if (type === "session" && typeof ev.id === "string" && ev.id) sessionId = ev.id;
      if (type === "message_update") {
        const inner = ev.assistantMessageEvent as Record<string, unknown> | undefined;
        if (typeof inner?.delta === "string" && /OK/i.test(inner.delta)) hasAnswer = true;
      }
      if (type === "message_end") {
        const msg = ev.message as Record<string, unknown> | undefined;
        if (msg?.role === "assistant" && /OK/i.test(contentText(msg.content))) hasAnswer = true;
        // A failed provider call still ends the run cleanly (exit 0); the reason
        // lives on the assistant message, so surface it instead of "no answer".
        if (msg?.role === "assistant" && typeof msg.errorMessage === "string" && msg.errorMessage)
          assistantError = msg.errorMessage;
      }
    } catch {
      /* skip malformed lines */
    }
  }
  return {
    sessionId,
    hasAnswer,
    recognized,
    total,
    detail:
      total === 0
        ? "no JSON lines in output"
        : `${recognized}/${total} recognized events; answer found: ${hasAnswer}${assistantError ? `; model error: ${assistantError.slice(0, 200)}` : ""}`,
  };
}

/**
 * pi (`pi --mode json`) — documented JSONL stream, `--session` resume, and no
 * approval prompts in a non-interactive run. Auto-approval is a property of
 * the mode, not a flag (`autoPermissions: "mode"`).
 */
const PI_CONTRACT: ContractCommandTemplates = {
  version: () => ["--version"],
  help: () => ["--help"],
  models: () => ["--list-models"],
  run: (_dir, prompt) => ["--mode", "json", prompt],
  // `provider/model` splits like `modelArgs()` in agents.ts; a bare id passes through.
  modelArgs: (model) => {
    if (!model || model === "default") return [];
    const slash = model.indexOf("/");
    return slash > 0 && slash < model.length - 1
      ? ["--provider", model.slice(0, slash), "--model", model.slice(slash + 1)]
      : ["--model", model];
  },
  resume: (_dir, sessionId, prompt) => ["--mode", "json", "--session", sessionId, prompt],
  parseRun: parsePiRun,
  autoPermissions: "mode",
};

/**
 * GitHub Copilot CLI — `--output-format json` JSONL, session id on `event.sessionId`.
 * `--no-ask-user` suppresses approval prompts; `--yolo` for headless runs.
 */
function parseCopilotRun(stdout: string): RunParseResult {
  const KNOWN = new Set([
    "assistant.message_start",
    "assistant.message",
    "assistant.message_delta",
    "tool.execution_start",
    "tool.execution_complete",
    "session.completed",
    "session.mcp_server_status_changed",
    "session.mcp_servers_loaded",
  ]);
  let sessionId: string | null = null;
  let hasAnswer = false;
  let recognized = 0;
  let total = 0;
  for (const line of stdout.split("\n")) {
    const t = line.trim();
    if (!t) continue;
    try {
      const ev = JSON.parse(t) as Record<string, unknown>;
      total++;
      if (typeof ev.sessionId === "string" && ev.sessionId) sessionId = ev.sessionId;
      const type = typeof ev.type === "string" ? ev.type : "";
      if (KNOWN.has(type)) recognized++;
      if (type === "assistant.message") {
        const data = ev.data as Record<string, unknown> | undefined;
        const content = typeof data?.content === "string" ? data.content : "";
        if (/OK/i.test(content)) hasAnswer = true;
      }
    } catch {
      /* skip */
    }
  }
  return {
    sessionId,
    hasAnswer,
    recognized,
    total,
    detail:
      total === 0
        ? "no JSON lines in output"
        : `${recognized}/${total} recognized events; answer found: ${hasAnswer}`,
  };
}

const COPILOT_CONTRACT: ContractCommandTemplates = {
  version: () => ["version"],
  help: () => ["--help"],
  models: () => null,
  // `copilot-auto-efficiency` is a persisted alias; GitHub retired the efficiency tier (#1088).
  modelArgs: (model) => {
    const auto = copilotAutoTierModelArgs(model);
    if (auto.length) return auto;
    return copilotNamedModelArgs(model);
  },
  run: (_dir, prompt) => [
    "-p",
    prompt,
    "--output-format",
    "json",
    "--no-ask-user",
    "--no-auto-update",
    "--sync-session=off",
    "--yolo",
  ],
  resume: (_dir, sessionId, prompt) => [
    "-p",
    prompt,
    `--resume=${sessionId}`,
    "--output-format",
    "json",
    "--no-ask-user",
    "--no-auto-update",
    "--sync-session=off",
    "--yolo",
  ],
  parseRun: parseCopilotRun,
};

/** Antigravity (agy) — Gemini-backed CLI, stream-json event format. */
const ANTIGRAVITY_CONTRACT: ContractCommandTemplates = {
  version: () => ["--version"],
  help: () => ["--help"],
  models: () => ["models"],
  modelArgs: (model) => ["--model", model],
  run: (_dir, prompt) => [
    "-p",
    prompt,
    "--output-format",
    "stream-json",
    "--dangerously-skip-permissions",
  ],
  resume: (_dir, sessionId, prompt) => [
    "--conversation",
    sessionId,
    "-p",
    prompt,
    "--output-format",
    "stream-json",
    "--dangerously-skip-permissions",
  ],
  parseRun: parseAgyRun,
};

/**
 * Muse Code (Meta) — `muse exec --json` streams one MSP-envelope JSON object
 * per line (`{ stream: { kind, id }, payload_type, payload }`). The session id
 * is the `stream.id` of `kind: "session"` records (the `--session-id` value
 * when one was passed); the answer arrives incrementally as
 * `run.output.delta` text and whole in the terminal `run.terminal.completed`
 * record; per-turn tokens arrive in `run.usage` (`payload.models[]`).
 * `--session-id` accepts only UUIDs (anything else exits 2), so RepoOS mints
 * the id client-side. Verified live against muse 1.4.14 on 2026-11-05 — see
 * docs/agent-compatibility.md.
 */
function parseMuseRun(stdout: string): RunParseResult {
  const KNOWN = new Set([
    "runtime.command.accepted",
    "session.run.linked",
    "run.model.configured",
    "session.workspace_branch.observed",
    "turn.input.user",
    "run.lifecycle.started",
    "task.stream.linked",
    "task.lifecycle.proposed",
    "task.lifecycle.accepted",
    "task.lifecycle.scheduled",
    "task.lifecycle.side_effect_intent",
    "task.lifecycle.started",
    "task.lifecycle.status",
    "task.lifecycle.output",
    "task.lifecycle.completed",
    "task.lifecycle.cancelled",
    "run.output.delta",
    "tool.result",
    "run.usage",
    "run.terminal.completed",
  ]);
  let sessionId: string | null = null;
  let hasAnswer = false;
  let recognized = 0;
  let total = 0;
  for (const line of stdout.split("\n")) {
    const t = line.trim();
    if (!t) continue;
    try {
      const ev = JSON.parse(t) as Record<string, unknown>;
      total++;
      const payloadType = typeof ev.payload_type === "string" ? ev.payload_type : "";
      if (KNOWN.has(payloadType)) recognized++;
      const stream = ev.stream as Record<string, unknown> | undefined;
      if (stream && stream.kind === "session" && typeof stream.id === "string" && stream.id) {
        sessionId = stream.id;
      }
      const payload = ev.payload as Record<string, unknown> | undefined;
      if (payloadType === "run.output.delta") {
        if (typeof payload?.text === "string" && /OK/i.test(payload.text)) hasAnswer = true;
      }
      if (payloadType === "run.terminal.completed") {
        if (
          payload &&
          typeof payload.text === "string" &&
          (payload.terminal === "completed" || !payload.terminal) &&
          /OK/i.test(payload.text)
        ) {
          hasAnswer = true;
        }
      }
    } catch {
      /* skip malformed lines */
    }
  }
  return {
    sessionId,
    hasAnswer,
    recognized,
    total,
    detail:
      total === 0
        ? "no JSON lines in output"
        : `${recognized}/${total} recognized events; answer found: ${hasAnswer}`,
  };
}

/**
 * Cap on muse model steps per RepoOS turn. muse forgets options between
 * processes, so the driver resends this on every invocation (fresh and
 * resume). Generous enough for a real engineer turn; revisit at certification.
 */
export const MUSE_MAX_MODEL_STEPS = 50;
/**
 * Per-turn step cap for MANAGED ENGINEER turns. 50 is right for probes and
 * advisory turns but far too small for real work: a live #1041 turn used
 * exactly 50 model calls and stopped mid-feature (2026-11-06), which RepoOS
 * read as "ended without a handoff". Muse is the only driver with a step cap.
 */
export const MUSE_ENGINEER_MAX_MODEL_STEPS = 200;

/** Muse Code (Meta) — headless `exec --json`, UUID session resume. */
const MUSE_CONTRACT: ContractCommandTemplates = {
  version: () => ["--version"],
  help: () => ["--help"],
  // No model-listing subcommand exists (`muse models` is unknown); per-model
  // validation is `muse model-profile show <model>`, so discovery passes with
  // the claude-style note and the driver pins a fixed default list.
  models: () => null,
  modelArgs: (model) => (model && model !== "default" ? ["--model", model] : []),
  // `muse --model m exec` treats "exec" as a prompt (live probe, 2026-11-05).
  modelAfterSubcommand: true,
  run: (_dir, prompt) => [
    "exec",
    "--json",
    "--trust-workspace",
    "--approval-mode",
    "never",
    "--max-model-steps",
    String(MUSE_MAX_MODEL_STEPS),
    prompt,
  ],
  resume: (_dir, sessionId, prompt) => [
    "exec",
    "--json",
    "--trust-workspace",
    "--approval-mode",
    "never",
    "--max-model-steps",
    String(MUSE_MAX_MODEL_STEPS),
    "--session-id",
    sessionId,
    prompt,
  ],
  parseRun: parseMuseRun,
};

/** Templates keyed by canonical cli id; `--format json` parsers live here too. */
const CONTRACT_TEMPLATES: Record<string, (binary: string) => ContractCommandTemplates> = {
  opencode: opencodeContract,
  "claude code": () => CLAUDE_CODE_CONTRACT,
  "qwen code": () => QWEN_CODE_CONTRACT,
  codex: () => CODEX_CONTRACT,
  cursor: () => CURSOR_CONTRACT,
  kiro: () => KIRO_CONTRACT,
  antigravity: () => ANTIGRAVITY_CONTRACT,
  "github copilot": () => COPILOT_CONTRACT,
  crush: () => CRUSH_CONTRACT,
  pi: () => PI_CONTRACT,
  muse: () => MUSE_CONTRACT,
};

/**
 * Cheap model each harness is pinned to for probes, so certifying all of them
 * doesn't run flagship models for "Reply with the single word OK." Every
 * harness with a model flag has a pin except crush: crush's model ids are
 * provider-qualified per user configuration, so it runs on its configured
 * default unless `--model <id>` is passed. `--model <id>` overrides any pin;
 * `--model default` asks for the harness default instead of the pin.
 */
export const DEFAULT_PROBE_MODELS: Record<string, string> = {
  opencode: "deepinfra/deepseek-ai/DeepSeek-V4-Flash-0731",
  "claude code": "claude-haiku-4-5-20251001",
  // Qwen Code's smallest current Flash tier (present in qwen-code 0.24.x).
  "qwen code": "qwen3.8-flash",
  // Kiro's portable auto selector avoids pinning an account-specific model id.
  kiro: "auto",
  codex: "gpt-5.6-luna",
  // Cursor's fast in-house Composer tier rather than a flagship model.
  cursor: "composer-2.5",
  antigravity: "gemini-3.8-flash-low",
  // Auto efficiency tier alias; maps to --model auto --auto-tier balance since
  // GitHub retired the efficiency tier (#1088).
  "github copilot": "copilot-auto-efficiency",
  pi: "openrouter/deepseek/deepseek-v4.1-flash",
  muse: "muse-spark-1.3",
};

/** Probe argv with model flags placed where the harness accepts them (see `modelAfterSubcommand`). */
export function withProbeModelArgs(
  templates: Pick<ContractCommandTemplates, "modelAfterSubcommand">,
  modelArgs: string[],
  argv: string[],
): string[] {
  if (modelArgs.length === 0) return argv;
  if (templates.modelAfterSubcommand && argv.length > 0) {
    return [argv[0], ...modelArgs, ...argv.slice(1)];
  }
  return [...modelArgs, ...argv];
}

/**
 * The model a probe of `cli` runs on: explicit `--model`, else the cheap pin,
 * else the harness default (null). Both fixture and live modes resolve the
 * same pin, so fixture tests prove the argument shapes live probes use.
 */
export function resolveProbeModel(
  cli: string,
  mode: "fixture" | "live",
  explicit?: string | null,
): string | null {
  void mode;
  if (explicit === "default") return null;
  if (explicit) return explicit;
  return DEFAULT_PROBE_MODELS[cli] ?? null;
}

const DEFAULT_TIMEOUT_MS: Record<"fixture" | "live", number> = {
  fixture: 15_000,
  live: 120_000,
};

/** Event `type`s opencode emits in `--format json` mode (see `agents.ts`). */
const KNOWN_EVENT_TYPES = new Set([
  "step_start",
  "text",
  "tool_use",
  "step_finish",
  "error",
  "session.id",
  "session_id",
]);

// ── process helpers ─────────────────────────────────────────────────────────

interface Capture {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

function spawnCapture(
  binary: string,
  args: string[],
  opts: { timeoutMs: number; cwd: string },
): Promise<Capture> {
  return new Promise((resolve) => {
    const needsShell = process.platform === "win32" && /\.(cmd|bat)$/i.test(binary);
    let proc;
    try {
      proc = spawn(binary, sanitizeSpawnArgs(args).args, {
        env: agentBinaryEnv(binary, process.env),
        cwd: opts.cwd,
        stdio: ["ignore", "pipe", "pipe"],
        shell: needsShell,
      });
    } catch (e) {
      resolve({
        code: null,
        signal: null,
        stdout: "",
        stderr: String(e),
        timedOut: false,
      });
      return;
    }
    let stdout = "";
    let stderr = "";
    let settled = false;
    const done = (v: Capture): void => {
      if (settled) return;
      settled = true;
      resolve(v);
    };
    proc.stdout?.on("data", (d: Buffer) => {
      stdout += d.toString();
    });
    proc.stderr?.on("data", (d: Buffer) => {
      stderr += d.toString();
    });
    const timer = setTimeout(() => {
      try {
        proc.kill("SIGKILL");
      } catch {
        /* already gone */
      }
      done({ code: null, signal: null, stdout, stderr, timedOut: true });
    }, opts.timeoutMs);
    proc.on("error", (e: Error) => {
      clearTimeout(timer);
      done({ code: null, signal: null, stdout, stderr: stderr || e.message, timedOut: false });
    });
    proc.on("close", (code, signal) => {
      clearTimeout(timer);
      done({ code, signal, stdout, stderr, timedOut: false });
    });
  });
}

function waitForExit(proc: ReturnType<typeof spawn>, timeoutMs: number): Promise<Capture> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    const done = (v: Capture): void => {
      if (settled) return;
      settled = true;
      resolve(v);
    };
    const timer = setTimeout(() => {
      try {
        proc.kill("SIGKILL");
      } catch {
        /* already gone */
      }
      done({ code: null, signal: null, stdout, stderr, timedOut: true });
    }, timeoutMs);
    proc.stdout?.on("data", (d: Buffer) => {
      stdout += d.toString();
    });
    proc.stderr?.on("data", (d: Buffer) => {
      stderr += d.toString();
    });
    proc.on("error", (e: Error) => {
      clearTimeout(timer);
      done({ code: null, signal: null, stdout, stderr: stderr || e.message, timedOut: false });
    });
    proc.on("close", (code, signal) => {
      clearTimeout(timer);
      done({ code, signal, stdout, stderr, timedOut: false });
    });
    // A process that already exited (e.g. it errored out on its own before
    // SIGTERM was delivered) will never emit another `close`. The listeners are
    // attached above first, so resolving from the recorded state here cannot
    // race a not-yet-delivered event; without this, the probe would stall for
    // the full timeout on every run that exits early.
    if (proc.exitCode !== null || proc.signalCode !== null) {
      clearTimeout(timer);
      done({
        code: proc.exitCode,
        signal: proc.signalCode,
        stdout,
        stderr,
        timedOut: false,
      });
    }
  });
}

type ChildProcess = ReturnType<typeof spawn>;

/** True when the child has already finished (sync or async exit). */
function childHasExited(proc: ChildProcess): boolean {
  return proc.exitCode !== null || proc.signalCode !== null;
}

/**
 * Wait until a cancellation probe child prints output, exits, or hits a
 * startup budget. A fixed sleep alone races Node/Bun cold-start on slower
 * hosts: the harness can still be booting at 300ms yet exit on its own before
 * SIGTERM on a faster one (#0840).
 */
async function waitForHarnessCancelReady(proc: ChildProcess, budgetMs: number): Promise<void> {
  if (childHasExited(proc)) return;
  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      proc.stdout?.off("data", onData);
      proc.stderr?.off("data", onData);
      proc.off("exit", onExit);
      resolve();
    };
    const onData = (): void => finish();
    const onExit = (): void => finish();
    const timer = setTimeout(finish, budgetMs);
    proc.stdout?.on("data", onData);
    proc.stderr?.on("data", onData);
    proc.once("exit", onExit);
  });
}

// ── opencode event-stream helpers ───────────────────────────────────────────

interface ParsedEvent {
  type?: string;
  sessionID?: string;
  sessionId?: string;
  part?: { text?: string };
}

/** Parse opencode `--format json` lines into plain objects (never throws). */
function parseEventStream(stdout: string): ParsedEvent[] {
  const events: ParsedEvent[] = [];
  for (const line of stdout.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as ParsedEvent;
      events.push(parsed);
    } catch {
      /* non-JSON lines are treated as malformed for contract purposes */
    }
  }
  return events;
}

/** Validate a `--format json` stream: JSON lines, known event type / session id. */
function validateEventStream(stdout: string): { ok: boolean; count: number; detail: string } {
  const events = parseEventStream(stdout);
  if (events.length === 0) {
    return { ok: false, count: 0, detail: "no JSON events parsed from the stream" };
  }
  const recognized = events.filter(
    (e) => (e.type && KNOWN_EVENT_TYPES.has(e.type)) || !!e.sessionID || !!e.sessionId,
  );
  if (recognized.length === 0) {
    return {
      ok: false,
      count: events.length,
      detail: `${events.length} JSON line(s) but none with a known event type or session id`,
    };
  }
  return {
    ok: true,
    count: recognized.length,
    detail: `${recognized.length}/${events.length} events were recognized opencode shapes`,
  };
}

/** First session id seen in a `--format json` stream. */
function extractSessionId(stdout: string): string | null {
  for (const event of parseEventStream(stdout)) {
    const sessionId = event.sessionID ?? event.sessionId;
    if (typeof sessionId === "string" && sessionId) return sessionId;
  }
  return null;
}

// ── contract runner ─────────────────────────────────────────────────────────

function binaryForCli(cli: string): string | null {
  return KNOWN_AGENTS.find((agent) => agent.cli === cli)?.binary ?? null;
}

function contractFrom(db: { contracts: AgentCompatibilityContract[] }, cli: string) {
  return db.contracts.find((entry) => entry.cli === cli) ?? null;
}

export async function runAdapterContract(
  opts: AdapterContractOptions,
): Promise<AdapterContractResult> {
  const cli = opts.cli;
  const mode = opts.mode ?? "live";
  const startedAt = new Date().toISOString();
  const t0 = Date.now();
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS[mode];
  const probeModel = resolveProbeModel(cli, mode, opts.model);

  const fail = (reason: string): AdapterContractResult => ({
    cli,
    binary: opts.bin ?? "",
    mode,
    model: probeModel,
    passed: false,
    capabilities: [{ id: "version", label: "Adapter availability", ok: false, detail: reason }],
    durationMs: Date.now() - t0,
    startedAt,
    evidence: null,
    detectedVersion: null,
  });

  const templateFactory = CONTRACT_TEMPLATES[cli];
  if (!templateFactory) {
    return fail(
      `No contract command templates are registered for cli "${cli}" yet; the framework is opencode-first (#0466).`,
    );
  }
  const binary =
    opts.bin ??
    (binaryForCli(cli) ? resolveAgentBinary(binaryForCli(cli)!, process.env, opts.workDir) : null);
  if (!binary || !existsSync(binary)) {
    return fail(
      `Binary for "${cli}" was not found on PATH (looked for ${binaryForCli(cli) ?? "the configured binary"}). Install the harness first.`,
    );
  }

  // Resolve templates now that the binary path is known (factory may probe --version).
  const templates = templateFactory(binary);

  let workDir = opts.workDir;
  let ownDir = false;
  if (!workDir) {
    workDir = mkdtempSync(join(tmpdir(), "repoos-contract-"));
    ownDir = true;
  }
  if (mode === "live") {
    // An isolated git repo makes the one-shot behave like a real (but tiny and
    // throwaway) worktree. Exists already → leave it; never init inside the
    // caller's project.
    try {
      await spawnCapture("git", ["init", "-q"], { timeoutMs, cwd: workDir });
    } catch {
      /* a git-less temp dir is still an acceptable isolated fixture */
    }
  }

  const capabilities: ContractProbeResult[] = [];
  let parsedVersion: [number, number, number] | null = null;
  try {
    const probe = (id: ContractCapabilityId, label: string, ok: boolean, detail: string): void => {
      capabilities.push({ id, label, ok, detail });
    };

    // ── version ─────────────────────────────────────────────────────────
    const versionCap = await spawnCapture(binary, templates.version(), {
      timeoutMs,
      cwd: workDir,
    });
    parsedVersion = parseAgentVersion(versionCap.stdout);
    probe(
      "version",
      "Version detection",
      !!parsedVersion,
      parsedVersion
        ? `parsed ${parsedVersion.join(".")} (${versionCap.stdout.trim().split("\n")[0]})`
        : `unparseable --version output: ${versionCap.stdout.trim().slice(0, 120) || versionCap.stderr.trim().slice(0, 120) || "no output"}`,
    );

    // ── help ────────────────────────────────────────────────────────────
    const helpCap = await spawnCapture(binary, templates.help(), { timeoutMs, cwd: workDir });
    // Some CLIs (agy) write help to stderr rather than stdout.
    const helpOut = helpCap.stdout.trim() || helpCap.stderr.trim();
    const helpOk =
      (helpCap.code === 0 || helpCap.code === 2) &&
      helpOut.length > 0 &&
      /\b(run|usage|options|command)\b/i.test(helpOut);
    probe(
      "help",
      "Help / flag shape",
      helpOk,
      helpOk
        ? `--help printed ${helpOut.split("\n").length} line(s)`
        : `--help didn't produce expected usage text${helpOut ? `: ${helpOut.split("\n")[0]}` : ""}`,
    );

    // ── model discovery ─────────────────────────────────────────────────
    const modelsArgs = templates.models();
    if (modelsArgs === null) {
      probe(
        "model-discovery",
        "Model discovery",
        true,
        "harness has no standalone model-listing command; model selection is via config/UI",
      );
    } else {
      const modelsCap = await spawnCapture(binary, modelsArgs, { timeoutMs, cwd: workDir });
      const modelLines = modelsCap.stdout.split("\n").filter((l) => l.trim());
      // Exit 0 with no output is acceptable (opencode v2 without a live server).
      const modelsOk = modelsCap.code === 0;
      probe(
        "model-discovery",
        "Model discovery",
        modelsOk,
        modelsOk
          ? modelLines.length > 0
            ? `model listing returned ${modelLines.length} entr${modelLines.length === 1 ? "y" : "ies"}`
            : "model listing subcommand succeeded (no server running in probe dir)"
          : `model listing failed${modelsCap.stderr.trim() ? `: ${modelsCap.stderr.trim().split("\n")[0]}` : " (non-zero exit)"}`,
      );
    }

    // ── headless one-shot (shared with structured-events + auto) ───────
    const modelArgs = probeModel && templates.modelArgs ? templates.modelArgs(probeModel) : [];
    const runArgs = withProbeModelArgs(
      templates,
      modelArgs,
      templates.run(workDir, cli === "codex" ? CODEX_PROBE_PROMPT : PROBE_PROMPT),
    );
    const oneShot = await spawnCapture(binary, runArgs, { timeoutMs, cwd: workDir });

    // Use per-harness parser if provided, else fall back to opencode parser.
    const parsedRun = templates.parseRun
      ? templates.parseRun(oneShot.stdout)
      : (() => {
          const ev = validateEventStream(oneShot.stdout);
          const hasAnswer = parseEventStream(oneShot.stdout).some(
            (e) => e.part?.text && /OK/i.test(e.part.text),
          );
          return {
            sessionId: extractSessionId(oneShot.stdout),
            hasAnswer,
            recognized: ev.count,
            total: ev.count,
            detail: ev.detail,
          };
        })();

    const toolOk = cli !== "codex" || codexToolSucceeded(oneShot.stdout);
    const oneShotOk =
      oneShot.code === 0 && parsedRun.recognized > 0 && parsedRun.hasAnswer && toolOk;
    probe(
      "headless-one-shot",
      "Headless one-shot",
      oneShotOk,
      oneShotOk
        ? "a trivial run completed with a text answer in the output"
        : `one-shot run failed${toolOk ? "" : ": no successful shell command with probe output"}: ${oneShot.code === null ? (oneShot.timedOut ? "timed out" : "did not start") : `exit ${oneShot.code}`}; ${parsedRun.detail}${oneShot.stderr.trim() ? ` (${oneShot.stderr.trim().split("\n")[0]})` : ""}`,
    );

    // ── structured events ──────────────────────────────────────────────
    const structuredSkip = templates.skipSeams?.["structured-events"];
    if (structuredSkip) {
      probe("structured-events", "Structured event parsing", true, `skipped: ${structuredSkip}`);
    } else {
      const structuredOk = parsedRun.recognized > 0;
      probe("structured-events", "Structured event parsing", structuredOk, parsedRun.detail);
    }

    // ── auto / permission mode ──────────────────────────────────────────
    const autoFlags = [
      "--auto",
      "--approve-for-me",
      "--no-ask-user",
      "--dangerously-skip-permissions",
      "--dangerously-bypass-approvals-and-sandbox",
      "--trust-all-tools",
      // muse sets its approval mode explicitly (`--approval-mode never`, with
      // the sandbox left on) instead of a blanket bypass flag.
      "--approval-mode",
      "--yolo",
      "-f",
      "--force",
    ];
    const autoMode = templates.autoPermissions ?? "flag";
    if (autoMode === "mode") {
      // The harness auto-approves by being non-interactive and accepts no flag
      // (crush). A clean one-shot is the evidence; the note records why there
      // is nothing for the flag check to find.
      probe(
        "auto-permissions",
        "Permission / auto mode",
        oneShotOk,
        oneShotOk
          ? "the run completed without a permission prompt; this harness auto-approves non-interactive sessions by design and accepts no bypass flag"
          : "the run did not complete cleanly, so auto-approval could not be confirmed",
      );
    } else {
      const autoUsed = runArgs.some((a) => autoFlags.includes(a));
      const autoOk = oneShotOk && autoUsed;
      probe(
        "auto-permissions",
        "Permission / auto mode",
        autoOk,
        autoOk
          ? `the run used ${runArgs.find((a) => autoFlags.includes(a))} and completed without an interactive permission prompt`
          : autoUsed
            ? "the run used an auto/permission flag but did not complete cleanly"
            : "the adapter's one-shot did not pass a permission/auto flag",
      );
    }

    // ── session continuation ────────────────────────────────────────────
    const sessionContinuationSkip = templates.skipSeams?.["session-continuation"];
    const sessionId = parsedRun.sessionId;
    if (sessionContinuationSkip) {
      probe(
        "session-continuation",
        "Session continuation",
        true,
        `skipped: ${sessionContinuationSkip}`,
      );
    } else if (!sessionId) {
      probe(
        "session-continuation",
        "Session continuation",
        false,
        "no session id found in the one-shot output, so a follow-up could not be started",
      );
    } else {
      const resumeArgs = withProbeModelArgs(
        templates,
        modelArgs,
        templates.resume(workDir, sessionId, PROBE_PROMPT),
      );
      const resume = await spawnCapture(binary, resumeArgs, { timeoutMs, cwd: workDir });
      const resumeParsed = templates.parseRun
        ? templates.parseRun(resume.stdout)
        : (() => {
            const ev = validateEventStream(resume.stdout);
            return {
              sessionId: null,
              hasAnswer: false,
              recognized: ev.count,
              total: ev.count,
              detail: ev.detail,
            };
          })();
      const resumeOk = resume.code === 0 && resumeParsed.recognized > 0;
      probe(
        "session-continuation",
        "Session continuation",
        resumeOk,
        resumeOk
          ? `resumed session ${sessionId} and a follow-up completed`
          : `resume of session ${sessionId} failed (exit ${resume.code ?? (resume.timedOut ? "timeout" : "no exit")})`,
      );
    }

    // ── cancellation / clean shutdown ───────────────────────────────────
    const needsShell = process.platform === "win32" && /\.(cmd|bat)$/i.test(binary);
    const cancelSignal = templates.cancelSignal ?? "SIGTERM";
    let cancelOk = false;
    let cancelDetail = "";
    try {
      const cancelProc = spawn(binary, sanitizeSpawnArgs(runArgs).args, {
        cwd: workDir,
        env: agentBinaryEnv(binary, { ...process.env, REPOOS_AGENT_CONTRACT_CANCEL_PROBE: "1" }),
        stdio: ["ignore", "pipe", "pipe"],
        shell: needsShell,
      });
      // Wait for first output or a startup budget, then a short settle beat so
      // a harness that fails immediately is not mistaken for a live run (#0840).
      await waitForHarnessCancelReady(cancelProc, 800);
      await new Promise((resolve) => setTimeout(resolve, 100));
      if (childHasExited(cancelProc)) {
        // The run ended before we could signal it: cancellation was never
        // exercised, so do not credit the seam. (Common for a harness that
        // fails immediately — e.g. the broken-stream fixture.)
        cancelOk = false;
        cancelDetail = `the run exited on its own (code ${cancelProc.exitCode ?? "signal " + cancelProc.signalCode}) before ${cancelSignal} could be delivered; cancellation was not exercised`;
      } else {
        try {
          cancelProc.kill(cancelSignal);
        } catch {
          /* process already gone */
        }
        const cancelExit = await waitForExit(cancelProc, 10_000);
        cancelOk = cancelExit.code !== null || cancelExit.signal !== null;
        cancelDetail = cancelOk
          ? `${cancelSignal} stopped the run (exit ${cancelExit.code ?? "signal " + cancelExit.signal})`
          : cancelExit.timedOut
            ? `the run ignored ${cancelSignal} and had to be SIGKILLed after 10s`
            : "the run exited without a code/signal";
      }
    } catch (e) {
      cancelDetail = String(e);
    }
    probe("cancellation", "Cancellation / clean shutdown", cancelOk, cancelDetail);

    const passed = capabilities.every((c) => c.ok);
    const contract = contractFrom(AGENT_COMPATIBILITY_MANIFEST, cli);
    const evidence = passed
      ? `${contract?.name ?? cli} adapter contract suite passed ${capabilities.length}/${capabilities.length} seams (${mode} probe, ${startedAt}, binary ${binary}, ${probeModel ? `model ${probeModel}` : "harness default model"}). Record this run against ${contract?.newestCertifiedVersion ?? "the certified release"} in src/core/agent-compatibility.json — set verifiedAt and verificationSource together.`
      : null;

    return {
      cli,
      binary,
      mode,
      model: probeModel,
      passed,
      capabilities,
      durationMs: Date.now() - t0,
      startedAt,
      evidence,
      detectedVersion: parsedVersion ?? null,
    };
  } finally {
    if (ownDir) {
      try {
        rmSync(workDir, { recursive: true, force: true });
      } catch {
        /* best-effort cleanup of the isolated fixture */
      }
    }
  }
}
