import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";
import {
  INSTALL_COMMANDS,
  compareInstallCommands,
  extractInstallCommands,
  normalizeInstallCommand,
} from "../agent/install-commands.js";
import { builtProjects } from "../shared/projects.js";
import { CURRENT_RELEASE_URL, releaseStamp } from "../shared/release.js";
import { indexMdInlineSpacingFailures } from "./ssr-markdown.js";

// Re-exported for the tests and for callers that read the published list.
export { INSTALL_COMMANDS };

const DOCS_ORIGIN = "https://docs.repoos.org";
/** Files the docs build generates, so there is no `user-docs/*.md` source. */
const GENERATED_DOCS_FILES = new Set(["llms.txt", "llms-full.txt", "llms-essentials.txt"]);

// The one committed copy of the starter prompt lives at the repo root, outside
// landing/ and docs/, so the landing build and the docs site can share it.
export function defaultStarterPromptPath(): string {
  const url = import.meta.url;
  // Vite injects the original file URL when it loads this config. Under
  // Vitest the module is served over http, so fall back to the project cwd.
  if (url.startsWith("file:")) return fileURLToPath(new URL("../agent/starter-prompt.md", url));
  return `${process.cwd()}/agent/starter-prompt.md`;
}

/** The repository root, from the plugin file's own location. */
export function defaultRepoRoot(): string {
  const url = import.meta.url;
  if (url.startsWith("file:")) return fileURLToPath(new URL("..", url));
  return process.cwd();
}

/** The one portable Agent Skill directory published for outside agents. */
export const AGENT_SKILL_URL = "https://github.com/repo-os/repoos/tree/main/agent/skill";

/** Raw `SKILL.md`, for agents that fetch a single file rather than a tree. */
export const AGENT_SKILL_RAW_URL =
  "https://raw.githubusercontent.com/repo-os/repoos/main/agent/skill/SKILL.md";

