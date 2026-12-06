import { expect, test } from "@playwright/test";
import { createBot, signIn, unique } from "./helpers";

test("search jumps straight to a hit far back in a long thread, then pages on in both directions", async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page, "Martin");
  await createBot(page, unique("Långtrådsboten"));
  const botId = page.url().split("/").pop()!;

  // 160 messages from Martin plus the bot's replies: several pages of 50.
  const N = 160;
  for (let i = 1; i <= N; i++) {
    const text = i === 2 ? "Fyrskeppet Finngrundet ligger på Djurgården" : `Rad ${i} i den långa tråden`;
    const res = await page.request.post(`/api/bots/${botId}/messages`, { data: { text } });
    expect(res.status()).toBe(201);
  }
  await expect(page.getByTestId("stop-button")).toBeHidden({ timeout: 60_000 });

  await page.reload();
  const transcript = page.getByTestId("transcript");
  await expect(transcript.getByText(`Rad ${N} i den långa tråden`, { exact: true })).toBeVisible();

  const pageRequests: string[] = [];
  page.on("request", (r) => {
    const u = new URL(r.url());
    if (u.pathname === `/api/bots/${botId}/messages`) pageRequests.push(u.search);
  });

  await page.getByTestId("search-toggle").click();
  await page.getByTestId("search-input").fill("Finngrundet");
  // The bot may quote the message in its answer (when it came in as steering): pick the
  // person's own message, not the quote.
  await page.getByTestId("search-result").filter({ hasText: "Finngrundet" }).filter({ hasNotText: "Du skrev" }).click();
  const hit = page.getByTestId("user-message").filter({ hasText: "Fyrskeppet Finngrundet" });
  await expect(hit).toBeInViewport();

  // One request around the hit, not a walk through every page in between.
  expect(pageRequests.filter((q) => q.includes("around="))).toHaveLength(1);
  expect(pageRequests.filter((q) => q.includes("before=")).length).toBeLessThanOrEqual(1);

  // The newest messages are not loaded now; the way back is offered.
  await expect(transcript.getByText(`Rad ${N} i den långa tråden`, { exact: true })).toHaveCount(0);
  await expect(page.getByTestId("show-latest")).toBeVisible();

  // Up: the very first message.
  const first = transcript.getByText("Rad 1 i den långa tråden", { exact: true });
  await expect
    .poll(async () => {
      await transcript.evaluate((el) => (el.scrollTop = 0));
      return first.count();
    }, { timeout: 15_000 })
    .toBe(1);

  // Down: newer pages (after=) until the end of the thread.
  const last = transcript.getByText(`Rad ${N} i den långa tråden`, { exact: true });
  await expect
    .poll(async () => {
      await transcript.evaluate((el) => (el.scrollTop = el.scrollHeight));
      return last.count();
    }, { timeout: 30_000 })
    .toBe(1);
  expect(pageRequests.some((q) => q.includes("after="))).toBe(true);
  await expect(page.getByTestId("show-latest")).toHaveCount(0);

  // At the end of the thread, new messages arrive live again.
  const res = await page.request.post(`/api/bots/${botId}/messages`, { data: { text: "Och en rad till efter hoppet" } });
  expect(res.status()).toBe(201);
  await expect(page.getByTestId("user-message").filter({ hasText: "Och en rad till efter hoppet" })).toBeVisible();
});
