import { resolve } from "node:path";
import { browser } from "@wdio/globals";

const platform = process.env.HUB_PLATFORM ?? "android";
const app = process.env.HUB_APP_PATH;
if (!app) throw new Error("Set HUB_APP_PATH to the built Hub .apk or .app");

const capabilities =
  platform === "ios"
    ? {
        platformName: "iOS",
        "appium:automationName": "XCUITest",
        "appium:deviceName": process.env.HUB_DEVICE_NAME ?? "iPhone 16",
        "appium:platformVersion": process.env.HUB_PLATFORM_VERSION,
        "appium:app": resolve(app),
        "appium:bundleId": "org.repoos.mobile",
        "appium:noReset": false,
        "appium:newCommandTimeout": 120,
      }
    : {
        platformName: "Android",
        "appium:automationName": "UiAutomator2",
        "appium:deviceName": process.env.HUB_DEVICE_NAME ?? "Android Emulator",
        "appium:app": resolve(app),
        "appium:appPackage": "org.repoos.mobile.dev",
        "appium:appActivity": "org.repoos.mobile.MainActivity",
        "appium:noReset": false,
        "appium:newCommandTimeout": 120,
      };

export const config = {
  runner: "local",
  specs: ["./tests/native/**/*.spec.ts"],
  maxInstances: 1,
  logLevel: "warn",
  framework: "mocha",
  reporters: ["spec"],
  services: [["appium", { command: "appium", args: { address: "127.0.0.1", port: 4723 } }]],
  capabilities: [capabilities],
  mochaOpts: { timeout: 120_000 },
  waitforTimeout: 15_000,
  connectionRetryTimeout: 120_000,
  connectionRetryCount: 1,
  afterTest: async function (_test, _context, result) {
    if (result.passed) return;
    try {
      const screenshot = await browser.takeScreenshot();
      const fs = await import("node:fs/promises");
      const path = await import("node:path");
      const dir = resolve("test-results/native");
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(
        path.join(dir, `failure-${Date.now()}.png`),
        Buffer.from(screenshot, "base64"),
      );
      console.error("Native test failed; screenshot saved under mobile/test-results/native.");
    } catch (error) {
      console.error("Could not capture native failure screenshot:", error);
    }
  },
};
