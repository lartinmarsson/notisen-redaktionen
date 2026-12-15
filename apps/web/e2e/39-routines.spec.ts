import { expect, test } from "@playwright/test";
import { apiBot, idle } from "./collab-helpers";
import { createBotOnModel } from "./connector-helpers";
import { BROKEN_MODEL, FAKE_KEY, startFakeOpenAI } from "./fake-openai";
import { openBotOnPhone, workAllHours } from "./proactive-helpers";
import { automationRow } from "./automation-helpers";
import { newSignedInPage, openBot, openDetails, PHONE, send, signIn, unique } from "./helpers";

/** Routines (R-01–R-05): plain text → the hub's proposal → adjust → confirm; Kör nu, history, pause. */

test("routine: text → proposal → adjusted and saved; Kör nu with history and a link to the run; pause; edit; delete; unparseable text", async ({ page }) => {
  await signIn(page, "Martin");
  const bot = await apiBot(page.request, "Rutinboten");
  await page.reload();
  await openBot(page, bot.name);
  const panel = await openDetails(page, "Automatik");
  const list = panel.getByTestId("automation-list");
  await list.getByTestId("new-routine").click();
  const dialog = page.getByTestId("new-routine-dialog");
  // Inside a bot, the routine is for that bot: no choice of bot.
  await expect(dialog.getByTestId("new-routine-bot")).toHaveCount(0);

  // Text the hub cannot read: its explanation, with examples.
  await dialog.getByTestId("routine-text").fill("någon gång ibland");
  await dialog.getByTestId("routine-parse").click();
  await expect(dialog.getByTestId("routine-parse-error")).toBeVisible();
  await expect(dialog.getByTestId("routine-parse-error")).toContainText("varje fredag");
  await expect(dialog.getByTestId("routine-proposal")).toHaveCount(0);

  // The hub's proposal: schedule, task and the next three runs.
  await dialog.getByTestId("routine-text").fill("varje fredag 15.00: sammanställ veckans annonsintäkter");
  await dialog.getByTestId("routine-parse").click();
  const proposal = dialog.getByTestId("routine-proposal");
  await expect(proposal).toBeVisible();
  await expect(proposal.getByTestId("routine-description")).toHaveText(/^Varje fredag kl\. 15[.:]00$/);
  await expect(proposal.getByTestId("routine-task")).toHaveValue(/sammanställ veckans annonsintäkter/i);
  await expect(proposal.getByTestId("routine-next-run")).toHaveCount(3);

  // Adjust: Mondays too, the Tung tier.
  await proposal.locator('[data-testid="schedule-day"][data-day="1"]').click();
  await expect(proposal.getByTestId("routine-description")).toHaveText("Måndagar och fredagar kl. 15:00");
  // The schedule preview: the hub's description and the next five runs while editing.
  await expect(proposal.getByTestId("routine-when")).toHaveAttribute("data-state", "ready");
  await expect(proposal.getByTestId("routine-next-run")).toHaveCount(5);
  await expect(proposal.getByTestId("routine-next-run").first()).toContainText(/15[.:]00/);
  await proposal.getByTestId("routine-tier").selectOption("heavy");
  const name = unique("Annonsintäkter");
  await proposal.getByTestId("routine-name").fill(name);
  await proposal.getByTestId("routine-save").click();
  await expect(dialog).toBeHidden();

  const row = automationRow(list, name);
  await expect(row).toHaveAttribute("data-status", "active");
  await expect(row.getByTestId("automation-when")).toHaveText(/^Måndagar och fredagar kl\. 15[.:]00$/);
  await expect(row.getByTestId("automation-next")).toHaveText(/^om /);

  // Kör nu from the row: the run in the thread, and in the history of the details.
  await row.hover();
  await row.getByTestId("automation-run-now").click();
  await expect(page.getByTestId("routine-message").filter({ hasText: name })).toBeVisible({ timeout: 20_000 });
  await row.getByTestId("automation-open").click();
  const detail = page.getByTestId("automation-detail");
  await expect(detail).toContainText("Tung");
  const run = detail.getByTestId("routine-history").getByTestId("routine-run-row").first();
  await expect(run).toHaveAttribute("data-status", "completed", { timeout: 20_000 });
  await expect(run).toContainText("Kört för hand");
  await expect(run.getByTestId("routine-run-result")).not.toBeEmpty();

  // The link to the run closes the details and opens Aktivitet with that run selected.
  await run.getByTestId("routine-run-open").click();
  await expect(detail).toBeHidden();
  const focused = panel.locator('[data-testid="run-row"][data-focused="true"]');
  await expect(focused).toBeVisible();
  await expect(focused.getByTestId("run-facts")).toBeVisible();
  await expect(focused.getByTestId("run-tier")).toHaveText("Tung");
  await expect(focused.getByTestId("run-tier-reason")).toHaveAttribute("data-reason", "routine_lock");

  // Pause and resume, from the details.
  await openDetails(page, "Automatik");
  await automationRow(list, name).getByTestId("automation-open").click();
  await detail.getByTestId("detail-toggle").click();
  await expect(detail.getByTestId("status")).toHaveText("Pausad");
  await expect(detail.getByTestId("detail-next-runs")).toHaveCount(0);
  await detail.getByTestId("detail-toggle").click();
  await expect(detail.getByTestId("status")).toHaveText("Aktiv");
  await expect(detail.getByTestId("detail-next-runs")).toBeVisible();

  // Edit: an interval, which the hub describes after saving.
  await detail.getByTestId("detail-edit").click();
  const editor = detail.getByTestId("routine-editor");
  await editor.getByTestId("schedule-kind").getByRole("radio", { name: /Intervall/ }).click();
  const minutes = editor.getByTestId("schedule-minutes");
  await expect(minutes).toHaveAttribute("min", "1");
  await expect(minutes).toHaveAttribute("step", "1");
  await minutes.fill("0");
  await expect(editor.getByTestId("schedule-error")).toBeVisible();
  await minutes.fill("1.5");
  await expect(editor.getByTestId("schedule-error")).toBeVisible();
  await minutes.fill("10");
  await expect(editor.getByTestId("schedule-error")).toHaveCount(0);
  await minutes.fill("1");
  await expect(editor.getByTestId("schedule-error")).toHaveCount(0);
  await editor.getByTestId("routine-save").click();
  await detail.getByTestId("detail-close").click();
  await expect(automationRow(list, name).getByTestId("automation-when")).toHaveText("Varje minut");

  // Delete from "…", with a confirmation.
  await automationRow(list, name).hover();
  await automationRow(list, name).getByTestId("row-menu").click();
  await page.getByTestId("row-menu-delete").click();
  await page.getByTestId("confirm-action").click();
  await expect(automationRow(list, name)).toHaveCount(0);
});

