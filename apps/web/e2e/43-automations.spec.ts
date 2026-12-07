import { expect, test } from "@playwright/test";
import { apiBot } from "./collab-helpers";
import { createBotOnModel } from "./connector-helpers";
import { BROKEN_MODEL, FAKE_KEY, startFakeOpenAI } from "./fake-openai";
import { newSignedInPage, openBot, PHONE, signIn, unique } from "./helpers";
import {
  apiBoardTrigger,
  apiRoutine,
  apiWebhook,
  automationRow,
  daily,
  openAutomations,
  openBotTab,
  setArea,
  stockholmDayOf,
} from "./automation-helpers";

/** Automationer: everything that runs by itself across my bots, in four groupings, with a week view. */

const tag = () => Math.random().toString(36).replace(/[^a-z]/g, "").slice(0, 5);

test("Automationer: groupings by time, rhythm and bot (remembered), filter and search, quick actions, details, delete, week view", async ({ page }) => {
  await signIn(page, "Kristoffer");
  const t = tag();
  const news = await apiBot(page.request, `Nyheter${t}`);
  const ads = await apiBot(page.request, `Annonser${t}`);
  await setArea(page.request, news.id, "Nyhetsbevakning i Norrbotten");
  await setArea(page.request, ads.id, "Annonsförsäljning och avtal");
  const evening = await apiRoutine(page.request, news.id, `${t} Kvällskoll`, daily("23:58"), "Kolla kvällens nyheter");
  await apiRoutine(page.request, news.id, `${t} Veckosammanställning`, { kind: "weekly", days: [5], times: ["15:00"] });
  await apiRoutine(page.request, ads.id, `${t} Månadssiffror`, { kind: "monthly", day: 1, times: ["09:00"] }, "Skicka månadens annonsintäkter");
  const paused = await apiRoutine(page.request, ads.id, `${t} Vilande`, { kind: "weekly", days: [1], times: ["06:00"] });
  expect((await page.request.post(`/api/routines/${paused.id}/pause`)).status()).toBe(200);
  await apiWebhook(page.request, ads.id, `${t} Ordrar in`);
  await apiBoardTrigger(page.request, news.id, `${t} Tavelsvar`);

  await page.reload();
  const list = await openAutomations(page);
  await list.getByTestId("automation-search").fill(t);
  await expect(list.getByTestId("automation-row")).toHaveCount(6);

  // Tid (default): each in the section of its next run; event starts under "Vid händelse"; paused without a run.
  const section = (id: string) => list.locator(`[data-testid="automation-section"][data-section="${id}"]`);
  const today = stockholmDayOf(new Date());
  await expect(automationRow(section(stockholmDayOf(evening.nextRunAt!) === today ? "today" : "tomorrow"), `${t} Kvällskoll`)).toBeVisible();
  await expect(automationRow(section("event"), `${t} Ordrar in`)).toBeVisible();
  await expect(automationRow(section("event"), `${t} Tavelsvar`)).toBeVisible();
  const pausedRow = automationRow(section("none"), `${t} Vilande`);
  await expect(pausedRow).toHaveAttribute("data-status", "paused");
  await expect(pausedRow.getByTestId("status")).toHaveText("Pausad");
  await expect(pausedRow.getByTestId("status")).toHaveAttribute("data-tone", "off");
  // The row: schedule in words, the bot, next run relative with the exact time on hover.
  const row = automationRow(list, `${t} Veckosammanställning`);
  await expect(row.getByTestId("automation-when")).toHaveText("Varje fredag kl. 15:00");
  await expect(row.getByTestId("automation-bot")).toContainText(news.name);
  await expect(row.getByTestId("automation-next")).toHaveText(/^om /);
  await expect(row.getByTestId("automation-next")).toHaveAttribute("title", /kl\. 15:00/);
  const box = await row.boundingBox();
  expect(box!.height).toBeGreaterThanOrEqual(52);
  expect(box!.height).toBeLessThanOrEqual(64);

  // Rytm.
  await list.getByTestId("automation-grouping").getByRole("radio", { name: "Rytm" }).click();
  await expect(automationRow(section("daily"), `${t} Kvällskoll`)).toBeVisible();
  await expect(automationRow(section("weekly"), `${t} Veckosammanställning`)).toBeVisible();
  await expect(automationRow(section("monthly"), `${t} Månadssiffror`)).toBeVisible();
  await expect(automationRow(section("event"), `${t} Ordrar in`)).toBeVisible();

  // Bot: one section per bot with its area; remembered after a reload.
  await list.getByTestId("automation-grouping").getByRole("radio", { name: "Bot" }).click();
  await expect(section(`bot-${ads.id}`)).toContainText("Annonsförsäljning och avtal");
  await expect(automationRow(section(`bot-${ads.id}`), `${t} Månadssiffror`)).toBeVisible();
  await expect(automationRow(section(`bot-${news.id}`), `${t} Kvällskoll`)).toBeVisible();
  await page.reload();
  await list.getByTestId("automation-search").fill(t);
  await expect(list.getByTestId("automation-grouping").getByRole("radio", { name: "Bot" })).toHaveAttribute("aria-checked", "true");
  await list.getByTestId("automation-grouping").getByRole("radio", { name: "Tid" }).click();

  // Egen grupp: set a new group from the row's "…", pick the existing one in another item's details,
  // change to a new one and clear it. Items without a group come last, under "Utan grupp".
  const grp = `Ekonomi ${t}`;
  const groupDialog = page.getByTestId("group-dialog");
  const viaMenu = async (name: string) => {
    const r = automationRow(list, name);
    await r.hover();
    await r.getByTestId("row-menu").click();
    await page.getByTestId("row-menu-group").click();
    await expect(groupDialog).toBeVisible();
  };
  await viaMenu(`${t} Månadssiffror`);
  await groupDialog.getByTestId("group-input").fill(grp);
  await groupDialog.getByTestId("group-save").click();
  await expect(groupDialog).toBeHidden();
  await expect(automationRow(list, `${t} Månadssiffror`).getByTestId("group-mark")).toHaveText(grp);
  await list.getByTestId("automation-grouping").getByRole("radio", { name: "Egen grupp" }).click();
  await expect(automationRow(section(`group-${grp}`), `${t} Månadssiffror`)).toBeVisible();
  // Grouped by own group: the heading says the group, so the row does not repeat it.
  await expect(automationRow(list, `${t} Månadssiffror`).getByTestId("group-mark")).toHaveCount(0);
  await expect(automationRow(section("ungrouped"), `${t} Kvällskoll`)).toBeVisible();
  await expect(section("ungrouped")).toContainText("Utan grupp");
  const order = await list.getByTestId("automation-section").evaluateAll((els) => els.map((e) => e.getAttribute("data-section")));
  expect(order.at(-1)).toBe("ungrouped");
  await automationRow(list, `${t} Ordrar in`).getByTestId("automation-open").click();
  const groupDetail = page.getByTestId("automation-detail");
  await expect(groupDetail.getByTestId("detail-group")).toHaveText("Ingen");
  await groupDetail.getByTestId("detail-group-change").click();
  await groupDialog.getByTestId("group-option").filter({ hasText: grp }).click();
  await expect(groupDialog.getByTestId("group-input")).toHaveValue(grp);
  await groupDialog.getByTestId("group-save").click();
  await expect(groupDetail.getByTestId("detail-group")).toHaveText(grp);
  await groupDetail.getByTestId("detail-close").click();
  await expect(automationRow(section(`group-${grp}`), `${t} Ordrar in`)).toBeVisible();
  await viaMenu(`${t} Månadssiffror`);
  await expect(groupDialog.getByTestId("group-input")).toHaveValue(grp);
  await groupDialog.getByTestId("group-input").fill(`Rapporter ${t}`);
  await groupDialog.getByTestId("group-save").click();
  await expect(automationRow(section(`group-Rapporter ${t}`), `${t} Månadssiffror`)).toBeVisible();
  await viaMenu(`${t} Månadssiffror`);
  await groupDialog.getByTestId("group-clear").click();
  await expect(groupDialog).toBeHidden();
  await expect(automationRow(section("ungrouped"), `${t} Månadssiffror`)).toBeVisible();
  await expect(automationRow(list, `${t} Månadssiffror`).getByTestId("group-mark")).toHaveCount(0);
  await expect(section(`group-Rapporter ${t}`)).toHaveCount(0);
  await list.getByTestId("automation-grouping").getByRole("radio", { name: "Tid" }).click();

  // Filter and search (name, task text and bot name).
  await list.getByTestId("automation-filter").getByRole("radio", { name: "Pausade" }).click();
  await expect(list.getByTestId("automation-row")).toHaveCount(1);
  await list.getByTestId("automation-filter").getByRole("radio", { name: "Aktiva" }).click();
  await expect(list.getByTestId("automation-row")).toHaveCount(5);
  await list.getByTestId("automation-filter").getByRole("radio", { name: "Alla" }).click();
  await list.getByTestId("automation-search").fill("månadens annonsintäkter");
  await expect(list.getByTestId("automation-row").filter({ hasText: t })).toHaveCount(1);
  await list.getByTestId("automation-search").fill(ads.name);
  await expect(list.getByTestId("automation-row")).toHaveCount(3);
  await list.getByTestId("automation-search").fill(`${t} ingetsomfinns`);
  await expect(list.getByTestId("automation-no-match")).toBeVisible();
  await list.getByTestId("automation-search").fill(t);

  // Quick actions on hover: pause and resume; Kör nu.
  await row.hover();
  await row.getByTestId("automation-toggle").click();
  await expect(automationRow(list, `${t} Veckosammanställning`)).toHaveAttribute("data-status", "paused");
  const pausedNow = automationRow(list, `${t} Veckosammanställning`);
  await pausedNow.hover();
  await pausedNow.getByTestId("automation-toggle").click();
  await expect(automationRow(list, `${t} Veckosammanställning`)).toHaveAttribute("data-status", "active");
  const eveningRow = automationRow(list, `${t} Kvällskoll`);
  await eveningRow.hover();
  await eveningRow.getByTestId("automation-run-now").click();
  await expect(eveningRow.getByTestId("automation-last")).toHaveAttribute("data-last", "ok", { timeout: 20_000 });

  // Details: the next runs, the history with the run, edit.
  await eveningRow.getByTestId("automation-open").click();
  const detail = page.getByTestId("automation-detail");
  await expect(detail.getByTestId("detail-title")).toHaveText(`${t} Kvällskoll`);
  await expect(detail.getByTestId("detail-next-runs").locator("li")).toHaveCount(3);
  await expect(detail.getByTestId("detail-task")).toHaveText("Kolla kvällens nyheter");
  await expect(detail.getByTestId("routine-run-row").first()).toHaveAttribute("data-status", "completed");
  await detail.getByTestId("detail-edit").click();
  await detail.getByTestId("routine-name").fill(`${t} Kvällskollen`);
  await detail.getByTestId("routine-save").click();
  await expect(detail.getByTestId("detail-title")).toHaveText(`${t} Kvällskollen`);
  await detail.getByTestId("detail-close").click();
  await expect(detail).toBeHidden();
  await expect(automationRow(list, `${t} Kvällskollen`)).toBeVisible();

  // Delete from "…": asks once.
  const doomed = automationRow(list, `${t} Vilande`);
  await doomed.hover();
  await doomed.getByTestId("row-menu").click();
  await page.getByTestId("row-menu-delete").click();
  await expect(page.getByTestId("confirm-dialog")).toContainText(`${t} Vilande`);
  await page.getByTestId("confirm-action").click();
  await expect(automationRow(list, `${t} Vilande`)).toHaveCount(0);

  // Week view: seven days by part of the day, one pill per automation and day (span and count for
  // repeats), in the bot's colour with a legend; two things at once for one bot get a quiet mark.
  await apiRoutine(page.request, ads.id, `${t} Tät`, daily("03:00", "03:20", "03:40"));
  await apiRoutine(page.request, ads.id, `${t} Krock`, daily("03:00"));
  await apiRoutine(page.request, news.id, `${t} Spridd`, daily("07:00", "19:00"));
  await page.getByTestId("automation-view").getByRole("radio", { name: "Vecka" }).click();
  const week = page.getByTestId("week-view");
  await expect(week.getByTestId("week-day")).toHaveCount(7);
  await expect(week.locator('[data-testid="week-day"][data-today="true"]')).toHaveCount(1);
  // The part-of-day labels have room: "Eftermiddag" ends well inside its column.
  const gap = await week.locator('[data-testid="week-band"][data-band="afternoon"] > div').first().evaluate((el) => {
    const r = document.createRange();
    r.selectNodeContents(el);
    return el.getBoundingClientRect().right - r.getBoundingClientRect().right;
  });
  expect(gap).toBeGreaterThanOrEqual(8);
  await expect(week.getByTestId("week-legend")).toContainText(news.name);
  await expect(week.getByTestId("week-legend")).toContainText(ads.name);
  const pills = (name: string) => week.getByTestId("week-pill").filter({ hasText: name });
  // 23:58 every day: in Kväll, one pill a day.
  expect(await week.locator('[data-testid="week-cell"][data-band="evening"]').getByTestId("week-pill").filter({ hasText: `${t} Kvällskollen` }).count()).toBeGreaterThanOrEqual(6);
  // Three runs in one hour: one pill per day with the span and the count.
  const dense = week.locator('[data-testid="week-cell"][data-band="morning"]').locator('[data-testid="week-pill"][data-count="3"]').filter({ hasText: `${t} Tät` }).first();
  await expect(dense).toContainText("03:00–03:40");
  await expect(dense).toContainText("×3");
  // Morning and evening: one pill under "Under dagen".
  await expect(week.locator('[data-testid="week-cell"][data-band="spread"]').getByTestId("week-pill").filter({ hasText: `${t} Spridd` }).first()).toContainText("07–19");
  // Tät and Krock at 03:00 for the same bot: marked; Kvällskollen is not.
  await expect(dense.getByTestId("week-clash")).toBeVisible();
  await expect(pills(`${t} Krock`).first().getByTestId("week-clash")).toBeVisible();
  await expect(pills(`${t} Kvällskollen`).first().getByTestId("week-clash")).toHaveCount(0);
  await expect(week).toContainText(`${t} Ordrar in`);
  // Opening a pill with several runs shows the times, then the details.
  await dense.click();
  const times = page.getByTestId("week-pill-times");
  await expect(times).toContainText("03:20");
  await times.getByRole("button", { name: "Visa detaljer" }).click();
  await expect(page.getByTestId("automation-detail").getByTestId("detail-title")).toHaveText(`${t} Tät`);
});

