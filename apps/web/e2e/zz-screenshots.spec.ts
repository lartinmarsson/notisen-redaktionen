import { type Browser, expect, type Page, test } from "@playwright/test";
import {
  addConnector,
  addToolModel,
  connectNoAuth,
  connectorGroup,
  createBotOnModel,
  openConnectorsAdmin,
  reviewTool,
  setAccess,
} from "./connector-helpers";
import { startFakeMcp } from "./fake-mcp";
import { startFakeOpenAI } from "./fake-openai";
import { createBot, lastBotMessage, openDetails, openSettings, PHONE, send, signIn } from "./helpers";

/**
 * Not a test: renders the screenshots used for design review. Runs only with
 * SHOTS_DIR=/some/dir pnpm test:e2e zz-screenshots
 */
const dir = process.env.SHOTS_DIR;
test.skip(!dir, "SHOTS_DIR is not set");
test.setTimeout(180_000);

/** Waits until the bot's run is over, so the next message starts a new task instead of steering. */
async function idle(page: Page) {
  await expect(page.getByTestId("stop-button")).toBeHidden({ timeout: 20_000 });
}

async function setUp(page: Page) {
  await signIn(page, "Martin");
  await createBot(page, "Researchern");
  const panel = await openDetails(page, "Detaljer");
  await panel.getByLabel("Etikett").fill("Research och fakta");
  await panel.getByLabel("Område").fill("Bakgrund, siffror och källor till dagens artiklar.");
  await panel.getByLabel("Instruktioner").fill("Svara kort. Ange alltid källa. Fråga innan du kontaktar någon utanför redaktionen.");
  await panel.getByTestId("save-profile").click();
  await panel.getByTestId("close-details").click();
  await send(page, "kom ihåg att jag bevakar kommunfullmäktige i Luleå");
  await expect(lastBotMessage(page)).toContainText("minnet");
  await idle(page);
  await send(page, "kom ihåg att källor ska länkas i slutet av svaret");
  await expect(lastBotMessage(page)).toContainText("minnet");
  await idle(page);
  await send(page, "vad är klockan");
  await expect(lastBotMessage(page)).toContainText("Klart");
  await idle(page);
  await send(page, "hämta https://www.lulea.se/kommun-och-politik");
  await expect(lastBotMessage(page)).toHaveAttribute("data-status", "complete", { timeout: 20_000 });
  await idle(page);
  await send(
    page,
    "mejla nyhetschef@notisen.se Hej! Kommunfullmäktige i Luleå tar upp budgeten på måndag. Jag bevakar och skickar en text före kl. 16.",
  );
  await expect(page.getByTestId("approval-card").last()).toHaveAttribute("data-status", "pending");
}

async function shoot(browser: Browser, scheme: "light" | "dark") {
  const context = await browser.newContext({
    baseURL: "http://localhost:3100",
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
    colorScheme: scheme,
    locale: "sv-SE",
    timezoneId: "Europe/Stockholm",
  });
  const page = await context.newPage();
  await signIn(page, "Martin");
  await page.getByTestId("own-bots").locator('[data-bot-name="Researchern"] a').click();
  await expect(page.getByTestId("approval-card").last()).toBeVisible();
  const p = (name: string) => `${dir}/${scheme}-${name}.png`;
  await page.waitForTimeout(300);
  await page.screenshot({ path: p("01-chat-approval") });

  for (const [i, tab] of (["Detaljer", "Verktyg", "Minne", "Logg"] as const).entries()) {
    await openDetails(page, tab);
    if (tab === "Logg") await page.getByTestId("run-row").nth(1).getByRole("button").click();
    await page.waitForTimeout(200);
    await page.screenshot({ path: p(`0${i + 2}-details-${tab.toLowerCase()}`) });
  }
  await page.getByTestId("close-details").click();

  await page.getByTestId("new-bot").click();
  const dialog = page.getByRole("dialog", { name: "Ny bot" });
  await dialog.getByLabel("Namn").fill("Granskaren");
  await dialog.getByRole("radio", { name: "Sexhörning" }).click();
  await dialog.getByRole("radio", { name: "Färg #0F766E" }).click();
  await page.screenshot({ path: p("06-create-bot") });
  await page.keyboard.press("Escape");

  const settings = await openSettings(page, "admin");
  await expect(settings.getByTestId("provider").first()).toBeVisible();
  await page.screenshot({ path: p("07-settings-admin") });
  await settings.getByTestId("settings-nav-general").click();
  await page.screenshot({ path: p("08-settings-general") });
  await settings.getByTestId("settings-nav-outbox").click();
  await page.screenshot({ path: p("09-settings-outbox") });
  await page.keyboard.press("Escape");

  await page.getByTestId("pending-link").click();
  await expect(page.getByTestId("pending-list").getByTestId("approval-card").first()).toBeVisible();
  await page.screenshot({ path: p("10-vantar-pa-dig") });
  await context.close();

  const phone = await browser.newContext({ ...PHONE, baseURL: "http://localhost:3100", colorScheme: scheme, locale: "sv-SE", timezoneId: "Europe/Stockholm" });
  const mp = await phone.newPage();
  await signIn(mp, "Martin");
  await mp.getByTestId("open-sidebar").click();
  await mp.waitForTimeout(300);
  await mp.screenshot({ path: p("11-phone-sidebar") });
  await mp.getByRole("dialog", { name: "Sidopanel" }).locator('[data-bot-name="Researchern"] a').click();
  await expect(mp.getByTestId("approval-card").last()).toBeVisible();
  await mp.waitForTimeout(300);
  await mp.screenshot({ path: p("12-phone-approval") });
  await mp.getByTestId("transcript").evaluate((el) => (el.scrollTop = el.scrollHeight - el.clientHeight - 700));
  await mp.waitForTimeout(200);
  await mp.screenshot({ path: p("13-phone-chat") });
  await phone.close();
}

