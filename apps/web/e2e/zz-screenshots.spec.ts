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
import { sendAndWait } from "./proactive-helpers";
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

/** Milestone 3, the rest: the hand-over row and card, the board and a post, a group with several speakers, a new group. */
test("screenshots: handoff, board, groups", async ({ browser }) => {
  const martin = await personPage(browser, "Martin", "light", "desktop");
  const fredrik = await personPage(browser, "Fredrik", "light", "desktop");
  const mk = async (page: Page, name: string, label: string) => {
    const res = await page.request.post("/api/bots", { data: { name, label } });
    expect(res.status(), await res.text()).toBe(201);
    return ((await res.json()) as { bot: { id: string } }).bot.id;
  };
  try {
    const kassor = await mk(martin.page, "Kassören", "Budget och fakturor");
    const saljare = await mk(martin.page, "Säljaren", "Annonser och kunder");
    const fakta = await mk(martin.page, "Faktakollen", "Källor och siffror");

    // 1. A hand-over between Martin's own bots.
    await martin.page.goto(`/bot/${kassor}`);
    await send(
      martin.page,
      "lämna över till Säljaren: Offerten till Bygg AB är klar för granskning, priset är 42 000 kr återstår: Skicka den till kunden före fredag",
    );
    await expect(martin.page.getByTestId("handoff-row").last()).toHaveAttribute("data-status", "completed", { timeout: 30_000 });

    // 2. The board: a bot's finding, a person's question with comments, one taken and one done.
    await martin.page.goto(`/bot/${fakta}`);
    await send(martin.page, "anslå Nya befolkningssiffror för Luleå: SCB har publicerat kvartalets siffror, Luleå växer med 0,8 %.");
    await expect(martin.page.locator('[data-testid="tool-row"][data-tool="board_post"]').last()).toHaveAttribute("data-outcome", "ok", {
      timeout: 20_000,
    });
    const post = async (page: Page, data: Record<string, string>) =>
      ((await (await page.request.post("/api/board", { data })).json()) as { post: { id: string } }).post.id;
    const question = await post(fredrik.page, {
      title: "Vem har kontakt med tryckeriet i Boden?",
      body: "Vi behöver flytta tryckningen av helgnumret en timme. Någon som har ett direktnummer?",
      area: "Produktion",
      kind: "question",
    });
    await fredrik.page.request.post(`/api/board/${question}/comments`, { data: { text: "Jag tror Kristoffer pratade med dem i somras." } });
    await martin.page.request.post(`/api/board/${question}/comments`, { data: { text: "Jag kollar i min telefon och återkommer." } });
    const taken = await post(martin.page, { title: "Annonsplats i helgnumret saknar bild", area: "Sälj", kind: "question" });
    await fredrik.page.request.patch(`/api/board/${taken}`, { data: { status: "taken" } });
    const done = await post(fredrik.page, { title: "Faktura 1043 dubbelbokad", area: "Ekonomi", kind: "finding" });
    await fredrik.page.request.patch(`/api/board/${done}`, { data: { status: "done", result: "Krediterad i dag." } });

    // 3. A group with several speakers and a hand-over of the floor.
    const groupId = (
      (await (
        await martin.page.request.post("/api/groups", { data: { botIds: [kassor, saljare, fakta], name: "Morgonmötet" } })
      ).json()) as { group: { id: string } }
    ).group.id;
    await martin.page.goto(`/grupp/${groupId}`);
    await send(martin.page, "@alla god morgon, vad står på agendan i dag?");
    await expect(martin.page.getByTestId("group-view").getByTestId("bot-message")).toHaveCount(3, { timeout: 30_000 });
    await expect(martin.page.getByTestId("stop-button")).toBeHidden({ timeout: 20_000 });
    await send(martin.page, "@Kassören skicka vidare till Säljaren");
    await expect(martin.page.getByTestId("group-view").getByTestId("bot-message")).toHaveCount(5, { timeout: 30_000 });
    await expect(martin.page.getByTestId("stop-button")).toBeHidden({ timeout: 20_000 });

    for (const scheme of ["light", "dark"] as const) {
      for (const device of ["desktop", "phone"] as const) {
        const m = await personPage(browser, "Martin", scheme, device);
        const p = m.page;
        await p.goto(`/bot/${kassor}`);
        const row = p.getByTestId("handoff-row").last();
        await row.getByRole("button", { name: /lämnade över/ }).click();
        await expect(row.getByTestId("handoff-summary")).toBeVisible();
        await row.evaluate((el) => el.scrollIntoView({ block: "center" }));
        await p.waitForTimeout(300);
        await p.screenshot({ path: `${dir}/${scheme}-${device}-40-overlamning-rad.png` });

        await p.goto(`/bot/${saljare}`);
        await expect(p.getByTestId("handoff-message")).toBeVisible();
        await p.getByTestId("handoff-message").evaluate((el) => el.scrollIntoView({ block: "start" }));
        await p.waitForTimeout(300);
        await p.screenshot({ path: `${dir}/${scheme}-${device}-41-overlamning-kort.png` });

        await p.goto("/anslagstavla");
        await expect(p.getByTestId("board-post").first()).toBeVisible();
        await p.waitForTimeout(300);
        await p.screenshot({ path: `${dir}/${scheme}-${device}-42-anslagstavla.png` });

        await p.goto(`/anslagstavla/${question}`);
        await expect(p.getByTestId("board-comment")).toHaveCount(2);
        await p.waitForTimeout(300);
        await p.screenshot({ path: `${dir}/${scheme}-${device}-43-inlagg.png`, fullPage: device === "phone" });

        await p.goto(`/grupp/${groupId}`);
        await expect(p.getByTestId("group-view").getByTestId("bot-message")).toHaveCount(5);
        await p.waitForTimeout(500);
        await p.screenshot({ path: `${dir}/${scheme}-${device}-44-grupp.png` });

        await p.getByTestId("composer-input").fill("Kan @");
        await expect(p.getByTestId("mention-list")).toBeVisible();
        await p.waitForTimeout(200);
        await p.screenshot({ path: `${dir}/${scheme}-${device}-45-grupp-namna.png` });
        await p.getByTestId("composer-input").fill("");

        if (device === "phone") {
          await p.getByTestId("open-sidebar").click();
          await p.getByRole("dialog", { name: "Sidopanel" }).getByTestId("new-group").click();
        } else {
          await p.getByTestId("new-group").click();
        }
        const form = p.getByTestId("create-group-form");
        for (const name of ["Kassören", "Faktakollen"]) await form.locator(`[data-testid="group-pick"][data-bot-name="${name}"]`).check();
        await p.waitForTimeout(300);
        await p.screenshot({ path: `${dir}/${scheme}-${device}-46-ny-grupp.png` });
        await m.context.close();
      }
    }
  } finally {
    await martin.context.close();
    await fredrik.context.close();
  }
});

