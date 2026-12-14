import { expect, test } from "@playwright/test";
import { apiBot, idle, lastExchangeRow } from "./collab-helpers";
import { addToolModel } from "./connector-helpers";
import { startFakeOpenAI } from "./fake-openai";
import { lastBotMessage, openBotSettings, openDetails, openToolSection, send, signIn } from "./helpers";

/** S-02: between one person's own bots there is no card; the question shows as a row with the answer. */
test("asking your own bot: no card, an inline row with the answer, and the exchange view with the steps", async ({ page }) => {
  await signIn(page, "Martin");
  const ekonomi = await apiBot(page.request, "Ekonomi");
  const salj = await apiBot(page.request, "Sälj");
  const before = Number(await page.getByTestId("pending-count").textContent());

  await page.goto(`/bot/${ekonomi.id}`);
  await send(page, `fråga ${salj.name}: Hur många affärer i december?`);

  const row = lastExchangeRow(page);
  await expect(row).toHaveAttribute("data-status", "answered", { timeout: 20_000 });
  await expect(row.getByTestId("exchange-title")).toHaveText(`${ekonomi.name} frågade ${salj.name}`);
  await expect(row.getByTestId("exchange-status")).toHaveText("Svarade");
  await expect(lastBotMessage(page)).toContainText(`Hej ${ekonomi.name}!`);
  await idle(page);
  // No card anywhere: not in the thread, not in Väntar på dig.
  await expect(page.getByTestId("approval-card")).toHaveCount(0);
  await expect(page.getByTestId("pending-count")).toHaveText(String(before));

  // Expanded: the question and the answer.
  await row.getByRole("button", { name: /frågade/ }).click();
  await expect(row.getByTestId("exchange-question")).toContainText("Hur många affärer i december?");
  await expect(row.getByTestId("exchange-answer")).toContainText("Din fråga var");
  await expect(row.getByTestId("exchange-context")).toHaveCount(0);

  // Martin owns both bots: the exchange view shows Sälj's steps, without a composer.
  await row.getByTestId("exchange-open").click();
  await expect(page).toHaveURL(/\/fraga\//);
  await expect(page.getByTestId("exchange-heading")).toHaveText(`${ekonomi.name} frågar ${salj.name}`);
  await expect(page.getByTestId("exchange-question-card")).toContainText("Hur många affärer i december?");
  await expect(page.getByTestId("exchange-steps").getByTestId("bot-message")).toContainText(`Hej ${ekonomi.name}!`);
  await expect(page.getByTestId("exchange-outcome").getByTestId("exchange-answer")).toContainText("Din fråga var");
  await expect(page.getByTestId("composer-input")).toHaveCount(0);

  // Sälj's own DM is untouched; the question is in its log, with a link back.
  await page.goto(`/bot/${salj.id}`);
  await expect(page.getByTestId("bot-message")).toHaveCount(0);
  await expect(page.getByTestId("exchange-row")).toHaveCount(0);
  const panel = await openDetails(page, "Aktivitet");
  await panel.getByTestId("exchange-direction").getByRole("radio", { name: "Fick frågor" }).click();
  const logRow = panel.getByTestId("exchange-log-row").first();
  await expect(logRow).toContainText(`Fråga från ${ekonomi.name}`);
  await expect(logRow).toContainText("Svarade");
  await logRow.locator("a").click();
  await expect(page).toHaveURL(/\/fraga\//);
});

test("the question's context (underlag) shows in the row, and the tools tab names ask_bot in Swedish", async ({ page }) => {
  const openai = await startFakeOpenAI();
  try {
    await signIn(page, "Martin");
    const modelId = await addToolModel(page.request, openai.baseUrl);
    const asker = await apiBot(page.request, "Kalkyl", modelId);
    const target = await apiBot(page.request, "Arkiv");
    await page.goto(`/bot/${asker.id}`);
    await send(
      page,
      `anropa ask_bot {"recipient":"${target.name}","question":"Vad kostade tryckeriet?","context":"Bokslut Q4, konto 5410"}`,
    );
    const row = lastExchangeRow(page);
    await expect(row).toHaveAttribute("data-status", "answered", { timeout: 20_000 });
    await row.getByRole("button", { name: /frågade/ }).click();
    await expect(row.getByTestId("exchange-question")).toHaveText("Vad kostade tryckeriet?");
    await expect(row.getByTestId("exchange-context")).toContainText("Bokslut Q4, konto 5410");
    await expect(row.getByTestId("exchange-answer")).toContainText(`Hej ${asker.name}!`);

    const panel = await openBotSettings(page, "Verktyg och appar");
    await openToolSection(panel.getByTestId("builtin-tools"));
    const tool = panel.locator('[data-testid="tool-item"][data-tool="ask_bot"]');
    await expect(tool).toContainText("Fråga en annan bot");
    await expect(tool).toContainText("Frågar en annan bot i teamet");
  } finally {
    await openai.close();
  }
});
