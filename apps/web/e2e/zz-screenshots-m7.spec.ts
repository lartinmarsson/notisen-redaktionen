import { type Browser, expect, type Page, test } from "@playwright/test";
import { signIn } from "./helpers";
import { nextGoogleIdentity, setHubMode } from "./hub-control";
import { APP_URL } from "./env";

/**
 * Not a test: renders the screenshots of milestone 7 (from 140) for design review: the dev picker, the
 * Google login page (also after a session ended), the hub's refusal pages, Inställningar → Personer with
 * avstängda last, a person opened (Google linked, the e-mail note), the deactivate and reactivate
 * dialogs and the events list with refusals. The hub runs in Google mode (fake provider) for most of it.
 * Runs only with SHOTS_DIR=/some/dir pnpm test:e2e zz-screenshots-m7
 */
const dir = process.env.SHOTS_DIR;
test.skip(!dir, "SHOTS_DIR is not set");
test.setTimeout(600_000);

const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 };
const BASE = APP_URL;

const PEOPLE = [
  { name: "Hedda Holm", email: "hedda@redaktionen.local", role: "member" },
  { name: "Tor Lind", email: "tor@redaktionen.local", role: "admin" },
  { name: "Vera Ek", email: "vera@redaktionen.local", role: "member" },
] as const;

async function setUp(page: Page) {
  await signIn(page, "Martin");
  const list = (await (await page.request.get("/api/admin/users")).json()) as { users: { id: string; email: string; active: boolean }[] };
  for (const p of PEOPLE) {
    if (list.users.some((u) => u.email === p.email)) continue;
    const res = await page.request.post("/api/admin/users", { data: p });
    expect(res.status(), await res.text()).toBe(201);
  }
  const all = (await (await page.request.get("/api/admin/users")).json()) as { users: { id: string; email: string; active: boolean }[] };
  const vera = all.users.find((u) => u.email === "vera@redaktionen.local")!;
  if (vera.active) expect((await page.request.patch(`/api/admin/users/${vera.id}`, { data: { active: false } })).status()).toBe(200);
}

function context(browser: Browser, scheme: "light" | "dark", device: "desktop" | "phone") {
  return browser.newContext({
    baseURL: BASE,
    ...(device === "phone" ? PHONE : { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 }),
    colorScheme: scheme,
    locale: "sv-SE",
    timezoneId: "Europe/Stockholm",
  });
}

async function google(page: Page, email: string) {
  await nextGoogleIdentity({ sub: `fake-${email}`, email });
  await page.getByTestId("google-sign-in-button").click();
}

async function shootDev(browser: Browser, scheme: "light" | "dark", device: "desktop" | "phone") {
  const ctx = await context(browser, scheme, device);
  const page = await ctx.newPage();
  try {
    await page.goto("/logga-in");
    await expect(page.getByTestId("dev-user-Martin")).toBeVisible();
    await page.waitForTimeout(250);
    await page.screenshot({ path: `${dir}/140-logga-in-dev-${device}-${scheme}.png` });
  } finally {
    await ctx.close();
  }
}

async function shootGoogle(browser: Browser, scheme: "light" | "dark", device: "desktop" | "phone") {
  const ctx = await context(browser, scheme, device);
  const page = await ctx.newPage();
  const shot = async (n: string, fullPage = false) => {
    await page.waitForTimeout(250);
    await page.screenshot({ path: `${dir}/${n}-${device}-${scheme}.png`, fullPage });
  };
  try {
    await page.goto("/automationer");
    await expect(page.getByTestId("google-sign-in-button")).toBeVisible();
    await shot("141-logga-in-google");

    await google(page, "okand@example.com");
    await expect(page.getByRole("heading", { name: "Du har inte tillgång till Redaktionen" })).toBeVisible();
    await shot("142-nekad-okand-person");
    await page.goto("/logga-in");
    await google(page, "vera@redaktionen.local");
    await expect(page.getByRole("heading", { name: "Ditt konto är avstängt" })).toBeVisible();
    await shot("143-nekad-avstangd");

    await page.goto("/logga-in?returnTo=%2Fautomationer&orsak=session");
    await expect(page.getByTestId("session-ended")).toBeVisible();
    await shot("144-sessionen-slut");

    // Martin in, then Personer.
    await google(page, "martin@redaktionen.local");
    await expect(page).toHaveURL(`${BASE}/automationer`);
    await page.getByRole("dialog", { name: "Innan du börjar" }).getByRole("button", { name: "Jag förstår" }).click({ timeout: 5_000 }).catch(() => undefined);
    await page.goto("/?installningar=personer");
    const section = page.getByTestId("settings-dialog").getByTestId("people-section");
    await expect(section.getByTestId("people-inactive")).toBeVisible();
    await shot("145-personer");

    const hedda = section.locator('[data-testid="person-row"][data-person-email="hedda@redaktionen.local"]');
    await hedda.getByTestId("person-toggle").click();
    await hedda.getByTestId("person-email").fill("hedda.holm@redaktionen.local");
    await hedda.getByTestId("person-editor").scrollIntoViewIfNeeded();
    await shot("146-person-oppen-epost");
    await hedda.getByTestId("person-email").fill("hedda@redaktionen.local");

    await hedda.getByTestId("person-deactivate").click();
    await expect(page.getByTestId("deactivate-dialog")).toBeVisible();
    await shot("147-stang-av-dialog");
    await page.keyboard.press("Escape");

    const vera = section.locator('[data-testid="person-row"][data-person-email="vera@redaktionen.local"]');
    await vera.getByTestId("person-toggle").click();
    await vera.getByTestId("person-reactivate").click();
    await expect(page.getByTestId("reactivate-dialog")).toBeVisible();
    await shot("148-ateraktivera-dialog");
    await page.keyboard.press("Escape");
    await vera.getByTestId("person-toggle").click();

    await section.getByTestId("people-add").click();
    await section.getByTestId("people-add-form").scrollIntoViewIfNeeded();
    await shot("149-lagg-till-person");

    await section.getByTestId("people-events").scrollIntoViewIfNeeded();
    await expect(section.getByTestId("people-event").filter({ hasText: "Inloggning nekades" }).first()).toBeVisible();
    await shot("150-personer-handelser");
  } finally {
    await ctx.close();
  }
}

test("screenshots: milestone 7", async ({ page, browser }) => {
  await setUp(page);
  for (const scheme of ["light", "dark"] as const) {
    for (const device of ["desktop", "phone"] as const) await shootDev(browser, scheme, device);
  }
  await setHubMode("google");
  try {
    // Hedda signs in once, so her account shows Google linked (and the e-mail note warns).
    const ctx = await browser.newContext({ baseURL: BASE });
    const p = await ctx.newPage();
    await p.goto("/logga-in");
    await google(p, "hedda@redaktionen.local");
    await expect(p.getByTestId("account-menu")).toBeVisible();
    await ctx.close();
    for (const scheme of ["light", "dark"] as const) {
      for (const device of ["desktop", "phone"] as const) await shootGoogle(browser, scheme, device);
    }
  } finally {
    await setHubMode("dev");
  }
});