test("Automationer: a failing routine needs attention on top with the reason and the fix; Ny rutin with a choice of bot", async ({ page }) => {
  const fake = await startFakeOpenAI();
  try {
    // Martin (admin) adds a provider whose model never answers.
    await signIn(page, "Martin");
    const t = tag();
    const created = await page.request.post("/api/admin/providers", { data: { name: unique("Trasig"), baseUrl: fake.baseUrl, apiKey: FAKE_KEY } });
    const { provider } = (await created.json()) as { provider: { id: string } };
    const { models } = (await (await page.request.post(`/api/admin/providers/${provider.id}/sync-models`)).json()) as { models: { id: string; name: string }[] };
    const botId = await createBotOnModel(page.request, `Felbot${t}`, models.find((m) => m.name === BROKEN_MODEL)!.id);
    const r = await apiRoutine(page.request, botId, `${t} Trasig`, { kind: "weekly", days: [1], times: ["06:00"] });
    // A second bot for "Ny rutin".
    const other = await apiBot(page.request, `Andra${t}`);

    await page.reload();
    const list = await openAutomations(page);
    await list.getByTestId("automation-search").fill(t);
    const row = automationRow(list, `${t} Trasig`);
    await row.hover();
    await row.getByTestId("automation-run-now").click();
    const attention = list.getByTestId("attention-section");
    const item = attention.locator(`[data-testid="attention-row"][data-key="routine-${r.id}"]`);
    await expect(item.getByTestId("attention-reason")).toContainText("Senaste körningen misslyckades.", { timeout: 20_000 });
    await expect(item.getByTestId("attention-fix")).toHaveText("Visa historiken");
    // Two more failures: paused, and the fix is to resume. The test keeps the count itself: read from a history
    // still loading it would be too low, the wait below would pass at once, and the next "Kör nu" would be
    // skipped because the run before it is still going.
    for (let failed = 1; failed < 3; failed++) {
      await item.getByTestId("attention-fix").click();
      const detail = page.getByTestId("automation-detail");
      await expect(detail.getByTestId("automation-attention-reason")).toBeVisible();
      const failedRows = detail.locator('[data-testid="routine-run-row"][data-status="failed"]');
      await expect(failedRows).toHaveCount(failed, { timeout: 20_000 });
      await detail.getByTestId("detail-run-now").click();
      await expect(failedRows).toHaveCount(failed + 1, { timeout: 20_000 });
      await detail.getByTestId("detail-close").click();
    }
    await expect(item.getByTestId("attention-reason")).toContainText("Pausad efter tre misslyckade körningar i rad.", { timeout: 20_000 });
    await expect(item.getByTestId("attention-fix")).toHaveText("Återuppta");
    await item.getByTestId("attention-fix").click();
    await expect(item).toHaveCount(0);
    await expect(automationRow(list, `${t} Trasig`)).toHaveAttribute("data-status", "active");

    // Ny rutin: plain text, the bot chosen in the dialog.
    await list.getByTestId("new-routine").click();
    const dialog = page.getByTestId("new-routine-dialog");
    await dialog.getByTestId("new-routine-bot").selectOption({ label: other.name });
    await dialog.getByTestId("routine-text").fill(`varje måndag kl 8: ${t} veckans plan`);
    await dialog.getByTestId("routine-parse").click();
    await dialog.getByTestId("routine-name").fill(`${t} Veckoplan`);
    await dialog.getByTestId("routine-save").click();
    await expect(dialog).toBeHidden();
    await list.getByTestId("automation-grouping").getByRole("radio", { name: "Bot" }).click();
    await expect(automationRow(list.locator(`[data-section="bot-${other.id}"]`), `${t} Veckoplan`)).toBeVisible();
    await list.getByTestId("automation-grouping").getByRole("radio", { name: "Tid" }).click();
  } finally {
    await fake.close();
  }
});

