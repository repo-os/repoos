/** Debounced advisory wake delivery for chat-based board drivers. */
import { exec } from "node:child_process";
import { promisify } from "node:util";
import { connect } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { DriverRegistrationStore } from "./driver-registration.js";
import { projectBoardWatchEvent } from "./board-events.js";
import { driverItemIdentity } from "../commands/watch.js";
import type { BoardWatchEvent } from "./board-events.js";
import type { RepoEvent } from "./live-index.js";

const execAsync = promisify(exec);
export const DRIVER_WAKE_BATCH_MS = 60_000;
export const DRIVER_WAKE_MIN_INTERVAL_MS = 180_000;
const MAX_LINES = 12;

export type ClaudeWakeEndpoint = { socketPath: string; token: string };
export type WakeSender = (
  method: string,
  message: string,
  endpoint?: ClaudeWakeEndpoint | null,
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
      throw new Error("Codex thread is busy");
    }
    await rpc("turn/start", { threadId, input: [{ type: "text", text: message }] });
  } finally {
    socket.end();
  }
}

/** Post a wake through the target Claude session's own inbox socket. */
async function sendClaudeRemoteControlWake(
  sessionId: string,
  message: string,
  endpoint?: ClaudeWakeEndpoint | null,
): Promise<void> {
  if (!endpoint) throw new Error("Claude wake registration has no session inbox socket");
  const socket = connect(endpoint.socketPath);
  socket.setTimeout(15_000);
  const frame = {
    msgV: 1,
    msg_id: randomUUID(),
    type: "user",
    message: {
      role: "user",
      content: `<cross-session-message from="repoos" from-name="RepoOS" from-mode="prompting">\n${message}\n</cross-session-message>`,
    },
    priority: "next",
    session_id: sessionId,
  };
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    socket.once("error", fail);
    socket.once("timeout", () => socket.destroy(new Error("Claude inbox socket timed out")));
    socket.once("connect", () => {
      const auth = `${JSON.stringify({ type: "auth", token: endpoint.token })}\n`;
      socket.write(`${auth}${JSON.stringify(frame)}\n`, (error) => {
        if (error) return fail(error);
        socket.end();
      });
    });
    socket.once("close", (hadError) => {
      if (settled) return;
      settled = true;
      if (hadError) reject(new Error("Claude inbox socket closed during delivery"));
      else resolve();
    });
  });
}

/** Sender injection keeps tests isolated from real user chat sessions. */
export async function sendDriverWake(
  method: string,
  message: string,
  endpoint?: ClaudeWakeEndpoint | null,
): Promise<void> {
  if (method.startsWith("codex-thread:")) {
    await sendCodexThreadWake(method.slice("codex-thread:".length), message);
    return;
  }
  if (method.startsWith("command:")) {
    const command = method.slice("command:".length);
    await execAsync(command, {
      timeout: 15_000,
      env: { ...process.env, REPOOS_DRIVER_WAKE: message },
    });
    return;
  }
  if (method.startsWith("claude-rc:")) {
    await sendClaudeRemoteControlWake(method.slice("claude-rc:".length), message, endpoint);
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

  private scheduleRetry(delay: number): void {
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
  ) {}

  /** Initial reconcile mirrors `watch --needs-driver` after its SSE subscription. */
  start(): void {
    if (this.getDriverItems) this.scheduleActionRefresh(1_000);
  }

  onEvent(event: RepoEvent): void {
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
    if (!this.getDriverItems || this.actionTimer) return;
    this.actionTimer = setTimeout(() => {
      this.actionTimer = undefined;
      void this.refreshActions();
    }, delay);
    this.actionTimer.unref?.();
  }

  private async refreshActions(): Promise<void> {
    if (!this.getDriverItems) return;
    this.refreshingActions = true;
    try {
      const items = await this.getDriverItems();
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
    this.lines.add(line);
    if (this.lines.size > MAX_LINES) this.lines.delete(this.lines.values().next().value!);
    if (!this.batchTimer) {
      this.batchTimer = setTimeout(() => {
        this.batchTimer = undefined;
        void this.deliver();
      }, this.batchMs);
      this.batchTimer.unref?.();
    }
  }

  private async deliver(): Promise<void> {
    if (this.sending || this.lines.size === 0) return;
    const registration = new DriverRegistrationStore(this.root).currentWake();
    if (!registration?.wakeMethod) {
      this.lines.clear();
      return;
    }
    const delay = this.minIntervalMs - (this.now() - this.lastSent);
    if (delay > 0) {
      this.scheduleRetry(delay);
      return;
    }
    const batch = [...this.lines].slice(0, MAX_LINES);
    for (const line of batch) this.lines.delete(line);
    this.sending = true;
    try {
      await this.sender(
        registration.wakeMethod,
        `RepoOS board events (do not start a watch; the server delivers these):\n${batch.join("\n")}`,
        registration.wakeEndpoint,
      );
      this.lastSent = this.now();
      this.retryDelayMs = 5_000;
      if (this.lines.size) this.scheduleRetry(this.minIntervalMs);
    } catch {
      // Keep events queued through socket/command outages and retry with backoff.
      for (const line of batch) this.lines.add(line);
      this.scheduleRetry(this.retryDelayMs);
      this.retryDelayMs = Math.min(this.retryDelayMs * 2, 180_000);
    } finally {
      this.sending = false;
    }
  }
}
