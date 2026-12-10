import { describe, expect, it } from "vitest";
import {
  htmlToMarkdown,
  indexMdInlineSpacingFailures,
  resolveMarkdownHref,
} from "../../../landing/ssr-markdown.js";

describe("landing SSR markdown", () => {
  it.each([
    ["#why", "https://repoos.org/#why"],
    ["/for-clients", "https://repoos.org/for-clients"],
    ["https://docs.repoos.org/", "https://docs.repoos.org/"],
  ])("resolveMarkdownHref(%j)", (href, expected) => {
    expect(resolveMarkdownHref(href)).toBe(expected);
  });

  it.each([
    ["<h1>The repo is the<br /> operating system.</h1>", "# The repo is the operating system."],
    [
      '<nav><a href="#why">The problem</a><a href="#how">How it works</a></nav>',
      "[The problem](https://repoos.org/#why) [How it works](https://repoos.org/#how)",
    ],
    [
      '<div class="install-box"><span>$</span><code>curl -fsSL https://repoos.org/install | bash</code></div>',
      "```bash\n$ curl -fsSL https://repoos.org/install | bash\n```",
    ],
    ["<p>  Leading space</p>", "Leading space"],
    [
      '<p><a href="/a">One</a><a href="/b">Two</a></p>',
      "[One](https://repoos.org/a) [Two](https://repoos.org/b)",
    ],
    [
      `<dl><div><dt>tasks completed</dt><dd>550+</dd></div><div><dt>current version</dt><dd>v0.5.99</dd><dd>released Dec 7, 2026</dd></div></dl>`,
      "tasks completed: 550+",
    ],
    [
      `<ol><li><span>01</span><h3>Write the task</h3><p>Spec body.</p></li></ol>`,
      "1. 01\n   Write the task\n   Spec body.",
    ],
    [
      "<p>We build RepoOS with RepoOS.</p><p>The board above is this repo.</p>",
      "We build RepoOS with RepoOS.\n\nThe board above is this repo.",
    ],
    ["<p>Built with <strong>RepoOS</strong>, shipped.</p>", "Built with **RepoOS**, shipped."],
    [
      '<p><span class="text-[var(--txt)]">We build RepoOS with RepoOS.</span> The board above is this repo.</p>',
      "We build RepoOS with RepoOS. The board above is this repo.",
    ],
    [
      '<p>merge.<span class="text-[var(--txt)]">RepoOS puts that process in the repo.</span></p>',
      "merge. RepoOS puts that process in the repo.",
    ],
    [
      "<summary><span>Q</span>Where does the data live?</summary><p>In your repo.</p>",
      "Q Where does the data live?",
    ],
    [
      '<p>Coming soon <a href="https://docs.repoos.org/guide">Read the guide →</a></p>',
      "Coming soon [Read the guide →](https://docs.repoos.org/guide)",
    ],
  ])("serializes %j", (html, expected) => {
    const md = htmlToMarkdown(html);
    expect(md).toContain(expected);
    expect(indexMdInlineSpacingFailures(md)).toEqual([]);
  });

  it("keeps dotted acronyms such as Node.JS intact", () => {
    const md = htmlToMarkdown("<p>We run on Node.JS today.</p>");
    expect(md).toContain("Node.JS");
    expect(md).not.toMatch(/Node\.\n\nJS/);
  });

  it("flags glued inline spacing in index-style output", () => {
    expect(indexMdInlineSpacingFailures("Built withRepoOS")).not.toEqual([]);
    expect(indexMdInlineSpacingFailures("Built with RepoOS")).toEqual([]);
  });
});
