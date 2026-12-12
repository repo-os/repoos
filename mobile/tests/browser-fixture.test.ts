import { test, expect } from "@playwright/test";

test.use({ ignoreHTTPSErrors: true });
test("fixture health and deterministic session persist across reload", async ({
  page,
  request,
}) => {
  expect(await (await request.get("https://localhost:9443/api/health")).json()).toEqual({
    ok: true,
  });
  await page.goto("https://localhost:9443/");
  await expect(page.locator("#session")).toHaveText("Signed out");
  await page.locator("#login").click();
  await expect(page.locator("#session")).toHaveText("Signed in");
  await page.reload();
  await expect(page.locator("#session")).toHaveText("Signed in");
});

test("separate fixture hosts keep browser sessions and storage isolated", async ({ page }) => {
  await page.goto("https://localhost:9443/");
  await page.locator("#login").click();
  await expect(page.locator("#session")).toHaveText("Signed in");
  await page.evaluate(() => localStorage.setItem("fixture-marker", "first"));
  await page.goto("https://127.0.0.1:9443/");
  await expect(page.locator("#session")).toHaveText("Signed out");
  expect(await page.evaluate(() => localStorage.getItem("fixture-marker"))).toBeNull();
});
