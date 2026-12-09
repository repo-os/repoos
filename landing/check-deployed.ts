/** Run after deploy: bun run check-deployed [origin]. Build first. */
import { readFileSync } from "node:fs";
import { CURRENT_RELEASE } from "../shared/release.js";

const origin = process.argv[2] || "https://repoos.org";
const source = readFileSync(new URL("./src/App.vue", import.meta.url), "utf8");
const catalogue = source.match(/const builtProjects = \[([\s\S]*?)\n\];/)?.[1];
if (!catalogue) throw new Error("Project catalogue missing");
const projects = [...catalogue.matchAll(/name: "([^"]+)"[\s\S]*?url: "([^"]+)"/g)];
if (!projects.length) throw new Error("Project catalogue empty");
const paths = [
  ["/", "text/html"],
  ["/index.md", "text/markdown"],
  ["/llms.txt", "text/plain"],
  ["/robots.txt", "text/plain"],
  ["/sitemap.xml", "application/xml"],
] as const;
for (const ua of ["Mozilla/5.0", "GPTBot/1.2 (+https://openai.com/gptbot)"]) {
  for (const [path, type] of paths) {
    const response = await fetch(new URL(path, origin), {
      redirect: "manual",
      headers: { "User-Agent": ua },
    });
    const body = await response.text();
    if (
      response.status !== 200 ||
      !response.headers.get("content-type")?.toLowerCase().startsWith(type) ||
      response.headers.has("cf-mitigated") ||
      /challenge-platform|data-agent-fallback/i.test(body)
    )
      throw new Error(`${ua} ${path}: unexpected status, type, challenge or fallback`);
    if (path === "/" || path === "/index.md") {
      for (const [, name, url] of projects)
        if (!body.includes(name) || !body.includes(url))
          throw new Error(`${path}: missing ${name} or link`);
      if (!body.includes(CURRENT_RELEASE.version) || !body.includes("https://docs.repoos.org"))
        throw new Error(`${path}: missing release or docs`);
    }
    if (
      path === "/llms.txt" &&
      (!body.startsWith("# RepoOS") || !body.includes(CURRENT_RELEASE.version))
    )
      throw new Error("llms.txt is not the current overview");
    if (path === "/robots.txt" && !body.includes("Sitemap:"))
      throw new Error("robots.txt is not robots content");
    if (path === "/sitemap.xml" && (!body.includes("<urlset") || !body.includes("/for-clients")))
      throw new Error("sitemap is incomplete");
    console.log(`${ua} ${path}: OK`);
  }
}
