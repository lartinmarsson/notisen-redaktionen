import { expect, type Page, test } from "@playwright/test";
import { apiBot } from "./collab-helpers";
import { apiRoutine, apiWebhook, automationRow, daily } from "./automation-helpers";
import { closeRunInfo, openBotSettings, openDetails, openRunInfo, openSettings, runAnswers, signIn, unique } from "./helpers";
import { raiseBotCap } from "./m6-helpers";
import {
  buttonValue,
  connectSlack,
  fakeApp,
  fakeChannel,
  fakeDm,
  fakeMessages,
  fakePostMessage,
  fakePress,
  fakeRevoke,
  fakeUser,
  setMySlackId,
  SLACK_ACTIONS,
  waitForSlackMessage,
} from "./slack-helpers";

/**
 * The Slack bridge in the app (milestone 6 step B), against the hub's fake Slack: connecting a bot's
 * Slack app, its conversations (read only), a colleague's request and an approval decided in the app,
 * delivery to a channel, and the Slack member id. Nothing depends on the weekday or the time.
 */

test.beforeAll(async ({ browser }) => raiseBotCap(browser));

const channelName = (prefix: string) => `${prefix}-${Math.random().toString(36).slice(2, 7)}`;
const memberId = () => `U${Math.random().toString(36).slice(2, 10).toUpperCase()}`;

/** Martin's own Slack user, known to the hub by its member id. */
async function martinInSlack(page: Page): Promise<string> {
  const id = await fakeUser(page.request, "Martin i Slack");
  await setMySlackId(page.request, id);
  return id;
}

test("connect: the steps, two tokens with format hints, the hub's errors in words, status and details, on/off, Koppla från", async ({ page }) => {
  await signIn(page, "Martin");
  const bot = await apiBot(page.request, "Slackbot");
  const app = await fakeApp(page.request, bot.name);
  await page.goto(`/bot/${bot.id}`);
  const panel = await openBotSettings(page, "Slack");
  const group = panel.getByTestId("group-slack");
  await expect(group.getByTestId("group-slack-summary")).toHaveText("Av");

  // The steps for creating the app: collapsed until asked for.
  await expect(group.getByTestId("slack-steps-list")).toHaveCount(0);
  await group.getByTestId("slack-steps-toggle").click();
  await expect(group.getByTestId("slack-steps-list")).toContainText("Socket Mode");
  await expect(group.getByTestId("slack-steps-list")).toContainText("users:read.email");

  // Password fields with format hints; a wrong format is said at the field and Anslut waits.
  const appToken = group.getByTestId("slack-app-token");
  const botToken = group.getByTestId("slack-bot-token");
  await expect(appToken).toHaveAttribute("type", "password");
  await expect(botToken).toHaveAttribute("type", "password");
  await appToken.fill("xoxb-fel-ordning");
  await expect(group).toContainText("En app-token börjar med xapp-.");
  await expect(group.getByTestId("slack-connect")).toBeDisabled();

  // A token Slack does not accept: the hub's words; the fields are emptied (write only).
  await appToken.fill(app.appToken);
  await botToken.fill("xoxb-finns-inte");
  await group.getByTestId("slack-connect").click();
  await expect(group.getByRole("alert")).toContainText("Slack godkände inte bot-token");
  await expect(appToken).toHaveValue("");
  await expect(botToken).toHaveValue("");

  // Connected: the workspace, the bot's Slack name, matching by e-mail, the last event; tokens never shown.
  await appToken.fill(app.appToken);
  await botToken.fill(app.botToken);
  await group.getByTestId("slack-connect").click();
  await expect(group.getByTestId("slack-status")).toHaveText("Ansluten · Fejk-Slack", { timeout: 15_000 });
  await expect(group.getByTestId("group-slack-summary")).toHaveText("Ansluten · Fejk-Slack");
  await expect(group.getByTestId("slack-team")).toHaveText("Fejk-Slack");
  await expect(group.getByTestId("slack-bot-name")).toHaveText(`@${bot.name}`);
  await expect(group.getByTestId("slack-email")).toContainText("e-post");
  await expect(group.getByTestId("slack-last-event")).toBeVisible();
  await expect(group.getByTestId("slack-token-form")).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText(app.botToken);
  expect(await (await page.request.get(`/api/bots/${bot.id}/slack`)).text()).not.toContain(app.botToken);

  // The same app on another bot: the hub's words.
  const other = await apiBot(page.request, "Andra Slackbot");
  await page.goto(`/bot/${other.id}`);
  const otherGroup = (await openBotSettings(page, "Slack")).getByTestId("group-slack");
  await otherGroup.getByTestId("slack-app-token").fill(app.appToken);
  await otherGroup.getByTestId("slack-bot-token").fill(app.botToken);
  await otherGroup.getByTestId("slack-connect").click();
  await expect(otherGroup.getByRole("alert")).toContainText("redan kopplad till en annan bot");

  // Off and on again; the tokens are kept.
  await page.goto(`/bot/${bot.id}`);
  const g = (await openBotSettings(page, "Slack")).getByTestId("group-slack");
  await g.getByRole("switch", { name: `Slack för ${bot.name}` }).click();
  await expect(g.getByTestId("slack-status")).toHaveText("Avstängd");
  await expect(g.getByTestId("group-slack-summary")).toHaveText("Avstängd");
  await g.getByRole("switch", { name: `Slack för ${bot.name}` }).click();
  await expect(g.getByTestId("slack-status")).toHaveText("Ansluten · Fejk-Slack", { timeout: 15_000 });

  // Slack revokes the app: the status says so, live.
  await fakeRevoke(page.request, app.appId);
  await expect(g.getByTestId("slack-status")).toHaveAttribute("data-status", "error", { timeout: 20_000 });
  await expect(g.getByTestId("slack-status")).toContainText("Fel:");

  // Koppla från: asked first, saying the conversations stay.
  await g.getByTestId("slack-disconnect").click();
  await expect(g.getByTestId("slack-disconnect-confirm")).toContainText("Samtalen från Slack finns kvar i Stringer");
  await g.getByTestId("slack-disconnect-yes").click();
  await expect(g.getByTestId("group-slack-summary")).toHaveText("Av");
  await expect(g.getByTestId("slack-token-form")).toBeVisible();
});

