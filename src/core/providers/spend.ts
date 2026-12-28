/**
 * Live spend/usage data for the Agents page's "Model providers" tab (0327).
 *
 * OpenRouter and opencode Go expose real spend APIs and render live (each
 * needs an API key the user pastes once — stored via `setDotEnvSecret`, never
 * logged, never echoed back). Muse renders live from the local `muse login`
 * session via `muse usage --json` — no API key involved. Cursor's CLI does
 * not report usage, and its public dashboard is the supported view for
 * individual-account usage, so it joins opencode Zen as a dashboard link-out.
 * All upstream calls are plain `fetch` (or a short-timeout CLI spawn for
 * Muse) with a hard timeout — zero
 * runtime dependencies, same rule as the playground adapters next door.
 *
 * The parsers (`parseOpenRouterCredits`, `parseOpenRouterKey`,
 * `parseOpenCodeGoUsage`) are separated from the fetchers so tests can pin
 * the response shapes without stubbing global fetch, and so an upstream
 * response shape change fails as a typed null instead of a crash.
 */
import { execFile } from "node:child_process";
import { parseJsonResponse } from "./types.js";

const OPENROUTER_BASE = "https://openrouter.ai/api/v1";
const OPENCODE_GO_USAGE_URL = "https://opencode.ai/zen/go/v1/usage";
// Billing endpoints live at the API root — the /v1 prefix belongs to the
// inference routes only (openapi.json: servers = https://api.deepinfra.com,
// paths = /payment/checklist, /payment/usage).
const DEEPINFRA_BASE = "https://api.deepinfra.com";
const FETCH_TIMEOUT_MS = 8000;

export type ModelProviderId =
  | "openrouter"
  | "jev"
  | "clef-flash"
  | "opencode-go"
  | "cursor"
  | "opencode-zen"
  | "deepinfra"
  | "grok-build"
  | "claude-code"
  | "qwen-code"
  | "codex"
  | "muse"
  | "github-copilot"
  | "antigravity"
  | "kiro";

/**
 * One row of the Model providers tab. `kind: "live"` rows have live data:
 * usually a real spend API behind a user-pasted key (`envVar` names the
 * `.env` variable and `configKey` the loadConfig section field the key is
 * read back through), or — when both are null, as for Muse — the coding
 * agent's own login on this machine, with no key collection at all.
 * `kind: "link"` rows are dashboard link-outs.
 */
export interface ModelProviderRow {
  id: ModelProviderId;
  label: string;
  kind: "live" | "link";
  dashboardUrl: string;
  dashboardLabel?: string;
  /** One line under the label explaining what the row shows and why. */
  note: string;
  envVar: string | null;
  configKey:
    | "openrouterApiKey"
    | "typesafeApiKey"
    | "clefFlashApiKey"
    | "opencodeGoApiKey"
    | "deepinfraApiKey"
    | null;
  hasUsageApi?: boolean;
}

