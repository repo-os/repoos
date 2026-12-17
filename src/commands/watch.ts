/**
 * `repoos watch` — stream board events over SSE (#0728).
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { c } from "../cli/colors.js";
import { cancelReaderOnAbort, consumeSseResponse, parseSseChunk } from "../cli/sse-client.js";
import { RepoOsApi, RepoOsApiError } from "../cli/repoos-api.js";
import type { DriverBrief } from "../core/driver-brief.js";
import type { RepoEvent } from "../server/live-index.js";
import {
  matchesBoardWatchFilter,
  projectBoardWatchEvent,
  type BoardWatchEvent,
} from "../server/board-events.js";

export interface WatchOptions {
  json: boolean;
  taskId?: string;
  port?: number;
  needsDriver?: boolean;
  driverName?: string;
  once?: boolean;
  all?: boolean;
  statePath?: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function printHuman(ev: BoardWatchEvent): void {
  const who = ev.taskId ? `#${ev.taskId}` : "board";
  console.log(`${c.dim(ev.at)}  ${c.cyan(ev.type)}  ${who}  ${ev.cause}`);
}

/**
 * Reconnecting watch loop — exported for tests. Exits by throwing when the
 * server is unreachable (`RepoOsApiError` status 0).
 */
export async function runBoardWatchLoop(
  api: RepoOsApi,
  opts: WatchOptions & {
    shouldContinue: () => boolean;
    reconnectMs?: number;
    signal?: AbortSignal;
  },
  onEvent: (ev: BoardWatchEvent) => void,
): Promise<void> {
  const reconnectMs = opts.reconnectMs ?? 2000;
  while (opts.shouldContinue()) {
    try {
      const res = await api.fetchEventStream();
      if (res.status === 401) {
        const relogged = await api.reauthenticate();
        if (!relogged) throw new RepoOsApiError("Authentication required", 401);
        continue;
      }
      if (!res.ok) {
        throw new RepoOsApiError(`SSE failed: HTTP ${res.status}`, res.status);
      }
      await consumeSseResponse(
        res,
        (raw) => {
          const projected = projectBoardWatchEvent(raw as RepoEvent);
          if (!projected) return;
          if (!matchesBoardWatchFilter(projected, opts.taskId)) return;
          onEvent(projected);
        },
        opts.shouldContinue,
        opts.signal,
      );
    } catch (err) {
      if (!opts.shouldContinue()) return;
      if (err instanceof RepoOsApiError && err.status === 0) throw err;
      await sleep(reconnectMs);
    }
  }
}

const occurrenceIds = new WeakMap<BoardWatchEvent, string>();

/** Stable identity shared by the terminal watcher and server wake queue. */
export function driverItemIdentity(item: BoardWatchEvent): string {
  return occurrenceIds.get(item) ?? item.cause;
}

class DriverWatchStateError extends Error {
  constructor(path: string, cause: unknown) {
    super(
      `Could not save driver watch state at ${path}: ${cause instanceof Error ? cause.message : String(cause)}`,
      { cause },
    );
  }
}

/** Snapshot items are keyed by condition so a resolved condition can wake again. */
export async function driverItems(api: RepoOsApi, taskId?: string): Promise<BoardWatchEvent[]> {
  const brief = (await api.requestOk("GET", "/api/driver/brief")) as unknown as DriverBrief;
  const items: BoardWatchEvent[] = [];
  // `occurrence` tells a recurrence apart from the same condition still waiting,
  // even when the cause text is identical and no watcher saw it clear.
  const add = (type: string, id: string, cause: string, occurrence?: string | null) => {
    if (taskId && taskId !== id) return;
    const item: BoardWatchEvent = {
      type,
      taskId: id,
      cause,
      at: brief.generatedAt,
      evidence: { task: `/work?task=${id}` },
    };
    if (occurrence) occurrenceIds.set(item, occurrence);
    items.push(item);
  };
  // The watchdog owns recovery of live, silent engineers. Its escalation is
  // surfaced below instead of recommending a premature restart.
  for (const group of brief.tasksByStatus) {
    for (const task of group.tasks) {
      if (!task.needsInputReason) continue;
      const reason = task.needsInputReason;
      const type =
        reason === "dev-error"
          ? "engineer-crashed"
          : reason.includes("handoff")
            ? "handoff-failed"
            : "needs-input";
      const detail = task.needsInputDetail?.replace(/\s+/g, " ").trim();
      const cause = `${reason}${detail ? `: ${detail.slice(0, 300)}` : ""}`;
      add(type, task.id, cause, task.needsInputOccurrence);
    }
  }
  for (const crash of brief.crashedEngineers ?? []) {
    add("engineer-crashed", crash.taskId, crash.reason, crash.occurrence);
  }
  for (const job of brief.failedCloseOuts)
    add("close-out-failed", job.taskId, job.reason || "close-out failed", job.failedAt);
  const review = brief.tasksByStatus.find((g) => g.status === "review")?.tasks ?? [];
  for (const task of review) {
    if (taskId && task.id !== taskId) continue;
    const result = await api.requestOk("GET", `/api/tasks/${encodeURIComponent(task.id)}/landable`);
    if (result.landable === true)
      add(
        "landable",
        task.id,
        "review ready to land",
        // Same commit can become landable again after leaving review; updatedAt tells those apart.
        `${(result.lockSha as string | undefined) ?? ""}@${task.at ?? ""}`,
      );
  }
  if (brief.runningAgents.length === 0 && brief.queuedCloseOuts.length === 0) {
    const ready = brief.tasksByStatus.find((g) => g.status === "ready")?.tasks ?? [];
    for (const id of brief.eligibleReadyTaskIds ?? [])
      add(
        "start",
        id,
        "eligible work can start; nothing running",
        ready.find((t) => t.id === id)?.at,
      );
  }
  return items;
}

