import { beforeEach, describe, expect, it, vi } from "vitest";

const { releaseSlot } = vi.hoisted(() => ({
  releaseSlot: vi.fn(),
}));

vi.mock("../../core/config.js", () => ({
  findRepoRoot: vi.fn(),
  loadConfig: vi.fn(() => ({ cacheDir: ".repoos" })),
}));
vi.mock("../../core/local-gates.js", () => ({
  acquirePlaywrightSlot: vi.fn(async () => releaseSlot),
}));

import { launchWebkit } from "../../commands/ui-harness.js";

describe("launchWebkit", () => {
  beforeEach(() => {
    releaseSlot.mockReset();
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
});