async function userId(page: Page, name: string): Promise<string> {
  const users = (await (await page.request.get("/api/users")).json()) as { users: { id: string; name: string }[] };
  return users.users.find((u) => u.name === name)!.id;
}

test("a mention in a channel: answered in Slack, then in Aktivitet → Slack-samtal; read only with who wrote what; live; the run says Slack · #kanal", async ({ page }) => {
  await signIn(page, "Martin");
  const bot = await apiBot(page.request, "Kanalbot");
  const app = await fakeApp(page.request, bot.name);
  await connectSlack(page.request, bot.id, app);
  const me = await martinInSlack(page);
  const stranger = await fakeUser(page.request, "Okänd Person");
  const name = channelName("nyheter");
  const channel = await fakeChannel(page.request, name, [me, stranger, app.botUserId]);

  const question = unique("Hur går det med veckans nyheter");
  const ts = await fakePostMessage(page.request, me, channel, `<@${app.botUserId}> ${question}?`);
  await waitForSlackMessage(page.request, { channel, threadTs: ts, user: app.botUserId }, /\S/);
  // A stranger is answered with the fixed line, without the model.
  await fakePostMessage(page.request, stranger, channel, `<@${app.botUserId}> vem är du?`, ts);
  await waitForSlackMessage(page.request, { channel, threadTs: ts, user: app.botUserId }, "Jag svarar bara personer i Stringer.");

  await page.goto(`/bot/${bot.id}`);
  const panel = await openDetails(page, "Aktivitet");
  const run = panel.getByTestId("run-row").first();
  await expect(run.getByTestId("run-slack-place")).toHaveText(`Slack · #${name}`);
  await panel.getByTestId("activity-switch").getByRole("radio", { name: "Slack-samtal" }).click();
  const row = panel.getByTestId("slack-thread-row").filter({ hasText: question });
  await expect(row.getByTestId("slack-thread-place")).toHaveText(`#${name}`);
  // Who wrote (the hub's list), and what is unread: the bot's answers and the stranger's line.
  await expect(row.getByTestId("slack-thread-participants")).toHaveText("Med dig och Okänd Person");
  await expect(row.getByTestId("slack-thread-unread")).toBeVisible();
  await expect(panel.getByTestId("slack-unread-total")).toBeVisible();
  await row.click();

  const view = page.getByTestId("slack-conversation");
  await expect(view).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/bot/${bot.id}\\?slack=`));
  await expect(view.getByTestId("slack-copy-note")).toContainText("En kopia av ett samtal i Slack");
  await expect(view.getByTestId("slack-conversation-place")).toContainText(`#${name}`);
  await expect(view.getByTestId("slack-participants")).toContainText("med dig och Okänd Person");
  // Opened means read.
  await expect
    .poll(async () => {
      const list = (await (await page.request.get(`/api/bots/${bot.id}/slack/threads`)).json()) as { threads: { title: string; unreadCount: number }[] };
      return list.threads.find((t) => t.title.includes(question))?.unreadCount;
    })
    .toBe(0);
  // The owner's words, the stranger's, and the bot's answers; no composer, no reply or thumbs.
  const mine = view.getByTestId("user-message").filter({ hasText: question });
  await expect(mine.getByTestId("slack-from")).toHaveText("Du i Slack");
  const theirs = view.getByTestId("slack-other-message").filter({ hasText: "vem är du?" });
  await expect(theirs).toHaveAttribute("data-from", "stranger");
  await expect(theirs.getByTestId("message-sender")).toHaveText("Okänd Person");
  await expect(theirs.getByTestId("slack-from")).toHaveText("Okänd i Stringer");
  await expect(view.getByTestId("bot-message").filter({ hasText: "Jag svarar bara personer i Stringer." })).toHaveCount(1);
  await expect(view.getByTestId("bot-message")).toHaveCount(2);
  await expect(page.getByTestId("composer-input")).toHaveCount(0);
  await expect(view.getByRole("button", { name: "Svara på meddelandet" })).toHaveCount(0);
  // The answer's run info, as in the DM ("…" → Visa info): from Slack, with the channel; names over the bot's messages.
  await expect(view.getByTestId("bot-message").first().getByTestId("message-sender")).toBeVisible();
  const info = await openRunInfo(page, runAnswers(view).first());
  await expect(info.getByTestId("run-trigger")).toHaveText(`Slack · #${name}`);
  await closeRunInfo(page);

  // Live: a new message in the Slack thread shows at once.
  const later = unique("Ett tillägg");
  await fakePostMessage(page.request, stranger, channel, later, ts);
  await expect(view.getByTestId("slack-other-message").filter({ hasText: later })).toBeVisible();

  // Back to the chat.
  await view.getByTestId("slack-back").click();
  await expect(page.getByTestId("slack-conversation")).toHaveCount(0);
  await expect(page.getByTestId("composer-input")).toBeVisible();
});

