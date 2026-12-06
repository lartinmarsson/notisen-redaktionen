import { type APIRequestContext, expect, type Page, test } from "@playwright/test";
import { apiBot, idle } from "./collab-helpers";
import { addToolModel } from "./connector-helpers";
import { startFakeOpenAI } from "./fake-openai";
import { newSignedInPage, openBot, openDetails, PHONE, signIn } from "./helpers";
import { openBotOnPhone, workAllHours } from "./proactive-helpers";

/** The scan (P-01–P-03) and suggestions (P-04–P-07). */

const word = () => Math.random().toString(36).replace(/[^a-z]/g, "").slice(0, 6);

/** A board post in the bot's area: the demo scan turns the newest one into a suggestion. */
async function boardPost(request: APIRequestContext, area: string, body = "Någon behöver ta det här."): Promise<string> {
  const title = `${word()} ${word()} ${word()}`;
  const res = await request.post("/api/board", { data: { title, body, area, kind: "finding" } });
  expect(res.status(), await res.text()).toBe(201);
  return title;
}

/** The scan's details, from the bot's Automatik (the bot is open). */
async function openScan(page: Page) {
  const panel = await openDetails(page, "Automatik");
  await panel.locator('[data-testid="automation-row"][data-kind="scan"]').getByTestId("automation-open").click();
  const detail = page.getByTestId("automation-detail");
  await expect(detail.getByTestId("scan-settings")).toBeVisible();
  return detail;
}

/** Kör nu in the scan's details; waits until the scan has run (its history opens). */
async function runScan(page: Page) {
  const detail = await openScan(page);
  const before = (await detail.getByTestId("scan-history-toggle").getAttribute("aria-expanded")) === "true" ? await detail.getByTestId("scan-row").count() : null;
  await detail.getByTestId("scan-run-now").click();
  await expect(detail.getByTestId("scan-history-toggle")).toHaveAttribute("aria-expanded", "true");
  if (before !== null) await expect(detail.getByTestId("scan-row")).toHaveCount(before + 1, { timeout: 20_000 });
  await expect(detail.getByTestId("scan-row").first()).toHaveAttribute("data-status", "completed", { timeout: 20_000 });
  return detail;
}

/** A suggestion's card in Väntar på dig (opening a collapsed group of one bot's suggestions). */
async function inboxCard(page: Page, title: string) {
  if (!page.url().endsWith("/vantar")) await page.getByTestId("pending-link").click();
  const list = page.getByTestId("pending-list");
  const card = list.getByTestId("suggestion-card").filter({ hasText: title });
  const closed = list.locator('[data-testid="inbox-group"][data-kind="suggestion"] [data-testid="inbox-group-toggle"][aria-expanded="false"]');
  await expect(card.or(closed.first())).toBeVisible({ timeout: 20_000 });
  while (!(await card.isVisible()) && (await closed.count()) > 0) await closed.first().click();
  await expect(card).toBeVisible();
  return card;
}

/** Kör nu, then the suggestion made from `title`, in Väntar på dig. */
async function scanFor(page: Page, title: string) {
  const detail = await runScan(page);
  await detail.getByTestId("detail-close").click();
  return inboxCard(page, title);
}

async function botInArea(page: Page, prefix: string, area: string) {
  const bot = await apiBot(page.request, prefix);
  const res = await page.request.patch(`/api/bots/${bot.id}`, { data: { area } });
  expect(res.status()).toBe(200);
  return bot;
}

