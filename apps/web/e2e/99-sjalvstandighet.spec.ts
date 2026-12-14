import { expect, test } from "@playwright/test";
import { createBot, openBotSettings, signIn, unique } from "./helpers";

/** Självständighet: one choice per bot for how often it asks; it replaces the Fri surfning switch. */
test("Självständighet: three levels, said in the summary and under Webbläsare, kept after a reload", async ({ page }) => {
  const name = unique("Kollegan");
  await signIn(page, "Martin");
  await createBot(page, name);
  const panel = await openBotSettings(page, "Självständighet");
  const group = panel.getByTestId("group-autonomy");
  const level = (label: string) => group.getByRole("radio", { name: label });

  await expect(level("Frågar ofta")).toHaveAttribute("aria-checked", "true");
  await expect(group.getByTestId("group-autonomy-summary")).toHaveText("Frågar ofta");
  await expect(group.getByTestId("autonomy-risk")).toHaveCount(0);

  await level("Självständig").click();
  await expect(level("Självständig")).toHaveAttribute("aria-checked", "true");
  await expect(group.getByTestId("group-autonomy-summary")).toHaveText("Självständig");
  await expect(group.getByTestId("autonomy-help")).toContainText("surfar, hämtar och arbetar utan att fråga");
  await expect(group.getByTestId("autonomy-risk")).toBeVisible();

  // Webbläsare says the same, and the old switch is gone.
  const browser = panel.getByTestId("group-browser");
  await browser.getByTestId("group-browser-toggle").click();
  await expect(browser.getByTestId("free-browsing")).toContainText("är inställd på Självständig");
  await expect(browser.getByRole("switch", { name: /Fri surfning/ })).toHaveCount(0);
  await browser.getByTestId("group-browser-toggle").click();

  await level("Kör fritt").click();
  await expect(level("Kör fritt")).toHaveAttribute("aria-checked", "true");
  await expect(group.getByTestId("autonomy-help")).toContainText("skickar också mejl");
  if (process.env.SHOTS_DIR) await page.screenshot({ path: `${process.env.SHOTS_DIR}/sjalvstandighet.png`, animations: "disabled" });

  await page.reload();
  const again = await openBotSettings(page, "Självständighet");
  await expect(again.getByTestId("group-autonomy-summary")).toHaveText("Kör fritt");
  await again.getByTestId("group-autonomy").getByRole("radio", { name: "Frågar ofta" }).click();
  await expect(again.getByTestId("group-autonomy-summary")).toHaveText("Frågar ofta");
});
