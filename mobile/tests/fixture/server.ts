/** Standalone test-only HTTPS service. Never imported by the application. */
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const dir = process.env.FIXTURE_CERT_DIR
  ? resolve(process.env.FIXTURE_CERT_DIR)
  : mkdtempSync(join(tmpdir(), "repoos-mobile-fixture-"));
mkdirSync(dir, { recursive: true });
const key = join(dir, "key.pem");
const cert = join(dir, "cert.pem");
const result = Bun.spawnSync(
  [
    "openssl",
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-keyout",
    key,
    "-out",
    cert,
    "-days",
    "1",
    "-subj",
    "/CN=localhost",
    "-addext",
    "subjectAltName=DNS:localhost,IP:127.0.0.1,IP:10.0.2.2",
    "-addext",
    "basicConstraints=critical,CA:TRUE",
    "-addext",
    "keyUsage=critical,digitalSignature,keyCertSign,cRLSign,keyEncipherment",
    "-addext",
    "extendedKeyUsage=serverAuth",
  ],
  { stdout: "ignore", stderr: "pipe" },
);
if (result.exitCode !== 0) throw new Error(`openssl failed: ${result.stderr.toString()}`);
const port = Number(process.env.FIXTURE_PORT ?? 9443);
const attempts = new Map<string, number>();
const offlineHosts = new Set<string>();
const hubReturnLink = (url: URL) => {
  const token = url.searchParams.get("repoos_hub") ?? "";
  return `<a data-testid="fixture-return" href="/__repoos_hub/return-to-picker#hub-return=${encodeURIComponent(token)}">Return to Hub</a>`;
};
const server = Bun.serve({
  hostname: process.env.FIXTURE_HOST ?? "127.0.0.1",
  port,
  tls: { key: readFileSync(key), cert: readFileSync(cert) },
  fetch(req) {
    const url = new URL(req.url);
    const headers = { "Access-Control-Allow-Origin": "*", "Content-Type": "application/json" };
    if (url.pathname === "/__fixture/offline") {
      if (url.searchParams.get("enabled") === "1") offlineHosts.add(url.hostname);
      else offlineHosts.delete(url.hostname);
      return Response.json({ offline: offlineHosts.has(url.hostname) }, { headers });
    }
    if (offlineHosts.has(url.hostname) && url.pathname !== "/__repoos_hub/return-to-picker")
      return new Response("Fixture host is offline", { status: 503 });
    if (url.pathname.endsWith("/api/health")) return Response.json({ ok: true }, { headers });
    if (url.pathname === "/api/bridge-attempt" && req.method === "POST") {
      const host = url.hostname;
      attempts.set(host, (attempts.get(host) ?? 0) + 1);
      return Response.json({ recorded: true }, { headers });
    }
    if (url.pathname === "/api/bridge-attempts")
      return Response.json({ attempts: attempts.get(url.hostname) ?? 0 }, { headers });
    if (url.pathname === "/login" && req.method === "POST") {
      return Response.json(
        { ok: true },
        {
          headers: {
            ...headers,
            "Set-Cookie": "fixture_session=valid; HttpOnly; Secure; SameSite=Lax; Path=/",
          },
        },
      );
    }
    if (url.pathname === "/api/session")
      return Response.json(
        {
          authenticated: /(?:^|;\s*)fixture_session=valid(?:;|$)/.test(
            req.headers.get("cookie") ?? "",
          ),
        },
        { headers },
      );
    if (url.pathname === "/" || url.pathname === "/app")
      return new Response(
        `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>RepoOS fixture</title></head><body><h1 data-testid="fixture-root">RepoOS fixture</h1><a data-testid="fixture-open-task" href="/app/task/0300">Open task detail</a><a data-testid="fixture-hostile-link" href="/hostile">Open hostile fixture</a><button data-testid="fixture-login">Sign in</button><output data-testid="fixture-session"></output>${hubReturnLink(url)}<script>async function refresh(){document.querySelector('[data-testid=fixture-session]').textContent=(await (await fetch('/api/session')).json()).authenticated?'Signed in':'Signed out'};document.querySelector('[data-testid=fixture-login]').onclick=async()=>{await fetch('/login',{method:'POST'});refresh()};refresh()</script></body></html>`,
        { headers: { "Content-Type": "text/html; charset=utf-8" } },
      );
    if (url.pathname.startsWith("/app/task/"))
      return new Response(
        `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Fixture task detail</title></head><body><h1 data-testid="fixture-task-detail">Task detail</h1><a data-testid="fixture-back-to-root" href="/app">Back to server root</a>${hubReturnLink(url)}</body></html>`,
        { headers: { "Content-Type": "text/html; charset=utf-8" } },
      );
    if (url.pathname === "/hostile")
      return new Response(
        `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Hostile fixture</title></head><body><h1 data-testid="hostile-page">Hostile origin</h1><output data-testid="bridge-status"></output><button data-testid="bridge-attack">Invoke native API</button>${hubReturnLink(url)}<script>const out=document.querySelector('[data-testid=bridge-status]');out.textContent=window.Capacitor?.Plugins?.App?'bridge-exposed':'bridge-unavailable';document.querySelector('[data-testid=bridge-attack]').onclick=async()=>{if(window.Capacitor?.Plugins?.App){await fetch('/api/bridge-attempt',{method:'POST'});try{await window.Capacitor.Plugins.App.exitApp()}catch{}}};</script></body></html>`,
        { headers: { "Content-Type": "text/html; charset=utf-8" } },
      );
    if (url.pathname === "/__repoos_hub/return-to-picker")
      return new Response("Returned to Hub", { headers: { "Content-Type": "text/plain" } });
    return new Response("Not found", { status: 404 });
  },
});
console.log(`Fixture listening at https://localhost:${server.port}`);
console.log(`Fixture certificate: ${cert}`);
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.on(signal, () => {
    server.stop(true);
    if (process.env.FIXTURE_KEEP_CERT !== "1") rmSync(dir, { recursive: true, force: true });
    process.exit(0);
  });
