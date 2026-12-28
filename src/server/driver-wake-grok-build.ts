import type { RepoOSConfig } from "../core/types.js";
import { readDotEnvSecret } from "../core/config.js";

const API = "https://api.cursor.com/v1";
export const GROK_BUILD_AGENT_ID =
  /^bc-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TIMEOUT_MS = 15_000;

export class GrokBuildDeliveryError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
    readonly retryAfterMs?: number,
    readonly kind?: "agent_busy",
  ) {
    super(message);
    this.name = "GrokBuildDeliveryError";
  }
}

function providerKey(config: RepoOSConfig): string {
  return readDotEnvSecret(config.root, "REPOOS_GROK_BUILD_API_KEY");
}

async function request(
  url: string,
  key: string,
  init: RequestInit,
  fetcher = fetch,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetcher(url, {
      ...init,
      redirect: "error",
      signal: controller.signal,
      headers: { Authorization: `Bearer ${key}`, ...(init.headers ?? {}) },
    });
    // Fetch resolves at headers. Buffer the body before clearing the timer so
    // slow or stalled response bodies are covered by the same 15s deadline.
    const body = await response.arrayBuffer();
    return new Response(body.byteLength ? body : null, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  } catch {
    throw new GrokBuildDeliveryError(
      "Grok Build API is unreachable or timed out; check outbound HTTPS and try again.",
      true,
    );
  } finally {
    clearTimeout(timer);
  }
}

async function responseCode(response: Response): Promise<string> {
  try {
    const data = (await response.json()) as { error?: unknown; code?: unknown };
    if (typeof data.code === "string") return data.code;
    if (
      data.error &&
      typeof data.error === "object" &&
      "code" in data.error &&
      typeof data.error.code === "string"
    )
      return data.error.code;
  } catch {
    /* response bodies are optional */
  }
  return "";
}

function retryAfter(response: Response): number | undefined {
  const value = response.headers.get("retry-after");
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : undefined;
}

export async function resolveGrokBuildAgentId(
  suppliedId: string,
  key: string,
  fetcher = fetch,
): Promise<string> {
  if (!GROK_BUILD_AGENT_ID.test(suppliedId)) throw new Error("Grok Build id must be bc-<uuid>.");
  const projectResponse = await request(
    `${API}/projects/${suppliedId}`,
    key,
    { method: "GET" },
    fetcher,
  );
  if (projectResponse.status === 404) {
    const agentResponse = await request(
      `${API}/agents/${suppliedId}`,
      key,
      { method: "GET" },
      fetcher,
    );
    if (agentResponse.ok) {
      const agent = (await agentResponse.json()) as { status?: unknown };
      if (agent.status === "ARCHIVED")
        throw new Error("Grok Build agent is archived; unarchive it, then register again.");
      return suppliedId;
    }
    throw new Error(
      "Grok Build Project or agent was not found or is not accessible to this key; check the id and key permissions.",
    );
  }
  if (!projectResponse.ok)
    throw new Error(
      projectResponse.status === 401
        ? "Grok Build API key is invalid; replace it in Model providers or run repoos driver wake-key grok-build."
        : `Could not read Grok Build Project (HTTP ${projectResponse.status}); check its access and status.`,
    );
  const project = (await projectResponse.json()) as {
    coordinatorAgentId?: unknown;
    status?: unknown;
  };
  if (project.status === "ARCHIVED")
    throw new Error("Grok Build Project is archived; unarchive it, then register again.");
  if (typeof project.coordinatorAgentId !== "string" || !project.coordinatorAgentId.trim())
    throw new Error(
      "Grok Build Project has no available coordinator agent; start or unarchive its coordinator, then register again.",
    );
  const id = project.coordinatorAgentId;
  if (!GROK_BUILD_AGENT_ID.test(id))
    throw new Error("Grok Build Project did not return a valid coordinator agent id.");
  const agentResponse = await request(`${API}/agents/${id}`, key, { method: "GET" }, fetcher);
  if (!agentResponse.ok)
    throw new Error(
      agentResponse.status === 401
        ? "Grok Build API key is invalid; replace it in Model providers or run repoos driver wake-key grok-build."
        : agentResponse.status === 404
          ? "Grok Build agent was not found; check the Project id and access."
          : `Could not verify Grok Build agent (HTTP ${agentResponse.status}).`,
    );
  const agent = (await agentResponse.json()) as { status?: unknown };
  if (agent.status === "ARCHIVED")
    throw new Error("Grok Build Project is archived; unarchive it, then register again.");
  return id;
}

