import { type APIRequestContext, expect, type Locator, type Page } from "@playwright/test";
import { lastBotMessage, send } from "./helpers";

/** Setup for the browser, live view and vault tests (milestone 5). */

export async function enableBrowser(request: APIRequestContext, botId: string, on = true): Promise<void> {
  const res = await request.patch(`/api/bots/${botId}`, { data: { browserEnabled: on } });
  expect(res.status(), await res.text()).toBe(200);
}

/**
 * "Logga ut från sajten" for the signed-in person. Since M8 C a Klar on a login hand-over marks the site in the
 * database (G-08) until the owner logs out: every later bot action there would ask, in later specs too.
 * Every test that presses Klar calls this when it ends.
 */
export async function logOutOfSite(request: APIRequestContext, site: string): Promise<void> {
  const res = await request.post("/api/browser/profile/logout", { data: { domain: site } });
  expect(res.status(), await res.text()).toBe(200);
}

/** Waits until the bot's run is over (no stop button). */
export async function settled(page: Page): Promise<void> {
  await expect(page.getByTestId("stop-button")).toBeHidden({ timeout: 30_000 });
}

/**
 * "läs sidan" and the refs on the page as the bot got them (the demo model quotes the outline):
 * ref("link", "Kontakt") → "e9".
 */
export async function readPage(page: Page): Promise<(role: string, name: string) => string> {
  const before = await page.getByTestId("bot-message").count();
  await send(page, "läs sidan");
  await expect(page.getByTestId("bot-message")).toHaveCount(before + 1, { timeout: 30_000 });
  const msg = lastBotMessage(page);
  await expect(msg).toContainText("Så här ser sidan ut");
  await settled(page);
  const text = (await msg.textContent()) ?? "";
  return (role, name) => {
    const m = new RegExp(`${role} "${name}"[^\\n]*?\\[ref=([a-z0-9]+)\\]`, "i").exec(text);
    if (!m) throw new Error(`No ${role} "${name}" in the outline:\n${text}`);
    return m[1]!;
  };
}

/** Opens a page in the bot's browser (a read: no card) and waits for the reply. */
export async function openInBrowser(page: Page, url: string): Promise<void> {
  const before = await page.getByTestId("bot-message").count();
  await send(page, `öppna ${url}`);
  await expect(page.getByTestId("bot-message")).toHaveCount(before + 1, { timeout: 30_000 });
  await settled(page);
}

/** The newest card in the thread that is a browser card. */
export function browserCard(page: Page): Locator {
  return page.getByTestId("approval-card").filter({ has: page.getByTestId("browser-approval") }).last();
}
