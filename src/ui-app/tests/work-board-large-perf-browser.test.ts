/**
 * #1251 — Work board with a 1200-task generated fixture at 375, 768 and 1280
 * px, in headless WebKit. The UI is served from the built `dist/ui` with the
 * board payload generated in memory (see large-board-fixture.ts), so no
 * repository or running server is involved and no visible browser opens.
 *
 * The assertions are structural (the Done window stays bounded, a scrolled
 * card does not jump, a scroll is never clamped) plus generous timing budgets. Exact numbers live in
 * docs/qa/2026-11-large-board-perf-qa.md, produced by
 * docs/qa/measure-large-board-perf.mjs; these budgets only catch a regression
 * that turns "fast" into "stuck".
 */
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { webkit, type Browser } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FIXTURE_ORIGIN, installLargeBoardRoutes, makeLargeBoard } from "./large-board-fixture";
import { measureWidth, type MeasureOptions } from "./large-board-measure";

const uiRoot = resolve(__dirname, "..");
const distDir = resolve(uiRoot, "../../dist/ui");
const WIDTHS = [375, 768, 1280] as const;
const board = makeLargeBoard(1200);
// Medians in docs/qa/2026-11-large-board-perf-qa.md are sub-second; budgets catch stalls,
// with slack for remote validation hosts (shared CPU on tailnet runners).
const TIMING = {
  firstCardMs: 15_000,
  filterPaintMs: 2500,
  doneExpandMs: 6000,
  idleFrameGapMs: 5000,
} as const;

