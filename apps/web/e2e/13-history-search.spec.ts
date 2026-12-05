import { expect, test } from "@playwright/test";
import { createBot, signIn, unique } from "./helpers";

test("older messages load when scrolling up, and thread search jumps to a hit", async ({ page }) => {
  await signIn(page, "Martin");
  await createBot(page, unique("Arkivboten"));
  const botId = page.url().split("/").pop()!;

  // 60 user messages (plus the bot's replies) — more than one page of 50.
  for (let i = 1; i <= 60; i++) {
    const text = i === 3 ? "Notera att ångbåten Bore avgår klockan sju" : `Meddelande nummer ${i}`;
    const res = await page.request.post(`/api/bots/${botId}/messages`, { data: { text } });
    expect(res.status()).toBe(201);
  }
  await expect(page.getByTestId("stop-button")).toBeHidden({ timeout: 30_000 });
  await page.reload();
  const first = page.getByTestId("transcript").getByText("Meddelande nummer 1", { exact: true });
  await expect(page.getByTestId("transcript").getByText("Meddelande nummer 60", { exact: true })).toBeVisible();
  await expect(first).toHaveCount(0);

  // Scroll to the top until the first message has been loaded.
  const transcript = page.getByTestId("transcript");
  await expect
    .poll(
      async () => {
        await transcript.evaluate((el) => (el.scrollTop = 0));
        return first.count();
      },
      { timeout: 15_000 },
    )
    .toBe(1);

  await page.reload();
  await page.getByTestId("search-toggle").click();
  await page.getByTestId("search-input").fill("ångbåten");
  await page.getByTestId("search-result").filter({ hasText: "Bore" }).first().click();
  await expect(page.getByTestId("user-message").filter({ hasText: "ångbåten Bore" })).toBeInViewport();
});
