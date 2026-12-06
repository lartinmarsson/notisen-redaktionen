import { type APIRequestContext, expect, type Page, test } from "@playwright/test";
import { lastBotMessage, newSignedInPage, openSettings, send, sidebarBot, signIn, unique } from "./helpers";
import { raiseBotCap } from "./m6-helpers";

/**
 * Milestone 8 step A in the app: an admin moves a person's bots (a name clash settled with a rename, the old
 * owner's open chat says so and goes home, the new owner's sidebar gains the bot with the system line), the
 * admin's list of every bot, and substitutes: a substitute allows a card once, without "Tillåt alltid" (which
 * the hub refuses too), and a substitute whose period is over gets nothing.
 */

test.beforeAll(async ({ browser }) => raiseBotCap(browser));

type Person = { id: string; name: string; email: string };

async function addPerson(request: APIRequestContext, prefix: string): Promise<Person> {
  const name = unique(prefix);
  const email = `${name.toLowerCase().replace(/[^a-z0-9]+/g, ".")}@redaktionen.local`;
  const res = await request.post("/api/admin/users", { data: { name, email, role: "member" } });
  expect(res.status(), await res.text()).toBe(201);
  return ((await res.json()) as { user: Person }).user;
}

async function createBot(request: APIRequestContext, name: string): Promise<string> {
  const res = await request.post("/api/bots", { data: { name } });
  expect(res.status(), await res.text()).toBe(201);
  return ((await res.json()) as { bot: { id: string } }).bot.id;
}

function personRow(page: Page, email: string) {
  return page.getByTestId("people-section").locator(`[data-testid="person-row"][data-person-email="${email}"]`);
}

test("move bots: a name clash is renamed, the old owner's open chat goes home, the new owner gets the bot live", async ({ browser, page }) => {
  await signIn(page, "Martin");
  const alva = await addPerson(page.request, "Alva");
  const bo = await addPerson(page.request, "Bo");
  const a = await newSignedInPage(browser, alva.name);
  const b = await newSignedInPage(browser, bo.name);
  try {
    // Both have a bot with the same name; Alva's is open with a message in it.
    const botName = unique("Nyhet");
    const alvaBot = await createBot(a.page.request, botName);
    await createBot(b.page.request, botName);
    await a.page.goto(`/bot/${alvaBot}`);
    await expect(a.page.getByTestId("chat-title")).toHaveText(botName);
    await send(a.page, "hej från Alva");
    await expect(lastBotMessage(a.page)).toBeVisible();
    await b.page.reload();
    await expect(sidebarBot(b.page, botName)).toHaveCount(1);

    // Martin: Personer → Alva → her bots → Flytta bots…
    const dialog = await openSettings(page, "people");
    const row = personRow(page, alva.email);
    await row.getByTestId("person-toggle").click();
    const bots = row.getByTestId("person-bots");
    await expect(bots.locator(`[data-testid="admin-bot-row"][data-bot-name="${botName}"]`)).toBeVisible();
    await expect(bots.locator("a")).toHaveCount(0);
    await bots.getByTestId("person-bots-transfer").click();
    const transfer = page.getByTestId("transfer-dialog");
    await expect(transfer.getByTestId("transfer-explainer")).toContainText("Botens eget minne om arbetet");
    await expect(transfer.getByTestId("transfer-explainer")).toContainText("sparade inloggningar i valvet");
    // Every new person starts with a Redaktören: only the news bot moves.
    await transfer.locator('[data-testid="transfer-bot"][data-bot-name="Redaktören"]').getByRole("checkbox").uncheck();
    await expect(transfer.getByTestId("transfer-confirm")).toHaveText("Flytta 1 bot");
    await transfer.getByTestId("transfer-to").selectOption({ label: bo.name });
    await expect(transfer).toContainText("Boten lämnar");
    await transfer.getByTestId("transfer-confirm").click();

    // The receiver already has a bot by that name: the hub's suggestion, editable.
    const conflicts = transfer.getByTestId("transfer-conflicts");
    await expect(conflicts).toContainText(`${bo.name} har redan bots med samma namn`);
    const rename = conflicts.getByTestId("transfer-rename");
    await expect(rename).not.toHaveValue("");
    const newName = `${botName} A`;
    await rename.fill(newName);
    await transfer.getByTestId("transfer-confirm").click();
    const done = page.getByTestId("transfer-done");
    await expect(done).toContainText(`1 bot flyttades till ${bo.name}`);
    await expect(done.getByTestId("transfer-done-bot")).toHaveText(`${botName} heter nu ${newName}`);
    await done.getByTestId("transfer-close").click();
    await expect(bots.locator(`[data-testid="admin-bot-row"][data-bot-name="${botName}"]`)).toHaveCount(0);
    await expect(row.getByTestId("person-facts")).toContainText("1 bot");

    // Alva had it open: a short note, then home; it is gone from her sidebar.
    await expect(a.page.getByRole("status").filter({ hasText: "Boten har flyttats till en annan person" })).toBeVisible();
    await expect(a.page).not.toHaveURL(new RegExp(alvaBot));
    await expect(a.page.getByTestId("chat-title")).toHaveText("Redaktören");
    await expect(sidebarBot(a.page, botName)).toHaveCount(0);

    // Bo's sidebar gains it, renamed, without a reload; the thread has the history and the system line.
    await expect(sidebarBot(b.page, newName)).toHaveCount(1);
    await sidebarBot(b.page, newName).locator("a[data-bot-link]").click();
    await expect(b.page.getByTestId("chat-title")).toHaveText(newName);
    await expect(b.page.getByTestId("user-message").filter({ hasText: "hej från Alva" })).toBeVisible();
    await expect(b.page.getByTestId("system-message").last()).toContainText(`Boten flyttades från ${alva.name} till ${bo.name} av Martin.`);
    await expect(dialog).toBeVisible();
  } finally {
    await a.context.close();
    await b.context.close();
  }
});

