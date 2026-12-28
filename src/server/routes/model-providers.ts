/**
 * Model providers tab routes (0327): the Agents-page "Model providers" tab's
 * backend. Three endpoints —
 *
 *   GET  /api/model-providers            static registry + per-row hasKey
 *   GET  /api/model-providers/:id/usage  live spend/usage for a "live" row
 *   POST /api/model-providers/:id/key    save (or clear) a provider API key
 *
 * Keys are stored ONLY in the gitignored `.env` via `setDotEnvSecret`, under
 * the fixed env-var names in the registry — the same env-var-secret pattern
 * as the auth/whisper secrets. They are never written to repoos.toml, never
 * logged, and never echoed back in any response (rows only ever see a
 * boolean `hasKey`). Reads additionally fall back to the coding agents' own
 * auth stores (#0676), so a provider a harness already logged into does not
 * read as having no key.
 */
import type { RouteHandler } from "./types.js";
import { json, readBody } from "./utils.js";
import { setDotEnvSecret, readDotEnvSecret } from "../../core/config.js";
import type { RepoOSConfig } from "../../core/types.js";
import {
  MODEL_PROVIDERS,
  modelProviderById,
  fetchOpenRouterSpend,
  fetchOpenCodeGoUsage,
  fetchDeepInfraSpend,
  fetchMuseUsage,
} from "../../core/providers/spend.js";
import { readProviderKey } from "../../core/providers/provider-keys.js";
import { DriverRegistrationStore } from "../driver-registration.js";

export { readProviderKey };

/** Cap on pasted key length — real provider keys are far shorter. */
const MAX_KEY_LEN = 500;

export const getModelProviders: RouteHandler = async (ctx, _req, res) => {
  const providers = MODEL_PROVIDERS.map((p) => ({
    id: p.id,
    label: p.label,
    kind: p.kind,
    dashboardUrl: p.dashboardUrl,
    dashboardLabel: p.dashboardLabel,
    note: p.note,
    hasUsageApi: p.hasUsageApi !== false,
    hasKey:
      (p.id === "grok-build"
        ? readDotEnvSecret(ctx.config.root, p.envVar!)
        : readProviderKey(ctx.config, p)
      ).length > 0,
    // A live row with no key variable reads the coding agent's own login on
    // this machine (currently only Muse) instead of a pasted API key.
    usesCliLogin: p.kind === "live" && p.envVar == null,
  }));
  return json(res, 200, { providers, at: new Date().toISOString() });
};

export const getModelProviderUsage: RouteHandler = async (ctx, _req, res, params) => {
  const row = modelProviderById(params.param1 ?? "");
  if (!row) return json(res, 404, { error: "Unknown model provider." });
  if (row.hasUsageApi === false) {
    return json(res, 400, {
      error: `${row.label} has no spend API; the saved key is used for Grok Build driver wakes.`,
    });
  }
  if (row.kind !== "live") {
    return json(res, 400, {
      error: `${row.label} has no live RepoOS usage integration — it renders as a dashboard link-out.`,
    });
  }
  try {
    // Muse reads the local `muse login` session, not a pasted key — it must
    // run before the key lookup below, which is always empty for this row.
    if (row.id === "muse") {
      try {
        const usage = await fetchMuseUsage();
        return json(res, 200, { kind: row.id, ...usage, at: new Date().toISOString() });
      } catch (err) {
        // Missing CLI or an unconfigured local login is an expected empty row
        // state, not an HTTP failure. Keep it in the usage payload so the UI
        // can show the actionable message and Retry without a failed request.
        const message = err instanceof Error ? err.message : String(err);
        return json(res, 200, {
          kind: row.id,
          tier: null,
          windows: [],
          unrecognized: false,
          reason: "usage_unavailable",
          hint: message,
          message,
          at: new Date().toISOString(),
        });
      }
    }
    const apiKey = readProviderKey(ctx.config, row);
    if (!apiKey) {
      return json(res, 400, {
        error: `No ${row.label} API key saved yet — paste one on its row first.`,
      });
    }
    if (row.id === "jev" || row.id === "clef-flash") {
      return json(res, 400, {
        error: `${row.label} has no spend API in RepoOS — the saved key is used for adaptive model routing only.`,
      });
    }
    if (row.id === "openrouter") {
      const spend = await fetchOpenRouterSpend(apiKey);
      if (!spend.credits && !spend.key) {
        return json(res, 502, {
          error: spend.creditsError ?? spend.keyError ?? "OpenRouter request failed.",
        });
      }
      return json(res, 200, { kind: row.id, ...spend, at: new Date().toISOString() });
    }
    if (row.id === "opencode-go") {
      const usage = await fetchOpenCodeGoUsage(apiKey);
      return json(res, 200, { kind: row.id, ...usage, at: new Date().toISOString() });
    }
    if (row.id === "deepinfra") {
      const spend = await fetchDeepInfraSpend(apiKey);
      if (!spend.checklist && !spend.usage) {
        return json(res, 502, {
          error: spend.checklistError ?? spend.usageError ?? "DeepInfra request failed.",
        });
      }
      return json(res, 200, { kind: row.id, ...spend, at: new Date().toISOString() });
    }
    return json(res, 400, { error: "Unknown model provider." });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return json(res, 502, { error: reason });
  }
};

export const setModelProviderKey: RouteHandler = async (ctx, req, res, params) => {
  const row = modelProviderById(params.param1 ?? "");
  if (!row) return json(res, 404, { error: "Unknown model provider." });
  if (row.id === "muse") {
    return json(res, 400, {
      error: "Muse reads your `muse login` session on this machine — there is no API key to save.",
    });
  }
  if (row.kind !== "live" || !row.envVar) {
    return json(res, 400, {
      error: `${row.label} does not support saving an API key in RepoOS yet — it renders as a dashboard link-out.`,
    });
  }
  const body = (await readBody(req)) as { key?: unknown };
  if (typeof body.key !== "string") {
    return json(res, 400, { error: "key must be a string." });
  }
  const key = body.key.trim();
  if (key.length > MAX_KEY_LEN) {
    return json(res, 400, {
      error: `That doesn't look like a valid ${row.label} key — it is too long. Paste only the key itself.`,
    });
  }
  if (/[\r\n]/.test(key)) {
    return json(res, 400, {
      error: `That doesn't look like a valid ${row.label} key — it spans more than one line. Paste the key again as a single line.`,
    });
  }
  try {
    setDotEnvSecret(ctx.config.root, row.envVar, key);
  } catch {
    // The reason stays out of the response: it names the .env path, and the
    // only user action is the same one for any write failure.
    return json(res, 500, {
      error:
        "Could not write the key to .env. Check that the repo folder is writable, then try again.",
    });
  }
  if (row.id === "grok-build") {
    if (key.length > 0) ctx.reconcileDriverWake?.(true);
    else if (
      new DriverRegistrationStore(ctx.config.root)
        .currentWake()
        ?.wakeMethod?.startsWith("grok-build:")
    )
      ctx.disableDriverWake?.(
        "Grok Build API key is missing; save one in Model providers or run repoos driver wake-key grok-build.",
      );
  }
  // Deliberately no logging anywhere in this handler, and no echo of the
  // value — the response carries only the resulting hasKey boolean.
  return json(res, 200, {
    ok: true,
    hasKey: key.length > 0,
  });
};
