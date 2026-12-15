import { expect, test } from "@playwright/test";
import { openSettings, signIn } from "./helpers";

test("the iPhone receives its own cookie after browser approval and opens the signed-in workspace", async ({ browser, page, baseURL }) => {
  await signIn(page, "Martin");
  const ios = await browser.newContext({ baseURL, viewport: { width: 320, height: 640 } });
  try {
    const phone = await ios.newPage();
    const urls: string[] = [];
    phone.on("request", (req) => urls.push(req.url()));
    await phone.goto("/iphone");
    const start = phone.getByRole("button", { name: "Hämta engångskod" });
    await expect(start).toBeVisible();
    expect(urls.some((url) => url.endsWith("/api/auth/device/start"))).toBe(false);
    const ticket = phone.waitForResponse("**/api/auth/device/start");
    await start.click();
    const response = await ticket;
    expect(response.request().postDataJSON()).toEqual({ client: "ios" });
    const { code, deviceSecret } = await response.json();
    await expect(phone.getByTestId("iphone-code")).toHaveText(code);
    await expect(phone.getByRole("link", { name: "Öppna webbläsaren" })).toHaveAttribute("href", "/koppla-app");
    expect(await phone.content()).not.toContain(deviceSecret);
    expect(await phone.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    expect((await ios.request.get("/api/auth/me")).status()).toBe(401);
    // The native navigation delegate opens this fixed link in the separate system browser.
    await page.goto("/koppla-app");
    await page.getByLabel("Kod från datorappen eller iPhone").fill(code);
    await page.getByRole("button", { name: "Kontrollera kod" }).click();
    await expect(page.getByText("Stringer för iPhone")).toBeVisible();
    await page.getByRole("button", { name: "Godkänn" }).click();
    await expect(page.getByText("Kopplingen är godkänd")).toBeVisible();
    await phone.bringToFront();
    await expect(phone).toHaveURL(/\/(?:bot\/[^/?]+)?$/, { timeout: 15000 });
    expect((await ios.request.get("/api/auth/me")).ok()).toBe(true);
    await phone.goto("/iphone");
    await expect(phone).toHaveURL(/\/(?:bot\/[^/?]+)?$/);
    expect(urls.filter((url) => url.endsWith("/api/auth/device/start"))).toHaveLength(1);
    expect(urls.some((url) => url.includes(code) || url.includes(deviceSecret))).toBe(false);
    await page.goto("/");
    const dialog = await openSettings(page, "general");
    const device = dialog.getByTestId("linked-computer").filter({ hasText: "Stringer för iPhone" }).first();
    await device.getByRole("button", { name: "Logga ut", exact: true }).click();
    await device.getByRole("button", { name: "Logga ut telefonen" }).click();
    await expect.poll(async () => (await ios.request.get("/api/auth/me")).status()).toBe(401);
    expect((await page.request.get("/api/auth/me")).ok()).toBe(true);
  } finally {
    await ios.close();
  }
});

test("the iPhone can cancel, wait while hidden and replace an expired code", async ({ page }) => {
  let polls = 0;
  await page.route("**/api/auth/device/poll", (route) => {
    polls++;
    return route.fulfill({ status: 410, json: {} });
  });
  await page.goto("/iphone");
  await page.getByRole("button", { name: "Hämta engångskod" }).click();
  const code = page.getByTestId("iphone-code");
  await expect(code).toBeVisible();
  const cancel = page.waitForResponse("**/api/auth/device/cancel");
  await page.getByRole("button", { name: "Avbryt" }).click();
  expect((await cancel).ok()).toBe(true);
  await expect(code).toHaveCount(0);
  await page.getByRole("button", { name: "Hämta engångskod" }).click();
  await expect(code).toBeVisible();
  const hide = (hidden: boolean) => page.evaluate((value) => {
    Object.defineProperty(document, "hidden", { configurable: true, value });
    document.dispatchEvent(new Event("visibilitychange"));
  }, hidden);
  await hide(true);
  await page.waitForTimeout(3200);
  expect(polls).toBe(0);
  await hide(false);
  const retry = page.getByRole("button", { name: "Hämta ny kod" });
  await expect(retry).toBeVisible({ timeout: 2000 });
  expect(polls).toBe(1);
  await retry.click();
  await expect(code).toBeVisible();
  await page.getByRole("button", { name: "Avbryt" }).click();
});