test("screenshots", async ({ page, browser }) => {
  await setUp(page);
  await shoot(browser, "light");
  await shoot(browser, "dark");
});

/** Koppla appar, the admin form, tool review, the Verktyg tab and a connector approval card. */
async function shootConnectors(browser: Browser, scheme: "light" | "dark", botId: string) {
  for (const device of ["desktop", "phone"] as const) {
    const context = await browser.newContext({
      ...(device === "phone" ? PHONE : { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 }),
      baseURL: "http://localhost:3100",
      colorScheme: scheme,
      locale: "sv-SE",
      timezoneId: "Europe/Stockholm",
    });
    const page = await context.newPage();
    const p = (name: string) => `${dir}/${scheme}-${device}-${name}.png`;
    await signIn(page, "Martin");

    await page.goto("/kopplingar");
    await expect(page.getByTestId("connector-card").first()).toBeVisible();
    await page.waitForTimeout(300);
    await page.screenshot({ path: p("20-koppla-appar"), fullPage: device === "phone" });

    const settings = await openConnectorsAdmin(page);
    await settings.getByTestId("add-connector").click();
    const form = settings.getByTestId("connector-form");
    await form.getByLabel("Namn", { exact: true }).fill("Kalender");
    await form.getByLabel("Serverns adress (MCP)").fill("https://mcp.exempel.se/kalender/mcp");
    await form.getByTestId("auth-mode").selectOption("oauth");
    await form.scrollIntoViewIfNeeded();
    await page.waitForTimeout(200);
    await page.screenshot({ path: p("21-admin-connector-form") });
    await form.getByLabel("Klienthemlighet (valfritt)").scrollIntoViewIfNeeded();
    await page.waitForTimeout(200);
    await page.screenshot({ path: p("21b-admin-connector-form-oauth") });
    await form.getByTestId("connector-kind").getByRole("radio", { name: "Kommando på hubben (stdio)" }).click();
    await form.getByLabel("Kommando", { exact: true }).fill("npx");
    await form.getByLabel("Argument (ett per rad)").fill("-y\n@exempel/mcp-arkiv");
    await form.getByTestId("command-fields").scrollIntoViewIfNeeded();
    await page.waitForTimeout(200);
    await page.screenshot({ path: p("21c-admin-connector-form-command") });
    await form.getByRole("button", { name: "Avbryt" }).click();

    const admin = settings.locator('[data-testid="admin-connector"][data-connector-name="Anteckningar"]');
    await admin.getByTestId("review-tools").click();
    await expect(settings.getByTestId("tool-review")).toBeVisible();
    await settings.getByTestId("review-row").nth(0).getByRole("checkbox").check();
    await settings.getByTestId("review-row").nth(1).getByRole("checkbox").check();
    await settings.getByTestId("review-row").nth(0).scrollIntoViewIfNeeded();
    await page.waitForTimeout(200);
    await page.screenshot({ path: p("22-tool-review") });
    await page.keyboard.press("Escape");

    await page.goto(`/bot/${botId}`);
    await expect(page.getByTestId("approval-card").last()).toBeVisible();
    await page.waitForTimeout(300);
    await page.screenshot({ path: p("24-connector-approval") });
    const panel = await openDetails(page, "Verktyg");
    const group = connectorGroup(panel, "Anteckningar");
    await group.getByRole("heading", { name: "Anteckningar" }).evaluate((el) => el.scrollIntoView({ block: "start" }));
    await page.waitForTimeout(200);
    await page.screenshot({ path: p("23-verktyg-tab") });
    await context.close();
  }
}

