import { type APIRequestContext, type Browser, expect, type Page, test } from "@playwright/test";
import { apiBot, lastExchangeRow } from "./collab-helpers";
import { newSignedInPage, openBotSettings, openDetails, openSettings, send, signIn, unique } from "./helpers";
import { raiseBotCap } from "./m6-helpers";
import { connectSlack, fakeApp, fakeChannel, fakeMessages, fakePostMessage, fakeUser, waitForSlackMessage } from "./slack-helpers";

/**
 * Milestone 7 step B in the app: Personer and the pickers follow changes live (user.changed,
 * colleagues.changed), the hub's own 409 codes in Swedish (a taken e-mail on the e-mail field), the
 * account log filtered by the hub, and what deactivating someone closes: a question to their bot and a
 * colleague's Slack question waiting for them.
 */

test.beforeAll(async ({ browser }) => raiseBotCap(browser));

type AdminUserLite = { id: string; name: string; email: string };

async function addPerson(request: APIRequestContext, prefix: string): Promise<AdminUserLite> {
  const name = unique(prefix);
  const email = `${name.toLowerCase().replace(/[^a-z0-9]+/g, ".")}@redaktionen.local`;
  const res = await request.post("/api/admin/users", { data: { name, email, role: "member" } });
  expect(res.status(), await res.text()).toBe(201);
  return ((await res.json()) as { user: AdminUserLite }).user;
}

async function setActive(request: APIRequestContext, userId: string, active: boolean): Promise<void> {
  const res = await request.patch(`/api/admin/users/${userId}`, { data: { active } });
  expect(res.status(), await res.text()).toBe(200);
}

function personRow(scope: ReturnType<Page["getByTestId"]>, email: string) {
  return scope.locator(`[data-testid="person-row"][data-person-email="${email}"]`);
}

async function signedIn(browser: Browser, name: string) {
  return newSignedInPage(browser, name);
}

test("live: a person added in one window appears in another's Personer and in a colleague's picker; switched off, both follow", async ({ browser, page }) => {
  await signIn(page, "Martin");
  const other = await signedIn(browser, "Martin");
  const fredrik = await signedIn(browser, "Fredrik");
  try {
    // Fredrik has the ask-access picker open on one of his bots.
    const fBot = await apiBot(fredrik.page.request, "Plockboten");
    await fredrik.page.goto(`/bot/${fBot.id}`);
    const access = await openBotSettings(fredrik.page, "Samarbete");
    const subject = access.getByTestId("ask-entry-subject");
    await expect(subject.locator("option", { hasText: "Martin – alla bots" })).toHaveCount(1);

    // Martin's second window shows Personer.
    const otherDialog = await openSettings(other.page, "people");
    const otherSection = otherDialog.getByTestId("people-section");
    await expect(otherSection.getByTestId("people-list")).toBeVisible();

    // Added here …
    const name = unique("Tove");
    const email = `${name.toLowerCase().replace(/[^a-z0-9]+/g, ".")}@redaktionen.local`;
    const dialog = await openSettings(page, "people");
    const section = dialog.getByTestId("people-section");
    await section.getByTestId("people-add").click();
    const form = section.getByTestId("people-add-form");
    await form.getByLabel("Namn").fill(name);
    // A taken address: the hub's user_email_taken, on the e-mail field.
    await form.getByLabel("E-post").fill("Fredrik@Redaktionen.local");
    await form.getByTestId("people-add-save").click();
    await expect(form.getByLabel("E-post")).toHaveAttribute("aria-invalid", "true");
    await expect(form.getByRole("alert")).toHaveText("En annan person har redan den här e-postadressen.");
    await form.getByLabel("E-post").fill(email);
    await expect(form.getByLabel("E-post")).not.toHaveAttribute("aria-invalid", "true");
    await form.getByTestId("people-add-save").click();
    await expect(section.getByTestId("people-added")).toHaveText(`${name} är tillagd.`);

    // … appears in the other window and in Fredrik's picker without a reload.
    await expect(personRow(otherSection, email)).toBeVisible();
    await expect(subject.locator("option", { hasText: `${name} – alla bots` })).toHaveCount(1);

    // Renamed in the other window: here too.
    const row = personRow(otherSection, email);
    await row.getByTestId("person-toggle").click();
    await row.getByLabel("Namn").fill(`${name} Berg`);
    await row.getByTestId("person-save").click();
    await expect(row.getByTestId("person-saved")).toBeVisible();
    await expect(personRow(section, email)).toContainText(`${name} Berg`);
    await expect(subject.locator("option", { hasText: `${name} Berg – alla bots` })).toHaveCount(1);

    // Switched off (here): dimmed under Avstängda in the other window, gone from Fredrik's picker.
    const mine = personRow(section, email);
    await mine.getByTestId("person-toggle").click();
    await mine.getByTestId("person-deactivate").click();
    await page.getByTestId("deactivate-dialog").getByTestId("active-confirm").click();
    await expect(personRow(otherSection.getByTestId("people-inactive"), email)).toHaveAttribute("data-active", "false");
    await expect(subject.locator("option", { hasText: `${name} Berg` })).toHaveCount(0);

    // The account log is filtered by the hub: changes by default, every sign-in on request.
    const events = section.getByTestId("people-events");
    await expect(events.getByTestId("people-event").first()).toHaveAttribute("data-type", "user.deactivated");
    await expect(events.locator('[data-testid="people-event"][data-type="auth.login"]')).toHaveCount(0);
    await events.getByTestId("people-events-logins").check();
    const login = events.locator('[data-testid="people-event"][data-type="auth.login"]').first();
    await expect(login).toContainText("Inloggning");
    await expect(login).toContainText("lokalt (dev)");
    await expect(events.locator('[data-testid="people-event"][data-type="user.deactivated"]').first()).toContainText(`${name} Berg av Martin`);
  } finally {
    await other.context.close();
    await fredrik.context.close();
  }
});

