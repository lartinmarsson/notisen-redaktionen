import { expect, test } from "@playwright/test";
import { newSignedInPage, PHONE, unique } from "./helpers";

test("phone: create a section with one tap beside Apps, keeping the account and drawer usable", async ({ browser }) => {
  const { page, context } = await newSignedInPage(browser, "Martin", PHONE);
  try {
    const name = unique("Lokalt");
    const drawer = page.getByRole("dialog", { name: "Sidopanel" });
    const button = drawer.getByRole("button", { name: "Ny sektion", exact: true });
    const dialog = page.getByRole("dialog", { name: "Skapa sektion" });
    const section = drawer.getByTestId("bot-section").filter({ hasText: name });
    await page.getByTestId("open-sidebar").tap();
    await expect(button).toBeVisible();
    if (process.env.SHOTS_DIR) await page.screenshot({ path: `${process.env.SHOTS_DIR}/mobil-ny-sektion.png` });

    await button.tap();
    await expect(dialog.getByTestId("section-save")).toBeDisabled();
    await dialog.getByTestId("section-name").fill(name);
    await dialog.getByTestId("section-save").tap();
    await expect(dialog).toBeHidden();
    await expect(section.getByTestId("bot-section-empty")).toBeVisible();

    await page.reload();
    await page.setViewportSize({ width: 320, height: 640 });
    await page.getByTestId("open-sidebar").tap();
    await expect(section).toBeVisible();
    const account = drawer.getByTestId("account-menu");
    const apps = drawer.getByTestId("sidebar-apps");
    const [left, middle, right] = await Promise.all([account.boundingBox(), button.boundingBox(), apps.boundingBox()]);
    expect(left!.x + left!.width).toBeLessThanOrEqual(middle!.x);
    expect(middle!.x + middle!.width).toBeLessThanOrEqual(right!.x);
    expect(Math.min(middle!.width, middle!.height, right!.width, right!.height)).toBeGreaterThanOrEqual(44);
    await button.tap();
    await dialog.getByRole("button", { name: "Avbryt" }).tap();
    await expect(dialog).toBeHidden();
    await account.tap();
    await expect(page.getByTestId("menu-workspace")).toBeVisible();
    await page.keyboard.press("Escape");
    await apps.tap();
    await expect(page).toHaveURL(/\/kopplingar/);
  } finally {
    await context.close();
  }
});