export const MODEL_PROVIDERS: ModelProviderRow[] = [
  {
    id: "grok-build",
    label: "Grok Build (driver wake)",
    kind: "live",
    dashboardUrl: "https://grok.com/dashboard/api-keys",
    note: "API key used to verify and wake a Grok Build Project coordinator. No spend API.",
    envVar: "REPOOS_GROK_BUILD_API_KEY",
    configKey: null,
    hasUsageApi: false,
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    kind: "live",
    dashboardUrl: "https://openrouter.ai/credits",
    note: "Credit balance, daily/weekly/monthly spend and rate limits, live from the OpenRouter API.",
    envVar: "REPOOS_OPENROUTER_API_KEY",
    configKey: "openrouterApiKey",
  },
  {
    id: "jev",
    label: "TypeSafe Jev",
    kind: "live",
    dashboardUrl: "https://typesafe.ai/",
    note: "Direct Jev API key for adaptive model routing (System One). No spend API — save the key here or on Model routing.",
    envVar: "TYPESAFE_API_KEY",
    configKey: "typesafeApiKey",
  },
  {
    id: "clef-flash",
    label: "Clef-Flash (server token)",
    kind: "live",
    dashboardUrl: "https://github.com/cloudflare/clef-flash",
    note: "Optional bearer token for your self-hosted Clef-Flash SGLang server. The server URL is set on Model routing.",
    envVar: "REPOOS_CLEF_FLASH_API_KEY",
    configKey: "clefFlashApiKey",
  },
  {
    id: "opencode-go",
    label: "opencode Go",
    kind: "live",
    dashboardUrl: "https://opencode.ai/auth",
    note: "Rolling usage windows (5-hour / weekly / monthly), live from the Go usage API. No dollar balance exists.",
    envVar: "REPOOS_OPENCODE_GO_API_KEY",
    configKey: "opencodeGoApiKey",
  },
  {
    id: "cursor",
    label: "Cursor",
    kind: "link",
    dashboardUrl: "https://cursor.com/dashboard/spending",
    note: "Usage, remaining allowance, reset date, and any on-demand charges live in Cursor’s Spending dashboard.",
    envVar: null,
    configKey: null,
  },
  {
    id: "opencode-zen",
    label: "opencode Zen",
    kind: "link",
    dashboardUrl: "https://opencode.ai/auth",
    note: "No public balance API yet — balance and usage live in the Zen console.",
    envVar: null,
    configKey: null,
  },
  {
    id: "deepinfra",
    label: "DeepInfra",
    kind: "live",
    dashboardUrl: "https://deepinfra.com/dash/billing",
    note: "Credit balance, spending limit and monthly spend, live from the DeepInfra billing API.",
    envVar: "REPOOS_DEEPINFRA_API_KEY",
    configKey: "deepinfraApiKey",
  },
  {
    id: "claude-code",
    label: "Claude Code",
    kind: "link",
    dashboardUrl: "https://claude.ai/settings/usage",
    note: "Subscription usage and limits live in the Claude usage settings.",
    envVar: null,
    configKey: null,
  },
  {
    id: "qwen-code",
    label: "Qwen Code",
    kind: "link",
    dashboardUrl: "https://chat.qwen.ai/",
    note: "No account-wide usage source is connected here; account and plan details live in the Qwen console.",
    envVar: null,
    configKey: null,
  },
  {
    id: "codex",
    label: "Codex",
    kind: "link",
    dashboardUrl: "https://chatgpt.com/codex/settings",
    note: "Codex subscription and usage details live in the ChatGPT Codex settings.",
    envVar: null,
    configKey: null,
  },
  {
    id: "muse",
    label: "Muse",
    kind: "live",
    dashboardUrl: "https://dev.meta.ai/docs/muse-code",
    dashboardLabel: "Muse docs",
    note: "Subscription allowance from your `muse login` session on this machine — no API key to paste.",
    envVar: null,
    configKey: null,
  },
  {
    id: "github-copilot",
    label: "GitHub Copilot",
    kind: "link",
    dashboardUrl: "https://github.com/settings/copilot",
    note: "GitHub has deprecated the personal-account billing endpoints and offers no public API for individual Copilot subscription, billing or usage data — check usage in the Copilot settings page.",
    envVar: null,
    configKey: null,
  },
  {
    id: "antigravity",
    label: "Antigravity",
    kind: "link",
    dashboardUrl: "https://antigravity.google/",
    note: "No individual usage source is connected here; account details live in the Antigravity console.",
    envVar: null,
    configKey: null,
  },
  {
    id: "kiro",
    label: "Kiro",
    kind: "link",
    dashboardUrl: "https://app.kiro.dev/account",
    note: "Kiro credits and subscription details live in the Kiro account console.",
    envVar: null,
    configKey: null,
  },
];

export function modelProviderById(id: string): ModelProviderRow | undefined {
  return MODEL_PROVIDERS.find((p) => p.id === id);
}

/** A number field that is actually a finite number (null/undefined/"12" all fail). */
function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/** A string field that is a non-empty string, else null. */
function str(v: unknown): string | null {
  return typeof v === "string" && v ? v : null;
}

/**
 * Upstream error text from the common error shapes we've seen: the
 * `{ error: { message } }` and `{ error: "..." }` forms, plus top-level
 * `{ message: "..." }` and `{ message: "...", errors: [...] }`.
 */
/** Next step appended to every "key rejected" message (plain English, no upstream text). */
const REJECTED_KEY_NEXT_STEP =
  "Check the key was copied in full, then use Replace key to paste it again.";
/** Network-level failure text: the request never got an HTTP status back. */
const unreachableMessage = (label: string): string =>
  `${label} could not be reached. Check your internet connection, then press Retry.`;