export async function validateGrokBuildRegistration(
  config: RepoOSConfig,
  agentId: string,
): Promise<string> {
  const key = providerKey(config);
  if (!key)
    throw new Error(
      "No Grok Build API key is saved; run repoos driver wake-key grok-build or save one in Model providers.",
    );
  return resolveGrokBuildAgentId(agentId, key);
}

export async function sendGrokBuildWake(
  agentId: string,
  message: string,
  key = "",
  fetcher = fetch,
): Promise<void> {
  if (!key)
    throw new GrokBuildDeliveryError(
      "Grok Build API key is missing; save one with repoos driver wake-key grok-build.",
      false,
    );
  const url = `${API}/agents/${agentId}/runs`;
  const response = await request(
    url,
    key,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: { text: message }, delivery: "steer" }),
    },
    fetcher,
  );
  if (response.status === 202 || response.ok) return;
  const code = await responseCode(response);
  if (response.status === 403 && code === "feature_unavailable") {
    const fallback = await request(
      url,
      key,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: { text: message } }),
      },
      fetcher,
    );
    if (fallback.ok) return;
    return classify(fallback, await responseCode(fallback));
  }
  return classify(response, code);
}

/** Queue preflight after an agent_busy result. Posting remains one request per attempt. */
export async function checkGrokBuildAgentIdle(
  agentId: string,
  root: string,
  fetcher = fetch,
): Promise<void> {
  const key = readDotEnvSecret(root, "REPOOS_GROK_BUILD_API_KEY");
  if (!key)
    throw new GrokBuildDeliveryError(
      "Grok Build API key is missing; save one with repoos driver wake-key grok-build.",
      false,
    );
  const response = await request(`${API}/agents/${agentId}`, key, { method: "GET" }, fetcher);
  if (!response.ok) return classify(response, await responseCode(response));
  const agent = (await response.json()) as { status?: unknown };
  if (agent.status === "ARCHIVED")
    throw new GrokBuildDeliveryError(
      "Grok Build Project is archived; unarchive it and register again.",
      false,
    );
  // GET /v1/agents reports only ACTIVE, IDLE or ARCHIVED. ACTIVE covers a
  // running turn and waiting on background work, and a steer is accepted in
  // both, so only an unexpected status keeps waiting.
  if (agent.status !== "IDLE" && agent.status !== "ACTIVE")
    throw new GrokBuildDeliveryError(
      "Grok Build coordinator status is unavailable; the wake is queued for retry.",
      true,
      30_000,
      "agent_busy",
    );
}

function classify(response: Response, code: string): never {
  if (response.status === 409 && code === "agent_busy")
    throw new GrokBuildDeliveryError(
      "Grok Build coordinator is busy; the wake is queued for retry.",
      true,
      30_000,
      "agent_busy",
    );
  if (response.status === 429)
    throw new GrokBuildDeliveryError(
      "Grok Build rate limit reached; the wake is queued.",
      true,
      retryAfter(response),
    );
  if (response.status === 409 && code === "agent_archived")
    throw new GrokBuildDeliveryError(
      "Grok Build Project is archived; unarchive it and register again.",
      false,
    );
  if (response.status === 401)
    throw new GrokBuildDeliveryError(
      "Grok Build API key is invalid or expired; replace it in Model providers.",
      false,
    );
  if (response.status === 404)
    throw new GrokBuildDeliveryError(
      "Grok Build agent was not found; check its id and access, then register again.",
      false,
    );
  if (response.status === 400)
    throw new GrokBuildDeliveryError(
      "Grok Build rejected the wake; check that the registered id is the Project coordinator.",
      false,
    );
  if (response.status === 403)
    throw new GrokBuildDeliveryError(
      "Grok Build denied this wake; check key permissions and Project access.",
      false,
    );
  if (response.status >= 400 && response.status < 500)
    throw new GrokBuildDeliveryError(
      `Grok Build rejected the wake with HTTP ${response.status}${code ? ` (${code})` : ""}; check that the coordinator is active and the key has Project access, then register again.`,
      false,
    );
  throw new GrokBuildDeliveryError(
    `Grok Build API returned HTTP ${response.status}; RepoOS will retry.`,
    response.status >= 500,
    retryAfter(response),
  );
}
