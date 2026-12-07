import { expect, type Page, test } from "@playwright/test";
import { enableBrowser, logOutOfSite, openInBrowser, settled } from "./browser-helpers";
import { apiBot } from "./collab-helpers";
import { FakeSite, SITE } from "./fake-site";
import { lastBotMessage, openBot, send, signIn } from "./helpers";
import { workAllHours } from "./proactive-helpers";
import { HUB_URL } from "./env";

/**
 * The live view (W-03, W-05) and "Logga in åt mig" (W-04): watch, take over (the bot waits),
 * type into the page as text, hand back; a login request opens the view taken over, and Klar or
 * Avbryt answers the bot. Nothing typed is kept by the app.
 */
const site = new FakeSite();
test.beforeAll(async () => site.start());
test.afterAll(async () => site.stop());
// Klar marks the site (G-08, kept in the database since M8 C): log out so later specs start unmarked.
test.afterEach(async ({ page }) => logOutOfSite(page.request, SITE));

type Sent = { type: string; [k: string]: unknown };

/** Everything the page sends on the live view's socket. */
function recordLive(page: Page): Sent[] {
  const sent: Sent[] = [];
  page.on("websocket", (ws) => {
    if (!ws.url().endsWith("/api/browser/live")) return;
    ws.on("framesent", (f) => {
      if (typeof f.payload === "string") sent.push(JSON.parse(f.payload) as Sent);
    });
  });
  return sent;
}

async function liveReady(page: Page) {
  await expect(page.getByTestId("live-takeover")).toBeEnabled();
  await expect(page.getByTestId("live-screen")).not.toHaveAttribute("data-frames", "0");
}

/** Clicks an empty spot of the page (bottom right), so the next Tab starts from the top. */
async function clickBlank(page: Page) {
  const box = (await page.getByTestId("live-canvas").boundingBox())!;
  await page.getByTestId("live-canvas").click({ position: { x: box.width - 10, y: box.height - 10 } });
}

test("take over: the bot waits, typed text goes as text, nothing is kept; hand back and the bot goes on", async ({ page, context }) => {
  await signIn(page, "Martin");
  const bot = await apiBot(page.request, "Livebot");
  await enableBrowser(page.request, bot.id);
  await openBot(page, bot.name);
  await openInBrowser(page, `${SITE}/kontakt`);

  // The way there from the bot: its browser section links to the live view.
  const live = await context.newPage();
  const sent = recordLive(live);
  const consoleLines: string[] = [];
  live.on("console", (m) => consoleLines.push(m.text()));
  await live.goto("/webblasare");
  await liveReady(live);
  await expect(live.getByTestId("live-address")).toHaveValue(`${SITE}/kontakt`);
  await expect(live.getByTestId("live-state")).toBeVisible();
  await expect(live.getByTestId("live-explainer")).toContainText("Ta över för att klicka och skriva själv");
  // Watching only: the address and back are locked.
  await expect(live.getByTestId("live-address")).toBeDisabled();

  await live.getByTestId("live-takeover").click();
  await expect(live.getByTestId("live-takeover")).toHaveText("Lämna tillbaka");
  await expect(live.getByTestId("live-explainer")).toContainText("Botarna väntar");

  // The bot's next browser step waits while the person steers.
  await page.bringToFront();
  await send(page, "läs sidan");
  await expect(page.getByTestId("status-line")).toContainText("Pausad – du styr webbläsaren");
  await expect(page.getByTestId("chat-browser-in-use")).toHaveAttribute("data-takeover", "true");
  await expect(live.getByTestId("live-holder")).toContainText(bot.name);
  await expect(live.getByTestId("live-holder")).toContainText("pausad medan du styr");

  // Type into the form: characters go as one text message, special keys by name.
  await live.bringToFront();
  await clickBlank(live);
  await live.keyboard.press("Tab");
  await live.keyboard.type("Bertil Berg");
  await live.keyboard.press("Tab");
  await live.keyboard.type("Från live-vyn");
  await live.keyboard.press("Tab");
  await live.keyboard.press("Enter");
  await expect.poll(() => site.posted.find((p) => p.fields.namn === "Bertil Berg")?.fields).toEqual({ namn: "Bertil Berg", meddelande: "Från live-vyn" });
  expect(sent).toContainEqual({ type: "text", text: "Bertil Berg" });
  expect(sent).toContainEqual({ type: "key", action: "press", key: "Tab" });
  expect(sent.filter((m) => m.type === "key" && typeof m.key === "string" && m.key.length === 1)).toEqual([]);
  await expect(live.getByTestId("live-address")).toHaveValue(`${SITE}/kontakt`);

  // The address field and back while taken over.
  await live.getByTestId("live-address").fill(`${SITE}/nyheter`);
  await live.getByTestId("live-address").press("Enter");
  await expect(live.getByTestId("live-address")).toHaveValue(`${SITE}/nyheter`);
  await live.getByTestId("live-back").click();
  await expect(live.getByTestId("live-address")).toHaveValue(`${SITE}/kontakt`);
  // The hub's own refusal, shown as it says it.
  await live.getByTestId("live-address").fill(`${HUB_URL}/health`);
  await live.getByTestId("live-address").press("Enter");
  await expect(live.getByTestId("live-error")).toContainText("hubben");

  // Nothing typed is kept by the app: not in storage, not in the console.
  const stored = await live.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }));
  expect(stored).not.toContain("Bertil");
  expect(consoleLines.join("\n")).not.toContain("Bertil");

  // Hand back: the bot goes on.
  await live.getByTestId("live-takeover").click();
  await expect(live.getByTestId("live-takeover")).toHaveText("Ta över");
  await page.bringToFront();
  await settled(page);
  await expect(page.getByTestId("status-line")).not.toContainText("Pausad");
  await expect(lastBotMessage(page)).toContainText("Så här ser sidan ut");
  await live.close();
});

