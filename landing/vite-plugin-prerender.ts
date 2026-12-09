import { createServer, type Plugin } from "vite";
import { readFileSync } from "node:fs";
import vue from "@vitejs/plugin-vue";
import { createSSRApp } from "vue";
import { renderToString } from "vue/server-renderer";
import { parse, NodeTypes, type TemplateChildNode } from "@vue/compiler-dom";

// Render the same Vue component used in the browser. Vue replaces the static
// markup on mount, retaining the existing client-side behaviour.
export function prerenderPlugin(): Plugin {
  let html = "";
  let markdown = "";
  return {
    name: "repoos:prerender-home",
    apply: "build",
    async buildStart() {
      const server = await createServer({
        configFile: false,
        plugins: [vue()],
        server: { middlewareMode: true },
        appType: "custom",
      });
      try {
        const { default: App } = await server.ssrLoadModule("/src/App.vue");
        html = await renderToString(createSSRApp(App));
        markdown = toMarkdown(html);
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
    },
  };
}

function toMarkdown(html: string): string {
  const root = parse(html);
  function visit(node: TemplateChildNode): string {
    if (node.type === NodeTypes.TEXT) return node.content;
    if (node.type !== NodeTypes.ELEMENT) return "";
    const tag = node.tag.toLowerCase();
    if (["svg", "script", "style", "button", "input"].includes(tag)) return "";
    const content = node.children.map(visit).join("");
    if (/^h[1-6]$/.test(tag)) return `\n\n${"#".repeat(Number(tag[1]))} ${content.trim()}\n\n`;
    if (tag === "a") {
      const href = node.props.find((p) => p.type === NodeTypes.ATTRIBUTE && p.name === "href");
      const url = href && href.type === NodeTypes.ATTRIBUTE ? href.value?.content : "";
      return content.trim() && url ? `[${content.trim()}](${url})` : content;
    }
    if (tag === "li") return `\n- ${content.trim()}\n`;
    if (tag === "br") return "\n";
    if (["p", "section", "article", "header", "footer", "nav", "div", "pre"].includes(tag))
      return `\n${content}\n`;
    return content;
  }
  return (
    root.children
      .map(visit)
      .join("")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim() + "\n"
  );
}