test("the bot's routine proposal: a readable card without Tillåt alltid; allowed, it becomes a routine", async ({ page }) => {
  await signIn(page, "Martin");
  const bot = await apiBot(page.request, "Förslagsrutin");
  await page.reload();
  await openBot(page, bot.name);

  await send(page, "rutin: vardagar 8.00: läs igenom nattens nyheter");
  const card = page.getByTestId("approval-card").last();
  await expect(card).toHaveAttribute("data-status", "pending", { timeout: 20_000 });
  await expect(card.getByTestId("approval-summary")).toContainText("Ny rutin:");
  const rows = card.getByTestId("routine-proposal-card");
  await expect(rows).toContainText(/Vardagar kl\. 08[.:]00/);
  await expect(rows).toContainText("läs igenom nattens nyheter");
  await expect(rows).toContainText("i botens tråd");
  await expect(rows.getByRole("listitem")).toHaveCount(3);
  await expect(card.getByRole("button", { name: "Tillåt alltid" })).toHaveCount(0);
  await expect(card).toContainText("Rutinen sparas först när du tillåter den.");

  await card.getByRole("button", { name: "Tillåt en gång" }).click();
  await expect(card).toHaveAttribute("data-status", "allowed_once");
  await idle(page);
  const panel = await openDetails(page, "Automatik");
  const row = panel.locator('[data-testid="automation-row"][data-kind="routine"]').first();
  await expect(row.getByTestId("automation-when")).toHaveText(/^Vardagar kl\. 08[.:]00$/);
  await row.getByTestId("automation-open").click();
  await expect(page.getByTestId("automation-detail")).toContainText("föreslagen av boten");
});

