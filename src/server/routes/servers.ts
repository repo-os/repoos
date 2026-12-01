/**
 * `GET /api/servers/tailnet` — the mobile Hub's server-assisted discovery.
 *
 * The phone cannot run the Tailscale CLI or read the Tailscale app's peer list,
 * and it must not scan its network. Instead it asks one server it already
 * trusts, over the normal authenticated API, for the RepoOS servers that server
 * can see on the tailnet. Discovery is performed here with the same
 * `collectTailnetServers` the CLI uses; it has a wall-clock deadline and reports
 * a slow/failed host as `unreachable` with a reason so one bad machine cannot
 * hold the request open.
 *
 * Every row carries a ready-to-open `url` (an HTTPS MagicDNS URL when the
 * server has a `tailscale serve` mapping) so Hub never builds URLs from raw
 * IP addresses. Rows without an HTTPS URL are still reported, with `https:
 * false`, so Hub can say why they cannot be added instead of silently hiding
 * them.
 */
import { json } from "./utils.js";
import type { RouteHandler } from "./types.js";
import { resolveRemoteHosts } from "../../core/remote-hosts.js";
import { listValidatedServerRegistry } from "../../core/server-registry.js";
import {
  collectTailnetServers,
  registeredServiceRows,
  DISCOVERY_DEADLINE_MS,
  localTailnetServeUrls,
  type CollectTailnetOptions,
  type ListedServer,
} from "../../core/tailnet-servers.js";
import type { RepoOSConfig } from "../../core/types.js";
import type { IncomingMessage } from "node:http";

export const DISCOVERY_DISABLED_REASON =
  "Tailnet discovery is turned off on this server. Add a server manually, or enable it in Settings.";

export interface TailnetDiscoveryPayload {
  ok: true;
  servers: ListedServer[];
  tailscaleUnavailable: boolean;
  /**
   * `configured-hosts` when the local Tailscale CLI was absent/unreadable and
   * the configured `remoteValidation.tailscaleHosts` pool supplied the peers;
   * `local-only` when the CLI was absent and that pool was empty.
   */
  discoverySource?: "tailscale" | "configured-hosts" | "local-only";
  /** Set when the server owner turned discovery off. */
  disabled?: boolean;
  /** Plain-language explanation Hub can show without inventing one. */
  reason?: string;
}

export interface TailnetDiscoveryDeps {
  /** Test seam: replace the registry-backed local server list. */
  localRows?: ListedServer[];
  /** Test seam for per-project registry settings used to build local rows. */
  registryRows?: () => Promise<Awaited<ReturnType<typeof listValidatedServerRegistry>>>;
  /** Test seams passed straight to `collectTailnetServers`. */
  tailscaleStatus?: () => Promise<string>;
  localServeStatus?: () => Promise<string>;
  remoteExec?: CollectTailnetOptions["remoteExec"];
  httpDiscovery?: CollectTailnetOptions["httpDiscovery"];
  deadlineMs?: number;
  now?: () => number;
  onPeerResult?: (rows: ListedServer[]) => void;
}

/**
 * Build the endpoint's response. Exported separately from the route handler so
 * tests can fake the Tailscale CLI and SSH without a live server or network.
 */
export async function buildTailnetDiscoveryPayload(
  config: Pick<RepoOSConfig, "remoteValidation" | "tailnetDiscovery">,
  deps: TailnetDiscoveryDeps = {},
): Promise<TailnetDiscoveryPayload> {
  if (config.tailnetDiscovery === false) {
    return {
      ok: true,
      servers: [],
      tailscaleUnavailable: false,
      disabled: true,
      reason: DISCOVERY_DISABLED_REASON,
    };
  }

  const localRows =
    deps.localRows ??
    (await (deps.registryRows ?? listValidatedServerRegistry)())
      .filter((row) => row.entry.tailnetDiscovery !== false)
      .map((row): ListedServer => ({
        host: "local",
        port: row.entry.port,
        pid: row.entry.pid,
        root: row.entry.root,
        projectName: row.entry.projectName,
        version: row.entry.version,
        startedAt: row.entry.startedAt,
        activeEngineers: row.entry.activeEngineers ?? 0,
        engineersUpdatedAt: row.entry.engineersUpdatedAt ?? null,
        allowlistGroup: row.entry.allowlistGroup,
        uptimeSeconds: row.uptimeSeconds,
        valid: row.valid,
        staleReason: row.staleReason,
        healthRoot: row.healthRoot,
      }));

  const remoteHosts = resolveRemoteHosts(config.remoteValidation);
  const result = await collectTailnetServers(
    deps.localRows || deps.registryRows ? localRows : registeredServiceRows(localRows),
    {
      configuredHosts: remoteHosts.map((host) => host.host),
      remoteHosts,
      remoteValidation: config.remoteValidation,
      annotateUrls: true,
      deadlineMs: deps.deadlineMs ?? DISCOVERY_DEADLINE_MS,
      ...(deps.tailscaleStatus ? { tailscaleStatus: deps.tailscaleStatus } : {}),
      ...(deps.localServeStatus ? { localServeStatus: deps.localServeStatus } : {}),
      ...(deps.remoteExec ? { remoteExec: deps.remoteExec } : {}),
      ...(deps.httpDiscovery ? { httpDiscovery: deps.httpDiscovery } : {}),
      ...(deps.now ? { now: deps.now } : {}),
      ...(deps.onPeerResult ? { onPeerResult: deps.onPeerResult } : {}),
    },
  );

  return {
    ok: true,
    servers: result.servers,
    tailscaleUnavailable: result.tailscaleUnavailable,
    discoverySource: result.source,
  };
}

