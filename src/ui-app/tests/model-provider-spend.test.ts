/**
 * Core parsers + fetchers for the Model providers tab (0327).
 *
 * The parsers are pinned against the documented upstream shapes — OpenRouter
 * `GET /credits` + `GET /key` (openrouter.ai/docs/api-reference), and the
 * opencode Go `GET /zen/go/v1/usage` endpoint, which has NO published schema,
 * so the parser is pinned against the plausible window shapes it accepts and
 * — critically — against shapes it must NOT mistake for windows (a bare
 * `{ cost }` object must not become a row). Muse's `usage --json` shape is
 * pinned against a live 2026-11-06 capture the same way.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MODEL_PROVIDERS,
  fetchDeepInfraSpend,
  fetchMuseUsage,
  fetchOpenCodeGoUsage,
  fetchOpenRouterSpend,
  modelProviderById,
  parseDeepInfraChecklist,
  parseDeepInfraUsage,
  parseMuseUsage,
  parseOpenCodeGoUsage,
  parseOpenRouterCredits,
  parseOpenRouterKey,
} from "../../core/providers/spend";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("MODEL_PROVIDERS registry", () => {
  it("lists live providers followed by dashboard-only providers", () => {
    expect(MODEL_PROVIDERS.map((p) => p.id)).toEqual([
      "grok-build",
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
    ]);
  });

  it("marks keyed providers live with env vars; the rest as link-outs", () => {
    expect(modelProviderById("grok-build")).toMatchObject({
      kind: "live",
      envVar: "REPOOS_GROK_BUILD_API_KEY",
      hasUsageApi: false,
    });
    const openrouter = modelProviderById("openrouter")!;
    expect(openrouter.kind).toBe("live");
    expect(openrouter.envVar).toBe("REPOOS_OPENROUTER_API_KEY");
    const jev = modelProviderById("jev")!;
    expect(jev.kind).toBe("live");
    expect(jev.envVar).toBe("TYPESAFE_API_KEY");
    const clef = modelProviderById("clef-flash")!;
    expect(clef.kind).toBe("live");
    expect(clef.envVar).toBe("REPOOS_CLEF_FLASH_API_KEY");
    const go = modelProviderById("opencode-go")!;
    expect(go.kind).toBe("live");
    expect(go.envVar).toBe("REPOOS_OPENCODE_GO_API_KEY");
    const deepinfra = modelProviderById("deepinfra")!;
    expect(deepinfra.kind).toBe("live");
    expect(deepinfra.envVar).toBe("REPOOS_DEEPINFRA_API_KEY");
    for (const id of [
      "cursor",
      "opencode-zen",
      "claude-code",
      "qwen-code",
      "codex",
      "github-copilot",
      "antigravity",
      "kiro",
    ]) {
      const row = modelProviderById(id)!;
      expect(row.kind).toBe("link");
      expect(row.envVar).toBeNull();
      expect(row.dashboardUrl).toMatch(/^https:\/\//);
    }
    // GitHub deprecated the personal-account billing endpoints the #0625
    // integration used — Copilot is a link-out again, never a keyed provider.
    const copilot = modelProviderById("github-copilot")!;
    expect(copilot.kind).toBe("link");
    expect(copilot.dashboardUrl).toBe("https://github.com/settings/copilot");
    expect(copilot.envVar).toBeNull();
    expect(copilot.configKey).toBeNull();
    expect(copilot.note).toMatch(/no public api/i);
  });

  it("lists Muse as a live CLI-login row with no key to save", () => {
    const muse = modelProviderById("muse")!;
    expect(muse.kind).toBe("live");
    expect(muse.envVar).toBeNull();
    expect(muse.configKey).toBeNull();
    expect(muse.dashboardUrl).toBe("https://dev.meta.ai/docs/muse-code");
    expect(muse.note).toMatch(/muse login/i);
  });
});

describe("parseDeepInfraChecklist", () => {
  it("derives remaining prepaid credits from stripe_balance and recent usage", () => {
    const parsed = parseDeepInfraChecklist({
      stripe_balance: -12.34,
      recent: 3.2,
      limit: 50,
      suspended: false,
    })!;
    expect(parsed.availableUsd).toBe(9.14);
    expect(parsed.owedUsd).toBeNull();
    expect(parsed.recentUsd).toBe(3.2);
    expect(parsed.limitUsd).toBe(50);
  });

  it("matches DeepInfra's prepaid credits example using the checklist fields", () => {
    const parsed = parseDeepInfraChecklist({ stripe_balance: -9.94, recent: 7.13 })!;
    expect(parsed.availableUsd).toBe(2.81);
  });

  it("reports zero prepaid credits when the checklist balance is zero", () => {
    const parsed = parseDeepInfraChecklist({ stripe_balance: 0, recent: 0 })!;
    expect(parsed.availableUsd).toBe(0);
    expect(parsed.owedUsd).toBeNull();
  });

  it("treats a positive stripe_balance as money owed, never as balance", () => {
    const parsed = parseDeepInfraChecklist({
      stripe_balance: 7.5,
      recent: 0,
      limit: null,
      suspended: false,
    })!;
    expect(parsed.availableUsd).toBe(0);
    expect(parsed.owedUsd).toBe(7.5);
  });

  it("returns null for a 200 body missing the required numeric fields", () => {
    expect(parseDeepInfraChecklist({})).toBeNull();
    expect(parseDeepInfraChecklist({ stripe_balance: 0 })).toBeNull();
    expect(parseDeepInfraChecklist({ recent: 0 })).toBeNull();
    expect(parseDeepInfraChecklist(null)).toBeNull();
    expect(parseDeepInfraChecklist("<html>gateway</html>")).toBeNull();
  });

  it("converts scoped credits from cents to dollars and passes the suspend reason", () => {
    const parsed = parseDeepInfraChecklist({
      stripe_balance: 0,
      recent: 0,
      limit: null,
      suspended: true,
      suspend_reason: "balance",
      scoped_credits: [
        { name: "Llama launch", granted_cents: 1000, remaining_cents: 250, expired: false },
        { name: "Old promo", granted_cents: 500, remaining_cents: 500, expired: true },
      ],
    })!;
    expect(parsed.suspendReason).toBe("balance");
    expect(parsed.scopedCredits).toHaveLength(2);
    expect(parsed.scopedCredits[0]).toEqual({
      name: "Llama launch",
      grantedUsd: 10,
      remainingUsd: 2.5,
      expired: false,
    });
    expect(parsed.scopedCredits[1].expired).toBe(true);
  });
});

describe("parseDeepInfraUsage", () => {
  it("converts total_cost from cents to dollars and keeps the period", () => {
    const parsed = parseDeepInfraUsage({
      months: [
        { period: "2026.10", total_cost: 1250 },
        { period: "2026.09", total_cost: 400 },
      ],
    });
    expect(parsed.unrecognized).toBe(false);
    expect(parsed.months).toEqual([
      { period: "2026.10", totalUsd: 12.5 },
      { period: "2026.09", totalUsd: 4 },
    ]);
  });

  it("reports unrecognized when months is missing, and tolerates null costs", () => {
    expect(parseDeepInfraUsage({ months: "nope" })).toEqual({ months: [], unrecognized: true });
    const parsed = parseDeepInfraUsage({ months: [{ period: "2026.10" }] });
    expect(parsed.months).toEqual([{ period: "2026.10", totalUsd: null }]);
  });
});

describe("fetchDeepInfraSpend", () => {
  function stubFetch(
    routes: Record<string, { status?: number; body: unknown }>,
  ): ReturnType<typeof vi.fn> {
    const fn = vi.fn(async (url: string) => {
      const path = String(url).replace("https://api.deepinfra.com", "").split("?")[0];
      const hit = routes[path];
      if (!hit) throw new Error(`unexpected URL ${url}`);
      return {
        ok: (hit.status ?? 200) < 400,
        status: hit.status ?? 200,
        headers: { get: () => "application/json" },
        json: async () => hit.body,
      } as unknown as Response;
    });
    vi.stubGlobal("fetch", fn);
    return fn;
  }

  it("fetches checklist and a two-month usage range at the documented root paths", async () => {
    const fn = stubFetch({
      "/payment/checklist": { body: { stripe_balance: -20, recent: 5, limit: 100 } },
      "/payment/usage": {
        body: { months: [{ period: "2026.10", total_cost: 500 }], initial_month: "2025.01" },
      },
    });
    const spend = await fetchDeepInfraSpend("di-key");
    expect(spend.checklist?.availableUsd).toBe(15);
    expect(spend.usage?.[0].totalUsd).toBe(5);
    const calls = fn.mock.calls as unknown as [string, RequestInit][];
    expect(calls).toHaveLength(2);
    expect(calls[0][0]).toBe("https://api.deepinfra.com/payment/checklist");
    expect(calls[1][0]).toMatch(
      /^https:\/\/api\.deepinfra\.com\/payment\/usage\?from=\d{4}\.\d{2}&to=\d{4}\.\d{2}$/,
    );
    for (const [, opts] of calls) {
      expect((opts.headers as Record<string, string>).Authorization).toBe("Bearer di-key");
    }
  });

  it("isolates a checklist refusal: usage still renders", async () => {
    stubFetch({
      "/payment/checklist": { status: 401, body: { detail: "Unauthorized" } },
      "/payment/usage": { body: { months: [{ period: "2026.10", total_cost: 100 }] } },
    });
    const spend = await fetchDeepInfraSpend("di-key");
    expect(spend.checklist).toBeNull();
    expect(spend.checklistError).toBeTruthy();
    expect(spend.usage?.[0].totalUsd).toBe(1);
    expect(spend.usageError).toBeNull();
  });

  it("treats a malformed 200 body as an unrecognized-format error, not dashes", async () => {
    stubFetch({
      "/payment/checklist": { body: { unexpected: "shape" } },
      "/payment/usage": { body: { months: "nope" } },
    });
    const spend = await fetchDeepInfraSpend("di-key");
    expect(spend.checklist).toBeNull();
    expect(spend.checklistError).toContain("doesn't recognize");
    expect(spend.usage).toBeNull();
    expect(spend.usageError).toContain("doesn't recognize");
  });
});

describe("parseOpenRouterCredits", () => {
  it("parses the documented shape and computes remaining", () => {
    expect(parseOpenRouterCredits({ data: { total_credits: 100.5, total_usage: 25.75 } })).toEqual({
      totalCredits: 100.5,
      totalUsage: 25.75,
      remaining: 74.75,
    });
  });

  it("yields nulls (not NaN) for missing or malformed fields", () => {
    expect(parseOpenRouterCredits({ data: {} })).toEqual({
      totalCredits: null,
      totalUsage: null,
      remaining: null,
    });
    expect(parseOpenRouterCredits({ data: { total_credits: "12", total_usage: null } })).toEqual({
      totalCredits: null,
      totalUsage: null,
      remaining: null,
    });
    expect(parseOpenRouterCredits(null)).toEqual({
      totalCredits: null,
      totalUsage: null,
      remaining: null,
    });
  });
});

describe("parseOpenRouterKey", () => {
  it("parses the documented key-info shape", () => {
    const info = parseOpenRouterKey({
      data: {
        label: "sk-or-v1-au7...890",
        usage: 25.5,
        usage_daily: 25.5,
        usage_weekly: 25.5,
        usage_monthly: 25.5,
        limit: 100,
        limit_remaining: 74.5,
        limit_reset: "monthly",
        rate_limit: { requests: 1000, interval: "1h" },
      },
    });
    expect(info.label).toBe("sk-or-v1-au7...890");
    expect(info.usageDaily).toBe(25.5);
    expect(info.usageWeekly).toBe(25.5);
    expect(info.usageMonthly).toBe(25.5);
    expect(info.limit).toBe(100);
    expect(info.limitRemaining).toBe(74.5);
    expect(info.rateLimit).toEqual({ requests: 1000, interval: "1h" });
  });

  it("tolerates a missing rate_limit and a null (unset) spend limit", () => {
    const info = parseOpenRouterKey({ data: { usage_daily: 1.25, limit: null } });
    expect(info.rateLimit).toBeNull();
    expect(info.limit).toBeNull();
    expect(info.usageDaily).toBe(1.25);
  });
});

describe("parseOpenCodeGoUsage", () => {
  it("parses a top-level windows array with dollar used/limit", () => {
    const parsed = parseOpenCodeGoUsage({
      windows: [
        { id: "five_hour", used: 3.2, limit: 12, resets_at: "2026-09-05T12:00:00Z" },
        { id: "weekly", used: 8, limit: 30 },
        { id: "monthly", used: 10, limit: 60 },
      ],
    });
    expect(parsed.unrecognized).toBe(false);
    expect(parsed.windows).toHaveLength(3);
    expect(parsed.windows[0].label).toBe("5-hour window");
    expect(parsed.windows[0].usedPct).toBeCloseTo(26.6667, 3);
    expect(parsed.windows[0].usedUsd).toBe(3.2);
    expect(parsed.windows[0].limitUsd).toBe(12);
    expect(parsed.windows[0].resetsAt).toBe("2026-09-05T12:00:00.000Z");
    expect(parsed.windows[1].label).toBe("Weekly window");
    expect(parsed.windows[2].usedPct).toBeCloseTo(16.6667, 3);
  });

  it("parses windows nested under data and usage, with percent-style fields", () => {
    const parsed = parseOpenCodeGoUsage({
      data: {
        usage: {
          five_hour: { utilization: 0.27 },
          weekly: { used_percent: 45.5 },
          monthly: { percent: 12 },
        },
      },
    });
    expect(parsed.unrecognized).toBe(false);
    expect(parsed.windows.map((w) => [w.id, w.usedPct])).toEqual([
      ["five_hour", 27],
      ["weekly", 45.5],
      ["monthly", 12],
    ]);
  });

  it("parses a windows array nested under data", () => {
    const parsed = parseOpenCodeGoUsage({
      data: { windows: [{ type: "weekly", percent: 30, label: "This week" }] },
    });
    expect(parsed.unrecognized).toBe(false);
    expect(parsed.windows[0].label).toBe("This week");
    expect(parsed.windows[0].usedPct).toBe(30);
  });

  it("reports unrecognized for shapes with no window data", () => {
    expect(parseOpenCodeGoUsage({ foo: "bar" })).toEqual({ windows: [], unrecognized: true });
    expect(parseOpenCodeGoUsage(null)).toEqual({ windows: [], unrecognized: true });
  });

  it("does not mistake a bare cost/token object for a usage window", () => {
    const parsed = parseOpenCodeGoUsage({
      data: { usage: { cost: 0.05, input_tokens: 1000, output_tokens: 200 } },
    });
    expect(parsed.unrecognized).toBe(true);
    expect(parsed.windows).toEqual([]);
  });
});

describe("fetchOpenRouterSpend", () => {
  function stubFetch(
    routes: Record<string, { status?: number; body: unknown }>,
  ): ReturnType<typeof vi.fn> {
    const fn = vi.fn(async (url: string) => {
      const path = String(url).replace("https://openrouter.ai/api/v1", "");
      const hit = routes[path];
      if (!hit) throw new Error(`unexpected URL ${url}`);
      return {
        ok: (hit.status ?? 200) < 400,
        status: hit.status ?? 200,
        headers: { get: () => "application/json" },
        json: async () => hit.body,
      } as unknown as Response;
    });
    vi.stubGlobal("fetch", fn);
    return fn;
  }

  it("fetches both endpoints in parallel with the bearer key", async () => {
    const fn = stubFetch({
      "/credits": { body: { data: { total_credits: 100.5, total_usage: 25.75 } } },
      "/key": {
        body: {
          data: { label: "main key", usage_daily: 1, usage_weekly: 2, usage_monthly: 3 },
        },
      },
    });
    const spend = await fetchOpenRouterSpend("sk-or-v1-test");
    expect(spend.credits?.remaining).toBe(74.75);
    expect(spend.creditsError).toBeNull();
    expect(spend.key?.label).toBe("main key");
    expect(spend.keyError).toBeNull();
    const calls = fn.mock.calls as unknown as [string, RequestInit][];
    for (const [, opts] of calls) {
      expect((opts.headers as Record<string, string>).Authorization).toBe("Bearer sk-or-v1-test");
    }
  });

  it("isolates a per-endpoint failure: key data survives a credits refusal", async () => {
    stubFetch({
      "/credits": {
        status: 403,
        body: { error: { code: 403, message: "Only management keys can perform this operation" } },
      },
      "/key": { body: { data: { usage_daily: 1.5 } } },
    });
    const spend = await fetchOpenRouterSpend("sk-or-v1-test");
    expect(spend.credits).toBeNull();
    expect(spend.creditsError).toBe("Only management keys can perform this operation");
    expect(spend.key?.usageDaily).toBe(1.5);
    expect(spend.keyError).toBeNull();
  });

  it("explains a rejected key in plain English with the next step", async () => {
    stubFetch({
      "/credits": { status: 401, body: { error: { code: 401, message: "Invalid key" } } },
      "/key": { status: 401, body: { error: { code: 401, message: "Invalid key" } } },
    });
    const spend = await fetchOpenRouterSpend("bad-key");
    expect(spend.credits).toBeNull();
    expect(spend.key).toBeNull();
    const rejected =
      "OpenRouter rejected the API key. Check the key was copied in full, then use Replace key to paste it again.";
    expect(spend.creditsError).toBe(rejected);
    expect(spend.keyError).toBe(rejected);
  });
});

describe("fetchOpenCodeGoUsage", () => {
  function stubOnce(status: number, body: unknown, contentType = "application/json"): void {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          ({
            ok: status < 400,
            status,
            headers: { get: () => contentType },
            json: async () => body,
          }) as unknown as Response,
      ),
    );
  }

  it("parses a windows response", async () => {
    stubOnce(200, {
      windows: [{ id: "monthly", used: 10, limit: 60 }],
    });
    const usage = await fetchOpenCodeGoUsage("zen-key");
    expect(usage.windows).toHaveLength(1);
    expect(usage.windows[0].id).toBe("monthly");
    expect(usage.unrecognized).toBe(false);
  });

  it("throws a clean message when the key is rejected", async () => {
    stubOnce(401, { type: "error", error: { type: "AuthError", message: "Missing API key." } });
    await expect(fetchOpenCodeGoUsage("bad")).rejects.toThrow(
      "opencode rejected the API key. Check the key was copied in full, then use Replace key to paste it again.",
    );
  });

  it("throws on upstream errors and non-JSON responses", async () => {
    // With no upstream message to surface, the generic fallback is used.
    stubOnce(500, { status: "error" });
    await expect(fetchOpenCodeGoUsage("k")).rejects.toThrow("opencode Go API returned 500");
    // A top-level `message` (GitHub's error shape) is surfaced as-is.
    stubOnce(500, { message: "boom" });
    await expect(fetchOpenCodeGoUsage("k")).rejects.toThrow("boom");
    stubOnce(200, "<html>blocked</html>", "text/html");
    await expect(fetchOpenCodeGoUsage("k")).rejects.toThrow(
      "opencode Go returned a non-JSON response",
    );
  });

  it("maps network failure to a clear message", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Promise.reject(new Error("ECONNREFUSED"))),
    );
    await expect(fetchOpenCodeGoUsage("k")).rejects.toThrow(
      "The opencode Go usage API could not be reached. Check your internet connection, then press Retry.",
    );
  });
});

describe("parseMuseUsage", () => {
  // Live capture: `muse usage --json` on 2026-11-06 against muse 1.x.
  const live = {
    schemaVersion: 1,
    allowance: {
      tier: "Muse Code Everyday Usage",
      window: { usedPercent: 18, resetsAtMs: 1793967008000 },
      weekly: { usedPercent: 18, resetsAtMs: 1794182400000 },
      asOfMs: 1793962857860,
      source: "mint",
    },
    reason: null,
    hint: null,
  };

  it("parses the live allowance into tier plus rolling windows", () => {
    const usage = parseMuseUsage(live);
    expect(usage.unrecognized).toBe(false);
    expect(usage.tier).toBe("Muse Code Everyday Usage");
    expect(usage.windows.map((w) => w.id)).toEqual(["window", "weekly"]);
    expect(usage.windows[0].label).toBe("Current window");
    expect(usage.windows[0].usedPct).toBe(18);
    expect(usage.windows[0].resetsAt).toBe(new Date(1793967008000).toISOString());
    expect(usage.windows[1].label).toBe("Weekly");
    // Muse never reports dollars — the Go window shape stays null there.
    expect(usage.windows[0].usedUsd).toBeNull();
    expect(usage.windows[0].limitUsd).toBeNull();
  });

  it("treats a missing allowance as unrecognized rather than a window", () => {
    expect(parseMuseUsage(null)).toEqual({
      tier: null,
      windows: [],
      unrecognized: true,
      reason: null,
      hint: null,
      message: null,
    });
    expect(parseMuseUsage({ allowance: null })).toEqual({
      tier: null,
      windows: [],
      unrecognized: true,
      reason: null,
      hint: null,
      message: null,
    });
    const noUsage = parseMuseUsage({
      allowance: null,
      reason: "server_sent_no_usage",
      hint: "No usage data yet.",
    });
    expect(noUsage).toMatchObject({
      unrecognized: false,
      reason: "server_sent_no_usage",
      hint: "No usage data yet.",
      message: "No usage data yet.",
    });
    // A bare cost object must not become a row — same rule as the Go parser.
    expect(parseMuseUsage({ allowance: { tier: "x", cost: 0.05 } }).unrecognized).toBe(true);
  });

  it("accepts a future window key shaped like a window", () => {
    const usage = parseMuseUsage({
      allowance: { tier: "t", monthly: { usedPercent: 55, resetsAtMs: 1794182400000 } },
    });
    expect(usage.unrecognized).toBe(false);
    expect(usage.message).toBeNull();
    expect(usage.windows).toHaveLength(1);
    expect(usage.windows[0].id).toBe("monthly");
  });
});

describe("fetchMuseUsage", () => {
  it("maps a missing CLI to the install-then-login message", async () => {
    const savedPath = process.env.PATH;
    // An empty PATH makes the `muse` spawn fail with ENOENT on POSIX.
    process.env.PATH = "";
    try {
      await expect(fetchMuseUsage()).rejects.toThrow("Muse CLI is not on PATH");
    } finally {
      process.env.PATH = savedPath;
    }
  });
});