test("three failed runs pause the routine: a card in Väntar på dig and a notification that leads to the routine", async ({ page }) => {
  const fake = await startFakeOpenAI();
  try {
    await signIn(page, "Martin");
    await workAllHours(page.request);
    // A bot on a model that never answers, without a fallback: every run fails.
    const res = await page.request.post("/api/admin/providers", { data: { name: unique("Trasig"), baseUrl: fake.baseUrl, apiKey: FAKE_KEY } });
    const { provider } = (await res.json()) as { provider: { id: string } };
    const { models } = (await (await page.request.post(`/api/admin/providers/${provider.id}/sync-models`)).json()) as {
      models: { id: string; name: string }[];
    };
    const botName = unique("Felrutin");
    const botId = await createBotOnModel(page.request, botName, models.find((m) => m.name === BROKEN_MODEL)!.id);
    const name = unique("Trasig rutin");
    const created = await page.request.post(`/api/bots/${botId}/routines`, {
      data: { name, task: "Säg hej", schedule: { kind: "weekly", days: [1], times: ["06:00"] } },
    });
    expect(created.status(), await created.text()).toBe(201);
    await page.reload();
    await openBot(page, botName);
    const panel = await openDetails(page, "Automatik");
    const list = panel.getByTestId("automation-list");
    await automationRow(list, name).getByTestId("automation-open").click();
    const detail = page.getByTestId("automation-detail");

    for (let i = 1; i <= 3; i++) {
      await detail.getByTestId("detail-run-now").click();
      await expect(detail.locator('[data-testid="routine-run-row"][data-status="failed"]')).toHaveCount(i, { timeout: 20_000 });
      if (i === 1) await expect(detail.getByTestId("automation-attention-reason")).toHaveText("Senaste körningen misslyckades.");
      if (i === 2) await expect(detail.getByTestId("automation-attention-reason")).toHaveText("De senaste 2 körningarna misslyckades.");
    }
    await expect(detail.getByTestId("automation-attention-reason")).toHaveText("Pausad efter tre misslyckade körningar i rad.");
    await detail.getByTestId("detail-close").click();
    // In the bot's list: on top, with the reason and Återuppta.
    const attention = list.getByTestId("attention-section").getByTestId("attention-row").filter({ hasText: name });
    await expect(attention.getByTestId("attention-fix")).toHaveText("Återuppta");
    await expect(page.getByTestId("system-message").filter({ hasText: "misslyckats 3 gånger i rad" })).toBeVisible();

    // The bell: a notification that cannot be turned off.
    await expect(page.getByTestId("notification-count")).toBeVisible();
    await page.getByTestId("notification-bell").click();
    const note = page.getByTestId("notification").filter({ hasText: name }).first();
    await expect(note).toHaveAttribute("data-kind", "routine_paused");
    await expect(note).toHaveAttribute("data-read", "false");

    // Väntar på dig: resume from the card.
    await page.keyboard.press("Escape");
    await page.getByTestId("pending-link").click();
    const card = page.getByTestId("inbox-routine-paused").filter({ hasText: name });
    await expect(card).toBeVisible();
    await expect(card).toContainText("Senaste felet: Modellen gick inte att nå just nu (HTTP 503)");
    await card.getByTestId("inbox-routine-resume").click();
    await expect(card).toHaveCount(0);

    // The notification leads to the bot's Automatik.
    await page.getByTestId("notification-bell").click();
    await page.getByTestId("notification").filter({ hasText: name }).first().getByTestId("notification-link").click();
    await expect(page.getByTestId("chat-title")).toHaveText(botName);
    const tabList = page.getByTestId("details-panel").getByTestId("automation-list");
    await expect(automationRow(tabList, name)).toHaveAttribute("data-status", "active");
    await expect(tabList.getByTestId("attention-section")).toHaveCount(0);
  } finally {
    await fake.close();
  }
});

test("phone: a routine from text, and its history", async ({ browser }) => {
  const { context, page } = await newSignedInPage(browser, "Martin", PHONE);
  try {
    const bot = await apiBot(page.request, "Mobilrutin");
    await page.reload();
    await openBotOnPhone(page, bot.name);
    const panel = await openDetails(page, "Automatik");
    const list = panel.getByTestId("automation-list");
    await list.getByTestId("new-routine").click();
    const dialog = page.getByTestId("new-routine-dialog");
    await dialog.getByTestId("routine-text").fill("den 1:a varje månad kl 9: skicka månadens siffror");
    await dialog.getByTestId("routine-parse").click();
    const proposal = dialog.getByTestId("routine-proposal");
    await expect(proposal.getByTestId("routine-description")).toHaveText(/^Den 1:a varje månad kl\. 09[.:]00$/);
    await proposal.getByTestId("schedule-month-day").fill("15");
    await expect(proposal.getByTestId("routine-description")).toHaveText("Den 15:e varje månad kl. 09:00");
    await proposal.getByTestId("routine-save").click();
    await expect(dialog).toBeHidden();
    const row = list.locator('[data-testid="automation-row"][data-kind="routine"]').first();
    await expect(row.getByTestId("automation-when")).toHaveText(/^Den 15:e varje månad kl\. 09[.:]00$/);
    // On a phone the actions are in the always visible "…", with a finger-sized target.
    const box = await row.getByTestId("row-menu").boundingBox();
    expect(box!.height).toBeGreaterThanOrEqual(28);
    await row.getByTestId("row-menu").click();
    await page.getByTestId("row-menu-run").click();
    await row.getByTestId("automation-open").click();
    await expect(page.getByTestId("automation-detail").getByTestId("routine-run-row").first()).toHaveAttribute("data-status", "completed", { timeout: 20_000 });
  } finally {
    await context.close();
  }
});

