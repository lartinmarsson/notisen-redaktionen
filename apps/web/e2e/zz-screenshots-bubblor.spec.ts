import { type Browser, expect, type Page, test } from "@playwright/test";
import { apiBot } from "./collab-helpers";
import { createBot, lastBotMessage, openSettings, PHONE, send, signIn } from "./helpers";
import { APP_URL } from "./env";

/**
 * Not a test: screenshots of the bot's answers in bubbles (a thread with tool rows, an approval card, a wide
 * table and code, a group chat) and of Inställningar with Automationer and Appar, in light and dark.
 * Runs only with SHOTS_DIR=/some/dir pnpm exec playwright test e2e/zz-screenshots-bubblor
 */
const dir = process.env.SHOTS_DIR;
test.skip(!dir, "SHOTS_DIR is not set");
test.setTimeout(600_000);

let groupId = "";

const WIDE =
  "Läget i kommunerna:\n\n" +
  "| Kommun | Ärende | Sammanträde | Status | Ansvarig reporter | Kommentar |\n" +
  "|---|---|---|---|---|---|\n" +
  "| Luleå | Budget 2027 med skattehöjning | 2026-12-15 kl. 13.00 | Kallelse ute | Anna Andersson | Följ upp skolfrågan och äldreomsorgens ramar |\n" +
  "| Piteå | Ny detaljplan för hamnen | 2026-12-16 kl. 09.00 | Handlingar saknas | Bo Berg | Ring planchefen före mötet |\n" +
  "| Boden | Försäljning av fastigheter | 2026-12-17 kl. 18.00 | Klart | Cilla Ceder | Kolla vem som köper |\n\n" +
  "```\nconst sammantraden = await hamta({ kommuner: ['Luleå', 'Piteå', 'Boden', 'Kalix', 'Älvsbyn'], fran: '2026-12-15', till: '2026-12-31' });\n```\n\n" +
  "Säg till om du vill ha en sammanfattning.";

async function idle(page: Page) {
  await expect(page.getByTestId("stop-button")).toBeHidden({ timeout: 30_000 });
}

async function setUp(page: Page) {
  await signIn(page, "Martin");
  await createBot(page, "Researchern");
  const botId = page.url().split("/").pop()!;
  await send(page, "kom ihåg att jag bevakar kommunfullmäktige i Luleå");
  await expect(lastBotMessage(page)).toContainText("minnet");
  await idle(page);
  await send(page, "vad är klockan");
  await expect(lastBotMessage(page)).toContainText("Klart");
  await idle(page);
  // The demo model repeats what it was sent: a wide table and a long code line end up in its markdown.
  const res = await page.request.post(`/api/bots/${botId}/messages`, { data: { text: WIDE } });
  expect(res.status()).toBe(201);
  await expect(lastBotMessage(page).getByTestId("md-table")).toBeVisible({ timeout: 20_000 });
  await idle(page);
  await send(page, "mejla nyhetschef@notisen.se Hej! Kommunfullmäktige i Luleå tar upp budgeten på måndag.");
  await expect(page.getByTestId("approval-card").last()).toHaveAttribute("data-status", "pending");

  const bots = [await apiBot(page.request, "Anna"), await apiBot(page.request, "Bo"), await apiBot(page.request, "Cilla")];
  const g = await page.request.post("/api/groups", { data: { botIds: bots.map((b) => b.id), name: "Morgonmötet" } });
  expect(g.status(), await g.text()).toBe(201);
  groupId = ((await g.json()) as { group: { id: string } }).group.id;
  await page.goto(`/grupp/${groupId}`);
  await send(page, "@alla god morgon, vad står på agendan i dag?");
  await expect(page.getByTestId("group-view").getByTestId("bot-message")).toHaveCount(3, { timeout: 30_000 });
  await idle(page);
}

async function openResearchern(page: Page) {
  await page.getByTestId("own-bots").locator('[data-bot-name="Researchern"] a').first().click();
  await expect(page.getByTestId("approval-card").last()).toBeVisible();
  await page.waitForTimeout(400);
}

