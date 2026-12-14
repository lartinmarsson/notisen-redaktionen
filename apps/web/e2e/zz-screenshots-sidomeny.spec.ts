import { test } from "@playwright/test";
import { signIn } from "./helpers";

const shots = process.env.SHOTS_DIR;

/** Screenshots of the wider sidebar with larger rows, light and dark, desktop and a narrow laptop. */
test("screenshots: sidomenyn", async ({ page }) => {
  test.skip(!shots, "SHOTS_DIR is not set");
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page, "Martin");
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.screenshot({ path: `${shots}/sidomeny-${scheme}-1440.png` });
    await page.setViewportSize({ width: 900, height: 800 });
    await page.screenshot({ path: `${shots}/sidomeny-${scheme}-900.png` });
  }
});
