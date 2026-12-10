// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import worker, {
  AGENT_TEXT_CACHE_CONTROL,
  prefersMarkdown,
  type LandingEnv,
} from "../../../landing/worker.js";

// 2026-10-21: repoos.org/llms.txt kept returning a cached 404 for hours after
// a deploy. A miss must never be cacheable; a hit is cached briefly.
function env(status: number): LandingEnv {
  return {
    ASSETS: {
      fetch: vi.fn(
        async () =>
          new Response(status === 200 ? "# RepoOS" : "not found", {
            status,
            headers: { "Cache-Control": "public, max-age=14400" },
          }),
      ),
    },
  };
}

describe("landing llms.txt caching", () => {
  it.each(["/llms.txt"])("serves %s with a short revalidated cache", async (path) => {
    const res = await worker.fetch(new Request(`https://repoos.org${path}`), env(200));
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe(AGENT_TEXT_CACHE_CONTROL);
    expect(await res.text()).toBe("# RepoOS");
  });

  it.each([
    ["/llms.txt", "text/plain; charset=utf-8"],
    ["/robots.txt", "text/plain; charset=utf-8"],
    ["/sitemap.xml", "application/xml; charset=utf-8"],
    ["/index.md", "text/markdown; charset=utf-8"],
  ])("serves %s directly with its content type and does not cache misses", async (path, type) => {
    const response = await worker.fetch(new Request(`https://repoos.org${path}`), env(200));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe(type);
    const missing = await worker.fetch(new Request(`https://repoos.org${path}`), env(404));
    expect(missing.status).toBe(404);
    expect(missing.headers.get("cache-control")).toBe("no-store");
  });

  it("redirects llms-full.txt to the docs site instead of caching a landing miss", async () => {
    const res = await worker.fetch(new Request("https://repoos.org/llms-full.txt"), env(404));
    expect(res.status).toBe(308);
    expect(res.headers.get("Location")).toBe("https://docs.repoos.org/llms-full.txt");
  });

  it("never lets a 404 for llms.txt be cached", async () => {
    const res = await worker.fetch(new Request("https://repoos.org/llms.txt"), env(404));
    expect(res.status).toBe(404);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });

  it("serves / as index.md when Accept prefers Markdown, and HTML otherwise", async () => {
    expect(prefersMarkdown("text/markdown")).toBe(true);
    expect(prefersMarkdown(null)).toBe(false);
    const assets = vi.fn(async (request: Request) => {
      const path = new URL(request.url).pathname;
      if (path === "/index.md" || path === "/llms.txt") return new Response("# RepoOS");
      return new Response("<html></html>", {
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    });
    const site = { ASSETS: { fetch: assets } };
    const markdown = await worker.fetch(
      new Request("https://repoos.org/", { headers: { Accept: "text/markdown" } }),
      site,
    );
    expect(markdown.status).toBe(200);
    expect(markdown.headers.get("Content-Type")).toBe("text/markdown; charset=utf-8");
    expect(markdown.headers.get("Vary")).toBe("Accept");
    expect(await markdown.text()).toBe("# RepoOS");

    const html = await worker.fetch(new Request("https://repoos.org/"), site);
    expect(html.headers.get("Content-Type")).toContain("text/html");
    expect(html.headers.get("Vary")).toBe("Accept");
    expect(await html.text()).toBe("<html></html>");

    const direct = await worker.fetch(new Request("https://repoos.org/llms.txt"), site);
    expect(direct.headers.get("Cache-Control")).toBe(AGENT_TEXT_CACHE_CONTROL);
    expect(await direct.text()).toBe("# RepoOS");
  });

  it("routes llms*.txt through the worker, and docs set a short cache", () => {
    const wrangler = readFileSync(
      new URL("../../../landing/wrangler.jsonc", import.meta.url),
      "utf8",
    );
    expect(wrangler).toMatch(/"run_worker_first": \[[^\]]*"\/llms\.txt"/);
    expect(wrangler).toMatch(/"run_worker_first": \[[^\]]*"\/llms-full\.txt"/);
    expect(wrangler).toMatch(/"run_worker_first": \[[^\]]*"\/AGENTS\.md"/);
    expect(wrangler).toMatch(/"run_worker_first": \[[^\]]*"\/index\.html"/);
    expect(wrangler).toMatch(/"run_worker_first": \[[^\]]*"\/for-clients"/);
    const headers = readFileSync(
      new URL("../../../user-docs/public/_headers", import.meta.url),
      "utf8",
    );
    expect(headers).toMatch(/\/llms\.txt\n\s+Cache-Control: public, max-age=300, must-revalidate/);
    expect(headers).toMatch(
      /\/llms-full\.txt\n\s+Cache-Control: public, max-age=300, must-revalidate/,
    );
    expect(headers).toMatch(
      /\/llms-essentials\.txt\n\s+Cache-Control: public, max-age=300, must-revalidate/,
    );
  });
});
