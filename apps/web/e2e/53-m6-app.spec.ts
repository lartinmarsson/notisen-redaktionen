import { expect, test } from "@playwright/test";
import { enableBrowser, openInBrowser, settled } from "./browser-helpers";
import { apiBot } from "./collab-helpers";
import { FakeSite, SITE } from "./fake-site";
import { newSignedInPage, openBotSettings, openSettings, PHONE, send, signIn, unique } from "./helpers";
import { raiseBotCap } from "./m6-helpers";
import { openBotOnPhone, sendAndWait } from "./proactive-helpers";

/**
 * The app's smaller milestone 6 parts: a card closed by a new message and "Ta upp igen"; the one
 * line about unavailable browser tools; Avancerat on an admin's model; a new bot without a fixed
 * colour; the vault updated live; on a phone, the keyboard comes up when the page's text field has
 * focus.
 */
const site = new FakeSite();
test.beforeAll(async ({ browser }) => {
  await site.start();
  await raiseBotCap(browser);
});
test.afterAll(async () => site.stop());

test("a new message closes the card without a decision; Ta upp igen sends it back to the bot", async ({ page }) => {
  await signIn(page, "Fredrik");
  const bot = await apiBot(page.request, "Stängd");
  await page.goto(`/bot/${bot.id}`);
  await send(page, "mejla test@example.com hej");
  const card = page.getByTestId("approval-card").last();
  await expect(card).toHaveAttribute("data-status", "pending");
  const id = await card.getAttribute("data-approval-id");

  await sendAndWait(page, "Strunt i det, vi tar det sen");
  const closed = page.locator(`[data-testid="approval-card"][data-approval-id="${id}"]`);
  await expect(closed).toHaveAttribute("data-status", "cancelled");
  await expect(closed).toHaveAttribute("data-closed-by-message", "true");
  await expect(closed).toContainText("Stängd utan beslut · Skicka e-post");
  await expect(closed.getByTestId("approval-resolution-note")).toContainText("du skrev ett nytt meddelande");
  // Quiet: no decision buttons.
  await expect(closed.getByRole("button", { name: "Tillåt en gång" })).toHaveCount(0);

  const headline = (await closed.getByTestId("approval-headline").innerText()).trim();
  await closed.getByTestId("approval-take-up").click();
  await expect(closed.getByTestId("approval-take-up-sent")).toHaveText("Skickat");
  await expect(page.getByTestId("user-message").last()).toContainText(`Ta upp igen: ${headline}`);
  await settled(page);
  // Whatever the bot asked again is answered, so nothing is left waiting.
  const again = page.locator('[data-testid="approval-card"][data-status="pending"]');
  for (let i = await again.count(); i > 0; i--) await again.first().getByRole("button", { name: "Neka" }).click();
});

test("browser tools unavailable: one line in Verktyg och appar, with the way to Webbläsare", async ({ page }) => {
  await signIn(page, "Fredrik");
  const bot = await apiBot(page.request, "Utan webbläsare");
  await page.goto(`/bot/${bot.id}`);
  const panel = await openBotSettings(page, "Verktyg och appar");
  const note = panel.getByTestId("browser-tools-unavailable");
  await expect(note).toHaveCount(1);
  await expect(note).toContainText("Webbläsaren är avstängd för boten");
  await note.getByTestId("browser-tools-open-settings").click();
  await expect(panel.getByTestId("group-browser")).toHaveAttribute("data-open", "true");
  await expect(panel.getByTestId("group-browser")).toBeInViewport();

  // With the browser on, the line is gone.
  await enableBrowser(page.request, bot.id);
  await page.reload();
  const again = await openBotSettings(page, "Verktyg och appar");
  await expect(again.getByTestId("builtin-tools")).toBeVisible();
  await expect(again.getByTestId("browser-tools-unavailable")).toHaveCount(0);
});

test("Avancerat on a model: the maker (guessed, set, guessed again), prompt caching and the cached price", async ({ browser }) => {
  const { context, page } = await newSignedInPage(browser, "Martin");
  const providers = (await (await page.request.get("/api/admin/providers")).json()) as { providers: { id: string }[] };
  const name = `claude-avancerad-${Math.random().toString(36).slice(2, 6)}`;
  const created = await page.request.post("/api/admin/models", { data: { providerId: providers.providers[0]!.id, name, displayName: name, enabled: false } });
  expect(created.status(), await created.text()).toBe(201);
  const model = ((await created.json()) as { model: { id: string } }).model;
  const read = async () =>
    ((await (await page.request.get("/api/admin/models")).json()) as { models: { id: string; vendor: string | null; promptCaching: boolean; cachedInputPricePerMTok: number | null }[] }).models.find(
      (m) => m.id === model.id,
    )!;
  try {
    const dialog = await openSettings(page, "admin");
    const row = dialog.locator(`[data-testid="admin-model"][data-model="${name}"]`);
    await expect(row.getByTestId("model-vendor-summary")).toHaveText(" · Anthropic (gissad)");
    await expect(row.getByTestId("model-advanced")).toHaveCount(0);
    await row.getByTestId("model-advanced-toggle").click();
    const adv = row.getByTestId("model-advanced");
    await expect(adv.getByTestId("model-vendor")).toHaveValue("Anthropic");
    await expect(adv.getByTestId("model-vendor-guessed")).toHaveText("gissad");
    await expect(adv.getByTestId("model-vendor-auto")).toHaveCount(0);

    await adv.getByTestId("model-vendor").fill("Mistral");
    await adv.getByTestId("model-vendor-save").click();
    await expect(row.getByTestId("model-vendor-summary")).toHaveText(" · Mistral");
    await expect(adv.getByTestId("model-vendor-guessed")).toHaveCount(0);
    await adv.getByTestId("model-vendor-auto").click();
    await expect(row.getByTestId("model-vendor-summary")).toHaveText(" · Anthropic (gissad)");

    await adv.getByRole("switch", { name: `Cachning av prompt för ${name}` }).click();
    await expect.poll(async () => (await read()).promptCaching).toBe(true);
    await adv.getByTestId("model-cached-price").fill("0,5");
    await adv.getByTestId("model-cached-save").click();
    await expect.poll(async () => (await read()).cachedInputPricePerMTok).toBe(0.5);
    await expect(adv.getByTestId("model-cached-price")).toHaveValue("0.5");
  } finally {
    await context.close();
  }
});

