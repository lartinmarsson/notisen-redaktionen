import { type Browser, expect, type Page, test } from "@playwright/test";
import { createBot, lastBotMessage, openDetails, openSettings, PHONE, send, signIn } from "./helpers";

/**
 * Not a test: renders the screenshots used for design review. Runs only with
 * SHOTS_DIR=/some/dir pnpm test:e2e zz-screenshots
 */
const dir = process.env.SHOTS_DIR;
test.skip(!dir, "SHOTS_DIR is not set");
test.setTimeout(180_000);

/** Waits until the bot's run is over, so the next message starts a new task instead of steering. */
async function idle(page: Page) {
  await expect(page.getByTestId("stop-button")).toBeHidden({ timeout: 20_000 });
}

async function setUp(page: Page) {
  await signIn(page, "Martin");
  await createBot(page, "Researchern");
  const panel = await openDetails(page, "Detaljer");
  await panel.getByLabel("Etikett").fill("Research och fakta");
  await panel.getByLabel("Område").fill("Bakgrund, siffror och källor till dagens artiklar.");
  await panel.getByLabel("Instruktioner").fill("Svara kort. Ange alltid källa. Fråga innan du kontaktar någon utanför redaktionen.");
  await panel.getByTestId("save-profile").click();
  await panel.getByTestId("close-details").click();
  await send(page, "kom ihåg att jag bevakar kommunfullmäktige i Luleå");
  await expect(lastBotMessage(page)).toContainText("minnet");
  await idle(page);
  await send(page, "kom ihåg att källor ska länkas i slutet av svaret");
  await expect(lastBotMessage(page)).toContainText("minnet");
  await idle(page);
  await send(page, "vad är klockan");
  await expect(lastBotMessage(page)).toContainText("Klart");
  await idle(page);
  await send(page, "hämta https://www.lulea.se/kommun-och-politik");
  await expect(lastBotMessage(page)).toHaveAttribute("data-status", "complete", { timeout: 20_000 });
  await idle(page);
  await send(
    page,
    "mejla nyhetschef@notisen.se Hej! Kommunfullmäktige i Luleå tar upp budgeten på måndag. Jag bevakar och skickar en text före kl. 16.",
  );
  await expect(page.getByTestId("approval-card").last()).toHaveAttribute("data-status", "pending");
}

async function shoot(browser: Browser, scheme: "light" | "dark") {
  const context = await browser.newContext({
    baseURL: "http://localhost:3100",
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
    colorScheme: scheme,
    locale: "sv-SE",
    timezoneId: "Europe/Stockholm",
  });
  const page = await context.newPage();
  await signIn(page, "Martin");
  await page.getByTestId("own-bots").locator('[data-bot-name="Researchern"] a').click();
  await expect(page.getByTestId("approval-card").last()).toBeVisible();
  const p = (name: string) => `${dir}/${scheme}-${name}.png`;
  await page.waitForTimeout(300);
  await page.screenshot({ path: p("01-chat-approval") });

  for (const [i, tab] of (["Detaljer", "Verktyg", "Minne", "Logg"] as const).entries()) {
    await openDetails(page, tab);
    if (tab === "Logg") await page.getByTestId("run-row").nth(1).getByRole("button").click();
    await page.waitForTimeout(200);
    await page.screenshot({ path: p(`0${i + 2}-details-${tab.toLowerCase()}`) });
  }
  await page.getByTestId("close-details").click();

  await page.getByTestId("new-bot").click();
  const dialog = page.getByRole("dialog", { name: "Ny bot" });
  await dialog.getByLabel("Namn").fill("Granskaren");
  await dialog.getByRole("radio", { name: "Sexhörning" }).click();
  await dialog.getByRole("radio", { name: "Färg #0F766E" }).click();
  await page.screenshot({ path: p("06-create-bot") });
  await page.keyboard.press("Escape");

  const settings = await openSettings(page, "admin");
  await expect(settings.getByTestId("provider").first()).toBeVisible();
  await page.screenshot({ path: p("07-settings-admin") });
  await settings.getByTestId("settings-nav-general").click();
  await page.screenshot({ path: p("08-settings-general") });
  await settings.getByTestId("settings-nav-outbox").click();
  await page.screenshot({ path: p("09-settings-outbox") });
  await page.keyboard.press("Escape");

  await page.getByTestId("pending-link").click();
  await expect(page.getByTestId("pending-list").getByTestId("approval-card").first()).toBeVisible();
  await page.screenshot({ path: p("10-vantar-pa-dig") });
  await context.close();

  const phone = await browser.newContext({ ...PHONE, baseURL: "http://localhost:3100", colorScheme: scheme, locale: "sv-SE", timezoneId: "Europe/Stockholm" });
  const mp = await phone.newPage();
  await signIn(mp, "Martin");
  await mp.getByTestId("open-sidebar").click();
  await mp.waitForTimeout(300);
  await mp.screenshot({ path: p("11-phone-sidebar") });
  await mp.getByRole("dialog", { name: "Sidopanel" }).locator('[data-bot-name="Researchern"] a').click();
  await expect(mp.getByTestId("approval-card").last()).toBeVisible();
  await mp.waitForTimeout(300);
  await mp.screenshot({ path: p("12-phone-approval") });
  await mp.getByTestId("transcript").evaluate((el) => (el.scrollTop = el.scrollHeight - el.clientHeight - 700));
  await mp.waitForTimeout(200);
  await mp.screenshot({ path: p("13-phone-chat") });
  await phone.close();
}

test("screenshots", async ({ page, browser }) => {
  await setUp(page);
  await shoot(browser, "light");
  await shoot(browser, "dark");
});
