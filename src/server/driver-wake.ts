/** Debounced advisory wake delivery for chat-based board drivers. */
import { exec } from "node:child_process";
import { promisify } from "node:util";
import { connect } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { DriverRegistrationStore } from "./driver-registration.js";
import { projectBoardWatchEvent } from "./board-events.js";
import { driverItemIdentity } from "../commands/watch.js";
import type { BoardWatchEvent } from "./board-events.js";
import type { RepoEvent } from "./live-index.js";
import {
  sendGrokBuildWake,
  checkGrokBuildAgentIdle,
  GROK_BUILD_AGENT_ID,
  GrokBuildDeliveryError,
} from "./driver-wake-grok-build.js";
import { readDotEnvSecret } from "../core/config.js";

const execAsync = promisify(exec);
export const DRIVER_WAKE_BATCH_MS = 60_000;
export const DRIVER_WAKE_MIN_INTERVAL_MS = 180_000;
const MAX_LINES = 12;
const GROK_DISABLED_FILE = ".repoos/grok-build-wake-disabled.json";

export function grokBuildWakeDisabled(root: string): boolean {
  return readGrokBuildWakeFailure(root) !== null;
}

export function readGrokBuildWakeFailure(root: string): string | null {
  try {
    const state = JSON.parse(readFileSync(join(root, GROK_DISABLED_FILE), "utf8")) as {
      disabled?: unknown;
      message?: unknown;
    };
    return state.disabled === true
      ? typeof state.message === "string"
        ? state.message
        : "Grok Build wake delivery is disabled; check the saved key and Project status."
      : null;
  } catch {
    return null;
  }
}

export type ClaudeWakeEndpoint = {
  socketPath: string;
  token: string;
  sessionRegistryPath?: string;
};

export class WakeBusyError extends Error {
  constructor(
    message: string,
    readonly retryDelayMs?: number,
  ) {
    super(message);
    this.name = "WakeBusyError";
  }
}

class WakeUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WakeUnavailableError";
  }
}

function assertClaudeSessionIdle(endpoint: ClaudeWakeEndpoint): void {
  if (!endpoint.sessionRegistryPath)
    throw new WakeUnavailableError(
      "Claude session status is unavailable; register its current inbox again",
    );
  let names: string[];
  try {
    names = readdirSync(endpoint.sessionRegistryPath);
  } catch {
    throw new WakeUnavailableError("Claude session registry is unavailable");
  }
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    try {
      const session = JSON.parse(
        readFileSync(join(endpoint.sessionRegistryPath, name), "utf8"),
      ) as { messagingSocketPath?: unknown; status?: unknown };
      if (session.messagingSocketPath !== endpoint.socketPath) continue;
      if (session.status !== "idle")
        throw new WakeBusyError("Claude session is busy or unavailable");
      return;
    } catch (error) {
      if (error instanceof WakeBusyError) throw error;
    }
  }
  throw new WakeUnavailableError(
    "Claude session is no longer registered; register its current inbox again",
  );
}

