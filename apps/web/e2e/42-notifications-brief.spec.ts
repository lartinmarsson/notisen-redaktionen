import { expect, type Page, test } from "@playwright/test";
import { idle } from "./collab-helpers";
import { lastBotMessage, openBot, openSettings, send, signIn } from "./helpers";
import { sendAndWait, workAllHours } from "./proactive-helpers";

/** Notifications (N-01, N-02), working hours (P-10) and the morning brief (P-08). */

async function readAll(page: Page) {
  await page.getByTestId("notification-bell").click();
  // Wait for the list itself: the button only shows once the unread ones are loaded.
  await expect(page.getByTestId("notification-list").or(page.getByText("Inga notiser än."))).toBeVisible();
  const all = page.getByTestId("notifications-read-all");
  if ((await page.getByTestId("notification-count").count()) > 0) await all.click();
  await expect(page.getByTestId("notification-count")).toHaveCount(0);
  await page.keyboard.press("Escape");
}

test("settings: working hours, kinds with approvals and errors locked on, per bot; the bell counts, links and marks read", async ({ page }) => {
  await signIn(page, "Fredrik");
  await workAllHours(page.request);
  await page.reload();
  await expect(page.getByTestId("notification-bell")).toBeVisible();

  // Settings, from the bell.
  await page.getByTestId("notification-bell").click();
  await page.getByTestId("notification-settings-link").click();
  const dialog = page.getByTestId("settings-dialog");
  const section = dialog.getByTestId("notifications-section");
  await expect(section).toBeVisible();

  // What cannot be turned off.
  for (const kind of ["approval", "run_failed", "routine_paused", "proactive_budget"]) {
    const row = section.locator(`[data-testid="notification-kind"][data-kind="${kind}"]`);
    await expect(row).toHaveAttribute("data-locked", "true");
    await expect(row.getByRole("switch")).toBeDisabled();
    await expect(row.getByRole("switch")).toHaveAttribute("aria-checked", "true");
    await expect(row).toContainText("Går inte att stänga av.");
  }
  const suggestion = section.locator('[data-testid="notification-kind"][data-kind="suggestion"]');
  await expect(suggestion.getByRole("switch")).toBeEnabled();
  await suggestion.getByRole("switch").click();
  await expect(suggestion.getByRole("switch")).toHaveAttribute("aria-checked", "false");
  await suggestion.getByRole("switch").click();
  await expect(suggestion.getByRole("switch")).toHaveAttribute("aria-checked", "true");

  // Working hours: Monday–Friday 08–17, then back to every hour (the suite runs at any time).
  const hours = section.getByTestId("work-hours");
  for (const d of [6, 7]) await hours.locator(`[data-testid="work-day"][data-day="${d}"]`).click();
  await hours.getByTestId("work-from").fill("08:00");
  await hours.getByTestId("work-to").fill("17:00");
  await hours.getByTestId("work-hours-save").click();
  await expect(hours.getByTestId("work-hours-save")).toHaveCount(0);
  const saved = (await (await page.request.get("/api/notifications/settings")).json()) as {
    settings: { workHours: { days: number[]; from: string; to: string } };
  };
  expect(saved.settings.workHours).toEqual({ days: [1, 2, 3, 4, 5], from: "08:00", to: "17:00" });
  // An end before the start is explained, not sent.
  await hours.getByTestId("work-to").fill("07:00");
  await expect(hours).toContainText("Arbetstiden måste sluta efter att den börjar.");
  await expect(hours.getByTestId("work-hours-save")).toBeDisabled();
  await workAllHours(page.request);

  // Per bot: suggestions off for the main bot only.
  const bot = section.getByTestId("bot-notification").filter({ hasText: "Redaktören" });
  await bot.getByTestId("bot-notification-toggle").click();
  await bot.locator('[data-testid="bot-notification-kind"][data-kind="suggestion"]').selectOption("off");
  await expect(bot).toContainText("1 egen inställning");
  await expect(bot.locator('[data-testid="bot-notification-kind"][data-kind="approval"]')).toHaveCount(0);
  await expect(bot).toContainText("Godkännanden och fel kommer alltid");
  await bot.locator('[data-testid="bot-notification-kind"][data-kind="suggestion"]').selectOption("inherit");
  await expect(bot).toContainText("Som för alla bots");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  // The bell: an approval notifies; the link leads to Väntar på dig and marks it read.
  await page.reload();
  await readAll(page);
  await openBot(page, "Redaktören");
  await send(page, "mejla notis@example.com hej");
  await expect(page.getByTestId("approval-card").last()).toHaveAttribute("data-status", "pending");
  await expect(page.getByTestId("notification-count")).toHaveText("1");
  await page.getByTestId("notification-bell").click();
  const note = page.getByTestId("notification").first();
  await expect(note).toHaveAttribute("data-kind", "approval");
  await expect(note).toHaveAttribute("data-read", "false");
  await note.getByTestId("notification-link").click();
  await expect(page).toHaveURL(/\/vantar$/);
  await expect(page.getByTestId("notification-count")).toHaveCount(0);
  await page.getByTestId("notification-bell").click();
  await expect(page.getByTestId("notification").first()).toHaveAttribute("data-read", "true");
  await page.keyboard.press("Escape");

  // Two more, then Markera alla som lästa.
  await openBot(page, "Redaktören");
  await page.getByTestId("approval-card").last().getByRole("button", { name: "Neka" }).click();
  await idle(page);
  await send(page, "mejla notis2@example.com hej");
  await expect(page.getByTestId("approval-card").last()).toHaveAttribute("data-status", "pending");
  await page.getByTestId("approval-card").last().getByRole("button", { name: "Neka" }).click();
  await idle(page);
  await send(page, "mejla notis3@example.com hej");
  await expect(page.getByTestId("notification-count")).toHaveText("2");
  await page.getByTestId("notification-bell").click();
  await page.getByTestId("notifications-read-all").click();
  await expect(page.getByTestId("notification-count")).toHaveCount(0);
  await expect(page.locator('[data-testid="notification"][data-read="false"]')).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.getByTestId("approval-card").last().getByRole("button", { name: "Neka" }).click();
  await idle(page);
});

