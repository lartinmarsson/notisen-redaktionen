import { expect, test } from "@playwright/test";
import { lastBotMessage, send, sidebarBot, signIn } from "./helpers";

test("Martin signs in, sees typing dots and gets his default bot's reply all at once", async ({ page }) => {
  await signIn(page, "Martin", { expectNotice: true });

  await expect(sidebarBot(page, "Redaktören")).toBeVisible();
  await expect(page.getByTestId("chat-title")).toHaveText("Redaktören");

  // A long message makes the demo model's echo take a few seconds: the bot "types" meanwhile.
  const text = `Hej! ${"Det här är ett test av strömningen. ".repeat(40)}`;
  await send(page, text);

  const reply = lastBotMessage(page);
  await expect(reply).toHaveAttribute("data-status", "streaming");
  await expect(reply.getByTestId("typing-bubble")).toBeVisible();
  await expect(reply.getByTestId("bot-bubble")).toHaveCount(0);
  await expect(reply).not.toContainText("Du skrev");
  await expect(page.getByTestId("stop-button")).toBeVisible();

  await expect(reply).toHaveAttribute("data-status", "complete", { timeout: 20_000 });
  await expect(reply.getByTestId("typing-bubble")).toHaveCount(0);
  await expect(reply).toContainText("Du skrev");
  await expect(page.getByTestId("stop-button")).toBeHidden();

  // Reply to the bot's message: the quote travels with the new message.
  await reply.hover();
  await reply.getByRole("button", { name: "Svara på meddelandet" }).click();
  await expect(page.getByTestId("reply-preview")).toContainText("Du skrev");
  await send(page, "Kortare, tack");
  await expect(page.getByTestId("user-message").last().getByTestId("reply-quote")).toContainText("Du skrev");

  // Thumbs down with a comment: the bot asks a follow-up question.
  await expect(lastBotMessage(page)).toContainText("Kortare, tack");
  await expect(lastBotMessage(page)).toHaveAttribute("data-status", "complete");
  const target = page.getByTestId("bot-message").filter({ hasText: "Kortare, tack" }).last();
  await target.hover();
  await target.getByRole("button", { name: "Dåligt svar" }).click();
  await target.getByLabel("Vad var fel? (valfritt)").fill("För långt");
  await target.getByRole("button", { name: "Skicka omdöme" }).click();
  await expect(target.getByRole("button", { name: "Dåligt svar" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("bot-message").last()).toContainText("Vad blev fel?");
});