test("admin bot list: filter, owner switched off (with the offer to move), pause and archive, never a link to the chat", async ({ browser, page }) => {
  await signIn(page, "Martin");
  const cleo = await addPerson(page.request, "Cleo");
  const c = await newSignedInPage(browser, cleo.name);
  const botName = unique("Arkivbot");
  await createBot(c.page.request, botName);
  await c.context.close();

  // Switch Cleo off in Personer: the offer to move or archive her bots follows.
  const dialog = await openSettings(page, "people");
  const row = personRow(page, cleo.email);
  await row.getByTestId("person-toggle").click();
  await row.getByTestId("person-deactivate").click();
  await page.getByTestId("deactivate-dialog").getByTestId("active-confirm").click();
  const offer = page.getByTestId("after-deactivate");
  await expect(offer).toContainText("Vill du flytta eller arkivera hens bots?");
  await offer.getByTestId("after-deactivate-move").click();
  const transfer = page.getByTestId("transfer-dialog");
  await expect(transfer.locator(`[data-testid="transfer-bot"][data-bot-name="${botName}"]`)).toBeVisible();
  await transfer.getByRole("button", { name: "Avbryt" }).click();
  await expect(transfer).toBeHidden();

  // Botar: every bot; Cleo's is found by name, with her marked as switched off.
  await dialog.getByTestId("settings-nav-bots").click();
  const section = dialog.getByTestId("bots-admin");
  await expect(section.getByTestId("admin-bot-row").first()).toBeVisible();
  await section.getByTestId("bots-admin-show").selectOption("owner_inactive");
  await section.getByTestId("bots-admin-search").fill(botName);
  const bot = section.locator(`[data-testid="admin-bot-row"][data-bot-name="${botName}"]`);
  await expect(bot).toBeVisible();
  await expect(section.getByTestId("admin-bot-row")).toHaveCount(1);
  await expect(bot.getByTestId("admin-bot-owner")).toHaveText(`${cleo.name} (avstängd)`);
  await expect(bot.getByTestId("admin-bot-blocked")).toContainText("ägaren är avstängd");
  await expect(bot.getByTestId("admin-bot-cost")).toContainText("senaste 30 dagarna");
  await expect(section.locator("a")).toHaveCount(0);

  // Pause and resume, archive and restore.
  await bot.getByTestId("admin-bot-pause").click();
  await expect(bot).toHaveAttribute("data-paused", "true");
  await expect(bot).toContainText("Pausad");
  await bot.getByTestId("admin-bot-resume").click();
  await expect(bot).toHaveAttribute("data-paused", "false");
  await bot.getByTestId("admin-bot-archive").click();
  await page.getByTestId("admin-archive-confirm").click();
  await expect(bot).toHaveAttribute("data-archived", "true");
  await expect(bot).toContainText("Arkiverad");
  await section.getByTestId("bots-admin-show").selectOption("archived");
  await expect(bot).toBeVisible();
  await bot.getByTestId("admin-bot-unarchive").click();
  // Restored, it leaves the archived list and is among the active ones.
  await expect(bot).toHaveCount(0);
  await section.getByTestId("bots-admin-show").selectOption("active");
  await expect(bot).toHaveAttribute("data-archived", "false");

  // A filter with no match says so.
  await section.getByTestId("bots-admin-search").fill(`${botName} finns inte`);
  await expect(section.getByTestId("bots-admin-empty")).toHaveText("Inga bots matchar filtret.");
});

