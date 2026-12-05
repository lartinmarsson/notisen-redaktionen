import { expect, test } from "@playwright/test";
import { createBot, openBot, sidebarBot, signIn, unique } from "./helpers";

test("replies that arrive while another thread is open count as unread; opening the thread clears it", async ({ page }) => {
  await signIn(page, "Martin");
  const name = unique("Olästboten");
  await createBot(page, name);

  const botId = page.url().split("/").pop()!;
  await openBot(page, "Redaktören");

  // A message to the bot from elsewhere (e.g. another device): the reply arrives while
  // this tab shows a different thread.
  const res = await page.request.post(`/api/bots/${botId}/messages`, { data: { text: "Svara när du kan" } });
  expect(res.status()).toBe(201);

  const row = sidebarBot(page, name);
  await expect(row.getByTestId("unread-count")).toBeVisible({ timeout: 20_000 });

  await openBot(page, name);
  await expect(row.getByTestId("unread-count")).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId("chat-title")).toHaveText(name);
  await expect(sidebarBot(page, name).getByTestId("unread-count")).toHaveCount(0);
});
