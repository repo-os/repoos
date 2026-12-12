/** Standalone test-only HTTPS service. Never imported by the application. */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "repoos-mobile-fixture-"));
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
    "subjectAltName=DNS:localhost,IP:127.0.0.1",
  ],
  { stdout: "ignore", stderr: "pipe" },
);
if (result.exitCode !== 0) throw new Error(`openssl failed: ${result.stderr.toString()}`);
const port = Number(process.env.FIXTURE_PORT ?? 9443);
const server = Bun.serve({
  hostname: "127.0.0.1",
  port,
  tls: { key: readFileSync(key), cert: readFileSync(cert) },
  fetch(req) {
    const url = new URL(req.url);
    const headers = { "Access-Control-Allow-Origin": "*", "Content-Type": "application/json" };
    if (url.pathname === "/api/health") return Response.json({ ok: true }, { headers });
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
    if (url.pathname === "/")
      return new Response(
        `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>RepoOS test fixture</title></head><body><h1>RepoOS test fixture</h1><button id="login">Sign in</button><output id="session"></output><script>async function refresh(){document.querySelector('#session').textContent=(await (await fetch('/api/session')).json()).authenticated?'Signed in':'Signed out'};document.querySelector('#login').onclick=async()=>{await fetch('/login',{method:'POST'});refresh()};refresh()</script></body></html>`,
        { headers: { "Content-Type": "text/html; charset=utf-8" } },
      );
    return new Response("Not found", { status: 404 });
  },
});
console.log(`Fixture listening at https://localhost:${server.port}`);
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.on(signal, () => {
    server.stop(true);
    rmSync(dir, { recursive: true, force: true });
    process.exit(0);
  });