test("screenshots: connectors", async ({ page, browser }) => {
  const openai = await startFakeOpenAI();
  const notes = await startFakeMcp({ extraTools: 30 });
  const keyed = await startFakeMcp({ auth: "keys", keys: { "k": "martin" } });
  try {
    await signIn(page, "Martin");
    const { id: notesId } = await addConnector(page.request, { name: "Anteckningar", url: notes.mcpUrl });
    await page.request.patch(`/api/admin/connectors/${notesId}`, {
      data: { description: "Redaktionens gemensamma anteckningar och rapporter.", icon: { initial: "A", color: "#0F766E" } },
    });
    await connectNoAuth(page.request, notesId);
    const { id: keyId } = await addConnector(page.request, {
      name: "Arkivet",
      url: keyed.mcpUrl,
      auth: { mode: "user_secret", secretLabel: "API-nyckel till Arkivet" },
    });
    await page.request.patch(`/api/admin/connectors/${keyId}`, { data: { description: "Sök i tidningens arkiv sedan 1998." } });
    const { id: offId } = await addConnector(page.request, { name: "Bildbanken", url: `${notes.baseUrl}/mcp?b` });
    await page.request.patch(`/api/admin/connectors/${offId}`, { data: { enabled: false, description: "Bilder och rättigheter." } });

    const modelId = await addToolModel(page.request, openai.baseUrl);
    const botId = await createBotOnModel(page.request, "Assistenten", modelId);
    await setAccess(page.request, botId, notesId, "read_write");
    await page.goto(`/bot/${botId}`);
    await send(
      page,
      'anropa send_message {"to":"nyhetschef@notisen.se","message":{"subject":"Budgeten i Luleå","body":"Kommunfullmäktige tar upp budgeten på måndag. Jag bevakar och skickar en text före kl. 16.","tags":["kommun","budget"]},"priority":2}',
    );
    await expect(page.getByTestId("approval-card").last()).toHaveAttribute("data-status", "pending", { timeout: 20_000 });

    await shootConnectors(browser, "light", botId);
    await shootConnectors(browser, "dark", botId);
  } finally {
    await notes.stop();
    await keyed.stop();
    await openai.close();
  }
});

type Person = { name: "Martin" | "Fredrik" };

async function personPage(browser: Browser, who: Person["name"], scheme: "light" | "dark", device: "desktop" | "phone") {
  const context = await browser.newContext({
    ...(device === "phone" ? PHONE : { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 }),
    baseURL: "http://localhost:3100",
    colorScheme: scheme,
    locale: "sv-SE",
    timezoneId: "Europe/Stockholm",
  });
  const page = await context.newPage();
  await signIn(page, who);
  return { context, page };
}