/**
 * The table stays inside its bubble and the bubble inside the transcript; where it is too wide (a phone)
 * it scrolls sideways inside its box.
 */
async function expectTableInside(page: Page, mustScroll: boolean) {
  const answer = page.getByTestId("bot-message").filter({ has: page.getByTestId("md-table") }).last();
  const bubble = (await answer.getByTestId("bot-bubble").boundingBox())!;
  const table = answer.getByTestId("md-table");
  const box = (await table.boundingBox())!;
  const t = (await page.getByTestId("transcript").boundingBox())!;
  expect(bubble.x + bubble.width).toBeLessThanOrEqual(t.x + t.width + 1);
  expect(box.x + box.width).toBeLessThanOrEqual(bubble.x + bubble.width + 1);
  if (mustScroll) expect(await table.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  return answer;
}

async function shoot(browser: Browser, scheme: "light" | "dark") {
  const p = (name: string) => `${dir}/bubblor-${scheme}-${name}.png`;
  const context = await browser.newContext({
    baseURL: APP_URL,
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
    colorScheme: scheme,
    locale: "sv-SE",
    timezoneId: "Europe/Stockholm",
  });
  const page = await context.newPage();
  await signIn(page, "Martin");
  await openResearchern(page);
  await page.screenshot({ path: p("01-thread-bottom") });

  const wide = await expectTableInside(page, false);
  await wide.scrollIntoViewIfNeeded();
  await page.getByTestId("transcript").evaluate((el) => (el.scrollTop -= 120));
  await page.waitForTimeout(200);
  await page.screenshot({ path: p("02-thread-table") });

  const answer = page.getByTestId("bot-message").filter({ hasText: "Klart" }).last();
  await answer.scrollIntoViewIfNeeded();
  await answer.getByTestId("bot-bubble").hover();
  await page.waitForTimeout(250);
  await page.screenshot({ path: p("03-thread-hover") });

  await page.goto(`/grupp/${groupId}`);
  await expect(page.getByTestId("group-view").getByTestId("bot-message")).toHaveCount(3);
  await page.waitForTimeout(400);
  await page.screenshot({ path: p("04-group") });

  const settings = await openSettings(page, "general");
  await expect(settings.getByTestId("automations-link")).toBeVisible();
  await page.waitForTimeout(300);
  await page.screenshot({ path: p("05-settings") });
  await settings.getByTestId("automations-link").click();
  await expect(page.getByTestId("automations-page")).toBeVisible();
  await expect(settings).toBeHidden();
  await page.waitForTimeout(400);
  await page.screenshot({ path: p("06-automationer") });
  await context.close();

  const phone = await browser.newContext({ ...PHONE, baseURL: APP_URL, colorScheme: scheme, locale: "sv-SE", timezoneId: "Europe/Stockholm" });
  const mp = await phone.newPage();
  await signIn(mp, "Martin");
  await mp.getByTestId("open-sidebar").click();
  await mp.waitForTimeout(400);
  await mp.screenshot({ path: p("07-phone-sidebar") });
  await mp.getByRole("dialog", { name: "Sidopanel" }).locator('[data-bot-name="Researchern"] a').first().click();
  await expect(mp.getByTestId("approval-card").last()).toBeVisible();
  await mp.waitForTimeout(400);
  await mp.screenshot({ path: p("08-phone-thread") });
  const mwide = await expectTableInside(mp, true);
  await mwide.scrollIntoViewIfNeeded();
  await mp.waitForTimeout(300);
  expect(await mp.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await mp.screenshot({ path: p("09-phone-table") });
  await mp.goto(`/grupp/${groupId}`);
  await expect(mp.getByTestId("group-view").getByTestId("bot-message")).toHaveCount(3);
  await mp.waitForTimeout(400);
  await mp.screenshot({ path: p("10-phone-group") });
  await phone.close();
}

test("screenshots: bubblor", async ({ page, browser }) => {
  await setUp(page);
  await shoot(browser, "light");
  await shoot(browser, "dark");
});
