import { describe, expect, it } from "vitest";
import { parseDeployConfig, deployRunnerEnabled } from "./deploy-targets.js";

describe("deploy targets config", () => {
  it("parses phone and dev channel targets", () => {
    const { deploy, errors } = parseDeployConfig({
      "deploy.enabled": true,
      "deploy.branch": "main",
      "deploy.buildCommand": "./gradlew assembleDebug",
      "deploy.targets": [
        {
          name: "phone",
          type: "android-phone",
          packageId: "example.dev",
          activity: ".Main",
        },
        {
          name: "dev",
          type: "dev-channel",
          publishCommand: "./scripts/deploy-site.sh --production --yes --skip-stage",
        },
      ],
    });
    expect(errors).toEqual([]);
    expect(deployRunnerEnabled(deploy)).toBe(true);
    expect(deploy?.targets?.map((t) => t.name)).toEqual(["phone", "dev"]);
  });

  it("rejects unknown target types", () => {
    const { errors } = parseDeployConfig({
      "deploy.enabled": true,
      "deploy.targets": [{ name: "x", type: "kubernetes" }],
    });
    expect(errors.some((e) => e.includes("type must be"))).toBe(true);
  });
});