test("a question waiting for an owner who is switched off closes as cancelled, said plainly to the asker", async ({ browser, page }) => {
  await signIn(page, "Martin");
  const ulla = await addPerson(page.request, "Ulla");
  const u = await signedIn(browser, ulla.name);
  try {
    const target = await apiBot(u.page.request, "Ullas bot");
    const asker = await apiBot(page.request, "Frågaren");
    await page.goto(`/bot/${asker.id}`);
    await send(page, `fråga ${target.name}: Hur många prenumeranter har vi i Kiruna?`);
    const row = lastExchangeRow(page);
    await expect(row).toHaveAttribute("data-status", "awaiting_permission", { timeout: 20_000 });

    await setActive(page.request, ulla.id, false);
    await expect(row).toHaveAttribute("data-status", "cancelled", { timeout: 20_000 });
    await expect(row.getByTestId("exchange-reason")).toHaveText(`${ulla.name} är avstängd, så ${target.name} (${ulla.name}s bot) tar inte emot frågor eller överlämningar.`);
    // Ulla's browser is sent to the login page.
    await expect(u.page).toHaveURL(/orsak=session/);
  } finally {
    await setActive(page.request, ulla.id, true);
    await u.context.close();
  }
});

test("a colleague's Slack question waiting for an owner who is switched off is closed: a line in Slack, the card gone, the log says why", async ({ browser, page }) => {
  await signIn(page, "Martin");
  const vera = await addPerson(page.request, "Vera");
  const v = await signedIn(browser, vera.name);
  try {
    const bot = await apiBot(v.page.request, "Veras bot");
    const app = await fakeApp(v.page.request, bot.name);
    await connectSlack(v.page.request, bot.id, app);
    const fredrik = await fakeUser(v.page.request, "Fredrik i Slack", "fredrik@redaktionen.local");
    const channel = await fakeChannel(v.page.request, `fragor-${Math.random().toString(36).slice(2, 7)}`, [fredrik, app.botUserId]);
    const question = unique("Vad står i budgeten");
    const ts = await fakePostMessage(v.page.request, fredrik, channel, `<@${app.botUserId}> ${question}?`);
    await waitForSlackMessage(v.page.request, { channel, threadTs: ts, user: app.botUserId }, `Jag frågar ${vera.name} först`);

    await v.page.goto("/vantar");
    const card = v.page.getByTestId("slack-request-card").filter({ hasText: question });
    await expect(card).toBeVisible();

    // Martin switches Vera off: her browser goes to the login page, and the bot says so in the Slack thread.
    await setActive(page.request, vera.id, false);
    await expect(v.page).toHaveURL(/orsak=session/);
    await waitForSlackMessage(page.request, { channel, threadTs: ts, user: app.botUserId }, `${vera.name} är avstängd i Redaktionen och kan inte svara`);

    // Back again: nothing waits for her, and the bot's log says why the question closed.
    await setActive(page.request, vera.id, true);
    await signIn(v.page, vera.name);
    await v.page.goto("/vantar");
    await expect(v.page.getByTestId("pending-list")).toBeVisible();
    await expect(v.page.getByTestId("slack-request-card").filter({ hasText: question })).toHaveCount(0);
    await v.page.goto(`/bot/${bot.id}`);
    const panel = await openDetails(v.page, "Aktivitet");
    await expect(panel.locator('[data-testid="event-label"][data-type="slack.request_decided"]').first()).toHaveText(
      "En förfrågan från Slack stängdes – ägaren stängdes av",
    );
    expect((await fakeMessages(page.request, { channel, threadTs: ts, user: app.botUserId })).length).toBeGreaterThanOrEqual(2);
  } finally {
    await setActive(page.request, vera.id, true);
    await v.context.close();
  }
});
