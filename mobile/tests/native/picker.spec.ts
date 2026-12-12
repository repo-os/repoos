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

async function stubHealthChecks() {
  // Picker management is local state. Keep these tests independent of a real
  // RepoOS server; server WebView/session coverage uses the HTTPS fixture tier.
  await browser.execute(() => {
    const originalFetch = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/api/health")) {
        return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
      }
      return originalFetch(input, init);
    };
  });
}

async function addEntry(name: string, url: string) {
  await $("[data-testid='hub-add-server']").click();
  await $("[data-testid='hub-server-name']").setValue(name);
  await $("[data-testid='hub-server-url']").setValue(url);
  await $("[data-testid='hub-save-server']").click();
  await $("[data-testid='hub-server-list']").waitForDisplayed();
}

function appId() {
  return (
    process.env.HUB_APP_ID ??
    ((process.env.HUB_PLATFORM ?? "android") === "ios"
      ? "org.repoos.mobile"
      : "org.repoos.mobile.dev")
  );
}

describe("native Hub shell", () => {
  beforeEach(useHubWebView);
  const biometricTest =
    (process.env.HUB_PLATFORM ?? "android") === "android" &&
    process.env.HUB_ANDROID_BIOMETRICS_ENROLLED !== "1"
      ? it.skip
      : it;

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

  it("persists, edits, reorders, selects, and removes local server entries", async () => {
    await stubHealthChecks();
    await addEntry("Development", "https://dev.fixture.test");
    await addEntry("Staging", "https://staging.fixture.test");

    const rows = await browser.execute(() =>
      Array.from(document.querySelectorAll("[data-testid='hub-server-card'] .server-name")).map(
        (node) => node.textContent?.trim(),
      ),
    );
    expect(rows).toEqual(["Development", "Staging"]);

    await $("[data-testid='hub-server-more']").click();
    await $(".sheet-field input").setValue("Dev");
    await $("[data-testid='hub-sheet-save']").click();
    await expect($(".server-name")).toHaveText("Dev");

    // Exercise the same hold-and-drag pointer path used by touch reordering.
    await browser.execute(async () => {
      const cards = Array.from(
        document.querySelectorAll<HTMLElement>("[data-testid='hub-server-card']"),
      );
      const first = cards[0]?.querySelector<HTMLElement>(".server-row");
      const second = cards[1];
      if (!first || !second) throw new Error("Expected two server rows");
      const a = first.getBoundingClientRect();
      const b = second.getBoundingClientRect();
      const x = a.left + a.width / 2;
      const y = a.top + a.height / 2;
      first.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          pointerType: "touch",
          clientX: x,
          clientY: y,
        }),
      );
      await new Promise((resolve) => setTimeout(resolve, 400));
      window.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          pointerType: "touch",
          clientX: b.left + b.width / 2,
          clientY: b.top + b.height / 2,
        }),
      );
      window.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerType: "touch" }));
    });
    const reordered = await browser.execute(() =>
      Array.from(document.querySelectorAll("[data-testid='hub-server-card'] .server-name")).map(
        (node) => node.textContent?.trim(),
      ),
    );
    expect(reordered).toEqual(["Staging", "Dev"]);

    // Selecting opens the isolated in-app browser after persisting the choice.
    await $("[data-testid='hub-server-card'] .server-row").click();
    await browser.terminateApp(appId());
    await browser.activateApp(appId());
    await useHubWebView();
    await expect($("[data-testid='hub-server-card'].selected .server-name")).toHaveText("Staging");

    await $("[data-testid='hub-server-more']").click();
    await $("[data-testid='hub-sheet-delete']").click();
    await expect($(".server-name")).toHaveText("Dev");
  });

  biometricTest(
    "keeps the device lock closed after failed biometrics and unlocks after success",
    async () => {
      if ((process.env.HUB_PLATFORM ?? "android") === "ios") {
        await browser.switchContext("NATIVE_APP");
        await browser.execute("mobile: enrollBiometric", { isEnabled: true });
        await useHubWebView();
      }
      await $("[data-testid='hub-open-settings']").click();
      const lockToggle = $("[data-testid='hub-lock-toggle']");
      if ((await lockToggle.getAttribute("aria-checked")) !== "true") await lockToggle.click();
      await browser.pause(500);
      await browser.terminateApp(appId());
      await browser.activateApp(appId());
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
    },
  );
});
