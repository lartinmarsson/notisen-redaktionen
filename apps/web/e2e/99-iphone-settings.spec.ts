import { expect, test, type Page } from "@playwright/test";
import { PHONE, signIn } from "./helpers";

const manifest = "exps://stringer.notisenmedia.se/iphone-preview/manifest";
const qr = "/iphone-preview/qr.svg";
const shots = process.env.SHOTS_DIR;
const iPhone = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148";

async function openAppMenu(page: Page) {
  await page.getByTestId("account-menu").click();
  await page.getByRole("menuitem", { name: "Inställningar" }).click();
  await page.getByTestId("settings-nav-app").click();
}

function trackPairing(page: Page) {
  const starts: string[] = [];
  page.on("request", (req) => {
    if (req.url().endsWith("/api/auth/device/start")) starts.push(req.url());
  });
  return starts;
}

async function preview(page: Page) {
  const dialog = page.getByTestId("settings-dialog");
  await expect(dialog.getByTestId("settings-nav-app")).toHaveAttribute("aria-current", "page");
  const section = dialog.getByRole("region", { name: "Stringer för iPhone" });
  await expect(section).toBeVisible();
  await expect(section.getByRole("heading", { name: /Pushnotiser från hemskärmen/ })).toBeVisible();
  await expect(section.getByText("Testa på den här enheten")).toBeVisible();
  expect(await section.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  return section;
}

async function expectQr(page: Page) {
  const section = await preview(page);
  const image = section.getByRole("img", { name: "QR-kod för att öppna Stringer i Expo Go" });
  await expect(image).toHaveAttribute("src", qr);
  await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  await expect(section.getByRole("link", { name: "Öppna i Expo Go" })).toHaveCount(0);
  await expect(section.getByRole("link", { name: /Installera Expo Go/ })).toHaveAttribute("href", /^https:\/\/apps\.apple\.com\/.*\/id982107779$/);
  return section;
}

test("App in settings offers a public QR and a copyable, credential-free Expo link", async ({ page }) => {
  const starts = trackPairing(page);
  // Keep the system clipboard untouched. Exercise both success and denied clipboard access.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (value: string) => {
          if (sessionStorage.getItem("test-copy")) throw new Error("Denied");
          sessionStorage.setItem("test-copy", value);
        },
      },
    });
  });
  await signIn(page, "Martin");
  await openAppMenu(page);
  const section = await expectQr(page);
  await expect(page.getByRole("link", { name: "Koppla dator eller iPhone" })).toHaveAttribute("href", "/koppla-app");
  if (shots) await page.getByTestId("settings-dialog").screenshot({ path: shots + "/iphone-app-web.png" });
  await section.getByRole("button", { name: "Kopiera länken" }).click();
  await expect(section.getByText("Länken kopierad")).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem("test-copy"))).toBe(manifest);

  await page.route("**" + qr, (route) => route.fulfill({ status: 404, body: "" }));
  await page.goto("/?installningar=app");
  await expect(section.getByText(/QR-koden kunde inte visas/)).toBeVisible();
  await section.getByRole("button", { name: "Kopiera länken" }).click();
  await expect(section.locator("code")).toHaveText(manifest);
  expect(starts).toHaveLength(0);
});

test("a paired desktop can find the iPhone QR without starting a second device login", async ({ browser, page, baseURL }) => {
  const desktop = await browser.newContext({ baseURL });
  try {
    await signIn(page, "Martin");
    const start = await desktop.request.post("/api/auth/device/start", { data: { client: "windows" } });
    expect(start.ok()).toBe(true);
    const { code, deviceSecret } = await start.json();
    await page.goto("/koppla-app");
    await page.getByLabel("Kod från datorappen").fill(code);
    await page.getByRole("button", { name: "Kontrollera kod" }).click();
    await expect(page.getByText("Stringer för Windows")).toBeVisible();
    await page.getByRole("button", { name: "Godkänn" }).click();
    await expect(page.getByText("Kopplingen är godkänd")).toBeVisible();
    const poll = await desktop.request.post("/api/auth/device/poll", { data: { deviceSecret } });
    expect(await poll.json()).toEqual({ status: "approved" });
    const win = await desktop.newPage();
    await win.addInitScript(() => {
      window.stringerUpdates = {
        watch(fn) {
          fn({ installed: "0.1.3", signed: false, phase: "idle" });
          return () => {};
        },
        check: () => {},
        apply: async () => false,
      };
    });
    const starts = trackPairing(win);
    await win.goto("/");
    await win.getByRole("button", { name: "Jag förstår" }).click();
    await openAppMenu(win);
    await expectQr(win);
    await expect(win.getByText("Den här datorn")).toBeVisible();
    await expect(win.getByRole("link", { name: "Koppla dator eller iPhone" })).toHaveCount(0);
    if (shots) await win.getByTestId("settings-dialog").screenshot({ path: shots + "/iphone-app-desktop.png" });
    expect(starts).toHaveLength(0);
  } finally {
    await desktop.request.post("/api/auth/logout");
    await desktop.close();
  }
});

