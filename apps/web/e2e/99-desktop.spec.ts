import { expect, test, type Page } from "@playwright/test";
import { openSettings, signIn } from "./helpers";

const shots = process.env.SHOTS_DIR;
const url = "https://github.com/lartinmarsson/notisen-redaktionen/releases/download/desktop-v0.1.0/Stringer-0.1.0-";
const files = [
  { platform: "windows", url: url + "win-x64.exe", size: 109_400_000, sha256: "1".repeat(64) },
  { platform: "mac-arm64", url: url + "mac-arm64.dmg", size: 113_200_000, sha256: "2".repeat(64) },
  { platform: "mac-x64", url: url + "mac-x64.dmg", size: 116_000_000, sha256: "3".repeat(64) },
];
const release = { version: "0.1.0", preview: true, files };
const download = (page: Page) => page.getByRole("link", { name: /Ladda ner till desktop/ });
const web = (page: Page) => page.getByRole("link", { name: "Fortsätt i webbläsaren" });

test.use({ serviceWorkers: "block" });
test.beforeEach(async ({ context, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  await context.route("**/*", (route) =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await context.route("**/desktop/version", (route) => route.fulfill({ json: release }));
});

async function googleLogin(page: Page) {
  await page.route("**/api/auth/config", (route) =>
    route.fulfill({ json: { authMode: "google", loginUrl: "/api/auth/google/start" } }));
  await page.route("**/api/auth/me", (route) =>
    route.fulfill({ status: 401, json: { error: { code: "unauthenticated", message: "Logga in." } } }));
}

test("desktop: check availability only on demand and resume the original Google sign-in", async ({ page }) => {
  await googleLogin(page);
  let requests = 0;
  let releaseRequest!: () => void;
  const paused = new Promise<void>((resolve) => { releaseRequest = resolve; });
  await page.route("**/desktop/version", async (route) => {
    requests++;
    await paused;
    await route.fulfill({ json: release });
  });
  const query = "?returnTo=%2Fautomationer%3Ftest%3D1%26vy%3D2";
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/logga-in" + query);
  const google = page.getByRole("link", { name: "Logga in med Google" });
  await expect(google).toHaveAttribute("href", "/api/auth/google/start" + query);
  await expect(download(page)).toHaveAttribute("href", "/desktop" + query);
  if (shots) await page.screenshot({ path: shots + "/desktop-login.png" });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(download(page)).toBeInViewport({ ratio: 1 });
  if (shots) await page.screenshot({ path: shots + "/desktop-login-mobil.png" });
  expect(requests).toBe(0);
  await download(page).click();
  try {
    await expect(page.getByRole("status")).toContainText("Hämtar nedladdningar");
    await expect(web(page)).toHaveAttribute("href", "/logga-in" + query);
    await expect(page.getByRole("list")).toHaveCount(0);
    await expect.poll(() => requests).toBe(1);
  } finally {
    releaseRequest();
  }
  await expect(page.getByRole("listitem")).toHaveCount(3);
  await web(page).click();
  await expect(google).toHaveAttribute("href", "/api/auth/google/start" + query);
  await page.goto("/logga-in?returnTo=%2Fkoppla-app");
  await expect(google).toHaveAttribute("href", "/api/auth/google/start?returnTo=%2Fkoppla-app");
  await expect(download(page)).toHaveCount(0);
  expect(requests).toBe(1);
});

test("desktop: published files, warning and keyboard-accessible Mac help on wide and narrow screens", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await page.goto("/desktop");
  await expect(page.getByRole("heading", { name: "Ladda ner till desktop" })).toBeVisible();
  await expect(page.getByText("Testversion 0.1.0")).toBeVisible();
  await expect(page.getByText(/saknar verifierad utgivarsignatur/)).toBeVisible();
  const names = ["Windows", "Mac med Apple-chip", "Mac med Intel"];
  for (const [index, file] of files.entries()) {
    const link = page.getByRole("link", { name: "Ladda ner för " + names[index] });
    await expect(link).toHaveAttribute("href", file.url);
    await expect(link).toHaveAttribute("rel", "noreferrer");
    await expect(link).toHaveAccessibleDescription(/blockerar appen/);
    await expect(link).toContainText("MB");
    expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  }
  await expect(web(page)).toHaveAttribute("href", "/logga-in");
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  for (const [width, height] of [[1440, 900], [1280, 720], [390, 844], [320, 580], [844, 390]] as const) {
    await page.setViewportSize({ width, height });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    if (height >= 720) await expect(web(page)).toBeInViewport({ ratio: 1 });
    if (shots && (width === 1440 || width === 390)) {
      await page.screenshot({ path: shots + "/desktop-" + width + ".png", fullPage: true });
    }
  }
  await page.setViewportSize({ width: 320, height: 580 });
  await page.emulateMedia({ colorScheme: "light" });
  await page.getByText("Vilken Mac har jag?").press("Enter");
  await expect(page.getByText("Om den här datorn")).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(web(page)).toBeFocused();
  await web(page).click({ trial: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test("desktop: unavailable, empty and partial editions keep the browser option", async ({ page }) => {
  let requests = 0;
  await page.route("**/desktop/version", (route) => {
    requests++;
    if (requests === 1) return route.fulfill({ status: 503 });
    return route.fulfill({ json: { ...release, files: requests === 2 ? [] : files.slice(0, 1) } });
  });
  await page.goto("/desktop?returnTo=%2F%2Fexample.invalid");
  await expect(page.getByRole("main").getByRole("alert")).toContainText("Kunde inte hämta");
  await expect(web(page)).toHaveAttribute("href", "/logga-in");
  await expect(page.getByRole("list")).toHaveCount(0);
  const retry = page.getByRole("button", { name: "Försök igen" });
  await retry.click();
  await expect(page.getByRole("status")).toContainText("inte klar än");
  await expect(page.getByRole("list")).toHaveCount(0);
  await retry.click();
  await expect(page.getByRole("listitem")).toHaveCount(1);
  await expect(page.getByRole("link", { name: /för Windows/ })).toBeVisible();
  await expect(page.getByText("Vilken Mac har jag?")).toHaveCount(0);
  await expect(web(page)).toBeVisible();
});

test("desktop: download from linked computers without leaving the active workspace", async ({ page }) => {
  await signIn(page, "Martin");
  const dialog = await openSettings(page, "general");
  await expect(dialog.getByRole("link", { name: "Koppla dator" })).toBeVisible();
  const [desktop] = await Promise.all([page.waitForEvent("popup"), download(page).click()]);
  await expect(desktop.getByRole("listitem")).toHaveCount(3);
  await expect(dialog).toBeVisible();
  await web(desktop).click();
  await expect(desktop.getByRole("region", { name: "Kopplade datorer" })).toBeVisible();
  await desktop.close();
  await expect(dialog).toBeVisible();
});
