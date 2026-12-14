import { expect, test } from "@playwright/test";
import { closeRunInfo, lastBotMessage, openBot, openSettings, openSteps, send, signIn } from "./helpers";

test("Ändra: the edited recipient is what gets sent", async ({ page }) => {
  await signIn(page, "Martin");
  await openBot(page, "Redaktören");

  await send(page, "mejla test@example.com ändrad mottagare");
  const card = page.getByTestId("approval-card").last();
  await expect(card).toHaveAttribute("data-status", "pending");
  await card.getByRole("button", { name: "Ändra" }).click();
  await card.getByLabel("Till").fill("andra@example.com");
  await card.getByRole("button", { name: "Tillåt med ändringarna" }).click();

  await expect(lastBotMessage(page)).toContainText("andra@example.com");
  // The decided card is kept with the answer, under Visa info.
  const decided = (await openSteps(page, lastBotMessage(page))).getByTestId("approval-card");
  await expect(decided).toHaveAttribute("data-status", "allowed_once");
  await expect(decided.locator('[data-arg="to"]')).toContainText("andra@example.com");
  await expect(decided.locator('[data-arg="to"]')).toContainText("Botens förslag: test@example.com");
  await closeRunInfo(page);

  const settings = await openSettings(page, "outbox");
  const edited = settings.getByTestId("outbox-mail").filter({ hasText: "Ändrad mottagare" });
  await expect(edited).toHaveCount(1);
  await expect(edited.getByTestId("outbox-to")).toHaveText("andra@example.com");
});

test("Neka: nothing is sent and the bot acknowledges", async ({ page }) => {
  await signIn(page, "Martin");
  await openBot(page, "Redaktören");

  await send(page, "mejla nej@example.com det här ska inte skickas");
  const card = page.getByTestId("approval-card").last();
  await expect(card).toHaveAttribute("data-status", "pending");
  await card.getByRole("button", { name: "Neka" }).click();

  await expect(lastBotMessage(page)).toContainText("låter jag bli");
  const decided = (await openSteps(page, lastBotMessage(page))).getByTestId("approval-card");
  await expect(decided).toHaveAttribute("data-status", "denied");
  await expect(decided).toContainText("Nekad");
  await closeRunInfo(page);
  await expect(page.getByTestId("pending-count")).toHaveText("0");

  const settings = await openSettings(page, "outbox");
  await expect(settings.getByTestId("outbox").or(settings.getByText("Utkorgen är tom."))).toBeVisible();
  await expect(settings.getByTestId("outbox-to").filter({ hasText: "nej@example.com" })).toHaveCount(0);
});