/** Bot asks bot: Väntar på dig with all three kinds, the inline row, the exchange view, the setting. */
test("screenshots: ask bot", async ({ browser }) => {
  const openai = await startFakeOpenAI();
  const keys: Record<string, string> = { "nyckel-fredrik": "fredrik" };
  const archive = await startFakeMcp({ auth: "keys", keys });
  const martin = await personPage(browser, "Martin", "light", "desktop");
  const fredrik = await personPage(browser, "Fredrik", "light", "desktop");
  try {
    const modelId = await addToolModel(martin.page.request, openai.baseUrl);
    const { id: archiveId } = await addConnector(martin.page.request, {
      name: "Arkivet",
      url: archive.mcpUrl,
      auth: { mode: "user_secret", secretLabel: "API-nyckel till Arkivet" },
    });
    const ekonomi = await createBotOnModel(martin.page.request, "Ekonomi", modelId);
    await martin.page.request.patch(`/api/bots/${ekonomi}`, { data: { label: "Budget och bokslut" } });

    const salj = (
      (await (await fredrik.page.request.post("/api/bots", { data: { name: "Sälj", label: "Kunder och annonser" } })).json()) as {
        bot: { id: string };
      }
    ).bot.id;
    const arkiv = await createBotOnModel(fredrik.page.request, "Arkivbot", modelId);
    expect((await fredrik.page.request.post(`/api/connectors/${archiveId}/connect`, { data: { secret: "nyckel-fredrik" } })).status()).toBe(200);
    // A per-person key connector lists its tools once someone has connected.
    await expect.poll(async () => (await (await martin.page.request.get(`/api/admin/connectors/${archiveId}/tools`)).json()).tools.length).toBeGreaterThan(0);
    await reviewTool(martin.page.request, archiveId, "list_notes", "read");
    await setAccess(fredrik.page.request, arkiv, archiveId, "read");

    // 1. An approval in Fredrik's own chat.
    await fredrik.page.goto(`/bot/${salj}`);
    await send(fredrik.page, "mejla annons@kund.se Hej! Här kommer offerten för helgens annonsplats.");
    await expect(fredrik.page.getByTestId("approval-card").last()).toHaveAttribute("data-status", "pending");
    // 2. A connector that needs a new sign-in: the key stops working.
    delete keys["nyckel-fredrik"];
    await fredrik.page.goto(`/bot/${arkiv}`);
    await send(fredrik.page, "anropa list_notes {}");
    await expect(fredrik.page.getByTestId("chat-needs-sign-in")).toBeVisible({ timeout: 20_000 });
    // 3. Martin's Ekonomi asks Fredrik's Sälj, with context.
    await martin.page.goto(`/bot/${ekonomi}`);
    await send(
      martin.page,
      'anropa ask_bot {"recipient":"Sälj","question":"Hur många annonsörer har bokat inför december, och ligger vi över förra året?","context":"Bokslut Q4. Budgeten räknar med 38 annonsörer i december (34 i fjol)."}',
    );
    await expect(martin.page.getByTestId("exchange-row").last()).toHaveAttribute("data-status", "awaiting_permission", { timeout: 20_000 });
    const exchangeId = (await martin.page.getByTestId("exchange-row").last().getAttribute("data-exchange-id"))!;

    for (const scheme of ["light", "dark"] as const) {
      for (const device of ["desktop", "phone"] as const) {
        const f = await personPage(browser, "Fredrik", scheme, device);
        await f.page.goto("/vantar");
        await expect(f.page.getByTestId("ask-permission-card")).toBeVisible();
        await expect(f.page.getByTestId("inbox-connector-auth")).toBeVisible();
        await f.page.waitForTimeout(300);
        await f.page.screenshot({ path: `${dir}/${scheme}-${device}-30-vantar-pa-dig-tre-slag.png`, fullPage: device === "phone" });
        await f.context.close();
      }
    }

    // Fredrik allows always: the answer reaches Ekonomi, and Sälj's list gets an entry.
    await fredrik.page.goto("/vantar");
    await fredrik.page.getByTestId("ask-permission-card").getByRole("button", { name: "Tillåt alltid" }).click();
    await expect(martin.page.getByTestId("exchange-row").last()).toHaveAttribute("data-status", "answered", { timeout: 20_000 });

    for (const scheme of ["light", "dark"] as const) {
      for (const device of ["desktop", "phone"] as const) {
        const m = await personPage(browser, "Martin", scheme, device);
        await m.page.goto(`/bot/${ekonomi}`);
        const row = m.page.getByTestId("exchange-row").last();
        await row.getByRole("button", { name: /frågade/ }).click();
        await expect(row.getByTestId("exchange-answer")).toBeVisible();
        await row.evaluate((el) => el.scrollIntoView({ block: "center" }));
        await m.page.waitForTimeout(300);
        await m.page.screenshot({ path: `${dir}/${scheme}-${device}-31-inline-fraga.png` });
        await m.page.goto(`/fraga/${exchangeId}`);
        await expect(m.page.getByTestId("exchange-outcome")).toBeVisible();
        await m.page.waitForTimeout(300);
        await m.page.screenshot({ path: `${dir}/${scheme}-${device}-32-fraga-fragarens-vy.png`, fullPage: device === "phone" });
        await m.context.close();

        const f = await personPage(browser, "Fredrik", scheme, device);
        await f.page.goto(`/fraga/${exchangeId}`);
        await expect(f.page.getByTestId("exchange-steps")).toBeVisible();
        await f.page.waitForTimeout(300);
        await f.page.screenshot({ path: `${dir}/${scheme}-${device}-33-fraga-mottagarens-vy.png`, fullPage: device === "phone" });
        await f.page.goto(`/bot/${salj}`);
        const panel = await openDetails(f.page, "Samarbete");
        await expect(panel.getByTestId("ask-entry")).toHaveCount(1);
        await f.page.waitForTimeout(300);
        await f.page.screenshot({ path: `${dir}/${scheme}-${device}-34-samarbete-installning.png` });
        await f.context.close();
      }
    }
  } finally {
    await martin.context.close();
    await fredrik.context.close();
    await archive.stop();
    await openai.close();
  }
});