export function readStarterPrompt(path = defaultStarterPromptPath()): string {
  try {
    return readFileSync(path, "utf8").trim();
  } catch (error) {
    throw new Error(
      `Cannot read the canonical starter prompt at agent/starter-prompt.md (${path}): ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}

/** Render the landing llms.txt overview. Exported so tests can assert its shape. */
export function renderLlmsTxt(starterPrompt: string = readStarterPrompt()): string {
  return `# RepoOS

> Your AI dev team, living in your repo, for CTOs and builders. RepoOS keeps a project's task board in the repository itself: tasks are Markdown files, coding agents work them in isolated Git worktrees, and a person reviews and approves every merge. It is for a small team or an independent developer using a coding agent such as Claude Code, Codex, OpenCode, or Cursor.

Current release: ${releaseStamp()} — ${CURRENT_RELEASE_URL}

RepoOS is local-first and source-available. The package has no runtime npm dependencies. It runs on Bun, with Node.js 20.6.0 or newer as a fallback.

## Built with RepoOS

These projects span macOS and Android, open-source and native apps, consumer utilities and Thai-first business software, and local-first offline and travel tools.

${builtProjects.map((project) => `- [${project.name}](${project.url}) — ${project.description} (${project.platform})`).join("\n")}

## How it works

- Tasks are Markdown files with their status in YAML frontmatter, versioned by Git.
- Each task gets its own branch and Git worktree, and agents work there — never in your main checkout.
- Checks run before handoff, and a person approves the merge. Agents never merge their own work.

## Install

Choose one. curl is the default (Bun, or Node.js 20.6.0+); the package managers below install the same CLI.

\`\`\`bash
${INSTALL_COMMANDS.join("\n")}
\`\`\`

## Start

\`\`\`bash
repoos init    # scaffold repoos/work/, repoos/docs/, and AGENTS.md by default
repoos serve   # start the board; prints the local URL to open
\`\`\`

## Documentation

- [Documentation index](https://docs.repoos.org/llms.txt): Every user-manual page as a raw Markdown link, with a one-line description.
- [Essentials bundle](https://docs.repoos.org/llms-essentials.txt): Install, concepts, and agent setup in one file, small enough for one fetch.
- [Full manual](https://docs.repoos.org/llms-full.txt): The whole user manual concatenated.
- [Getting started](https://docs.repoos.org/getting-started.md): Install RepoOS, initialize a repository, and open the board.
- [CLI reference](https://docs.repoos.org/cli.md): Every command and flag, including tasks, stories, and worktrees.
- [Using RepoOS with an AI coding agent](https://docs.repoos.org/ai-agents.md): Hand the setup to an agent, with permission guidance and the starter prompt.
- [RepoOS Agent Skill](${AGENT_SKILL_RAW_URL}): The portable Agent Skill as raw Markdown — start here, then fetch the references it names.
- [GitHub repository](https://github.com/repo-os/repoos): Source, releases, and issues.

## Starter prompt

This is the canonical prompt for an outside coding agent. Copy it as-is; it is not tailored per provider.

\`\`\`text
${starterPrompt}
\`\`\`
`;
}

function readText(absolute: string, label: string, failures: string[]): string {
  if (!existsSync(absolute)) {
    failures.push(`missing ${label}`);
    return "";
  }
  return readFileSync(absolute, "utf8");
}

function docsRouteExists(repoRoot: string, route: string): boolean {
  if (GENERATED_DOCS_FILES.has(route)) return true;
  const userDocsRoot = path.join(repoRoot, "user-docs");
  const clean = route.replace(/\.md$/, "");
  if (clean === "") return existsSync(path.join(userDocsRoot, "index.md"));
  return [`${clean}.md`, `${clean}/index.md`].some((relative) =>
    existsSync(path.join(userDocsRoot, relative)),
  );
}

/** Every docs.repoos.org URL in `text` must map to a real user-docs page. */
export function collectLandingLinkFailures(
  text: string,
  label: string,
  repoRoot = defaultRepoRoot(),
): string[] {
  const failures: string[] = [];
  const seen = new Set<string>();

  for (const match of text.matchAll(/https:\/\/docs\.repoos\.org[^\s)\]"'<>`]*/g)) {
    const url = match[0].replace(/[.,;:]+$/, "");
    if (seen.has(url)) continue;
    seen.add(url);

    const pathname = url.slice(DOCS_ORIGIN.length).split("#")[0].split("?")[0];
    const route = pathname.replace(/^\/+/, "").replace(/\/+$/, "");
    if (!docsRouteExists(repoRoot, route)) {
      failures.push(`${label} links ${url}, but that page is not in user-docs/`);
    }
  }

  return failures;
}

/**
 * Collect every agent-file build failure for the landing site.
 *
 * Runs from the plugin's `closeBundle`, after `vite build` has written
 * `dist/llms.txt` and the JS bundle, so `cd landing && bun run build` fails —
 * rather than a separate `repoos check` step — when:
 *   - `landing/dist/llms.txt` is missing;
 *   - its install lines, InstallBox, getting-started, or the skill drift from
 *     the published six commands in agent/install-commands.ts;
 *   - the built call to action no longer embeds agent/starter-prompt.md; or
 *   - a docs.repoos.org link in llms.txt points at a page that does not exist.
 */
export function collectLandingAgentFileFailures(repoRoot = defaultRepoRoot()): string[] {
  const failures: string[] = [];
  const landingRoot = path.join(repoRoot, "landing");
  const distRoot = path.join(landingRoot, "dist");

  const prompt = readText(
    path.join(repoRoot, "agent", "starter-prompt.md"),
    "agent/starter-prompt.md",
    failures,
  ).trim();

  // 1. The generated overview must exist and agree with the published commands.
  const llms = readText(
    path.join(distRoot, "llms.txt"),
    "landing/dist/llms.txt (vite build must emit it)",
    failures,
  );
  if (llms) {
    failures.push(...compareInstallCommands("landing/dist/llms.txt", extractInstallCommands(llms)));
    if (prompt && !llms.includes(`\`\`\`text\n${prompt}\n\`\`\``)) {
      failures.push("landing/dist/llms.txt does not embed agent/starter-prompt.md verbatim");
    }
    failures.push(...collectLandingLinkFailures(llms, "landing/dist/llms.txt", repoRoot));
  }

  // 2. Every hand-written copy of the install commands must match the list.
  const installBox = readText(
    path.join(landingRoot, "src", "components", "InstallBox.vue"),
    "landing/src/components/InstallBox.vue",
    failures,
  );
  if (installBox) {
    const commands = [...installBox.matchAll(/\bcmd:\s*"([^"]+)"/g)].map((match) =>
      normalizeInstallCommand(match[1]),
    );
    failures.push(...compareInstallCommands("landing/src/components/InstallBox.vue", commands));
  }

  const gettingStarted = readText(
    path.join(repoRoot, "user-docs", "getting-started.md"),
    "user-docs/getting-started.md",
    failures,
  );
  if (gettingStarted) {
    failures.push(
      ...compareInstallCommands(
        "user-docs/getting-started.md",
        extractInstallCommands(gettingStarted),
      ),
    );
  }

  const skillInstall = readText(
    path.join(repoRoot, "agent", "skill", "references", "detect-and-install.md"),
    "agent/skill/references/detect-and-install.md",
    failures,
  );
  if (skillInstall) {
    failures.push(
      ...compareInstallCommands(
        "agent/skill/references/detect-and-install.md",
        extractInstallCommands(skillInstall),
      ),
    );
  }

  // 3. The call to action copies the one shared prompt, not a rewritten copy.
  // Landing is a client-rendered Vue app, so the prompt lives in the built JS
  // bundle rather than index.html; every non-empty prompt line must be there.
  const ctaSource = readText(
    path.join(landingRoot, "src", "components", "AgentPromptCta.vue"),
    "landing/src/components/AgentPromptCta.vue",
    failures,
  );
  if (
    ctaSource &&
    (!ctaSource.includes("STARTER_PROMPT_PREVIEW") || !ctaSource.includes("agent/cta"))
  ) {
    failures.push(
      "landing call to action does not render the shared prompt preview from agent/cta.ts",
    );
  }
  const indexMd = readText(
    path.join(distRoot, "index.md"),
    "landing/dist/index.md (vite build must emit it)",
    failures,
  );
  if (indexMd) {
    if (!indexMd.includes("Built with RepoOS")) {
      failures.push("landing/dist/index.md does not include the Built with RepoOS section");
    }
    if (!/^# The repo is the operating system\./m.test(indexMd)) {
      failures.push("landing/dist/index.md hero heading is broken across lines");
    }
    if (!indexMd.includes("```bash")) {
      failures.push("landing/dist/index.md is missing a fenced install command");
    }
    for (const spacing of indexMdInlineSpacingFailures(indexMd)) {
      failures.push(`landing/dist/${spacing}`);
    }
  }

  for (const relative of ["robots.txt", "sitemap.xml"] as const) {
    const absolute = path.join(distRoot, relative);
    if (!existsSync(absolute)) {
      failures.push(`landing/dist/${relative} is missing from the build output`);
    }
  }

  if (prompt) {
    const assetsDir = path.join(distRoot, "assets");
    if (!existsSync(assetsDir)) {
      failures.push(
        "landing/dist/assets is missing — the landing build did not emit its JS bundle",
      );
    } else {
      const bundle = readdirSync(assetsDir)
        .filter((name) => name.endsWith(".js"))
        .map((name) => readFileSync(path.join(assetsDir, name), "utf8"))
        .join("\n");
      // Minifiers differ on quoting; decode the escapes they commonly emit.
      const decoded = bundle
        .replace(/\\n/g, "\n")
        .replace(/\\`/g, "`")
        .replace(/\\"/g, '"')
        .replace(/\\'/g, "'");
      const missing = prompt
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0)
        .find((line) => !bundle.includes(line) && !decoded.includes(line));
      if (missing !== undefined) {
        failures.push(
          `landing call to action does not embed the shared prompt from agent/starter-prompt.md ` +
            `(missing line: "${missing}")`,
        );
      }
    }
  }

  // Markdown cannot import the shared module; require its checked-in lists to
  // match exactly so additions, removals and edits cannot silently drift.
  const projectLines = builtProjects
    .map((p) => `- [${p.name}](${p.url}) — ${p.description} (${p.platform})`)
    .join("\n");
  for (const relative of ["README.md", "user-docs/built-with-repoos.md"]) {
    const content = readText(path.join(repoRoot, relative), relative, failures);
    const section = content
      .split("<!-- projects:start -->")[1]
      ?.split("<!-- projects:end -->")[0]
      ?.trim();
    if (section !== projectLines)
      failures.push(`${relative} project list differs from shared/projects.ts`);
  }
  return failures;
}

export interface LlmsTxtPluginOptions {
  /** Overridable for tests; the build uses the plugin file's repo root. */
  repoRoot?: string;
}

/**
 * Serve /llms.txt in `vite dev` and emit it at the dist root on build, so the
 * Cloudflare Worker serves https://repoos.org/llms.txt as plain text. The
 * `closeBundle` hook then asserts the emitted agent files still agree with the
 * canonical prompt, install list, docs pages, and skill — failing the landing
 * build itself, not a separate check step.
 */
/**
 * Static, agent-readable HTML for the homepage. The landing is a client-rendered
 * Vue app, so a fetch without JavaScript (most AI agents and crawlers) used to
 * get an empty `<div id="app">`. The same text as llms.txt is rendered into
 * that div at build time; Vue replaces it on mount, so people see the app.
 */
export function renderAgentHtml(markdown: string = renderLlmsTxt()): string {
  const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const inline = (t: string) =>
    esc(t)
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\[([^\]]+)\]\((https?:[^)\s]+|\/[^)\s]*)\)/g, '<a href="$2">$1</a>');
  const out: string[] = [];
  let list = false;
  let code: string[] | null = null;
  const closeList = () => {
    if (list) out.push("</ul>");
    list = false;
  };
  for (const line of markdown.split("\n")) {
    if (code) {
      if (line.startsWith("```")) {
        out.push(`<pre><code>${esc(code.join("\n"))}</code></pre>`);
        code = null;
      } else code.push(line);
      continue;
    }
    if (line.startsWith("```")) {
      closeList();
      code = [];
    } else if (line.startsWith("# ")) {
      closeList();
      out.push(`<h1>${inline(line.slice(2))}</h1>`);
    } else if (line.startsWith("## ")) {
      closeList();
      out.push(`<h2>${inline(line.slice(3))}</h2>`);
    } else if (line.startsWith("### ")) {
      closeList();
      out.push(`<h3>${inline(line.slice(4))}</h3>`);
    } else if (/^\s*[-*] /.test(line)) {
      if (!list) out.push("<ul>");
      list = true;
      out.push(`<li>${inline(line.replace(/^\s*[-*] /, ""))}</li>`);
    } else if (line.trim() === "") {
      closeList();
    } else {
      closeList();
      out.push(`<p>${inline(line.replace(/^> ?/, ""))}</p>`);
    }
  }
  closeList();
  if (code) out.push(`<pre><code>${esc(code.join("\n"))}</code></pre>`);
  const projectSection = `<section aria-labelledby="static-projects"><h2 id="static-projects">Built with RepoOS</h2>${builtProjects.map((p) => `<article><h3><a href="${p.url}">${p.name}</a></h3><p>${p.description} (${p.platform})</p></article>`).join("")}</section>`;
  return `<main data-agent-fallback>${out.join("\n")}${projectSection}</main>`;
}

