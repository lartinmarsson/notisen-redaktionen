import { expect, test, type Page } from "@playwright/test";

// The layout can be tested without switching the hub's sign-in mode or contacting any identity provider.
test.use({ serviceWorkers: "block" });
test.beforeEach(async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/api/auth/config") {
      return route.fulfill({ json: { authMode: "google", loginUrl: "/api/auth/google/start" } });
    }
    if (url.pathname === "/api/auth/me") {
      return route.fulfill({ status: 401, json: { error: { code: "unauthenticated", message: "Logga in." } } });
    }
    if (url.pathname.startsWith("/api/")) return route.abort();
    return route.continue();
  });
});

async function checkLayout(page: Page, width: number, height: number) {
  await page.setViewportSize({ width, height });
  const scene = page.getByTestId("sign-in-flow");
  const card = page.getByTestId("google-sign-in");
  const button = card.getByRole("link", { name: "Logga in med Google" });
  await expect(scene).toBeVisible();
  await expect(card.getByRole("heading", { name: "Stringer" })).toBeVisible();
  await expect(button).toHaveAttribute("href", "/api/auth/google/start?returnTo=%2Fautomationer");
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const bg = await scene.boundingBox();
  const box = await card.boundingBox();
  expect(bg).toEqual({ x: 0, y: 0, width, height });
  expect(Math.abs(box!.x + box!.width / 2 - width / 2)).toBeLessThanOrEqual(1);
  expect(Math.abs(box!.y + box!.height / 2 - height / 2)).toBeLessThanOrEqual(1);
  await expect(card).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await button.click({ trial: true });
}

test("login: the network fills the screen around a centered and clickable card", async ({ page }) => {
  await page.goto("/logga-in?returnTo=%2Fautomationer");
  for (const colorScheme of ["dark", "light"] as const) {
    await page.emulateMedia({ colorScheme });
    for (const [w, h] of [[1636, 1024], [1280, 720], [768, 1024], [390, 844], [320, 580], [844, 390]] as const) {
      await test.step(`${w}×${h}, ${colorScheme}`, () => checkLayout(page, w, h));
    }
  }
});

test("login: an expired session leaves the access guidance and sign-in link usable", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 580 });
  await page.goto("/logga-in?orsak=session&returnTo=%2F%2Fexample.invalid%2F");
  await expect(page.getByTestId("session-ended")).toContainText("Din session har avslutats");
  await expect(page.getByText(/Saknar du tillgång/)).toBeVisible();
  const link = page.getByTestId("google-sign-in-button");
  await expect(link).toHaveAttribute("href", "/api/auth/google/start?returnTo=%2F");
  await link.click({ trial: true });
});
