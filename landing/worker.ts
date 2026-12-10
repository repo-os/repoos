/** Public marketing-site endpoint. No RepoOS control-plane imports or runtime dependencies. */
interface RateLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}
export interface LandingEnv {
  ASSETS: { fetch(request: Request): Promise<Response> };
  HUB_DOWNLOADS?: {
    get(key: string): Promise<{
      body: ReadableStream | null;
      httpMetadata?: { contentType?: string };
      size?: number;
    } | null>;
  };
  REPOOS_RESEND_API_KEY?: string;
  ENQUIRY_FROM?: string;
  ENQUIRY_RATE_LIMITER?: RateLimiter;
  ENQUIRY_GLOBAL_LIMITER?: RateLimiter;
}

const HUB_APK_KEY = "repoos-hub.apk";
const HUB_VERSION_KEY = "version.json";

export async function serveHubDownload(
  request: Request,
  env: LandingEnv,
  pathname: string,
): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
  }
  const bucket = env.HUB_DOWNLOADS;
  if (!bucket) return new Response("Not found", { status: 404 });
  const isVersion = pathname === "/downloads/version.json";
  const object = await bucket.get(isVersion ? HUB_VERSION_KEY : HUB_APK_KEY);
  if (!object) return new Response("Not found", { status: 404 });
  const headers = new Headers({
    "Cache-Control": isVersion ? "public, max-age=60" : "public, max-age=300",
    "X-Content-Type-Options": "nosniff",
    "Content-Type": isVersion
      ? "application/json; charset=utf-8"
      : "application/vnd.android.package-archive",
  });
  if (!isVersion) headers.set("Content-Disposition", 'attachment; filename="RepoOSHub.apk"');
  if (object.size !== undefined) headers.set("Content-Length", String(object.size));
  return new Response(request.method === "HEAD" ? null : object.body, { status: 200, headers });
}

const MAX_BYTES = 24_000;
const TIMINGS = new Set([
  "Exploring possibilities",
  "Ready to start soon",
  "We have a target launch date",
]);
function json(status: number, ok: boolean): Response {
  return Response.json(
    { ok },
    {
      status,
      headers: {
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        ...(status === 429 ? { "Retry-After": "60" } : {}),
        ...(status === 405 ? { Allow: "POST" } : {}),
      },
    },
  );
}
function singleLine(value: unknown, max: number): value is string {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    value.length <= max &&
    // oxlint-disable-next-line no-control-regex -- Reject control characters in email/header fields.
    !/[\x00-\x1f\x7f]/.test(value)
  );
}
function validEmail(value: unknown): value is string {
  return (
    singleLine(value, 254) &&
    /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/.test(
      value,
    )
  );
}
async function readBody(request: Request): Promise<string> {
  // Content-Length alone is not a bound: chunked bodies may omit or lie about it.
  const reader = request.body?.getReader();
  if (!reader) return "";
  let size = 0;
  const chunks: Uint8Array[] = [];
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BYTES) {
        await reader.cancel();
        throw new RangeError("Request too large");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}
