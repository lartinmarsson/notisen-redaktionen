import { expect, test } from "@playwright/test";
import { browserCard, enableBrowser, openInBrowser, readPage, settled } from "./browser-helpers";
import { apiBot } from "./collab-helpers";
import { FakeSite, SITE, SITE_DOMAIN } from "./fake-site";
import { lastBotMessage, openBot, openBotSettings, openSettings, send, signIn } from "./helpers";

/**
 * The bot's browser (W-01, W-02, W-07): off by default, a click or typing asks with a screenshot,
 * "Tillåt alltid på <sajt>" stores a site rule that can be removed, a password field is refused
 * and a blocked domain is never opened.
 */
const site = new FakeSite();
test.beforeAll(async () => site.start());
test.afterAll(async () => site.stop());

test("off by default; a click asks with a screenshot; typing shows the exact text; allow always on the site, then remove it", async ({ page }) => {
  await signIn(page, "Martin");
  const bot = await apiBot(page.request, "Surfaren");
  await page.goto(`/bot/${bot.id}`);
  await expect(page.getByTestId("chat-title")).toHaveText(bot.name);

  // Off until the owner turns it on, with one sentence on what it means.
  let panel = await openBotSettings(page, "Webbläsare");
  const toggle = panel.getByRole("switch", { name: `Webbläsare för ${bot.name}` });
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await expect(panel.getByTestId("bot-browser")).toContainText("frågar dig innan den klickar eller skriver");
  await expect(panel.getByTestId("site-rules")).toHaveCount(0);
  // Off: the browser tool is refused.
  await send(page, `öppna ${SITE}/`);
  await settled(page);
  await expect(lastBotMessage(page)).toContainText(/inte|webbläsare/i);
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await expect(panel.getByTestId("site-rules-empty")).toBeVisible();
  await expect(panel.getByTestId("site-rules")).toContainText("På en tillåten sajt klickar och skriver");

  // Opening and reading are reads: no card.
  await openInBrowser(page, `${SITE}/`);
  await expect(page.getByTestId("approval-card")).toHaveCount(0);
  let ref = await readPage(page);

  // A click asks: the page as it is, the element in words, the site.
  await send(page, `klicka på ${ref("link", "Kontakt")}`);
  let card = browserCard(page);
  await expect(card).toHaveAttribute("data-status", "pending");
  await expect(card.getByTestId("browser-approval")).toHaveAttribute("data-action", "click");
  await expect(card.getByTestId("browser-target")).toContainText("Kontakt");
  await expect(card.getByTestId("browser-domain")).toHaveText(SITE_DOMAIN);
  const shot = card.getByTestId("browser-screenshot");
  await expect(shot).toBeVisible();
  await expect.poll(() => shot.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
  await expect(card.getByTestId("approval-allow-always")).toHaveText(`Tillåt alltid på ${SITE_DOMAIN}`);
  await expect(card).toContainText(`klicka, skriva och trycka tangenter på ${SITE_DOMAIN} utan att fråga igen`);
  // The same card in Väntar på dig.
  await page.getByTestId("pending-link").click();
  await expect(page.getByTestId("pending-list").getByTestId("browser-approval")).toHaveCount(1);
  await page.goBack();
  await expect(page.getByTestId("chat-title")).toHaveText(bot.name);
  card = browserCard(page);
  await card.getByRole("button", { name: "Tillåt en gång" }).click();
  await expect(card).toHaveAttribute("data-status", "allowed_once");
  await settled(page);

  // Typing: the exact text on the card; allow always on this site.
  ref = await readPage(page);
  await send(page, `skriv "Anna Andersson" i ${ref("textbox", "Namn")}`);
  card = browserCard(page);
  await expect(card.getByTestId("browser-approval")).toHaveAttribute("data-action", "type");
  await expect(card.getByTestId("browser-text")).toHaveText("Anna Andersson");
  await expect(card.getByTestId("browser-target")).toContainText("Namn");
  await card.getByTestId("approval-allow-always").click();
  await expect(card).toHaveAttribute("data-status", "allowed_always");
  await settled(page);

  // Allowed on the site: the next actions there run without a card.
  const cards = await page.getByTestId("approval-card").count();
  await send(page, `skriv "Hej från provet" i ${ref("textbox", "Meddelande")}`);
  await settled(page);
  await send(page, `klicka på ${ref("button", "Skicka")}`);
  await settled(page);
  await expect(page.getByTestId("approval-card")).toHaveCount(cards);
  await expect.poll(() => site.posted.find((p) => p.path === "/kontakt")?.fields).toEqual({ namn: "Anna Andersson", meddelande: "Hej från provet" });

  // The site is listed under Tillåtna sajter; removing it brings the cards back.
  panel = await openBotSettings(page, "Webbläsare");
  const rule = panel.getByTestId("site-rule").filter({ hasText: SITE_DOMAIN });
  await expect(rule).toBeVisible();
  await rule.hover();
  await rule.getByTestId("row-menu").click();
  await page.getByTestId("row-menu-remove").click();
  await page.getByTestId("confirm-action").click();
  await expect(panel.getByTestId("site-rule")).toHaveCount(0);
  await expect(panel.getByTestId("site-rules-empty")).toBeVisible();

  await openInBrowser(page, `${SITE}/`);
  ref = await readPage(page);
  await send(page, `klicka på ${ref("link", "Nyheter")}`);
  await expect(browserCard(page)).toHaveAttribute("data-status", "pending");
  await browserCard(page).getByRole("button", { name: "Neka" }).click();
  await expect(browserCard(page)).toHaveAttribute("data-status", "denied");
  await settled(page);
});

test("a password field is refused; an admin's blocked domain is never opened", async ({ page }) => {
  await signIn(page, "Martin");
  const bot = await apiBot(page.request, "Spärrprov");
  await enableBrowser(page.request, bot.id);
  await openBot(page, bot.name);

  await openInBrowser(page, `${SITE}/logga-in`);
  const ref = await readPage(page);
  const cards = await page.getByTestId("approval-card").count();
  await send(page, `skriv "hemligt-ord-99" i ${ref("textbox", "Lösenord")}`);
  await settled(page);
  // Never asked, never typed: only the vault fills passwords.
  await expect(page.getByTestId("approval-card")).toHaveCount(cards);
  await expect(lastBotMessage(page)).toContainText(/lösenord/i);
  expect(site.posted.some((p) => JSON.stringify(p.fields).includes("hemligt-ord-99"))).toBe(false);

  // Admin: block the domain; the bot cannot open it.
  const settings = await openSettings(page, "admin");
  const blocked = settings.getByTestId("blocked-domains");
  await blocked.getByTestId("blocked-domain-input").fill("localhost");
  await blocked.getByTestId("blocked-domain-add").click();
  await expect(blocked.getByTestId("blocked-domain").filter({ hasText: "localhost" })).toBeVisible();
  await page.keyboard.press("Escape");
  await send(page, `öppna ${SITE}/nyheter`);
  await settled(page);
  await expect(lastBotMessage(page)).toContainText("spärrad");

  const again = await openSettings(page, "admin");
  await again.getByTestId("blocked-domain").filter({ hasText: "localhost" }).getByRole("button", { name: "Ta bort spärren för localhost" }).click();
  await expect(again.getByTestId("blocked-domain")).toHaveCount(0);
  await page.keyboard.press("Escape");
});
