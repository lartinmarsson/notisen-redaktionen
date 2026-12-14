import { type Browser, type BrowserContext, expect, type Locator, type Page, test } from "@playwright/test";
import { APP_URL } from "./env";

export const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };

/**
 * Specs that are about the step rows themselves (a tool row's error and link, a question's states while it
 * runs, a decided card's text): they run with the steps kept in the chat (the app's STEPS_IN_CHAT_KEY), where
 * the rows are from the first moment. That the chat folds them under Visa info is 98-kollega.spec.ts.
 */
const STEPS_IN_CHAT_SPECS = new Set<string>([
  "19-connector-flow.spec.ts",
  "20-connector-oauth.spec.ts",
  "27-connector-disabled.spec.ts",
  "29-connector-allow-always.spec.ts",
  "31-ask-own-bots.spec.ts",
  "32-ask-colleague.spec.ts",
  "33-ask-write-tool.spec.ts",
  "34-ask-stop-phone.spec.ts",
  "35-handoff.spec.ts",
  "49-files-code.spec.ts",
  "58-m7b-people-live.spec.ts",
  "59-tool-search.spec.ts",
  "67-ask-approve-in-chat.spec.ts",
]);

/** Signs in through the dev picker and accepts the one-time provider notice. */
export async function signIn(page: Page, name: string, opts: { expectNotice?: boolean } = {}) {
  if (STEPS_IN_CHAT_SPECS.has(test.info().file.split(/[\\/]/).pop()!)) {
    await page.context().addInitScript(() => localStorage.setItem("stringer.steg-i-chatten", "1"));
  }
  await page.goto("/logga-in");
  await page.getByTestId(`dev-user-${name}`).click();
  const notice = page.getByRole("dialog", { name: "Innan du börjar" });
  if (opts.expectNotice) {
    await expect(notice).toBeVisible();
    await expect(notice).toContainText("modelleverantör");
  }
  // The notice is shown once per person and browser, as the app opens. On a slow machine the app can take longer
  // than any fixed wait, so wait for the app, then ask the browser whether this person has seen the notice.
  await expect(page.getByTestId("chat-title").or(page.getByTestId("pending-list"))).toBeVisible({ timeout: 30_000 });
  const me = (await (await page.request.get("/api/auth/me")).json()) as { user: { id: string } };
  const seen = await page.evaluate((id) => localStorage.getItem(`redaktionen:provider-notice:${id}`) === "1", me.user.id);
  if (!seen) {
    await notice.getByRole("button", { name: "Jag förstår" }).click();
    await expect(notice).toBeHidden();
  }
}

export async function newSignedInPage(browser: Browser, name: string, options = {}): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ baseURL: APP_URL, locale: "sv-SE", timezoneId: "Europe/Stockholm", ...options });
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

/** A bot answer that ends a run (its "…" has Visa info). Counting them waits for a run to finish. */
/** Finished answers with a run: the run id is set only once the answer has stopped streaming. */
export function runAnswers(page: Page | Locator) {
  return page.locator('[data-testid="bot-message"][data-run-id]');
}

/** An answer's "…" → Visa info: the sheet with the run's facts and log (its content, data-run-id and data-tier). */
export async function openRunInfo(page: Page, message: Locator) {
  await message.hover();
  await message.getByRole("button", { name: "Fler val för svaret" }).click();
  await page.getByRole("menuitem", { name: "Visa info" }).click();
  const info = page.getByTestId("run-info-sheet").getByTestId("run-info");
  await expect(info).toBeVisible();
  return info;
}

/** What the bot did on the way to an answer (default: the latest): Visa info → Steg på vägen, with the rows the chat folds away. */
export async function openSteps(page: Page, message: Locator = runAnswers(page).last()) {
  const info = await openRunInfo(page, message);
  const steps = info.getByTestId("run-info-steps");
  await expect(steps).toBeVisible();
  return steps;
}

/** Closes the run's info sheet (Esc). */
export async function closeRunInfo(page: Page) {
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("run-info-sheet")).toHaveCount(0);
}

export type DetailsTab = "Översikt" | "Automatik" | "Kunskap" | "Inställningar" | "Aktivitet";

/**
 * The bot's details panel, on one of its four tabs, or on Aktivitet (reached from the bot's "…"
 * menu in the chat header).
 */