test("a new bot gets the hub's colour unless one is picked", async ({ page }) => {
  await signIn(page, "Kristoffer");
  await page.getByTestId("new-bot").click();
  const dialog = page.getByRole("dialog", { name: "Ny bot" });
  const name = unique("Färglös");
  await dialog.getByLabel("Namn").fill(name);
  const request = page.waitForRequest((r) => r.method() === "POST" && new URL(r.url()).pathname === "/api/bots");
  await dialog.getByRole("button", { name: "Skapa" }).click();
  const body = (await request).postDataJSON() as { avatar: { kind: string; color?: string } };
  expect(body.avatar.kind).toBe("initial");
  expect(body.avatar.color).toBeUndefined();
  await expect(page.getByTestId("chat-title")).toHaveText(name);
});

test("the vault updates live: a login added or removed elsewhere shows at once", async ({ page }) => {
  await signIn(page, "Kristoffer");
  const dialog = await openSettings(page, "vault");
  await expect(dialog.getByTestId("vault-section")).toBeVisible();
  const title = unique("Livevalv");
  const res = await page.request.post("/api/vault/logins", { data: { title, site: "valv.exempel.se", username: "kristoffer", password: "Hemligt-valv-1" } });
  expect(res.status(), await res.text()).toBe(201);
  const { login } = (await res.json()) as { login: { id: string } };
  const row = dialog.getByTestId("vault-login").filter({ hasText: title });
  await expect(row).toBeVisible();
  await expect(row.getByTestId("vault-login-site")).toHaveText("valv.exempel.se");
  await expect(dialog).not.toContainText("Hemligt-valv-1");
  const del = await page.request.delete(`/api/vault/logins/${login.id}`);
  expect(del.status(), await del.text()).toBeLessThan(300);
  await expect(row).toHaveCount(0);
});

test.describe("phone", () => {
  test.use(PHONE);
  test("phone: a tap in the page's text field brings up the keyboard, and what is typed goes to the field", async ({ page, browser }) => {
    await signIn(page, "Martin");
    const bot = await apiBot(page.request, "Tangentbord");
    await enableBrowser(page.request, bot.id);
    await openBotOnPhone(page, bot.name);
    await openInBrowser(page, `${SITE}/kontakt`);

    const sent: { type: string; [k: string]: unknown }[] = [];
    page.on("websocket", (ws) => ws.on("framesent", (f) => typeof f.payload === "string" && sent.push(JSON.parse(f.payload))));
    await page.goto("/webblasare");
    const screen = page.getByTestId("live-screen");
    await expect(page.getByTestId("live-takeover")).toBeEnabled();
    await expect(screen).not.toHaveAttribute("data-frames", "0");
    await page.getByTestId("live-takeover").tap();
    await expect(page.getByTestId("live-takeover")).toHaveText("Lämna tillbaka");
    const keyboard = page.getByTestId("live-keyboard");
    await expect(keyboard).toHaveAttribute("data-page-focus", "none");
    await expect(keyboard).not.toBeFocused();

    // Where the name field is on the bot's page: the same page laid out at the same size.
    const width = Number(await screen.getAttribute("data-page-width"));
    const height = Number(await screen.getAttribute("data-page-height"));
    const probe = await browser.newContext({ viewport: { width, height } });
    const probePage = await probe.newPage();
    await probePage.goto(`${SITE}/kontakt`);
    const field = (await probePage.locator("#namn").boundingBox())!;
    await probe.close();

    try {
      const canvas = page.getByTestId("live-canvas");
      const box = (await canvas.boundingBox())!;
      const scale = box.width / width;
      await canvas.tap({ position: { x: (field.x + field.width / 2) * scale, y: (field.y + field.height / 2) * scale } });
      await expect(keyboard).toHaveAttribute("data-page-focus", "text");
      await expect(keyboard).toBeFocused();
      await expect(page.getByTestId("live-keyboard-note")).toHaveText("Tangentbordet skriver i fältet");

      await page.keyboard.insertText("Anna");
      await expect.poll(() => sent).toContainEqual({ type: "text", text: "Anna" });
      // Nothing typed stays in the app.
      await expect(keyboard).toHaveValue("");

      // A tap outside any field: the keyboard goes away.
      await canvas.tap({ position: { x: box.width - 6, y: box.height - 6 } });
      await expect(keyboard).toHaveAttribute("data-page-focus", "none");
      await expect(keyboard).not.toBeFocused();
    } finally {
      await page.getByTestId("live-takeover").tap();
      await expect(page.getByTestId("live-takeover")).toHaveText("Ta över");
    }
  });
});
