import { describe, expect, it } from "vitest";
import {
  checkHorizontalOverflowAtViewport,
  createPageGateCollector,
  isBenignFailedResourceConsoleError,
  isBenignFailedResourceUrl,
  shouldRecordFailedHttpResponse,
} from "../../core/page-browser-gate.js";
import type { PageGateListenerPage } from "../../core/page-browser-gate.js";

describe("page-browser-gate (#0680)", () => {
  it("flags horizontal overflow at a viewport width", async () => {
    const page = {
      on(): void {},
      async setViewportSize(): Promise<void> {},
      async waitForTimeout(): Promise<void> {},
      async evaluate<T>(fn: () => T): Promise<T> {
        return fn();
      },
    } as unknown as PageGateListenerPage;
    Object.assign(page, {
      evaluate: async () => ({ scrollWidth: 1542, innerWidth: 1024 }),
    });
    const issue = await checkHorizontalOverflowAtViewport(page, 1024, "dashboard");
    expect(issue?.kind).toBe("overflow");
    expect(issue?.message).toContain("1542");
  });

  it("collects console errors", () => {
    const collector = createPageGateCollector();
    const handlers: Record<string, Array<(arg: unknown) => void>> = {
      console: [],
      pageerror: [],
      response: [],
    };
    const page = {
      on(event: string, handler: (arg: unknown) => void) {
        handlers[event]?.push(handler);
      },
      async evaluate<T>(fn: () => T): Promise<T> {
        return fn();
      },
      async setViewportSize(): Promise<void> {},
    } as unknown as PageGateListenerPage;
    collector.attach(page);
    handlers.console[0]?.({
      type: () => "error",
      text: () => "Invalid layer expression",
      location: () => ({ url: "" }),
    });
    expect(collector.drain()[0]?.message).toContain("Invalid layer");
  });

  it("treats failed webfont preconnects as benign console errors (#1225)", () => {
    const collector = createPageGateCollector();
    const handlers: Record<string, Array<(arg: unknown) => void>> = {
      console: [],
      pageerror: [],
      response: [],
    };
    const page = {
      on(event: string, handler: (arg: unknown) => void) {
        handlers[event]?.push(handler);
      },
      async evaluate<T>(fn: () => T): Promise<T> {
        return fn();
      },
      async setViewportSize(): Promise<void> {},
    } as unknown as PageGateListenerPage;
    collector.attach(page);
    // WebKit's console shape for a failed <link rel="preconnect"> on an
    // offline capture host (both reported by the #1225 handoff verify step).
    handlers.console[0]?.({
      type: () => "error",
      text: () =>
        "Failed to preconnect to https://fonts.googleapis.com/. Error: The Internet connection appears to be offline.",
      location: () => ({ url: "" }),
    });
    handlers.console[0]?.({
      type: () => "error",
      text: () =>
        'Failed to preconnect to https://fonts.gstatic.com/. Error: Error resolving "fonts.gstatic.com": Name or service not known',
      location: () => ({ url: "" }),
    });
    expect(collector.drain()).toHaveLength(0);
  });

  it("treats failed webfont resource console messages as benign", () => {
    expect(
      isBenignFailedResourceConsoleError(
        "Failed to load resource: The Internet connection appears to be offline.",
        "https://fonts.googleapis.com/css2?family=Sora&display=swap",
      ),
    ).toBe(true);
    expect(
      isBenignFailedResourceConsoleError(
        "Failed to load resource: The Internet connection appears to be offline. (https://fonts.gstatic.com/s/sora.woff2)",
      ),
    ).toBe(true);
    expect(
      isBenignFailedResourceConsoleError(
        "Failed to load resource: The Internet connection appears to be offline.",
        "https://evil.example/app.js",
      ),
    ).toBe(false);
  });

  it("still records non-benign preconnect failures", () => {
    const collector = createPageGateCollector();
    const handlers: Record<string, Array<(arg: unknown) => void>> = {
      console: [],
      pageerror: [],
      response: [],
    };
    const page = {
      on(event: string, handler: (arg: unknown) => void) {
        handlers[event]?.push(handler);
      },
      async evaluate<T>(fn: () => T): Promise<T> {
        return fn();
      },
      async setViewportSize(): Promise<void> {},
    } as unknown as PageGateListenerPage;
    collector.attach(page);
    handlers.console[0]?.({
      type: () => "error",
      text: () =>
        'Failed to preconnect to https://evil.example/. Error: Error resolving "evil.example": Name or service not known',
      location: () => ({ url: "" }),
    });
    const issues = collector.drain();
    expect(issues).toHaveLength(1);
    expect(issues[0]?.kind).toBe("console");
  });

  it("ignores benign failed resource URLs", () => {
    expect(isBenignFailedResourceUrl("http://127.0.0.1:1/favicon.ico")).toBe(true);
    expect(isBenignFailedResourceUrl("http://127.0.0.1:1/app.js")).toBe(false);
    // Webfont CDN failures are cosmetic (system-font fallback) on offline or
    // sandboxed capture hosts.
    expect(
      isBenignFailedResourceUrl("https://fonts.googleapis.com/css2?family=Sora&display=swap"),
    ).toBe(true);
    expect(isBenignFailedResourceUrl("https://fonts.gstatic.com/s/sora.woff2")).toBe(true);
    expect(isBenignFailedResourceUrl("https://evil.example/fonts.googleapis.com/css")).toBe(false);
    expect(
      shouldRecordFailedHttpResponse("http://127.0.0.1:1/favicon.ico", 404, "http://127.0.0.1:1/"),
    ).toBe(false);
    expect(
      shouldRecordFailedHttpResponse(
        "http://127.0.0.1:1/api/tasks/x/stats",
        404,
        "http://127.0.0.1:1/",
      ),
    ).toBe(false);
    expect(
      shouldRecordFailedHttpResponse("http://127.0.0.1:1/api/broken", 500, "http://127.0.0.1:1/"),
    ).toBe(true);
    expect(
      shouldRecordFailedHttpResponse("https://cdn.example/x.js", 404, "http://127.0.0.1:1/"),
    ).toBe(false);
  });

  it("does not record cross-origin HTTP failures", () => {
    const origin = "http://127.0.0.1:9";
    const collector = createPageGateCollector(origin);
    const handlers: Record<string, Array<(arg: unknown) => void>> = {
      console: [],
      pageerror: [],
      response: [],
    };
    const page = {
      on(event: string, handler: (arg: unknown) => void) {
        handlers[event]?.push(handler);
      },
      async evaluate<T>(fn: () => T): Promise<T> {
        return fn();
      },
      async setViewportSize(): Promise<void> {},
    } as unknown as PageGateListenerPage;
    collector.attach(page);
    handlers.response[0]?.({
      url: () => "http://127.0.0.1:9/favicon.ico",
      status: () => 404,
    });
    handlers.response[0]?.({
      url: () => "http://127.0.0.1:9/settings",
      status: () => 404,
    });
    expect(collector.drain()).toMatchObject([
      { kind: "request", message: expect.stringContaining("404") },
    ]);
  });
});
