import { expect } from "expect-webdriverio";
import { $, browser } from "@wdio/globals";
import { beforeEach, describe, it } from "mocha";

async function useHubWebView() {
  await browser.waitUntil(
    async () =>
      (await browser.getContexts()).some((context) => String(context).startsWith("WEBVIEW")),
    { timeout: 30_000, timeoutMsg: "Hub shell WebView did not become available" },
  );
  const context = (await browser.getContexts()).find((value) =>
    String(value).startsWith("WEBVIEW"),
  );
  if (!context) throw new Error("Hub shell WebView context disappeared");
  await browser.switchContext(context);
  await $("[data-testid='hub-server-list']").waitForDisplayed();
}

describe("native Hub shell", () => {
  beforeEach(useHubWebView);

  it("opens settings and Android Back returns to the picker", async () => {
    await $("[data-testid='hub-open-settings']").click();
    await $("[data-testid='hub-settings']").waitForDisplayed();
    if ((process.env.HUB_PLATFORM ?? "android") === "android") {
      await browser.switchContext("NATIVE_APP");
      await browser.back();
      await useHubWebView();
      await $("[data-testid='hub-server-list']").waitForDisplayed();
    } else {
      await $("[data-testid='hub-settings-back']").click();
      await $("[data-testid='hub-server-list']").waitForDisplayed();
    }
  });

  it("rejects unsafe URLs before saving", async () => {
    for (const unsafeUrl of ["http://localhost", "file:///etc/passwd", "javascript:alert(1)"]) {
      await $("[data-testid='hub-add-server']").click();
      await $("[data-testid='hub-server-name']").setValue("Unsafe");
      await $("[data-testid='hub-server-url']").setValue(unsafeUrl);
      await $("[data-testid='hub-save-server']").click();
      await expect($("[data-testid='hub-add-server-form']")).toBeDisplayed();
      await $("[data-testid='hub-server-name']").clearValue();
      await $("[data-testid='hub-server-url']").clearValue();
    }
    await $("[data-testid='hub-add-server-back']").click();
    await $("[data-testid='hub-server-list']").waitForDisplayed();
  });

  it("keeps the device lock closed after failed biometrics and unlocks after success", async () => {
    if ((process.env.HUB_PLATFORM ?? "android") === "ios") {
      await browser.switchContext("NATIVE_APP");
      await browser.execute("mobile: enrollBiometric", { isEnabled: true });
      await useHubWebView();
    }
    await $("[data-testid='hub-open-settings']").click();
    const lockToggle = $("[data-testid='hub-lock-toggle']");
    if ((await lockToggle.getAttribute("aria-checked")) !== "true") await lockToggle.click();
    await browser.pause(500);
    await browser.terminateApp(process.env.HUB_APP_ID ?? "org.repoos.mobile.dev");
    await browser.activateApp(process.env.HUB_APP_ID ?? "org.repoos.mobile.dev");
    await $("[data-testid='hub-lock-overlay']").waitForDisplayed();

    await browser.switchContext("NATIVE_APP");
    if ((process.env.HUB_PLATFORM ?? "android") === "ios") {
      await browser.execute("mobile: sendBiometricMatch", { match: false });
    } else {
      try {
        await browser.execute("mobile: fingerprint", { fingerprintId: 999 });
      } catch {
        // A non-enrolled fingerprint is an expected negative authentication.
      }
    }
    await useHubWebView();
    await $("[data-testid='hub-lock-overlay']").waitForDisplayed();

    await $("[data-testid='hub-lock-retry']").click();
    await browser.switchContext("NATIVE_APP");
    if ((process.env.HUB_PLATFORM ?? "android") === "ios") {
      await browser.execute("mobile: sendBiometricMatch", { match: true });
    } else {
      await browser.execute("mobile: fingerprint", { fingerprintId: 1 });
    }
    await useHubWebView();
    await $("[data-testid='hub-lock-overlay']").waitForDisplayed({ reverse: true });
  });
});
