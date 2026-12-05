import { expect, test } from "@playwright/test";
import { createBot, signIn, unique } from "./helpers";

test("keyboard only: move between bots, send, and decline an approval", async ({ page }) => {
  await signIn(page, "Martin");
  const name = unique("Tangentboten");
  await createBot(page, name);

  // Arrow keys move between the bots in the sidebar; Enter opens one.
  const links = page.getByTestId("own-bots").locator("a[data-bot-link]");
  await links.first().focus();
  await expect(links.first()).toBeFocused();
  const count = await links.count();
  for (let i = 0; i < count; i++) {
    if ((await page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? "")).startsWith(name)) break;
    await page.keyboard.press("ArrowDown");
  }
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("chat-title")).toHaveText(name);

  await page.getByTestId("composer-input").focus();
  await page.keyboard.type("mejla tangent@example.com hej");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("med en ny rad");
  await expect(page.getByTestId("composer-input")).toHaveValue("mejla tangent@example.com hej\nmed en ny rad");
  await page.keyboard.press("Enter");

  const card = page.getByTestId("approval-card").last();
  await expect(card).toHaveAttribute("data-status", "pending");
  const deny = card.getByRole("button", { name: "Neka" });
  for (let i = 0; i < 40 && !(await deny.evaluate((el) => el === document.activeElement)); i++) {
    await page.keyboard.press("Shift+Tab");
  }
  await expect(deny).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(card).toHaveAttribute("data-status", "denied");
});
