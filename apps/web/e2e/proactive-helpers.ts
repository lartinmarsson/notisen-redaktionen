import { type APIRequestContext, expect, type Page } from "@playwright/test";
import { send } from "./helpers";

/**
 * Setup for the proactivity tests (milestone 4). Notifications are held outside the person's
 * working hours (P-10), and the suite runs at any hour and day: tests that look at the bell
 * first make every hour a working hour for the signed-in person.
 */
export async function workAllHours(request: APIRequestContext): Promise<void> {
  const res = await request.patch("/api/notifications/settings", {
    data: { workHours: { days: [1, 2, 3, 4, 5, 6, 7], from: "00:00", to: "23:59" } },
  });
  expect(res.status(), await res.text()).toBe(200);
}

/** Opens one of the person's bots from the drawer on a phone. */
export async function openBotOnPhone(page: Page, name: string): Promise<void> {
  await page.getByTestId("open-sidebar").click();
  const drawer = page.getByRole("dialog", { name: "Sidopanel" });
  await drawer.locator(`[data-testid="bot-row"][data-bot-name="${name}"] a[data-bot-link]`).first().click();
  await expect(drawer).toBeHidden();
  await expect(page.getByTestId("chat-title")).toHaveText(name);
}

/**
 * Sends a message and waits until its task is over: the run line under the answer appears only
 * when the run has ended (the stop button alone can still be hidden before the run starts).
 */
export async function sendAndWait(page: Page, text: string): Promise<void> {
  const before = await page.getByTestId("run-info").count();
  await send(page, text);
  await expect(page.getByTestId("run-info")).toHaveCount(before + 1, { timeout: 20_000 });
}
