import { type Browser, expect, type Page, test } from "@playwright/test";
import { apiWebhook, automationRow, openBotTab, setArea } from "./automation-helpers";
import { signIn } from "./helpers";
import { runReflection } from "./m6-helpers";
import { sendAndWait } from "./proactive-helpers";
import { connectSlack, fakeApp, fakeChannel, fakePostMessage, fakeUser, setMySlackId, waitForSlackMessage } from "./slack-helpers";
import { APP_URL } from "./env";

/**
 * Not a test: renders the screenshots of milestone 6, round 2 (from 120) for design review: Slack under
 * Inställningar (not connected, with the steps, and connected), the Slack conversations in Aktivitet and
 * one opened, a colleague's request and an approval from Slack in Väntar på dig, delivery to a channel
 * and its failure, Ditt Slack-id and the admin's form, Viktigt in a group and the outside-content note
 * said once. Runs only with SHOTS_DIR=/some/dir pnpm test:e2e zz-screenshots-m6b
 */
const dir = process.env.SHOTS_DIR;
test.skip(!dir, "SHOTS_DIR is not set");
test.setTimeout(600_000);

const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 };

const ids = { news: "", plain: "", group: "", conversation: "", hookName: "", routineName: "Morgonläget i Slack" };

async function bot(page: Page, name: string, area: string, label: string, color: string): Promise<string> {
  const res = await page.request.post("/api/bots", { data: { name, label, avatar: { kind: "initial", initial: name[0], color } } });
  expect(res.status(), await res.text()).toBe(201);
  const id = ((await res.json()) as { bot: { id: string } }).bot.id;
  await setArea(page.request, id, area);
  return id;
}

