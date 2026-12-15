import { expect, test, type Page } from "@playwright/test";
import { createBot, openProfile, PHONE, sidebarBot, signIn, unique } from "./helpers";

const shots = process.env.SHOTS_DIR;
const identity = (page: Page) => page.getByTestId("chat-header");
const details = (page: Page) => page.getByTestId("details-panel");

async function capture(page: Page, name: string) {
  if (shots) await page.screenshot({ path: `${shots}/chatthuvud${name}.png`, animations: "disabled" });
}

// Check the actual conversation column, not the viewport. The sidebar and the
// docked details panel take different amounts of space on either side of it.
async function checkHeader(page: Page) {
  await expect(identity(page)).toBeInViewport({ ratio: 1 });
  await expect(page.getByTestId("search-toggle")).toBeVisible();
  await expect(page.getByTestId("chat-bot-menu")).toBeVisible();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const layout = await page.getByTestId("chat-drop-zone").evaluate((column) => {
    const bounds = column.getBoundingClientRect();
    const button = column.querySelector('[data-testid="chat-header"]')!;
    const pill = button.getBoundingClientRect();
    const controls = Array.from(button.closest("header")!.querySelectorAll("button"))
      .filter((node) => node.getClientRects().length > 0)
      .map((node) => ({ node, rect: node.getBoundingClientRect() }));
    const collisions: string[] = [];
    for (const [index, { node, rect }] of controls.entries()) {
      if (rect.left < bounds.left || rect.right > bounds.right ||
          !node.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))) {
        collisions.push(node.getAttribute("aria-label") ?? node.outerHTML);
      }
      for (const other of controls.slice(index + 1)) {
        if (rect.left < other.rect.right && rect.right > other.rect.left &&
            rect.top < other.rect.bottom && rect.bottom > other.rect.top) {
          collisions.push(node.getAttribute("aria-label") + " / " + other.node.getAttribute("aria-label"));
        }
      }
    }
    return {
      drift: Math.abs(pill.x + pill.width / 2 - (bounds.x + bounds.width / 2)),
      ratio: pill.width / bounds.width,
      overflow: document.documentElement.scrollWidth - window.innerWidth,
      collisions,
    };
  });
  expect(layout.drift).toBeLessThanOrEqual(1);
  expect(layout.overflow).toBeLessThanOrEqual(0);
  expect(layout.collisions).toEqual([]);
  return layout;
}

test("chat: the centered identity toggles the docked details with pointer and keyboard", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await signIn(page, "Martin");
  const name = await sidebarBot(page, "Lovisa").count() ? unique("Lovisa") : "Lovisa";
  await page.getByTestId("new-bot").click();
  const dialog = page.getByRole("dialog", { name: "Ny bot" });
  await dialog.getByLabel("Namn").fill(name);
  await dialog.getByRole("radio", { name: "Headset", exact: true }).click();
  await dialog.getByRole("button", { name: "Skapa", exact: true }).click();

  const button = identity(page);
  await expect(button.getByTestId("chat-title")).toHaveText(name);
  await expect(button).toHaveRole("button");
  await expect(button).toHaveAccessibleName(new RegExp(name));
  await expect(button).toHaveAttribute("aria-expanded", "false");
  await expect(button).toHaveAttribute("aria-controls", "details-panel");
  await expect(button.locator('[data-avatar-accessory="headset"]')).toBeVisible();
  await expect(button.getByTestId("status-line")).toHaveText("Ledig");
  await expect(button).toHaveAccessibleDescription("Ledig");
  expect((await checkHeader(page)).ratio).toBeLessThan(0.5);

  const panel = await openProfile(page);
  await panel.getByLabel("Etikett").fill("Tipsredaktör");
  await panel.getByTestId("save-profile").click();
  await expect(panel.getByTestId("profile-form")).toBeHidden();
  await expect(button.getByText("Tipsredaktör", { exact: true })).toBeVisible();
  await expect(button).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByRole("complementary", { name: "Detaljer" })).toBeVisible();
  await checkHeader(page);
  await capture(page, "-detaljer");
  await button.click();
  await expect(details(page)).toBeHidden();
  await expect(button).toHaveAttribute("aria-expanded", "false");
  await checkHeader(page);
  await capture(page, "");

  await page.setViewportSize({ width: 1280, height: 720 });
  await button.focus();
  await page.keyboard.press("Enter");
  await expect(details(page).getByRole("tab", { name: "Översikt" })).toHaveAttribute("aria-selected", "true");
  await expect(button).toHaveAttribute("aria-expanded", "true");
  await checkHeader(page);
  await expect(button).toBeFocused();
  await page.keyboard.press("Space");
  await expect(details(page)).toBeHidden();
  await expect(button).toHaveAttribute("aria-expanded", "false");
});

