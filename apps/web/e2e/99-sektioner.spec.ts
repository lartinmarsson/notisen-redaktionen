import { expect, type Page, test } from "@playwright/test";
import { createBot, sidebarBot, signIn, unique } from "./helpers";

/** Sections: the person's own headings for sorting their bots in the sidebar. */

const section = (page: Page, name: string) => page.locator(`[data-testid="bot-section"][data-section-name="${name}"]`);
const rowIn = (page: Page, sectionName: string, botName: string) =>
  section(page, sectionName).locator(`[data-testid="bot-row"][data-bot-name="${botName}"]`);

async function nameSection(page: Page, title: string, name: string, button: string) {
  const dialog = page.getByRole("dialog", { name: title });
  await dialog.getByTestId("section-name").fill(name);
  await dialog.getByRole("button", { name: button }).click();
  await expect(dialog).toBeHidden();
}

test("sections: created by right-clicking the menu, bots are moved in, headings fold, are renamed, reordered and removed", async ({ page }) => {
  const first = unique("Redaktionen");
  const second = unique("Finans");
  const botA = unique("Reportern");
  const botB = unique("Kassören");
  await signIn(page, "Martin");
  await createBot(page, botA);
  await createBot(page, botB);

  // Right-click on the menu itself, not on a bot: Skapa sektion.
  await page.getByTestId("own-bots-area").getByRole("heading", { name: "Mina bots" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Skapa sektion" }).click();
  await nameSection(page, "Skapa sektion", first, "Skapa");
  await expect(section(page, first)).toBeVisible();
  await expect(section(page, first).getByTestId("bot-section-empty")).toBeVisible();

  // Right-click on a bot gives the bot's own menu (and only that one): Flytta till sektion.
  await sidebarBot(page, botA).click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Byt namn och utseende" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Skapa sektion" })).toHaveCount(0);
  await page.getByTestId("bot-menu-section").click();
  await page.getByRole("menuitem", { name: first }).click();
  await expect(rowIn(page, first, botA)).toBeVisible();
  await expect(sidebarBot(page, botA)).toHaveCount(0);
  await expect(section(page, first).getByTestId("bot-section-empty")).toHaveCount(0);

  // From a bot's "…": a new section with the bot in it at once.
  await sidebarBot(page, botB).hover();
  await sidebarBot(page, botB).getByRole("button", { name: `Fler val för ${botB}` }).click();
  await page.getByTestId("bot-menu-section").click();
  await page.getByRole("menuitem", { name: "Ny sektion …" }).click();
  await nameSection(page, "Skapa sektion", second, "Skapa");
  await expect(rowIn(page, second, botB)).toBeVisible();

  // A name is used once.
  await page.getByTestId("sidebar-empty-area").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Skapa sektion" }).click();
  const again = page.getByRole("dialog", { name: "Skapa sektion" });
  await again.getByTestId("section-name").fill(first.toUpperCase());
  await again.getByRole("button", { name: "Skapa" }).click();
  await expect(again.getByText("Du har redan en sektion som heter")).toBeVisible();
  await again.getByRole("button", { name: "Avbryt" }).click();

  // Folding hides the bots and is remembered; the section with the bot you are in stays open.
  await page.getByTestId("board-link").click();
  await section(page, first).getByTestId("bot-section-toggle").click();
  await expect(rowIn(page, first, botA)).toHaveCount(0);
  await page.reload();
  await expect(section(page, first)).toBeVisible();
  await expect(rowIn(page, first, botA)).toHaveCount(0);
  await expect(rowIn(page, second, botB)).toBeVisible();
  await section(page, first).getByTestId("bot-section-toggle").click();
  await rowIn(page, first, botA).locator("a[data-bot-link]").click();
  await expect(page.getByTestId("chat-title")).toHaveText(botA);
  await section(page, first).getByTestId("bot-section-toggle").click();
  await expect(rowIn(page, first, botA)).toBeVisible();
  await section(page, first).getByTestId("bot-section-toggle").click();

  // Rename, reorder, and take a bot out again.
  const renamed = unique("Nyheter");
  await section(page, first).getByTestId("bot-section-toggle").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Byt namn" }).click();
  await nameSection(page, "Byt namn på sektionen", renamed, "Spara");
  await expect(rowIn(page, renamed, botA)).toBeVisible();

  const order = async () => (await page.getByTestId("bot-section").evaluateAll((els) => els.map((e) => e.getAttribute("data-section-name")))) as string[];
  const before = await order();
  expect(before.indexOf(renamed)).toBeLessThan(before.indexOf(second));
  await section(page, second).hover();
  await section(page, second).getByTestId("bot-section-menu").click();
  await page.getByRole("menuitem", { name: "Flytta upp" }).click();
  await expect.poll(async () => (await order()).indexOf(second)).toBeLessThan(before.indexOf(second));

  await rowIn(page, second, botB).click({ button: "right" });
  await page.getByTestId("bot-menu-section").click();
  await page.getByRole("menuitem", { name: "Ingen sektion" }).click();
  await expect(sidebarBot(page, botB)).toBeVisible();

  if (process.env.SHOTS_DIR) await page.screenshot({ path: `${process.env.SHOTS_DIR}/sektioner.png` });

  // Removing a section leaves its bots.
  await section(page, renamed).getByTestId("bot-section-toggle").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Ta bort sektionen" }).click();
  await expect(section(page, renamed)).toHaveCount(0);
  await expect(sidebarBot(page, botA)).toBeVisible();
  await section(page, second).getByTestId("bot-section-toggle").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Ta bort sektionen" }).click();
  await expect(section(page, second)).toHaveCount(0);
});
