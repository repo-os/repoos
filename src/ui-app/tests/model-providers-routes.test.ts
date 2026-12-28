/**
 * Routes for the Model providers tab (0327), exercised directly against a
 * minimal fake RouteContext (no full server boot). Pins:
 *
 *   - the registry response carries `hasKey` booleans and NEVER key material,
 *   - key saves land in the gitignored `.env` under the fixed env-var names
 *     and are immediately visible (process.env is updated in place),
 *   - an empty save clears the key,
 *   - link-only providers refuse key saves and usage fetches,
 *   - usage reads pass the stored key upstream as a bearer token and surface
 *     upstream failures as 502s with clean messages.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IncomingMessage } from "node:http";
import {
  getModelProviders,
  getModelProviderUsage,
  readProviderKey,
  setModelProviderKey,
} from "../../server/routes/model-providers.js";
import { loadConfig } from "../../core/config";
import type { RepoOSConfig } from "../../core/types.js";
import { DriverRegistrationStore } from "../../server/driver-registration.js";
import { grokBuildWakeDisabled, readGrokBuildWakeFailure } from "../../server/driver-wake.js";

// The route falls back to the coding agents' real auth stores (#0676). Stub
// that out so these route tests are deterministic on any machine; the real
// reader has its own suite (harness-auth.test.ts).
vi.mock("../../core/providers/harness-auth.js", () => ({
  readProviderKeyFromHarness: () => "",
}));

// The Muse usage branch spawns the real `muse` CLI. Stub the fetcher so no
// route test ever executes the machine's login session (review round 1) —
// the spawn itself is covered by `parseMuseUsage`/`fetchMuseUsage` unit tests
// in model-provider-spend.test.ts.
const { mockFetchMuseUsage } = vi.hoisted(() => ({ mockFetchMuseUsage: vi.fn() }));
vi.mock("../../core/providers/spend.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../core/providers/spend")>();
  return { ...actual, fetchMuseUsage: mockFetchMuseUsage };
});

const ENV_KEYS = [
  "REPOOS_OPENROUTER_API_KEY",
  "REPOOS_OPENCODE_GO_API_KEY",
  "REPOOS_DEEPINFRA_API_KEY",
  "TYPESAFE_API_KEY",
  "REPOOS_CLEF_FLASH_API_KEY",
  "REPOOS_GROK_BUILD_API_KEY",
] as const;
const tmpRoots: string[] = [];

// The `afterEach` below cleans up what a test itself sets — it does nothing
// for the very FIRST assertion in the file. If the process this test runs in
// (e.g. `repoos serve`'s own process, spawning this suite as a child during
// an MTD merge-gate check) already has one of these vars set — because a
// real `REPOOS_OPENROUTER_API_KEY`/`REPOOS_OPENCODE_GO_API_KEY` line exists
// in `.env` and `loadDotEnv()` set it on that parent process at boot — the
// child test process inherits it, and "prefers process.env over the
// boot-time config snapshot" fails deterministically expecting the
// config-only fallback while a real ambient value is actually present.
// Confirmed live: this reproduced identically on retry once real keys were
// added to `.env` for #0327, well after this suite (from #0327 itself)
// shipped with only the `afterEach` half of the isolation.
beforeEach(() => {
  for (const k of ENV_KEYS) delete process.env[k];
  mockFetchMuseUsage.mockReset();
});

afterEach(() => {
  for (const r of tmpRoots) rmSync(r, { recursive: true, force: true });
  tmpRoots.length = 0;
  for (const k of ENV_KEYS) delete process.env[k];
  vi.unstubAllGlobals();
});

function tmpRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), "repoos-mprov-"));
  tmpRoots.push(dir);
  return dir;
}

function makeRes(): { capture: { statusCode: number; body: any }; res: unknown } {
  const capture = {
    statusCode: 0,
    body: undefined as any,
  };
  const res = {
    writeHead: (status: number) => {
      capture.statusCode = status;
    },
    end: (data?: string) => {
      if (data) capture.body = JSON.parse(data);
    },
  };
  return { capture, res };
}

const makeReq = (): IncomingMessage =>
  ({
    [Symbol.asyncIterator]: async function* () {
      /* empty body */
    },
  }) as unknown as IncomingMessage;

