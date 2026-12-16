/** Debounced advisory wake delivery for chat-based board drivers. */
import { exec } from "node:child_process";
import { promisify } from "node:util";
import { connect } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { DriverRegistrationStore } from "./driver-registration.js";
import { projectBoardWatchEvent } from "./board-events.js";
import type { RepoEvent } from "./live-index.js";

const execAsync = promisify(exec);
export const DRIVER_WAKE_BATCH_MS = 60_000;
export const DRIVER_WAKE_MIN_INTERVAL_MS = 180_000;
const MAX_LINES = 12;

export type WakeSender = (method: string, message: string) => Promise<void>;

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

/** Sender injection keeps tests isolated from real user chat sessions. */
export async function sendDriverWake(method: string, message: string): Promise<void> {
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
  // Claude remote-control sessions do not expose a supported local wake API;
  // command: remains available for installations with an explicit bridge.
  throw new Error(`${method.split(":", 1)[0]} wake transport is unavailable`);
}

export class DriverWakeQueue {
  private readonly lines = new Set<string>();
  private batchTimer: ReturnType<typeof setTimeout> | undefined;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private lastSent = 0;
  private sending = false;
  private retryDelayMs = 5_000;

  constructor(
    private readonly root: string,
    private readonly sender: WakeSender = sendDriverWake,
    private readonly now: () => number = Date.now,
    private readonly batchMs = DRIVER_WAKE_BATCH_MS,
    private readonly minIntervalMs = DRIVER_WAKE_MIN_INTERVAL_MS,
  ) {}

  onEvent(event: RepoEvent): void {
    const projected = projectBoardWatchEvent(event);
    if (!projected || projected.type === "attention.updated") return;
    this.lines.add(
      `${projected.type}${projected.taskId ? ` #${projected.taskId}` : ""}: ${projected.cause}`,
    );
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
    const registration = new DriverRegistrationStore(this.root).current(this.now());
    if (!registration?.wakeMethod) {
      this.lines.clear();
      return;
    }
    const delay = this.minIntervalMs - (this.now() - this.lastSent);
    if (delay > 0) {
      this.retryTimer = setTimeout(() => {
        this.retryTimer = undefined;
        void this.deliver();
      }, delay);
      this.retryTimer.unref?.();
      return;
    }
    const batch = [...this.lines].slice(0, MAX_LINES);
    this.sending = true;
    try {
      await this.sender(
        registration.wakeMethod,
        `RepoOS board events (do not start a watch; the server delivers these):\n${batch.join("\n")}`,
      );
      for (const line of batch) this.lines.delete(line);
      this.lastSent = this.now();
      this.retryDelayMs = 5_000;
      if (this.lines.size) void this.deliver();
    } catch {
      // Keep events queued through socket/command outages and retry with backoff.
      this.retryTimer = setTimeout(() => {
        this.retryTimer = undefined;
        void this.deliver();
      }, this.retryDelayMs);
      this.retryDelayMs = Math.min(this.retryDelayMs * 2, 180_000);
      this.retryTimer.unref?.();
    } finally {
      this.sending = false;
    }
  }
}
