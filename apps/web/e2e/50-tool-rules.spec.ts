import { expect, test } from "@playwright/test";
import { enableBrowser } from "./browser-helpers";
import { apiBot } from "./collab-helpers";
import { openBotSettings, openToolSection, signIn } from "./helpers";

/**
 * The rules per tool as one compact row each (name, Läs/Skriv, the rule, on/off; the description
 * behind the info mark), under Webbläsare and under Verktyg och appar. The browser's click, type
 * and key only offer what the hub allows: no "Tillåt alltid" for the whole tool, only per site.
 */
test("rule choices per tool: click, type and key offer no Tillåt alltid; the description is behind the info mark", async ({ page }) => {
  await signIn(page, "Fredrik");
  const bot = await apiBot(page.request, "Regelbot");
  await enableBrowser(page.request, bot.id);
  await page.goto(`/bot/${bot.id}`);

  const panel = await openBotSettings(page, "Webbläsare");
  const browser = panel.getByTestId("bot-browser");
  // Said once for the section, not under each row.
  await expect(browser.getByTestId("tool-per-site")).toHaveCount(1);
  await expect(browser.getByTestId("tool-per-site")).toContainText("tillåts per sajt, aldrig för alla sajter");
  for (const tool of ["browser_click", "browser_type", "browser_key"]) {
    const row = browser.locator(`[data-testid="tool-item"][data-tool="${tool}"]`);
    await expect(row.getByTestId("tool-class")).toHaveText("Skriv");
    const options = await row.getByTestId("tool-rule").locator("option").evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value));
    expect(options).not.toContain("allow");
    expect(options).toContain("ask");
    await expect(row.getByTestId("tool-per-site")).toHaveCount(0);
    await expect(row.getByTestId("tool-rule")).toHaveAttribute("title", /tillåts bara per sajt/);
  }
  // Opening a page is a read with all four choices.
  const open = browser.locator('[data-testid="tool-item"][data-tool="browser_open"]');
  await expect(open.getByTestId("tool-class")).toHaveText("Läs");
  await expect(open.getByTestId("tool-rule").locator('option[value="allow"]')).toHaveCount(1);
  await expect(open.getByTestId("tool-per-site")).toHaveCount(0);
  // One row each: the rule and the switch on the name's line.
  const box = await open.boundingBox();
  expect(box!.height).toBeLessThanOrEqual(56);
  await expect(open.getByTestId("tool-description")).toHaveClass(/sr-only/);
  await open.getByTestId("tool-info").click();
  await expect(open.getByTestId("tool-description")).not.toHaveClass(/sr-only/);
  await expect(open.getByTestId("tool-info")).toHaveAttribute("aria-expanded", "true");

  // Verktyg och appar: the same rows; a rule changes from the compact choice.
  const tools = await openBotSettings(page, "Verktyg och appar");
  await openToolSection(tools.getByTestId("builtin-tools"));
  const mail = tools.locator('[data-testid="tool-item"][data-tool="send_email"]');
  await expect(mail.getByTestId("tool-class")).toHaveText("Skriv");
  await mail.getByTestId("tool-rule").selectOption("block");
  await expect(mail.getByTestId("tool-rule")).toHaveValue("block");
  await page.reload();
  const again = await openBotSettings(page, "Verktyg och appar");
  await expect(again.locator('[data-testid="tool-item"][data-tool="send_email"]').getByTestId("tool-rule")).toHaveValue("block");
});
