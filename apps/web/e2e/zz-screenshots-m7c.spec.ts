import { type Browser, expect, type Page, test } from "@playwright/test";
import { addConnector, addToolModel, connectNoAuth, createBotOnModel, reviewTool, setAccess } from "./connector-helpers";
import { type FakeMcp, startFakeMcp } from "./fake-mcp";
import { startFakeOpenAI } from "./fake-openai";
import { openBotSettings, openDetails, send, signIn } from "./helpers";
import { connectSlack, fakeApp, fakeChannel, fakePostMessage, fakeUser, setMySlackId, waitForSlackMessage } from "./slack-helpers";
import { APP_URL } from "./env";

/**
 * Not a test: renders the screenshots of milestone 7 step B (from 170) for design review: how a bot's
 * connector tools are loaded (Verktyg och appar), a search_tools line and the run's "verktyg via sökning"
 * in the thread, a taken e-mail on the field in Personer, the account log with every sign-in, and the two
 * phone fixes (a Slack conversation's header, the Slack-id row).
 * Runs only with SHOTS_DIR=/some/dir pnpm test:e2e zz-screenshots-m7c
 */
const dir = process.env.SHOTS_DIR;
test.skip(!dir, "SHOTS_DIR is not set");
test.setTimeout(600_000);

const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 };

const ids = { toolBot: "", slackBot: "", slackThreadTs: "", channel: "" };

