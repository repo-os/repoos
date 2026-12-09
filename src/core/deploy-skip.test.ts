import { describe, expect, it } from "vitest";
import { isBookkeepingOnlyChange } from "./deploy-skip.js";

describe("deploy skip rules", () => {
  it("skips only when every path matches a bookkeeping pattern", () => {
    const patterns = ["^docs/", "^work/"];
    expect(isBookkeepingOnlyChange(["docs/a.md", "work/1.md"], patterns)).toBe(true);
    expect(isBookkeepingOnlyChange(["src/app.ts"], patterns)).toBe(false);
    expect(isBookkeepingOnlyChange([], patterns)).toBe(false);
  });
});
