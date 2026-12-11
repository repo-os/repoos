import { createHash, randomBytes } from "node:crypto";
import { Webhook } from "svix";
import type { Pool, PoolClient } from "pg";

export type Settings = {
  landingOrigin: string;
  confirmationOrigin: string;
  resendKey: string;
  audienceId: string;
  webhookSecret: string;
  from: string;
};
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
export function normalizeEmail(value: unknown): string | undefined {
  if (typeof value !== "string") return;
  const email = value.trim().toLowerCase();
  if (
    email.length > 254 ||
    !/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(
      email,
    )
  )
    return;
  const [local, domain] = email.split("@");
  if (local.length > 64 || local.startsWith(".") || local.endsWith(".") || local.includes(".."))
    return;
  if (domain.split(".").some((label) => label.length > 63)) return;
  return email;
}
const json = (status: number, value: object) => Response.json(value, { status });
type ResendEvent = {
  type: string;
  created_at?: string;
  data?: { unsubscribed?: boolean; email?: unknown; to?: unknown };
};
function isResendEvent(value: unknown): value is ResendEvent {
  if (!value || typeof value !== "object" || !("type" in value) || typeof value.type !== "string")
    return false;
  if ("created_at" in value && typeof value.created_at !== "string") return false;
  if ("data" in value && (!value.data || typeof value.data !== "object")) return false;
  return true;
}

async function readBody(req: Request, max: number): Promise<string | undefined> {
  if (Number(req.headers.get("content-length") || 0) > max) return;
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) {
        await reader.cancel();
        return;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString("utf8");
}