/** Subscribe before reading the initial snapshot, then reconcile after each board change. */
export async function runDriverWatchLoop(
  api: RepoOsApi,
  opts: WatchOptions & {
    shouldContinue: () => boolean;
    reconnectMs?: number;
    signal?: AbortSignal;
    onConnected?: () => Promise<void>;
    onDisconnected?: () => void;
  },
  onEvent: (ev: BoardWatchEvent) => void,
): Promise<void> {
  let seen = new Map<string, string>();
  if (opts.statePath) {
    try {
      const saved = JSON.parse(await readFile(opts.statePath, "utf8"));
      if (saved && typeof saved === "object" && !Array.isArray(saved))
        seen = new Map(
          Object.entries(saved).filter(
            (entry): entry is [string, string] => typeof entry[1] === "string",
          ),
        );
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT" && !(err instanceof SyntaxError))
        throw err;
    }
  }
  let finished = false;
  const refresh = async () => {
    const items = await driverItems(api, opts.taskId);
    const key = (item: BoardWatchEvent) => `${item.type}:${item.taskId}`;
    const identity = (item: BoardWatchEvent) => occurrenceIds.get(item) ?? item.cause;
    const next = new Map(items.map((item) => [key(item), identity(item)]));
    const fresh = items.filter((item) => opts.all || seen.get(key(item)) !== identity(item));
    for (const item of fresh) onEvent(item);
    if (opts.statePath) {
      try {
        await mkdir(dirname(opts.statePath), { recursive: true });
        const temp = `${opts.statePath}.${process.pid}.tmp`;
        await writeFile(temp, JSON.stringify(Object.fromEntries(next)));
        await rename(temp, opts.statePath);
      } catch (err) {
        throw new DriverWatchStateError(opts.statePath, err);
      }
    }
    seen = next;
    opts.all = false;
    if (opts.once && fresh.length) finished = true;
  };
  while (opts.shouldContinue() && !finished) {
    let res: Response;
    try {
      res = await api.fetchEventStream();
      if (res.status === 401 && (await api.reauthenticate())) continue;
      if (!res.ok) throw new RepoOsApiError(`SSE failed: HTTP ${res.status}`, res.status);
    } catch (err) {
      if (!opts.shouldContinue()) return;
      if (err instanceof RepoOsApiError && (err.status === 401 || err.status === 403)) throw err;
      await sleep(opts.reconnectMs ?? 2000);
      continue;
    }
    const reader = res.body?.getReader();
    const removeAbort = reader ? cancelReaderOnAbort(reader, opts.signal) : () => {};
    try {
      if (!reader) continue;
      await opts.onConnected?.();
      await refresh();
      const decoder = new TextDecoder();
      let buffer = "";
      while (opts.shouldContinue() && !finished) {
        const { done, value } = await reader.read();
        if (done) break;
        let changed = false;
        buffer = parseSseChunk(buffer + decoder.decode(value, { stream: true }), (raw) => {
          try {
            const event = JSON.parse(raw) as RepoEvent;
            if (!["hello", "agent.output", "task.progress", "system.stats"].includes(event.type))
              changed = true;
          } catch {
            /* ignore malformed frames */
          }
        });
        if (changed) await refresh();
      }
    } catch (err) {
      opts.onDisconnected?.();
      // A failed snapshot is not a clear snapshot: keep the dedupe state and
      // reconnect so events arriving during the outage are reconciled.
      if (err instanceof DriverWatchStateError) throw err;
      if (!opts.shouldContinue()) return;
      if (err instanceof RepoOsApiError && err.status === 401) {
        if (!(await api.reauthenticate())) throw err;
        continue;
      }
      if (err instanceof RepoOsApiError && err.status === 403) throw err;
      await sleep(opts.reconnectMs ?? 2000);
    } finally {
      opts.onDisconnected?.();
      removeAbort();
      await reader?.cancel().catch(() => {});
    }
  }
}

