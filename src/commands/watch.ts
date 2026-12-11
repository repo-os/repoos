/**
 * `repoos watch` — stream board events over SSE (#0728).
 */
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
  once?: boolean;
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

/** Snapshot items are keyed by condition so a resolved condition can wake again. */
export async function driverItems(api: RepoOsApi, taskId?: string): Promise<BoardWatchEvent[]> {
  const brief = (await api.requestOk("GET", "/api/driver/brief")) as unknown as DriverBrief;
  const items: BoardWatchEvent[] = [];
  const add = (type: string, id: string, cause: string) => {
    if (taskId && taskId !== id) return;
    items.push({
      type,
      taskId: id,
      cause,
      at: brief.generatedAt,
      evidence: { task: `/work?task=${id}` },
    });
  };
  for (const recommendation of brief.recommendations) {
    if (!recommendation.taskId) continue;
    if (
      recommendation.id.startsWith("restart-stalled:") ||
      recommendation.id.startsWith("handoff-failed:")
    ) {
      add(recommendation.id.split(":")[0], recommendation.taskId, recommendation.title);
    }
  }
  for (const crash of brief.crashedEngineers ?? [])
    add("engineer-crashed", crash.taskId, crash.reason);
  for (const job of brief.failedCloseOuts)
    add("close-out-failed", job.taskId, job.reason || "close-out failed");
  const review = brief.tasksByStatus.find((g) => g.status === "review")?.tasks ?? [];
  for (const task of review) {
    if (taskId && task.id !== taskId) continue;
    const result = await api.requestOk("GET", `/api/tasks/${encodeURIComponent(task.id)}/landable`);
    if (result.landable === true) add("landable", task.id, "review ready to land");
  }
  if (brief.runningAgents.length === 0 && brief.queuedCloseOuts.length === 0) {
    for (const id of brief.eligibleReadyTaskIds ?? [])
      add("start", id, "eligible work can start; nothing running");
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
  },
  onEvent: (ev: BoardWatchEvent) => void,
): Promise<void> {
  let seen = new Set<string>();
  let finished = false;
  const refresh = async () => {
    const items = await driverItems(api, opts.taskId);
    const next = new Set(items.map((item) => `${item.type}:${item.taskId}`));
    const fresh = items.filter((item) => !seen.has(`${item.type}:${item.taskId}`));
    seen = next;
    for (const item of fresh) onEvent(item);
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
      await refresh();
      if (!reader) continue;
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
      // A failed snapshot is not a clear snapshot: keep the dedupe state and
      // reconnect so events arriving during the outage are reconciled.
      if (!opts.shouldContinue()) return;
      if (err instanceof RepoOsApiError && err.status === 401) {
        if (!(await api.reauthenticate())) throw err;
        continue;
      }
      if (err instanceof RepoOsApiError && err.status === 403) throw err;
      await sleep(opts.reconnectMs ?? 2000);
    } finally {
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
    else if (a === "--once") opts.once = true;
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
        "Usage: repoos watch [--needs-driver] [--once] [--json] [--task <id>] [--port N]",
      );
      return 0;
    } else rest.push(a);
  }
  if (rest.length) {
    console.error(c.red("  ✗ ") + `Unknown arguments: ${rest.join(" ")}`);
    return 1;
  }

  const api = new RepoOsApi({ port: opts.port });
  if (!(await api.health())) {
    console.error(
      c.red("  ✗ ") +
        `Can't reach the RepoOS server at ${api.base}. Start it with \`repoos serve\`.`,
    );
    return 1;
  }

  let running = true;
  const controller = new AbortController();
  const onSig = (): void => {
    running = false;
    controller.abort();
  };
  process.on("SIGINT", onSig);
  process.on("SIGTERM", onSig);

  try {
    const loop = opts.needsDriver ? runDriverWatchLoop : runBoardWatchLoop;
    await loop(api, { ...opts, shouldContinue: () => running, signal: controller.signal }, (ev) => {
      if (opts.json) console.log(JSON.stringify(ev));
      else printHuman(ev);
      if (opts.once && !opts.needsDriver) running = false;
    });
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