test("morning brief: on, a time, Kör brief nu: its own card in the main bot's thread and a notification", async ({ page }) => {
  await signIn(page, "Kristoffer");
  await workAllHours(page.request);
  // A brief covers what happened since the last one: start from a clean slate, whatever earlier
  // tests did with Kristoffer's bots.
  expect((await page.request.post("/api/briefs/run")).status()).toBe(202);
  await expect
    .poll(async () => ((await (await page.request.get("/api/briefs")).json()) as { briefs: { status: string }[] }).briefs[0]?.status, {
      timeout: 20_000,
    })
    .toBe("done");
  await page.reload();
  await readAll(page);

  const dialog = await openSettings(page, "notifications");
  const brief = dialog.getByTestId("brief-settings");
  const enabled = brief.getByRole("switch", { name: "Morgonbrief" });
  if ((await enabled.getAttribute("aria-checked")) !== "true") await enabled.click();
  await expect(enabled).toHaveAttribute("aria-checked", "true");
  await brief.getByTestId("brief-time").fill("06:45");
  await brief.getByTestId("brief-time").blur();
  await expect(brief.getByTestId("brief-next")).toContainText("06:45");

  // Nothing has happened yet: a short brief from Redaktionen, as its own card.
  await brief.getByTestId("brief-run-now").click();
  await expect(page.getByText("Morgonbriefen är klar. Den finns i huvudbotens tråd.")).toBeVisible();
  await page.keyboard.press("Escape");
  await openBot(page, "Redaktören");
  const empty = page.getByTestId("brief-message").last();
  await expect(empty).toContainText("Inget nytt");
  await expect(empty.getByTestId("brief-text")).toContainText("God morgon!");
  // Counted from here: the brief is on at 07:00 by default, so a run that passes 07:00 gets a scheduled one too.
  const briefs = await page.getByTestId("brief-message").count();
  // Its notification too (it can land just after the card), then read.
  await expect(page.getByTestId("notification-count")).toHaveText("1");
  await readAll(page);

  // After some work: the main bot writes it in its thread.
  await sendAndWait(page, "Hej, vad händer i dag?");
  const again0 = await openSettings(page, "notifications");
  await again0.getByTestId("brief-settings").getByTestId("brief-run-now").click();
  await expect(page.getByText("Morgonbriefen skrivs nu. Den kommer i huvudbotens tråd.")).toBeVisible();
  await page.keyboard.press("Escape");
  const card = page.getByTestId("brief-message").last();
  await expect(card).toContainText("Skriven av huvudboten", { timeout: 20_000 });
  await expect(lastBotMessage(page)).toContainText("Här är din morgonbrief (demo)", { timeout: 20_000 });
  await idle(page);
  await expect(page.getByTestId("brief-message")).toHaveCount(briefs + 1);
  await expect(page.getByTestId("notification-count")).toHaveText("1");
  await page.getByTestId("notification-bell").click();
  const note = page.getByTestId("notification").first();
  await expect(note).toHaveAttribute("data-kind", "brief");
  await note.getByTestId("notification-link").click();
  await expect(page.getByTestId("chat-title")).toHaveText("Redaktören");

  // Off: no next time.
  const again = await openSettings(page, "notifications");
  await again.getByTestId("brief-settings").getByRole("switch", { name: "Morgonbrief" }).click();
  await expect(again.getByTestId("brief-next")).toHaveText("Avstängd.");
});