test("scan: settings, Kör nu gives a suggestion, history; all four answers; the Avfärda rule shows in the list", async ({ page }) => {
  await signIn(page, "Martin");
  await workAllHours(page.request);
  const area = `Annonser ${word()}`;
  const bot = await botInArea(page, "Spanaren", area);
  await page.reload();
  await openBot(page, bot.name);
  let detail = await openScan(page);
  const settings = detail.getByTestId("scan-settings");

  // On, with a budget and an urgent rule; each setting says what it does.
  await expect(settings).toContainText("Den får bara läsa, aldrig ändra något.");
  if ((await settings.getAttribute("data-enabled")) !== "true") await settings.getByRole("switch", { name: "Genomsökning" }).click();
  await expect(settings).toHaveAttribute("data-enabled", "true");
  await expect(settings.getByTestId("scan-when")).toContainText("Nästa:");
  await settings.getByTestId("scan-budget").fill("0,5");
  await settings.getByRole("button", { name: "Spara", exact: true }).click();
  await expect(settings.getByTestId("scan-spent")).toContainText("av");
  await settings.getByTestId("scan-urgent-rule").fill("allt som gäller en annonsör som säger upp avtalet");
  await settings.getByTestId("scan-urgent-save").click();
  await expect(settings.getByTestId("scan-urgent-save")).toBeDisabled();

  // Schedule: weekdays at 08.00 only.
  await settings.getByTestId("scan-schedule-edit").click();
  for (const d of [6, 7]) {
    const day = settings.locator(`[data-testid="schedule-day"][data-day="${d}"]`);
    if ((await day.getAttribute("aria-pressed")) === "true") await day.click();
  }
  await settings.getByTestId("scan-schedule-save").click();
  await expect(settings.getByTestId("scan-when")).not.toContainText("lördag");

  await detail.getByTestId("detail-close").click();

  // Kör nu: one suggestion per new board post, in Väntar på dig, with what, why, the sources and the action.
  const titles: string[] = [];
  for (let i = 0; i < 4; i++) {
    const title = await boardPost(page.request, area);
    titles.push(title);
    await openBot(page, bot.name);
    const card = await scanFor(page, title);
    await expect(card.getByTestId("suggestion-title")).toHaveText(`Ta hand om "${title}"`);
    await expect(card.getByTestId("suggestion-why")).toContainText("anslagstavlan");
    await expect(card.getByTestId("suggestion-sources")).toContainText(`Anslagstavlan: ${title}`);
    await expect(card.getByTestId("suggestion-action")).toContainText("Jag tar inlägget");
    await expect(card).toContainText("Redaktionen hämtar eller bäddar aldrig in dem");
  }
  // Four from one bot: one group under Förslag that opens.
  const suggestSection = page.locator('[data-testid="pending-section"][data-section="suggest"]');
  await page.reload();
  const group = suggestSection.locator('[data-testid="inbox-group"][data-kind="suggestion"]').filter({ hasText: bot.name });
  await expect(group.getByTestId("inbox-group-toggle")).toContainText(`${bot.name}: 4 förslag`);
  await group.getByTestId("inbox-group-toggle").click();
  await expect(group.getByTestId("suggestion-card")).toHaveCount(4);

  const card = (t: string) => page.getByTestId("pending-list").getByTestId("suggestion-card").filter({ hasText: t });

  // Avfärda, with "föreslå inte sånt här igen" in my own words: it leaves Väntar på dig and the rule is in the scan's list.
  const own = `Inga förslag om ${titles[0]}`;
  await card(titles[0]!).getByTestId("suggestion-dismiss-open").click();
  await card(titles[0]!).getByTestId("dismiss-never-again").check();
  await card(titles[0]!).getByTestId("dismiss-rule").fill(own);
  await card(titles[0]!).getByTestId("dismiss-confirm").click();
  await expect(card(titles[0]!)).toHaveCount(0);

  // Senare, at a time of my own: it waits under "Övriga förslag".
  await card(titles[1]!).getByTestId("suggestion-snooze-open").click();
  await card(titles[1]!).getByTestId("snooze-custom-date").fill("2099-01-02");
  await card(titles[1]!).getByTestId("snooze-custom-time").fill("09:30");
  await card(titles[1]!).getByTestId("snooze-custom-save").click();
  await expect(card(titles[1]!)).toHaveCount(0);
  await suggestSection.getByTestId("suggestions-more").click();
  const snoozed = suggestSection.getByTestId("suggestions-rest").getByTestId("suggestion-card").filter({ hasText: titles[1]! });
  await expect(snoozed).toHaveAttribute("data-status", "snoozed");
  await expect(snoozed.getByTestId("suggestion-snoozed")).toContainText("2099");
  await suggestSection.getByTestId("suggestions-more").click();

  // Gör till rutin: leads into the routine proposal.
  await card(titles[2]!).getByTestId("suggestion-routine-open").click();
  const routine = card(titles[2]!).getByTestId("suggestion-routine");
  await expect(routine.getByTestId("routine-editor")).toBeVisible({ timeout: 20_000 });
  // The demo action has no time in it: the hub says so and the person picks the schedule.
  await expect(routine.getByTestId("suggestion-routine-note")).toContainText("Välj schemat här nedan.");
  await expect(routine.getByTestId("routine-task")).toHaveValue("Jag tar inlägget och börjar arbeta med det.");
  await routine.locator('[data-testid="schedule-day"][data-day="5"]').click();
  await expect(routine.getByTestId("routine-description")).toHaveText("Måndagar, tisdagar, onsdagar och torsdagar kl. 08:00");
  await routine.getByTestId("routine-save").click();
  await expect(card(titles[2]!)).toHaveCount(0);

  // Godta (on Tung): the bot does it in its thread.
  const last = card(titles[3]!);
  await last.getByTestId("suggestion-tier").selectOption("heavy");
  await last.getByTestId("suggestion-accept").click();
  await expect(last).toHaveCount(0);

  await openBot(page, bot.name);
  await expect(page.getByTestId("bot-message").last()).toContainText(`Jag genomför förslaget "Ta hand om "${titles[3]}""`, { timeout: 20_000 });
  await idle(page);
  const info = page.getByTestId("bot-message").last().getByTestId("run-info");
  await expect(info).toHaveAttribute("data-tier", "heavy");
  await info.getByTestId("run-info-toggle").click();
  await expect(info.getByTestId("run-tier-reason")).toHaveAttribute("data-reason", "owner_choice");

  // The routine from the suggestion is in Automatik.
  const auto = await openDetails(page, "Automatik");
  await expect(auto.locator('[data-testid="automation-row"][data-kind="routine"]').first()).toBeVisible();

  // The scan's history and its "föreslå inte" list: edit and delete; a rule of my own.
  detail = await openScan(page);
  await detail.getByTestId("scan-history-toggle").click();
  await expect(detail.getByTestId("scan-row")).toHaveCount(4);
  const list = detail.getByTestId("suggestion-rules");
  const rule = list.getByTestId("suggestion-rule").filter({ hasText: own });
  await rule.getByTestId("suggestion-rule-edit").click();
  await list.getByTestId("suggestion-rule-input").fill(`${own} – ändrad`);
  await list.getByTestId("suggestion-rule-save").click();
  await expect(list.getByTestId("suggestion-rule-text").filter({ hasText: `${own} – ändrad` })).toBeVisible();
  await list.getByTestId("suggestion-rule-new").fill("Inga förslag om sociala medier");
  await list.getByRole("button", { name: "Lägg till" }).click();
  await expect(list.getByTestId("suggestion-rule")).toHaveCount(2);
  await list.getByTestId("suggestion-rule").filter({ hasText: "sociala medier" }).getByTestId("suggestion-rule-delete").click();
  await expect(list.getByTestId("suggestion-rule")).toHaveCount(1);
  // The bot reads the list before each scan (the rules are in the hub, not only in the app).
  const saved = (await (await page.request.get(`/api/bots/${bot.id}/suggestion-rules`)).json()) as { rules: { text: string }[] };
  expect(saved.rules.map((r) => r.text)).toEqual([`${own} – ändrad`]);
});

