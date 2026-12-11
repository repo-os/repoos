import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { Webhook } from "svix";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import { createService, normalizeEmail } from "./service.js";

const settings = {
  landingOrigin: "https://repoos.org",
  confirmationOrigin: "https://updates.example.org",
  resendKey: "test",
  audienceId: "segment",
  webhookSecret: `whsec_${Buffer.alloc(32, 1).toString("base64")}`,
  from: "updates@example.org",
};
let db: PGlite;
let fetcher: ReturnType<typeof vi.fn>;
let app: ReturnType<typeof createService>;
let token: string;
const subscribe = (email = " Person@Example.org ") =>
  app.fetch(
    new Request("https://updates.example.org/updates/subscribe", {
      method: "POST",
      headers: { origin: settings.landingOrigin, "content-type": "application/json" },
      body: JSON.stringify({ email }),
    }),
  );
const confirm = () =>
  app.fetch(new Request(`https://updates.example.org/updates/confirm?token=${token}`));
const event = (type: string, data: object, id = "message-1") => {
  const body = JSON.stringify({
    type,
    data,
    created_at: new Date(Date.now() + 1000).toISOString(),
  });
  const timestamp = new Date();
  const signature = new Webhook(settings.webhookSecret).sign(id, timestamp, body);
  return new Request("https://updates.example.org/webhooks/resend", {
    method: "POST",
    headers: {
      "svix-id": id,
      "svix-timestamp": String(Math.floor(timestamp.getTime() / 1000)),
      "svix-signature": signature,
    },
    body,
  });
};
beforeEach(async () => {
  db = new PGlite();
  await db.exec(await readFile(new URL("../migrations/001_updates.sql", import.meta.url), "utf8"));
  const query = async (sql: string, params: unknown[] = []) => {
    const result = await db.query(sql, params);
    return { rows: result.rows, rowCount: result.affectedRows ?? result.rows.length };
  };
  const pool = { query, connect: async () => ({ query, release() {} }) } as unknown as Pool;
  fetcher = vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith("/emails")) {
      const body = JSON.parse(String(init.body));
      token = new URL(body.text.match(/https:\/\/\S+/)[0]).searchParams.get("token")!;
    }
    return new Response("{}", {
      status: url.includes("/contacts/") && init.method === "GET" ? 404 : 200,
    });
  });
  app = createService(pool, settings, fetcher as typeof fetch);
});
afterEach(async () => {
  await db.close();
});
describe("updates service", () => {
  it("validates addresses and normalizes case and whitespace", () => {
    expect(normalizeEmail("  A.B@Example.org ")).toBe("a.b@example.org");
    for (const invalid of [
      "a..b@example.org",
      "x@y",
      "x@example..org",
      "x @example.org",
      "x\n@example.org",
      `x@${"a".repeat(64)}.org`,
    ])
      expect(normalizeEmail(invalid)).toBeUndefined();
  });
  it("sends only confirmation until a token is consumed once", async () => {
    const result = await subscribe();
    expect(result.status).toBe(200);
    expect(result.headers.get("access-control-allow-origin")).toBe(settings.landingOrigin);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const before = await db.query<{ status: string }>("SELECT status FROM updates_subscribers");
    expect(before.rows[0].status).toBe("pending");
    const stored = await db.query<{ token_hash: string }>("SELECT token_hash FROM updates_tokens");
    expect(stored.rows[0].token_hash).not.toContain(token);
    expect((await confirm()).headers.get("location")).toContain("updates=confirmed");
    expect((await confirm()).headers.get("location")).toContain("updates=used");
    expect(
      (await db.query<{ status: string }>("SELECT status FROM updates_subscribers")).rows[0].status,
    ).toBe("active");
    expect(fetcher.mock.calls.filter(([url]) => String(url).includes("/segments/"))).toHaveLength(
      1,
    );
  });
  it.each([
    {
      confirmed: false,
      expectedStatus: 200,
      outcome: { ok: true, status: "pending" },
      extraEmails: 1,
    },
    {
      confirmed: true,
      expectedStatus: 409,
      outcome: { ok: false, status: "already_active" },
      extraEmails: 0,
    },
  ])(
    "returns the correct repeated-subscription outcome when confirmed=$confirmed",
    async ({ confirmed, expectedStatus, outcome, extraEmails }) => {
      await subscribe();
      if (confirmed) await confirm();
      const before = fetcher.mock.calls.filter(([url]) => String(url).endsWith("/emails")).length;
      const result = await subscribe();
      expect(result.status).toBe(expectedStatus);
      expect(await result.json()).toEqual(outcome);
      expect(result.headers.get("access-control-allow-origin")).toBe(settings.landingOrigin);
      expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith("/emails"))).toHaveLength(
        before + extraEmails,
      );
    },
  );
  it("retries a failed delivery without creating a contact", async () => {
    fetcher.mockImplementationOnce(async () => new Response("failure", { status: 500 }));
    expect((await subscribe()).status).toBe(500);
    expect((await db.query("SELECT * FROM updates_subscribers")).rows).toHaveLength(0);
    expect((await subscribe()).status).toBe(200);
    expect(fetcher.mock.calls.every(([url]) => String(url).endsWith("/emails"))).toBe(true);
  });
  it("rejects forged webhooks and deduplicates signed unsubscribe, bounce, and complaint events", async () => {
    await subscribe();
    await confirm();
    expect(
      (
        await app.fetch(
          new Request("https://updates.example.org/webhooks/resend", {
            method: "POST",
            body: "{}",
          }),
        )
      ).status,
    ).toBe(400);
    for (const [type, data, status] of [
      ["contact.updated", { email: "person@example.org", unsubscribed: true }, "unsubscribed"],
      ["email.bounced", { to: ["person@example.org"] }, "bounced"],
      ["email.complained", { to: ["person@example.org"] }, "complained"],
    ] as const) {
      const id = `id-${type}`;
      expect((await app.fetch(event(type, data, id))).status).toBe(200);
      expect((await app.fetch(event(type, data, id))).status).toBe(200);
      expect(
        (await db.query<{ status: string }>("SELECT status FROM updates_subscribers")).rows[0]
          .status,
      ).toBe(status);
    }
    expect((await db.query("SELECT * FROM updates_webhook_receipts")).rows).toHaveLength(3);
  });
  it("expires links and permits a new request", async () => {
    await subscribe();
    await db.query("UPDATE updates_tokens SET expires_at=now() - interval '1 second'");
    expect((await confirm()).headers.get("location")).toContain("updates=expired");
    expect(fetcher).toHaveBeenCalledTimes(1);
    await subscribe();
    expect((await confirm()).headers.get("location")).toContain("updates=confirmed");
  });
  it("leaves a token retryable when contact synchronization fails", async () => {
    await subscribe();
    fetcher.mockImplementationOnce(async () => new Response("error", { status: 503 }));
    expect((await confirm()).headers.get("location")).toContain("updates=failed");
    expect(
      (await db.query<{ status: string }>("SELECT status FROM updates_subscribers")).rows[0].status,
    ).toBe("pending");
    expect((await confirm()).headers.get("location")).toContain("updates=confirmed");
  });
  it("retries suppression before acknowledging a webhook and avoids suppression loops", async () => {
    await subscribe();
    await confirm();
    fetcher.mockImplementationOnce(async () => new Response("error", { status: 503 }));
    expect(
      (
        await app.fetch(
          event("contact.updated", { email: "person@example.org", unsubscribed: true }),
        )
      ).status,
    ).toBe(500);
    expect((await db.query("SELECT * FROM updates_webhook_receipts")).rows).toHaveLength(0);
    expect(
      (
        await app.fetch(
          event("contact.updated", { email: "person@example.org", unsubscribed: true }),
        )
      ).status,
    ).toBe(200);
    const calls = fetcher.mock.calls.length;
    expect(
      (
        await app.fetch(
          event("contact.updated", { email: "person@example.org", unsubscribed: true }, "second"),
        )
      ).status,
    ).toBe(200);
    expect(fetcher.mock.calls).toHaveLength(calls);
    expect(
      (await db.query<{ status: string }>("SELECT status FROM updates_subscribers")).rows[0].status,
    ).toBe("unsubscribed");
  });
  it("rejects oversized bodies even without a content-length header", async () => {
    const response = await app.fetch(
      new Request("https://updates.example.org/updates/subscribe", {
        method: "POST",
        body: "x".repeat(2049),
      }),
    );
    expect(response.status).toBe(413);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("permits only the configured CORS origin and throttles repeat requests", async () => {
    const preflight = await app.fetch(
      new Request("https://updates.example.org/updates/subscribe", {
        method: "OPTIONS",
        headers: { origin: "https://evil.example" },
      }),
    );
    expect(preflight.status).toBe(403);
    for (let i = 0; i < 3; i++) expect((await subscribe()).status).toBe(200);
    expect((await subscribe()).status).toBe(429);
  });
});
