/**
 * Hub server picker layout at phone width (#1171).
 *
 * jsdom cannot lay anything out, so these pin the rules the fixture QA pass
 * found necessary. At 375px a long server name (the `many` fixture with a
 * 60-character name) used to push its row past the card, clipping the ⋮ button
 * off the right edge. A `<button>` is a flex item with `min-width: auto`, so the
 * row needs `min-width: 0` to shrink and let the name truncate.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(resolve(__dirname, "../../../mobile/src/style.css"), "utf8");

function ruleBody(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = css.match(new RegExp(`(^|\\n)${escaped} \\{([^}]*)\\}`));
  expect(match, `style.css must keep the ${selector} rule`).not.toBeNull();
  return match?.[2] ?? "";
}

describe("mobile hub server picker at phone width", () => {
  it("lets the server list shrink into the viewport and scroll independently", () => {
    const body = ruleBody(".server-list");
    expect(body).toContain("min-height: 0");
    expect(body).toContain("overflow-y: auto");
    expect(body).toContain("flex: 1");
  });

  it("makes the automatic tailnet discovery action fill the Add server form width", () => {
    const body = ruleBody(".discovery-entry");
    expect(body).toContain("width: 100%");
    expect(body).toContain("min-height: 76px");
  });

  it.each([
    [".server-row", "min-width: 0"],
    [".server-meta", "min-width: 0"],
  ])("%s may shrink below its long content", (selector, declaration) => {
    expect(ruleBody(selector)).toContain(declaration);
  });

  it.each([".more-btn", ".discovery-entry-chevron", ".server-avatar"])(
    "%s keeps its size so it stays on the card",
    (selector) => {
      expect(ruleBody(selector)).toContain("flex-shrink: 0");
    },
  );

  it.each([".server-name", ".server-host"])("%s truncates instead of wrapping", (selector) => {
    const body = ruleBody(selector);
    expect(body).toContain("white-space: nowrap");
    expect(body).toContain("text-overflow: ellipsis");
  });

  // Server-supplied text (a saved URL, a tailnet reason or message) can be one
  // unbroken token. Without overflow-wrap it overflows the 375px box and is
  // clipped by `html, body { overflow: hidden }` rather than wrapping.
  it.each([".hint", ".warn", ".discovery-message", ".reachability", ".update-dialog"])(
    "%s wraps long unbroken text",
    (selector) => {
      expect(ruleBody(selector)).toContain("overflow-wrap: anywhere");
    },
  );

  // A field that drops its outline must still show a focus cue beyond a 1px
  // border colour shift (QA #1271 measured only the border change).
  it.each([".field input:focus"])("%s keeps a 2px focus ring without an outline", (selector) => {
    const body = ruleBody(selector);
    expect(body).toContain("outline: none");
    expect(body).toMatch(/box-shadow: 0 0 0 1px var\(--ring/);
  });
});