test.describe("iPhone browser", () => {
  test.use({ ...PHONE, userAgent: iPhone, viewport: { width: 320, height: 640 } });

  test("the App settings link opens a usable Expo launch link on the same phone", async ({ page }) => {
    const starts = trackPairing(page);
    await signIn(page, "Martin");
    await page.goto("/?installningar=app");
    const section = await preview(page);
    await expect(section.getByText("Dela → Lägg till på hemskärmen")).toBeVisible();
    await expect(section.getByText("stringer.notisenmedia.se")).toBeVisible();
    if (shots) await page.screenshot({ path: shots + "/iphone-app-phone.png" });
    const link = section.getByRole("link", { name: "Öppna i Expo Go" });
    await expect(link).toBeHidden();
    await section.getByText("· Testversion utan pushnotiser").click();
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute("href", manifest);
    await expect(section.getByRole("img")).toHaveCount(0);
    await expect(section.getByRole("button", { name: "Kopiera länken" })).toHaveCount(0);
    expect(starts).toHaveLength(0);
    if (shots) await page.screenshot({ path: shots + "/iphone-app-preview.png" });
  });

  test("the home screen app can go straight to notification settings", async ({ page }) => {
    await page.addInitScript(() => Object.defineProperty(navigator, "standalone", { value: true }));
    await signIn(page, "Martin");
    await page.goto("/?installningar=app");
    const section = await preview(page);
    await expect(section.getByText("Dela → Lägg till på hemskärmen")).toHaveCount(0);
    await section.getByRole("button", { name: "Öppna Notiser och brief" }).click();
    await expect(page.getByTestId("settings-nav-notifications")).toHaveAttribute("aria-current", "page");
    await expect(page.getByTestId("push-settings")).toBeVisible();
  });
});

test.describe("Stringer iOS", () => {
  test.use({ ...PHONE, userAgent: iPhone + " Stringer-iOS/0.1.0" });

  test("the app itself never offers to launch Expo recursively", async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", { value: {
        writeText: async (value: string) => {
          if (sessionStorage.getItem("test-copy")) throw new Error("Denied");
          sessionStorage.setItem("test-copy", value);
        },
      } });
    });
    await signIn(page, "Martin");
    await page.goto("/?installningar=app");
    const section = await preview(page);
    await expect(section.getByText(/Du använder redan Stringer för iPhone/)).toBeVisible();
    await expect(section.getByText(/Expo Go saknar pushnotiser/)).toBeVisible();
    await expect(section.getByText("https://stringer.notisenmedia.se", { exact: true })).toBeVisible();
    await expect(section.getByRole("link")).toHaveCount(0);
    await expect(section.getByRole("img")).toHaveCount(0);
    if (shots) await page.screenshot({ path: shots + "/iphone-app-expo.png" });
    await section.getByRole("button", { name: "Kopiera adressen" }).click();
    await expect(section.getByText("Adressen kopierad")).toBeVisible();
    expect(await page.evaluate(() => sessionStorage.getItem("test-copy"))).toBe("https://stringer.notisenmedia.se");
    await section.getByRole("button", { name: "Adressen kopierad" }).click();
    await expect(section.getByText(/Håll fingret på adressen/)).toBeVisible();
  });
});
