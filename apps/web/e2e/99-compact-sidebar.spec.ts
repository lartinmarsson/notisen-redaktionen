import { expect, test } from "@playwright/test";
import { apiBot } from "./collab-helpers";
import { signIn } from "./helpers";

test("compact sidebar keeps the count and opens search directly below the header", async ({ page }) => {
  await signIn(page, "Martin");
  const bot = await apiBot(page.request, "Företagsreportern");
  const other = await apiBot(page.request, "Nyhetsbevakare");
  await page.goto("/bot/" + bot.id);
  const sidebar = page.getByRole("complementary", { name: "Sidopanel" });
  const picker = page.getByRole("combobox", { name: "Sök bot eller grupp" });
  const search = sidebar.getByTestId("quick-switch");
  const row = sidebar.locator(`[data-bot-name="${bot.name}"]`);
  await expect(row).toBeVisible();
  await expect(sidebar.getByText("Mina bots", { exact: true })).toHaveCount(0);
  await expect(picker).toBeHidden();
  await expect(sidebar.getByTestId("pending-count")).toHaveText(/^\d+$/);
  for (const width of [1440, 900]) {
    await page.setViewportSize({ width, height: 860 });
    const box = (await sidebar.boundingBox())!;
    const board = (await sidebar.getByTestId("board-link").boundingBox())!;
    const inbox = (await sidebar.getByTestId("pending-link").boundingBox())!;
    const icon = (await search.boundingBox())!;
    const bell = (await sidebar.getByTestId("notification-bell").boundingBox())!;
    expect(board.y).toBe(inbox.y);
    expect(board.x + board.width).toBeLessThanOrEqual(inbox.x);
    expect(inbox.x + inbox.width).toBeLessThanOrEqual(box.x + box.width);
    expect(icon.y).toBe(bell.y);
    expect(Math.abs(icon.x - bell.x)).toBeLessThan(42);
    expect((await row.boundingBox())!.height).toBeLessThan(56);
    expect(await sidebar.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await search.click();
    await expect(picker).toBeFocused();
    const field = (await picker.boundingBox())!;
    expect(field.y).toBeGreaterThanOrEqual(icon.y + icon.height);
    expect(field.y).toBeLessThan(icon.y + icon.height + 24);
    expect(field.x + field.width).toBeLessThan(box.x + box.width);
    await picker.press("Escape");
    await expect(picker).toBeHidden();
    await expect(search).toBeFocused();
  }
  await search.click();
  await picker.fill(other.name);
  await page.getByRole("option", { name: new RegExp(other.name) }).click();
  await expect(page.getByTestId("chat-title")).toHaveText(other.name);
  await expect(picker).toBeHidden();
});