const reqWithBody = (body: unknown): IncomingMessage =>
  ({
    [Symbol.asyncIterator]: async function* () {
      yield Buffer.from(JSON.stringify(body), "utf8");
    },
  }) as unknown as IncomingMessage;

function makeCtx(root: string): { config: RepoOSConfig } {
  return { config: loadConfig(root) };
}

describe("readProviderKey", () => {
  it("prefers process.env over the boot-time config snapshot", () => {
    const row = { envVar: "REPOOS_OPENROUTER_API_KEY", configKey: "openrouterApiKey" };
    const config = { modelProviders: { openrouterApiKey: "from-config" } } as RepoOSConfig;
    expect(readProviderKey(config, row as never)).toBe("from-config");
    process.env.REPOOS_OPENROUTER_API_KEY = "from-env";
    expect(readProviderKey(config, row as never)).toBe("from-env");
  });

  it("returns empty when nothing is set anywhere", () => {
    expect(
      readProviderKey(
        {} as RepoOSConfig,
        {
          envVar: "REPOOS_OPENROUTER_API_KEY",
          configKey: "openrouterApiKey",
        } as never,
        // Explicit empty harness store list — otherwise a dev machine with a
        // real pi/opencode login would legitimately return that key (#0676).
        [],
      ),
    ).toBe("");
  });
});

describe("GET /api/model-providers", () => {
  it("lists all provider rows with hasKey booleans and never any key material", async () => {
    const root = tmpRoot();
    process.env.REPOOS_OPENROUTER_API_KEY = "sk-or-v1-secret-value";
    const ctx = makeCtx(root);
    const { capture, res } = makeRes();
    await getModelProviders(ctx as never, makeReq(), res as never, {});
    expect(capture.statusCode).toBe(200);
    expect(capture.body.providers.map((p: { id: string }) => p.id)).toEqual([
      "openrouter",
      "jev",
      "clef-flash",
      "opencode-go",
      "cursor",
      "opencode-zen",
      "deepinfra",
      "claude-code",
      "qwen-code",
      "codex",
      "muse",
      "github-copilot",
      "antigravity",
      "kiro",
      "grok-build",
    ]);
    const openrouter = capture.body.providers.find((p: { id: string }) => p.id === "openrouter");
    expect(openrouter.hasKey).toBe(true);
    expect(openrouter.kind).toBe("live");
    const cursor = capture.body.providers.find((p: { id: string }) => p.id === "cursor");
    expect(cursor.hasKey).toBe(false);
    expect(cursor.kind).toBe("link");
    const deepinfra = capture.body.providers.find((p: { id: string }) => p.id === "deepinfra");
    expect(deepinfra.hasKey).toBe(false);
    expect(deepinfra.kind).toBe("live");
    expect(deepinfra.usesCliLogin).toBe(false);
    // Muse is the only live row with no key variable — it reads `muse login`.
    const muse = capture.body.providers.find((p: { id: string }) => p.id === "muse");
    expect(muse.kind).toBe("live");
    expect(muse.hasKey).toBe(false);
    expect(muse.usesCliLogin).toBe(true);
    expect(JSON.stringify(capture.body)).not.toContain("sk-or-v1-secret-value");
  });
});