test("substitute: allows a card once, never Tillåt alltid (the hub refuses it too); the owner sees who decided", async ({ browser, page }) => {
  await signIn(page, "Martin");
  const owner = await addPerson(page.request, "Ines");
  const sub = await addPerson(page.request, "Sam");
  const o = await newSignedInPage(browser, owner.name);
  const s = await newSignedInPage(browser, sub.name);
  try {
    const botName = unique("Utskick");
    const botId = await createBot(o.page.request, botName);

    // Ines names Sam her substitute, always, for all her bots.
    const settings = await openSettings(o.page, "substitutes");
    const section = settings.getByTestId("substitutes-section");
    await expect(section.getByTestId("substitutes-intro")).toContainText("aldrig välja ”Tillåt alltid”");
    await expect(section.getByTestId("substitutes-intro")).toContainText("Ersättaren ser bara själva kortet");
    await section.getByTestId("substitute-add").click();
    const form = section.getByTestId("substitute-form");
    await form.getByTestId("substitute-person").selectOption({ label: sub.name });
    await form.getByTestId("substitute-save").click();
    const mine = section.locator(`[data-testid="substitute-row"][data-substitute-name="${sub.name}"]`);
    await expect(mine.getByTestId("substitute-scope")).toHaveText("För alla dina bots · Hela tiden");
    await expect(mine.getByTestId("substitute-active")).toBeVisible();
    await o.page.keyboard.press("Escape");

    // Sam sees it live in his Ersättare.
    const sSettings = await openSettings(s.page, "substitutes");
    await expect(sSettings.locator(`[data-testid="substitute-for-me-row"][data-owner-name="${owner.name}"]`)).toContainText("Alla hens bots · Hela tiden");
    await s.page.keyboard.press("Escape");

    // A card in Ines's bot.
    await o.page.goto(`/bot/${botId}`);
    await send(o.page, "mejla ersattare@example.com hej");
    const ownerCard = o.page.getByTestId("approval-card").last();
    await expect(ownerCard).toHaveAttribute("data-status", "pending");

    // Sam: in Väntar på dig, marked whose it is, with no Tillåt alltid.
    await s.page.goto("/vantar");
    const card = s.page.getByTestId("pending-list").getByTestId("approval-card").filter({ hasText: "ersattare@example.com" });
    await expect(card).toBeVisible();
    await expect(card.getByTestId("inbox-substitute-for")).toContainText(botName);
    await expect(card.getByTestId("inbox-substitute-for")).toContainText(`som ersättare för ${owner.name}`);
    await expect(card.getByTestId("approval-allow-always")).toHaveCount(0);
    await expect(card.getByTestId("approval-hint")).toContainText(`Du beslutar som ersättare för ${owner.name}`);
    await expect(card.locator("a")).toHaveCount(0);

    // The hub refuses "Tillåt alltid" from a substitute as well.
    const approvalId = await card.getAttribute("data-approval-id");
    const refused = await s.page.request.post(`/api/approvals/${approvalId}/decision`, { data: { decision: "allow_always" } });
    expect(refused.status()).toBe(403);
    expect(((await refused.json()) as { error: { code: string } }).error.code).toBe("substitute_owner_only");

    await card.getByRole("button", { name: "Tillåt en gång" }).click();
    await expect(card).toHaveCount(0);

    // Ines's card says who decided, and the bot carried on.
    await expect(ownerCard).toHaveAttribute("data-status", "allowed_once");
    await expect(ownerCard.getByTestId("approval-decided-by")).toHaveText(` av ${sub.name} (ersättare)`);
    await expect(lastBotMessage(o.page)).toContainText("Mejlet till ersattare@example.com");

    // Sam's own record of it.
    const again = await openSettings(s.page, "substitutes");
    const decided = again.getByTestId("substitutes-decided").getByTestId("approval-card").filter({ hasText: "ersattare@example.com" });
    await expect(decided).toHaveAttribute("data-status", "allowed_once");
    await expect(decided.getByTestId("approval-decided-by")).toHaveText(` av ${sub.name} (ersättare)`);
  } finally {
    await o.context.close();
    await s.context.close();
  }
});

