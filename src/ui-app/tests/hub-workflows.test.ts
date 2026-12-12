import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { findRepoRoot } from "../../core/config.js";

const REPO_ROOT = findRepoRoot(process.cwd());

describe("Hub GitHub Actions workflows", () => {
  it("keeps setup-android package requests explicit and avoids job-level runner context", () => {
    for (const name of ["android-hub.yml", "publish-hub-dev.yml"]) {
      const workflow = readFileSync(join(REPO_ROOT, ".github/workflows", name), "utf8");
      const setupCount = [
        ...workflow.matchAll(/^\s*- uses: android-actions\/setup-android@[^\n]+$/gm),
      ].length;
      const explicitPackageCount = [
        ...workflow.matchAll(
          /^\s*- uses: android-actions\/setup-android@[^\n]+\n\s+with:\n\s+packages:\s*["']{2}\s*$/gm,
        ),
      ].length;
      expect(setupCount, name).toBeGreaterThan(0);
      expect(explicitPackageCount, name).toBe(setupCount);
    }

    const macosWorkflow = readFileSync(join(REPO_ROOT, ".github/workflows/macos-hub.yml"), "utf8");
    expect(macosWorkflow).not.toMatch(/^    env:\n(?:      .*\n)*?\s*\$\{\{\s*runner\./m);
  });

  it("maps stable and prerelease tags to Sparkle build versions", () => {
    const script = join(REPO_ROOT, "macos/scripts/hub-build-version.sh");
    for (const [tag, expected] of [
      ["v1.2.3", "1.2.3"],
      ["v1.2.3-alpha.1", "1.2.3b1"],
      ["v1.2.3-beta.2", "1.2.3b1"],
      ["v1.2.3-canary.3", "1.2.3b1"],
      ["v1.2.3-rc.1", "1.2.3b1"],
      ["v2.0.0-rc.1", "2.0.0b1"],
      ["1.2.3", "1.2.3"],
    ]) {
      const result = spawnSync("bash", [script, tag], { encoding: "utf8" });
      expect(result.status, tag).toBe(0);
      expect(result.stdout.trim(), tag).toBe(expected);
    }
    for (const tag of ["v1.2", "v1.2.3-", "v1.2.3-rc..1", "v1.2.3+build", "other"]) {
      const result = spawnSync("bash", [script, tag], { encoding: "utf8" });
      expect(result.status, tag).not.toBe(0);
      expect(result.stdout, tag).toBe("");
    }
  });

  it("publishes verified Sparkle updates only after notarization and the DMG", () => {
    const workflow = readFileSync(join(REPO_ROOT, ".github/workflows/macos-hub.yml"), "utf8");
    const positions = [
      "Notarize, staple and verify DMG",
      "Generate and verify Sparkle appcast",
      "Upload DMG to GitHub Release",
      "Upload Sparkle appcast",
    ].map((step) => workflow.indexOf(step));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    expect(workflow).toContain("steps.notarization.outputs.notarized");
    expect(workflow).toContain("steps.meta.outputs.prerelease == 'false'");
    expect(workflow).toContain("--ed-key-file -");
    expect(workflow).toContain("verify-sparkle-appcast.swift");
    expect(workflow).toContain("Configure both SPARKLE_PUBLIC_KEY and SPARKLE_PRIVATE_KEY.");
    expect(workflow).toContain('bash macos/scripts/hub-build-version.sh "$RELEASE_TAG"');
    expect(workflow).toContain('CURRENT_PROJECT_VERSION="$BUILD_VERSION"');
  });

  it("keeps Developer ID signing optional and validates signing configuration", () => {
    const workflow = readFileSync(join(REPO_ROOT, ".github/workflows/macos-hub.yml"), "utf8");
    const pushTrigger = workflow.match(/^  push:\n([\s\S]*?)(?=^  workflow_dispatch:)/m)?.[1];

    expect(pushTrigger).toBeDefined();
    expect(pushTrigger).toContain("tags:");
    expect(pushTrigger).toContain('"v*.*.*"');
    expect(pushTrigger).not.toContain("paths:");
    expect(workflow).toContain('if [[ "$has_certificate" != "$has_password" ]]');
    expect(workflow).toContain(
      "MACOS_CERTIFICATE and MACOS_CERTIFICATE_PASSWORD must be configured together.",
    );
    expect(workflow).toContain('if [[ "$has_notary" == true && "$has_certificate" != true ]]');
    expect(workflow).toContain(
      "Apple notarization credentials require a configured Developer ID certificate pair",
    );
    expect(workflow).toContain('echo "signed=false"');
    expect(workflow).toContain('echo "signed=true"');
    expect(workflow).toContain("security create-keychain");
    expect(workflow).toContain("security delete-keychain");
    expect(workflow).toContain("if: always()");
    expect(workflow).toContain(
      'CODE_SIGN_IDENTITY="$REPOOS_SIGNING_IDENTITY" CODE_SIGN_STYLE=Manual',
    );
    expect(workflow).toContain('DEVELOPMENT_TEAM="$REPOOS_SIGNING_TEAM"');
    expect(workflow).toContain(
      "codesign --force --options runtime --entitlements macos/RepoOSHub/RepoOSHub.entitlements",
    );
    expect(workflow).toContain('codesign --verify --deep --strict "$APP"');
    expect(workflow).toContain('codesign --force --sign "$REPOOS_SIGNING_IDENTITY" RepoOSHub.dmg');
    expect(workflow).toContain("codesign --verify --strict --verbose=2 RepoOSHub.dmg");
    expect(workflow).toContain(
      "APPLE_TEAM_ID does not match the imported Developer ID certificate team.",
    );
    expect(workflow).toContain('echo "APPLE_TEAM_ID=$TEAM_FROM_IDENTITY" >> "$GITHUB_ENV"');
    expect(workflow).not.toMatch(
      /- name: Notarize, staple and verify DMG\n        env:\n(?:          .*\n)*          APPLE_TEAM_ID:/,
    );
    expect(workflow).toContain("RepoOSHub.dmg will be uploaded without notarization.");
    const signingSummaryStart = workflow.indexOf('            if [[ "$SIGNED" == "true" ]]');
    const noNotarizationSummary = workflow.slice(
      signingSummaryStart,
      workflow.indexOf("            fi", signingSummaryStart),
    );
    const elseBranch = noNotarizationSummary.search(/^\s+else\s*$/m);
    for (const { signed, message } of [
      {
        signed: true,
        message: "this DMG is Developer ID-signed, but has no notarization ticket.",
      },
      {
        signed: false,
        message:
          "no Developer ID certificate was configured; the DMG remains ad-hoc signed as before.",
      },
    ]) {
      const messagePosition = noNotarizationSummary.indexOf(message);
      expect(messagePosition).toBeGreaterThanOrEqual(0);
      expect(signed ? messagePosition < elseBranch : messagePosition > elseBranch).toBe(true);
    }
    expect(workflow).not.toContain(
      "The DMG was signed with Developer ID when a certificate was available",
    );
    expect(workflow).toContain(
      "Dry run did not exercise notarization because no Apple notarization credentials are configured.",
    );
    expect(workflow).toContain("Incomplete App Store Connect API key notarization credentials.");
    expect(workflow).toContain("No complete notarization credential set is configured.");
    expect(workflow).toContain("xcrun stapler staple RepoOSHub.dmg");
    expect(workflow).toContain("xcrun stapler validate RepoOSHub.dmg");
    expect(workflow).toContain(
      "spctl --assess --type open --context context:primary-signature RepoOSHub.dmg",
    );
    expect(workflow).toContain("uses: softprops/action-gh-release@v2");
    expect(workflow).toContain("if: ${{ inputs.dry_run != true }}");
    expect(workflow.indexOf("Notarize, staple and verify DMG")).toBeLessThan(
      workflow.indexOf("Upload DMG to GitHub Release"),
    );
  });
});