/** Milestone 4: tiers, routines, webhooks, suggestions, notifications and the brief. */
test("screenshots: proactivity", async ({ browser }) => {
  const martin = await personPage(browser, "Martin", "light", "desktop");
  const m = martin.page;
  const ok = async (res: Promise<import("@playwright/test").APIResponse>) => {
    const r = await res;
    expect(r.ok(), await r.text()).toBe(true);
    return (await r.json()) as Record<string, { id: string }>;
  };
  try {
    await ok(m.request.patch("/api/notifications/settings", { data: { workHours: { days: [1, 2, 3, 4, 5, 6, 7], from: "00:00", to: "23:59" } } }));
    const created = await m.request.post("/api/bots", { data: { name: "Annonsbevakaren", label: "Annonser och kampanjer" } });
    if (created.status() === 409) await ok(m.request.patch("/api/admin/settings", { data: { botCapPerUser: 100 } }));
    const botId = (
      created.ok() ? ((await created.json()) as { bot: { id: string } }) : await ok(m.request.post("/api/bots", { data: { name: "Annonsbevakaren", label: "Annonser och kampanjer" } }))
    ).bot.id;
    await ok(m.request.patch(`/api/bots/${botId}`, { data: { area: "Annonser, kampanjer och annonsörer", selfCheck: "always" } }));

    // A message on Tung, and one whose draft the review failed.
    await m.goto(`/bot/${botId}`);
    await m.getByTestId("tier-choice").click();
    await m.locator('[data-testid="tier-option"][data-tier="heavy"]').click();
    await sendAndWait(m, "Hur gick vårens kampanj jämfört med i fjol?");
    await sendAndWait(m, "Sammanfatta veckans annonsbokningar, underkänn utkastet");
    await expect(lastBotMessage(m)).toContainText("Rättat svar");

    // Routines: two saved, one run.
    for (const text of ["varje fredag 15.00: sammanställ veckans annonsintäkter", "vardagar kl 8: läs igenom nattens bokningar"]) {
      const { proposal } = (await ok(m.request.post(`/api/bots/${botId}/routines/parse`, { data: { text } }))) as unknown as {
        proposal: { name: string; task: string; schedule: unknown };
      };
      await ok(m.request.post(`/api/bots/${botId}/routines`, { data: { name: proposal.name, task: proposal.task, schedule: proposal.schedule, sourceText: text } }));
    }
    const { routines } = (await (await m.request.get(`/api/bots/${botId}/routines`)).json()) as { routines: { id: string }[] };
    await ok(m.request.post(`/api/routines/${routines.at(-1)!.id}/run`));

    // A webhook, and suggestions from a scan of the board.
    await ok(m.request.post(`/api/bots/${botId}/webhooks`, { data: { name: "Nya annonsörer", task: "Sammanfatta den nya annonsören i en mening." } }));
    for (const title of ["Ica Maxi vill boka helguppslag i december", "Annonsören Bygg AB har inte betalat novemberfakturan"]) {
      await ok(m.request.post("/api/board", { data: { title, body: "Behöver en kontakt i dag.", area: "Annonser", kind: "question" } }));
      await expect
        .poll(async () => ((await ok(m.request.post(`/api/bots/${botId}/scan/run`))) as unknown as { skipped: string | null }).skipped, { timeout: 20_000 })
        .toBeNull();
      await expect
        .poll(async () => ((await (await m.request.get(`/api/bots/${botId}/suggestions`)).json()) as { suggestions: { title: string }[] }).suggestions.some((s) => s.title.includes(title)), {
          timeout: 20_000,
        })
        .toBe(true);
    }

    // The morning brief, written by the main bot.
    await ok(m.request.post("/api/briefs/run"));
    const primary = ((await (await m.request.get("/api/bots")).json()) as { bots: { id: string; isPrimary: boolean }[] }).bots.find((b) => b.isPrimary)!.id;
    await m.goto(`/bot/${primary}`);
    await expect(m.getByTestId("brief-message").last()).toBeVisible({ timeout: 20_000 });
    await idle(m);

    for (const scheme of ["light", "dark"] as const) {
      for (const device of ["desktop", "phone"] as const) {
        const s = await personPage(browser, "Martin", scheme, device);
        const p = s.page;
        const shot = (n: string) => p.screenshot({ path: `${dir}/${scheme}-${device}-${n}.png` });
        await p.goto(`/bot/${botId}`);
        await expect(p.getByTestId("superseded-draft").last()).toBeVisible();
        await lastBotMessage(p).getByTestId("run-info-toggle").click();
        await lastBotMessage(p).evaluate((el) => el.scrollIntoView({ block: "end" }));
        await p.waitForTimeout(300);
        await shot("50-svar-niva-granskning");

        await p.getByTestId("tier-choice").click();
        await p.waitForTimeout(200);
        await shot("51-nivaval");
        await p.keyboard.press("Escape");

        const panel = await openDetails(p, "Detaljer");
        await panel.getByTestId("model-settings").evaluate((el) => el.scrollIntoView({ block: "start" }));
        await p.waitForTimeout(300);
        await shot("52-nivaer");

        await openDetails(p, "Rutiner");
        await panel.getByTestId("routine-text").fill("den 1:a varje månad kl 9: skicka månadens annonsintäkter till Fredrik");
        await panel.getByTestId("routine-parse").click();
        await expect(panel.getByTestId("routine-proposal")).toBeVisible();
        await p.waitForTimeout(300);
        await shot("53-rutinforslag");
        await panel.getByTestId("routine-proposal").getByRole("button", { name: "Avbryt" }).click();
        await panel.getByTestId("routine-history-toggle").last().click();
        await expect(panel.getByTestId("routine-run-row").first()).toBeVisible();
        await panel.getByTestId("routine-list").evaluate((el) => el.scrollIntoView({ block: "start" }));
        await p.waitForTimeout(300);
        await shot("54-rutiner");

        await openDetails(p, "Triggers");
        await panel.getByTestId("webhook-rotate").first().click();
        await panel.getByTestId("webhook-confirm").click();
        await expect(panel.getByTestId("webhook-secret-reveal")).toBeVisible();
        await panel.getByTestId("webhook-secret-reveal").evaluate((el) => el.scrollIntoView({ block: "start" }));
        await p.waitForTimeout(300);
        await shot("55-webhook-hemlighet");
        await panel.getByTestId("webhook-secret-done").click();

        await openDetails(p, "Förslag");
        await p.waitForTimeout(300);
        await shot("56-genomsokning");
        await panel.getByTestId("close-details").click();

        await p.goto("/vantar");
        await expect(p.getByTestId("pending-list").getByTestId("suggestion-card").first()).toBeVisible();
        await p.waitForTimeout(300);
        await shot("57-forslag");

        if (device === "phone") {
          await p.getByTestId("open-sidebar").click();
          await p.getByRole("dialog", { name: "Sidopanel" }).getByTestId("notification-bell").click();
        } else {
          await p.getByTestId("notification-bell").click();
        }
        await expect(p.getByTestId("notification").first()).toBeVisible();
        await p.waitForTimeout(300);
        await shot("58-notiser");
        await p.getByTestId("notification-settings-link").click();
        await expect(p.getByTestId("notifications-section")).toBeVisible();
        await p.waitForTimeout(300);
        await shot("59-notisinstallningar");
        await p.keyboard.press("Escape");

        await p.goto(`/bot/${primary}`);
        await p.getByTestId("brief-message").last().evaluate((el) => el.scrollIntoView({ block: "start" }));
        await p.waitForTimeout(300);
        await shot("60-brief");
        await s.context.close();
      }
    }
  } finally {
    await martin.context.close();
  }
});
