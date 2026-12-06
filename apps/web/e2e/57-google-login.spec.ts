import { type Browser, expect, type Page, test } from "@playwright/test";
import { nextGoogleIdentity, setHubMode } from "./hub-control";
import { openSettings, PHONE } from "./helpers";
import { APP_URL } from "./env";

/**
 * Milestone 7: sign-in with Google, end to end against the hub's fake OpenID provider (:4120). The
 * hub is restarted in Google mode for this file (same database) and back in dev mode afterwards.
 * People are prepared in dev mode first: Gustav (may sign in) and Disa (deactivated).
 */

const BASE = APP_URL;

async function prepare(browser: Browser) {
  const context = await browser.newContext({ baseURL: BASE });
  const api = context.request;
  const users = (await (await api.get("/api/auth/dev-users")).json()) as { users: { id: string; name: string }[] };
  const martin = users.users.find((u) => u.name === "Martin")!;
  expect((await api.post("/api/auth/dev-login", { data: { userId: martin.id } })).ok()).toBe(true);
  const add = async (name: string, email: string) => {
    const res = await api.post("/api/admin/users", { data: { name, email } });
    expect(res.status()).toBe(201);
    return ((await res.json()) as { user: { id: string } }).user.id;
  };
  await add("Gustav", "gustav@redaktionen.local");
  const disa = await add("Disa", "disa@redaktionen.local");
  expect((await api.patch(`/api/admin/users/${disa}`, { data: { active: false } })).ok()).toBe(true);
  await context.close();
}

/** Clicks "Logga in med Google" as `email` and accepts the one-time notice once in. */
async function googleSignIn(page: Page, email: string) {
  await nextGoogleIdentity({ sub: `fake-${email}`, email });
  await page.getByTestId("google-sign-in-button").click();
}

async function acceptNotice(page: Page) {
  const notice = page.getByRole("dialog", { name: "Innan du börjar" });
  await notice.getByRole("button", { name: "Jag förstår" }).click({ timeout: 5_000 }).catch(() => undefined);
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ browser }) => {
  await prepare(browser);
  await setHubMode("google");
});

test.afterAll(async () => {
  await setHubMode("dev");
});

test("google: signed out → login page with returnTo → Google → back where you were; Logga ut", async ({ page }) => {
  await page.goto("/automationer");
  await expect(page).toHaveURL(`${BASE}/logga-in?returnTo=%2Fautomationer`);
  const card = page.getByTestId("google-sign-in");
  await expect(card.getByRole("heading", { name: "Redaktionen" })).toBeVisible();
  await expect(card).toContainText("Logga in med ditt jobbkonto");
  // A plain link to the hub's start address, carrying where to come back to.
  await expect(page.getByTestId("google-sign-in-button")).toHaveAttribute("href", "/api/auth/google/start?returnTo=%2Fautomationer");
  await expect(page.getByTestId("dev-user-Martin")).toHaveCount(0);

  await googleSignIn(page, "gustav@redaktionen.local");
  await expect(page).toHaveURL(`${BASE}/automationer`);
  await acceptNotice(page);
  await expect(page.getByTestId("account-menu")).toContainText("Gustav");

  await page.getByTestId("account-menu").click();
  await page.getByRole("menuitem", { name: "Logga ut" }).click();
  await expect(page).toHaveURL(/\/logga-in/);
  await expect(page.getByTestId("google-sign-in-button")).toBeVisible();
});

test("google: an unknown person and a deactivated one get the hub's refusal page, which leads back to login", async ({ page }) => {
  await page.goto("/logga-in");
  await googleSignIn(page, "okand@example.com");
  await expect(page.getByRole("heading", { name: "Du har inte tillgång till Redaktionen" })).toBeVisible();
  await page.getByRole("link", { name: "Till inloggningen" }).click();
  await expect(page).toHaveURL(`${BASE}/logga-in`);
  await expect(page.getByTestId("google-sign-in-button")).toBeVisible();

  await googleSignIn(page, "disa@redaktionen.local");
  await expect(page.getByRole("heading", { name: "Ditt konto är avstängt" })).toBeVisible();
  await page.getByRole("link", { name: "Till inloggningen" }).click();
  await expect(page.getByTestId("google-sign-in-button")).toBeVisible();
});

test("google: the admin sees Google linked, the refusals with reason and e-mail, and the e-mail note", async ({ page }) => {
  await page.goto("/logga-in");
  await googleSignIn(page, "martin@redaktionen.local");
  await expect(page.getByTestId("account-menu")).toContainText("Martin");
  await acceptNotice(page);
  const dialog = await openSettings(page, "people");
  const section = dialog.getByTestId("people-section");
  await expect(section).toContainText("Var och en loggar in med Google på sin e-postadress.");

  const gustav = section.locator('[data-testid="person-row"][data-person-email="gustav@redaktionen.local"]');
  await expect(gustav.getByTestId("person-google")).toHaveText("Google kopplat");
  await expect(gustav.getByTestId("person-facts")).toContainText("Senast inloggad");
  await gustav.getByTestId("person-toggle").click();
  const note = gustav.getByTestId("person-email-note");
  await expect(note).toHaveText("Byter du e-postadress kopplas Google-kontot bort. Nästa gång loggar personen in med Google på den nya adressen.");
  await gustav.getByTestId("person-email").fill("gustav.g@redaktionen.local");
  await expect(note).toHaveClass(/bg-attention-soft/);

  const refused = section.getByTestId("people-event").filter({ hasText: "Inloggning nekades" });
  await expect(refused.filter({ hasText: "okand@example.com" })).toContainText("Orsak: personen finns inte i Redaktionen · okand@example.com");
  await expect(refused.filter({ hasText: "disa@redaktionen.local" })).toContainText("Orsak: kontot är avstängt · disa@redaktionen.local");
});

test("google: the login page and sign-in on a phone", async ({ browser }) => {
  const context = await browser.newContext({ ...PHONE, baseURL: BASE, locale: "sv-SE", timezoneId: "Europe/Stockholm" });
  const page = await context.newPage();
  await page.goto("/");
  await expect(page).toHaveURL(`${BASE}/logga-in`);
  const button = page.getByTestId("google-sign-in-button");
  await expect(button).toBeVisible();
  const box = await button.boundingBox();
  expect(box!.width).toBeGreaterThan(280);
  expect(box!.height).toBeGreaterThanOrEqual(44);
  await googleSignIn(page, "gustav@redaktionen.local");
  await expect(page).toHaveURL(`${BASE}/`);
  await acceptNotice(page);
  await expect(page.getByTestId("chat-title").or(page.getByTestId("pending-list"))).toBeVisible();

  await context.close();
});
