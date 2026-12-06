import { expect, test } from "@playwright/test";
import { lastBotMessage, PHONE, send, signIn } from "./helpers";
import { workAllHours } from "./proactive-helpers";

test.use(PHONE);

test("on a phone: sidebar drawer, send, approve with a thumb-sized button", async ({ page }) => {
  await signIn(page, "Kristoffer");
  // Kristoffer's first test: from here on his notifications are delivered at once, never held
  // outside working hours (on a weekend run) and released mid-test by the hub's scheduler later
  // (42 counts his notifications).
  await workAllHours(page.request);
  await expect(page.getByTestId("own-bots")).toBeHidden();

  await page.getByTestId("open-sidebar").click();
  const drawer = page.getByRole("dialog", { name: "Sidopanel" });
  await expect(drawer).toBeVisible();
  await drawer.locator('[data-testid="bot-row"][data-bot-name="Redaktören"] a').click();
  await expect(drawer).toBeHidden();
  await expect(page.getByTestId("chat-title")).toHaveText("Redaktören");

  await send(page, "Hej från mobilen");
  await expect(lastBotMessage(page)).toHaveAttribute("data-status", "complete");

  await send(page, "mejla mobil@example.com hej");
  const card = page.getByTestId("approval-card").last();
  await expect(card).toHaveAttribute("data-status", "pending");
  const allow = card.getByRole("button", { name: "Tillåt en gång" });
  const deny = card.getByRole("button", { name: "Neka" });
  const [a, d] = [await allow.boundingBox(), await deny.boundingBox()];
  expect(a!.height).toBeGreaterThanOrEqual(44);
  expect(d!.height).toBe(a!.height);
  expect(d!.width).toBeCloseTo(a!.width, 0);
  await allow.tap();
  await expect(card).toHaveAttribute("data-status", "allowed_once");
  await expect(lastBotMessage(page)).toContainText("mobil@example.com");
});
