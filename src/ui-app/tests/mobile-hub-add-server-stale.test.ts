/**
 * A reachability check that finishes after the Add server form moved on must
 * save nothing (#1379). This reads the source: importing app-state here would
 * pull the mobile-only Capacitor packages into the web type check.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read = (file: string) =>
  readFileSync(resolve(__dirname, "../../../mobile/src", file), "utf8");

describe("add server while the form changes", () => {
  it("drops an out-of-date attempt before saving", () => {
    const addServer = read("app-state.ts").split("export async function addServer(")[1];
    const checked = addServer.indexOf("await validateServer(");
    const dropped = addServer.indexOf("if (!isCurrent()) return {};");
    expect(checked).toBeGreaterThan(-1);
    expect(dropped).toBeGreaterThan(checked);
  });

  it("marks the attempt out of date when the form or route changes", () => {
    const app = read("App.vue");
    expect(app).toContain("watch(\n  [route, formUrl, formName],");
    expect(app).toContain("const isCurrent = () => attempt === addAttempt;");
  });
});
