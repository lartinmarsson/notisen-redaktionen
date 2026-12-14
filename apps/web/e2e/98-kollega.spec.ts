import { expect, test } from "@playwright/test";
import { closeRunInfo, createBot, lastBotMessage, openSteps, runAnswers, send, sidebarBot, signIn, unique } from "./helpers";

const shots = process.env.SHOTS_DIR;

/**
 * The chat reads like a conversation with a colleague: what the bot did on the way is under the answer's
 * Visa info, a card stays only while it waits for you, and the bot "types" until the whole answer is there.
 */
test("steps are under Visa info, a decided card folds away, and the bot types until the whole answer comes", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.addInitScript(() => localStorage.setItem("stringer:live-replies", "off"));
  await signIn(page, "Martin");
  const name = unique("Kollegan");
  await createBot(page, name);
  const chat = page.getByTestId("transcript");

  // A tool call: no row in the chat, the row is in the answer's Visa info.
  await send(page, "kom ihåg att jag föredrar korta svar");
  await expect(lastBotMessage(page)).toContainText("lagt på minnet");
  await expect(runAnswers(page)).toHaveCount(1);
  await expect(chat.getByTestId("tool-row")).toHaveCount(0);
  await expect(chat.getByTestId("tool-group")).toHaveCount(0);
  const steps = await openSteps(page);
  await expect(steps.getByTestId("tool-row").filter({ hasText: "Kom ihåg" })).toHaveAttribute("data-outcome", "ok");
  if (shots) await page.screenshot({ path: `${shots}/kollega-visa-info-ljust.png` });
  await closeRunInfo(page);

  // A card that waits for you is in the chat, and the bot is not "typing" meanwhile.
  await send(page, "mejla test@example.com hej");
  const card = chat.getByTestId("approval-card");
  await expect(card).toHaveAttribute("data-status", "pending");
  await expect(chat.getByTestId("typing-bubble")).toHaveCount(0);
  if (shots) await page.screenshot({ path: `${shots}/kollega-kort-vantar-ljust.png` });
  await card.getByRole("button", { name: "Tillåt en gång" }).click();
  await expect(lastBotMessage(page)).toContainText("Mejlet till test@example.com");
  await expect(runAnswers(page)).toHaveCount(2);
  // Decided and answered: the card leaves the chat and is kept with the answer.
  await expect(chat.getByTestId("approval-card")).toHaveCount(0);
  const mailSteps = await openSteps(page);
  await expect(mailSteps.getByTestId("approval-card")).toHaveAttribute("data-status", "allowed_once");
  await expect(mailSteps.getByTestId("approval-card")).toContainText("Tillåten en gång");
  await closeRunInfo(page);

  // A long answer: three dots while the bot works, none of the text until it is done.
  await send(page, `Läs det här: ${"ord ".repeat(2000)}`);
  const reply = lastBotMessage(page);
  await expect(reply).toHaveAttribute("data-status", "streaming");
  await expect(reply.getByTestId("typing-bubble")).toBeVisible();
  await expect(reply.getByTestId("bot-bubble")).toHaveCount(0);
  await expect(reply).not.toContainText("ord ord");
  // One typing bubble, in the bot's own message; its figure turns there too.
  await expect(chat.getByTestId("typing-bubble")).toHaveCount(1);
  await expect(reply.locator("[data-working] g.figure-turn")).toHaveCount(1);
  if (shots) {
    await page.screenshot({ path: `${shots}/kollega-skriver-ljust.png` });
    await page.emulateMedia({ colorScheme: "dark" });
    await page.screenshot({ path: `${shots}/kollega-skriver-morkt.png` });
    await page.emulateMedia({ colorScheme: "light" });
  }
  await page.getByTestId("stop-button").click();
  await expect(lastBotMessage(page)).toHaveAttribute("data-status", "stopped");
  await expect(chat.getByTestId("typing-bubble")).toHaveCount(0);
  // Stopped: what it had written so far is shown.
  await expect(lastBotMessage(page).getByTestId("bot-bubble")).toContainText("ord ord");

  // A reload keeps the chat clean: still no rows or decided cards in it.
  await page.reload();
  await expect(lastBotMessage(page)).toHaveAttribute("data-status", "stopped");
  await expect(chat.getByTestId("tool-row")).toHaveCount(0);
  await expect(chat.getByTestId("approval-card")).toHaveCount(0);
  if (shots) {
    await page.screenshot({ path: `${shots}/kollega-chatt-ljust.png` });
    await page.emulateMedia({ colorScheme: "dark" });
    await page.screenshot({ path: `${shots}/kollega-chatt-morkt.png` });
  }
});

/** Byt namn och utseende: the label under the name and the figure can be changed where the name is. */
test("the rename dialog also changes the bot's label and figure", async ({ page }) => {
  await signIn(page, "Martin");
  const name = unique("Figurbytaren");
  await createBot(page, name);

  await sidebarBot(page, name).hover();
  await sidebarBot(page, name).getByRole("button", { name: `Fler val för ${name}` }).click();
  await page.getByRole("menuitem", { name: "Byt namn och utseende" }).click();
  const dialog = page.getByRole("dialog", { name: "Byt namn och utseende" });
  const save = dialog.getByRole("button", { name: "Spara" });
  await expect(save).toBeDisabled();
  await dialog.getByLabel("Etikett").fill("Företagsresearch");
  await expect(save).toBeEnabled();
  await dialog.getByRole("radio", { name: "Stjärna" }).click();
  if (shots) await dialog.screenshot({ path: `${shots}/kollega-byt-utseende.png` });
  await save.click();
  await expect(dialog).toHaveCount(0);
  await expect(sidebarBot(page, name)).toContainText("Företagsresearch");
  await expect(sidebarBot(page, name).locator('[data-avatar-figure="star"]')).toHaveCount(1);
  await expect(page.getByTestId("chat-header").locator('[data-avatar-figure="star"]')).toHaveCount(1);
});
