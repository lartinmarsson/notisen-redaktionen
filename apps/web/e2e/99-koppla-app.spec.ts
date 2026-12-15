import { expect, test } from "@playwright/test";
import { openSettings, signIn } from "./helpers";

const shots = process.env.SHOTS_DIR;

test("pair a separate app over the web proxy and remove its access from the browser", async ({ page, playwright, baseURL }) => {
  const desktop = await playwright.request.newContext({ baseURL });
  try {
    const start = await desktop.post("/api/auth/device/start", { data: { client: "windows" } });
    expect(start.ok()).toBe(true);
    const { code, deviceSecret } = await start.json();
    await page.goto("/koppla-app");
    await expect(page.getByTestId("dev-user-Martin")).toBeVisible();
    await page.getByTestId("dev-user-Martin").click();
    await expect(page).toHaveURL(/\/koppla-app$/);
    const input = page.getByLabel("Kod från datorappen");
    await expect(input).toHaveValue("");
    await page.emulateMedia({ colorScheme: "dark" });
    if (shots) await page.screenshot({ path: `${shots}/koppla-kod.png` });
    await input.fill(code.replace("-", "").toLowerCase());
    await expect(input).toHaveValue(code);
    await page.getByRole("button", { name: "Kontrollera kod" }).click();
    await expect(page.getByText("Stringer för Windows")).toBeVisible();
    expect((await desktop.get("/api/auth/me")).status()).toBe(401);
    if (shots) await page.screenshot({ path: `${shots}/koppla-bekrafta.png` });
    await page.getByRole("button", { name: "Godkänn" }).click();
    await expect(page.getByText("Kopplingen är godkänd")).toBeVisible();
    const poll = await desktop.post("/api/auth/device/poll", { data: { deviceSecret } });
    expect(await poll.json()).toEqual({ status: "approved" });
    const me = await desktop.get("/api/auth/me");
    expect((await me.json()).user.name).toBe("Martin");
    expect((await desktop.post("/api/auth/device/poll", { data: { deviceSecret } })).status()).toBe(410);
    await page.getByRole("link", { name: "Öppna Stringer" }).click();
    const notice = page.getByRole("dialog", { name: "Innan du börjar" });
    await notice.getByRole("button", { name: "Jag förstår" }).click();
    await expect(notice).toBeHidden();
    const dialog = await openSettings(page, "general");
    const windows = dialog.getByTestId("linked-computer").filter({ hasText: "Stringer för Windows" });
    const device = windows.first();
    await expect(device).toBeVisible();
    const before = await windows.count();
    if (shots) await dialog.screenshot({ path: `${shots}/kopplade-datorer.png` });
    await device.getByRole("button", { name: "Logga ut", exact: true }).click();
    await device.getByRole("button", { name: "Logga ut datorn" }).click();
    await expect(windows).toHaveCount(before - 1);
    expect((await desktop.get("/api/auth/me")).status()).toBe(401);
    expect((await page.request.get("/api/auth/me")).ok()).toBe(true);
  } finally {
    await desktop.dispose();
  }
});

test("mobile review ignores link data and does not approve denied requests", async ({ page, playwright, baseURL }) => {
  await signIn(page, "Fredrik");
  const desktop = await playwright.request.newContext({ baseURL });
  try {
    const response = await desktop.post("/api/auth/device/start", { data: { client: "macos" } });
    const { code, deviceSecret } = await response.json();
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto("/koppla-app?code=" + code);
    const input = page.getByLabel("Kod från datorappen");
    await expect(input).toHaveValue("");
    await input.fill(code);
    await page.getByRole("button", { name: "Kontrollera kod" }).click();
    await expect(page.getByText("Stringer för Mac")).toBeVisible();
    await expect(page.getByRole("button", { name: "Neka" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    if (shots) await page.screenshot({ path: `${shots}/koppla-mobil.png` });
    await page.getByRole("button", { name: "Neka" }).click();
    expect((await desktop.post("/api/auth/device/poll", { data: { deviceSecret } })).status()).toBe(410);
  } finally {
    await desktop.dispose();
  }
});
