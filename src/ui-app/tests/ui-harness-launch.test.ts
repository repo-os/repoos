import { beforeEach, describe, expect, it, vi } from "vitest";

const { releaseSlot } = vi.hoisted(() => ({
  releaseSlot: vi.fn(),
}));
const { acquireSlot } = vi.hoisted(() => ({
  acquireSlot: vi.fn(),
}));

vi.mock("../../core/config.js", () => ({
  findRepoRoot: vi.fn(),
  loadConfig: vi.fn(() => ({ cacheDir: ".repoos" })),
}));
vi.mock("../../core/local-gates.js", () => ({
  acquirePlaywrightSlot: acquireSlot,
}));

import { launchWebkit } from "../../commands/ui-harness.js";

describe("launchWebkit", () => {
  beforeEach(() => {
    releaseSlot.mockReset();
    acquireSlot.mockReset().mockResolvedValue(releaseSlot);
  });

  it("releases the Playwright slot when WebKit launch fails", async () => {
    const launchError = new Error("WebKit launch failed");
    const launch = vi.fn().mockRejectedValue(launchError);

    await expect(
      launchWebkit({ repoRoot: "/repo", playwright: { webkit: { launch } } }),
    ).rejects.toBe(launchError);

    expect(launch).toHaveBeenCalledWith({ headless: true });
    expect(releaseSlot).toHaveBeenCalledOnce();
  });

  it("allows a later WebKit launch to acquire and release the slot", async () => {
    const launchFailure = vi.fn().mockRejectedValue(new Error("WebKit launch failed"));
    await expect(
      launchWebkit({ repoRoot: "/repo", playwright: { webkit: { launch: launchFailure } } }),
    ).rejects.toThrow("WebKit launch failed");

    const browser = { close: vi.fn(async () => {}) };
    const launchNext = vi.fn().mockResolvedValue(browser);
    await expect(
      launchWebkit({ repoRoot: "/repo", playwright: { webkit: { launch: launchNext } } }),
    ).resolves.toBe(browser);
    await browser.close();

    expect(acquireSlot).toHaveBeenCalledTimes(2);
    expect(releaseSlot).toHaveBeenCalledTimes(2);
  });

  it("releases the Playwright slot when browser.close rejects", async () => {
    const closeError = new Error("browser close failed");
    const browser = { close: vi.fn().mockRejectedValue(closeError) };
    const launch = vi.fn().mockResolvedValue(browser);

    await expect(
      launchWebkit({ repoRoot: "/repo", playwright: { webkit: { launch } } }),
    ).resolves.toBe(browser);
    await expect(browser.close()).rejects.toBe(closeError);

    expect(releaseSlot).toHaveBeenCalledOnce();
  });
});