async function setUp(page: Page, mcp: FakeMcp, openaiUrl: string) {
  await signIn(page, "Martin");
  const cap = await page.request.patch("/api/admin/settings", { data: { botCapPerUser: 200 } });
  expect(cap.status(), await cap.text()).toBe(200);

  // A bot with many connector tools (Automatiskt → search), that has searched once.
  const { id, slug } = await addConnector(page.request, { name: "Ekonomisystemet", url: mcp.mcpUrl });
  await connectNoAuth(page.request, id);
  await reviewTool(page.request, id, "verktyg_07", "read");
  ids.toolBot = await createBotOnModel(page.request, "Ekonomiassistenten", await addToolModel(page.request, openaiUrl));
  await setAccess(page.request, ids.toolBot, id, "read_write");
  await page.goto(`/bot/${ids.toolBot}`);
  await send(page, `anropa search_tools {"query":"rapport nummer 7"} sedan anropa ${slug}__verktyg_07 {}`);
  await expect(page.getByTestId("bot-message").last()).toContainText("Rapport 7", { timeout: 20_000 });

  // A Slack conversation with three people in it, for the phone header.
  const res = await page.request.post("/api/bots", {
    data: { name: "Kvällsdesken", label: "Nyheter", avatar: { kind: "initial", initial: "K", color: "#B4462A" } },
  });
  expect(res.status(), await res.text()).toBe(201);
  ids.slackBot = ((await res.json()) as { bot: { id: string } }).bot.id;
  const app = await fakeApp(page.request, "Kvällsdesken");
  await connectSlack(page.request, ids.slackBot, app);
  const me = await fakeUser(page.request, "Martin");
  await setMySlackId(page.request, me);
  const fredrik = await fakeUser(page.request, "Fredrik", "fredrik@redaktionen.local");
  const stranger = await fakeUser(page.request, "Sara Lindqvist (frilans)");
  ids.channel = await fakeChannel(page.request, "kvallsdesken-nyheter", [me, fredrik, stranger, app.botUserId]);
  ids.slackThreadTs = await fakePostMessage(page.request, me, ids.channel, `<@${app.botUserId}> Vad har hänt i fullmäktige i kväll?`);
  await waitForSlackMessage(page.request, { channel: ids.channel, threadTs: ids.slackThreadTs, user: app.botUserId }, /\S/);
  await fakePostMessage(page.request, fredrik, ids.channel, "Jag var där, kan bidra med citat.", ids.slackThreadTs);
  await fakePostMessage(page.request, stranger, ids.channel, "Har ni bilder?", ids.slackThreadTs);

  // Fredrik has a Slack-id, so the row has both buttons.
  const users = (await (await page.request.get("/api/admin/users")).json()) as { users: { id: string; name: string }[] };
  const f = users.users.find((u) => u.name === "Fredrik")!;
  expect((await page.request.put(`/api/admin/users/${f.id}/slack`, { data: { slackMemberId: fredrik } })).status()).toBe(200);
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
    await page.goto(`/bot/${ids.toolBot}`);
    const panel = await openBotSettings(page, "Verktyg och appar");
    const loading = panel.getByTestId("tool-loading");
    await expect(loading.getByTestId("tool-loading-now")).toHaveAttribute("data-effective", "search");
    await panel.getByTestId("group-tools-summary").scrollIntoViewIfNeeded();
    await shot("170-verktyg-sammanfattning");
    await loading.scrollIntoViewIfNeeded();
    await shot("171-verktyg-laddning");

    // The thread: the search, the tool it found, and the run's line opened.
    await page.goto(`/bot/${ids.toolBot}`);
    const search = page.locator('[data-testid="tool-row"][data-tool="search_tools"]').last();
    await search.getByTestId("tool-search-row").click();
    await expect(search.getByTestId("tool-search-detail")).toBeVisible();
    const info = page.getByTestId("run-info").last();
    await info.getByTestId("run-info-toggle").click();
    await expect(info.getByTestId("run-tool-loading")).toBeVisible();
    await info.scrollIntoViewIfNeeded();
    await shot("172-trad-verktygssokning");

    // Personer: a taken address, said on the e-mail field.
    await page.goto("/?installningar=personer");
    const section = page.getByTestId("settings-dialog").getByTestId("people-section");
    await section.getByTestId("people-add").click();
    const form = section.getByTestId("people-add-form");
    await form.getByLabel("Namn").fill("Fredrika");
    await form.getByLabel("E-post").fill("fredrik@redaktionen.local");
    await form.getByTestId("people-add-save").click();
    await expect(form.getByLabel("E-post")).toHaveAttribute("aria-invalid", "true");
    await shot("173-personer-epost-upptagen");

    // The account log with every sign-in.
    const events = section.getByTestId("people-events");
    await events.getByTestId("people-events-logins").check();
    await expect(events.locator('[data-testid="people-event"][data-type="auth.login"]').first()).toBeVisible();
    await events.scrollIntoViewIfNeeded();
    await shot("174-handelser-inloggningar");

    // Fredrik's Slack-id row (both buttons on one line on a phone).
    await form.getByRole("button", { name: "Avbryt" }).click();
    const fredrik = section.locator('[data-testid="person-row"][data-person-email="fredrik@redaktionen.local"]');
    await fredrik.getByTestId("person-toggle").click();
    await fredrik.getByTestId("person-slack").scrollIntoViewIfNeeded();
    await shot("175-person-slack-id");

    // A Slack conversation's header with who took part.
    await page.goto(`/bot/${ids.slackBot}`);
    const details = await openDetails(page, "Aktivitet");
    await details.getByTestId("activity-switch").getByRole("radio", { name: "Slack-samtal" }).click();
    await details.getByTestId("slack-thread-row").filter({ hasText: "fullmäktige" }).click();
    await expect(page.locator('[data-testid="slack-participants"]:visible, [data-testid="slack-participants-phone"]:visible')).toBeVisible();
    await shot("176-slack-samtal-rubrik");
  } finally {
    await context.close();
  }
}

test("screenshots: milestone 7 step B", async ({ page, browser }) => {
  const openai = await startFakeOpenAI();
  const mcp = await startFakeMcp({ extraTools: 30 });
  try {
    await setUp(page, mcp, openai.baseUrl);
    for (const scheme of ["light", "dark"] as const) {
      for (const device of ["desktop", "phone"] as const) await shoot(browser, scheme, device);
    }
  } finally {
    // Leave Fredrik to be matched by e-mail, as the other tests expect.
    const users = (await (await page.request.get("/api/admin/users")).json()) as { users: { id: string; name: string }[] };
    const f = users.users.find((u) => u.name === "Fredrik");
    if (f) await page.request.put(`/api/admin/users/${f.id}/slack`, { data: { slackMemberId: null } });
    await mcp.stop();
    await openai.close();
  }
});
