import { expect, test } from "@playwright/test";
import { closeRunInfo, lastBotMessage, openBot, openSettings, openSteps, send, sidebarBot, signIn } from "./helpers";

test("allow once: card, Behöver dig, Väntar på dig, mail in Utkorg, decision kept on the card", async ({ page }) => {
  await signIn(page, "Martin");
  await openBot(page, "Redaktören");

  await send(page, "mejla test@example.com hej");
  const card = page.getByTestId("approval-card").last();
  await expect(card).toHaveAttribute("data-status", "pending");
  await expect(card.getByTestId("approval-summary")).toContainText("test@example.com");
  await expect(card.locator('[data-arg="to"]')).toHaveText("test@example.com");
  await expect(card.locator('[data-arg="subject"]')).toHaveText("Hej");
  await expect(card.locator('[data-arg="body"]')).toHaveText("Hej");

  await expect(sidebarBot(page, "Redaktören").getByTestId("needs-you")).toBeVisible();
  await expect(page.getByTestId("pending-count")).toHaveText("1");
  await expect(page.getByTestId("status-line")).toContainText(/godkännande/i);

  // The same card is listed under Väntar på dig.
  await page.getByTestId("pending-link").click();
  await expect(page.getByTestId("pending-list").getByTestId("approval-card")).toHaveCount(1);
  await page.goBack();
  await expect(page.getByTestId("chat-title")).toHaveText("Redaktören");

  await page.getByTestId("approval-card").last().getByRole("button", { name: "Tillåt en gång" }).click();
  await expect(lastBotMessage(page)).toContainText("Mejlet till test@example.com");
  // Decided and answered: the card is kept with the answer, under Visa info.
  const decided = (await openSteps(page, lastBotMessage(page))).getByTestId("approval-card");
  await expect(decided).toHaveAttribute("data-status", "allowed_once");
  await expect(decided).toContainText("Tillåten en gång");
  await expect(decided).toContainText("Utfört");
  await closeRunInfo(page);
  await expect(page.getByTestId("pending-count")).toHaveText("0");
  await expect(sidebarBot(page, "Redaktören").getByTestId("needs-you")).toHaveCount(0);

  const settings = await openSettings(page, "outbox");
  const mail = settings.getByTestId("outbox-mail").filter({ has: page.getByTestId("outbox-to").getByText("test@example.com", { exact: true }) });
  await expect(mail.first()).toBeVisible();
  await expect(mail.first()).toContainText("Hej");
});
