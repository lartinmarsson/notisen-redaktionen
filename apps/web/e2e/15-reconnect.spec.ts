import { expect, test } from "@playwright/test";
import { createBot, signIn, unique } from "./helpers";
import { killHub, waitForHub } from "./hub-control";

test("after a hub restart the banner shows, a message sent meanwhile appears on reconnect, and the banner goes", async ({
  page,
  context,
}) => {
  test.setTimeout(120_000);
  await signIn(page, "Martin");
  const name = unique("Omstartsboten");
  await createBot(page, name);
  const botId = page.url().split("/").pop()!;
  const banner = page.getByTestId("connection-banner");
  await expect(banner).toHaveCount(0);

  const oldPid = await killHub();
  await expect(banner).toBeVisible();
  await expect(banner).toContainText("Anslutningen till Hubben bröts");

  // Keep this tab disconnected while the hub comes back, so the next message is one it misses.
  await context.setOffline(true);
  await waitForHub(oldPid);
  const missed = "Det här skrevs medan fliken var frånkopplad";
  const res = await context.request.post(`/api/bots/${botId}/messages`, { data: { text: missed } });
  expect(res.status()).toBe(201);
  await page.waitForTimeout(1_500);
  await expect(page.getByTestId("transcript").getByText(missed)).toHaveCount(0);
  await expect(banner).toBeVisible();

  await context.setOffline(false);
  await expect(page.getByTestId("user-message").filter({ hasText: missed })).toBeVisible({ timeout: 40_000 });
  await expect(page.getByTestId("bot-message").last()).toContainText(missed, { timeout: 20_000 });
  await expect(banner).toHaveCount(0);
});