describe("POST /api/model-providers/:id/key", () => {
  it("saves a Jev key to .env only and does not modify repoos.toml", async () => {
    const root = tmpRoot();
    const tomlBefore = '[model_routing]\nmode = "shadow"\nprovider = "jev"\n';
    writeFileSync(join(root, "repoos.toml"), tomlBefore);
    const ctx = makeCtx(root);
    const { capture, res } = makeRes();
    await setModelProviderKey(
      ctx as never,
      reqWithBody({ key: "sk-test-fake-0803-jev" }) as IncomingMessage,
      res as never,
      { param1: "jev" },
    );
    expect(capture.statusCode).toBe(200);
    expect(readFileSync(join(root, "repoos.toml"), "utf8")).toBe(tomlBefore);
    expect(readFileSync(join(root, ".env"), "utf8")).toContain(
      "TYPESAFE_API_KEY=sk-test-fake-0803-jev",
    );
    expect(process.env.TYPESAFE_API_KEY).toBe("sk-test-fake-0803-jev");
  });

  it("saves the key to .env under the fixed env var and updates process.env", async () => {
    const root = tmpRoot();
    const ctx = makeCtx(root);
    const { capture, res } = makeRes();
    await setModelProviderKey(
      ctx as never,
      reqWithBody({ key: "  sk-or-v1-abc  " }) as IncomingMessage,
      res as never,
      { param1: "openrouter" },
    );
    expect(capture.statusCode).toBe(200);
    expect(capture.body).toEqual({ ok: true, hasKey: true });
    expect(process.env.REPOOS_OPENROUTER_API_KEY).toBe("sk-or-v1-abc");
    expect(readFileSync(join(root, ".env"), "utf8")).toContain(
      "REPOOS_OPENROUTER_API_KEY=sk-or-v1-abc\n",
    );
    // The response must never echo the key back.
    expect(JSON.stringify(capture.body)).not.toContain("sk-or-v1-abc");
  });

  it("stores the Grok Build key without exporting it to child-process environment", async () => {
    const root = tmpRoot();
    const ctx = makeCtx(root);
    const { capture, res } = makeRes();
    await setModelProviderKey(
      ctx as never,
      reqWithBody({ key: "sk-test-fake-1385" }) as IncomingMessage,
      res as never,
      { param1: "grok-build" },
    );
    expect(capture.body).toEqual({ ok: true, hasKey: true });
    expect(readFileSync(join(root, ".env"), "utf8")).toContain(
      "REPOOS_GROK_BUILD_API_KEY=sk-test-fake-1385",
    );
    expect(process.env.REPOOS_GROK_BUILD_API_KEY).toBeUndefined();
    expect(JSON.stringify(capture.body)).not.toContain("sk-test-fake-1385");
  });

  it("disables a registered Grok wake when its key is cleared, and resumes only on replacement", async () => {
    const root = tmpRoot();
    new DriverRegistrationStore(root).register(
      "Grok Project",
      Date.now(),
      "grok-build:bc-00000000-0000-0000-0000-000000000001",
    );
    const reconcileDriverWake = vi.fn();
    const disableDriverWake = (message: string) => {
      const marker = join(root, ".repoos", "grok-build-wake-disabled.json");
      writeFileSync(marker, JSON.stringify({ disabled: true, message }));
    };
    const ctx = { ...makeCtx(root), reconcileDriverWake, disableDriverWake };
    await setModelProviderKey(
      ctx as never,
      reqWithBody({ key: "" }) as IncomingMessage,
      makeRes().res as never,
      { param1: "grok-build" },
    );
    expect(reconcileDriverWake).not.toHaveBeenCalled();
    expect(grokBuildWakeDisabled(root)).toBe(true);
    expect(readGrokBuildWakeFailure(root)).toContain("key is missing");
    await setModelProviderKey(
      ctx as never,
      reqWithBody({ key: "replacement-fake-key" }) as IncomingMessage,
      makeRes().res as never,
      { param1: "grok-build" },
    );
    expect(reconcileDriverWake).toHaveBeenCalledWith(true);
  });

  it("does not disable a command wake when the unused Grok key is cleared", async () => {
    const root = tmpRoot();
    new DriverRegistrationStore(root).register("cli driver", Date.now(), "command:test");
    const reconcileDriverWake = vi.fn();
    const disableDriverWake = vi.fn();
    const ctx = { ...makeCtx(root), reconcileDriverWake, disableDriverWake };
    await setModelProviderKey(
      ctx as never,
      reqWithBody({ key: "" }) as IncomingMessage,
      makeRes().res as never,
      { param1: "grok-build" },
    );
    expect(reconcileDriverWake).not.toHaveBeenCalled();
    expect(disableDriverWake).not.toHaveBeenCalled();
    expect(grokBuildWakeDisabled(root)).toBe(false);
  });

  it("replaces an existing key with exactly one line", async () => {
    const root = tmpRoot();
    const ctx = makeCtx(root);
    const res1 = makeRes();
    await setModelProviderKey(
      ctx as never,
      reqWithBody({ key: "first" }) as IncomingMessage,
      res1.res as never,
      {
        param1: "openrouter",
      },
    );
    const res2 = makeRes();
    await setModelProviderKey(
      ctx as never,
      reqWithBody({ key: "second" }) as IncomingMessage,
      res2.res as never,
      {
        param1: "openrouter",
      },
    );
    const env = readFileSync(join(root, ".env"), "utf8");
    expect(env).toContain("REPOOS_OPENROUTER_API_KEY=second");
    expect(env).not.toContain("first");
    expect(env.match(/REPOOS_OPENROUTER_API_KEY=/g)).toHaveLength(1);
    expect(process.env.REPOOS_OPENROUTER_API_KEY).toBe("second");
  });

  it("an empty key clears the line entirely", async () => {
    const root = tmpRoot();
    const ctx = makeCtx(root);
    await setModelProviderKey(
      ctx as never,
      reqWithBody({ key: "temp" }) as IncomingMessage,
      makeRes().res as never,
      {
        param1: "opencode-go",
      },
    );
    expect(existsSync(join(root, ".env"))).toBe(true);
    const res = makeRes();
    await setModelProviderKey(
      ctx as never,
      reqWithBody({ key: "" }) as IncomingMessage,
      res.res as never,
      {
        param1: "opencode-go",
      },
    );
    expect(res.capture.statusCode).toBe(200);
    expect(res.capture.body.hasKey).toBe(false);
    expect(readFileSync(join(root, ".env"), "utf8")).not.toContain("REPOOS_OPENCODE_GO_API_KEY");
    expect(process.env.REPOOS_OPENCODE_GO_API_KEY).toBeUndefined();
  });

  it("refuses key saves for link-only rows, unknown ids, and malformed payloads", async () => {
    const root = tmpRoot();
    const ctx = makeCtx(root);
    for (const [id, body, expected] of [
      ["opencode-zen", { key: "x" }, 400],
      ["cursor", { key: "x" }, 400],
      ["github-copilot", { key: "x" }, 400],
      ["nope", { key: "x" }, 404],
      ["openrouter", { key: 42 }, 400],
      ["openrouter", {}, 400],
    ] as const) {
      const { capture, res } = makeRes();
      await setModelProviderKey(ctx as never, reqWithBody(body) as IncomingMessage, res as never, {
        param1: id,
      });
      expect(capture.statusCode, `${id} ${JSON.stringify(body)}`).toBe(expected);
    }
    expect(existsSync(join(root, ".env"))).toBe(false);
  });

  it("refuses a key save for Muse — the row reads `muse login`, not a pasted key", async () => {
    const root = tmpRoot();
    const ctx = makeCtx(root);
    const { capture, res } = makeRes();
    await setModelProviderKey(
      ctx as never,
      reqWithBody({ key: "x" }) as IncomingMessage,
      res as never,
      {
        param1: "muse",
      },
    );
    expect(capture.statusCode).toBe(400);
    expect(capture.body.error).toContain("muse login");
    expect(existsSync(join(root, ".env"))).toBe(false);
  });

  it("rejects an overlong value without touching .env", async () => {
    const root = tmpRoot();
    const ctx = makeCtx(root);
    const { capture, res } = makeRes();
    await setModelProviderKey(
      ctx as never,
      reqWithBody({ key: "x".repeat(501) }) as IncomingMessage,
      res as never,
      {
        param1: "openrouter",
      },
    );
    expect(capture.statusCode).toBe(400);
    expect(existsSync(join(root, ".env"))).toBe(false);
  });

  it("explains a key pasted across several lines and never writes it", async () => {
    const root = tmpRoot();
    const ctx = makeCtx(root);
    const { capture, res } = makeRes();
    await setModelProviderKey(
      ctx as never,
      reqWithBody({ key: "sk-test-fake-0803\nREPOOS_OTHER=1" }) as IncomingMessage,
      res as never,
      { param1: "openrouter" },
    );
    expect(capture.statusCode).toBe(400);
    expect(capture.body.error).toBe(
      "That doesn't look like a valid OpenRouter key — it spans more than one line. Paste the key again as a single line.",
    );
    expect(existsSync(join(root, ".env"))).toBe(false);
  });

  it("answers a failed .env write with a plain-English next step and no path", async () => {
    const root = tmpRoot();
    // The repo folder does not exist, so the .env write fails.
    const ctx = { config: loadConfig(root) };
    ctx.config.root = join(root, "missing-repo");
    const { capture, res } = makeRes();
    await setModelProviderKey(
      ctx as never,
      reqWithBody({ key: "sk-test-fake-0803" }) as IncomingMessage,
      res as never,
      { param1: "openrouter" },
    );
    expect(capture.statusCode).toBe(500);
    expect(capture.body.error).toBe(
      "Could not write the key to .env. Check that the repo folder is writable, then try again.",
    );
    expect(JSON.stringify(capture.body)).not.toContain("missing-repo");
  });
});

