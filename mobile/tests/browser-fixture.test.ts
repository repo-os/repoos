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
  await expect(page.getByTestId("fixture-session")).toHaveText("Signed out");
  await page.getByTestId("fixture-login").click();
  await expect(page.getByTestId("fixture-session")).toHaveText("Signed in");
  await page.reload();
  await expect(page.getByTestId("fixture-session")).toHaveText("Signed in");
});

test("separate fixture hosts keep browser sessions and storage isolated", async ({ page }) => {
  await page.goto("https://localhost:9443/");
  await page.getByTestId("fixture-login").click();
  await expect(page.getByTestId("fixture-session")).toHaveText("Signed in");
  await page.evaluate(() => localStorage.setItem("fixture-marker", "first"));
  await page.goto("https://127.0.0.1:9443/");
  await expect(page.getByTestId("fixture-session")).toHaveText("Signed out");
  expect(await page.evaluate(() => localStorage.getItem("fixture-marker"))).toBeNull();
});

test("fixture supports meaningful history and return-to-Hub navigation", async ({ page }) => {
  await page.goto("https://localhost:9443/app");
  await page.getByTestId("fixture-open-task").click();
  await expect(page.getByTestId("fixture-task-detail")).toBeVisible();
  await page.goBack();
  await expect(page.getByTestId("fixture-root")).toBeVisible();
});

test("hostile fixture origin cannot see a native bridge", async ({ page }) => {
  await page.goto("https://127.0.0.1:9443/hostile");
  await expect(page.getByTestId("bridge-status")).toHaveText("bridge-unavailable");
  await page.getByTestId("bridge-attack").click();
  expect(
    await page.evaluate(async () => (await (await fetch("/api/bridge-attempts")).json()).attempts),
  ).toBe(0);
});
