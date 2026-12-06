import { type APIRequestContext, type Browser, expect, type Page, test } from "@playwright/test";
import { addConnector, addToolModel, connectNoAuth, createBotOnModel, reviewTool, setAccess } from "./connector-helpers";
import { type FakeMail, type FakeMcp, startFakeMcp } from "./fake-mcp";
import { startFakeOpenAI } from "./fake-openai";
import { openBotSettings, openDetails, send, signIn } from "./helpers";
import { APP_URL } from "./env";

/**
 * Not a test: renders the screenshots of milestone 7 step C (from 180) for design review: "Nytt mejl" / "Ny fil"
 * in Starta vid händelse, the form, what it says without a source, the admin's "Källa för triggers" with
 * Testa, a watch's detail with its history and checks, the mail in the thread, a watch paused by failures
 * (detail and Väntar på dig), the search hits in the thread, and "Hur verktygen laddas" on top.
 * Runs only with SHOTS_DIR=/some/dir pnpm test:e2e zz-screenshots-m7d
 */
const dir = process.env.SHOTS_DIR;
test.skip(!dir, "SHOTS_DIR is not set");
test.setTimeout(600_000);

const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 };

const ids = { bot: "", connector: "", watch: "", paused: "", toolBot: "" };

const ago = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
const mail = (id: string, subject: string, name: string, email: string, date: string): FakeMail => ({
  id,
  subject,
  from: { name, email },
  date,
  snippet: `Hej! Bifogar ${subject.toLowerCase()}. Betalas inom 30 dagar.`,
  folder: "INBOX",
  webLink: `https://mail.example.com/${id}`,
});

async function ok<T>(res: Promise<import("@playwright/test").APIResponse>): Promise<T> {
  const r = await res;
  expect(r.status(), await r.text()).toBeLessThan(300);
  return (await r.json()) as T;
}

type T = { trigger: { id: string; watchingSince: string | null } };

async function createWatch(request: APIRequestContext, name: string, filter: Record<string, unknown>): Promise<string> {
  const { trigger } = await ok<T>(
    request.post(`/api/bots/${ids.bot}/connector-triggers`, {
      data: { connectorId: ids.connector, kind: "mail", name, task: "Sammanfatta nya fakturor och föreslå nästa steg.", filter, mode: "batch", intervalMinutes: 15 },
    }),
  );
  // The hub's own first poll notes what is there ("Bevakar från").
  await expect
    .poll(async () => (await ok<T>(request.get(`/api/connector-triggers/${trigger.id}`))).trigger.watchingSince, { timeout: 40_000 })
    .not.toBeNull();
  return trigger.id;
}

