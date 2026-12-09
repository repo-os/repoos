import { createServer, type Plugin } from "vite";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vue from "@vitejs/plugin-vue";
import { createSSRApp } from "vue";
import { renderToString } from "vue/server-renderer";
import { htmlToMarkdown } from "./ssr-markdown.js";

// Render the same Vue component used in the browser. Vue replaces the static
// markup on mount, retaining the existing client-side behaviour.
export function prerenderPlugin(): Plugin {
  let html = "";
  let markdown = "";
  return {
    name: "repoos:prerender-home",
    apply: "build",
    async buildStart() {
      const landingRoot = fileURLToPath(new URL(".", import.meta.url));
      const server = await createServer({
        configFile: false,
        root: landingRoot,
        plugins: [vue()],
        resolve: {
          alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
        },
        server: { middlewareMode: true },
        appType: "custom",
      });
      try {
        const { default: App } = await server.ssrLoadModule("/src/App.vue");
        html = await renderToString(createSSRApp(App));
        markdown = htmlToMarkdown(html);
      } finally {
        await server.close();
      }
    },
    transformIndexHtml(source, ctx) {
      if (!/(^|[\\/])landing[\\/]index\.html$/.test(ctx.filename)) return source;
      return source
        .replace(
          /<div id="app"><main data-agent-fallback>[\s\S]*?<\/main><\/div>/,
          `<div id="app">${html}</div>`,
        )
        .replace(
          'href="/llms.txt" title="RepoOS for AI agents (llms.txt)"',
          'href="/index.md" title="Landing page in Markdown"',
        );
    },
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "index.md", source: markdown });
    },
    closeBundle() {
      const output = readFileSync(new URL("./dist/index.html", import.meta.url), "utf8");
      if (!output.includes(html) || output.includes("data-agent-fallback"))
        throw new Error("Landing HTML did not contain the complete prerender");
      const source = readFileSync(new URL("./src/App.vue", import.meta.url), "utf8");
      const catalogue = source.match(/const builtProjects = \[([\s\S]*?)\n\];/)?.[1];
      const projects = [...(catalogue || "").matchAll(/name: "([^"]+)"[\s\S]*?url: "([^"]+)"/g)];
      if (
        !projects.length ||
        !html.includes("Built with RepoOS") ||
        !markdown.includes("Built with RepoOS")
      )
        throw new Error("Landing prerender missing catalogue");
      for (const [, name, url] of projects) {
        if (![html, markdown].every((output) => output.includes(name) && output.includes(url)))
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
      if (!builtMarkdown.includes("https://repoos.org/#why")) {
        throw new Error("dist/index.md nav links are not absolute");
      }
      if (!/\n1\. .+\n   ### /s.test(builtMarkdown)) {
        throw new Error("dist/index.md workflow steps are not structured");
      }
    },
  };
}
