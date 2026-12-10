import { createServer, type Plugin } from "vite";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vue from "@vitejs/plugin-vue";
import { createSSRApp } from "vue";
import { renderToString } from "vue/server-renderer";
import { builtProjects } from "../shared/projects.js";
import { htmlToMarkdown, indexMdInlineSpacingFailures } from "./ssr-markdown.js";

const CLIENTS_MARKER = "Custom software · Personally led";

async function renderApp(landingRoot: string, forClients: boolean): Promise<string> {
  const server = await createServer({
    configFile: false,
    root: landingRoot,
    plugins: [vue()],
    define: {
      __REPOOS_PRERENDER_FOR_CLIENTS__: JSON.stringify(forClients),
    },
    resolve: {
      alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
    },
    server: { middlewareMode: true },
    appType: "custom",
  });
  try {
    const { default: App } = await server.ssrLoadModule("/src/App.vue");
    return await renderToString(createSSRApp(App));
  } finally {
    await server.close();
  }
}

// Render the same Vue component used in the browser. Vue replaces the static
// markup on mount, retaining the existing client-side behaviour.
export function prerenderPlugin(): Plugin {
  let homeHtml = "";
  let clientsHtml = "";
  let markdown = "";
  return {
    name: "repoos:prerender-home",
    apply: "build",
    async buildStart() {
      const landingRoot = fileURLToPath(new URL(".", import.meta.url));
      homeHtml = await renderApp(landingRoot, false);
      clientsHtml = await renderApp(landingRoot, true);
      markdown = htmlToMarkdown(homeHtml);
    },
    transformIndexHtml(source, ctx) {
      if (/(^|[\\/])landing[\\/]index\.html$/.test(ctx.filename)) {
        return source
          .replace(
            /<div id="app"><main data-agent-fallback>[\s\S]*?<\/main><\/div>/,
            `<div id="app">${homeHtml}</div>`,
          )
          .replace(
            'href="/llms.txt" title="RepoOS for AI agents (llms.txt)"',
            'href="/index.md" title="Landing page in Markdown"',
          );
      }
      if (/(^|[\\/])landing[\\/]for-clients[\\/]index\.html$/.test(ctx.filename)) {
        return source.replace('<div id="app"></div>', `<div id="app">${clientsHtml}</div>`);
      }
      return source;
    },
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "index.md", source: markdown });
    },
    closeBundle() {
      const output = readFileSync(new URL("./dist/index.html", import.meta.url), "utf8");
      if (!output.includes(homeHtml) || output.includes("data-agent-fallback"))
        throw new Error("Landing HTML did not contain the complete prerender");
      const clientsOutput = readFileSync(
        new URL("./dist/for-clients/index.html", import.meta.url),
        "utf8",
      );
      if (!clientsOutput.includes(clientsHtml) || !clientsOutput.includes(CLIENTS_MARKER))
        throw new Error("for-clients HTML did not contain the complete prerender");
      if (
        !builtProjects.length ||
        !homeHtml.includes("Built with RepoOS") ||
        !markdown.includes("Built with RepoOS")
      )
        throw new Error("Landing prerender missing catalogue");
      for (const { name, url } of builtProjects) {
        if (![homeHtml, markdown].every((output) => output.includes(name) && output.includes(url)))
          throw new Error(`Landing prerender missing ${name} or link`);
      }
      const markdownPath = new URL("./dist/index.md", import.meta.url);
      const robotsPath = new URL("./dist/robots.txt", import.meta.url);
      const sitemapPath = new URL("./dist/sitemap.xml", import.meta.url);
      for (const [file, url] of [
        ["index.md", markdownPath],
        ["robots.txt", robotsPath],
        ["sitemap.xml", sitemapPath],
      ] as const) {
        try {
          readFileSync(url, "utf8");
        } catch {
          throw new Error(`Landing build did not emit dist/${file}`);
        }
      }
      const sitemap = readFileSync(sitemapPath, "utf8");
      if (!sitemap.includes("/for-clients"))
        throw new Error("sitemap.xml must list /for-clients once prerendered");
      const builtMarkdown = readFileSync(markdownPath, "utf8");
      if (!/^# The repo is the operating system\./m.test(builtMarkdown)) {
        throw new Error("dist/index.md hero heading is broken across lines");
      }
      if (!builtMarkdown.includes("```bash")) {
        throw new Error("dist/index.md is missing a fenced install command");
      }
      if (/tasks completed550/i.test(builtMarkdown) || /\]\([^)]+\)\[/.test(builtMarkdown)) {
        throw new Error("dist/index.md glues adjacent blocks or links");
      }
      const spacingFailures = indexMdInlineSpacingFailures(builtMarkdown);
      if (spacingFailures.length) {
        throw new Error(`dist/index.md ${spacingFailures[0]}`);
      }
      if (!builtMarkdown.includes("https://repoos.org/#why")) {
        throw new Error("dist/index.md nav links are not absolute");
      }
      if (!/\n1\. \d{2}\n   [^\n]+\n   /s.test(builtMarkdown)) {
        throw new Error("dist/index.md workflow steps are not structured");
      }
    },
  };
}