export function createTailnetServersHandler(
  discoveryDeps: TailnetDiscoveryDeps = {},
): RouteHandler {
  return async (ctx, req, res) => {
    if (!new URL(req.url ?? "/", "http://localhost").searchParams.has("stream"))
      return json(res, 200, await buildTailnetDiscoveryPayload(ctx.config, discoveryDeps));
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    try {
      const payload = await buildTailnetDiscoveryPayload(ctx.config, {
        ...discoveryDeps,
        onPeerResult(rows) {
          discoveryDeps.onPeerResult?.(rows);
          if (!res.writableEnded)
            res.write(`event: peer\ndata: ${JSON.stringify({ servers: rows })}\n\n`);
        },
      });
      if (!res.writableEnded) {
        res.write(`event: done\ndata: ${JSON.stringify(payload)}\n\n`);
        res.end();
      }
    } catch {
      if (!res.writableEnded) {
        res.write(
          `event: error\ndata: ${JSON.stringify({ reason: "Tailnet discovery stopped before it finished." })}\n\n`,
        );
        res.end();
      }
    }
  };
}

export const getTailnetServers = createTailnetServersHandler();

function normalizedAddress(value: string | undefined): string {
  return (value ?? "")
    .trim()
    .replace(/^::ffff:/, "")
    .toLowerCase();
}

function isTailnetAddress(address: string): boolean {
  if (address.startsWith("fd7a:115c:a1e0:")) return true;
  const octets = address.split(".").map(Number);
  return (
    octets.length === 4 &&
    octets.every((part) => Number.isInteger(part) && part >= 0 && part <= 255) &&
    octets[0] === 100 &&
    octets[1] >= 64 &&
    octets[1] <= 127
  );
}

/** Validate the direct socket address; forwarded or loopback requests are never trusted. */
export function isTailnetPeerDiscoveryRequest(req: IncomingMessage): boolean {
  const socketAddress = normalizedAddress(req.socket.remoteAddress);
  return isTailnetAddress(socketAddress);
}

export interface TailnetPeerDiscoveryHandlerDeps {
  listRows?: typeof listValidatedServerRegistry;
  serveUrls?: typeof localTailnetServeUrls;
  serviceRows?: typeof registeredServiceRows;
}

/** Small, credential-free payload used only by a direct Tailnet peer request. */
export function createTailnetPeerDiscoveryHandler(
  deps: TailnetPeerDiscoveryHandlerDeps = {},
): RouteHandler {
  return async (_ctx, req, res) => {
    if (!isTailnetPeerDiscoveryRequest(req))
      return json(res, 403, { ok: false, error: "Tailnet access required." });
    const rows = await (deps.listRows ?? listValidatedServerRegistry)();
    const httpsByPort: Record<number, string> = await (
      deps.serveUrls ?? localTailnetServeUrls
    )().catch(() => ({}));
    const servers = rows
      // The listener is machine-wide; each project stores its own opt-out.
      .filter((row) => row.entry.tailnetDiscovery !== false)
      .map((row) => ({
        host: "local",
        projectName: row.entry.projectName,
        port: row.entry.port,
        root: row.entry.root,
        allowlistGroup: row.entry.allowlistGroup,
        valid: row.valid,
        staleReason: row.staleReason,
        ...(httpsByPort[row.entry.port] ? { url: httpsByPort[row.entry.port], https: true } : {}),
      }));
    const allServers = (
      deps.serviceRows ?? (deps.listRows ? (items) => items : registeredServiceRows)
    )(servers).map((row) => ({
      ...row,
      ...(row.port && httpsByPort[row.port] ? { url: httpsByPort[row.port], https: true } : {}),
    }));
    return json(res, 200, {
      ok: true,
      discoveryVersion: 1,
      ...(allServers.length
        ? { servers: allServers }
        : { disabled: true, reason: DISCOVERY_DISABLED_REASON }),
    });
  };
}

export const getTailnetPeerDiscovery = createTailnetPeerDiscoveryHandler();