describe("GET /api/model-providers/:id/usage", () => {
  it("404s unknown ids and refuses link-only rows before touching any key", async () => {
    const root = tmpRoot();
    const ctx = makeCtx(root);
    const r404 = makeRes();
    await getModelProviderUsage(ctx as never, makeReq(), r404.res as never, { param1: "nope" });
    expect(r404.capture.statusCode).toBe(404);
    const rLink = makeRes();
    await getModelProviderUsage(ctx as never, makeReq(), rLink.res as never, {
      param1: "opencode-zen",
    });
    expect(rLink.capture.statusCode).toBe(400);
    expect(rLink.capture.body.error).toContain("dashboard");
  });

  it("400s when no key is saved yet", async () => {
    const ctx = makeCtx(tmpRoot());
    const { capture, res } = makeRes();
    await getModelProviderUsage(ctx as never, makeReq(), res as never, { param1: "openrouter" });
    expect(capture.statusCode).toBe(400);
    expect(capture.body.error).toContain("No OpenRouter API key saved yet");
  });

  it("serves Muse usage with no saved key — never the missing-key 400", async () => {
    mockFetchMuseUsage.mockResolvedValue({
      tier: "Muse Code Everyday Usage",
      windows: [
        {
          id: "window",
          label: "Current window",
          usedPct: 18,
          usedUsd: null,
          limitUsd: null,
          resetsAt: "2026-12-06T04:30:08.000Z",
        },
      ],
      unrecognized: false,
    });
    const ctx = makeCtx(tmpRoot());
    const { capture, res } = makeRes();
    await getModelProviderUsage(ctx as never, makeReq(), res as never, { param1: "muse" });
    // The pasted-key refusal must not fire — the Muse branch runs before the
    // key lookup, which was the #1042 ordering bug.
    expect(mockFetchMuseUsage).toHaveBeenCalledTimes(1);
    expect(capture.statusCode).toBe(200);
    expect(capture.body.kind).toBe("muse");
    expect(capture.body.tier).toBe("Muse Code Everyday Usage");
    expect(capture.body.windows).toHaveLength(1);
  });

  it("returns an actionable Muse login message as a successful empty usage result", async () => {
    mockFetchMuseUsage.mockRejectedValue(
      new Error("muse usage: not logged in: run `muse login` first"),
    );
    const ctx = makeCtx(tmpRoot());
    const { capture, res } = makeRes();
    await getModelProviderUsage(ctx as never, makeReq(), res as never, { param1: "muse" });
    expect(capture.statusCode).toBe(200);
    expect(capture.body).toMatchObject({
      kind: "muse",
      tier: null,
      windows: [],
      unrecognized: false,
      reason: "usage_unavailable",
      hint: "muse usage: not logged in: run `muse login` first",
      message: "muse usage: not logged in: run `muse login` first",
    });
  });

  it("renders GitHub Copilot as a link row with no scope in the payload (#0629)", async () => {
    const root = tmpRoot();
    process.env.REPOOS_GITHUB_COPILOT_TOKEN = "ghp-secret-value";
    process.env.REPOOS_GITHUB_COPILOT_SCOPE = "org:acme";
    const ctx = makeCtx(root);
    const { capture, res } = makeRes();
    await getModelProviders(ctx as never, makeReq(), res as never, {});
    expect(capture.statusCode).toBe(200);
    const copilot = capture.body.providers.find((p: { id: string }) => p.id === "github-copilot");
    expect(copilot.kind).toBe("link");
    expect(copilot.hasKey).toBe(false);
    expect(copilot.scope).toBeUndefined();
    expect(copilot.dashboardUrl).toBe("https://github.com/settings/copilot");
    const deepinfra = capture.body.providers.find((p: { id: string }) => p.id === "deepinfra");
    expect(deepinfra.kind).toBe("live");
    expect(deepinfra.hasKey).toBe(false);
    expect(deepinfra.scope).toBeUndefined();
    // Even a stale env var must never surface as key material or scope.
    expect(JSON.stringify(capture.body)).not.toContain("ghp-secret-value");
    expect(JSON.stringify(capture.body)).not.toContain("org:acme");
  });

  it("sends the stored key upstream as a bearer token and returns the parsed spend", async () => {
    const root = tmpRoot();
    process.env.REPOOS_OPENROUTER_API_KEY = "sk-or-v1-live";
    const fn = vi.fn(async (url: string) => {
      const path = String(url).replace("https://openrouter.ai/api/v1", "");
      const bodies: Record<string, unknown> = {
        "/credits": { data: { total_credits: 50, total_usage: 20 } },
        "/key": { data: { usage_daily: 2.5, usage_weekly: 8, usage_monthly: 12, limit: 20 } },
      };
      return {
        ok: true,
        status: 200,
        headers: { get: () => "application/json" },
        json: async () => bodies[path],
      } as unknown as Response;
    });
    vi.stubGlobal("fetch", fn);
    const ctx = makeCtx(root);
    const { capture, res } = makeRes();
    await getModelProviderUsage(ctx as never, makeReq(), res as never, { param1: "openrouter" });
    expect(capture.statusCode).toBe(200);
    expect(capture.body.kind).toBe("openrouter");
    expect(capture.body.credits.remaining).toBe(30);
    expect(capture.body.key.usageMonthly).toBe(12);
    expect(capture.body.key.limit).toBe(20);
    const calls = fn.mock.calls as unknown as [string, RequestInit][];
    expect(calls).toHaveLength(2);
    for (const [, opts] of calls) {
      expect((opts.headers as Record<string, string>).Authorization).toBe("Bearer sk-or-v1-live");
    }
  });

  it("surfaces an upstream rejection as a 502 with a plain-English next step", async () => {
    const root = tmpRoot();
    process.env.REPOOS_OPENCODE_GO_API_KEY = "zen-key";
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          ({
            ok: false,
            status: 401,
            headers: { get: () => "application/json" },
            json: async () => ({
              type: "error",
              error: { type: "AuthError", message: "Missing API key." },
            }),
          }) as unknown as Response,
      ),
    );
    const ctx = makeCtx(root);
    const { capture, res } = makeRes();
    await getModelProviderUsage(ctx as never, makeReq(), res as never, { param1: "opencode-go" });
    expect(capture.statusCode).toBe(502);
    expect(capture.body.error).toBe(
      "opencode rejected the API key. Check the key was copied in full, then use Replace key to paste it again.",
    );
  });
});

