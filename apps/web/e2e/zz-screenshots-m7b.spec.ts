import { type Browser, expect, type Page, test } from "@playwright/test";
import { setArea } from "./automation-helpers";
import { openDetails, signIn } from "./helpers";
import { connectSlack, fakeApp, fakeChannel, fakePostMessage, fakeUser, setMySlackId, waitForSlackMessage } from "./slack-helpers";
import { APP_URL } from "./env";

/**
 * Not a test: renders the screenshots of milestone 7 step A2 (from 160) for design review: Slack-samtal with
 * unread counts and who took part, an opened conversation's header, an approval from Slack in Väntar på dig
 * (from the card's own `slack`), Personer in dev mode, and a person opened with the Slack-id field.
 * Runs only with SHOTS_DIR=/some/dir pnpm test:e2e zz-screenshots-m7b
 */
const dir = process.env.SHOTS_DIR;
test.skip(!dir, "SHOTS_DIR is not set");
test.setTimeout(600_000);

const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 };

const ids = { bot: "", channel: "", stranger: "", ts: "", botUser: "" };

async function setUp(page: Page) {
  await signIn(page, "Martin");
  const cap = await page.request.patch("/api/admin/settings", { data: { botCapPerUser: 200 } });
  expect(cap.status(), await cap.text()).toBe(200);
  const res = await page.request.post("/api/bots", {
    data: { name: "Lokalredaktionen", label: "Lokalt", avatar: { kind: "initial", initial: "L", color: "#2F55D4" } },
  });
  expect(res.status(), await res.text()).toBe(201);
  ids.bot = ((await res.json()) as { bot: { id: string } }).bot.id;
  await setArea(page.request, ids.bot, "Lokala nyheter i Luleå.");

  const app = await fakeApp(page.request, "Lokalredaktionen");
  ids.botUser = app.botUserId;
  await connectSlack(page.request, ids.bot, app);
  const me = await fakeUser(page.request, "Martin");
  await setMySlackId(page.request, me);
  const fredrik = await fakeUser(page.request, "Fredrik", "fredrik@redaktionen.local");
  ids.stranger = await fakeUser(page.request, "Sara (frilans)");
  ids.channel = await fakeChannel(page.request, "lokalt", [me, fredrik, ids.stranger, app.botUserId]);
  const ads = await fakeChannel(page.request, "annonser", [me, app.botUserId]);

  // A conversation with Martin, Fredrik and a stranger; a second one by Martin alone.
  ids.ts = await fakePostMessage(page.request, me, ids.channel, `<@${app.botUserId}> Vad står på kommunstyrelsens dagordning?`);
  await waitForSlackMessage(page.request, { channel: ids.channel, threadTs: ids.ts, user: app.botUserId }, /\S/);
  await fakePostMessage(page.request, fredrik, ids.channel, "Jag kan ta bilder om det blir något.", ids.ts);
  const other = await fakePostMessage(page.request, me, ids.channel, `<@${app.botUserId}> Vilka vägar är avstängda i dag?`);
  await waitForSlackMessage(page.request, { channel: ids.channel, threadTs: other, user: app.botUserId }, /\S/);
  // An approval from Slack.
  const send = await fakePostMessage(
    page.request,
    me,
    ads,
    `<@${app.botUserId}> anropa send_email {"to":"kund@example.com","subject":"Annonsplats vecka 51","body":"Här är förslaget."}`,
  );
  await waitForSlackMessage(page.request, { channel: ads, threadTs: send, user: app.botUserId }, "Jag väntar på godkännande");
  // Fredrik has a Slack-id set by an admin.
  const users = (await (await page.request.get("/api/admin/users")).json()) as { users: { id: string; name: string }[] };
  const f = users.users.find((u) => u.name === "Fredrik")!;
  expect((await page.request.put(`/api/admin/users/${f.id}/slack`, { data: { slackMemberId: fredrik } })).status()).toBe(200);
}

/** A new line from the stranger, so the conversation is unread again for the next device. */
async function unreadAgain(page: Page) {
  await fakePostMessage(page.request, ids.stranger, ids.channel, `<@${ids.botUser}> När börjar mötet?`, ids.ts);
  await waitForSlackMessage(page.request, { channel: ids.channel, threadTs: ids.ts, user: ids.botUser }, "Jag svarar bara personer i Redaktionen.");
}

async function shoot(browser: Browser, setupPage: Page, scheme: "light" | "dark", device: "desktop" | "phone") {
  await unreadAgain(setupPage);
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
    await page.goto(`/bot/${ids.bot}`);
    const panel = await openDetails(page, "Aktivitet");
    await panel.getByTestId("activity-switch").getByRole("radio", { name: "Slack-samtal" }).click();
    await expect(panel.getByTestId("slack-thread-unread").first()).toBeVisible();
    await expect(panel.getByTestId("slack-unread-total")).toBeVisible();
    await shot("160-slack-samtal-olasta");

    await panel.getByTestId("slack-thread-row").filter({ hasText: "dagordning" }).click();
    await expect(page.locator('[data-testid="slack-participants"]:visible, [data-testid="slack-participants-phone"]:visible')).toBeVisible();
    await shot("161-slack-samtal-deltagare");

    await page.goto("/vantar");
    await expect(page.getByTestId("inbox-slack").first()).toBeVisible();
    await page.getByTestId("inbox-slack").first().scrollIntoViewIfNeeded();
    await shot("162-vantar-fran-slack");

    await page.goto("/?installningar=personer");
    const section = page.getByTestId("settings-dialog").getByTestId("people-section");
    await expect(section.getByTestId("people-intro")).toContainText("utvecklingsläget");
    await shot("163-personer-dev");

    const fredrik = section.locator('[data-testid="person-row"][data-person-email="fredrik@redaktionen.local"]');
    await expect(fredrik.getByTestId("person-slack-linked")).toBeVisible();
    await fredrik.getByTestId("person-toggle").click();
    await fredrik.getByTestId("person-slack").scrollIntoViewIfNeeded();
    await shot("164-person-slack-id");
  } finally {
    await context.close();
  }
}

test("screenshots: milestone 7 step A2", async ({ page, browser }) => {
  await setUp(page);
  for (const scheme of ["light", "dark"] as const) {
    for (const device of ["desktop", "phone"] as const) await shoot(browser, page, scheme, device);
  }
  // Leave Fredrik to be matched by e-mail, as the other tests expect.
  const users = (await (await page.request.get("/api/admin/users")).json()) as { users: { id: string; name: string }[] };
  const f = users.users.find((u) => u.name === "Fredrik")!;
  await page.request.put(`/api/admin/users/${f.id}/slack`, { data: { slackMemberId: null } });
});