export function llmsTxtPlugin(options: LlmsTxtPluginOptions = {}): Plugin {
  return {
    name: "repoos:llms-txt",
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const url = new URL(request.url || "/", "http://localhost");
        if (url.pathname !== "/llms.txt") return next();
        const body = renderLlmsTxt();
        response.statusCode = 200;
        response.setHeader("Content-Type", "text/plain; charset=utf-8");
        response.setHeader("Cache-Control", "no-cache");
        response.end(body);
      });
    },
    transformIndexHtml(html, ctx) {
      // Homepage only: /for-clients has its own page.
      if (ctx.filename && !/(^|[\\/])landing[\\/]index\.html$/.test(ctx.filename)) return html;
      const jsonLd = JSON.stringify({
        "@context": "https://schema.org",
        "@type": "ItemList",
        itemListElement: builtProjects.map((project, index) => ({
          "@type": "ListItem",
          position: index + 1,
          item: {
            "@type": "SoftwareApplication",
            name: project.name,
            description: project.description,
            url: project.url,
            applicationCategory: project.platform,
          },
        })),
      }).replace(/</g, "\\u003c");
      return html
        .replace("</head>", `<script type="application/ld+json">${jsonLd}</script>\n</head>`)
        .replace(
          "</head>",
          '    <link rel="alternate" type="text/markdown" href="/llms.txt" title="RepoOS for AI agents (llms.txt)" />\n  </head>',
        )
        .replace('<div id="app"></div>', `<div id="app">${renderAgentHtml()}</div>`);
    },
    generateBundle() {
      this.emitFile({
        type: "asset",
        fileName: "llms.txt",
        source: renderLlmsTxt(),
      });
    },
    closeBundle() {
      const failures = collectLandingAgentFileFailures(options.repoRoot);
      if (failures.length > 0) {
        throw new Error(
          `landing agent-file check failed:\n${failures.map((failure) => `  - ${failure}`).join("\n")}`,
        );
      }
      console.log(
        "landing agent-file check passed: dist/llms.txt, the six install commands, and the shared prompt agree",
      );
    },
  };
}