test("phone: Automationer as a list (no week view), actions in the always visible …", async ({ browser }) => {
  const { context, page } = await newSignedInPage(browser, "Kristoffer", PHONE);
  try {
    const t = tag();
    const bot = await apiBot(page.request, `Mobil${t}`);
    await apiRoutine(page.request, bot.id, `${t} Morgonkoll`, daily("07:30"));
    await page.goto("/automationer");
    const list = page.getByTestId("automation-list");
    await list.getByTestId("automation-search").fill(t);
    const row = automationRow(list, `${t} Morgonkoll`);
    await expect(row).toBeVisible();
    await expect(page.getByTestId("automation-view")).toHaveCount(0);
    await expect(row.getByTestId("row-menu")).toBeVisible();
    await row.getByTestId("row-menu").click();
    await page.getByTestId("row-menu-toggle").click();
    await expect(automationRow(list, `${t} Morgonkoll`)).toHaveAttribute("data-status", "paused");
    await automationRow(list, `${t} Morgonkoll`).getByTestId("automation-open").click();
    const detail = page.getByTestId("automation-detail");
    await expect(detail).toBeVisible();
    const box = await detail.boundingBox();
    expect(box!.width).toBeGreaterThanOrEqual(388);
    await detail.getByTestId("detail-toggle").click();
    await expect(detail.getByTestId("status")).toHaveText("Aktiv");
  } finally {
    await context.close();
  }
});

