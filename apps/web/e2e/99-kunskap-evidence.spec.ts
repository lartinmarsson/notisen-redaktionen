import { expect, test } from "@playwright/test";
import { join } from "node:path";
import { apiBot } from "./collab-helpers";
import { openDetails, runAnswers, send, signIn } from "./helpers";

test("Kunskap shows answer feedback only in the bot’s expanded memory details", async ({ page }) => {
  await signIn(page, "Martin");
  const bot = await apiBot(page.request, "Lokalredaktör");
  const configured = await page.request.patch(`/api/bots/${bot.id}`, { data: { smartMemory: true } });
  expect(configured.ok()).toBe(true);
  const text = "Vinterfestivalen hålls på Stortorget.";
  const saved = await page.request.post("/api/memory", { data: { botId: bot.id, scope: "bot", text } });
  expect(saved.status()).toBe(201);

  // The local demo model uses the normal private run and feedback paths.
  await page.goto(`/bot/${bot.id}`);
  await expect(page.getByTestId("chat-title")).toHaveText(bot.name);
  await send(page, "Var hålls Vinterfestivalen?");
  const answer = runAnswers(page).last();
  await expect(answer).toHaveAttribute("data-status", "complete");
  await answer.hover();
  const vote = answer.getByRole("button", { name: "Bra svar", exact: true });
  await vote.click();
  await expect(vote).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("transcript").getByTestId("memory-evidence")).toHaveCount(0);

  const panel = await openDetails(page, "Kunskap");
  const note = panel.getByTestId("memory-bot").getByTestId("memory-note").filter({ hasText: text });
  await expect(note).toBeVisible();
  const evidence = note.getByTestId("memory-evidence");
  await expect(evidence).toBeHidden();
  await note.getByTestId("memory-created-by").click();
  await expect(evidence).toBeVisible();
  await expect(evidence).toContainText(/Med i 1 svar · 1 positiv[at] · 0 negativa/);
  await expect(evidence).toContainText("Omdömen gäller hela svaret");
  if (process.env.SHOTS_DIR) await panel.screenshot({ path: join(process.env.SHOTS_DIR, "kunskap-omdomen.png") });
  await note.getByTestId("memory-created-by").click();
  await expect(evidence).toBeHidden();
});
