import { expect, type Page, test } from "@playwright/test";
import { browserCard, enableBrowser, openInBrowser, readPage, settled } from "./browser-helpers";
import { apiBot } from "./collab-helpers";
import { FakeSite, SITE, SITE_DOMAIN } from "./fake-site";
import { lastBotMessage, newSignedInPage, openBot, openSettings, send, signIn } from "./helpers";

/**
 * Valv (A-01–A-05): a login with a write-only password, which bots may use it and whether each
 * use asks; the bot fills it without ever seeing it; every use in the log; the password appears
 * nowhere; another person sees none of it.
 */
const site = new FakeSite();
test.beforeAll(async () => site.start());
test.afterAll(async () => site.stop());

const SECRET = "Valv-hemlis-7731";

/** Every response body the page reads from the app, to look for the password in. */
function recordBodies(page: Page): string[] {
  const bodies: string[] = [];
  page.on("response", (res) => {
    if (!res.url().includes("/api/")) return;
    void res
      .text()
      .then((t) => bodies.push(t))
      .catch(() => undefined);
  });
  return bodies;
}

test("vault: add a login, give a bot access, fill with and without asking, the usage log, and the password nowhere", async ({ page }) => {
  const bodies = recordBodies(page);
  await signIn(page, "Martin");
  const bot = await apiBot(page.request, "Valvbot");
  await enableBrowser(page.request, bot.id);
  await openBot(page, bot.name);

  // Valv in the settings: the provider, plainly a development vault.
  let vault = await openSettings(page, "vault");
  await expect(vault.getByTestId("vault-provider-label")).not.toBeEmpty();
  await expect(vault.getByTestId("vault-dev-notice")).toContainText("Utvecklingsvalvet");

  await vault.getByTestId("vault-add").click();
  let form = page.getByTestId("vault-login-form");
  await form.getByTestId("vault-title").fill("Testsajten");
  await form.getByTestId("vault-site").fill(SITE_DOMAIN);
  await form.getByTestId("vault-username").fill("anna");
  await expect(form.getByTestId("vault-password")).toHaveAttribute("type", "password");
  await form.getByTestId("vault-password").fill(SECRET);
  await form.getByTestId("vault-save").click();
  await expect(form).toBeHidden();

  const row = vault.getByTestId("vault-login").filter({ hasText: "Testsajten" });
  await expect(row.getByTestId("vault-login-site")).toHaveText(SITE_DOMAIN);
  await expect(row.getByTestId("vault-login-username")).toHaveText("anna");
  await expect(row.getByTestId("vault-login-access-summary")).toHaveText("Ingen bot");

  // Edit: the password field is empty, never prefilled; leaving it empty keeps the password.
  await row.getByTestId("row-menu").click();
  await page.getByTestId("row-menu-edit").click();
  form = page.getByTestId("vault-login-form");
  await expect(form.getByTestId("vault-password")).toHaveValue("");
  await expect(form.getByTestId("vault-title")).toHaveValue("Testsajten");
  await form.getByTestId("vault-title").fill("Testsajten (prov)");
  await form.getByTestId("vault-save").click();
  await expect(form).toBeHidden();
  await expect(row.getByTestId("vault-login-title")).toHaveText("Testsajten (prov)");

  // Access: the bot may use it; asking every time is on by default.
  await row.getByTestId("vault-login-toggle").click();
  const access = row.locator(`[data-testid="vault-access"][data-bot-id="${bot.id}"]`);
  await access.getByRole("switch", { name: `${bot.name} får använda den` }).click();
  const ask = access.getByRole("switch", { name: `Fråga varje gång ${bot.name} vill använda den` });
  await expect(ask).toHaveAttribute("aria-checked", "true");
  await expect(row.getByTestId("vault-login-access-summary")).toHaveText("1 bot");
  await expect(row.getByTestId("vault-usage-empty")).toBeVisible();
  await page.keyboard.press("Escape");

  // Fill with asking: the card names the login and the user, never the password; no Tillåt alltid.
  await openInBrowser(page, `${SITE}/logga-in`);
  await send(page, "fyll i inloggningen");
  const card = browserCard(page);
  await expect(card.getByTestId("browser-approval")).toHaveAttribute("data-action", "fill_login");
  await expect(card.getByTestId("browser-login")).toContainText("Testsajten (prov)");
  await expect(card.getByTestId("browser-login")).toContainText("anna");
  await expect(card.getByTestId("browser-password-note")).toContainText(`${bot.name} ser aldrig lösenordet`);
  await expect(card.getByTestId("approval-allow-always")).toHaveCount(0);
  await card.getByRole("button", { name: "Tillåt en gång" }).click();
  await expect(card).toHaveAttribute("data-status", "allowed_once");
  await settled(page);

  // Submit the form (a click asks; allow once) and the site got the password.
  const ref = await readPage(page);
  await send(page, `klicka på ${ref("button", "Logga in")}`);
  await browserCard(page).getByRole("button", { name: "Tillåt en gång" }).click();
  await settled(page);
  await expect.poll(() => site.posted.find((p) => p.path === "/logga-in" && p.fields.anvandare === "anna")?.fields.losenord).toBe(SECRET);

  // Without asking: turn Fråga varje gång off; the next fill needs no card.
  vault = await openSettings(page, "vault");
  const row2 = vault.getByTestId("vault-login").filter({ hasText: "Testsajten (prov)" });
  await row2.getByTestId("vault-login-toggle").click();
  await row2.locator(`[data-testid="vault-access"][data-bot-id="${bot.id}"]`).getByRole("switch", { name: `Fråga varje gång ${bot.name} vill använda den` }).click();
  await expect(row2.locator(`[data-testid="vault-access"][data-bot-id="${bot.id}"]`).getByRole("switch", { name: /Fråga varje gång/ })).toHaveAttribute(
    "aria-checked",
    "false",
  );
  await page.keyboard.press("Escape");
  await openInBrowser(page, `${SITE}/logga-in`);
  const cards = await page.getByTestId("approval-card").count();
  await send(page, "fyll i inloggningen");
  await settled(page);
  await expect(page.getByTestId("approval-card")).toHaveCount(cards);
  await expect(lastBotMessage(page)).not.toContainText(SECRET);

  // The usage log: both fills, with the bot and the site.
  vault = await openSettings(page, "vault");
  const row3 = vault.getByTestId("vault-login").filter({ hasText: "Testsajten (prov)" });
  await row3.getByTestId("vault-login-toggle").click();
  const used = row3.locator('[data-testid="vault-usage-row"][data-outcome="filled"]');
  await expect(used).toHaveCount(2);
  await expect(used.first()).toContainText(bot.name);
  await expect(used.first()).toContainText("localhost");

  // The password appears nowhere: not on any screen, not in anything the app read.
  await expect(page.locator("body")).not.toContainText(SECRET);
  await page.keyboard.press("Escape");
  await expect(page.locator("body")).not.toContainText(SECRET);
  expect(bodies.some((b) => b.includes(SECRET))).toBe(false);
  const log = await page.request.get("/api/vault");
  expect(await log.text()).not.toContain(SECRET);

  // Delete it.
  vault = await openSettings(page, "vault");
  const row4 = vault.getByTestId("vault-login").filter({ hasText: "Testsajten (prov)" });
  await row4.getByTestId("row-menu").click();
  await page.getByTestId("row-menu-delete").click();
  await page.getByTestId("confirm-action").click();
  await expect(vault.getByTestId("vault-login").filter({ hasText: "Testsajten (prov)" })).toHaveCount(0);
});

test("another person sees nothing of Martin's browser, vault or login requests", async ({ page, browser }) => {
  await signIn(page, "Martin");
  await page.request.post("/api/vault/logins", { data: { title: "Martins intranät", site: "intranet.exempel.se", username: "martin", password: "Martins-hemlis-1" } });

  const { context, page: other } = await newSignedInPage(browser, "Kristoffer");
  try {
    const vault = await openSettings(other, "vault");
    await expect(vault.getByTestId("vault-empty")).toBeVisible();
    await expect(vault).not.toContainText("Martins intranät");
    await other.keyboard.press("Escape");
    const logins = (await (await other.request.get("/api/browser/logins")).json()) as { logins: unknown[] };
    expect(logins.logins).toEqual([]);
    const status = (await (await other.request.get("/api/browser")).json()) as { browser: { url: string | null; holder: unknown } };
    expect(status.browser.url ?? "").not.toContain(SITE_DOMAIN);

    // His own live view: his own browser, never Martin's page.
    await other.goto("/webblasare");
    await expect(other.getByTestId("live-takeover")).toBeEnabled();
    await expect(other.getByTestId("live-address")).not.toHaveValue(new RegExp(SITE_DOMAIN));
  } finally {
    await context.close();
  }
});
