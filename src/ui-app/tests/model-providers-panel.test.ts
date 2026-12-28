/**
 * Component tests for ModelProvidersPanel.vue (0327): provider rows must
 * render with the right affordances — dashboard link-outs for providers with
 * no public individual usage API, an inline key form for live providers
 * without a saved key, and live figures for the ones with — and the key
 * save/clear flow must hit the right endpoints and never put key material
 * into the DOM.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { nextTick } from "vue";
import ModelProvidersPanel from "../src/components/ModelProvidersPanel.vue";
import { useRepoStore } from "../src/stores/repo";
import type { ModelProvidersResponse } from "../src/types";

function providersFixture(
  over: (Partial<ModelProvidersResponse["providers"][number]> | undefined)[] = [],
) {
  const base: ModelProvidersResponse["providers"] = [
    {
      id: "openrouter",
      label: "OpenRouter",
      kind: "live",
      dashboardUrl: "https://openrouter.ai/credits",
      note: "Credit balance, daily/weekly/monthly spend and rate limits.",
      hasKey: false,
    },
    {
      id: "opencode-go",
      label: "opencode Go",
      kind: "live",
      dashboardUrl: "https://opencode.ai/auth",
      note: "Rolling usage windows. No dollar balance exists.",
      hasKey: false,
    },
    {
      id: "cursor",
      label: "Cursor",
      kind: "link",
      dashboardUrl: "https://cursor.com/dashboard/spending",
      note: "Usage and allowance live in Cursor’s Spending dashboard.",
      hasKey: false,
    },
    {
      id: "opencode-zen",
      label: "opencode Zen",
      kind: "link",
      dashboardUrl: "https://opencode.ai/auth",
      note: "No public balance API yet.",
      hasKey: false,
    },
    {
      id: "deepinfra",
      label: "DeepInfra",
      kind: "live",
      dashboardUrl: "https://deepinfra.com/dash/billing",
      note: "Credit balance, spending limit and monthly spend.",
      hasKey: false,
    },
    {
      id: "claude-code",
      label: "Claude Code",
      kind: "link",
      dashboardUrl: "https://claude.ai/settings/usage",
      note: "Subscription usage lives in Claude.",
      hasKey: false,
    },
    {
      id: "qwen-code",
      label: "Qwen Code",
      kind: "link",
      dashboardUrl: "https://chat.qwen.ai/",
      note: "Account details live in Qwen.",
      hasKey: false,
    },
    {
      id: "codex",
      label: "Codex",
      kind: "link",
      dashboardUrl: "https://chatgpt.com/codex/settings",
      note: "Account details live in ChatGPT.",
      hasKey: false,
    },
    {
      id: "muse",
      label: "Muse",
      kind: "live",
      dashboardUrl: "https://dev.meta.ai/docs/muse-code",
      dashboardLabel: "Muse docs",
      note: "Allowance from your `muse login` session — no key to paste.",
      hasKey: false,
      usesCliLogin: true,
    },
    {
      id: "github-copilot",
      label: "GitHub Copilot",
      kind: "link",
      dashboardUrl: "https://github.com/settings/copilot",
      note: "GitHub has deprecated the personal-account billing endpoints and offers no public API for individual Copilot subscription, billing or usage data — check usage in the Copilot settings page.",
      hasKey: false,
    },
    {
      id: "antigravity",
      label: "Antigravity",
      kind: "link",
      dashboardUrl: "https://antigravity.google/",
      note: "Account details live in Antigravity.",
      hasKey: false,
    },
    {
      id: "kiro",
      label: "Kiro",
      kind: "link",
      dashboardUrl: "https://app.kiro.dev/account",
      note: "Account details live in Kiro.",
      hasKey: false,
    },
  ];
  for (const [i, o] of over.entries()) {
    // Holes (sparse entries) leave the base row untouched.
    if (o) base[i] = { ...base[i], ...o };
  }
  return base;
}

interface StubRoute {
  match: (url: string, opts?: RequestInit) => boolean;
  status?: number;
  body: unknown;
  /** Record the request for assertions. */
  calls?: { url: string; opts?: RequestInit }[];
}

