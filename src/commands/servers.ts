/** `repoos servers` — list registered RepoOS control-plane processes. */
import { findRepoRoot, loadConfig } from "../core/config.js";
import { resolveRemoteHosts } from "../core/remote-hosts.js";
import {
  listValidatedServerRegistry,
  pruneStaleServerRegistryEntries,
  canonicalRegistryRoot,
} from "../core/server-registry.js";
import {
  collectTailnetServers,
  registeredServiceRows,
  type ListedServer,
} from "../core/tailnet-servers.js";
import { c } from "../cli/colors.js";
import { existsSync } from "node:fs";
import { getServiceStatus, listServices } from "../core/service-manager.js";

// Re-exported for callers (and tests) that used to import these from the CLI
// command before tailnet discovery moved into `src/core/tailnet-servers.ts` so
// the server endpoint can share it.
export {
  collectTailnetServers,
  parseTailnetPeers,
  remoteFailureReason,
  remoteShellCommand,
  remoteShellScript,
  serversSshArgs,
  shellQuote,
} from "../core/tailnet-servers.js";
export type { ListedServer, RemoteExec } from "../core/tailnet-servers.js";

function localJsonRow(row: Awaited<ReturnType<typeof listValidatedServerRegistry>>[number]) {
  return {
    port: row.entry.port,
    host: row.entry.host,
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
  };
}

function localStaleLabel(reason: string | null): string {
  if (reason === "dead-pid") return "stale (dead pid)";
  if (reason === "health-mismatch") return "stale (health root mismatch)";
  if (reason === "unreachable") return "stale (health unreachable)";
  return "stale";
}

function printLocalRow(row: Awaited<ReturnType<typeof listValidatedServerRegistry>>[number]): void {
  const e = row.entry;
  const status = row.valid ? c.green("ok") : c.yellow(localStaleLabel(row.staleReason));
  const engineers =
    typeof e.activeEngineers === "number" ? `  ${c.dim(`${e.activeEngineers} engineer(s)`)}` : "";
  console.log(
    `  ${c.cyan(String(e.port).padStart(5))}  ${status}  ${c.bold(e.projectName)}  ${c.dim(`pid ${e.pid}`)}  ${c.dim(formatUptime(row.uptimeSeconds))}${engineers}`,
  );
  console.log(`         ${c.dim(e.root)}`);
}

