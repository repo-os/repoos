import { describe, expect, it } from "vitest";
import { buildAge, localBuildTime } from "../src/about-build";

describe("buildAge", () => {
  const now = Date.parse("2026-12-23T04:00:00.000Z");

  it.each([
    ["2026-12-23T03:59:57.000Z", "3 seconds ago"],
    ["2026-12-23T03:59:00.000Z", "1 minute ago"],
    ["2026-12-23T03:00:00.000Z", "1 hour ago"],
    ["2026-12-18T04:00:00.000Z", "5 days ago"],
    ["2026-11-23T04:00:00.000Z", "1 month ago"],
    ["2026-10-23T04:00:00.000Z", "2 months ago"],
  ])("formats %s as %s", (timestamp, expected) => {
    expect(buildAge(timestamp, now)).toBe(expected);
  });

  it("returns Unknown for an invalid timestamp", () => {
    expect(buildAge("Unknown", now)).toBe("Unknown");
    expect(localBuildTime("Unknown")).toBe("Unknown");
  });
});
