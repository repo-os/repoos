import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getConfigSchema, loadConfig, SUPPORTED_TOML_KEYS } from "../../core/config.js";
import { resolveSettingLocation } from "../src/settings-location.js";

let tmpRoot: string;

beforeEach(() => {
  tmpRoot = mkdtempSync(join(tmpdir(), "repoos-driver-config-"));
});

afterEach(() => {
  rmSync(tmpRoot, { recursive: true, force: true });
});

describe("driver config (#1361)", () => {
  it("parses driver.expected and driver.noListenerThresholdMinutes", () => {
    writeFileSync(
      join(tmpRoot, "repoos.toml"),
      "driver.expected = true\ndriver.noListenerThresholdMinutes = 45\n",
      "utf8",
    );
    const config = loadConfig(tmpRoot);
    expect(config.driver?.expected).toBe(true);
    expect(config.driver?.noListenerThresholdMinutes).toBe(45);
  });

  it("registers schema, supported keys, and Settings location", () => {
    const schema = getConfigSchema();
    const ctx = { inspectorAvailable: false };
    for (const key of ["driver.expected", "driver.noListenerThresholdMinutes"] as const) {
      expect(SUPPORTED_TOML_KEYS).toContain(key);
      const field = schema.find((f) => f.key === key);
      expect(field).toBeTruthy();
      expect(resolveSettingLocation(key, field, ctx)).toEqual({ tab: "general", hasUiRow: true });
    }
  });
});
