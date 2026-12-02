import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const justfile = readFileSync(new URL("../../justfile", import.meta.url), "utf8");

function recipe(name: string): string {
  const start = justfile.indexOf(`\n${name}:`);
  expect(start, `${name} recipe exists`).toBeGreaterThanOrEqual(0);
  const bodyStart = justfile.indexOf("\n", start + 1) + 1;
  const nextRecipe = justfile.slice(bodyStart).search(/^\S[^\n]*:\s*$/m);
  return justfile.slice(bodyStart, nextRecipe < 0 ? undefined : bodyStart + nextRecipe);
}

describe("macOS Hub just recipes", () => {
  it.each(["macos-build", "macos-run", "macos-test"])(
    "%s runs as one Bash script for multiline shell variables",
    (name) => {
      expect(recipe(name)).toMatch(/^\s*#!\/usr\/bin\/env bash\s*$/m);
    },
  );

  it.each(["macos-build", "macos-test"])(
    "%s passes the current commit and commit date to Xcode",
    (name) => {
      const body = recipe(name);
      expect(body).toContain("git rev-parse --short HEAD");
      expect(body).toContain("git show -s --format=%cI HEAD");
      expect(body).toContain('REPOOS_BUILD_COMMIT="$build_commit"');
      expect(body).toContain('REPOOS_BUILD_COMMIT_DATE="$build_commit_date"');
    },
  );

  it("keeps the derived-data and result-bundle directory overrides", () => {
    expect(recipe("macos-build")).toContain("REPOOS_MACOS_DERIVED_DATA");
    expect(recipe("macos-run")).toContain("REPOOS_MACOS_DERIVED_DATA");
    expect(recipe("macos-test")).toContain("REPOOS_MACOS_DERIVED_DATA");
    expect(recipe("macos-test")).toContain("REPOOS_MACOS_XCRESULT_DIR");
  });
});