function encodeUdsAddress(path: string): string {
  return `uds:${Array.from(new TextEncoder().encode(path), (byte) => {
    const char = String.fromCharCode(byte);
    return /^[A-Za-z0-9:_/.\\-]$/.test(char)
      ? char
      : `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
  }).join("")}`;
}

function escapePeerText(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
export type WakeSender = (
  method: string,
  message: string,
  endpoint?: ClaudeWakeEndpoint | null,
  root?: string,
) => Promise<void>;

type RpcMessage = {
  id?: number;
  result?: unknown;
  error?: { message?: string };
  method?: string;
  params?: unknown;
};

/** One short-lived app-server connection per wake, matching Codex's JSONL IPC. */
async function sendCodexThreadWake(threadId: string, message: string): Promise<void> {
  const socketPath = join(
    process.env.CODEX_HOME || join(homedir(), ".codex"),
    "app-server-control",
    "app-server-control.sock",
  );
  const socket = connect(socketPath);
  let buffer = "";
  let nextId = 0;
  const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  let settledError: Error | undefined;
  socket.setEncoding("utf8");
  socket.setTimeout(15_000);
  socket.on("data", (chunk: string) => {
    buffer += chunk;
    for (;;) {
      const newline = buffer.indexOf("\n");
      if (newline < 0) break;
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (!line) continue;
      let response: RpcMessage;
      try {
        response = JSON.parse(line) as RpcMessage;
      } catch {
        continue;
      }
      if (typeof response.id !== "number") continue;
      const waiter = pending.get(response.id);
      if (!waiter) continue;
      pending.delete(response.id);
      if (response.error)
        waiter.reject(new Error(response.error.message || "Codex app-server RPC failed"));
      else waiter.resolve(response.result);
    }
  });
  const fail = (error: Error) => {
    settledError = error;
    for (const waiter of pending.values()) waiter.reject(error);
    pending.clear();
  };
  socket.on("error", fail);
  socket.on("timeout", () => socket.destroy(new Error("Codex app-server socket timed out")));
  socket.on("close", () => fail(settledError || new Error("Codex app-server socket closed")));
  const rpc = (method: string, params: unknown): Promise<unknown> => {
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      socket.write(`${JSON.stringify({ id, method, params })}\n`);
    });
  };
  try {
    await rpc("initialize", {
      clientInfo: { name: "repoos-driver-wake", title: "RepoOS driver wake", version: "1" },
    });
    socket.write(`${JSON.stringify({ method: "initialized" })}\n`);
    const resumed = (await rpc("thread/resume", { threadId })) as {
      thread?: { turns?: Array<{ status?: string }> };
      turns?: Array<{ status?: string }>;
    };
    const turns = resumed?.thread?.turns ?? resumed?.turns ?? [];
    if (turns.some((turn) => turn.status === "inProgress" || turn.status === "in_progress")) {
      throw new WakeBusyError("Codex thread is busy");
    }
    await rpc("turn/start", { threadId, input: [{ type: "text", text: message }] });
  } finally {
    socket.end();
  }
}

/** Post a wake through the target Claude session's own inbox socket. */
async function sendClaudeRemoteControlWake(
  message: string,
  endpoint?: ClaudeWakeEndpoint | null,
): Promise<void> {
  if (!endpoint) throw new Error("Claude wake registration has no session inbox socket");
  assertClaudeSessionIdle(endpoint);
  const socket = connect(endpoint.socketPath);
  socket.setTimeout(15_000);
  const from = encodeUdsAddress(endpoint.socketPath);
  const msgId = randomUUID();
  const frame = {
    msgV: 1,
    msg_id: msgId,
    type: "user",
    message: {
      role: "user",
      content: `<cross-session-message from="${from}" from-name="RepoOS" from-mode="prompting">\n${escapePeerText(message)}\n</cross-session-message>`,
    },
    priority: "next",
    from,
  };
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    let buffer = "";
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      for (;;) {
        const newline = buffer.indexOf("\n");
        if (newline < 0) return;
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (!line) continue;
        let receipt: { type?: unknown; action?: unknown; status?: unknown; orig_msg_id?: unknown };
        try {
          receipt = JSON.parse(line) as typeof receipt;
        } catch {
          continue;
        }
        if (
          receipt.type !== "control" ||
          receipt.action !== "peer_message_status" ||
          receipt.orig_msg_id !== msgId
        )
          continue;
        if (receipt.status === "delivered") {
          if (!settled) {
            settled = true;
            resolve();
            socket.destroy();
          }
        } else if (receipt.status === "held") {
          // Keep this connection open for a later delivered/denied receipt.
        } else if (["denied", "expired"].includes(String(receipt.status))) {
          const error = new WakeUnavailableError(
            `Claude held or refused the wake (${String(receipt.status)})`,
          );
          fail(error);
          socket.destroy(error);
        }
      }
    });
    socket.once("error", fail);
    socket.once("timeout", () => socket.destroy(new Error("Claude inbox socket timed out")));
    socket.once("connect", () => {
      const auth = `${JSON.stringify({ type: "auth", token: endpoint.token })}\n`;
      socket.write(auth, (authError) => {
        if (authError) return fail(authError);
        socket.write(`${JSON.stringify(frame)}\n`, (writeError) => {
          if (writeError) return fail(writeError);
          socket.end();
        });
      });
    });
    socket.once("close", (hadError) => {
      if (settled) return;
      fail(
        new Error(
          hadError
            ? "Claude inbox socket closed during delivery"
            : "Claude inbox closed without a delivery receipt",
        ),
      );
    });
  });
}

/** Sender injection keeps tests isolated from real user chat sessions. */
export async function sendDriverWake(
  method: string,
  message: string,
  endpoint?: ClaudeWakeEndpoint | null,
  root = process.cwd(),
): Promise<void> {
  if (method.startsWith("codex-thread:")) {
    await sendCodexThreadWake(method.slice("codex-thread:".length), message);
    return;
  }
  if (method.startsWith("command:")) {
    const command = method.slice("command:".length);
    await execAsync(command, {
      timeout: 15_000,
      env: (() => {
        const env: NodeJS.ProcessEnv = { ...process.env, REPOOS_DRIVER_WAKE: message };
        delete env.REPOOS_GROK_BUILD_API_KEY;
        return env;
      })(),
    });
    return;
  }
  if (method.startsWith("claude-rc:")) {
    await sendClaudeRemoteControlWake(message, endpoint);
    return;
  }
  if (method.startsWith("grok-build:")) {
    await sendGrokBuildWake(
      method.slice("grok-build:".length),
      message,
      readDotEnvSecret(root, "REPOOS_GROK_BUILD_API_KEY"),
    );
    return;
  }
  throw new Error(`${method.split(":", 1)[0]} wake transport is unavailable`);
}

export class DriverWakeQueue {
  private readonly lines = new Set<string>();
  private batchTimer: ReturnType<typeof setTimeout> | undefined;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private lastSent = 0;
  private sending = false;
  private retryDelayMs = 5_000;
  private actionTimer: ReturnType<typeof setTimeout> | undefined;
  private refreshingActions = false;
  private refreshAgain = false;
  private seenActions = new Map<string, string>();
  private stopped = false;
  private deliveryDisabled = false;
  private generation = 0;
  private busyGrokAgentId: string | null = null;

  private scheduleRetry(delay: number): void {
    if (this.stopped) return;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      void this.deliver();
    }, delay);
    this.retryTimer.unref?.();
  }

  constructor(
    private readonly root: string,
    private readonly sender: WakeSender = sendDriverWake,
    private readonly now: () => number = Date.now,
    private readonly batchMs = DRIVER_WAKE_BATCH_MS,
    private readonly minIntervalMs = DRIVER_WAKE_MIN_INTERVAL_MS,
    private readonly getDriverItems?: () => Promise<BoardWatchEvent[]>,
    private readonly onDeliveryError?: (message: string | null) => void,
  ) {
    this.deliveryDisabled = grokBuildWakeDisabled(root) && this.grokWakeRegistered();
  }

  /** True when the registered wake target is a Grok Build Project. */
  private grokWakeRegistered(): boolean {
    return (
      new DriverRegistrationStore(this.root).currentWake()?.wakeMethod?.startsWith("grok-build:") ??
      false
    );
  }

  private setDisabled(message: string | null): void {
    // The Grok failure marker only gates Grok Build wakes; other wake methods
    // keep delivering while it is set.
    this.deliveryDisabled = message !== null && this.grokWakeRegistered();
    const path = join(this.root, GROK_DISABLED_FILE);
    try {
      const previous = readGrokBuildWakeFailure(this.root);
      if (message && previous !== message) {
        mkdirSync(join(this.root, ".repoos"), { recursive: true });
        writeFileSync(path, JSON.stringify({ disabled: true, message }), { mode: 0o600 });
      } else if (!message && previous !== null) {
        writeFileSync(path, JSON.stringify({ disabled: false }), { mode: 0o600 });
      }
    } catch {
      // Attention remains authoritative if the local marker cannot be written.
    }
    this.onDeliveryError?.(message);
  }

  /** Initial reconcile mirrors `watch --needs-driver` after its SSE subscription. */
  start(): void {
    const failure = this.grokWakeRegistered() ? readGrokBuildWakeFailure(this.root) : null;
    if (failure) this.onDeliveryError?.(failure);
    if (this.hasWakeMethod() && this.getDriverItems) this.scheduleActionRefresh(1_000);
  }

  /** A registration may appear or change while the server is running. */
  reconcile(resume = true): void {
    if (this.stopped) return;
    if (!resume) {
      // A watch lease registration or preserveWake unregister does not alter
      // the durable wake target; leave its backoff and busy poll intact.
      // A leftover Grok failure must not keep blocking a non-Grok wake.
      if (this.deliveryDisabled && !this.grokWakeRegistered()) {
        this.deliveryDisabled = false;
        if (this.lines.size) this.scheduleRetry(0);
      }
      if (this.hasWakeMethod()) this.scheduleActionRefresh(0);
      return;
    }
    this.generation++;
    this.busyGrokAgentId = null;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    // Re-registering a non-Grok wake leaves a recorded Grok failure in place;
    // registering or replacing a Grok wake is the explicit retry. The in-memory
    // gate still has to drop so the new non-Grok wake can deliver.
    if (this.grokWakeRegistered() || !readGrokBuildWakeFailure(this.root)) this.setDisabled(null);
    else {
      this.deliveryDisabled = false;
      this.onDeliveryError?.(null);
    }
    if (this.actionTimer) clearTimeout(this.actionTimer);
    this.actionTimer = undefined;
    if (this.hasWakeMethod()) {
      this.scheduleActionRefresh(0);
      if (this.lines.size) this.scheduleRetry(0);
    }
  }

  /** Persist a credential-removal failure until a replacement key is saved. */
  disable(message: string): void {
    if (this.stopped || !this.grokWakeRegistered()) return;
    this.generation++;
    this.busyGrokAgentId = null;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.batchTimer) clearTimeout(this.batchTimer);
    this.retryTimer = undefined;
    this.batchTimer = undefined;
    this.setDisabled(message);
  }

  stop(): void {
    this.stopped = true;
    if (this.batchTimer) clearTimeout(this.batchTimer);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.actionTimer) clearTimeout(this.actionTimer);
    this.batchTimer = undefined;
    this.retryTimer = undefined;
    this.actionTimer = undefined;
  }

  private hasWakeMethod(): boolean {
    return !!new DriverRegistrationStore(this.root).currentWake()?.wakeMethod;
  }

  onEvent(event: RepoEvent): void {
    if (this.stopped || !this.hasWakeMethod()) return;
    if (this.getDriverItems) {
      if (["hello", "agent.output", "task.progress", "system.stats"].includes(event.type)) return;
      if (this.refreshingActions) this.refreshAgain = true;
      else this.scheduleActionRefresh(100);
      return;
    }
    const projected = projectBoardWatchEvent(event);
    if (!projected || projected.type === "attention.updated") return;
    const cause = projected.cause
      .replace(/[\r\n\t]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    this.addLine(`${projected.type}${projected.taskId ? ` #${projected.taskId}` : ""}: ${cause}`);
  }

  private scheduleActionRefresh(delay: number): void {
    if (this.stopped || !this.hasWakeMethod() || !this.getDriverItems || this.actionTimer) return;
    this.actionTimer = setTimeout(() => {
      this.actionTimer = undefined;
      void this.refreshActions();
    }, delay);
    this.actionTimer.unref?.();
  }

  private async refreshActions(): Promise<void> {
    if (this.stopped || !this.hasWakeMethod() || !this.getDriverItems) return;
    this.refreshingActions = true;
    try {
      const items = await this.getDriverItems();
      if (this.stopped) return;
      const next = new Map(
        items.map((item) => [`${item.type}:${item.taskId}`, driverItemIdentity(item)]),
      );
      for (const item of items) {
        const key = `${item.type}:${item.taskId}`;
        if (this.seenActions.get(key) === driverItemIdentity(item)) continue;
        const cause = item.cause
          .replace(/[\r\n\t]+/g, " ")
          .replace(/\s+/g, " ")
          .trim();
        this.addLine(`${item.type}${item.taskId ? ` #${item.taskId}` : ""}: ${cause}`);
      }
      this.seenActions = next;
      if (
        this.lines.size &&
        !this.batchTimer &&
        !this.retryTimer &&
        !this.sending &&
        !this.deliveryDisabled
      ) {
        this.batchTimer = setTimeout(() => {
          this.batchTimer = undefined;
          void this.deliver();
        }, this.batchMs);
        this.batchTimer.unref?.();
      }
    } catch {
      this.scheduleActionRefresh(5_000);
    } finally {
      this.refreshingActions = false;
      if (this.refreshAgain) {
        this.refreshAgain = false;
        this.scheduleActionRefresh(100);
      }
    }
  }

  private addLine(line: string): void {
    if (this.stopped) return;
    this.lines.add(line);
    if (this.lines.size > MAX_LINES) this.lines.delete(this.lines.values().next().value!);
    if (!this.batchTimer) {
      this.batchTimer = setTimeout(() => {
        this.batchTimer = undefined;
        if (!this.retryTimer && !this.sending) void this.deliver();
      }, this.batchMs);
      this.batchTimer.unref?.();
    }
  }

  private async deliver(): Promise<void> {
    if (this.stopped || this.sending || this.lines.size === 0) return;
    const registration = new DriverRegistrationStore(this.root).currentWake();
    if (!registration?.wakeMethod) {
      this.lines.clear();
      return;
    }
    if (this.deliveryDisabled) return;
    if (!this.busyGrokAgentId) {
      const delay = this.minIntervalMs - (this.now() - this.lastSent);
      if (delay > 0) {
        this.scheduleRetry(delay);
        return;
      }
    }
    const batch = [...this.lines].slice(0, MAX_LINES);
    for (const line of batch) this.lines.delete(line);
    this.sending = true;
    const generation = this.generation;
    try {
      if (this.busyGrokAgentId) {
        const busyAgentId = this.busyGrokAgentId;
        await checkGrokBuildAgentIdle(busyAgentId, this.root);
        if (
          this.stopped ||
          generation !== this.generation ||
          new DriverRegistrationStore(this.root).currentWake()?.wakeMethod !==
            registration.wakeMethod
        ) {
          for (const line of batch) this.lines.add(line);
          if (!this.stopped && this.hasWakeMethod()) this.scheduleRetry(0);
          return;
        }
        this.busyGrokAgentId = null;
      }
      await this.sender(
        registration.wakeMethod,
        `RepoOS board events (do not start a watch; the server delivers these):\n${batch.join("\n")}`,
        registration.wakeEndpoint,
        this.root,
      );
      this.lastSent = this.now();
      this.retryDelayMs = 5_000;
      if (generation === this.generation && registration.wakeMethod.startsWith("grok-build:"))
        this.setDisabled(null);
      if (this.lines.size) this.scheduleRetry(this.minIntervalMs);
    } catch (error) {
      // Keep events queued through socket/command outages and retry with backoff.
      for (const line of batch) this.lines.add(line);
      if (this.stopped) return;
      if (generation !== this.generation) {
        if (this.lines.size) this.scheduleRetry(0);
      } else if (error instanceof WakeBusyError) {
        if (registration.wakeMethod.startsWith("grok-build:")) {
          const id = registration.wakeMethod.slice("grok-build:".length);
          if (GROK_BUILD_AGENT_ID.test(id)) this.busyGrokAgentId = id;
        }
        this.scheduleRetry(error.retryDelayMs ?? 5_000);
      } else if (error instanceof GrokBuildDeliveryError && error.kind === "agent_busy") {
        if (registration.wakeMethod.startsWith("grok-build:")) {
          const id = registration.wakeMethod.slice("grok-build:".length);
          if (GROK_BUILD_AGENT_ID.test(id)) this.busyGrokAgentId = id;
        }
        this.scheduleRetry(30_000);
      } else if (error instanceof GrokBuildDeliveryError && !error.retryable) {
        this.setDisabled(error.message);
      } else {
        this.scheduleRetry(
          error instanceof GrokBuildDeliveryError
            ? (error.retryAfterMs ?? this.retryDelayMs)
            : this.retryDelayMs,
        );
        this.retryDelayMs = Math.min(this.retryDelayMs * 2, 180_000);
      }
    } finally {
      this.sending = false;
    }
  }
}
