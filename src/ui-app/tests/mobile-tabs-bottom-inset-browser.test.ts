// @vitest-environment node
/**
 * #1337 — phone-width polish: the Agents and task-drawer tab strips are ONE
 * scrollable row at 390px (wrapped at 1280px for Agents, unchanged), tabs reach
 * 44px, and page content clears the bottom nav through --page-bottom-inset.
 * Renders fixture markup with the real built global stylesheet in headless
 * WebKit. Skips cleanly when the UI has not been built.
 */
import { resolve } from "node:path";
import { readdir, readFile } from "node:fs/promises";
import { webkit, type Browser } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const assetDir = resolve(__dirname, "../../../dist/ui/assets");
const LABELS = [
  "Agents",
  "Build Your Team",
  "Scheduled Tasks",
  "Reminders",
  "Model providers",
  "Model routing",
  "Budget",
  "Playground",
];
const tabs = (cls: string, extra = "") =>
  `<div class="${cls}" role="tablist">${LABELS.map(
    (l, i) => `<button class="tab-btn${i === 0 ? " active" : ""}">${l}</button>`,
  ).join("")}</div>${extra}`;

describe("mobile tab strips and bottom inset (#1337)", () => {
  let browser: Browser | undefined;
  let css = "";
  beforeAll(async () => {
    try {
      const file = (await readdir(assetDir)).find((n) => /^index-.*\.css$/.test(n));
      if (!file) return;
      css = await readFile(resolve(assetDir, file), "utf8");
      browser = await webkit.launch();
    } catch {
      browser = undefined;
    }
  });
  afterAll(async () => {
    await browser?.close();
  });

  async function measure(width: number, markup: string, probe: string) {
    const page = await browser!.newPage({ viewport: { width, height: 844 } });
    await page.setContent(
      `<meta name="viewport" content="width=device-width"><style>${css}</style>` +
        `<div class="app-shell"><div class="body"><div class="main">${markup}</div></div></div>`,
    );
    const out = await page.evaluate((sel) => {
      const strip = document.querySelector(sel) as HTMLElement;
      const btns = [...strip.querySelectorAll<HTMLElement>(".tab-btn")];
      return {
        rows: new Set(btns.map((b) => Math.round(b.getBoundingClientRect().top))).size,
        scrolls: strip.scrollWidth > strip.clientWidth,
        minHeight: Math.min(...btns.map((b) => b.getBoundingClientRect().height)),
        docOverflow: document.documentElement.scrollWidth > window.innerWidth,
      };
    }, probe);
    await page.close();
    return out;
  }

  it("Agents tab strip is one scrollable row of >=44px tabs at 390px", async (ctx) => {
    if (!browser) return ctx.skip();
    const m = await measure(
      390,
      `<div class="agents-page">${tabs("agent-tabs")}</div>`,
      ".agent-tabs",
    );
    expect(m.rows).toBe(1);
    expect(m.scrolls).toBe(true);
    expect(m.minHeight).toBeGreaterThanOrEqual(44);
    expect(m.docOverflow).toBe(false);
  });

  it("Agents tab strip still wraps at 1280px (desktop unchanged)", async (ctx) => {
    if (!browser) return ctx.skip();
    const m = await measure(
      1280,
      `<div class="agents-page">${tabs("agent-tabs")}</div>`,
      ".agent-tabs",
    );
    expect(m.scrolls).toBe(false);
  });

  it("task drawer tab strip is one scrollable row at 390px", async (ctx) => {
    if (!browser) return ctx.skip();
    const m = await measure(
      390,
      `<div class="drawer"><div class="drawer-tabs drawer-tabs-scroll">${LABELS.map((l) => `<button class="tab-btn">${l}</button>`).join("")}</div></div>`,
      ".drawer-tabs",
    );
    expect(m.rows).toBe(1);
    expect(m.scrolls).toBe(true);
    expect(m.minHeight).toBeGreaterThanOrEqual(44);
  });

  it("Agents title and tab panel share the same side inset at 390px", async (ctx) => {
    if (!browser) return ctx.skip();
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await page.setContent(
      `<meta name="viewport" content="width=device-width"><style>${css}</style>` +
        `<div class="app-shell"><div class="body"><div class="main">` +
        `<div class="agents-page"><header class="page-header"><div class="page-title">Agents</div></header>` +
        `${tabs("agent-tabs")}<div class="agents-tab-content"><div class="agent-tab-panel">` +
        `<div class="agent-card" style="height:40px"></div></div></div></div></div></div></div>`,
    );
    const edges = await page.evaluate(() => {
      const title = document.querySelector(".page-title")!.getBoundingClientRect().left;
      const card = document.querySelector(".agent-card")!.getBoundingClientRect().left;
      const advanced = document.querySelector(".page-header-actions");
      return { title, card, delta: Math.abs(title - card) };
    });
    await page.close();
    expect(edges.delta).toBeLessThanOrEqual(1);
  });

  it("drawer merge-status card aligns with quickbar controls at 390px", async (ctx) => {
    if (!browser) return ctx.skip();
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await page.setContent(
      `<meta name="viewport" content="width=device-width"><style>${css}</style>` +
        `<div class="drawer"><div class="drawer-pre-tabs">` +
        `<div class="drawer-quickbar"><div class="quickbar-row"><button type="button" class="task-status-select" style="min-height:44px;flex:1">Status</button></div></div>` +
        `<button type="button" class="drawer-status-summary is-fail"><span>Not ready to merge</span></button>` +
        `</div></div>`,
    );
    const delta = await page.evaluate(() => {
      const btn = document.querySelector(".task-status-select")!.getBoundingClientRect().left;
      const box = document.querySelector(".drawer-status-summary")!.getBoundingClientRect().left;
      return Math.abs(btn - box);
    });
    await page.close();
    expect(delta).toBeLessThanOrEqual(1);
  });

  it("--page-bottom-inset is defined so scrollports can clear the bottom nav", async (ctx) => {
    if (!browser) return ctx.skip();
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await page.setContent(`<style>${css}</style><div id="x"></div>`);
    const px = await page.evaluate(() => {
      const el = document.getElementById("x")!;
      el.style.paddingBottom = "var(--page-bottom-inset)";
      return parseFloat(getComputedStyle(el).paddingBottom);
    });
    await page.close();
    expect(px).toBeGreaterThan(24);
  });
});
