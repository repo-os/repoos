import { describe, expect, it, vi } from "vitest";
import type { RepoOSConfig } from "../../core/types.js";
import {
  buildTailnetDiscoveryPayload,
  DISCOVERY_DISABLED_REASON,
} from "../../server/routes/servers.js";
import {
  collectTailnetServers,
  registeredServiceRows,
  defaultHttpDiscovery,
  parseTailnetInfo,
  tailnetPeerFailureReason,
  TAILNET_DISCOVERY_PORT,
} from "../../core/tailnet-servers.js";

const config = (
  over: Partial<RepoOSConfig> = {},
): Pick<RepoOSConfig, "remoteValidation" | "tailnetDiscovery"> =>
  ({ tailnetDiscovery: true, ...over }) as Pick<
    RepoOSConfig,
    "remoteValidation" | "tailnetDiscovery"
  >;

const status = () =>
  JSON.stringify({
    Self: { HostName: "bee", DNSName: "bee.tailc0c173.ts.net." },
    Peer: {
      a: { HostName: "thinkpad", DNSName: "thinkpad.tailc0c173.ts.net.", Online: true },
      b: { HostName: "slow", Online: true },
      c: { HostName: "asleep", Online: false },
    },
  });

describe("registered service discovery", () => {
  it("includes stopped services once and respects project opt-outs", () => {
    const rows = [{ host: "local", root: "/repo/running", projectName: "running", valid: true }];
    const services = [
      { id: "running-12345678", root: "/repo/running", port: 7000 },
      { id: "stopped-abcdef12", root: "/repo/stopped", port: 7001 },
      { id: "private-abcdef12", root: "/repo/private", port: 7002 },
    ];
    expect(registeredServiceRows(rows, services, (root) => root !== "/repo/private")).toEqual([
      rows[0],
      {
        host: "local",
        root: "/repo/stopped",
        port: 7001,
        projectName: "stopped",
        valid: false,
        staleReason: "not-running",
      },
    ]);
  });
});