async function setUp(page: Page, mcp: FakeMcp, openaiUrl: string) {
  await signIn(page, "Martin");
  const cap = await page.request.patch("/api/admin/settings", { data: { botCapPerUser: 200 } });
  expect(cap.status(), await cap.text()).toBe(200);
  const model = await addToolModel(page.request, openaiUrl);

  mcp.mailbox.push(
    mail("m1", "Faktura 1001", "Anna Andersson", "anna@leverantor.se", ago(180)),
    mail("m2", "Lunch på fredag", "Kalle Kollega", "kalle@notisen.se", ago(150)),
    mail("m3", "Offert tryckeri", "Tryckeriet", "order@tryckeriet.se", ago(120)),
  );
  const { id, slug } = await addConnector(page.request, { name: "Mejlen", url: mcp.mcpUrl });
  ids.connector = id;
  await connectNoAuth(page.request, id);
  await reviewTool(page.request, id, "list_mail", "read");
  await reviewTool(page.request, id, "verktyg_07", "read");
  await ok(
    page.request.put(`/api/admin/connectors/${id}/trigger-sources/mail`, {
      data: {
        tool: "list_mail",
        arguments: { since: "{{since}}", folder: "{{folder}}" },
        paths: { items: "messages", id: "id", title: "subject", from: "from", time: "date", snippet: "snippet", folder: "folder", link: "webLink" },
      },
    }),
  );
  ids.bot = await createBotOnModel(page.request, "Fakturavakten", model);
  await setAccess(page.request, ids.bot, id, "read");
  ids.watch = await createWatch(page.request, "Leverantörsfakturor", { from: "leverantor.se", subject: "faktura" });
  ids.paused = await createWatch(page.request, "Kvitton", { words: ["kvitto"] });

  // Two new invoices and a newsletter: one run with both invoices.
  mcp.mailbox.push(
    mail("m4", "Faktura 1002 – december", "Anna Andersson", "anna@leverantor.se", new Date().toISOString()),
    mail("m5", "Faktura 1003 – frakt", "Leverantören AB", "faktura@leverantor.se", new Date().toISOString()),
    mail("m6", "Nyhetsbrev december", "Nyheter", "info@nyheter.se", new Date().toISOString()),
  );
  await ok(page.request.post(`/api/connector-triggers/${ids.watch}/run`));
  await expect
    .poll(async () => (await ok<{ events: { status: string }[] }>(page.request.get(`/api/connector-triggers/${ids.watch}/events`))).events[0]?.status, { timeout: 30_000 })
    .toBe("completed");

  // Kvitton: the service fails three times in a row.
  mcp.listMode = "error";
  for (let i = 0; i < 3; i++) await ok(page.request.post(`/api/connector-triggers/${ids.paused}/run`));
  mcp.listMode = "structured";

  // A bot with many tools that has searched once (the hits in the thread).
  ids.toolBot = await createBotOnModel(page.request, "Ekonomiassistenten", model);
  await setAccess(page.request, ids.toolBot, id, "read_write");
  await page.goto(`/bot/${ids.toolBot}`);
  await send(page, `anropa search_tools {"query":"rapport nummer 7"} sedan anropa ${slug}__verktyg_07 {}`);
  await expect(page.getByTestId("bot-message").last()).toContainText("Rapport 7", { timeout: 20_000 });
}

