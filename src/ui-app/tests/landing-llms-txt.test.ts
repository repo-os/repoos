import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  AGENT_SKILL_RAW_URL,
  INSTALL_COMMANDS,
  readStarterPrompt,
  renderLlmsTxt,
} from "../../../landing/vite-plugin-llms-txt.js";
import { builtProjects } from "../../../shared/projects.js";
import { CURRENT_RELEASE_URL, releaseStamp } from "../../../shared/release.js";

const repoRoot = process.cwd();

describe("landing llms.txt", () => {
  const llms = renderLlmsTxt();

  it("starts with the llmstxt.org shape: H1, blockquote summary, link sections", () => {
    expect(llms.startsWith("# RepoOS\n\n> ")).toBe(true);
    expect(llms).toContain("## Install");
    expect(llms).toContain("## Documentation");
    expect(llms).toMatch(
      /^- \[Documentation index\]\(https:\/\/docs\.repoos\.org\/llms\.txt\): .+$/m,
    );
  });

  it("publishes the current version and release date", () => {
    expect(llms).toContain(`Current release: ${releaseStamp()}`);
    expect(llms).toContain(CURRENT_RELEASE_URL);
  });

  it("publishes the install commands and does not recommend mise", () => {
    for (const command of INSTALL_COMMANDS) expect(llms).toContain(command);
    expect(llms).not.toContain("mise use");
  });

  it("links the public docs and repository, but not this repo's docs/ or agents.txt", () => {
    for (const url of [
      "https://docs.repoos.org/llms.txt",
      "https://docs.repoos.org/llms-essentials.txt",
      "https://docs.repoos.org/llms-full.txt",
      "https://docs.repoos.org/getting-started.md",
      "https://docs.repoos.org/cli.md",
      "https://docs.repoos.org/ai-agents.md",
      AGENT_SKILL_RAW_URL,
      "https://github.com/repo-os/repoos",
    ]) {
      expect(llms).toContain(`](${url})`);
    }
    expect(llms).not.toContain("repo-os/repoos/tree/main/docs");
    expect(llms).not.toContain("agents.txt");
  });

  it("embeds the one canonical starter prompt verbatim", () => {
    const prompt = readStarterPrompt();
    expect(llms).toContain("```text\n" + prompt + "\n```");
    expect(prompt).toContain("https://repoos.org/llms.txt");
    expect(prompt).toContain("https://docs.repoos.org/llms.txt");
    expect(prompt).toContain("Inspect this repository before installing or editing anything");
    expect(prompt).toContain("preserve existing files and uncommitted Git changes");
  });

  it("matches the commands already published in InstallBox and getting-started", () => {
    const installBox = readFileSync(`${repoRoot}/landing/src/components/InstallBox.vue`, "utf8");
    for (const command of INSTALL_COMMANDS) {
      expect(installBox).toContain(`cmd: "${command}"`);
    }
    expect(installBox).not.toContain("mise use");
    const gettingStarted = readFileSync(`${repoRoot}/user-docs/getting-started.md`, "utf8");
    for (const command of INSTALL_COMMANDS) expect(gettingStarted).toContain(command);
  });
});

describe("landing homepage is readable without JavaScript", () => {
  it("renders the llms.txt content as static HTML for agents", async () => {
    const { renderAgentHtml } = await import("../../../landing/vite-plugin-llms-txt.js");
    const html = renderAgentHtml(
      "# RepoOS\n\n> Tasks are Markdown.\n\n## Install\n\n- one\n- two\n\n```bash\nrepoos init\n```\n",
    );
    expect(html).toContain("<h1>RepoOS</h1>");
    expect(html).toContain("<p>Tasks are Markdown.</p>");
    expect(html).toContain("<ul>\n<li>one</li>\n<li>two</li>\n</ul>");
    expect(html).toContain("<pre><code>repoos init</code></pre>");
  });
});

describe("built projects", () => {
  it("publishes each shared project in the overview and semantic fallback", async () => {
    const { renderAgentHtml } = await import("../../../landing/vite-plugin-llms-txt.js");
    const overview = renderLlmsTxt();
    const html = renderAgentHtml();
    expect(overview.indexOf("## Built with RepoOS")).toBeLessThan(
      overview.indexOf("## How it works"),
    );
    expect(builtProjects).toHaveLength(6);
    for (const project of builtProjects) {
      expect(overview).toContain(
        `- [${project.name}](${project.url}) — ${project.description} (${project.platform})`,
      );
      expect(html).toContain(`<h3><a href="${project.url}">${project.name}</a></h3>`);
      expect(html).toContain(project.description);
    }
  });
});