export async function openDetails(page: Page, tab?: DetailsTab) {
  const panel = page.getByTestId("details-panel");
  // The panel's open state is remembered on wide screens and restored after a reload: ask the
  // header (aria-expanded) rather than the panel, which may not have rendered yet.
  const header = page.getByTestId("chat-header");
  await expect(header).toBeVisible();
  if (tab === "Aktivitet") {
    await page.getByTestId("chat-bot-menu").click();
    await page.getByRole("menuitem", { name: "Aktivitet" }).click();
    await expect(panel.getByTestId("activity-view")).toBeVisible();
    return panel;
  }
  if ((await header.getAttribute("aria-expanded")) !== "true") await header.click();
  await expect(panel).toBeVisible();
  if (tab) {
    if (await panel.getByTestId("activity-view").isVisible()) await panel.getByTestId("activity-back").click();
    await panel.getByRole("tab", { name: tab }).click();
  }
  return panel;
}

const GROUPS = {
  Självständighet: "group-autonomy",
  "Modell och nivåer": "group-model",
  "Verktyg och appar": "group-tools",
  Webbläsare: "group-browser",
  Veckoreflektion: "group-reflection",
  Samarbete: "group-collaboration",
  Slack: "group-slack",
  Notiser: "group-notifications",
  Budget: "group-budget",
} as const;

/** Inställningar in the bot's panel with one group opened. */
export async function openBotSettings(page: Page, group: keyof typeof GROUPS) {
  const panel = await openDetails(page, "Inställningar");
  const g = panel.getByTestId(GROUPS[group]);
  if ((await g.getAttribute("data-open")) !== "true") await g.getByTestId(`${GROUPS[group]}-toggle`).click();
  await expect(g).toHaveAttribute("data-open", "true");
  return panel;
}

/** Verktyg och appar: opens one folded section (an app's connector-group, or builtin-tools). */
export async function openToolSection(section: Locator) {
  const toggle = section.getByTestId("tool-section-toggle");
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  return section;
}

/** Översikt with the profile form open (name, label, area, instructions, avatar). */
export async function openProfile(page: Page) {
  const panel = await openDetails(page, "Översikt");
  if (!(await panel.getByTestId("profile-form").isVisible())) await panel.getByTestId("edit-profile").click();
  await expect(panel.getByTestId("profile-form")).toBeVisible();
  return panel;
}

export async function openSettings(page: Page, section: "general" | "design" | "about" | "notifications" | "substitutes" | "vault" | "people" | "bots" | "admin" | "outbox") {
  await page.getByTestId("account-menu").click();
  await page.getByRole("menuitem", { name: "Inställningar" }).click();
  const dialog = page.getByTestId("settings-dialog");
  await dialog.getByTestId(`settings-nav-${section}`).click();
  return dialog;
}

/** Automationer and Appar are reached from Inställningar: the link opens the page and closes the dialog. */
export async function openFromSettings(page: Page, link: "automations-link" | "connectors-link") {
  await page.getByTestId("account-menu").click();
  await page.getByRole("menuitem", { name: "Inställningar" }).click();
  const dialog = page.getByTestId("settings-dialog");
  await dialog.getByTestId(link).click();
  await expect(dialog).toBeHidden();
}

/** Inställningar's Appar link says when an account needs a new sign-in (it was in the sidebar before). */
export async function expectAppsNeedSignIn(page: Page, needs: boolean) {
  await page.getByTestId("account-menu").click();
  await page.getByRole("menuitem", { name: "Inställningar" }).click();
  const dialog = page.getByTestId("settings-dialog");
  const mark = dialog.getByTestId("connectors-needs-auth");
  if (needs) await expect(mark).toContainText("Behöver inloggning");
  else await expect(mark).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
}

export async function createBot(page: Page, name: string) {
  await page.getByTestId("new-bot").click();
  const dialog = page.getByRole("dialog", { name: "Ny bot" });
  await dialog.getByLabel("Namn").fill(name);
  await dialog.getByRole("button", { name: "Skapa" }).click();
  await expect(page.getByTestId("chat-title")).toHaveText(name);
}

export const unique = (prefix: string) => `${prefix} ${Math.random().toString(36).slice(2, 6)}`;
