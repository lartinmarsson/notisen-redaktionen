import { expect, test } from "@playwright/test";
import { openSettings, signIn } from "./helpers";

/** Inställningar → Design: Ljust, Mörkt or Följ datorn, kept on this device across reloads. */
test("the theme choice sets light or dark, survives a reload and can follow the device again", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await signIn(page, "Martin");
  const html = page.locator("html");
  // Följ datorn by default: the device is light.
  await expect(html).toHaveAttribute("data-theme", "light");

  const dialog = await openSettings(page, "design");
  await expect(dialog.getByTestId("theme-system")).toHaveAttribute("aria-checked", "true");

  await dialog.getByTestId("theme-dark").click();
  await expect(html).toHaveAttribute("data-theme", "dark");
  await expect(dialog.getByTestId("theme-dark")).toHaveAttribute("aria-checked", "true");
  // The colours really change, not just the attribute.
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe("rgb(21, 20, 19)");
  if (process.env.SHOTS_DIR) await dialog.screenshot({ path: `${process.env.SHOTS_DIR}/design-morkt.png` });

  // Chosen dark stays dark after a reload, before anything else runs, even on a light device.
  await page.reload();
  await expect(html).toHaveAttribute("data-theme", "dark");

  // Ljust wins over a dark device.
  await page.emulateMedia({ colorScheme: "dark" });
  const again = await openSettings(page, "design");
  await again.getByTestId("theme-light").click();
  await expect(html).toHaveAttribute("data-theme", "light");
  if (process.env.SHOTS_DIR) await again.screenshot({ path: `${process.env.SHOTS_DIR}/design-ljust.png` });

  // Följ datorn: follows the device, and keeps following when it changes.
  await again.getByTestId("theme-system").click();
  await expect(html).toHaveAttribute("data-theme", "dark");
  await page.emulateMedia({ colorScheme: "light" });
  await expect(html).toHaveAttribute("data-theme", "light");
  expect(await page.evaluate(() => localStorage.getItem("stringer-tema"))).toBeNull();
});