describe("GET /api/servers/tailnet", () => {
  it("emits a responsive peer before a silent peer reaches the controlled deadline", async () => {
    vi.useFakeTimers();
    try {
      const emitted: string[] = [];
      const pending = collectTailnetServers([], {
        tailscaleStatus: async () =>
          JSON.stringify({
            Peer: {
              fast: { HostName: "bee", Online: true },
              slow: { HostName: "silent", Online: true },
            },
          }),
        httpDiscovery: async (peer, timeoutMs) => {
          if (peer.host === "bee")
            return JSON.stringify({ discoveryVersion: 1, servers: [{ projectName: "quick" }] });
          await new Promise((resolve) => setTimeout(resolve, timeoutMs));
          return null;
        },
        remoteExec: async () => {
          await new Promise((resolve) => setTimeout(resolve, 3_500));
          throw new Error("silent");
        },
        onPeerResult(rows) {
          if (rows.some((row) => row.host === "bee" && row.projectName === "quick"))
            emitted.push("fast");
          if (rows.some((row) => row.host === "silent" && row.unreachable)) emitted.push("silent");
        },
      });

      await vi.advanceTimersByTimeAsync(0);
      expect(emitted).toEqual(["fast"]);
      await vi.advanceTimersByTimeAsync(4_800);
      const result = await pending;
      expect(emitted).toEqual(["fast", "silent"]);
      expect(result.servers.find((row) => row.host === "silent")).toMatchObject({
        unreachable: true,
        reason: "timed out",
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("probes the machine discovery endpoint on the shared port and accepts only version 1", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        new Response(JSON.stringify({ discoveryVersion: 1, servers: [{ port: 7171 }] })),
      );
    await expect(
      defaultHttpDiscovery({ host: "bee", dnsName: "bee.tail.ts.net" }, 500),
    ).resolves.toContain('"discoveryVersion":1');
    expect(fetchSpy).toHaveBeenCalledWith(
      `http://bee.tail.ts.net:${TAILNET_DISCOVERY_PORT}/api/servers/discovery`,
      expect.objectContaining({ headers: { Accept: "application/json" } }),
    );
    fetchSpy.mockRestore();
  });

  it.each([
    [
      Object.assign(new Error("Permission denied (publickey)."), {
        stderr: "Permission denied (publickey).",
      }),
      "thinkpad",
      "no SSH key from thinkpad",
    ],
    [
      Object.assign(new Error("connect: Connection refused"), {
        stderr: "ssh: connect to host muse port 22: Connection refused",
      }),
      "muse",
      "SSH is off on muse",
    ],
  ])("explains SSH failures with a plain fix", (failure, host, expected) => {
    expect(tailnetPeerFailureReason(failure, host)).toBe(expected);
  });

  it("filters mobile devices by OS or device model without dropping generic phone-named servers", () => {
    const info = parseTailnetInfo(
      JSON.stringify({
        Peer: {
          nothing: { HostName: "Nothing Phone (3a)", DNSName: "nothing.tail.ts.net", Online: true },
          dnsPhone: { HostName: "nothing", DNSName: "nothing-phone.tail.ts.net", Online: true },
          ios: { HostName: "ipad", OS: "iOS", Online: true },
          tagged: { HostName: "companion", OS: "linux", Tags: ["tag:mobile"], Online: true },
          server: { HostName: "phone-01", OS: "linux", Online: true },
        },
      }),
    );
    expect(info.peers.map((peer) => peer.host)).toEqual(["phone-01"]);
  });

  it("lists local and remote servers with HTTPS MagicDNS URLs and partial failures", async () => {
    const remoteExec = vi.fn(
      async (host: string, _user: string, _timeout: number, command?: string) => {
        if (host === "slow") return new Promise<string>(() => {});
        if (command === "tailscale serve status --json") {
          return JSON.stringify({
            Web: {
              [`${host}.tailc0c173.ts.net:8443`]: {
                Handlers: {
                  "/": { Proxy: `http://127.0.0.1:${host === "thinkpad" ? 7499 : 7819}` },
                },
              },
            },
          });
        }
        return JSON.stringify({
          servers: [{ port: host === "thinkpad" ? 7499 : 7819, projectName: `${host}-project` }],
        });
      },
    );

    const payload = await buildTailnetDiscoveryPayload(config(), {
      localRows: [{ host: "local", port: 7171, projectName: "trusted" }],
      tailscaleStatus: async () => status(),
      localServeStatus: async () =>
        JSON.stringify({
          Web: {
            "bee.tailc0c173.ts.net:443": {
              Handlers: { "/": { Proxy: "http://127.0.0.1:7171" } },
            },
          },
        }),
      remoteExec,
      httpDiscovery: async () => null,
      deadlineMs: 50,
    });

    expect(payload.ok).toBe(true);
    expect(payload.tailscaleUnavailable).toBe(false);
    expect(payload.discoverySource).toBe("tailscale");
    expect(payload.servers).toEqual([
      {
        host: "local",
        port: 7171,
        projectName: "trusted",
        url: "https://bee.tailc0c173.ts.net",
        https: true,
      },
      {
        host: "thinkpad",
        port: 7499,
        projectName: "thinkpad-project",
        url: "https://thinkpad.tailc0c173.ts.net:8443",
        https: true,
      },
      { host: "slow", unreachable: true, reason: "timed out" },
    ]);
    // `slow` never resolves; the deadline turns it into a per-host failure
    // instead of holding the whole response open.
    expect(remoteExec).toHaveBeenCalledWith(
      "thinkpad",
      "root",
      1_500,
      "tailscale serve status --json",
    );
  });

  it("reports duplicate HostNames individually by MagicDNS identity and skips mobile peers", async () => {
    const remoteExec = vi.fn(
      async (host: string, _user: string, _timeout: number, command?: string) => {
        if (command === "tailscale serve status --json") {
          return JSON.stringify({
            Web: {
              [`${host}.tailc0c173.ts.net:443`]: {
                Handlers: { "/": { Proxy: "http://127.0.0.1:7499" } },
              },
            },
          });
        }
        return JSON.stringify({
          servers: [{ port: 7499, projectName: `${host}-project` }],
        });
      },
    );

    const payload = await buildTailnetDiscoveryPayload(config(), {
      localRows: [],
      tailscaleStatus: async () =>
        JSON.stringify({
          Peer: {
            a: {
              HostName: "omarchy",
              DNSName: "bee.tailc0c173.ts.net.",
              OS: "linux",
              Online: true,
            },
            b: {
              HostName: "omarchy",
              DNSName: "thinkpad.tailc0c173.ts.net.",
              OS: "linux",
              Online: true,
            },
            c: {
              HostName: "Peck’s Mac mini",
              DNSName: "mini.tailc0c173.ts.net.",
              OS: "macOS",
              Online: true,
            },
            phone: {
              HostName: "Nothing Phone (3a)",
              DNSName: "nothing-phone.tailc0c173.ts.net.",
              OS: "android",
              Online: true,
            },
          },
        }),
      remoteExec,
      httpDiscovery: async () => null,
    });

    expect(payload.servers).toEqual([
      {
        host: "bee",
        displayName: "omarchy",
        port: 7499,
        projectName: "bee-project",
        url: "https://bee.tailc0c173.ts.net",
        https: true,
      },
      {
        host: "thinkpad",
        displayName: "omarchy",
        port: 7499,
        projectName: "thinkpad-project",
        url: "https://thinkpad.tailc0c173.ts.net",
        https: true,
      },
      {
        host: "mini",
        displayName: "Peck’s Mac mini",
        port: 7499,
        projectName: "mini-project",
        url: "https://mini.tailc0c173.ts.net",
        https: true,
      },
    ]);
    const probed = remoteExec.mock.calls
      .filter(([, , , command]) => command === "repoos servers --json")
      .map(([host]) => host);
    expect(probed).toEqual(["bee", "thinkpad", "mini"]);
    expect(probed).not.toContain("nothing-phone");
  });

  it("reports a plain HTTP URL when the peer has no HTTPS serve mapping", async () => {
    const payload = await buildTailnetDiscoveryPayload(config(), {
      localRows: [],
      tailscaleStatus: async () =>
        JSON.stringify({ Peer: { a: { HostName: "thinkpad", DNSName: "thinkpad.ts.net." } } }),
      remoteExec: async (_host, _user, _timeout, command) => {
        if (command === "tailscale serve status --json") return "{}";
        return JSON.stringify({ servers: [{ port: 7499, projectName: "plain" }] });
      },
      httpDiscovery: async () => null,
    });

    expect(payload.servers).toEqual([
      {
        host: "thinkpad",
        port: 7499,
        projectName: "plain",
        url: "http://thinkpad.ts.net:7499",
        https: false,
      },
    ]);
  });

  it("falls back to configured hosts when the Tailscale CLI is unavailable", async () => {
    const remoteExec = vi.fn(async () => JSON.stringify({ servers: [] }));
    const payload = await buildTailnetDiscoveryPayload(
      config({
        remoteValidation: {
          enabled: true,
          provider: "tailscale",
          tailscaleHosts: [{ host: "bee" }],
        },
      }),
      {
        localRows: [],
        tailscaleStatus: async () => {
          throw new Error("tailscale: not found");
        },
        remoteExec,
        httpDiscovery: async () => null,
      },
    );

    expect(payload.tailscaleUnavailable).toBe(true);
    expect(payload.discoverySource).toBe("configured-hosts");
    expect(payload.servers).toEqual([]);
    expect(remoteExec).toHaveBeenCalledWith("bee", "root", 3_500, "repoos servers --json");
  });

  it("omits opted-out sibling projects from local tailnet results", async () => {
    const payload = await buildTailnetDiscoveryPayload(config(), {
      registryRows: async () =>
        [
          {
            entry: { port: 7171, projectName: "hidden", tailnetDiscovery: false },
            valid: true,
            uptimeSeconds: 10,
          },
          {
            entry: { port: 7172, projectName: "visible" },
            valid: true,
            uptimeSeconds: 20,
          },
        ] as never,
      tailscaleStatus: async () => {
        throw new Error("tailscale: not found");
      },
      remoteExec: async () => JSON.stringify({ servers: [] }),
      deadlineMs: 100,
    });
    expect(
      payload.servers.filter((row) => row.host === "local").map((row) => row.projectName),
    ).toEqual(["visible"]);
  });

  it("refuses to run discovery when the server owner turned it off", async () => {
    const remoteExec = vi.fn(async () => JSON.stringify({ servers: [] }));
    const statusSpy = vi.fn(async () => status());
    const payload = await buildTailnetDiscoveryPayload(config({ tailnetDiscovery: false }), {
      localRows: [],
      tailscaleStatus: statusSpy,
      remoteExec,
      httpDiscovery: async () => null,
    });

    expect(payload).toEqual({
      ok: true,
      servers: [],
      tailscaleUnavailable: false,
      disabled: true,
      reason: DISCOVERY_DISABLED_REASON,
    });
    expect(statusSpy).not.toHaveBeenCalled();
    expect(remoteExec).not.toHaveBeenCalled();
  });

  it("discovers peer projects over HTTPS without invoking SSH", async () => {
    const remoteExec = vi.fn(async () => {
      throw new Error("SSH must not run");
    });
    const payload = await buildTailnetDiscoveryPayload(config(), {
      localRows: [],
      tailscaleStatus: async () =>
        JSON.stringify({
          Peer: {
            bee: { HostName: "bee", DNSName: "bee.tail.ts.net.", OS: "linux", Online: true },
          },
        }),
      httpDiscovery: async (peer) =>
        peer.host === "bee"
          ? JSON.stringify({
              discoveryVersion: 1,
              servers: [
                {
                  projectName: "api",
                  port: 7171,
                  root: "/srv/api",
                  valid: true,
                  allowlistGroup: "agents",
                  url: "https://bee.tail.ts.net",
                },
              ],
            })
          : null,
      remoteExec,
    });
    expect(payload.servers).toEqual([
      {
        host: "bee",
        dnsName: "bee.tail.ts.net",
        projectName: "api",
        root: "/srv/api",
        valid: true,
        allowlistGroup: "agents",
        port: 7171,
        url: "https://bee.tail.ts.net",
        https: true,
      },
    ]);
    expect(remoteExec).not.toHaveBeenCalled();
  });

  it("keeps a peer that disabled discovery in the collapsed machine-failure results", async () => {
    const remoteExec = vi.fn(async () => {
      throw new Error("SSH should not run for a current peer endpoint");
    });
    const payload = await buildTailnetDiscoveryPayload(config(), {
      localRows: [],
      tailscaleStatus: async () =>
        JSON.stringify({
          Peer: { bee: { HostName: "bee", DNSName: "bee.tail.ts.net", Online: true } },
        }),
      httpDiscovery: async () =>
        JSON.stringify({ discoveryVersion: 1, disabled: true, servers: [] }),
      remoteExec,
    });
    expect(payload.servers).toEqual([
      {
        host: "bee",
        dnsName: "bee.tail.ts.net",
        unreachable: true,
        reason: "tailnet discovery is turned off on this machine",
      },
    ]);
    expect(remoteExec).not.toHaveBeenCalled();
  });
});