function upstreamError(body: unknown, fallback: string): string {
  if (typeof body === "object" && body !== null) {
    const obj = body as Record<string, unknown>;
    const err = obj.error;
    if (typeof err === "string" && err.trim()) return err.trim();
    if (typeof err === "object" && err !== null) {
      const msg = (err as { message?: unknown }).message;
      if (typeof msg === "string" && msg.trim()) return msg.trim();
    }
    const top = str(obj.message);
    if (top && top.trim() && top.length <= 300) return top.trim();
  }
  return fallback;
}

// ---------------------------------------------------------------------------
// OpenRouter
// ---------------------------------------------------------------------------

export interface OpenRouterCredits {
  totalCredits: number | null;
  totalUsage: number | null;
  remaining: number | null;
}

export interface OpenRouterKeyInfo {
  label: string | null;
  usageDaily: number | null;
  usageWeekly: number | null;
  usageMonthly: number | null;
  /** null = this key has no spend limit set. */
  limit: number | null;
  limitRemaining: number | null;
  rateLimit: { requests: number | null; interval: string | null } | null;
}

interface OpenRouterCreditsBody {
  data?: { total_credits?: unknown; total_usage?: unknown };
}

interface OpenRouterKeyBody {
  data?: {
    label?: unknown;
    usage_daily?: unknown;
    usage_weekly?: unknown;
    usage_monthly?: unknown;
    limit?: unknown;
    limit_remaining?: unknown;
    rate_limit?: { requests?: unknown; interval?: unknown } | null;
  };
}

export function parseOpenRouterCredits(body: unknown): OpenRouterCredits {
  const data = (body as OpenRouterCreditsBody | null)?.data ?? {};
  const totalCredits = num(data.total_credits);
  const totalUsage = num(data.total_usage);
  return {
    totalCredits,
    totalUsage,
    remaining: totalCredits != null && totalUsage != null ? totalCredits - totalUsage : null,
  };
}

export function parseOpenRouterKey(body: unknown): OpenRouterKeyInfo {
  const data = (body as OpenRouterKeyBody | null)?.data ?? {};
  const rateLimit = data.rate_limit;
  return {
    label: typeof data.label === "string" && data.label ? data.label : null,
    usageDaily: num(data.usage_daily),
    usageWeekly: num(data.usage_weekly),
    usageMonthly: num(data.usage_monthly),
    limit: num(data.limit),
    limitRemaining: num(data.limit_remaining),
    rateLimit:
      rateLimit && typeof rateLimit === "object"
        ? {
            requests: num(rateLimit.requests),
            interval: typeof rateLimit.interval === "string" ? rateLimit.interval : null,
          }
        : null,
  };
}

