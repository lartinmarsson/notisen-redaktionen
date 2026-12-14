import { expect, test } from "@playwright/test";
import { closeRunInfo, createBot, lastBotMessage, openBotSettings, openSteps, openToolSection, send, signIn, unique } from "./helpers";

test("Tillåt alltid stores the rule; switching back to Fråga varje gång brings the card back", async ({ page }) => {
  await signIn(page, "Martin");
  await createBot(page, unique("Mejlboten"));

  await send(page, "mejla a@example.com första");
  await page.getByTestId("approval-card").last().getByRole("button", { name: "Tillåt alltid" }).click();
  await expect(lastBotMessage(page)).toContainText("a@example.com");
  // Decided and answered: the card leaves the chat and is kept with the answer (Visa info).
  const chat = page.getByTestId("transcript");
  await expect(chat.getByTestId("approval-card")).toHaveCount(0);
  await expect((await openSteps(page, lastBotMessage(page))).getByTestId("approval-card")).toHaveAttribute("data-status", "allowed_always");
  await closeRunInfo(page);

  // The next mail goes without asking.
  await send(page, "mejla b@example.com andra");
  await expect(lastBotMessage(page)).toContainText("Mejlet till b@example.com");
  await expect(chat.getByTestId("approval-card")).toHaveCount(0);
  const sent = await openSteps(page, lastBotMessage(page));
  await expect(sent.getByTestId("approval-card")).toHaveCount(0);
  await expect(sent.getByTestId("tool-row").filter({ hasText: "Skicka e-post" })).toHaveAttribute("data-outcome", "ok");
  await closeRunInfo(page);

  const panel = await openBotSettings(page, "Verktyg och appar");
  await openToolSection(panel.getByTestId("builtin-tools"));
  const rule = panel.locator('[data-testid="tool-item"][data-tool="send_email"]').getByTestId("tool-rule");
  await expect(rule).toHaveValue("allow");
  await expect(rule.locator("option:checked")).toHaveText("Tillåt alltid");
  await rule.selectOption("ask");
  await expect(rule).toHaveValue("ask");
  await panel.getByTestId("close-details").click();

  await send(page, "mejla c@example.com tredje");
  const card = chat.getByTestId("approval-card");
  await expect(card).toHaveAttribute("data-status", "pending");
  await card.getByRole("button", { name: "Neka" }).click();
  await expect(lastBotMessage(page)).toContainText("låter jag bli");
  await expect((await openSteps(page, lastBotMessage(page))).getByTestId("approval-card")).toHaveAttribute("data-status", "denied");
});
