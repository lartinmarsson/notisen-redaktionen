import { expect, test } from "@playwright/test";
import { openFromSettings, signIn } from "./helpers";

/** Scenario 7: a non-admin sees no admin section and cannot reach it by URL. */
test("a non-admin has no Kopplingar admin, not in the menu, by URL or through the API", async ({ page }) => {
  await signIn(page, "Fredrik");
  await page.getByTestId("account-menu").click();
  await page.getByRole("menuitem", { name: "Inställningar" }).click();
  const dialog = page.getByTestId("settings-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId("settings-nav-connectors")).toHaveCount(0);
  await expect(dialog.getByTestId("settings-nav-admin")).toHaveCount(0);
  await page.keyboard.press("Escape");

  // The deep link that opens Admin → Kopplingar for an admin falls back to Allmänt.
  await page.goto("/?installningar=kopplingar");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId("connectors-admin")).toHaveCount(0);
  await expect(dialog.getByTestId("settings-nav-general")).toHaveAttribute("aria-current", "page");

  expect((await page.request.get("/api/admin/connectors")).status()).toBe(403);
  expect((await page.request.post("/api/admin/connectors", { data: { name: "Smyg", kind: "remote", url: "http://127.0.0.1:9/mcp", auth: { mode: "none" } } })).status()).toBe(403);

  // Koppla appar itself is for everyone.
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await openFromSettings(page, "connectors-link");
  await expect(page).toHaveURL(/\/kopplingar$/);
});

test("the Appar button at the bottom of the sidebar opens Appar, on a phone too", async ({ page }) => {
  await signIn(page, "Fredrik");
  await page.getByTestId("sidebar-apps").click();
  await expect(page).toHaveURL(/\/kopplingar$/);

  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto("/");
  await page.getByTestId("open-sidebar").click();
  const drawer = page.getByRole("dialog", { name: "Sidopanel" });
  await drawer.getByTestId("sidebar-apps").click();
  await expect(drawer).toBeHidden();
  await expect(page).toHaveURL(/\/kopplingar$/);
});