async function getOpenRouterJson(
  path: string,
  apiKey: string,
): Promise<{ body: unknown; status: number }> {
  const res = await fetch(`${OPENROUTER_BASE}${path}`, {
    headers: { Authorization: `Bearer ${apiKey}` },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  const body = await parseJsonResponse<unknown>(res, "OpenRouter");
  return { body, status: res.status };
}

export interface OpenRouterSpend {
  credits: OpenRouterCredits | null;
  creditsError: string | null;
  key: OpenRouterKeyInfo | null;
  keyError: string | null;
}

/**
 * Fetch both OpenRouter endpoints in parallel. Per-endpoint failures are
 * isolated: a key that can read `/key` but is refused by `/credits` (the
 * credits endpoint requires an OpenRouter management key) still renders its
 * key-side data with a clear note about the failed half, instead of losing
 * everything to one upstream restriction.
 */
export async function fetchOpenRouterSpend(apiKey: string): Promise<OpenRouterSpend> {
  const [credits, key] = await Promise.allSettled([
    getOpenRouterJson("/credits", apiKey),
    getOpenRouterJson("/key", apiKey),
  ]);

  const settle = (
    part: PromiseSettledResult<{ body: unknown; status: number }>,
  ): { data: unknown | null; error: string | null } => {
    if (part.status === "fulfilled") {
      const { body, status } = part.value;
      if (status === 401) {
        return { data: null, error: `OpenRouter rejected the API key. ${REJECTED_KEY_NEXT_STEP}` };
      }
      if (status >= 400) {
        return { data: null, error: upstreamError(body, `OpenRouter API returned ${status}`) };
      }
      return { data: body, error: null };
    }
    return {
      data: null,
      error: unreachableMessage("OpenRouter"),
    };
  };

  const creditsPart = settle(credits);
  const keyPart = settle(key);
  return {
    credits: creditsPart.data != null ? parseOpenRouterCredits(creditsPart.data) : null,
    creditsError: creditsPart.error,
    key: keyPart.data != null ? parseOpenRouterKey(keyPart.data) : null,
    keyError: keyPart.error,
  };
}

// ---------------------------------------------------------------------------
// opencode Go
// ---------------------------------------------------------------------------

export interface OpenCodeGoWindow {
  /** Stable window id, e.g. "five_hour" | "weekly" | "monthly". */
  id: string;
  label: string;
  /** 0–100, percent of this rolling window consumed. */
  usedPct: number | null;
  /** Dollar spend inside the window, when the API reports one. */
  usedUsd: number | null;
  /** Window's dollar limit, when the API reports one. */
  limitUsd: number | null;
  /** ISO timestamp for when the window resets, when reported. */
  resetsAt: string | null;
}

export interface OpenCodeGoUsage {
  windows: OpenCodeGoWindow[];
  /** True when the response parsed but no window shape was recognized. */
  unrecognized: boolean;
}

const GO_WINDOW_LABELS: Record<string, string> = {
  five_hour: "5-hour window",
  "5h": "5-hour window",
  fivehour: "5-hour window",
  daily: "Daily window",
  weekly: "Weekly window",
  monthly: "Monthly window",
};

function windowLabel(id: string): string {
  const known = GO_WINDOW_LABELS[id.toLowerCase().replace(/[-_\s]/g, "")] ?? null;
  if (known) return known;
  const text = id.replace(/[_-]+/g, " ").trim();
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : "Usage window";
}

function clampPct(v: number): number {
  return Math.max(0, Math.min(100, v));
}

/** Percent out of a window object, tolerating 0–1 ratios and 0–100 percents. */
function windowPct(win: Record<string, unknown>): number | null {
  for (const k of ["utilization", "used_percent", "usedPercent", "percent_used", "percentUsed"]) {
    const v = num(win[k]);
    if (v != null) return clampPct(v <= 1 ? v * 100 : v);
  }
  for (const k of ["percent", "percentage", "pct", "usedPct"]) {
    const v = num(win[k]);
    if (v != null) return clampPct(v);
  }
  const used = num(win.used) ?? num(win.usage) ?? num(win.spent) ?? num(win.cost);
  const limit = num(win.limit) ?? num(win.cap) ?? num(win.allowance) ?? num(win.max);
  if (used != null && limit != null && limit > 0) return clampPct((used / limit) * 100);
  return null;
}

function windowResetsAt(win: Record<string, unknown>): string | null {
  for (const k of ["resets_at", "reset_at", "resetsAt", "resetAt"]) {
    const v = win[k];
    if (typeof v === "string" && v && !Number.isNaN(Date.parse(v)))
      return new Date(v).toISOString();
  }
  const unix = num(win.resets_at_unix) ?? num(win.reset_at_unix) ?? num(win.resetsAtUnix);
  if (unix != null && unix > 0) {
    return new Date(unix < 1e12 ? unix * 1000 : unix).toISOString();
  }
  return null;
}

/** One recognized window entry from an id/name-ish key and a window object. */
function windowFromEntry(id: string, win: Record<string, unknown>): OpenCodeGoWindow {
  const used = num(win.used) ?? num(win.usage) ?? num(win.spent) ?? num(win.cost);
  const limit = num(win.limit) ?? num(win.cap) ?? num(win.allowance) ?? num(win.max);
  return {
    id,
    label: typeof win.label === "string" && win.label ? win.label : windowLabel(id),
    usedPct: windowPct(win),
    usedUsd: used != null && used <= 10_000 ? used : null,
    limitUsd: limit != null && limit <= 10_000 ? limit : null,
    resetsAt: windowResetsAt(win),
  };
}

const WINDOW_ID_KEYS = ["id", "type", "window", "name", "key", "period", "granularity"] as const;

/**
 * Extract rolling usage windows from the Go usage response. The endpoint has
 * no published response schema, so this accepts the plausible shapes —
 * `{ windows: [...] }`, `{ data: { windows: [...] } }`, or a keyed object of
 * window entries (`five_hour` / `weekly` / `monthly`, optionally nested under
 * `usage`) — and reports `unrecognized` instead of guessing when none match.
 */
export function parseOpenCodeGoUsage(body: unknown): OpenCodeGoUsage {
  const windows: OpenCodeGoWindow[] = [];
  const push = (id: string, win: unknown): void => {
    if (!id || typeof win !== "object" || win === null || Array.isArray(win)) return;
    windows.push(windowFromEntry(id, win as Record<string, unknown>));
  };

  const scopes: unknown[] = [body];
  if (typeof body === "object" && body !== null) scopes.push((body as { data?: unknown }).data);
  for (const scope of scopes) {
    if (typeof scope !== "object" || scope === null) continue;
    const obj = scope as Record<string, unknown>;

    const list = obj.windows;
    if (Array.isArray(list)) {
      for (const entry of list) {
        if (typeof entry !== "object" || entry === null) continue;
        const e = entry as Record<string, unknown>;
        const id = WINDOW_ID_KEYS.map((k) => e[k]).find(
          (v): v is string => typeof v === "string" && !!v,
        );
        push(id ?? `window-${windows.length}`, e);
      }
      if (windows.length) return { windows, unrecognized: false };
    }

    const usageScope =
      typeof obj.usage === "object" && obj.usage !== null && !Array.isArray(obj.usage)
        ? (obj.usage as Record<string, unknown>)
        : obj;
    for (const [key, value] of Object.entries(usageScope)) {
      if (typeof value !== "object" || value === null || Array.isArray(value)) continue;
      const win = value as Record<string, unknown>;
      // Only trust an entry when the KEY names a known window or the object
      // itself carries explicit window signals (a percent/utilization field
      // or a reset timestamp). A bare `{ cost: 0.05 }` must not become a row.
      const keyIsWindow = GO_WINDOW_LABELS[key.toLowerCase().replace(/[-_\s]/g, "")] != null;
      if (keyIsWindow || windowPct(win) != null || windowResetsAt(win) != null) push(key, win);
    }
    if (windows.length) return { windows, unrecognized: false };
  }

  return { windows: [], unrecognized: true };
}

/**
 * Fetch opencode Go's rolling usage windows. Throws with a clean message on
 * any failure — the route maps that to a 502 and the row shows a retryable
 * error. Unlike OpenRouter there is exactly one endpoint, so there is no
 * per-part error isolation to preserve.
 */
export async function fetchOpenCodeGoUsage(apiKey: string): Promise<OpenCodeGoUsage> {
  let res: Response;
  try {
    res = await fetch(OPENCODE_GO_USAGE_URL, {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch {
    throw new Error(unreachableMessage("The opencode Go usage API"));
  }
  const body = await parseJsonResponse<unknown>(res, "opencode Go");
  if (res.status === 401)
    throw new Error(`opencode rejected the API key. ${REJECTED_KEY_NEXT_STEP}`);
  if (res.status >= 400)
    throw new Error(upstreamError(body, `opencode Go API returned ${res.status}`));
  return parseOpenCodeGoUsage(body);
}

// ---------------------------------------------------------------------------
// DeepInfra
// ---------------------------------------------------------------------------

export interface DeepInfraScopedCredit {
  name: string;
  grantedUsd: number | null;
  remainingUsd: number | null;
  expired: boolean;
}

export interface DeepInfraChecklist {
  /**
   * Remaining prepaid credits in USD. DeepInfra's `/payment/checklist`
   * reports `stripe_balance` as negative funds including recent usage and
   * `recent` as usage since the last invoice; subtracting `recent` gives prepaid
   * credits shown in the billing page. Zero when none remain; null when the
   * account is owed money.
   */
  availableUsd: number | null;
  /** Amount owed in USD — positive `stripe_balance` means money owed. */
  owedUsd: number | null;
  /** Usage since the most recent invoice, USD (as DeepInfra reports it). */
  recentUsd: number | null;
  /** Account spending limit, USD, when one is set. */
  limitUsd: number | null;
  suspended: boolean;
  suspendReason: string | null;
  /** Credits spendable only on certain models, converted to USD. */
  scopedCredits: DeepInfraScopedCredit[];
}

export interface DeepInfraUsageMonth {
  /** YYYY.MM period as reported. */
  period: string;
  /** Total cost for the month, converted from reported CENTS to USD. */
  totalUsd: number | null;
}

export interface DeepInfraSpend {
  checklist: DeepInfraChecklist | null;
  checklistError: string | null;
  usage: DeepInfraUsageMonth[] | null;
  usageError: string | null;
}

interface DeepInfraChecklistBody {
  stripe_balance?: unknown;
  recent?: unknown;
  limit?: unknown;
  suspended?: unknown;
  suspend_reason?: unknown;
  scoped_credits?: unknown;
}

/**
 * Parse the authenticated `GET /payment/checklist` response
 * (https://docs.deepinfra.com/api-reference/billing/get-checklist). There is
 * no dedicated "prepaid credits" field in that response — the billing page's
 * PREPAID CREDITS number adds up from two of its fields:
 * `stripe_balance` ("negative value indicates funds ready-to-spend", a
 * negative amount that includes pending usage) and `recent` ("usage since
 * most recent invoice"). So remaining credit = max(0, -stripe_balance -
 * recent); the user-visible check is the billing page showing, e.g.,
 * -9.94 -(-7.13) → $2.81 prepaid alongside $7.13 monthly usage. A positive
 * balance means money owed — never render it as credit.
 * Checklist dollar fields are USD; scoped credits are reported in CENTS and
 * converted here. Returns null when the 200 body doesn't carry the required
 * fields, so a shape change reads as an error instead of an all-dash row.
 * Fetched without the optional `compute_owed` query flag (the default), which
 * is the response shape the card's figures are verified against.
 */
export function parseDeepInfraChecklist(body: unknown): DeepInfraChecklist | null {
  if (typeof body !== "object" || body === null) return null;
  const c = body as DeepInfraChecklistBody;
  // `stripe_balance` and `recent` are required, non-null numbers in the schema.
  if (num(c.stripe_balance) == null || num(c.recent) == null) return null;
  const stripeBalance = num(c.stripe_balance) as number;
  const scoped: DeepInfraScopedCredit[] = Array.isArray(c.scoped_credits)
    ? c.scoped_credits.flatMap((s) => {
        if (typeof s !== "object" || s === null) return [];
        const sc = s as Record<string, unknown>;
        const name = str(sc.name);
        if (!name) return [];
        return [
          {
            name,
            grantedUsd:
              num(sc.granted_cents) != null ? (num(sc.granted_cents) as number) / 100 : null,
            remainingUsd:
              num(sc.remaining_cents) != null ? (num(sc.remaining_cents) as number) / 100 : null,
            expired: sc.expired === true,
          },
        ];
      })
    : [];
  return {
    availableUsd: Math.max(0, Math.round((-stripeBalance - (num(c.recent) as number)) * 100) / 100),
    owedUsd: stripeBalance > 0 ? stripeBalance : null,
    recentUsd: num(c.recent),
    limitUsd: num(c.limit),
    suspended: c.suspended === true,
    suspendReason: str(c.suspend_reason),
    scopedCredits: scoped,
  };
}

/**
 * Parse the authenticated `GET /v1/payment/usage?from=<YYYY.MM>&to=<YYYY.MM>`
 * response (https://docs.deepinfra.com/api-reference/billing/usage). The
 * documented `total_cost` is in CENTS; converted to USD here.
 */
export function parseDeepInfraUsage(body: unknown): {
  months: DeepInfraUsageMonth[];
  unrecognized: boolean;
} {
  const monthsRaw = (body as { months?: unknown } | null)?.months;
  if (!Array.isArray(monthsRaw)) return { months: [], unrecognized: true };
  const months = monthsRaw.flatMap((m) => {
    if (typeof m !== "object" || m === null) return [];
    const month = m as Record<string, unknown>;
    const period = str(month.period);
    if (!period) return [];
    const cents = num(month.total_cost);
    return [{ period, totalUsd: cents != null ? cents / 100 : null }];
  });
  return { months, unrecognized: false };
}

async function getDeepInfraJson(
  path: string,
  apiKey: string,
): Promise<{ body: unknown; status: number }> {
  const res = await fetch(`${DEEPINFRA_BASE}${path}`, {
    headers: { Authorization: `Bearer ${apiKey}` },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  const body = await parseJsonResponse<unknown>(res, "DeepInfra");
  return { body, status: res.status };
}

/** YYYY.MM of `date`, and of the month before it. */
function deepInfraMonthRanges(now = new Date()): { current: string; previous: string } {
  const pad = (n: number): string => String(n).padStart(2, "0");
  const current = `${now.getUTCFullYear()}.${pad(now.getUTCMonth() + 1)}`;
  const prevDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  const previous = `${prevDate.getUTCFullYear()}.${pad(prevDate.getUTCMonth() + 1)}`;
  return { current, previous };
}

/** Internal for tests: the YYYY.MM `from`/`to` the usage fetch covers. */
export function deepInfraUsageRange(now?: Date): string {
  const r = deepInfraMonthRanges(now);
  return `from=${r.previous}&to=${r.current}`;
}

/**
 * Fetch DeepInfra's checklist (balance/limit) and the current + previous
 * month's usage in parallel, isolating per-part failures the way OpenRouter
 * does: a checklist refusal still renders the usage half, and vice versa.
 */
export async function fetchDeepInfraSpend(apiKey: string): Promise<DeepInfraSpend> {
  const range = deepInfraUsageRange();
  const [checklist, usage] = await Promise.allSettled([
    getDeepInfraJson("/payment/checklist", apiKey),
    getDeepInfraJson(`/payment/usage?${range}`, apiKey),
  ]);

  const settle = (
    part: PromiseSettledResult<{ body: unknown; status: number }>,
    label: string,
  ): { data: unknown | null; error: string | null } => {
    if (part.status === "fulfilled") {
      const { body, status } = part.value;
      if (status === 401)
        return { data: null, error: `${label} rejected the API key. ${REJECTED_KEY_NEXT_STEP}` };
      if (status >= 400) {
        return { data: null, error: upstreamError(body, `${label} API returned ${status}`) };
      }
      return { data: body, error: null };
    }
    return {
      data: null,
      error: unreachableMessage(label),
    };
  };

  const checklistPart = settle(checklist, "DeepInfra");
  const usagePart = settle(usage, "DeepInfra");
  const UNRECOGNIZED = "DeepInfra responded in a format this build doesn't recognize.";
  const checklistParsed =
    checklistPart.data != null && checklistPart.error == null
      ? parseDeepInfraChecklist(checklistPart.data)
      : null;
  const usageParsed =
    usagePart.data != null && usagePart.error == null ? parseDeepInfraUsage(usagePart.data) : null;
  return {
    checklist: checklistParsed,
    checklistError: checklistParsed ? checklistPart.error : (checklistPart.error ?? UNRECOGNIZED),
    usage: usageParsed && !usageParsed.unrecognized ? usageParsed.months : null,
    usageError:
      usageParsed && !usageParsed.unrecognized
        ? usagePart.error
        : (usagePart.error ?? UNRECOGNIZED),
  };
}

// ---------------------------------------------------------------------------
// Muse
// ---------------------------------------------------------------------------

export interface MuseUsage {
  /** Subscription tier name, e.g. "Muse Code Everyday Usage". */
  tier: string | null;
  /**
   * Rolling allowance windows, in the opencode Go window shape (dollars are
   * never reported, so both stay null) so the tab renders them with the same
   * percent bars.
   */
  windows: OpenCodeGoWindow[];
  /** True when the response parsed but no allowance window was recognized. */
  unrecognized: boolean;
  /** Provider refusal classification when no allowance is available. */
  reason?: string | null;
  /** Provider-provided explanation for an unavailable allowance. */
  hint?: string | null;
  /** Provider explanation when a successful response contains no windows. */
  message: string | null;
}

const MUSE_WINDOW_LABELS: Record<string, string> = {
  window: "Current window",
  weekly: "Weekly",
};

function museResetsAt(ms: unknown): string | null {
  const t = num(ms);
  if (t == null) return null;
  const d = new Date(t);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/**
 * Parse the `muse usage --json` response (observed 2026-11-06: `{ allowance:
 * { tier, window: { usedPercent, resetsAtMs }, weekly: {...} }, reason, hint
 * }`). Unknown allowance members shaped like a window (a `usedPercent`
 * number or a `resetsAtMs` timestamp) are accepted by the same rule, so a
 * new window key renders instead of failing the whole card.
 */
export function parseMuseUsage(body: unknown): MuseUsage {
  const allowance =
    typeof body === "object" && body !== null ? (body as { allowance?: unknown }).allowance : null;
  if (typeof allowance !== "object" || allowance === null || Array.isArray(allowance)) {
    const refusal = museRefusal(body);
    const reason =
      typeof body === "object" && body !== null ? (body as Record<string, unknown>).reason : null;
    const hint =
      typeof body === "object" && body !== null ? (body as Record<string, unknown>).hint : null;
    const message =
      typeof reason === "string" && reason.trim() && typeof hint === "string" && hint.trim()
        ? hint.trim()
        : refusal;
    return {
      tier: null,
      windows: [],
      unrecognized: !message,
      reason: typeof reason === "string" ? reason : null,
      hint: typeof hint === "string" ? hint : null,
      message,
    };
  }
  const rec = allowance as Record<string, unknown>;
  const windows: OpenCodeGoWindow[] = [];
  for (const [key, value] of Object.entries(rec)) {
    if (typeof value !== "object" || value === null || Array.isArray(value)) continue;
    const win = value as Record<string, unknown>;
    const usedRaw = num(win.usedPercent);
    const usedPct = usedRaw != null ? clampPct(usedRaw <= 1 ? usedRaw * 100 : usedRaw) : null;
    const resetsAt = museResetsAt(win.resetsAtMs);
    if (usedPct == null && resetsAt == null) continue;
    windows.push({
      id: key,
      label: MUSE_WINDOW_LABELS[key] ?? windowLabel(key),
      usedPct,
      usedUsd: null,
      limitUsd: null,
      resetsAt,
    });
  }
  if (!windows.length) return { tier: str(rec.tier), windows, unrecognized: true, message: null };
  return { tier: str(rec.tier), windows, unrecognized: false, message: null };
}

/** Actionable error text from a Muse response that carries no windows. */
function museRefusal(body: unknown): string | null {
  if (typeof body !== "object" || body === null) return null;
  const rec = body as Record<string, unknown>;
  for (const k of ["reason", "hint", "error", "message"]) {
    const v = rec[k];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return null;
}

/** Map a `muse usage` spawn failure to the row's retryable error text. */
function museExecError(err: unknown): string {
  const code = (err as { code?: unknown })?.code;
  if (code === "ENOENT") {
    return "Muse CLI is not on PATH — install it, then run `muse login` on this machine.";
  }
  if ((err as { killed?: boolean })?.killed) {
    return "Muse usage check timed out — retry from the row.";
  }
  const stderr = (err as { stderr?: unknown })?.stderr;
  if (typeof stderr === "string" && stderr.trim()) return stderr.trim();
  if (err instanceof Error && err.message.trim()) return err.message.trim();
  return "Could not read the Muse allowance.";
}

/**
 * Fetch the local Muse subscription allowance via `muse usage --json` — the
 * machine's `muse login` session, not a pasted API key, so there is no
 * secret to store and nothing to fall back to. Throws with an actionable
 * message when the CLI is missing, the session is not logged in, or the
 * output cannot be read; the route maps that to a 502 the row renders with
 * a retry affordance.
 */
export async function fetchMuseUsage(): Promise<MuseUsage> {
  let stdout: string;
  let stderr: string;
  try {
    ({ stdout, stderr } = await new Promise<{ stdout: string; stderr: string }>(
      (resolve, reject) => {
        execFile("muse", ["usage", "--json"], { timeout: FETCH_TIMEOUT_MS }, (err, out, errOut) => {
          if (err) reject(err);
          else resolve({ stdout: String(out), stderr: String(errOut) });
        });
      },
    ));
  } catch (err) {
    throw new Error(museExecError(err));
  }
  // A logged-out session exits 0 with empty stdout and the hint on stderr —
  // the exit code alone cannot tell success from "run `muse login` first".
  let body: unknown;
  try {
    body = JSON.parse(stdout);
  } catch {
    throw new Error(stderr.trim() || "Muse usage returned output this build could not read.");
  }
  const usage = parseMuseUsage(body);
  if (usage.unrecognized) {
    throw new Error(
      museRefusal(body) ?? "Muse responded in a format this build doesn't recognize.",
    );
  }
  return usage;
}