test("chat: search and the bot menu remain independent of the details toggle", async ({ page }) => {
  await signIn(page, "Fredrik");
  await createBot(page, unique("Nyhetsjouren"));
  const button = identity(page);
  const draft = page.getByTestId("composer-input");
  await draft.fill("Ta fram underlaget inför morgonmötet");
  const search = page.getByTestId("search-toggle");
  await search.click();
  const field = page.getByRole("searchbox", { name: "Sök i tråden" });
  await expect(field).toBeFocused();
  await field.fill("morgonmötet");
  await expect(page.getByRole("search")).toContainText("Inga träffar");
  await expect(search).toHaveAttribute("aria-pressed", "true");
  await checkHeader(page);
  await capture(page, "-sok");
  await field.press("Escape");
  await expect(field).toBeHidden();
  await expect(search).toHaveAttribute("aria-pressed", "false");
  const menu = page.getByTestId("chat-bot-menu");
  const status = button.getByTestId("status-line");
  await menu.click();
  await page.getByRole("menuitem", { name: "Pausa", exact: true }).click();
  await expect(status).toHaveText("Pausad");
  await expect(button).toHaveAccessibleDescription("Pausad");
  await expect(button).toHaveAttribute("aria-expanded", "false");
  await menu.click();
  await page.getByRole("menuitem", { name: "Återuppta" }).click();
  await expect(status).toHaveText("Ledig");
  await menu.click();
  await page.getByRole("menuitem", { name: "Aktivitet" }).click();
  await expect(details(page).getByTestId("activity-view")).toBeVisible();
  await expect(button).toHaveAttribute("aria-expanded", "true");
  await checkHeader(page);
  await button.click();
  await expect(details(page)).toBeHidden();
  await expect(draft).toHaveValue("Ta fram underlaget inför morgonmötet");
});

test.describe("chat on a phone", () => {
  test.use(PHONE);

  test("a long name leaves room for the drawer, search and menu and opens the details sheet", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
    await signIn(page, "Martin");
    const drawer = page.getByTestId("open-sidebar");
    await drawer.tap();
    await expect(page.getByRole("dialog", { name: "Sidopanel" })).toBeVisible();
    const name = unique("Redaktionssamordnaren");
    await page.getByRole("dialog", { name: "Sidopanel" }).getByTestId("new-bot").tap();
    const dialog = page.getByRole("dialog", { name: "Ny bot" });
    await dialog.getByLabel("Namn").fill(name);
    await dialog.getByRole("button", { name: "Skapa", exact: true }).tap();
    await expect(page.getByTestId("chat-title")).toHaveText(name);
    const button = identity(page);
    const title = button.getByTestId("chat-title");
    await expect(button).toHaveAccessibleName(new RegExp(name));
    await expect(button).toHaveAttribute("title", new RegExp(name));
    await expect(title).toHaveText(name);
    await expect(button.locator("[data-avatar-figure]")).toBeVisible();
    for (const [width, height] of [[390, 844], [320, 580]] as const) {
      await page.setViewportSize({ width, height });
      await expect(drawer).toBeVisible();
      await checkHeader(page);
      await expect(title).toBeVisible();
      await expect(button.getByTestId("status-line")).toBeVisible();
      expect(await title.evaluate((node) => node.scrollWidth > node.clientWidth)).toBe(true);
      await capture(page, "-" + width);
      await button.tap();
      const sheet = page.getByRole("dialog", { name: "Detaljer för " + name });
      await expect(sheet.getByTestId("details-panel")).toBeVisible();
      await expect(sheet.getByRole("tab", { name: "Översikt" })).toBeVisible();
      await expect(button).toHaveAttribute("aria-expanded", "true");
      if (width === 390) await capture(page, "-mobil-detaljer");
      await sheet.getByTestId("close-details").tap();
      await expect(sheet).toBeHidden();
      await expect(button).toHaveAttribute("aria-expanded", "false");
    }
    await page.getByTestId("search-toggle").tap();
    await expect(page.getByTestId("search-input")).toBeVisible();
    await page.getByRole("button", { name: "Stäng sökningen" }).tap();
    await page.getByTestId("chat-bot-menu").tap();
    await expect(page.getByRole("menuitem", { name: "Aktivitet" })).toBeVisible();
    await page.keyboard.press("Escape");
    await drawer.tap();
    await expect(page.getByRole("dialog", { name: "Sidopanel" })).toBeVisible();
  });
});
