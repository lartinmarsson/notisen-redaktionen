import { type APIRequestContext, expect, type Page } from "@playwright/test";
import { createBotOnModel } from "./connector-helpers";
import { unique } from "./helpers";

/**
 * Setup for the bot-asks-bot tests ("fråga bot"). Bots are created through the hub's API on
 * the default model (the demo model) unless a model id is given; everything asserted on goes
 * through the UI.
 */
export async function apiBot(request: APIRequestContext, prefix: string, modelId?: string): Promise<{ id: string; name: string }> {
  const name = unique(prefix);
  if (modelId) return { id: await createBotOnModel(request, name, modelId), name };
  let res = await request.post("/api/bots", { data: { name } });
  if (res.status() === 409) {
    // Martin (admin) creates many bots in the suite: raise the per-person cap.
    expect((await request.patch("/api/admin/settings", { data: { botCapPerUser: 100 } })).status()).toBe(200);
    res = await request.post("/api/bots", { data: { name } });
  }
  expect(res.status(), await res.text()).toBe(201);
  return { id: ((await res.json()) as { bot: { id: string } }).bot.id, name };
}

/** The newest question to another bot in the open thread. */
export function lastExchangeRow(page: Page) {
  return page.getByTestId("exchange-row").last();
}

/** The colleague's question card in Väntar på dig, by the question's text. */
export function askCard(page: Page, question: string) {
  return page.getByTestId("pending-list").getByTestId("ask-permission-card").filter({ hasText: question });
}

/** Waits until the bot's run is over (no stop button). */
export async function idle(page: Page) {
  await expect(page.getByTestId("stop-button")).toBeHidden({ timeout: 20_000 });
}
