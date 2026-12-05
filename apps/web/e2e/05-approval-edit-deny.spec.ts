import { expect, test } from "@playwright/test";
import { lastBotMessage, openBot, openSettings, send, signIn } from "./helpers";

test("Ändra: the edited recipient is what gets sent", async ({ page }) => {
  await signIn(page, "Martin");
  await openBot(page, "Redaktören");

  await send(page, "mejla test@example.com ändrad mottagare");
  const card = page.getByTestId("approval-card").last();
  await expect(card).toHaveAttribute("data-status", "pending");
  await card.getByRole("button", { name: "Ändra" }).click();
  await card.getByLabel("Till").fill("andra@example.com");
  await card.getByRole("button", { name: "Tillåt med ändringarna" }).click();

  await expect(card).toHaveAttribute("data-status", "allowed_once");
  await expect(card.locator('[data-arg="to"]')).toContainText("andra@example.com");
  await expect(card.locator('[data-arg="to"]')).toContainText("Botens förslag: test@example.com");
  await expect(lastBotMessage(page)).toContainText("andra@example.com");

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

  await expect(card).toHaveAttribute("data-status", "denied");
  await expect(card).toContainText("Nekad");
  await expect(lastBotMessage(page)).toContainText("låter jag bli");
  await expect(page.getByTestId("pending-count")).toHaveText("0");

  const settings = await openSettings(page, "outbox");
  await expect(settings.getByTestId("outbox").or(settings.getByText("Utkorgen är tom."))).toBeVisible();
  await expect(settings.getByTestId("outbox-to").filter({ hasText: "nej@example.com" })).toHaveCount(0);
});