async function hash(value: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function handleEnquiry(request: Request, env: LandingEnv): Promise<Response> {
  if (request.method !== "POST") return json(405, false);
  const origin = new URL(request.url).origin;
  if (
    request.headers.get("Origin") !== origin ||
    request.headers.get("Sec-Fetch-Site") === "cross-site"
  )
    return json(403, false);
  if (
    request.headers.get("Content-Type")?.split(";", 1)[0]?.trim().toLowerCase() !==
    "application/json"
  )
    return json(415, false);
  const length = Number(request.headers.get("Content-Length") || 0);
  if (!Number.isFinite(length) || length < 0 || length > MAX_BYTES) return json(413, false);
  if (
    !env.REPOOS_RESEND_API_KEY ||
    !env.ENQUIRY_FROM ||
    !env.ENQUIRY_RATE_LIMITER ||
    !env.ENQUIRY_GLOBAL_LIMITER
  )
    return json(503, false);

  try {
    const limited = await env.ENQUIRY_RATE_LIMITER.limit({
      key: await hash(`enquiry:${request.headers.get("CF-Connecting-IP") || "unknown"}`),
    });
    if (!limited.success) return json(429, false);
  } catch {
    return json(503, false);
  }

  let data: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(await readBody(request));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return json(400, false);
    data = parsed as Record<string, unknown>;
  } catch (error) {
    return json(error instanceof RangeError ? 413 : 400, false);
  }
  if (typeof data.website !== "string" || data.website.length > 300) return json(400, false);
  // Silently discard the hidden bot field. Never send an acknowledgement to a visitor.
  if (data.website.trim()) return json(200, true);
  if (
    !singleLine(data.name, 160) ||
    !validEmail(data.email) ||
    typeof data.problem !== "string" ||
    !data.problem.trim() ||
    data.problem.length > 5000 ||
    // oxlint-disable-next-line no-control-regex -- Allow only ordinary newlines/tabs in the plain-text brief.
    /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(data.problem) ||
    typeof data.timing !== "string" ||
    !TIMINGS.has(data.timing) ||
    typeof data.submissionId !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      data.submissionId,
    )
  )
    return json(400, false);

  const payload = {
    from: env.ENQUIRY_FROM,
    to: ["hello@repoos.org"],
    reply_to: data.email.trim(),
    subject: "RepoOS — new project enquiry",
    text: `New For Clients enquiry\n\nName / company: ${data.name.trim()}\nWork email: ${data.email.trim()}\nTiming: ${data.timing}\n\nProject / problem:\n${data.problem.trim()}\n`,
  };
  // Hash the content too: an edited draft with a reused ID cannot collide with a prior send.
  const idempotencyKey = `enquiry/${data.submissionId}/${await hash(JSON.stringify(payload))}`;
  try {
    const globalLimit = await env.ENQUIRY_GLOBAL_LIMITER.limit({ key: "enquiry-global" });
    if (!globalLimit.success) return json(429, false);
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.REPOOS_RESEND_API_KEY}`,
        "Content-Type": "application/json",
        "Idempotency-Key": idempotencyKey,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10_000),
      redirect: "error",
    });
    if (!response.ok) return json(502, false);
    const result = (await response.json()) as { id?: unknown };
    if (typeof result.id !== "string" || !result.id) return json(502, false);
    return json(200, true);
  } catch {
    // No provider responses, keys, client details, or project briefs in logs or errors.
    return json(502, false);
  }
}

/**
 * Agent entry points. An agent's very first step reads these, and on
 * 2026-10-21 Cloudflare kept serving a cached 404 for hours after a deploy.
 * A miss is never cacheable; a hit is cached briefly and revalidated, so a new
 * deploy shows up within minutes without a manual purge.
 */
const AGENT_TEXT_PATHS = new Set(["/llms.txt", "/index.md", "/robots.txt", "/sitemap.xml"]);
export const AGENT_TEXT_CACHE_CONTROL = "public, max-age=300, must-revalidate";

/**
 * Guessable agent entry points that used to 404 (v0.5.75 QA). Each one is
 * either served elsewhere for real (`/llms-full.txt` lives with the docs) or
 * pointed at the canonical raw file (`AGENTS.md` in the repository). A
 * permanent redirect keeps a single source and resolves the URL.
 */
const AGENT_REDIRECTS = new Map<string, string>([
  ["/llms-full.txt", "https://docs.repoos.org/llms-full.txt"],
  ["/AGENTS.md", "https://raw.githubusercontent.com/repo-os/repoos/main/AGENTS.md"],
  ["/.well-known/llms.txt", "/llms.txt"],
  ["/docs", "https://docs.repoos.org/"],
]);

/** Absolute-or-site-relative redirect target for a guessable agent URL. */
export function agentRedirect(pathname: string): string | null {
  return AGENT_REDIRECTS.get(pathname) ?? null;
}

/**
 * Same rule as user-docs/worker.ts: Markdown wins only when it is listed and
 * its q-value is at least HTML's. A missing Accept or a bare wildcard stays HTML.
 */
export function prefersMarkdown(accept: string | null): boolean {
  if (!accept || accept.trim() === "*/*") return false;
  const ranges = new Map<string, number>();
  for (const part of accept.split(",")) {
    const [rawType, ...parameters] = part.trim().toLowerCase().split(";");
    if (!rawType) continue;
    const qParameter = parameters.find((parameter) => /^\s*q\s*=/.test(parameter));
    const parsedQ = qParameter ? Number(qParameter.split("=")[1]) : 1;
    const quality = Number.isFinite(parsedQ) ? Math.max(0, Math.min(1, parsedQ)) : 0;
    ranges.set(rawType.trim(), quality);
  }
  const markdownQ = ranges.get("text/markdown");
  if (markdownQ === undefined || markdownQ === 0) return false;
  const htmlQ = ranges.get("text/html") ?? ranges.get("*/*") ?? 0;
  return markdownQ >= htmlQ;
}

export async function serveAgentText(request: Request, env: LandingEnv): Promise<Response> {
  const asset = await env.ASSETS.fetch(request);
  const headers = new Headers(asset.headers);
  headers.set("Cache-Control", asset.ok ? AGENT_TEXT_CACHE_CONTROL : "no-store");
  if (asset.ok) {
    const pathname = new URL(request.url).pathname;
    headers.set(
      "Content-Type",
      pathname === "/index.md"
        ? "text/markdown; charset=utf-8"
        : pathname === "/sitemap.xml"
          ? "application/xml; charset=utf-8"
          : "text/plain; charset=utf-8",
    );
  }
  return new Response(asset.body, { status: asset.status, statusText: asset.statusText, headers });
}

export default {
  async fetch(request: Request, env: LandingEnv): Promise<Response> {
    const url = new URL(request.url);
    if (
      url.pathname === "/downloads/repoos-hub.apk" ||
      url.pathname === "/downloads/version.json"
    ) {
      return serveHubDownload(request, env, url.pathname);
    }
    if (url.pathname.startsWith("/downloads/")) return new Response("Not found", { status: 404 });
    if (
      url.pathname === "/" &&
      (request.method === "GET" || request.method === "HEAD") &&
      prefersMarkdown(request.headers.get("Accept"))
    ) {
      const markdownUrl = new URL(request.url);
      markdownUrl.pathname = "/index.md";
      const markdown = await env.ASSETS.fetch(new Request(markdownUrl, request));
      if (markdown.ok) {
        const headers = new Headers(markdown.headers);
        headers.set("Content-Type", "text/markdown; charset=utf-8");
        headers.set("Cache-Control", "private, no-store");
        headers.set("Vary", "Accept");
        return new Response(markdown.body, {
          status: markdown.status,
          statusText: markdown.statusText,
          headers,
        });
      }
    }
    const redirect = agentRedirect(url.pathname);
    if (redirect) return Response.redirect(new URL(redirect, request.url).href, 308);
    if (AGENT_TEXT_PATHS.has(url.pathname)) return serveAgentText(request, env);
    if (url.pathname === "/api/enquiry") return handleEnquiry(request, env);
    if (url.pathname.startsWith("/api/")) return json(404, false);
    if (/^\/for-clients\/?$/.test(url.pathname)) {
      // The trailing-slash form: ASSETS answers an explicit index.html path with a 307.
      url.pathname = "/for-clients/";
      return env.ASSETS.fetch(new Request(url, request));
    }
    if (
      (url.pathname === "/" || url.pathname === "/index.html") &&
      (request.method === "GET" || request.method === "HEAD")
    ) {
      const asset = await env.ASSETS.fetch(request);
      const headers = new Headers(asset.headers);
      const existing = headers.get("Vary");
      headers.set("Vary", existing ? `${existing}, Accept` : "Accept");
      return new Response(asset.body, {
        status: asset.status,
        statusText: asset.statusText,
        headers,
      });
    }
    return env.ASSETS.fetch(request);
  },
};