test("a suggestion's sources are plain links to the source, never fetched; a suggestion from outside data is marked", async ({ page }) => {
  const fake = await startFakeOpenAI();
  try {
    await signIn(page, "Martin");
    await workAllHours(page.request);
    const modelId = await addToolModel(page.request, fake.baseUrl);
    const area = `Källor ${word()}`;
    const bot = await apiBot(page.request, "Källboten", modelId);
    expect((await page.request.patch(`/api/bots/${bot.id}`, { data: { area } })).status()).toBe(200);
    const title = `Läs rapporten ${word()}`;
    const args = {
      title,
      why: "En ny rapport om annonsmarknaden.",
      sources: [
        { title: "Rapporten", url: "https://example.com/rapport" },
        { title: "Ett skript", url: "javascript:alert(1)" },
      ],
      action: "Jag sammanfattar rapporten.",
    };
    // The fake model calls the tool the scan's data asks for: it shows what the bot proposes.
    await boardPost(page.request, area, `anropa create_suggestion ${JSON.stringify(args)}`);
    await page.reload();
    await openBot(page, bot.name);
    const card = await scanFor(page, title);
    const links = card.getByTestId("suggestion-source-link");
    await expect(links).toHaveCount(1);
    await expect(links.first()).toHaveAttribute("href", "https://example.com/rapport");
    await expect(links.first()).toHaveAttribute("rel", "noopener noreferrer nofollow");
    await expect(links.first()).toHaveAttribute("target", "_blank");
    await expect(card.getByTestId("suggestion-sources")).toContainText("Ett skript");
    await expect(card.getByTestId("tainted")).toBeVisible();
    // Nothing from the source is loaded into the page.
    expect(fake.calls.some((c) => c.tool === "create_suggestion" || c.tool?.endsWith("create_suggestion"))).toBe(true);
    await expect(page.locator('img[src*="example.com"], iframe')).toHaveCount(0);
  } finally {
    await fake.close();
  }
});

test("phone: Kör nu and answer a suggestion", async ({ browser }) => {
  const { context, page } = await newSignedInPage(browser, "Martin", PHONE);
  try {
    await workAllHours(page.request);
    const area = `Mobil ${word()}`;
    const bot = await botInArea(page, "Mobilspanare", area);
    const title = await boardPost(page.request, area);
    await page.reload();
    await openBotOnPhone(page, bot.name);
    const detail = await runScan(page);
    await detail.getByTestId("detail-close").click();
    // The bot's panel is a sheet on a phone: close it, then Väntar på dig is in the drawer.
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("details-panel")).toBeHidden();
    await page.getByTestId("open-sidebar").click();
    await page.getByRole("dialog", { name: "Sidopanel" }).getByTestId("pending-link").click();
    await expect(page).toHaveURL(/\/vantar$/);
    const card = await inboxCard(page, title);
    await card.scrollIntoViewIfNeeded();
    const accept = card.getByTestId("suggestion-accept");
    const box = await accept.boundingBox();
    expect(box!.width).toBeLessThanOrEqual(390);
    await card.getByTestId("suggestion-snooze-open").click();
    await card.getByTestId("snooze-hour").click();
    await expect(card).toHaveCount(0);
  } finally {
    await context.close();
  }
});


