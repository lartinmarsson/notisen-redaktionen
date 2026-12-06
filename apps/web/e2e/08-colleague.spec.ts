import { expect, test } from "@playwright/test";
import { createBot, newSignedInPage, unique } from "./helpers";

test("a colleague sees only the public profile and cannot open the thread", async ({ browser }) => {
  // Make sure Martin's bot exists and has a label.
  const martin = await newSignedInPage(browser, "Martin");
  await martin.context.close();

  const { context, page } = await newSignedInPage(browser, "Fredrik");
  const colleagues = page.getByTestId("colleague-bots");
  const row = colleagues.getByTestId("colleague-bot-row").filter({ hasText: "Martin" }).filter({ hasText: "Redaktören" });
  await expect(row).toBeVisible();
  await row.locator("a").click();

  const profile = page.getByTestId("public-bot");
  await expect(profile).toBeVisible();
  await expect(profile).toContainText("Martins bot");
  await expect(profile).toContainText("Status");
  await expect(page.getByTestId("composer-input")).toHaveCount(0);
  await expect(page.getByTestId("transcript")).toHaveCount(0);

  const botId = page.url().split("/").pop()!;
  const res = await page.request.get(`/api/bots/${botId}/messages`);
  expect(res.status()).toBe(403);
  const runs = await page.request.get(`/api/bots/${botId}/runs`);
  expect(runs.status()).toBe(403);
  await context.close();
});

test("when an owner archives a bot it leaves colleagues' lists live, and comes back when unarchived", async ({ browser }) => {
  const martin = await newSignedInPage(browser, "Martin");
  const name = unique("Delad bot");
  await createBot(martin.page, name);
  const botId = martin.page.url().split("/").pop()!;

  const fredrik = await newSignedInPage(browser, "Fredrik");
  const row = fredrik.page.getByTestId("colleague-bot-row").filter({ hasText: name });
  await expect(row).toBeVisible();

  // The list is updated from bot.public_updated (BotPublic.archived), not by refetching it.
  const refetches: string[] = [];
  fredrik.page.on("request", (r) => {
    if (new URL(r.url()).pathname === "/api/bots/colleagues") refetches.push(r.url());
  });

  expect((await martin.page.request.post(`/api/bots/${botId}/archive`)).status()).toBe(200);
  await expect(row).toHaveCount(0);
  expect((await martin.page.request.post(`/api/bots/${botId}/unarchive`)).status()).toBe(200);
  await expect(row).toBeVisible();
  expect(refetches).toEqual([]);

  await martin.context.close();
  await fredrik.context.close();
});
