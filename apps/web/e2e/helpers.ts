import { type Browser, type BrowserContext, expect, type Page } from "@playwright/test";

export const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };

/** Signs in through the dev picker and accepts the one-time provider notice. */
export async function signIn(page: Page, name: string, opts: { expectNotice?: boolean } = {}) {
  await page.goto("/logga-in");
  await page.getByTestId(`dev-user-${name}`).click();
  const notice = page.getByRole("dialog", { name: "Innan du börjar" });
  if (opts.expectNotice) {
    await expect(notice).toBeVisible();
    await expect(notice).toContainText("modelleverantör");
  }
  // The notice is shown once per person and browser.
  await notice.getByRole("button", { name: "Jag förstår" }).click({ timeout: 5_000 }).catch(() => undefined);
  await expect(page.getByTestId("chat-title").or(page.getByTestId("pending-list"))).toBeVisible();
}

export async function newSignedInPage(browser: Browser, name: string, options = {}): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ baseURL: "http://localhost:3100", locale: "sv-SE", timezoneId: "Europe/Stockholm", ...options });
  const page = await context.newPage();
  await signIn(page, name);
  return { context, page };
}

export function sidebarBot(page: Page, name: string) {
  return page.getByTestId("own-bots").locator(`[data-testid="bot-row"][data-bot-name="${name}"]`);
}

export async function openBot(page: Page, name: string) {
  await sidebarBot(page, name).locator("a[data-bot-link]").click();
  await expect(page.getByTestId("chat-title")).toHaveText(name);
}

export async function send(page: Page, text: string) {
  const input = page.getByTestId("composer-input");
  await input.fill(text);
  await input.press("Enter");
  await expect(page.getByTestId("user-message").filter({ hasText: text.slice(0, 40) }).last()).toBeVisible();
}

export function lastBotMessage(page: Page) {
  return page.getByTestId("bot-message").last();
}

export async function openDetails(page: Page, tab?: "Detaljer" | "Verktyg" | "Minne" | "Rutiner" | "Triggers" | "Förslag" | "Samarbete" | "Logg") {
  const panel = page.getByTestId("details-panel");
  // The panel's open state is remembered on wide screens and restored after a reload: ask the
  // header (aria-expanded) rather than the panel, which may not have rendered yet.
  const header = page.getByTestId("chat-header");
  await expect(header).toBeVisible();
  if ((await header.getAttribute("aria-expanded")) !== "true") await header.click();
  await expect(panel).toBeVisible();
  if (tab) await panel.getByRole("tab", { name: tab }).click();
  return panel;
}

export async function openSettings(page: Page, section: "general" | "about" | "notifications" | "admin" | "outbox") {
  await page.getByTestId("account-menu").click();
  await page.getByRole("menuitem", { name: "Inställningar" }).click();
  const dialog = page.getByTestId("settings-dialog");
  await dialog.getByTestId(`settings-nav-${section}`).click();
  return dialog;
}

export async function createBot(page: Page, name: string) {
  await page.getByTestId("new-bot").click();
  const dialog = page.getByRole("dialog", { name: "Ny bot" });
  await dialog.getByLabel("Namn").fill(name);
  await dialog.getByRole("button", { name: "Skapa" }).click();
  await expect(page.getByTestId("chat-title")).toHaveText(name);
}

export const unique = (prefix: string) => `${prefix} ${Math.random().toString(36).slice(2, 6)}`;