describe("DeepInfra usage routes (#0625) and the reverted Copilot row (#0629)", () => {
  function stubFetchByPath(
    paths: Record<string, { status?: number; body: unknown }>,
  ): ReturnType<typeof vi.fn> {
    const fn = vi.fn(async (url: string) => {
      const path = String(url).split("?")[0];
      // Exact match on the stripped path — a substring match would let the
      // "/user" key also answer "/users/<login>/..." requests.
      const hit = Object.entries(paths).find(([p]) => path.endsWith(p));
      if (!hit) throw new Error(`unexpected fetch ${url} (allowed: ${Object.keys(paths)})`);
      return {
        ok: (hit[1].status ?? 200) < 400,
        status: hit[1].status ?? 200,
        headers: { get: () => "application/json" },
        json: async () => hit[1].body,
      } as unknown as Response;
    });
    vi.stubGlobal("fetch", fn);
    return fn;
  }

  it("returns parsed DeepInfra spend with cents converted to dollars", async () => {
    const root = tmpRoot();
    process.env.REPOOS_DEEPINFRA_API_KEY = "di-live";
    stubFetchByPath({
      "/payment/checklist": { body: { stripe_balance: -20, recent: 5, limit: 100 } },
      "/payment/usage": {
        body: { months: [{ period: "2026.10", total_cost: 500 }], initial_month: "2025.01" },
      },
    });
    const ctx = makeCtx(root);
    const { capture, res } = makeRes();
    await getModelProviderUsage(ctx as never, makeReq(), res as never, { param1: "deepinfra" });
    expect(capture.statusCode).toBe(200);
    expect(capture.body.kind).toBe("deepinfra");
    expect(capture.body.checklist.availableUsd).toBe(15);
    expect(capture.body.usage[0].totalUsd).toBe(5);
  });

  it("surfaces a DeepInfra rejection as a 502 with the upstream message", async () => {
    const root = tmpRoot();
    process.env.REPOOS_DEEPINFRA_API_KEY = "di-live";
    stubFetchByPath({
      "/payment/checklist": { status: 401, body: { detail: "Unauthorized" } },
      "/payment/usage": { status: 401, body: { detail: "Unauthorized" } },
    });
    const ctx = makeCtx(root);
    const { capture, res } = makeRes();
    await getModelProviderUsage(ctx as never, makeReq(), res as never, { param1: "deepinfra" });
    expect(capture.statusCode).toBe(502);
    expect(capture.body.error).toBeTruthy();
  });

  it("refuses a Copilot usage fetch — the reverted link row has no live path (#0629)", async () => {
    const root = tmpRoot();
    process.env.REPOOS_GITHUB_COPILOT_TOKEN = "ghp-stale";
    const ctx = makeCtx(root);
    const { capture, res } = makeRes();
    await getModelProviderUsage(ctx as never, makeReq(), res as never, {
      param1: "github-copilot",
    });
    expect(capture.statusCode).toBe(400);
    expect(capture.body.error).toContain("dashboard link-out");
  });

  it("returns a clear no-spend-API response for Grok Build driver wake", async () => {
    const root = tmpRoot();
    const ctx = makeCtx(root);
    const { capture, res } = makeRes();
    await getModelProviderUsage(ctx as never, makeReq(), res as never, {
      param1: "grok-build",
    });
    expect(capture.statusCode).toBe(400);
    expect(capture.body.error).toContain("has no spend API");
    expect(capture.body.error).toContain("driver wakes");
  });
});
