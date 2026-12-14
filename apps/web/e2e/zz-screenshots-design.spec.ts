import { type Browser, expect, type Page, test } from "@playwright/test";
import { apiBot } from "./collab-helpers";
import { createBot, lastBotMessage, openDetails, openSettings, PHONE, send, signIn } from "./helpers";
import { APP_URL } from "./env";

/**
 * Not a test: renders the screenshots of the design lift (before and after) for design review: a 1:1 thread
 * with tool rows and an approval card, a group chat, the sidebar, the settings dialog, Appar, the composer
 * with an attachment, a run's info sheet, and the phone thread, in light and dark.
 * Runs only with SHOTS_DIR=/some/dir [SHOTS_PREFIX=before] pnpm test:e2e zz-screenshots-design
 */
const dir = process.env.SHOTS_DIR;
const prefix = process.env.SHOTS_PREFIX ?? "after";
test.skip(!dir, "SHOTS_DIR is not set");
test.setTimeout(600_000);

let groupId = "";

async function idle(page: Page) {
  await expect(page.getByTestId("stop-button")).toBeHidden({ timeout: 30_000 });
}

async function setUp(page: Page) {
  await signIn(page, "Martin");
  await createBot(page, "Researchern");
  await send(page, "kom ihåg att jag bevakar kommunfullmäktige i Luleå");
  await expect(lastBotMessage(page)).toContainText("minnet");
  await idle(page);
  await send(page, "vad är klockan");
  await expect(lastBotMessage(page)).toContainText("Klart");
  await idle(page);
  await send(page, "kör kod: print(sum(range(10)))");
  await expect(lastBotMessage(page)).toHaveAttribute("data-status", "complete", { timeout: 20_000 });
  await idle(page);
  await send(page, "mejla nyhetschef@notisen.se Hej! Kommunfullmäktige i Luleå tar upp budgeten på måndag. Jag skickar en text före kl. 16.");
  await expect(page.getByTestId("approval-card").last()).toHaveAttribute("data-status", "pending");

  const bots = [await apiBot(page.request, "Anna"), await apiBot(page.request, "Bo"), await apiBot(page.request, "Cilla")];
  const res = await page.request.post("/api/groups", { data: { botIds: bots.map((b) => b.id), name: "Morgonmötet" } });
  expect(res.status(), await res.text()).toBe(201);
  groupId = ((await res.json()) as { group: { id: string } }).group.id;
  await page.goto(`/grupp/${groupId}`);
  await send(page, "@alla god morgon, vad står på agendan i dag?");
  await expect(page.getByTestId("group-view").getByTestId("bot-message")).toHaveCount(3, { timeout: 30_000 });
  await idle(page);
  await send(page, `@${bots[0]!.name} kan du ta budgetfrågan?`);
  await expect(page.getByTestId("group-view").getByTestId("bot-message")).toHaveCount(4, { timeout: 30_000 });
  await idle(page);
}

async function openResearchern(page: Page) {
  await page.getByTestId("own-bots").locator('[data-bot-name="Researchern"] a').first().click();
  await expect(page.getByTestId("approval-card").last()).toBeVisible();
  await page.waitForTimeout(400);
}

async function shoot(browser: Browser, scheme: "light" | "dark") {
  const p = (name: string) => `${dir}/${prefix}-${scheme}-${name}.png`;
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
  await page.screenshot({ path: p("01-thread-approval") });
  // Hovering the last answer shows its actions.
  const answer = page.getByTestId("bot-message").filter({ hasText: "Klart" }).last();
  await answer.scrollIntoViewIfNeeded();
  await answer.hover();
  await page.waitForTimeout(200);
  await page.screenshot({ path: p("02-thread-hover") });

  // The run's info (after the lift: the answer's "…" → Visa info).
  const more = answer.getByRole("button", { name: "Fler val för svaret" });
  if ((await more.count()) > 0) {
    await more.click();
    const item = page.getByRole("menuitem", { name: "Visa info" });
    if ((await item.count()) > 0) {
      await item.click();
      await expect(page.getByTestId("run-info")).toBeVisible();
      await expect(page.getByTestId("run-log-row").first()).toBeVisible();
      await page.waitForTimeout(300);
      await page.screenshot({ path: p("03-run-info") });
      await page.keyboard.press("Escape");
    } else {
      await page.keyboard.press("Escape");
    }
  }

  // The composer with an attachment.
  await page.getByTestId("composer-file-input").setInputFiles({
    name: "budget-2027.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Budget 2027, utkast"),
  });
  await page.getByTestId("composer-input").fill("Läs budgetutkastet och sammanfatta det i tre punkter.");
  await page.waitForTimeout(600);
  await page.screenshot({ path: p("04-composer-attachment") });
  await page.getByTestId("composer-input").fill("");

  // The details panel: one fixed width on every tab.
  for (const [tab, name] of [["Översikt", "13-panel-oversikt"], ["Automatik", "14-panel-automatik"], ["Kunskap", "15-panel-kunskap"]] as const) {
    const panel = await openDetails(page, tab);
    await page.waitForTimeout(400);
    const box = await panel.boundingBox();
    if (box && prefix !== "before") expect(Math.round(box.width)).toBe(440);
    await page.screenshot({ path: p(name) });
  }
  await page.getByTestId("close-details").click();

  await page.goto(`/grupp/${groupId}`);
  await expect(page.getByTestId("group-view").getByTestId("bot-message")).toHaveCount(4);
  await page.waitForTimeout(400);
  await page.screenshot({ path: p("05-group") });

  const settings = await openSettings(page, "general");
  await expect(settings).toBeVisible();
  await page.waitForTimeout(300);
  await page.screenshot({ path: p("06-settings") });
  await page.keyboard.press("Escape");

  await page.goto("/kopplingar");
  await page.waitForTimeout(800);
  await page.screenshot({ path: p("07-appar") });

  await page.getByTestId("pending-link").click();
  await expect(page.getByTestId("pending-list").getByTestId("approval-card").first()).toBeVisible();
  await page.waitForTimeout(300);
  await page.screenshot({ path: p("08-vantar-pa-dig") });
  await context.close();

  const phone = await browser.newContext({ ...PHONE, baseURL: APP_URL, colorScheme: scheme, locale: "sv-SE", timezoneId: "Europe/Stockholm" });
  const mp = await phone.newPage();
  await signIn(mp, "Martin");
  await mp.getByTestId("open-sidebar").click();
  await mp.waitForTimeout(400);
  await mp.screenshot({ path: p("09-phone-sidebar") });
  await mp.getByRole("dialog", { name: "Sidopanel" }).locator('[data-bot-name="Researchern"] a').first().click();
  await expect(mp.getByTestId("approval-card").last()).toBeVisible();
  await mp.waitForTimeout(400);
  await mp.screenshot({ path: p("10-phone-thread") });
  await mp.getByTestId("transcript").evaluate((el) => (el.scrollTop = el.scrollHeight - el.clientHeight - 700));
  await mp.waitForTimeout(300);
  await mp.screenshot({ path: p("11-phone-thread-up") });
  await mp.goto(`/grupp/${groupId}`);
  await expect(mp.getByTestId("group-view").getByTestId("bot-message")).toHaveCount(4);
  await mp.waitForTimeout(400);
  await mp.screenshot({ path: p("12-phone-group") });
  await phone.close();
}

test("screenshots: design", async ({ page, browser }) => {
  await setUp(page);
  await shoot(browser, "light");
  await shoot(browser, "dark");
});