export function createService(pool: Pool, settings: Settings, fetcher: typeof fetch = fetch) {
  async function request(path: string, method: string, body?: object): Promise<Response> {
    return fetcher(`https://api.resend.com${path}`, {
      method,
      headers: {
        authorization: `Bearer ${settings.resendKey}`,
        "content-type": "application/json",
      },
      signal: AbortSignal.timeout(10000),
      ...(body && { body: JSON.stringify(body) }),
    });
  }
  async function requireResend(path: string, method: string, body?: object) {
    const response = await request(path, method, body);
    if (!response.ok) throw new Error(`Resend error ${response.status}`);
    return response;
  }
  async function transaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await fn(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
  async function limit(key: string, max: number): Promise<boolean> {
    const result = await pool.query(
      `INSERT INTO updates_rate_limits(key) VALUES ($1)
      ON CONFLICT (key) DO UPDATE SET
      count = CASE WHEN updates_rate_limits.window_start < now() - interval '1 hour' THEN 1 ELSE updates_rate_limits.count + 1 END,
      window_start = CASE WHEN updates_rate_limits.window_start < now() - interval '1 hour' THEN now() ELSE updates_rate_limits.window_start END
      RETURNING count`,
      [key],
    );
    return result.rows[0].count <= max;
  }
  async function subscribe(req: Request) {
    const raw = await readBody(req, 2048);
    if (raw === undefined) return json(413, { ok: false });
    let body: { email?: unknown; website?: unknown };
    try {
      body = JSON.parse(raw);
    } catch {
      return json(400, { ok: false });
    }
    const email = normalizeEmail(body?.email);
    if (!email) return json(400, { ok: false });
    if (body.website) return json(200, { ok: true, status: "pending" });
    if (!(await limit("global", 300)) || !(await limit(`email:${digest(email)}`, 3)))
      return json(429, { ok: false });
    const status = await transaction(async (client) => {
      await client.query(
        "INSERT INTO updates_subscribers(email, status) VALUES ($1, 'pending') ON CONFLICT DO NOTHING",
        [email],
      );
      const subscriber = await client.query(
        "SELECT status FROM updates_subscribers WHERE email=$1 FOR UPDATE",
        [email],
      );
      if (subscriber.rows[0].status === "active") return "already_active";
      await client.query(
        "UPDATE updates_subscribers SET status='pending', updated_at=now() WHERE email=$1",
        [email],
      );
      const token = randomBytes(32).toString("base64url");
      await client.query("DELETE FROM updates_tokens WHERE email=$1 AND consumed_at IS NULL", [
        email,
      ]);
      await client.query(
        "INSERT INTO updates_tokens(token_hash, email, expires_at) VALUES ($1,$2,now() + interval '24 hours')",
        [digest(token), email],
      );
      const url = new URL("/updates/confirm", settings.confirmationOrigin);
      url.searchParams.set("token", token);
      await requireResend("/emails", "POST", {
        from: settings.from,
        to: [email],
        subject: "Confirm RepoOS project updates",
        text: `Confirm your subscription: ${url.href}\n\nThis link expires in 24 hours. If you did not request this, ignore this email.`,
      });
      return "pending";
    });
    return status === "already_active"
      ? json(409, { ok: false, status })
      : json(200, { ok: true, status });
  }
  async function confirm(req: Request) {
    const redirect = (status: string) => {
      const url = new URL(settings.landingOrigin);
      url.searchParams.set("updates", status);
      return Response.redirect(url, 303);
    };
    const token = new URL(req.url).searchParams.get("token") || "";
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return redirect("failed");
    const outcome = await transaction(async (client) => {
      const result = await client.query(
        `SELECT t.email,t.consumed_at,t.expires_at <= now() AS expired,s.status
        FROM updates_tokens t JOIN updates_subscribers s ON s.email=t.email WHERE t.token_hash=$1 FOR UPDATE OF t,s`,
        [digest(token)],
      );
      const row = result.rows[0];
      if (!row) return "failed";
      if (row.consumed_at) return "used";
      if (row.expired) return "expired";
      if (row.status !== "pending") return "failed";
      const contact = encodeURIComponent(row.email);
      // Existing contacts are global; look them up before creating to avoid changing an unrelated contact before consent.
      const existing = await request(`/contacts/${contact}`, "GET");
      if (existing.status === 404)
        await requireResend("/contacts", "POST", { email: row.email, unsubscribed: false });
      else if (!existing.ok) throw new Error("Contact lookup failed");
      else await requireResend(`/contacts/${contact}`, "PATCH", { unsubscribed: false });
      await requireResend(
        `/contacts/${contact}/segments/${encodeURIComponent(settings.audienceId)}`,
        "POST",
      );
      await client.query("UPDATE updates_tokens SET consumed_at=now() WHERE token_hash=$1", [
        digest(token),
      ]);
      await client.query(
        "UPDATE updates_subscribers SET status='active',confirmed_at=now(),updated_at=now(),last_event_at=now() WHERE email=$1",
        [row.email],
      );
      return "confirmed";
    });
    return redirect(outcome);
  }
  async function webhook(req: Request) {
    const raw = await readBody(req, 65536);
    if (raw === undefined) return json(413, { ok: false });
    const id = req.headers.get("svix-id") || "";
    let event: unknown;
    try {
      event = new Webhook(settings.webhookSecret).verify(raw, {
        "svix-id": id,
        "svix-timestamp": req.headers.get("svix-timestamp") || "",
        "svix-signature": req.headers.get("svix-signature") || "",
      });
    } catch {
      return json(400, { ok: false });
    }
    if (!isResendEvent(event)) return json(400, { ok: false });
    let status: string | undefined;
    if (event.type === "contact.updated" && event.data?.unsubscribed === true)
      status = "unsubscribed";
    if (event.type === "email.bounced") status = "bounced";
    if (event.type === "email.complained") status = "complained";
    const addresses = event.type?.startsWith("email.") ? event.data?.to : [event.data?.email];
    const emails = Array.isArray(addresses)
      ? addresses.map(normalizeEmail).filter((email): email is string => email !== undefined)
      : [];
    const eventTime = new Date(event.created_at || "");
    if (status && (!emails.length || Number.isNaN(eventTime.valueOf())))
      return json(400, { ok: false });
    await transaction(async (client) => {
      const receipt = await client.query(
        "INSERT INTO updates_webhook_receipts(event_id) VALUES($1) ON CONFLICT DO NOTHING RETURNING event_id",
        [id],
      );
      if (receipt.rowCount && status)
        for (const email of emails) {
          const current = await client.query(
            "SELECT status, confirmed_at, last_event_at FROM updates_subscribers WHERE email=$1 FOR UPDATE",
            [email],
          );
          const row = current.rows[0];
          if (!row || (row.last_event_at && row.last_event_at > eventTime)) continue;
          if (status === "unsubscribed" && row.confirmed_at && row.status !== status) {
            const response = await request(`/contacts/${encodeURIComponent(email)}`, "PATCH", {
              unsubscribed: true,
            });
            if (!response.ok && response.status !== 404)
              throw new Error(`Resend suppression error ${response.status}`);
          }
          await client.query(
            "UPDATE updates_subscribers SET status=$2,updated_at=now(),last_event_at=$3 WHERE email=$1",
            [email, status, eventTime],
          );
        }
    });
    return json(200, { ok: true });
  }
  return {
    async fetch(req: Request): Promise<Response> {
      const url = new URL(req.url);
      const isSubscribe = url.pathname === "/updates/subscribe";
      const origin = req.headers.get("origin");
      const cors: Record<string, string> =
        origin === settings.landingOrigin
          ? {
              "Access-Control-Allow-Origin": origin,
              Vary: "Origin",
              "Access-Control-Allow-Methods": "POST, OPTIONS",
              "Access-Control-Allow-Headers": "Content-Type",
            }
          : { Vary: "Origin" };
      let response: Response;
      try {
        if (isSubscribe && req.method === "OPTIONS")
          response = new Response(null, { status: origin === settings.landingOrigin ? 204 : 403 });
        else if (isSubscribe && req.method === "POST") response = await subscribe(req);
        else if (url.pathname === "/updates/confirm" && req.method === "GET")
          response = await confirm(req);
        else if (url.pathname === "/webhooks/resend" && req.method === "POST")
          response = await webhook(req);
        else response = json(404, { ok: false });
      } catch (error) {
        // Avoid logging provider responses, addresses, tokens, or request URLs.
        console.error(
          `Updates service ${url.pathname} failed`,
          error instanceof Error ? error.name : "Error",
        );
        if (url.pathname === "/updates/confirm" && req.method === "GET") {
          const target = new URL(settings.landingOrigin);
          target.searchParams.set("updates", "failed");
          response = Response.redirect(target, 303);
        } else response = json(500, { ok: false });
      }
      if (!isSubscribe) return response;
      for (const [key, value] of Object.entries(cors)) response.headers.set(key, value);
      return response;
    },
  };
}
