import { describe, expect, it } from "vitest";
import { parseMacCaptureProbe } from "./mac-capture-probe.js";

describe("Mac capture probe", () => {
  const good =
    "REPOOS_CONSOLE:nick\nREPOOS_USER:nick\nREPOOS_LOCKED:no\nREPOOS_DISPLAY:yes\nREPOOS_PERMISSION:yes\n";
  it("reports success only when every prerequisite is confirmed", () => {
    expect(parseMacCaptureProbe(good).ready).toBe(true);
  });
  it.each([
    ["REPOOS_CONSOLE:nick", "REPOOS_CONSOLE:other", "console account", "fail"],
    ["REPOOS_LOCKED:no", "REPOOS_LOCKED:yes", "session unlocked", "fail"],
    ["REPOOS_LOCKED:no", "REPOOS_LOCKED:unknown", "session unlocked", "unknown"],
    ["REPOOS_DISPLAY:yes", "REPOOS_DISPLAY:no", "display", "fail"],
    ["REPOOS_PERMISSION:yes", "REPOOS_PERMISSION:no", "screen recording", "fail"],
    ["REPOOS_PERMISSION:yes", "", "screen recording", "unknown"],
  ])("fails closed for %s", (from, to, name, expected) => {
    const result = parseMacCaptureProbe(good.replace(from, to));
    expect(result.ready).toBe(false);
    expect(result.checks.find((c) => c.name === name)?.status).toBe(expected);
  });
});
