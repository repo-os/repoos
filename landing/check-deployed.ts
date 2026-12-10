/** Run after deploy: bun run check-deployed [origin]. Build first. */
import { readFileSync } from "node:fs";
import { builtProjects } from "../shared/projects.js";
import { CURRENT_RELEASE } from "../shared/release.js";
import { indexMdInlineSpacingFailures } from "./ssr-markdown.js";

const origin = process.argv[2] || "https://repoos.org";
const CLIENTS_MARKER = "Custom software · Personally led";
if (!builtProjects.length) throw new Error("Project catalogue empty");
const projects = builtProjects.map((p) => [p.name, p.url] as const);

const paths = [
  ["/", "text/html"],
  ["/for-clients", "text/html"],
  ["/index.md", "text/markdown"],
  ["/llms.txt", "text/plain"],
  ["/robots.txt", "text/plain"],
  ["/sitemap.xml", "application/xml"],
] as const;

async function probe(
  path: string,
  type: string,
  ua: string,
  init: RequestInit = {},
): Promise<string> {
  const { headers: extraHeaders, ...rest } = init;
  const response = await fetch(new URL(path, origin), {
    redirect: "manual",
    ...rest,
    headers: {
      "User-Agent": ua,
      ...(extraHeaders as Record<string, string> | undefined),
    },
  });
  const body = await response.text();
  if (
    response.status !== 200 ||
    !response.headers.get("content-type")?.toLowerCase().startsWith(type) ||
    response.headers.has("cf-mitigated") ||
    /challenge-platform|data-agent-fallback/i.test(body)
  )
    throw new Error(`${ua} ${path}: unexpected status, type, challenge or fallback`);
  return body;
}

for (const ua of ["Mozilla/5.0", "GPTBot/1.2 (+https://openai.com/gptbot)"]) {
  for (const [path, type] of paths) {
    const body = await probe(path, type, ua);
    if (path === "/" || path === "/index.md") {
      for (const [name, url] of projects)
        if (!body.includes(name) || !body.includes(url))
          throw new Error(`${path}: missing ${name} or link`);
      if (!body.includes(CURRENT_RELEASE.version) || !body.includes("https://docs.repoos.org"))
        throw new Error(`${path}: missing release or docs`);
      if (path === "/index.md") {
        const spacing = indexMdInlineSpacingFailures(body);
        if (spacing.length) throw new Error(`${path}: ${spacing[0]}`);
      }
    }
    if (path === "/for-clients" && !body.includes(CLIENTS_MARKER))
      throw new Error("/for-clients: missing prerendered client page content");
    if (
      path === "/llms.txt" &&
      (!body.startsWith("# RepoOS") || !body.includes(CURRENT_RELEASE.version))
    )
      throw new Error("llms.txt is not the current overview");
    if (path === "/robots.txt" && !body.includes("Sitemap:"))
      throw new Error("robots.txt is not robots content");
    if (path === "/sitemap.xml" && (!body.includes("<urlset") || !body.includes("/for-clients")))
      throw new Error("sitemap is incomplete");
  }

  const negotiated = await probe("/", "text/markdown", ua, {
    headers: { Accept: "text/markdown" },
  });
  if (!negotiated.includes("Built with RepoOS") || !negotiated.includes(CURRENT_RELEASE.version))
    throw new Error("/ with Accept: text/markdown missing catalogue or release");
  if (!negotiated.includes("https://repoos.org/#why"))
    throw new Error("/ markdown negotiation missing absolute nav links");

  console.log(`${ua}: OK (including Accept: text/markdown on /)`);
  for (const [path] of paths) console.log(`${ua} ${path}: OK`);
}