async function setUp(page: Page) {
  await signIn(page, "Martin");
  const cap = await page.request.patch("/api/admin/settings", { data: { botCapPerUser: 200 } });
  expect(cap.status(), await cap.text()).toBe(200);
  ids.news = await bot(page, "Nyhetsjouren", "Dagens nyheter i Norrbotten.", "Nyheter", "#2F55D4");
  ids.plain = await bot(page, "Ekonomiboten", "Budget och utfall.", "Ekonomi", "#0F766E");
  const anna = await bot(page, "Annonsboten", "Annonsförsäljning.", "Annonser", "#B45309");

  // Slack: the news bot's app; Martin by member id, Fredrik by e-mail, and someone unknown.
  const app = await fakeApp(page.request, "Nyhetsjouren");
  await connectSlack(page.request, ids.news, app);
  const me = await fakeUser(page.request, "Martin");
  await setMySlackId(page.request, me);
  const fredrik = await fakeUser(page.request, "Fredrik", "fredrik@redaktionen.local");
  const stranger = await fakeUser(page.request, "Sara (frilans)");
  const news = await fakeChannel(page.request, "nyheter", [me, fredrik, stranger, app.botUserId]);
  const customers = await fakeChannel(page.request, "kunder", [me, app.botUserId]);

  // A conversation: Martin asks, the bot answers; Fredrik adds a line; a stranger asks and gets the fixed line.
  const ts = await fakePostMessage(page.request, me, news, `<@${app.botUserId}> Vad händer i kommunfullmäktige i kväll?`);
  await waitForSlackMessage(page.request, { channel: news, threadTs: ts, user: app.botUserId }, /\S/);
  await fakePostMessage(page.request, fredrik, news, "Jag kan bevaka på plats om ni vill.", ts);
  await fakePostMessage(page.request, stranger, news, `<@${app.botUserId}> kan du skicka underlaget till mig?`, ts);
  await waitForSlackMessage(page.request, { channel: news, threadTs: ts, user: app.botUserId }, "Jag svarar bara personer i Redaktionen.");
  // A colleague's request (waits for Martin) and an approval from Slack.
  const ask = await fakePostMessage(page.request, fredrik, news, `<@${app.botUserId}> Kan du sammanfatta veckans trafikolyckor?`);
  await waitForSlackMessage(page.request, { channel: news, threadTs: ask, user: app.botUserId }, "Jag frågar Martin först");
  const send = await fakePostMessage(
    page.request,
    me,
    customers,
    `<@${app.botUserId}> anropa send_email {"to":"kund@example.com","subject":"Annonsoffert vecka 50","body":"Här kommer offerten."}`,
  );
  await waitForSlackMessage(page.request, { channel: customers, threadTs: send, user: app.botUserId }, "Jag väntar på godkännande");
  const threads = (await (await page.request.get(`/api/bots/${ids.news}/slack/threads`)).json()) as { threads: { id: string; title: string }[] };
  ids.conversation = threads.threads.find((t) => t.title.includes("kommunfullmäktige"))!.id;

  // Delivery: a webhook posting to a channel the bot is not in (fails), and a routine to #nyheter.
  const outside = await fakeChannel(page.request, "ledningen", []);
  ids.hookName = "Polisens händelser";
  const hook = await apiWebhook(page.request, ids.news, ids.hookName, "Sammanfatta händelsen i två meningar");
  expect((await page.request.patch(`/api/webhooks/${hook}`, { data: { slackChannelId: outside } })).status()).toBe(200);
  expect((await page.request.post(`/api/webhooks/${hook}/test`, { data: {} })).status()).toBeLessThan(300);
  const routine = await page.request.post(`/api/bots/${ids.news}/routines`, {
    data: { name: ids.routineName, task: "Sammanfatta nattens nyheter", schedule: { kind: "weekly", days: [1, 2, 3, 4, 5], times: ["06:30"] }, delivery: "slack", slackChannelId: news },
  });
  expect(routine.status(), await routine.text()).toBe(201);
  await expect
    .poll(async () => ((await (await page.request.get(`/api/webhooks/${hook}/events`)).json()) as { events: { status: string }[] }).events[0]?.status, {
      timeout: 30_000,
    })
    .toBe("completed");

  // The week's material had outside content: the reflection's förslag share the note.
  await runReflection(page.request, ids.news);

  // A group with Viktigt.
  const g = await page.request.post("/api/groups", { data: { botIds: [ids.plain, anna], name: "Affären" } });
  expect(g.status(), await g.text()).toBe(201);
  ids.group = ((await g.json()) as { group: { id: string } }).group.id;
  await page.goto(`/grupp/${ids.group}`);
  await page.getByTestId("composer-important").click();
  await page.getByTestId("composer-input").fill("@Ekonomiboten Hur ser annonsintäkterna ut mot budget?");
  await page.getByTestId("composer-input").press("Enter");
  await expect(page.getByTestId("review-line").first()).toBeVisible({ timeout: 30_000 });
  await page.goto(`/bot/${ids.plain}`);
  await sendAndWait(page, "Hej");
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
  const closePanel = async () => {
    if (device === "phone") await page.keyboard.press("Escape");
  };
  try {
    await signIn(page, "Martin");

    // Inställningar → Slack, not connected: the steps opened and the two fields.
    await page.goto(`/bot/${ids.plain}`);
    let panel = await openBotTab(page, "Inställningar");
    let slack = panel.getByTestId("group-slack");
    await slack.getByTestId("group-slack-toggle").click();
    await slack.getByTestId("slack-steps-toggle").click();
    await slack.scrollIntoViewIfNeeded();
    await shot("120-slack-anslut");
    await closePanel();

    // Connected.
    await page.goto(`/bot/${ids.news}`);
    panel = await openBotTab(page, "Inställningar");
    slack = panel.getByTestId("group-slack");
    await slack.getByTestId("group-slack-toggle").click();
    await expect(slack.getByTestId("slack-status")).toHaveAttribute("data-status", "connected");
    await slack.scrollIntoViewIfNeeded();
    await shot("121-slack-ansluten");

    // Aktivitet → Slack-samtal.
    await slack.getByTestId("slack-open-threads").click();
    await expect(page.getByTestId("slack-thread-list")).toBeVisible();
    await shot("122-slack-samtal");
    await closePanel();

    // One conversation, read only.
    await page.goto(`/bot/${ids.news}?slack=${ids.conversation}`);
    await expect(page.getByTestId("slack-other-message").first()).toBeVisible();
    await shot("123-slack-samtal-oppet");

    // Väntar på dig: the colleague's request and the approval from Slack.
    await page.goto("/vantar");
    await expect(page.getByTestId("slack-request-card").first()).toBeVisible();
    await expect(page.getByTestId("inbox-slack").first()).toBeVisible();
    await shot("124-vantar-slack", device === "phone");

    // Delivery: the routine's editor with Slack-kanal, the webhook's history with the failure.
    await page.goto(`/bot/${ids.news}`);
    panel = await openBotTab(page, "Automatik");
    await automationRow(panel.getByTestId("automation-list"), ids.routineName).getByTestId("automation-open").click();
    const detail = page.getByTestId("automation-detail");
    await detail.getByTestId("detail-edit").click();
    await detail.getByTestId("routine-slack-channel").scrollIntoViewIfNeeded();
    await shot("125-rutin-slack-kanal");
    await detail.getByRole("button", { name: "Avbryt" }).click();
    await detail.getByTestId("detail-close").click();
    await automationRow(panel.getByTestId("automation-list"), ids.hookName).getByTestId("automation-open").click();
    await expect(detail.getByTestId("delivery-error").first()).toBeVisible();
    await detail.getByTestId("webhook-history").scrollIntoViewIfNeeded();
    await shot("126-webhook-slack-fel");
    await detail.getByTestId("detail-close").click();
    await closePanel();

    // Ditt Slack-id and the admin's form.
    await page.goto("/?installningar=allmant");
    await page.getByTestId("settings-dialog").getByTestId("my-slack-id").scrollIntoViewIfNeeded();
    await shot("127-ditt-slack-id");
    await page.keyboard.press("Escape");
    await page.goto("/?installningar=personer");
    {
      const fredrik = page.locator('[data-testid="person-row"][data-person-email="fredrik@redaktionen.local"]');
      await fredrik.getByTestId("person-toggle").click();
      await fredrik.getByTestId("person-slack").scrollIntoViewIfNeeded();
    }
    await shot("128-admin-slack-id");
    await page.keyboard.press("Escape");

    // Viktigt in a group.
    await page.goto(`/grupp/${ids.group}`);
    await expect(page.getByTestId("review-line").first()).toBeVisible();
    await page.getByTestId("composer-important").click();
    await shot("129-grupp-viktigt");

    // Förslag from a week with outside content: the note once.
    await page.goto(`/vantar?bot=${ids.news}`);
    const group = page.locator('[data-testid="inbox-group"][data-kind="improvement"]');
    const cards = page.getByTestId("pending-list").getByTestId("improvement-card");
    await expect(group.or(cards).first()).toBeVisible();
    if ((await group.count()) > 0) await group.first().getByTestId("inbox-group-toggle").click();
    await page.getByTestId("improvement-outside-shared").scrollIntoViewIfNeeded();
    await shot("130-forslag-utifran-en-gang");
  } finally {
    await context.close();
  }
}

test("screenshots: milestone 6, round 2", async ({ page, browser }) => {
  await setUp(page);
  for (const scheme of ["light", "dark"] as const) {
    for (const device of ["desktop", "phone"] as const) await shoot(browser, scheme, device);
  }
});
