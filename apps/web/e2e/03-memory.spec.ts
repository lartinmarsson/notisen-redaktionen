import { expect, test } from "@playwright/test";
import { closeRunInfo, lastBotMessage, openBot, openDetails, openSteps, send, signIn } from "./helpers";

test("a remembered fact shows up under Minne with its source, and can be edited and deleted", async ({ page }) => {
  await signIn(page, "Martin");
  await openBot(page, "Redaktören");

  await send(page, "kom ihåg att jag föredrar korta svar");
  await expect(lastBotMessage(page)).toContainText("lagt på minnet");
  // What the bot did is with the answer (Visa info), not in the chat.
  const steps = await openSteps(page, lastBotMessage(page));
  await expect(steps.getByTestId("tool-row").filter({ hasText: "Kom ihåg" })).toHaveAttribute("data-outcome", "ok");
  await closeRunInfo(page);

  const panel = await openDetails(page, "Kunskap");
  const note = panel.getByTestId("memory-bot").getByTestId("memory-note").filter({ hasText: "Jag föredrar korta svar" });
  await expect(panel.getByTestId("memory-user").filter({ hasText: "Jag föredrar korta svar" })).toHaveCount(0);
  await expect(note).toBeVisible();
  await expect(note.getByTestId("memory-source")).toContainText("kom ihåg att jag föredrar korta svar");

  await note.getByRole("button", { name: /^Ändra/ }).click();
  await panel.getByLabel("Anteckningens text").fill("Jag föredrar mycket korta svar");
  await panel.getByRole("button", { name: "Spara", exact: true }).click();
  const edited = panel.getByTestId("memory-note").filter({ hasText: "Jag föredrar mycket korta svar" });
  await expect(edited).toBeVisible();

  await edited.getByRole("button", { name: /^Radera/ }).click();
  await edited.getByRole("button", { name: "Radera", exact: true }).click();
  await expect(panel.getByTestId("memory-note").filter({ hasText: "korta svar" })).toHaveCount(0);
});
