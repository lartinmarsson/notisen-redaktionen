import { expect, test } from "@playwright/test";
import { apiBot, idle } from "./collab-helpers";
import { createBotOnModel } from "./connector-helpers";
import { BROKEN_MODEL, FAKE_KEY, startFakeOpenAI } from "./fake-openai";
import { openBotOnPhone, workAllHours } from "./proactive-helpers";
import { newSignedInPage, openBot, openDetails, PHONE, send, signIn, unique } from "./helpers";

/** Routines (R-01–R-05): plain text → the hub's proposal → adjust → confirm; Kör nu, history, pause. */

test("routine: text → proposal → adjusted and saved; Kör nu with history and a link to the run; pause; unparseable text", async ({ page }) => {
  await signIn(page, "Martin");
  const bot = await apiBot(page.request, "Rutinboten");
  await page.reload();
  await openBot(page, bot.name);
  const panel = await openDetails(page, "Rutiner");
  const tab = panel.getByTestId("routines-tab");

  // Text the hub cannot read: its explanation, with examples.
  await tab.getByTestId("routine-text").fill("någon gång ibland");
  await tab.getByTestId("routine-parse").click();
  await expect(tab.getByTestId("routine-parse-error")).toBeVisible();
  await expect(tab.getByTestId("routine-parse-error")).toContainText("varje fredag");
  await expect(tab.getByTestId("routine-proposal")).toHaveCount(0);

  // The hub's proposal: schedule, task and the next three runs.
  await tab.getByTestId("routine-text").fill("varje fredag 15.00: sammanställ veckans annonsintäkter");
  await tab.getByTestId("routine-parse").click();
  const proposal = tab.getByTestId("routine-proposal");
  await expect(proposal).toBeVisible();
  await expect(proposal.getByTestId("routine-description")).toHaveText("Varje fredag kl. 15.00");
  await expect(proposal.getByTestId("routine-task")).toHaveValue(/sammanställ veckans annonsintäkter/i);
  await expect(proposal.getByTestId("routine-next-runs")).toContainText("Nästa körningar:");
  expect((await proposal.getByTestId("routine-next-runs").textContent())!.split("·")).toHaveLength(3);

  // Adjust: Mondays too, a second time, the Tung tier.
  await proposal.locator('[data-testid="schedule-day"][data-day="1"]').click();
  await expect(proposal.getByTestId("routine-description")).toHaveText("Måndagar och fredagar kl. 15.00");
  await expect(proposal).toContainText("Nästa körningar räknas ut när du sparar.");
  await proposal.getByTestId("routine-tier").selectOption("heavy");
  const name = unique("Annonsintäkter");
  await proposal.getByTestId("routine-name").fill(name);
  await proposal.getByTestId("routine-save").click();
  await expect(proposal).toHaveCount(0);

  const row = tab.getByTestId("routine-row").filter({ hasText: name });
  await expect(row).toHaveAttribute("data-status", "active");
  await expect(row.getByTestId("routine-status")).toHaveText("Aktiv");
  await expect(row.getByTestId("routine-row-description")).toHaveText("Måndagar och fredagar kl. 15.00");
  await expect(row.getByTestId("routine-next")).toContainText("Nästa:");
  await expect(row).toContainText("Tung");

  // Kör nu: a row in the history with the result and the cost, and the run in the thread.
  await row.getByTestId("routine-run-now").click();
  const history = row.getByTestId("routine-history");
  await expect(history).toBeVisible();
  const run = history.getByTestId("routine-run-row").first();
  await expect(run).toHaveAttribute("data-status", "completed", { timeout: 20_000 });
  await expect(run).toContainText("Kör nu");
  await expect(run.getByTestId("routine-run-result")).not.toBeEmpty();
  await expect(page.getByTestId("routine-message").filter({ hasText: name })).toBeVisible();

  // The link to the run opens the log with that run selected.
  await run.getByTestId("routine-run-open").click();
  const focused = panel.locator('[data-testid="run-row"][data-focused="true"]');
  await expect(focused).toBeVisible();
  await expect(focused.getByTestId("run-facts")).toBeVisible();
  await expect(focused.getByTestId("run-tier")).toHaveText("Tung");
  await expect(focused.getByTestId("run-tier-reason")).toHaveAttribute("data-reason", "routine_lock");

  // Pause and resume.
  await panel.getByRole("tab", { name: "Rutiner" }).click();
  await row.getByTestId("routine-pause-toggle").click();
  await expect(row).toHaveAttribute("data-status", "paused");
  await expect(row.getByTestId("routine-status")).toHaveText("Pausad");
  await expect(row.getByTestId("routine-next")).toHaveCount(0);
  await row.getByTestId("routine-pause-toggle").click();
  await expect(row).toHaveAttribute("data-status", "active");
  await expect(row.getByTestId("routine-next")).toBeVisible();

  // Edit: an interval, which the hub describes after saving.
  await row.getByTestId("routine-edit").click();
  const editor = tab.getByTestId("routine-editor");
  await editor.getByTestId("schedule-kind").getByRole("radio", { name: /Intervall/ }).click();
  await editor.getByTestId("schedule-minutes").fill("10");
  await expect(editor.getByTestId("schedule-error")).toBeVisible();
  await editor.getByTestId("schedule-minutes").fill("30");
  await expect(editor.getByTestId("schedule-error")).toHaveCount(0);
  await editor.getByTestId("routine-save").click();
  await expect(row.getByTestId("routine-row-description")).toHaveText("Var 30:e minut");

  // Delete, with a confirmation.
  await row.getByTestId("routine-delete").click();
  await row.getByTestId("routine-delete-confirm").click();
  await expect(row).toHaveCount(0);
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
  await expect(rows).toContainText("Vardagar kl. 08.00");
  await expect(rows).toContainText("läs igenom nattens nyheter");
  await expect(rows).toContainText("i botens tråd");
  await expect(rows.getByRole("listitem")).toHaveCount(3);
  await expect(card.getByRole("button", { name: "Tillåt alltid" })).toHaveCount(0);
  await expect(card).toContainText("Rutinen sparas först när du tillåter den.");

  await card.getByRole("button", { name: "Tillåt en gång" }).click();
  await expect(card).toHaveAttribute("data-status", "allowed_once");
  await idle(page);
  const panel = await openDetails(page, "Rutiner");
  const row = panel.getByTestId("routine-row").first();
  await expect(row).toContainText("Föreslagen av boten");
  await expect(row.getByTestId("routine-row-description")).toHaveText("Vardagar kl. 08.00");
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
    const panel = await openDetails(page, "Rutiner");
    const row = panel.getByTestId("routine-row").filter({ hasText: name });

    for (let i = 1; i <= 3; i++) {
      await row.getByTestId("routine-run-now").click();
      await expect(row.locator('[data-testid="routine-run-row"][data-status="failed"]')).toHaveCount(i, { timeout: 20_000 });
      if (i < 3) await expect(row).toContainText(`${i} misslyckade körningar i rad`);
    }
    await expect(row).toHaveAttribute("data-status", "paused");
    await expect(row.getByTestId("routine-status")).toHaveText("Pausad efter tre fel");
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
    await expect(card).toContainText("Senaste felet: Modelleverantören svarade med ett fel (HTTP 503)");
    await card.getByTestId("inbox-routine-resume").click();
    await expect(card).toHaveCount(0);

    // The notification leads to the routine's tab.
    await page.getByTestId("notification-bell").click();
    await page.getByTestId("notification").filter({ hasText: name }).first().getByTestId("notification-link").click();
    await expect(page.getByTestId("chat-title")).toHaveText(botName);
    await expect(page.getByTestId("routines-tab")).toBeVisible();
    await expect(page.getByTestId("routine-row").filter({ hasText: name })).toHaveAttribute("data-status", "active");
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
    const panel = await openDetails(page, "Rutiner");
    await panel.getByTestId("routine-text").fill("den 1:a varje månad kl 9: skicka månadens siffror");
    await panel.getByTestId("routine-parse").click();
    const proposal = panel.getByTestId("routine-proposal");
    await expect(proposal.getByTestId("routine-description")).toHaveText("Den 1:a varje månad kl. 09.00");
    await proposal.getByTestId("schedule-month-day").fill("15");
    await expect(proposal.getByTestId("routine-description")).toHaveText("Den 15:e varje månad kl. 09.00");
    await proposal.getByTestId("routine-save").click();
    const row = panel.getByTestId("routine-row").first();
    await expect(row.getByTestId("routine-row-description")).toHaveText("Den 15:e varje månad kl. 09.00");
    await row.getByTestId("routine-run-now").click();
    await expect(row.getByTestId("routine-run-row").first()).toHaveAttribute("data-status", "completed", { timeout: 20_000 });
    const box = await row.getByTestId("routine-run-now").boundingBox();
    expect(box!.height).toBeGreaterThanOrEqual(28);
  } finally {
    await context.close();
  }
});

