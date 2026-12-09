import { describe, expect, it } from "vitest";
import { htmlToMarkdown } from "../../../landing/ssr-markdown.js";

describe("landing SSR markdown", () => {
  it.each([
    [
      "<h1>The repo is the<br /> operating system.</h1>",
      "# The repo is the operating system.",
    ],
    [
      '<nav><a href="#why">The problem</a><a href="#how">How it works</a></nav>',
      "[The problem](#why) [How it works](#how)",
    ],
    [
      '<div class="install-box"><span>$</span><code>curl -fsSL https://repoos.org/install | bash</code></div>',
      "```bash\n$ curl -fsSL https://repoos.org/install | bash\n```",
    ],
    ["<p>  Leading space</p>", "Leading space"],
  ])("serializes %j", (html, expected) => {
    const md = htmlToMarkdown(html);
    expect(md).toContain(expected);
  });
});