test("a colleague asks in Slack: the card in Väntar på dig under Behöver ditt beslut; Låt boten svara; a second one denied with the button in Slack", async ({ page }) => {
  await signIn(page, "Martin");
  const bot = await apiBot(page.request, "Frågad bot");
  const app = await fakeApp(page.request, bot.name);
  await connectSlack(page.request, bot.id, app);
  const me = await martinInSlack(page);
  const fredrik = await fakeUser(page.request, "Fredrik i Slack", "fredrik@redaktionen.local");
  const name = channelName("annonser");
  const channel = await fakeChannel(page.request, name, [fredrik, app.botUserId]);

  const question = unique("Kan du sammanfatta läget");
  const ts = await fakePostMessage(page.request, fredrik, channel, `<@${app.botUserId}> ${question}?`);
  await waitForSlackMessage(page.request, { channel, threadTs: ts, user: app.botUserId }, "Jag frågar Martin först om jag får svara.");

  await page.goto("/vantar");
  const card = page.getByTestId("slack-request-card").filter({ hasText: question });
  await expect(card.getByTestId("slack-request-title")).toHaveText(`Fredrik vill fråga ${bot.name} i Slack`);
  await expect(card.getByTestId("slack-request-text")).toContainText(`${question}?`);
  await expect(card).toContainText(`svarar i #${name}`);
  // In Behöver ditt beslut, and counted as shown: the header is the inbox's count, the sections add up to it.
  await expect(page.locator('[data-testid="pending-section"][data-section="decide"]').getByTestId("slack-request-card").filter({ hasText: question })).toBeVisible();
  const inbox = (await (await page.request.get("/api/inbox")).json()) as { count: number };
  await expect(page.getByTestId("pending-header-count")).toHaveText(String(inbox.count));
  const sections = await page.getByTestId("pending-section-count").allInnerTexts();
  expect(sections.reduce((n, s) => n + Number(s), 0)).toBe(inbox.count);

  await card.getByTestId("slack-request-allow").click();
  await expect(card).toHaveCount(0);
  // The bot answers in the Slack thread.
  await expect
    .poll(async () => (await fakeMessages(page.request, { channel, threadTs: ts, user: app.botUserId })).length, { timeout: 30_000 })
    .toBeGreaterThanOrEqual(2);

  // A second question: denied with the button on the bot's DM card in Slack; the app's card goes at once.
  const second = unique("Och budgeten");
  await fakePostMessage(page.request, fredrik, channel, `<@${app.botUserId}> ${second}?`);
  const secondCard = page.getByTestId("slack-request-card").filter({ hasText: second });
  await expect(secondCard).toBeVisible({ timeout: 20_000 });
  const dm = await fakeDm(page.request, me, app.appId);
  const dmCard = await waitForSlackMessage(page.request, { channel: dm, user: app.botUserId }, second);
  await fakePress(page.request, { user: me, channel: dm, ts: dmCard.ts, actionId: SLACK_ACTIONS.requestDeny, value: buttonValue(dmCard, SLACK_ACTIONS.requestDeny) });
  await expect(secondCard).toHaveCount(0);
});