test("a bot's Automatik tab: the same rows for that bot only, with event starts and the scan", async ({ page }) => {
  await signIn(page, "Kristoffer");
  const t = tag();
  const bot = await apiBot(page.request, `Flik${t}`);
  await apiRoutine(page.request, bot.id, `${t} Lunchkoll`, daily("12:00"));
  await page.reload();
  await openBot(page, bot.name);
  const panel = await openBotTab(page, "Automatik");
  const list = panel.getByTestId("automation-list");
  await expect(automationRow(list, `${t} Lunchkoll`)).toBeVisible();
  // The scan is listed here even while off, and the brief is not (it belongs to the main bot).
  const scan = list.locator('[data-testid="automation-row"][data-kind="scan"]');
  await expect(scan).toHaveAttribute("data-status", "paused");
  await expect(scan.getByTestId("status")).toHaveText("Av");
  await expect(list.locator('[data-testid="automation-row"][data-kind="brief"]')).toHaveCount(0);
  // No bot column and no Bot grouping inside a bot.
  await expect(list.getByTestId("automation-bot")).toHaveCount(0);
  await expect(list.getByTestId("automation-grouping").getByRole("radio", { name: "Bot" })).toHaveCount(0);

  // Event starts: a webhook (secret shown once) and a board watch.
  await list.getByTestId("new-event").click();
  await page.getByTestId("new-webhook").click();
  await page.getByTestId("webhook-name").fill(`${t} Kundorder`);
  await page.getByTestId("webhook-task").fill("Sammanfatta ordern");
  await page.getByTestId("webhook-create").click();
  await expect(page.getByTestId("webhook-secret-reveal")).toBeVisible();
  await page.getByTestId("webhook-secret-done").click();
  await expect(automationRow(list, `${t} Kundorder`)).toBeVisible();
  await list.getByTestId("new-event").click();
  await page.getByTestId("new-board-trigger").click();
  await page.getByTestId("board-trigger-name").fill(`${t} Tavlan`);
  await page.getByTestId("board-trigger-task").fill("Svara om det gäller oss");
  await page.getByTestId("board-trigger-create").click();
  await expect(automationRow(list, `${t} Tavlan`)).toBeVisible();
  await expect(list.locator('[data-testid="automation-section"][data-section="event"]').getByTestId("automation-row")).toHaveCount(2);

  // The scan's settings live in its details.
  await scan.getByTestId("automation-open").click();
  await expect(page.getByTestId("automation-detail").getByTestId("scan-settings")).toBeVisible();
});
