/** Debounced advisory wake delivery for chat-based board drivers. */
import { exec } from "node:child_process";
import { promisify } from "node:util";
import { DriverRegistrationStore } from "./driver-registration.js";
import { projectBoardWatchEvent } from "./board-events.js";
import type { RepoEvent } from "./live-index.js";

const execAsync = promisify(exec);
export const DRIVER_WAKE_BATCH_MS = 60_000;
export const DRIVER_WAKE_MIN_INTERVAL_MS = 180_000;
const MAX_LINES = 12;

export type WakeSender = (method: string, message: string) => Promise<void>;

/** Sender injection keeps tests isolated from real user chat sessions. */
export async function sendDriverWake(method: string, message: string): Promise<void> {
  if (method.startsWith("command:")) {
    const command = method.slice("command:".length);
    await execAsync(command, {
      timeout: 15_000,
      env: { ...process.env, REPOOS_DRIVER_WAKE: message },
    });
    return;
  }
  // The remote-control transports are intentionally not guessed: an unknown
  // or unavailable transport must leave the advisory events queued for retry.
  throw new Error(`${method.split(":", 1)[0]} wake transport is unavailable`);
}

export class DriverWakeQueue {
  private readonly lines = new Set<string>();
  private batchTimer: ReturnType<typeof setTimeout> | undefined;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private lastSent = 0;
  private sending = false;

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
      if (this.lines.size) void this.deliver();
    } catch {
      // Keep events queued through socket/command outages and retry with backoff.
      this.retryTimer = setTimeout(() => {
        this.retryTimer = undefined;
        void this.deliver();
      }, 30_000);
      this.retryTimer.unref?.();
    } finally {
      this.sending = false;
    }
  }
}