test("an approval from Slack: Från Slack · #kanal in Väntar på dig; decided in the app, and Slack's card and line say so", async ({ page }) => {
  await signIn(page, "Martin");
  const bot = await apiBot(page.request, "Skickande bot");
  const app = await fakeApp(page.request, bot.name);
  await connectSlack(page.request, bot.id, app);
  const me = await martinInSlack(page);
  const name = channelName("kunder");
  const channel = await fakeChannel(page.request, name, [me, app.botUserId]);

  const subject = unique("Offert");
  const ts = await fakePostMessage(
    page.request,
    me,
    channel,
    `<@${app.botUserId}> anropa send_email {"to":"kund@example.com","subject":"${subject}","body":"Här kommer offerten."}`,
  );
  const waiting = await waitForSlackMessage(page.request, { channel, threadTs: ts, user: app.botUserId }, "Jag väntar på godkännande från Martin");
  const dm = await fakeDm(page.request, me, app.appId);
  const dmCard = await waitForSlackMessage(page.request, { channel: dm, user: app.botUserId }, "väntar på ditt godkännande");

  // The DM is not where it waits: one line points on, and the DM's composer does not steer the Slack task.
  await page.goto(`/bot/${bot.id}`);
  await expect(page.getByTestId("chat-slack-waiting")).toContainText(`${bot.name} väntar på ditt beslut i Slack.`);
  await expect(page.getByTestId("stop-button")).toHaveCount(0);
  await expect(page.getByTestId("approval-card")).toHaveCount(0);

  await page.goto("/vantar");
  const card = page.getByTestId("approval-card").filter({ hasText: subject });
  await expect(card.getByTestId("inbox-slack")).toHaveText(`Från Slack · #${name}`);
  await expect(card.getByTestId("inbox-item-link")).toContainText("Öppna samtalet");
  await card.getByRole("button", { name: "Tillåt en gång" }).click();
  await expect(card).toHaveCount(0);

  // Reflected back in Slack: the DM card shows the outcome without buttons, and so does the line.
  await expect
    .poll(async () => {
      const m = (await fakeMessages(page.request, { channel: dm })).find((x) => x.ts === dmCard.ts);
      return JSON.stringify(m?.blocks ?? []);
    })
    .toContain("Martin tillät det en gång.");
  await expect
    .poll(async () => (await fakeMessages(page.request, { channel, threadTs: ts })).find((x) => x.ts === waiting.ts)?.text)
    .toBe("Godkännande: Martin tillät det en gång.");

  // The conversation in the app holds the decided card.
  await page.goto(`/bot/${bot.id}`);
  const panel = await openDetails(page, "Aktivitet");
  await panel.getByTestId("activity-switch").getByRole("radio", { name: "Slack-samtal" }).click();
  await panel.getByTestId("slack-thread-row").first().click();
  await expect(page.getByTestId("slack-conversation").getByTestId("approval-card")).toHaveAttribute("data-status", "allowed_once");
});