function stubFetch(routes: StubRoute[]): ReturnType<typeof vi.fn> {
  const fn = vi.fn(async (url: string, opts?: RequestInit) => {
    const hit = routes.find((r) => r.match(String(url), opts));
    if (!hit) throw new Error(`unexpected fetch ${String(url)}`);
    hit.calls?.push({ url: String(url), opts });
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

/** Empty OpenRouter usage payload for key-flow tests (no spend figures). */
const EMPTY_OPENROUTER_USAGE = {
  kind: "openrouter",
  credits: null,
  creditsError: "Only management keys can perform this operation",
  key: {
    label: null,
    usageDaily: null,
    usageWeekly: null,
    usageMonthly: null,
    limit: null,
    limitRemaining: null,
    rateLimit: null,
  },
  keyError: null,
};

const providersRoute = (providers: ModelProvidersResponse["providers"]): StubRoute => ({
  match: (url) =>
    url.includes("/api/model-providers") && !url.includes("/usage") && !url.includes("/key"),
  body: { providers, at: new Date().toISOString() },
});

const openrouterUsageRoute = (body: unknown, status = 200): StubRoute => ({
  match: (url) => url.includes("/api/model-providers/openrouter/usage"),
  status,
  body,
  calls: [],
});

const goUsageRoute = (body: unknown): StubRoute => ({
  match: (url) => url.includes("/api/model-providers/opencode-go/usage"),
  body,
  calls: [],
});

const keyRoute = (status: number, body: unknown): StubRoute => ({
  match: (url) => url.includes("/key"),
  status,
  body,
  calls: [],
});

beforeEach(() => {
  setActivePinia(createPinia());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("ModelProvidersPanel — row rendering", () => {
  it("renders all integrated provider rows; link rows get a dashboard link and no key form", async () => {
    stubFetch([providersRoute(providersFixture())]);
    const wrapper = mount(ModelProvidersPanel);
    await flushPromises();
    await nextTick();

    const rows = wrapper.findAll(".mp-row");
    expect(rows).toHaveLength(12);
    expect(rows[0].find(".agent-name").text()).toBe("OpenRouter");
    expect(rows[0].find(".pill-live").exists()).toBe(true);
    for (const i of [1, 4]) {
      expect(rows[i].find(".pill-live").exists()).toBe(true);
      expect(rows[i].find(".mp-key-form").exists()).toBe(true);
    }

    for (const i of [2, 3, 5, 6, 7, 9, 10, 11]) {
      const link = rows[i].find(".mp-dash-link");
      expect(link.exists()).toBe(true);
      expect(link.attributes("href")).toMatch(/^https:\/\//);
      expect(link.attributes("rel")).toContain("noopener");
      expect((rows[i].element as HTMLElement).textContent).toContain("Open dashboard ↗");
      expect(rows[i].find(".mp-key-form").exists()).toBe(false);
      expect(rows[i].find(".pill-link").text()).toBe("no live data");
    }

    // Muse is live via the local `muse login` session: no key form, just the
    // login hint, and it still renders the live pill.
    const muse = rows[8];
    expect(muse.find(".agent-name").text()).toBe("Muse");
    expect(muse.find(".pill-live").exists()).toBe(true);
    expect(muse.find(".mp-key-form").exists()).toBe(false);
    expect(muse.find(".mp-cli-hint").exists()).toBe(true);
    expect(muse.text()).toContain("no API key to paste");
  });

  it("live rows without a key show the inline paste form with a password input", async () => {
    stubFetch([providersRoute(providersFixture())]);
    const wrapper = mount(ModelProvidersPanel);
    await flushPromises();
    await nextTick();

    const rows = wrapper.findAll(".mp-row");
    const form = rows[0].find(".mp-key-form");
    expect(form.exists()).toBe(true);
    expect(form.find("input[type=password]").exists()).toBe(true);
    expect(form.text()).toContain(".env");
    // And a live row WITH a key skips the form.
    wrapper.unmount();
    stubFetch([
      providersRoute(providersFixture([{ hasKey: true }, { hasKey: true }])),
      openrouterUsageRoute({
        kind: "openrouter",
        credits: { totalCredits: 100.5, totalUsage: 26.25, remaining: 74.25 },
        creditsError: null,
        key: {
          label: "k",
          usageDaily: 1,
          usageWeekly: 2,
          usageMonthly: 3,
          limit: null,
          limitRemaining: null,
          rateLimit: null,
        },
        keyError: null,
      }),
      goUsageRoute({ kind: "opencode-go", windows: [], unrecognized: true }),
    ]);
    const withKeys = mount(ModelProvidersPanel);
    await flushPromises();
    await nextTick();
    expect(withKeys.findAll(".mp-row")[0].find(".mp-key-form").exists()).toBe(false);
  });
});

describe("ModelProvidersPanel — key flow", () => {
  it("shows Grok Build without live usage and never requests usage after saving its key", async () => {
    const providers = providersFixture();
    providers.push({
      id: "grok-build",
      label: "Grok Build (driver wake)",
      kind: "live",
      dashboardUrl: "https://grok.com/dashboard/api-keys",
      note: "Driver wake key.",
      hasKey: false,
      hasUsageApi: false,
    });
    const key = keyRoute(200, { ok: true, hasKey: true });
    stubFetch([providersRoute(providers), key]);
    const wrapper = mount(ModelProvidersPanel);
    await flushPromises();
    const row = wrapper.find('[data-provider-id="grok-build"]');
    expect(row.find(".pill-link").text()).toBe("no live data");
    await row.find("input[type=password]").setValue("sk-fake-grok");
    await row.find(".mp-key-form button").trigger("click");
    await flushPromises();
    expect(key.calls).toHaveLength(1);
    expect(row.text()).toContain("Saved");
    expect(vi.mocked(fetch).mock.calls.map(([url]) => String(url))).toEqual(
      expect.not.arrayContaining([expect.stringContaining("/grok-build/usage")]),
    );
  });

  it("saving a key posts it, updates the row state, and fetches usage", async () => {
    const key = keyRoute(200, { ok: true, hasKey: true });
    const usage = openrouterUsageRoute({
      kind: "openrouter",
      credits: { totalCredits: 10, totalUsage: 4, remaining: 6 },
      creditsError: null,
      key: null,
      keyError: null,
    });
    stubFetch([providersRoute(providersFixture()), key, usage]);
    const wrapper = mount(ModelProvidersPanel);
    await flushPromises();
    await nextTick();

    const input = wrapper.findAll(".mp-row")[0].find(".mp-key-form input[type=password]");
    await input.setValue("sk-or-v1-pasted");
    await wrapper.findAll(".mp-row")[0].find(".mp-key-form button").trigger("click");
    await flushPromises();
    await nextTick();

    expect(key.calls).toHaveLength(1);
    const saved = JSON.parse(key.calls![0].opts!.body as string);
    expect(saved).toEqual({ key: "sk-or-v1-pasted" });
    expect(usage.calls).toHaveLength(1);
    expect(wrapper.findAll(".mp-row")[0].text()).toContain("$6.00");
    // The draft is cleared and the form is gone.
    expect(wrapper.findAll(".mp-row")[0].find(".mp-key-form").exists()).toBe(false);
  });

  it("a failed save shows the error and keeps the form open", async () => {
    const key = keyRoute(400, {
      error:
        "That doesn't look like a valid OpenRouter key — it spans more than one line. Paste the key again as a single line.",
    });
    stubFetch([providersRoute(providersFixture()), key]);
    const wrapper = mount(ModelProvidersPanel);
    await flushPromises();
    await nextTick();

    await wrapper.findAll(".mp-row")[0].find(".mp-key-form input[type=password]").setValue("bad");
    await wrapper.findAll(".mp-row")[0].find(".mp-key-form button").trigger("click");
    await flushPromises();
    await nextTick();

    expect(key.calls).toHaveLength(1);
    expect(wrapper.findAll(".mp-row")[0].text()).toContain(
      "it spans more than one line. Paste the key again as a single line.",
    );
    expect(wrapper.findAll(".mp-row")[0].find(".mp-key-form").exists()).toBe(true);
  });

  it("clear posts an empty key and returns the row to the form state", async () => {
    const key = keyRoute(200, { ok: true, hasKey: false });
    stubFetch([
      providersRoute(providersFixture([{ hasKey: true }])),
      key,
      openrouterUsageRoute({
        kind: "openrouter",
        credits: null,
        creditsError: "Only management keys can perform this operation",
        key: {
          label: null,
          usageDaily: null,
          usageWeekly: null,
          usageMonthly: null,
          limit: null,
          limitRemaining: null,
          rateLimit: null,
        },
        keyError: null,
      }),
    ]);
    const wrapper = mount(ModelProvidersPanel);
    await flushPromises();
    await nextTick();

    const row = wrapper.findAll(".mp-row")[0];
    const clearBtn = row.findAll("button").find((b) => b.text() === "Clear");
    expect(clearBtn).toBeTruthy();
    await clearBtn!.trigger("click");
    await flushPromises();
    await nextTick();

    const saved = JSON.parse(key.calls![0].opts!.body as string);
    expect(saved).toEqual({ key: "" });
    expect(wrapper.findAll(".mp-row")[0].find(".mp-key-form").exists()).toBe(true);
  });

  it("refuses a Save with nothing pasted, so a saved key is not cleared by accident", async () => {
    const key = keyRoute(200, { ok: true, hasKey: false });
    stubFetch([
      providersRoute(providersFixture([{ hasKey: true }])),
      key,
      openrouterUsageRoute(EMPTY_OPENROUTER_USAGE),
    ]);
    const wrapper = mount(ModelProvidersPanel);
    await flushPromises();
    await nextTick();

    const replace = wrapper
      .findAll(".mp-row")[0]
      .findAll("button")
      .find((b) => b.text() === "Replace key");
    await replace!.trigger("click");
    await nextTick();
    await wrapper.findAll(".mp-row")[0].find(".mp-key-form button").trigger("click");
    await flushPromises();
    await nextTick();

    expect(key.calls).toHaveLength(0);
    expect(wrapper.findAll(".mp-row")[0].find(".mp-key-form .mp-error").text()).toBe(
      "Paste your OpenRouter API key to save it. To remove the saved key, use Clear.",
    );
  });

  it("a failed Clear shows its error on the saved row, which stays saved", async () => {
    const key = keyRoute(500, {
      error:
        "Could not write the key to .env. Check that the repo folder is writable, then try again.",
    });
    stubFetch([
      providersRoute(providersFixture([{ hasKey: true }])),
      key,
      openrouterUsageRoute(EMPTY_OPENROUTER_USAGE),
    ]);
    const wrapper = mount(ModelProvidersPanel);
    await flushPromises();
    await nextTick();

    const clearBtn = wrapper
      .findAll(".mp-row")[0]
      .findAll("button")
      .find((b) => b.text() === "Clear");
    await clearBtn!.trigger("click");
    await flushPromises();
    await nextTick();

    const row = wrapper.findAll(".mp-row")[0];
    expect(row.find(".mp-key-form").exists()).toBe(false);
    expect(row.text()).toContain("Could not write the key to .env.");
    expect(row.find("[data-test-id=model-providers-key-status]").text()).toBe("Saved");
  });

  it("labels each live key row Saved or Not set, with a masked input and no key text", async () => {
    stubFetch([
      providersRoute(providersFixture([{ hasKey: true }])),
      openrouterUsageRoute(EMPTY_OPENROUTER_USAGE),
    ]);
    const wrapper = mount(ModelProvidersPanel);
    await flushPromises();
    await nextTick();

    const rows = wrapper.findAll(".mp-row");
    expect(rows[0].find("[data-test-id=model-providers-key-status]").text()).toBe("Saved");
    expect(rows[1].find("[data-test-id=model-providers-key-status]").text()).toBe("Not set");
    expect(rows[1].find(".mp-key-form input").attributes("type")).toBe("password");
    // Link-out rows have no key at all, so no status pill.
    expect(rows[2].find("[data-test-id=model-providers-key-status]").exists()).toBe(false);
  });
});

describe("ModelProvidersPanel — live data rendering", () => {
  it("renders OpenRouter credits, spend stats and a per-part error when balance is refused", async () => {
    stubFetch([
      providersRoute(providersFixture([{ hasKey: true }])),
      openrouterUsageRoute({
        kind: "openrouter",
        credits: null,
        creditsError: "Only management keys can perform this operation",
        key: {
          label: "main",
          usageDaily: 0.5,
          usageWeekly: 3,
          usageMonthly: 9.5,
          limit: 20,
          limitRemaining: 10.5,
          rateLimit: { requests: 1000, interval: "1h" },
        },
        keyError: null,
      }),
      goUsageRoute({ kind: "opencode-go", windows: [], unrecognized: true }),
    ]);
    const wrapper = mount(ModelProvidersPanel);
    await flushPromises();
    await nextTick();

    const row = wrapper.findAll(".mp-row")[0];
    expect(row.text()).toContain("Balance unavailable: Only management keys");
    expect(row.text()).toContain("$0.50");
    expect(row.text()).toContain("$3.00");
    expect(row.text()).toContain("$9.50");
    expect(row.text()).toContain("1000 req / 1h");
  });

  it("renders opencode Go usage windows with percent bars", async () => {
    stubFetch([
      providersRoute(providersFixture([undefined as never, { hasKey: true }])),
      openrouterUsageRoute({
        kind: "openrouter",
        credits: null,
        creditsError: null,
        key: null,
        keyError: null,
      }),
      goUsageRoute({
        kind: "opencode-go",
        windows: [
          {
            id: "five_hour",
            label: "5-hour window",
            usedPct: 26.7,
            usedUsd: 3.2,
            limitUsd: 12,
            resetsAt: null,
          },
          {
            id: "weekly",
            label: "Weekly window",
            usedPct: 55,
            usedUsd: 16.5,
            limitUsd: 30,
            resetsAt: null,
          },
        ],
        unrecognized: false,
      }),
    ]);
    const wrapper = mount(ModelProvidersPanel);
    await flushPromises();
    await nextTick();

    const row = wrapper.findAll(".mp-row")[1];
    const bars = row.findAll(".mp-bar");
    expect(bars).toHaveLength(2);
    expect(bars[0].find(".mp-bar-fill").attributes("style")).toContain("26.7%");
    expect(row.text()).toContain("27% used");
    expect(row.text()).toContain("$3.20 of $12.00");
    expect(row.text()).toContain("$16.50 of $30.00");
  });

  it("shows a retryable error when the usage fetch fails", async () => {
    stubFetch([
      providersRoute(providersFixture([{ hasKey: true }])),
      openrouterUsageRoute({ error: "OpenRouter rejected the API key (401)" }, 502),
      goUsageRoute({ kind: "opencode-go", windows: [], unrecognized: true }),
    ]);
    const wrapper = mount(ModelProvidersPanel);
    await flushPromises();
    await nextTick();

    const row = wrapper.findAll(".mp-row")[0];
    expect(row.text()).toContain("OpenRouter rejected the API key (401)");
    expect(row.find(".mp-retry").exists()).toBe(true);
  });
});

const museUsageRoute = (body: unknown, status = 200): StubRoute => ({
  match: (url) => url.includes("/api/model-providers/muse/usage"),
  status,
  body,
  calls: [],
});

describe("ModelProvidersPanel — provider navigation", () => {
  it("lists every provider as a chip that jumps to its row", async () => {
    stubFetch([providersRoute(providersFixture())]);
    const scrollIntoView = vi.fn();
    window.HTMLElement.prototype.scrollIntoView = scrollIntoView;
    // Attached so goToProvider's getElementById finds the row.
    const wrapper = mount(ModelProvidersPanel, { attachTo: document.body });
    await flushPromises();
    await nextTick();

    const nav = wrapper.find("nav.mp-provider-nav");
    expect(nav.exists()).toBe(true);
    expect(nav.attributes("aria-label")).toBe("Model providers");
    const chips = nav.findAll(".mp-provider-chip");
    expect(chips).toHaveLength(12);
    expect(chips.map((c) => c.text())).toContain("Muse");

    await chips[8].trigger("click");
    await nextTick();
    expect(chips[8].classes()).toContain("active");
    expect(chips[8].attributes("aria-current")).toBe("true");
    expect(scrollIntoView).toHaveBeenCalled();
    const museRow = wrapper.findAll(".mp-row")[8];
    expect(museRow.attributes("id")).toBe("mp-provider-muse");
    expect(museRow.classes()).toContain("flash");
    wrapper.unmount();
  });
});

describe("ModelProvidersPanel — Muse live data", () => {
  it("fetches the allowance with no saved key and renders tier plus windows", async () => {
    const usage = museUsageRoute({
      kind: "muse",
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
        {
          id: "weekly",
          label: "Weekly",
          usedPct: 55,
          usedUsd: null,
          limitUsd: null,
          resetsAt: null,
        },
      ],
      unrecognized: false,
    });
    stubFetch([providersRoute(providersFixture()), usage]);
    const wrapper = mount(ModelProvidersPanel);
    await flushPromises();
    await nextTick();

    expect(usage.calls).toHaveLength(1);
    const row = wrapper.findAll(".mp-row")[8];
    expect(row.text()).toContain("Muse Code Everyday Usage");
    expect(row.findAll(".mp-bar")).toHaveLength(2);
    expect(row.text()).toContain("18% used");
    expect(row.text()).toContain("55% used");
    // No dollar figures for Muse, and no key management affordances.
    expect(row.text()).not.toContain("$");
    expect(row.find(".mp-key-form").exists()).toBe(false);
    expect(row.text()).not.toContain("Replace key");
    expect(row.text()).not.toContain("Clear");
    expect(
      row
        .findAll("button")
        .find((b) => b.text() === "Refresh")!
        .exists(),
    ).toBe(true);
  });

  it("shows the CLI install and login message with Retry when Muse is unavailable", async () => {
    stubFetch([
      providersRoute(providersFixture()),
      museUsageRoute({
        kind: "muse",
        tier: null,
        windows: [],
        unrecognized: false,
        reason: "usage_unavailable",
        hint: "Muse CLI is not on PATH — install it, then run `muse login` on this machine.",
      }),
    ]);
    const wrapper = mount(ModelProvidersPanel);
    await flushPromises();
    await nextTick();

    const row = wrapper.findAll(".mp-row")[8];
    expect(row.text()).toContain("Muse CLI is not on PATH");
    expect(row.text()).toContain("run `muse login`");
    expect(row.find(".mp-retry").exists()).toBe(true);
    // The dashboard link-out is still one click away.
    expect(row.find(".mp-dash-link").attributes("href")).toBe("https://dev.meta.ai/docs/muse-code");
    expect(row.find(".mp-dash-link").text()).toContain("Muse docs");
  });

  it("shows Meta's no-allowance hint with a retry action", async () => {
    stubFetch([
      providersRoute(providersFixture()),
      museUsageRoute({
        kind: "muse",
        tier: null,
        windows: [],
        unrecognized: false,
        message:
          "The server sent no usage data for this subscription; this can happen before your first use in a new window.",
      }),
    ]);
    const wrapper = mount(ModelProvidersPanel);
    await flushPromises();
    await nextTick();

    const row = wrapper.findAll(".mp-row")[8];
    expect(row.text()).toContain("before your first use in a new window");
    expect(row.find(".mp-retry").text()).toBe("Retry");
  });

  it("labels the docs destination explicitly", async () => {
    stubFetch([providersRoute(providersFixture())]);
    const wrapper = mount(ModelProvidersPanel);
    await flushPromises();
    const link = wrapper.findAll(".mp-row")[8].find(".mp-dash-link");
    expect(link.attributes("href")).toBe("https://dev.meta.ai/docs/muse-code");
    expect(link.text()).toContain("Muse docs");
  });
});

const deepinfraUsageRoute = (body: unknown): StubRoute => ({
  match: (url) => url.includes("/api/model-providers/deepinfra/usage"),
  body,
  calls: [],
});

describe("ModelProvidersPanel — DeepInfra live data (#0625)", () => {
  it("renders the sign-corrected balance, owed amount, limit and monthly spend", async () => {
    stubFetch([
      providersRoute(providersFixture([{ hasKey: true }, , , , { hasKey: true }])),
      openrouterUsageRoute({
        kind: "openrouter",
        credits: null,
        creditsError: null,
        key: null,
        keyError: null,
      }),
      goUsageRoute({ kind: "opencode-go", windows: [], unrecognized: true }),
      deepinfraUsageRoute({
        kind: "deepinfra",
        checklist: {
          availableUsd: 12.5,
          owedUsd: null,
          recentUsd: 3.25,
          limitUsd: 100,
          suspended: false,
          suspendReason: null,
          scopedCredits: [
            { name: "Llama launch", grantedUsd: 10, remainingUsd: 2.5, expired: false },
          ],
        },
        checklistError: null,
        usage: [
          { period: "2026.10", totalUsd: 4.5 },
          { period: "2026.09", totalUsd: 12 },
        ],
        usageError: null,
      }),
    ]);
    const wrapper = mount(ModelProvidersPanel);
    await flushPromises();
    await nextTick();

    const row = wrapper.findAll(".mp-row")[4];
    expect(row.text()).toContain("Prepaid credits");
    expect(row.text()).toContain("$12.50");
    expect(row.text()).toContain("Monthly usage");
    expect(row.text()).toContain("$3.25");
    expect(row.text()).toContain("Spending limit");
    expect(row.text()).toContain("Oct 2026");
    expect(row.text()).toContain("$4.50");
    expect(row.text()).toContain("$12.00");
    expect(row.text()).toContain("Llama launch");
  });

  it("keeps the last complete figures and marks them stale when usage refresh times out", async () => {
    const fetchedAt = "2026-10-13T23:59:00.000Z";
    const deepinfra = deepinfraUsageRoute({
      kind: "deepinfra",
      at: fetchedAt,
      checklist: {
        availableUsd: 4.56,
        owedUsd: null,
        recentUsd: 8.97,
        limitUsd: null,
        suspended: false,
        suspendReason: null,
        scopedCredits: [],
      },
      checklistError: null,
      usage: [{ period: "2026.10", totalUsd: 5.0 }],
      usageError: null,
    });
    stubFetch([
      providersRoute(providersFixture([{ hasKey: true }, , , , { hasKey: true }])),
      openrouterUsageRoute({
        kind: "openrouter",
        credits: null,
        creditsError: null,
        key: null,
        keyError: null,
      }),
      goUsageRoute({ kind: "opencode-go", windows: [], unrecognized: true }),
      deepinfra,
    ]);
    const wrapper = mount(ModelProvidersPanel);
    await flushPromises();
    await nextTick();

    const row = wrapper.findAll(".mp-row")[4];
    const refreshBtn = row.findAll("button").find((b) => b.text() === "Refresh");
    deepinfra.body = {
      kind: "deepinfra",
      checklist: null,
      checklistError: "The operation timed out.",
      usage: null,
      usageError: "The operation timed out.",
    };
    await refreshBtn!.trigger("click");
    await flushPromises();
    await nextTick();

    expect(row.text()).toContain("Stale");
    expect(row.find(".mp-stale").exists()).toBe(true);
    expect(row.text()).toContain("As of");
    expect(row.find(".mp-as-of").attributes("title")).toBe(fetchedAt);
    expect(row.text()).toContain("$4.56");
    expect(row.text()).toContain("$8.97");
    expect(row.text()).not.toContain("Usage unavailable");
    expect(row.text()).not.toContain("Balance unavailable");
  });

  it("keeps the figures when a refresh fails outright and shows the error below them", async () => {
    const deepinfra = deepinfraUsageRoute({
      kind: "deepinfra",
      at: "2026-10-13T23:59:00.000Z",
      checklist: {
        availableUsd: 6.42,
        owedUsd: null,
        recentUsd: 3.18,
        limitUsd: null,
        suspended: false,
        suspendReason: null,
        scopedCredits: [],
      },
      checklistError: null,
      usage: [{ period: "2026.10", totalUsd: 8.5 }],
      usageError: null,
    });
    stubFetch([
      providersRoute(providersFixture([{ hasKey: true }, , , , { hasKey: true }])),
      openrouterUsageRoute({
        kind: "openrouter",
        credits: null,
        creditsError: null,
        key: null,
        keyError: null,
      }),
      goUsageRoute({ kind: "opencode-go", windows: [], unrecognized: true }),
      deepinfra,
    ]);
    const wrapper = mount(ModelProvidersPanel);
    await flushPromises();
    await nextTick();

    const row = wrapper.findAll(".mp-row")[4];
    const refreshBtn = row.findAll("button").find((b) => b.text() === "Refresh");
    deepinfra.status = 502;
    deepinfra.body = { error: "The operation timed out." };
    await refreshBtn!.trigger("click");
    await flushPromises();
    await nextTick();

    // Last good figures stay the main content, marked stale; the failure is a
    // secondary banner with a Retry affordance.
    expect(row.find(".mp-data").exists()).toBe(true);
    expect(row.text()).toContain("$6.42");
    expect(row.text()).toContain("$3.18");
    expect(row.find(".mp-stale").exists()).toBe(true);
    expect(row.text()).toContain("The operation timed out.");
    expect(row.find(".mp-retry").exists()).toBe(true);
  });

  it("shows a fresh balance with the usage part-error on a partial first load, unmarked stale", async () => {
    stubFetch([
      providersRoute(providersFixture([{ hasKey: true }, , , , { hasKey: true }])),
      openrouterUsageRoute({
        kind: "openrouter",
        credits: null,
        creditsError: null,
        key: null,
        keyError: null,
      }),
      goUsageRoute({ kind: "opencode-go", windows: [], unrecognized: true }),
      deepinfraUsageRoute({
        kind: "deepinfra",
        checklist: {
          availableUsd: 5.67,
          owedUsd: null,
          recentUsd: null,
          limitUsd: null,
          suspended: false,
          suspendReason: null,
          scopedCredits: [],
        },
        checklistError: null,
        usage: null,
        usageError: "The operation timed out.",
      }),
    ]);
    const wrapper = mount(ModelProvidersPanel);
    await flushPromises();
    await nextTick();

    const row = wrapper.findAll(".mp-row")[4];
    expect(row.text()).toContain("Prepaid credits");
    expect(row.text()).toContain("$5.67");
    expect(row.text()).toContain("Usage unavailable: The operation timed out.");
    expect(row.find(".mp-stale").exists()).toBe(false);
    expect(row.text()).toContain("As of");
  });

  it("shows an owed amount instead of balance when stripe_balance is positive", async () => {
    stubFetch([
      providersRoute(providersFixture([{ hasKey: true }, , , , { hasKey: true }])),
      openrouterUsageRoute({
        kind: "openrouter",
        credits: null,
        creditsError: null,
        key: null,
        keyError: null,
      }),
      goUsageRoute({ kind: "opencode-go", windows: [], unrecognized: true }),
      deepinfraUsageRoute({
        kind: "deepinfra",
        checklist: {
          availableUsd: null,
          owedUsd: 7.5,
          recentUsd: 0,
          limitUsd: null,
          suspended: true,
          suspendReason: "balance",
          scopedCredits: [],
        },
        checklistError: null,
        usage: null,
        usageError: null,
      }),
    ]);
    const wrapper = mount(ModelProvidersPanel);
    await flushPromises();
    await nextTick();

    const row = wrapper.findAll(".mp-row")[4];
    expect(row.text()).toContain("Account suspended (balance).");
    expect(row.text()).toContain("plus $7.50 owed");
  });

  it("keeps the usage half when the checklist is refused, with per-part errors", async () => {
    stubFetch([
      providersRoute(providersFixture([{ hasKey: true }, , , , { hasKey: true }])),
      openrouterUsageRoute({
        kind: "openrouter",
        credits: null,
        creditsError: null,
        key: null,
        keyError: null,
      }),
      goUsageRoute({ kind: "opencode-go", windows: [], unrecognized: true }),
      deepinfraUsageRoute({
        kind: "deepinfra",
        checklist: null,
        checklistError: "DeepInfra rejected the API key.",
        usage: null,
        usageError: "DeepInfra API returned 500",
      }),
    ]);
    const wrapper = mount(ModelProvidersPanel);
    await flushPromises();
    await nextTick();

    const row = wrapper.findAll(".mp-row")[4];
    expect(row.text()).toContain("Balance unavailable: DeepInfra rejected the API key.");
    expect(row.text()).toContain("Usage unavailable: DeepInfra API returned 500");
  });
});

describe("ModelProvidersPanel — balance refresh (#0707)", () => {
  it("shows as-of time and a success toast after manual refresh", async () => {
    const fetchedAt = "2026-10-06T12:00:00.000Z";
    const usage = {
      kind: "openrouter" as const,
      at: fetchedAt,
      credits: { totalCredits: 10, totalUsage: 2, remaining: 8 },
      creditsError: null,
      key: null,
      keyError: null,
    };
    const usageRoute = openrouterUsageRoute(usage);
    stubFetch([providersRoute(providersFixture([{ hasKey: true }])), usageRoute]);
    const pinia = createPinia();
    setActivePinia(pinia);
    const repo = useRepoStore();
    const wrapper = mount(ModelProvidersPanel, { global: { plugins: [pinia] } });
    await flushPromises();
    await nextTick();

    const row = wrapper.findAll(".mp-row")[0];
    expect(row.text()).toContain("As of");
    const refreshBtn = row.findAll("button").find((b) => b.text() === "Refresh");
    expect(refreshBtn).toBeTruthy();
    usageRoute.body = {
      ...usage,
      at: "2026-10-06T12:05:00.000Z",
      credits: { totalCredits: 10, totalUsage: 2, remaining: 9 },
    };
    await refreshBtn!.trigger("click");
    await flushPromises();
    await nextTick();

    expect(usageRoute.calls!.length).toBeGreaterThanOrEqual(2);
    expect(repo.toasts.some((t) => t.type === "success" && t.message.includes("OpenRouter"))).toBe(
      true,
    );
    expect(row.text()).toContain("$9.00");
  });
});

describe("ModelProvidersPanel — GitHub Copilot reverted to a link row (#0629)", () => {
  it("shows the explanatory note and dashboard link with no key form or usage widgets", async () => {
    stubFetch([
      providersRoute(providersFixture([{ hasKey: true }, , , , { hasKey: true }])),
      openrouterUsageRoute({
        kind: "openrouter",
        credits: { totalCredits: 100, totalUsage: 20, remaining: 80 },
        creditsError: null,
        key: null,
        keyError: null,
      }),
      goUsageRoute({ kind: "opencode-go", windows: [], unrecognized: true }),
      deepinfraUsageRoute({
        kind: "deepinfra",
        checklist: null,
        checklistError: null,
        usage: null,
        usageError: null,
      }),
    ]);
    const wrapper = mount(ModelProvidersPanel);
    await flushPromises();
    await nextTick();

    const row = wrapper.findAll(".mp-row")[9];
    expect(row.text()).toContain("GitHub Copilot");
    // Link-out affordances: pill, external link to the Copilot settings page,
    // and copy explaining GitHub's lack of a public personal billing API.
    expect(row.find(".pill-link").text()).toBe("no live data");
    expect(row.find(".mp-dash-link").attributes("href")).toBe(
      "https://github.com/settings/copilot",
    );
    expect(row.text()).toContain("no public API");
    expect(row.text()).toContain("Copilot settings");
    // No credential collection, no scope field, no usage widgets.
    expect(row.find(".mp-key-form").exists()).toBe(false);
    expect(row.find("input").exists()).toBe(false);
    expect(row.findAll("button").length).toBe(0);
    expect(row.text()).not.toContain("Replace key");
  });
});
