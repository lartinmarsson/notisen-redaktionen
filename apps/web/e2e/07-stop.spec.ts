import { expect, test } from "@playwright/test";
import { lastBotMessage, openBot, send, signIn } from "./helpers";

test("a message sent while the bot works steers the task, and Stopp stops it", async ({ page }) => {
  await signIn(page, "Martin");
  await openBot(page, "Redaktören");

  // ~2000 words: the demo model streams its echo for well over ten seconds.
  await send(page, `Läs det här: ${"ord ".repeat(2000)}`);
  const reply = lastBotMessage(page);
  await expect(reply).toHaveAttribute("data-status", "streaming");
  await expect(page.getByTestId("stop-button")).toBeVisible();

  await send(page, "Gör det kortare");
  await expect(page.getByTestId("user-message").last().getByTestId("steered-marker")).toBeVisible();

  await page.getByTestId("stop-button").click();
  await expect(lastBotMessage(page)).toHaveAttribute("data-status", "stopped");
  await expect(lastBotMessage(page).getByTestId("message-stopped")).toBeVisible();
  await expect(page.getByTestId("stop-button")).toBeHidden();
  await expect(page.getByTestId("status-line")).not.toContainText("Arbetar");

  // The marker is stored with the message (Message.steered): a reload still shows it.
  await page.reload();
  const steered = page.getByTestId("user-message").filter({ hasText: "Gör det kortare" }).last();
  await expect(steered.getByTestId("steered-marker")).toBeVisible();
  await expect(
    page.getByTestId("user-message").filter({ hasText: "Läs det här" }).last().getByTestId("steered-marker"),
  ).toHaveCount(0);
});