test("delivery to Slack: the channel choice once the bot has Slack; a routine posts in the channel; a failure in words in the routine's and the webhook's history", async ({ page }) => {
  await signIn(page, "Martin");
  const bot = await apiBot(page.request, "Levererande bot");
  const routineName = unique("Slackrutin");
  await apiRoutine(page.request, bot.id, routineName, daily("06:00"), "Sammanställ läget");
  const hookName = unique("Slackwebhook");
  await apiWebhook(page.request, bot.id, hookName);
  const app = await fakeApp(page.request, bot.name);
  const member = await fakeChannel(page.request, channelName("rapporter"), [app.botUserId]);
  const outside = await fakeChannel(page.request, channelName("utanfor"), []);

  await page.goto(`/bot/${bot.id}`);
  const panel = await openDetails(page, "Automatik");
  const list = panel.getByTestId("automation-list");
  await automationRow(list, routineName).getByTestId("automation-open").click();
  const detail = page.getByTestId("automation-detail");
  // Without a Slack connection there is no Slack choice.
  await detail.getByTestId("detail-edit").click();
  await expect(detail.getByTestId("routine-delivery").locator('option[value="slack"]')).toHaveCount(0);
  await detail.getByRole("button", { name: "Avbryt" }).click();

  await connectSlack(page.request, bot.id, app);
  await detail.getByTestId("detail-edit").click();
  await detail.getByTestId("routine-delivery").selectOption("slack");
  const field = detail.getByTestId("routine-slack-channel");
  await expect(detail).toContainText("kopiera id:t");
  await field.fill("kanalen");
  await detail.getByTestId("routine-save").click();
  await expect(detail.getByRole("alert").first()).toContainText("Ett Slack-kanal-id ser ut som C0123ABCD.");
  await field.fill(member);
  await detail.getByTestId("routine-save").click();
  await expect(detail.getByTestId("detail-delivery")).toHaveText(`I en Slack-kanal · ${member}`);

  // Kör nu: posted in the channel.
  await detail.getByTestId("detail-run-now").click();
  await expect(detail.getByTestId("routine-run-row").first()).toHaveAttribute("data-status", "completed", { timeout: 30_000 });
  await waitForSlackMessage(page.request, { channel: member, user: app.botUserId }, /\S/);

  // A channel the bot is not in: a failed run, with the reason.
  await detail.getByTestId("detail-edit").click();
  await detail.getByTestId("routine-slack-channel").fill(outside);
  await detail.getByTestId("routine-save").click();
  await expect(detail.getByTestId("detail-delivery")).toHaveText(`I en Slack-kanal · ${outside}`);
  await detail.getByTestId("detail-run-now").click();
  const failed = detail.getByTestId("routine-run-row").first();
  await expect(failed).toHaveAttribute("data-status", "failed", { timeout: 30_000 });
  await expect(failed.getByTestId("delivery-error")).toHaveText(/^Kom inte fram till Slack: Boten är inte medlem i Slack-kanalen/);
  await detail.getByTestId("detail-close").click();

  // A webhook: the channel chosen in its details; the test event's answer could not be posted.
  await automationRow(list, hookName).getByTestId("automation-open").click();
  await expect(detail.getByTestId("detail-slack-channel")).toHaveText("Nej, bara i botens tråd");
  await detail.getByTestId("detail-slack-change").click();
  await detail.getByTestId("detail-slack-form").getByRole("textbox").fill(outside);
  await detail.getByTestId("detail-slack-save").click();
  await expect(detail.getByTestId("detail-slack-channel")).toHaveText(outside);
  await detail.getByTestId("detail-run-now").click();
  const event = detail.getByTestId("webhook-event-row").first();
  await expect(event).toHaveAttribute("data-status", "completed", { timeout: 30_000 });
  await expect(event.getByTestId("delivery-error")).toContainText("Kom inte fram till Slack: Boten är inte medlem i Slack-kanalen");
});