describe("Work board with 1200 tasks (WebKit, generated fixture)", () => {
  let browser: Browser;

  beforeAll(async () => {
    if (!existsSync(resolve(distDir, "index.html"))) {
      throw new Error("dist/ui is not built; run `bun run build:ui` before this test");
    }
    browser = await webkit.launch();
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
  });

  it.each([
    { width: 360, height: 800, dx: -18, dy: 4 },
    { width: 412, height: 915, dx: -34, dy: 11 },
  ])(
    "handles a touch flick and fills the phone height at $width×$height",
    async (size) => {
      const context = await browser.newContext({
        viewport: { width: size.width, height: size.height },
        hasTouch: true,
        isMobile: true,
        serviceWorkers: "block",
      });
      const page = await context.newPage();
      try {
        await installLargeBoardRoutes(page, board, distDir);
        await page.goto(`${FIXTURE_ORIGIN}/work`, { waitUntil: "domcontentloaded" });
        await page.waitForSelector("[data-testid='mobile-board-track'] [data-task-id]");
        const initial = await page.locator(".mobile-column-label").textContent();
        const geometry = await page.evaluate(() => {
          const track = document.querySelector<HTMLElement>("[data-testid='mobile-board-track']")!;
          const main = document.querySelector<HTMLElement>(".main")!;
          const page = document.querySelector<HTMLElement>(".mobile-board-page")!;
          return {
            trackBottom: track.getBoundingClientRect().bottom,
            mainBottom: main.getBoundingClientRect().bottom,
            pagePadding: getComputedStyle(page).paddingBottom,
            action: document
              .querySelector<HTMLElement>(".mobile-add-task")!
              .getBoundingClientRect(),
          };
        });
        expect(geometry.mainBottom - geometry.trackBottom).toBeLessThan(2);
        expect(geometry.pagePadding).toBe("0px");
        expect(geometry.action.bottom).toBeLessThan(size.height);

        // WebKit's headless touch context receives touch-typed PointerEvents at
        // the real rendered card; this exercises WorkView's bubbling handlers.
        const clickPrevented = await page.evaluate(({ dx, dy }) => {
          const track = document.querySelector<HTMLElement>("[data-testid='mobile-board-track']")!;
          const card = track.querySelector<HTMLElement>(
            ".mobile-board-slide:not([aria-hidden='true']) [data-task-id]",
          )!;
          const rect = card.getBoundingClientRect();
          const init = {
            pointerId: 9,
            pointerType: "touch",
            isPrimary: true,
            button: 0,
            clientX: rect.left + rect.width / 2,
            clientY: rect.top + Math.min(24, rect.height / 2),
            bubbles: true,
          };
          card.dispatchEvent(new PointerEvent("pointerdown", init));
          track.dispatchEvent(
            new PointerEvent("pointerup", {
              ...init,
              clientX: init.clientX + dx,
              clientY: init.clientY + dy,
            }),
          );
          const click = new MouseEvent("click", { bubbles: true, cancelable: true });
          card.dispatchEvent(click);
          return click.defaultPrevented;
        }, size);
        expect(clickPrevented).toBe(true);
        expect(await page.locator(".mobile-column-label").textContent()).not.toBe(initial);

        const afterHorizontal = await page.locator(".mobile-column-label").textContent();
        await page.evaluate(() => {
          const track = document.querySelector<HTMLElement>("[data-testid='mobile-board-track']")!;
          const rect = track.getBoundingClientRect();
          const init = {
            pointerId: 10,
            pointerType: "touch",
            isPrimary: true,
            button: 0,
            clientX: rect.left + rect.width / 2,
            clientY: rect.top + 20,
            bubbles: true,
          };
          track.dispatchEvent(new PointerEvent("pointerdown", init));
          track.dispatchEvent(
            new PointerEvent("pointerup", {
              ...init,
              clientX: init.clientX + 4,
              clientY: init.clientY + 50,
            }),
          );
        });
        expect(await page.locator(".mobile-column-label").textContent()).toBe(afterHorizontal);
      } finally {
        await context.close();
      }
    },
    120_000,
  );

  for (const width of WIDTHS) {
    it(`opens, filters, and scrolls at ${width}px within budget`, async () => {
      // Median of three opens — one sample flakes on loaded remote runners (bee/mini).
      const opts: MeasureOptions = { width, board, distDir, openRuns: 3 };
      const { open, filters, doneColumn, idle } = await measureWidth(browser, opts);

      // Open: the first card paints, and the initial mount stays bounded.
      expect(open.firstCardMs, `first card at ${width}px`).toBeLessThan(TIMING.firstCardMs);
      // Since #1307 a phone mounts the same columns as the desktop board.
      expect(open.mountedCards).toBeLessThan(300);

      // Filters: each input reaches the next painted frame quickly.
      for (const f of filters) {
        expect(f.paintMs, `${f.action} at ${width}px`).toBeLessThan(TIMING.filterPaintMs);
      }

      // Done column is windowed at every width: only a bounded slice of its
      // 980 cards is mounted at any point.
      expect(doneColumn.expandMs, `Done expand at ${width}px`).toBeLessThan(TIMING.doneExpandMs);
      expect(doneColumn.maxMountedDoneCards).toBeGreaterThan(0);
      expect(doneColumn.maxMountedDoneCards).toBeLessThanOrEqual(40);
      // A card that stays mounted across a window shift must not move on screen
      // beyond the requested scroll (#1309); sub-pixel rounding is allowed.
      expect(doneColumn.maxCardJumpPx).toBeLessThanOrEqual(1);
      // Consecutive Done cards never intersect, even when a card is taller than
      // the estimated row height (#1335).
      expect(doneColumn.maxCardOverlapPx).toBeLessThanOrEqual(0);
      // The gap is uniform whatever each card's height (with or without an
      // Acknowledge strip), also right after card heights change live.
      expect(doneColumn.maxGapDeviationPx).toBeLessThanOrEqual(1);
      expect(doneColumn.overlapAfterResizePx).toBeLessThanOrEqual(0);
      expect(doneColumn.gapDeviationAfterResizePx).toBeLessThanOrEqual(1);
      // The scroller always moves by what was asked for.
      expect(doneColumn.clampedSteps).toBe(0);

      // Idle: no long stall while nothing is happening.
      expect(idle.maxFrameGapMs, `idle frame gap at ${width}px`).toBeLessThan(
        TIMING.idleFrameGapMs,
      );
    }, 360_000);
  }
});