test("substitute: a period that is over applies no more – the card goes to the owner only", async ({ browser, page }) => {
  await signIn(page, "Martin");
  const owner = await addPerson(page.request, "Jon");
  const sub = await addPerson(page.request, "Tea");
  const o = await newSignedInPage(browser, owner.name);
  const s = await newSignedInPage(browser, sub.name);
  try {
    const botName = unique("Sommar");
    const botId = await createBot(o.page.request, botName);

    // For one bot, between two days that have passed.
    const settings = await openSettings(o.page, "substitutes");
    const section = settings.getByTestId("substitutes-section");
    await section.getByTestId("substitute-add").click();
    const form = section.getByTestId("substitute-form");
    await form.getByTestId("substitute-person").selectOption({ label: sub.name });
    await form.getByTestId("substitute-scope-choice").getByRole("radio", { name: "En bot" }).click();
    await form.getByTestId("substitute-bot").selectOption({ label: botName });
    await form.getByTestId("substitute-when").getByRole("radio", { name: "Mellan datum" }).click();
    // Checked here first: the end before the start.
    await form.getByTestId("substitute-from").fill("2026-07-31");
    await form.getByTestId("substitute-to").fill("2026-07-01");
    await form.getByTestId("substitute-save").click();
    await expect(form.getByRole("alert")).toHaveText("Slutdatumet kan inte vara före startdatumet.");
    await form.getByTestId("substitute-from").fill("2026-07-01");
    await form.getByTestId("substitute-to").fill("2026-07-31");
    await form.getByTestId("substitute-save").click();
    const mine = section.locator(`[data-testid="substitute-row"][data-substitute-name="${sub.name}"]`);
    await expect(mine.getByTestId("substitute-scope")).toHaveText(`För ${botName} · 1 juli 2026 – 31 juli 2026`);
    await expect(mine.getByTestId("substitute-inactive")).toHaveText("Perioden är slut");
    await o.page.keyboard.press("Escape");

    await o.page.goto(`/bot/${botId}`);
    await send(o.page, "mejla sommar@example.com hej");
    await expect(o.page.getByTestId("approval-card").last()).toHaveAttribute("data-status", "pending");

    // Tea gets nothing: no card, and the hub lists none for her.
    await s.page.goto("/vantar");
    await expect(s.page.getByTestId("pending-list")).toBeVisible();
    await expect(s.page.getByTestId("approval-card").filter({ hasText: "sommar@example.com" })).toHaveCount(0);
    const res = await s.page.request.get("/api/substitutes/approvals?status=pending");
    expect(res.status()).toBe(200);
    const items = ((await res.json()) as { items: { approval: { botId: string } }[] }).items;
    expect(items.filter((i) => i.approval.botId === botId)).toHaveLength(0);
    const forMe = ((await (await s.page.request.get("/api/substitutes")).json()) as { forMe: { ownerId: string; activeNow: boolean }[] }).forMe;
    expect(forMe.find((x) => x.ownerId === owner.id)?.activeNow).toBe(false);

    // Removed by the owner: gone from both.
    const again = await openSettings(o.page, "substitutes");
    await again.locator(`[data-testid="substitute-row"][data-substitute-name="${sub.name}"]`).getByTestId("substitute-remove").click();
    await expect(again.getByTestId("substitutes-none")).toBeVisible();
  } finally {
    await o.context.close();
    await s.context.close();
  }
});