test("Ditt Slack-id: how to find it, the format, saved; an admin sets a colleague's, and a taken id is refused in words", async ({ page }) => {
  await signIn(page, "Martin");
  const dialog = await openSettings(page, "general");
  const section = dialog.getByTestId("my-slack-id");
  await expect(section).toContainText("Kopiera medlems-id");
  await expect(section).toContainText("Behövs bara om");
  await section.getByTestId("my-slack-id-input").fill("abc");
  await expect(section.getByRole("alert")).toHaveText("Ett Slack-medlems-id ser ut som U0123ABCD.");
  const mine = memberId();
  await section.getByTestId("my-slack-id-input").fill(mine.toLowerCase());
  await expect(section.getByTestId("my-slack-id-input")).toHaveValue(mine);
  await section.getByTestId("my-slack-id-save").click();
  await expect(section.getByTestId("my-slack-id-saved")).toBeVisible();
  const saved = (await (await page.request.get("/api/me/slack")).json()) as { identity: { slackMemberId: string | null } };
  expect(saved.identity.slackMemberId).toBe(mine);

  // Admin: a colleague's id; one taken by someone else is refused with the hub's words.
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  const admin = await openSettings(page, "people");
  const fredrik = admin.locator('[data-testid="person-row"][data-person-email="fredrik@redaktionen.local"]');
  await fredrik.getByTestId("person-toggle").click();
  const ids = fredrik.getByTestId("person-slack");
  await ids.getByTestId("person-slack-input").fill(mine);
  await ids.getByTestId("person-slack-save").click();
  await expect(ids.getByRole("alert")).toHaveText("Det Slack-medlems-id:t hör redan till en annan person i Stringer.");
  const theirs = memberId();
  await ids.getByTestId("person-slack-input").fill(theirs.toLowerCase());
  await expect(ids.getByTestId("person-slack-input")).toHaveValue(theirs);
  await ids.getByTestId("person-slack-save").click();
  await expect(ids.getByTestId("person-slack-saved")).toBeVisible();
  await expect(fredrik.getByTestId("person-slack-linked")).toHaveText("Slack kopplat");
  // The hub has it (and gives it back when asked).
  const read = (await (await page.request.get(`/api/admin/users/${await userId(page, "Fredrik")}/slack`)).json()) as { identity: { slackMemberId: string | null } };
  expect(read.identity.slackMemberId).toBe(theirs);
  // Clear Fredrik's again, so other tests match him by e-mail.
  await ids.getByTestId("person-slack-clear").click();
  await expect(fredrik.getByTestId("person-slack-linked")).toHaveCount(0);
  await expect(ids.getByTestId("person-slack-input")).toHaveValue("");
});
