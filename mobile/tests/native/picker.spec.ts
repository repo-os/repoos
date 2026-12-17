import { expect } from "expect-webdriverio";
import { $, $$, browser } from "@wdio/globals";
import { beforeEach, describe, it } from "mocha";
import { get } from "node:https";

const platform = process.env.HUB_PLATFORM ?? "android";
const fixtureOrigin = process.env.HUB_FIXTURE_ORIGIN;
const fixtureTest = fixtureOrigin ? it : it.skip;
const androidFixtureTest = platform === "android" && fixtureOrigin ? it : it.skip;

// The fixture uses a temporary self-signed CA; this control request stays on the test host.
async function resetFixtureOffline() {
  if (!fixtureOrigin) return;
  const url = new URL("/__fixture/offline?enabled=0", fixtureOrigin);
  await new Promise<void>((resolve, reject) => {
    get(url, { rejectUnauthorized: false }, (response) => {
      response.resume();
      response.on("end", () =>
        response.statusCode === 200
          ? resolve()
          : reject(new Error(`Fixture reset: ${response.statusCode}`)),
      );
    }).on("error", reject);
  });
}

async function useHubWebView() {
  await browser.waitUntil(
    async () => {
      for (const context of await browser.getContexts()) {
        if (!String(context).startsWith("WEBVIEW")) continue;
        try {
          await browser.switchContext(context);
          if (
            await browser.execute(() =>
              Boolean(document.querySelector("[data-testid='hub-server-list']")),
            )
          )
            return true;
        } catch {
          // Contexts can disappear while Android/iOS destroys the previous browser.
        }
      }
      return false;
    },
    { timeout: 30_000, timeoutMsg: "Hub shell WebView did not become available" },
  );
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

async function useFixtureWebView(selector = "[data-testid='fixture-root']") {
  await browser.waitUntil(
    async () => {
      for (const context of await browser.getContexts()) {
        if (!String(context).startsWith("WEBVIEW")) continue;
        try {
          await browser.switchContext(context);
          if (await browser.execute((query) => Boolean(document.querySelector(query)), selector))
            return true;
        } catch {
          // The shell or a transient plugin context may disappear while the URL opens.
        }
      }
      return false;
    },
    { timeout: 30_000, timeoutMsg: `Fixture WebView did not expose ${selector}` },
  );
}

async function returnToPicker() {
  await $("[data-testid='fixture-return']").click();
  await useHubWebView();
}

async function selectServer(name: string) {
  for (const card of await $$(`[data-testid='hub-server-card']`)) {
    if ((await card.$(".server-name").getText()) === name) {
      await card.$(".server-row").click();
      return;
    }
  }
  throw new Error(`Saved server ${name} was not found in the picker`);
}

async function serverCard(name: string) {
  for (const card of await $$(`[data-testid='hub-server-card']`)) {
    if ((await card.$(".server-name").getText()) === name) return card;
  }
  throw new Error(`Saved server ${name} was not found in the picker`);
}

async function openFixture(name: string, url: string, selector?: string) {
  await addEntry(name, url);
  await selectServer(name);
  await useFixtureWebView(selector);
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
    if (platform === "android") {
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
    for (const unsafeUrl of [
      "not a URL",
      "https://",
      "http://localhost",
      "file:///etc/passwd",
      "javascript:alert(1)",
    ]) {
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

  fixtureTest(
    "retains a fixture authentication session after terminating and relaunching Hub",
    async () => {
      const name = `Session ${Date.now()}`;
      await openFixture(name, `${fixtureOrigin}/`);
      await $(`[data-testid='fixture-login']`).click();
      await expect($(`[data-testid='fixture-session']`)).toHaveText("Signed in");
      await browser.terminateApp(appId());
      await browser.activateApp(appId());
      await useHubWebView();
      await selectServer(name);
      await useFixtureWebView();
      await expect($(`[data-testid='fixture-session']`)).toHaveText("Signed in");
      await returnToPicker();
    },
  );

  fixtureTest("keeps cookies isolated while switching between two fixture origins", async () => {
    const first = new URL(fixtureOrigin!);
    const second = new URL(fixtureOrigin!);
    second.hostname = first.hostname === "localhost" ? "127.0.0.1" : "localhost";
    const suffix = Date.now();
    const firstName = `Origin A ${suffix}`;
    const secondName = `Origin B ${suffix}`;
    await addEntry(firstName, first.toString().replace(/\/$/, ""));
    await addEntry(secondName, second.toString().replace(/\/$/, ""));
    await selectServer(firstName);
    await useFixtureWebView();
    await $(`[data-testid='fixture-login']`).click();
    await expect($(`[data-testid='fixture-session']`)).toHaveText("Signed in");
    await returnToPicker();
    await selectServer(secondName);
    await useFixtureWebView();
    await expect($(`[data-testid='fixture-session']`)).toHaveText("Signed out");
    await $(`[data-testid='fixture-login']`).click();
    await expect($(`[data-testid='fixture-session']`)).toHaveText("Signed in");
    await returnToPicker();
    await selectServer(firstName);
    await useFixtureWebView();
    await expect($(`[data-testid='fixture-session']`)).toHaveText("Signed in");
    await returnToPicker();
  });

  androidFixtureTest(
    "Android Back follows fixture navigation, then returns from the root to the picker",
    async () => {
      await openFixture(`Back ${Date.now()}`, `${fixtureOrigin}/app`);
      await $(`[data-testid='fixture-open-task']`).click();
      await useFixtureWebView("[data-testid='fixture-task-detail']");
      await browser.switchContext("NATIVE_APP");
      await browser.back();
      await useFixtureWebView();
      await expect($(`[data-testid='fixture-root']`)).toBeDisplayed();
      await browser.switchContext("NATIVE_APP");
      await browser.back();
      await useHubWebView();
      await expect($(`[data-testid='hub-server-list']`)).toBeDisplayed();
    },
  );

  fixtureTest("a hostile fixture origin has no privileged Capacitor bridge", async () => {
    const hostile = new URL(fixtureOrigin!);
    hostile.hostname = hostile.hostname === "localhost" ? "127.0.0.1" : "localhost";
    await openFixture(`Hostile ${Date.now()}`, hostile.origin);
    await $(`[data-testid='fixture-hostile-link']`).click();
    await useFixtureWebView("[data-testid='hostile-page']");
    await expect($(`[data-testid='bridge-status']`)).toHaveText("bridge-unavailable");
    await $(`[data-testid='bridge-attack']`).click();
    const attempts = await browser.execute(
      async () => (await (await fetch("/api/bridge-attempts")).json()).attempts,
    );
    expect(attempts).toBe(0);
    await browser.back();
    await useFixtureWebView();
    await returnToPicker();
  });

  fixtureTest(
    "keeps the picker usable and marks a saved server unreachable when it goes offline",
    async () => {
      const name = `Offline ${Date.now()}`;
      try {
        await openFixture(name, new URL(fixtureOrigin!).toString(), "[data-testid='fixture-root']");
        await browser.execute(async () => {
          await fetch("/__fixture/offline?enabled=1");
        });
        await returnToPicker();
        await browser.terminateApp(appId());
        await browser.activateApp(appId());
        await useHubWebView();
        await browser.waitUntil(
          async () => {
            for (const label of await $$(".reachability")) {
              if ((await label.getText()) === "Unreachable") return true;
            }
            return false;
          },
          {
            timeout: 15_000,
            timeoutMsg: `Saved server ${name} was not marked Unreachable`,
          },
        );
        await expect($(`[data-testid='hub-add-server']`)).toBeDisplayed();
      } finally {
        await resetFixtureOffline();
      }
    },
  );

  it("persists, edits, reorders, selects, and removes local server entries", async () => {
    await stubHealthChecks();
    const suffix = Date.now();
    const development = `Development ${suffix}`;
    const staging = `Staging ${suffix}`;
    const renamed = `Dev ${suffix}`;
    await addEntry(development, `https://dev-${suffix}.fixture.test`);
    await addEntry(staging, `https://staging-${suffix}.fixture.test`);

    await (await serverCard(development)).$(`[data-testid='hub-server-more']`).click();
    await $(".sheet-field input").setValue(renamed);
    await $("[data-testid='hub-sheet-save']").click();
    await expect((await serverCard(renamed)).$(".server-name")).toHaveText(renamed);

    // Exercise the same hold-and-drag pointer path used by touch reordering.
    await browser.execute(
      async ({ firstName, secondName }) => {
        const cards = Array.from(
          document.querySelectorAll<HTMLElement>("[data-testid='hub-server-card']"),
        );
        const byName = (name: string) =>
          cards.find((card) => card.querySelector(".server-name")?.textContent?.trim() === name);
        const first = byName(firstName)?.querySelector<HTMLElement>(".server-row");
        const second = byName(secondName);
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
        window.dispatchEvent(
          new PointerEvent("pointerup", { bubbles: true, pointerType: "touch" }),
        );
      },
      { firstName: renamed, secondName: staging },
    );
    const reordered = await browser.execute(
      ({ firstName, secondName }) => {
        const names = Array.from(
          document.querySelectorAll("[data-testid='hub-server-card'] .server-name"),
        ).map((node) => node.textContent?.trim());
        return names.indexOf(firstName) > names.indexOf(secondName);
      },
      { firstName: renamed, secondName: staging },
    );
    expect(reordered).toBe(true);

    // Selecting opens the isolated in-app browser after persisting the choice.
    await selectServer(staging);
    await browser.terminateApp(appId());
    await browser.activateApp(appId());
    await useHubWebView();
    await expect((await serverCard(staging)).$(".server-name")).toHaveText(staging);
    await expect(await (await serverCard(staging)).getAttribute("class")).toContain("selected");

    await (await serverCard(renamed)).$(`[data-testid='hub-server-more']`).click();
    await $("[data-testid='hub-sheet-delete']").click();
    await expect((await serverCard(staging)).$(".server-name")).toHaveText(staging);
  });

  biometricTest(
    "keeps the device lock closed after failed biometrics and unlocks after success",
    async () => {
      if (platform === "ios") {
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
      if (platform === "ios") {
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
      if (platform === "ios") {
        await browser.execute("mobile: sendBiometricMatch", { match: true });
      } else {
        await browser.execute("mobile: fingerprint", { fingerprintId: 1 });
      }
      await useHubWebView();
      await $("[data-testid='hub-lock-overlay']").waitForDisplayed({ reverse: true });
    },
  );
});