function formatUptime(seconds: number | null | undefined): string {
  if (seconds == null) return "—";
  if (seconds < 60) return `${seconds}s`;
  const m = Math.floor(seconds / 60),
    s = seconds % 60;
  if (m < 60) return `${m}m ${s}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

/** Human-readable fallback line when the local Tailscale status is unavailable. */
export function tailnetFallbackNotice(configuredHosts: string[]): string {
  return configuredHosts.length
    ? `  Tailscale peer discovery unavailable; using configured hosts (${configuredHosts.join(", ")}) instead of the tailnet peer list.`
    : "  Tailscale peer discovery unavailable and no remoteValidation.tailscaleHosts configured; showing local servers only.";
}

export interface ServersCommandDeps {
  /** Test seam: resolve config from this root instead of the current repo. */
  root?: string;
  /** Test seam: replace tailnet collection (the CLI path has no network seam). */
  collect?: typeof collectTailnetServers;
  /** Test seams for installed service discovery and live status. */
  listServices?: typeof listServices;
  getServiceStatus?: typeof getServiceStatus;
  /** Test seam: replace the (host-global) local server registry listing. */
  listRegistry?: typeof listValidatedServerRegistry;
}

export async function cmdServers(argv: string[], deps: ServersCommandDeps = {}): Promise<void> {
  const json = argv.includes("--json");
  const prune = argv.includes("--prune");
  const tailscale = argv.includes("--tailscale");
  if (prune && tailscale) {
    console.error(c.yellow("  --prune is local-only; remove --tailscale to prune local servers."));
    return;
  }

  let pruned: number | undefined;
  if (prune) pruned = await pruneStaleServerRegistryEntries();
  const localRows = await (deps.listRegistry ?? listValidatedServerRegistry)();
  const activeRows = localRows.filter((row) => row.valid);
  const inactiveServices: { name: string; port: number; root: string }[] = [];
  let staleCount = localRows.filter((row) => !row.valid).length;
  if (!tailscale) {
    const installed = (deps.listServices ?? listServices)().services;
    const runningRoots = new Set(activeRows.map((row) => canonicalRegistryRoot(row.entry.root)));
    for (const service of installed) {
      if (!existsSync(service.root) || runningRoots.has(canonicalRegistryRoot(service.root)))
        continue;
      const live = await (deps.getServiceStatus ?? getServiceStatus)(service.root);
      if (!live || live.status !== "running") {
        inactiveServices.push({
          name: service.id.replace(/-[a-f0-9]{8}$/, ""),
          port: service.port,
          root: service.root,
        });
      }
    }
  }
  const local: ListedServer[] = localRows.map((row) => ({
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
  const cfg = tailscale ? loadConfig(deps.root ?? findRepoRoot()) : undefined;
  const remoteHosts = resolveRemoteHosts(cfg?.remoteValidation);
  const result = tailscale
    ? await (deps.collect ?? collectTailnetServers)(local, {
        configuredHosts: remoteHosts.map((host) => host.host),
        remoteHosts,
        remoteValidation: cfg?.remoteValidation,
      })
    : { servers: local, tailscaleUnavailable: false as const, source: "tailscale" as const };

  if (json) {
    console.log(
      JSON.stringify(
        {
          servers: tailscale
            ? result.servers
            : registeredServiceRows(
                localRows.map(localJsonRow) as ListedServer[],
                (deps.listServices ?? listServices)().services,
              ),
          ...(pruned !== undefined ? { pruned } : {}),
          ...(result.tailscaleUnavailable ? { tailscaleUnavailable: true } : {}),
          ...(tailscale && result.source ? { discoverySource: result.source } : {}),
        },
        null,
        2,
      ),
    );
    return;
  }
  if (pruned)
    console.log(
      c.dim(`  Pruned ${pruned} stale local registry entr${pruned === 1 ? "y" : "ies"}.`),
    );
  if (result.tailscaleUnavailable) {
    console.log(c.yellow(tailnetFallbackNotice(remoteHosts.map((host) => host.host))));
  }
  if (!tailscale && !prune && pruned === undefined) {
    if (localRows.length === 0 && inactiveServices.length === 0) {
      console.log(c.dim("  No registered RepoOS servers."));
      console.log(
        c.dim("  Control-plane `repoos serve` processes register under ") +
          c.cyan("~/.repoos/servers/") +
          c.dim(" when listening."),
      );
      return;
    }
    console.log(c.bold("  Registered RepoOS servers:\n"));
    console.log(c.bold("  Running:\n"));
    for (const row of activeRows) printLocalRow(row);
    console.log(c.bold("\n  Inactive:\n"));
    if (!inactiveServices.length) console.log(c.dim("  None."));
    for (const service of inactiveServices) {
      console.log(
        `  ${c.cyan(String(service.port).padStart(5))}  ${c.dim("inactive")}  ${c.bold(service.name)}`,
      );
      console.log(`         ${c.dim(service.root)}`);
    }
    if (staleCount)
      console.log(
        c.yellow(
          `\n  ${staleCount} stale registry entr${staleCount === 1 ? "y" : "ies"}; run repoos servers --prune to remove.`,
        ),
      );
    return;
  }
  console.log(c.bold(tailscale ? "  RepoOS servers by host:\n" : "  Registered RepoOS servers:\n"));
  if (!result.servers.length) {
    console.log(c.dim("  No registered RepoOS servers."));
    console.log(
      c.dim("  Control-plane `repoos serve` processes register under ") +
        c.cyan("~/.repoos/servers/") +
        c.dim(" when listening."),
    );
    return;
  }
  for (const row of result.servers) {
    const display =
      row.displayName && row.displayName !== row.host ? `  ${c.dim(`(${row.displayName})`)}` : "";
    if (row.unreachable) {
      console.log(
        `  ${c.cyan(row.host.padEnd(16))}  ${c.yellow("unreachable")}  ${row.reason ?? "unknown error"}${display}`,
      );
      continue;
    }
    const status =
      row.valid === false
        ? c.yellow(row.staleReason ? `stale (${row.staleReason})` : "stale")
        : c.green("ok");
    console.log(
      `  ${c.cyan(row.host.padEnd(16))}  ${String(row.port ?? "—").padStart(5)}  ${status}  ${c.bold(row.projectName ?? "RepoOS")}  ${c.dim(formatUptime(row.uptimeSeconds ?? null))}${display}`,
    );
    if (row.root) console.log(`         ${c.dim(row.root)}`);
  }
}
