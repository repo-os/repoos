import { describe, expect, it } from "vitest";
import {
  driverNoListenerThresholdMs,
  shouldRaiseNoDriverListening,
} from "./driver-no-listener.js";
import type { RepoOSConfig } from "./types.js";

function cfg(partial: RepoOSConfig["driver"]): RepoOSConfig {
  return { root: "/tmp", workDir: "work", driver: partial } as RepoOSConfig;
}

describe("driver no-listener logic", () => {
  it("defaults threshold to 30 minutes", () => {
    expect(driverNoListenerThresholdMs(cfg({ expected: true }))).toBe(30 * 60_000);
  });

  it("does not warn when driver is not expected", () => {
    const now = Date.parse("2026-01-01T01:00:00Z");
    expect(
      shouldRaiseNoDriverListening(
        cfg({ expected: false }),
        ["2026-01-01T00:00:00Z"],
        false,
        now,
      ),
    ).toBe(false);
  });

  it("does not warn when a live driver is registered", () => {
    const now = Date.parse("2026-01-01T01:00:00Z");
    expect(
      shouldRaiseNoDriverListening(
        cfg({ expected: true, noListenerThresholdMinutes: 30 }),
        ["2026-01-01T00:00:00Z"],
        true,
        now,
      ),
    ).toBe(false);
  });

  it("warns after the threshold with no driver", () => {
    const now = Date.parse("2026-01-01T01:00:00Z");
    expect(
      shouldRaiseNoDriverListening(
        cfg({ expected: true, noListenerThresholdMinutes: 30 }),
        ["2026-01-01T00:00:00Z"],
        false,
        now,
      ),
    ).toBe(true);
  });

  it("does not warn before the threshold", () => {
    const now = Date.parse("2026-01-01T00:20:00Z");
    expect(
      shouldRaiseNoDriverListening(
        cfg({ expected: true, noListenerThresholdMinutes: 30 }),
        ["2026-01-01T00:00:00Z"],
        false,
        now,
      ),
    ).toBe(false);
  });
});