async function shoot(browser: Browser, scheme: "light" | "dark", device: "desktop" | "phone") {
  const context = await browser.newContext({
    baseURL: APP_URL,
    ...(device === "phone" ? PHONE : { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 }),
    colorScheme: scheme,
    locale: "sv-SE",
    timezoneId: "Europe/Stockholm",
  });
  const page = await context.newPage();
  const shot = async (n: string, fullPage = false) => {
    await page.waitForTimeout(250);
    await page.screenshot({ path: `${dir}/${n}-${device}-${scheme}.png`, fullPage });
  };
  try {
    await signIn(page, "Martin");

    // Starta vid händelse: Nytt mejl and Ny fil next to webhook and board.
    await page.goto(`/bot/${ids.bot}`);
    let panel = await openDetails(page, "Automatik");
    await panel.getByTestId("automation-list").getByTestId("new-event").click();
    await expect(page.getByTestId("new-mail-trigger")).toBeVisible();
    await shot("180-starta-vid-handelse");
    await page.getByTestId("new-mail-trigger").click();
    const dialog = page.getByRole("dialog", { name: "Nytt mejl" });
    await dialog.getByTestId("connector-trigger-name").fill("Leverantörsfakturor");
    await dialog.getByTestId("connector-trigger-task").fill("Sammanfatta nya fakturor och föreslå nästa steg.");
    await dialog.getByTestId("connector-trigger-from").fill("leverantor.se");
    await dialog.getByTestId("connector-trigger-subject").fill("faktura");
    await shot("181-nytt-mejl-formular");
    await dialog.getByTestId("connector-trigger-mode").scrollIntoViewIfNeeded();
    await shot("182-nytt-mejl-formular-lage");
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();

    // Ny fil: no source for files yet.
    await panel.getByTestId("automation-list").getByTestId("new-event").click();
    await page.getByTestId("new-file-trigger").click();
    await expect(page.getByTestId("connector-trigger-no-source")).toBeVisible();
    await shot("183-ny-fil-ingen-kalla");
    await page.keyboard.press("Escape");

    // The watch: detail, history, and the checks.
    await page.goto(`/bot/${ids.bot}`);
    panel = await openDetails(page, "Automatik");
    await panel.locator(`[data-testid="automation-row"]`).filter({ hasText: "Leverantörsfakturor" }).getByTestId("automation-open").click();
    const detail = page.getByTestId("automation-detail");
    await expect(detail.getByTestId("connector-trigger-event-row").first()).toHaveAttribute("data-status", "completed");
    await shot("184-bevakning-detalj");
    await detail.getByTestId("connector-trigger-history").scrollIntoViewIfNeeded();
    await shot("185-bevakning-historik");
    await detail.getByTestId("connector-polls-toggle").click();
    await expect(detail.getByTestId("connector-poll-row").first()).toBeVisible();
    await detail.getByTestId("connector-polls").scrollIntoViewIfNeeded();
    await shot("186-bevakning-kontroller");
    await detail.getByTestId("detail-close").click();

    // The mail in the thread, as outside data (a fresh load: on a phone the details panel covers the thread).
    await page.goto(`/bot/${ids.bot}`);
    const card = page.getByTestId("connector-trigger-message").last();
    await expect(card.getByTestId("connector-item")).toHaveCount(2);
    await card.scrollIntoViewIfNeeded();
    await shot("187-trad-nytt-mejl");

    // Kvitton, paused after three failures: detail and Väntar på dig.
    await page.goto(`/bot/${ids.bot}`);
    panel = await openDetails(page, "Automatik");
    await expect(panel.getByTestId("attention-section")).toBeVisible();
    await shot("188-bevakning-behover-dig");
    await panel.getByTestId("attention-row").filter({ hasText: "Kvitton" }).first().getByRole("button", { name: /visa detaljer/ }).click();
    await expect(page.getByTestId("automation-detail").getByTestId("automation-attention-reason")).toBeVisible();
    await shot("189-bevakning-pausad");
    await page.goto("/vantar");
    await expect(page.getByTestId("inbox-trigger-paused").first()).toBeVisible();
    await shot("190-vantar-pausad-bevakning");

    // Admin: Källa för triggers, tested.
    await page.goto("/?installningar=kopplingar");
    const settings = page.getByTestId("settings-dialog");
    const admin = settings.locator('[data-testid="admin-connector"][data-connector-name="Mejlen"]');
    await admin.getByTestId("trigger-sources-toggle").click();
    const form = admin.getByTestId("trigger-source-form");
    await form.getByTestId("trigger-source-test").click();
    await expect(form.getByTestId("trigger-source-test-result")).toBeVisible();
    await admin.getByTestId("trigger-sources-admin").scrollIntoViewIfNeeded();
    await shot("191-admin-kalla-for-triggers");
    await form.getByTestId("trigger-source-test-result").scrollIntoViewIfNeeded();
    await shot("192-admin-kalla-testa");

    // The search hits in the thread, opened.
    await page.goto(`/bot/${ids.toolBot}`);
    const search = page.locator('[data-testid="tool-row"][data-tool="search_tools"]').last();
    await search.getByTestId("tool-search-row").click();
    await expect(search.getByTestId("tool-search-hits")).toBeVisible();
    await search.scrollIntoViewIfNeeded();
    await shot("193-trad-soktraffar");

    // Hur verktygen laddas: on top of Verktyg och appar.
    const tools = await openBotSettings(page, "Verktyg och appar");
    await expect(tools.getByTestId("tool-loading")).toBeVisible();
    await tools.getByTestId("tool-loading").scrollIntoViewIfNeeded();
    await shot("194-verktyg-laddning-overst");
  } finally {
    await context.close();
  }
}

test("screenshots: milestone 7 step C", async ({ page, browser }) => {
  const openai = await startFakeOpenAI();
  const mcp = await startFakeMcp({ triggerTools: true, extraTools: 30 });
  try {
    await setUp(page, mcp, openai.baseUrl);
    for (const scheme of ["light", "dark"] as const) {
      for (const device of ["desktop", "phone"] as const) await shoot(browser, scheme, device);
    }
  } finally {
    await mcp.stop();
    await openai.close();
  }
});
