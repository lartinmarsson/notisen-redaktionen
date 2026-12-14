import { expect, test } from "@playwright/test";
import { createBot, lastBotMessage, openBotSettings, openToolSection, send, signIn, unique } from "./helpers";

test("Tillåt alltid stores the rule; switching back to Fråga varje gång brings the card back", async ({ page }) => {
  await signIn(page, "Martin");
  await createBot(page, unique("Mejlboten"));

  await send(page, "mejla a@example.com första");
  await page.getByTestId("approval-card").last().getByRole("button", { name: "Tillåt alltid" }).click();
  await expect(page.getByTestId("approval-card").last()).toHaveAttribute("data-status", "allowed_always");
  await expect(lastBotMessage(page)).toContainText("a@example.com");

  // The next mail goes without asking.
  await send(page, "mejla b@example.com andra");
  await expect(lastBotMessage(page)).toContainText("Mejlet till b@example.com");
  await expect(page.getByTestId("approval-card")).toHaveCount(1);
  await expect(page.getByTestId("tool-row").filter({ hasText: "Skicka e-post" }).last()).toHaveAttribute("data-outcome", "ok");

  const panel = await openBotSettings(page, "Verktyg och appar");
  await openToolSection(panel.getByTestId("builtin-tools"));
  const rule = panel.locator('[data-testid="tool-item"][data-tool="send_email"]').getByTestId("tool-rule");
  await expect(rule).toHaveValue("allow");
  await expect(rule.locator("option:checked")).toHaveText("Tillåt alltid");
  await rule.selectOption("ask");
  await expect(rule).toHaveValue("ask");
  await panel.getByTestId("close-details").click();

  await send(page, "mejla c@example.com tredje");
  await expect(page.getByTestId("approval-card")).toHaveCount(2);
  const card = page.getByTestId("approval-card").last();
  await expect(card).toHaveAttribute("data-status", "pending");
  await card.getByRole("button", { name: "Neka" }).click();
  await expect(card).toHaveAttribute("data-status", "denied");
});
