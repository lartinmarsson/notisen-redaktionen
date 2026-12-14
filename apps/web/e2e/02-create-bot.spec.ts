import { expect, test } from "@playwright/test";
import { openProfile, sidebarBot, signIn, unique } from "./helpers";

test("create a bot, rename it, and its profile persists after reload", async ({ page }) => {
  await signIn(page, "Martin");
  const name = unique("Bevakaren");

  await page.getByTestId("new-bot").click();
  const dialog = page.getByRole("dialog", { name: "Ny bot" });
  await dialog.getByLabel("Namn").fill(name);
  await dialog.getByRole("radio", { name: "Stjärna" }).click();
  await dialog.getByRole("radio", { name: "Färg #0F766E" }).click();
  await dialog.getByRole("button", { name: "Skapa" }).click();

  await expect(page.getByTestId("chat-title")).toHaveText(name);
  await expect(page).toHaveURL(/\/bot\/[0-9a-f-]{36}$/);
  const start = page.getByTestId("empty-thread-hint");
  await expect(start).toContainText(`${name} är redo`);
  await start.getByRole("button", { name: /Gör research/ }).click();
  await expect(page.getByTestId("composer-input")).toHaveValue(/Jämför aktuella källor/);
  await expect(start).toBeVisible();
  await expect(sidebarBot(page, name)).toBeVisible();

  // Rename from the bot's "…" menu in the sidebar.
  const renamed = unique("Omvärldsbevakaren");
  await sidebarBot(page, name).hover();
  await sidebarBot(page, name).getByRole("button", { name: `Fler val för ${name}` }).click();
  await page.getByRole("menuitem", { name: "Byt namn" }).click();
  const rename = page.getByRole("dialog", { name: "Byt namn" });
  await rename.getByLabel("Namn").fill(renamed);
  await rename.getByRole("button", { name: "Spara" }).click();
  await expect(sidebarBot(page, renamed)).toBeVisible();
  await expect(page.getByTestId("chat-title")).toHaveText(renamed);

  // Label, area and instructions in the details panel (Översikt → Ändra).
  const panel = await openProfile(page);
  await panel.getByLabel("Etikett").fill("Nyhetsbevakning");
  await panel.getByLabel("Område").fill("Lokala nyheter i Norrbotten");
  await panel.getByLabel("Instruktioner").fill("Svara alltid kort.\nLänka källor.");
  await panel.getByTestId("save-profile").click();
  // Saved: back to Översikt, which shows the new area and instructions.
  await expect(panel.getByTestId("overview-area")).toHaveText("Lokala nyheter i Norrbotten");
  await expect(panel.getByTestId("overview-instructions")).toContainText("Svara alltid kort.");

  await page.reload();
  await expect(page.getByTestId("chat-title")).toHaveText(renamed);
  const again = await openProfile(page);
  await expect(again.getByLabel("Etikett")).toHaveValue("Nyhetsbevakning");
  await expect(again.getByLabel("Område")).toHaveValue("Lokala nyheter i Norrbotten");
  await expect(again.getByLabel("Instruktioner")).toHaveValue("Svara alltid kort.\nLänka källor.");
  await expect(sidebarBot(page, renamed)).toContainText("Nyhetsbevakning");

  // Right-click menu: hide it, find it under "Dolda bots", show it again.
  await sidebarBot(page, renamed).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Dölj" }).click();
  await expect(sidebarBot(page, renamed)).toHaveCount(0);
  const hidden = page.getByTestId("hidden-bots");
  await expect(hidden).toBeVisible();
  const hiddenRow = hidden.locator(`[data-testid="bot-row"][data-bot-name="${renamed}"]`);
  if (!(await hiddenRow.isVisible())) await hidden.getByRole("button", { name: /Dolda bots/ }).click();
  await hiddenRow.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Visa" }).click();
  await expect(sidebarBot(page, renamed)).toBeVisible();
});
