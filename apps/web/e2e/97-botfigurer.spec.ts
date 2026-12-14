import { expect, test } from "@playwright/test";
import { openBot, send, sidebarBot, signIn } from "./helpers";

const shots = process.env.SHOTS_DIR;

/** Bot figures: a face per shape, and while the bot works the body turns and the face or initial stays still. */
test("the figure picker shows a face per shape, and a working bot's figure turns", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await signIn(page, "Martin");

  // The picker in Ny bot: six figures and the initial.
  await page.getByTestId("new-bot").click();
  const dialog = page.getByRole("dialog", { name: "Ny bot" });
  for (const shape of ["circle", "square", "triangle", "hexagon", "star", "diamond"]) {
    await expect(dialog.locator(`[data-avatar-figure="${shape}"]`).first()).toBeVisible();
  }
  if (shots) await dialog.screenshot({ path: `${shots}/figurer-ljust.png` });
  await page.emulateMedia({ colorScheme: "dark" });
  if (shots) await dialog.screenshot({ path: `${shots}/figurer-morkt.png` });
  await page.keyboard.press("Escape");

  // Redaktören works on a long text: its figure in the sidebar and in the header turns.
  await openBot(page, "Redaktören");
  const row = sidebarBot(page, "Redaktören");
  await expect(row.locator("[data-working]")).toHaveCount(0);
  await send(page, `Läs det här: ${"ord ".repeat(2000)}`);
  const turning = row.locator("[data-working] g.figure-turn");
  await expect(turning).toHaveCount(1);
  await expect(page.getByTestId("chat-header").locator("[data-working] g.figure-turn")).toHaveCount(1);
  // Only the body turns: the face or initial is outside the turning group.
  expect(await turning.locator("text, circle, ellipse").count()).toBe(0);
  if (shots) await page.locator("nav, aside").first().screenshot({ path: `${shots}/figurer-arbetar.png` });

  await page.getByTestId("stop-button").click();
  await expect(row.locator("[data-working]")).toHaveCount(0);
});
