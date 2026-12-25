import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import type { BotsResponse, GroupResponse } from "@redaktionen/shared";
import { apiBot } from "./collab-helpers";
import { signIn } from "./helpers";

test("desktop keeps chat and group unread counts while unfocused, then acknowledges only the open thread", async ({ page }) => {
  await signIn(page, "Fredrik");
  const bot = await apiBot(page.request, "Olästa");
  const other = await apiBot(page.request, "Kollega");
  const response = await page.request.post("/api/groups", { data: { botIds: [bot.id, other.id] } });
  expect(response.status()).toBe(201);
  const { group } = await response.json() as GroupResponse;
  const { bots } = await (await page.request.get("/api/bots")).json() as BotsResponse;
  for (const b of bots) b.unreadCount = b.id === bot.id ? 2 : 0;
  group.unreadCount = 1;
  await page.routeWebSocket("**/ws", () => {});
  await page.route("**/api/bots", route => route.fulfill({ json: { bots } }));
  await page.route("**/api/groups", route => route.fulfill({ json: { groups: [group] } }));
  const read: string[] = [];
  for (const [thread, count] of [[`bots/${bot.id}`, 2], [`groups/${group.id}`, 1]] as const) {
    const threadId = randomUUID();
    const messages = Array.from({ length: count }, (_, i) => ({
      id: randomUUID(), threadId, senderType: "bot", senderBotId: bot.id, runId: null,
      text: `Svar ${i + 1}`, kind: "chat", status: "complete", files: [], createdAt: new Date().toISOString(),
    }));
    await page.route(url => url.pathname === `/api/${thread}/messages`, route => route.fulfill({
      json: { messages, runs: [], toolCalls: [], approvals: [], nextBefore: null, nextAfter: null },
    }));
    await page.route(`**/api/${thread}/read`, route => {
      read.push(thread);
      if (thread.startsWith("groups/")) {
        group.unreadCount = 0;
        return route.fulfill({ json: { group } });
      }
      bots.find(b => b.id === bot.id)!.unreadCount = 0;
      return route.fulfill({ json: { ok: true } });
    });
  }
  await page.addInitScript(() => {
    document.hasFocus = () => false;
    window.stringerBadge = { setUnread: count => { document.documentElement.dataset.badge = String(count); } };
  });
  const focus = () => page.evaluate(() => {
    document.hasFocus = () => true;
    window.dispatchEvent(new Event("focus"));
  });
  const badge = page.locator("html");
  await page.goto(`/bot/${bot.id}`);
  await expect(page.getByTestId("bot-message")).toHaveCount(2);
  await expect(badge).toHaveAttribute("data-badge", "3");
  expect(read).toEqual([]);
  await focus();
  await expect(badge).toHaveAttribute("data-badge", "1");
  expect(read).toEqual([`bots/${bot.id}`]);
  await page.goto(`/grupp/${group.id}`);
  await expect(page.getByTestId("group-view").getByTestId("bot-message")).toHaveCount(1);
  await expect(badge).toHaveAttribute("data-badge", "1");
  expect(read).toEqual([`bots/${bot.id}`]);
  await focus();
  await expect(badge).toHaveAttribute("data-badge", "0");
  expect(read).toEqual([`bots/${bot.id}`, `groups/${group.id}`]);
});