test("Logga in åt mig: the notification leads to the card, the live view opens taken over, Klar; and Avbryt from Väntar på dig", async ({ page }) => {
  await signIn(page, "Martin");
  // Notifications wait outside working hours; the suite runs at any hour.
  await workAllHours(page.request);
  const bot = await apiBot(page.request, "Inloggaren");
  await enableBrowser(page.request, bot.id);
  await openBot(page, bot.name);
  await openInBrowser(page, `${SITE}/logga-in`);

  await send(page, "logga in åt mig: Sidan kräver inloggning för att läsa avtalet");
  let card = page.getByTestId("login-request-card").last();
  await expect(card).toHaveAttribute("data-status", "pending");
  await expect(card.getByTestId("login-site")).toContainText("localhost");
  await expect(card.getByTestId("login-reason")).toHaveText("Sidan kräver inloggning för att läsa avtalet");
  await expect(card.getByTestId("login-expires")).toContainText("Går ut");
  await expect(card.getByTestId("login-no-password-note")).toContainText("Skriv aldrig ett lösenord i chatten");
  await expect(page.getByTestId("status-line")).toContainText("loggar in");
  const loginId = await card.getAttribute("data-login-id");

  // The notification links to the card in the thread.
  await page.goto("/vantar");
  await page.getByTestId("notification-bell").click();
  const note = page.locator('[data-testid="notification"][data-kind="browser_login"]').first();
  await note.getByTestId("notification-link").click();
  await expect(page).toHaveURL(new RegExp(`/bot/${bot.id}\\?inloggning=${loginId}`));
  card = page.locator(`[data-testid="login-request-card"][data-login-id="${loginId}"]`);
  await expect(card).toBeVisible();
  await expect(card).toBeInViewport();

  // Öppna webbläsaren: the live view, taken over, the request beside it.
  const sent = recordLive(page);
  await card.getByTestId("login-open-browser").click();
  await expect(page).toHaveURL(/\/webblasare\?inloggning=/);
  await liveReady(page);
  await expect(page.getByTestId("live-takeover")).toHaveText("Lämna tillbaka");
  const beside = page.getByTestId("login-request-card");
  await expect(beside).toHaveAttribute("data-status", "pending");
  await expect(beside.getByTestId("login-open-browser")).toHaveCount(0);
  await expect(page.getByTestId("live-address")).toHaveValue(`${SITE}/logga-in`);

  await clickBlank(page);
  await page.keyboard.press("Tab");
  await page.keyboard.type("anna");
  await page.keyboard.press("Tab");
  await page.keyboard.type("pw-live-123");
  await page.keyboard.press("Enter");
  await expect.poll(() => site.posted.find((p) => p.path === "/logga-in")?.fields).toEqual({ anvandare: "anna", losenord: "pw-live-123" });
  expect(sent).toContainEqual({ type: "text", text: "pw-live-123" });
  await expect(page.getByTestId("live-address")).toHaveValue(`${SITE}/konto`);

  await beside.getByTestId("login-done").click();
  await expect(beside).toHaveAttribute("data-status", "done");
  await expect(beside.getByTestId("login-outcome")).toBeVisible();

  await page.goto(`/bot/${bot.id}`);
  await settled(page);
  await expect(lastBotMessage(page)).toContainText("Du är inloggad");
  await expect(page.locator("body")).not.toContainText("pw-live-123");

  // A second request, cancelled from Väntar på dig.
  await send(page, "logga in åt mig: Sessionen har gått ut");
  await expect(page.getByTestId("login-request-card").last()).toHaveAttribute("data-status", "pending");
  await page.getByTestId("pending-link").click();
  const inbox = page.getByTestId("pending-list").getByTestId("login-request-card").filter({ hasText: "Sessionen har gått ut" });
  await expect(inbox).toBeVisible();
  await inbox.getByTestId("login-cancel").click();
  await expect(page.getByTestId("pending-list").getByTestId("login-request-card").filter({ hasText: "Sessionen har gått ut" })).toHaveCount(0);
  await page.goto(`/bot/${bot.id}`);
  const cancelled = page.getByTestId("login-request-card").last();
  await expect(cancelled).toHaveAttribute("data-status", "cancelled");
  await expect(cancelled.getByTestId("login-outcome")).toBeVisible();
  await settled(page);
});