export async function cmdWatch(args: string[]): Promise<number> {
  const opts: WatchOptions = { json: false };
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--json") opts.json = true;
    else if (a === "--needs-driver") opts.needsDriver = true;
    else if (a === "--as") {
      opts.driverName = args[++i]?.trim();
      if (!opts.driverName || opts.driverName.startsWith("--")) {
        console.error("--as requires a name");
        return 1;
      }
    } else if (a === "--once") opts.once = true;
    else if (a === "--all") opts.all = true;
    else if (a === "--task") opts.taskId = args[++i]?.trim();
    else if (a === "--port") {
      const p = Number(args[++i]);
      if (!Number.isInteger(p) || p <= 0) {
        console.error(c.red("  ✗ ") + "--port requires a positive integer");
        return 1;
      }
      opts.port = p;
    } else if (a === "--help" || a === "-h") {
      console.log(
        "Usage: repoos watch [--needs-driver [--as <name>]] [--once] [--all] [--json] [--task <id>] [--port N]",
      );
      return 0;
    } else rest.push(a);
  }
  if (opts.driverName && !opts.needsDriver) {
    console.error("--as requires --needs-driver");
    return 1;
  }
  if (rest.length) {
    console.error(c.red("  ✗ ") + `Unknown arguments: ${rest.join(" ")}`);
    return 1;
  }

  const api = new RepoOsApi({ port: opts.port });
  let running = true;
  const controller = new AbortController();
  const onSig = (): void => {
    running = false;
    controller.abort();
  };
  process.on("SIGINT", onSig);
  process.on("SIGTERM", onSig);

  try {
    if (!(await api.health())) {
      console.error(
        c.red("  ✗ ") +
          `Can't reach the RepoOS server at ${api.base}. Start it with \`repoos serve\`.`,
      );
      return 1;
    }

    if (opts.needsDriver) {
      const brief = (await api.requestOk("GET", "/api/driver/brief")) as unknown as DriverBrief;
      opts.statePath = join(
        brief.root,
        ".repoos",
        `driver-watch${opts.taskId ? `-${encodeURIComponent(opts.taskId)}` : ""}.json`,
      );
    }

    let leaseId: string | undefined;
    let registrationAttempted = false;
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    const stopHeartbeat = () => {
      if (heartbeat) clearInterval(heartbeat);
      heartbeat = undefined;
    };
    const onConnected = async () => {
      if (!registrationAttempted) {
        try {
          const result = await api.requestOk(
            "POST",
            "/api/driver/register",
            opts.driverName ? { name: opts.driverName } : {},
          );
          const id = (result.driver as { id?: unknown } | undefined)?.id;
          if (typeof id !== "string" || !id) throw new Error("server returned no driver lease id");
          leaseId = id;
          registrationAttempted = true;
        } catch (err) {
          console.error(
            `Driver registration unavailable: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
      if (leaseId) {
        const beat = () => {
          void api
            .requestOk("POST", "/api/driver/heartbeat", { id: leaseId, resume: true })
            .catch(() => {});
        };
        // The lease id prevents reclaiming a newer driver's registration.
        await api
          .requestOk("POST", "/api/driver/heartbeat", { id: leaseId, resume: true })
          .catch(() => {});
        heartbeat = setInterval(beat, 30_000);
      }
    };
    const loop = opts.needsDriver ? runDriverWatchLoop : runBoardWatchLoop;
    try {
      await loop(
        api,
        {
          ...opts,
          shouldContinue: () => running,
          signal: controller.signal,
          ...(opts.needsDriver ? { onConnected, onDisconnected: stopHeartbeat } : {}),
        },
        (ev) => {
          if (opts.json) console.log(JSON.stringify(ev));
          else printHuman(ev);
          if (opts.once && !opts.needsDriver) running = false;
        },
      );
    } finally {
      stopHeartbeat();
      if (leaseId)
        await api
          .requestOk("POST", "/api/driver/unregister", { id: leaseId, preserveWake: true })
          .catch(() => {});
    }
    return 0;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(c.red("  ✗ ") + msg);
    return 1;
  } finally {
    process.off("SIGINT", onSig);
    process.off("SIGTERM", onSig);
  }
}
