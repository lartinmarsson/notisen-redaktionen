import { type APIRequestContext, expect, type Page, test } from "@playwright/test";
import { apiBot } from "./collab-helpers";
import { newSignedInPage, PHONE, send, signIn } from "./helpers";

test.setTimeout(150_000);

type B = { id: string; name: string };

async function apiGroup(request: APIRequestContext, bots: B[], name?: string): Promise<string> {
  const res = await request.post("/api/groups", { data: { botIds: bots.map((b) => b.id), ...(name ? { name } : {}) } });
  expect(res.status(), await res.text()).toBe(201);
  return ((await res.json()) as { group: { id: string } }).group.id;
}

async function threeBots(request: APIRequestContext): Promise<[B, B, B]> {
  return [await apiBot(request, "Anna"), await apiBot(request, "Bo"), await apiBot(request, "Cilla")];
}

/** Bot messages in the group, by who wrote them. */
function botMessages(page: Page) {
  return page.getByTestId("group-view").getByTestId("bot-message");
}
function from(page: Page, bot: B) {
  return page.getByTestId("group-view").locator(`[data-testid="bot-message"][data-bot-id="${bot.id}"]`);
}
async function quiet(page: Page) {
  await expect(page.getByTestId("stop-button")).toBeHidden({ timeout: 30_000 });
}

test("new group: pick 2–6 own bots, the suggested name can be changed and restored", async ({ page }) => {
  await signIn(page, "Martin");
  const bots: B[] = [];
  for (let i = 0; i < 7; i++) bots.push(await apiBot(page.request, `Grupp${i}`));
  await page.reload();
  await page.getByTestId("new-group").click();
  const form = page.getByTestId("create-group-form");
  const pick = (b: B) => form.locator(`[data-testid="group-pick"][data-bot-name="${b.name}"]`);
  const create = form.getByTestId("create-group");

  await pick(bots[0]!).check();
  await expect(create).toBeDisabled();
  await expect(form.getByTestId("group-name")).toHaveValue(bots[0]!.name);
  await pick(bots[1]!).check();
  await expect(create).toBeEnabled();
  await expect(form.getByTestId("group-name")).toHaveValue(`${bots[0]!.name} och ${bots[1]!.name}`);
  for (const b of bots.slice(2, 6)) await pick(b).check();
  await expect(form.getByTestId("group-pick-count")).toHaveText("6 av högst 6 valda");
  await expect(pick(bots[6]!)).toBeDisabled();
  await expect(form).toContainText("En grupp har högst 6 bots.");
  for (const b of bots.slice(3, 6)) await pick(b).uncheck();
  await expect(form.getByTestId("group-name")).toHaveValue(`${bots[0]!.name}, ${bots[1]!.name} och ${bots[2]!.name}`);

  // An own name, then back to the suggestion, then an own name that is kept.
  await form.getByTestId("group-name").fill("Ledningen");
  await form.getByTestId("group-name-reset").click();
  await expect(form.getByTestId("group-name")).toHaveValue(`${bots[0]!.name}, ${bots[1]!.name} och ${bots[2]!.name}`);
  await form.getByTestId("group-name").fill("Ledningen");
  await create.click();

  await expect(page).toHaveURL(/\/grupp\/[0-9a-f-]{36}$/);
  await expect(page.getByTestId("group-title")).toHaveText("Ledningen");
  await expect(page.getByTestId("empty-group-hint")).toBeVisible();
  await expect(page.getByTestId("groups").locator('[data-testid="group-row"][data-group-name="Ledningen"]').first()).toBeVisible();
});

test("who answers: @Namn, two mentions in order, @alla, a reply, and no mention; never in a DM", async ({ page }) => {
  await signIn(page, "Martin");
  const [anna, bo, cilla] = await threeBots(page.request);
  const id = await apiGroup(page.request, [anna, bo, cilla]);
  await page.goto(`/grupp/${id}`);
  await expect(page.getByTestId("group-title")).toHaveText(`${anna.name}, ${bo.name} och ${cilla.name}`);

  // One mention.
  await send(page, `@${anna.name} hur går det`);
  await expect(from(page, anna)).toHaveCount(1, { timeout: 20_000 });
  await expect(from(page, anna).first()).toContainText(`${anna.name} här.`);
  await expect(from(page, anna).first().getByTestId("message-sender")).toHaveText(anna.name);
  const first = page.getByTestId("user-message").last().getByTestId("addressing");
  await expect(first).toHaveAttribute("data-reason", "mention");
  await expect(first).toContainText(`Svarar: ${anna.name}`);
  await expect(first).toContainText("du nämnde dem");
  await quiet(page);

  // Two mentions: in the order written.
  await send(page, `@${cilla.name} och @${bo.name} säg något`);
  await expect(page.getByTestId("user-message").last().getByTestId("addressing")).toContainText(
    `Svarar: ${cilla.name} och ${bo.name}`,
  );
  await expect(botMessages(page)).toHaveCount(3, { timeout: 30_000 });
  await expect(botMessages(page).nth(1)).toHaveAttribute("data-bot-id", cilla.id);
  await expect(botMessages(page).nth(2)).toHaveAttribute("data-bot-id", bo.id);
  await quiet(page);

  // @alla: everyone, in member order.
  await send(page, "@alla god morgon allihop");
  await expect(page.getByTestId("user-message").last().getByTestId("addressing")).toHaveAttribute("data-reason", "all");
  await expect(botMessages(page)).toHaveCount(6, { timeout: 30_000 });
  await expect(botMessages(page).nth(3)).toHaveAttribute("data-bot-id", anna.id);
  await expect(botMessages(page).nth(4)).toHaveAttribute("data-bot-id", bo.id);
  await expect(botMessages(page).nth(5)).toHaveAttribute("data-bot-id", cilla.id);
  await quiet(page);

  // A reply to Bo's message, without a mention: Bo answers.
  const boMsg = from(page, bo).first();
  await boMsg.hover();
  await boMsg.getByRole("button", { name: "Svara på meddelandet" }).click();
  await expect(page.getByTestId("reply-preview")).toBeVisible();
  await send(page, "kan du utveckla det");
  await expect(page.getByTestId("user-message").last().getByTestId("addressing")).toHaveAttribute("data-reason", "reply");
  await expect(botMessages(page)).toHaveCount(7, { timeout: 20_000 });
  await expect(botMessages(page).last()).toHaveAttribute("data-bot-id", bo.id);
  await quiet(page);

  // No mention: the hub chooses (the demo model uses the fixed rule) and says so.
  await send(page, "vad tycker ni om vädret");
  const routed = page.getByTestId("user-message").last().getByTestId("addressing");
  await expect(routed).toHaveAttribute("data-reason", /routing/, { timeout: 15_000 });
  await expect(botMessages(page)).toHaveCount(8, { timeout: 20_000 });
  await quiet(page);

  // Nothing of this is in any bot's DM.
  for (const b of [anna, bo, cilla]) {
    await page.goto(`/bot/${b.id}`);
    await expect(page.getByTestId("chat-title")).toHaveText(b.name);
    await expect(page.getByTestId("empty-thread-hint")).toBeVisible();
    await expect(page.getByTestId("bot-message")).toHaveCount(0);
  }
});

test("a bot hands over the floor; the six-turn stop shows a system row and is released when you write", async ({ page }) => {
  await signIn(page, "Martin");
  const [anna, bo] = [await apiBot(page.request, "Anna"), await apiBot(page.request, "Bo")];
  const id = await apiGroup(page.request, [anna, bo]);
  await page.goto(`/grupp/${id}`);

  await send(page, `@${anna.name} skicka vidare till ${bo.name}`);
  await expect(from(page, bo)).toHaveCount(1, { timeout: 20_000 });
  await expect(from(page, anna).first().getByTestId("handover")).toContainText(`Gav ordet till ${bo.name}`);
  await expect(from(page, bo).first()).toContainText(`Tack ${anna.name}, jag tar vid.`);
  await quiet(page);

  // Back and forth until the guard stops them.
  await send(page, `@${anna.name} bolla med ${bo.name}`);
  const stop = page.getByTestId("system-message").filter({ hasText: "Botarna har pratat 6 turer i rad utan dig" });
  await expect(stop).toBeVisible({ timeout: 60_000 });
  await quiet(page);
  const count = await botMessages(page).count();

  // The person writes: released.
  await send(page, `@${bo.name} nu räcker det`);
  await expect(botMessages(page)).toHaveCount(count + 1, { timeout: 20_000 });
  await expect(botMessages(page).last()).toHaveAttribute("data-bot-id", bo.id);
});

test("an approval card in a group shows in the group and in Väntar på dig, with a link to the group", async ({ page }) => {
  await signIn(page, "Martin");
  const [anna, bo] = [await apiBot(page.request, "Anna"), await apiBot(page.request, "Bo")];
  const id = await apiGroup(page.request, [anna, bo], "Kortgruppen");
  await page.goto(`/grupp/${id}`);
  await send(page, `@${anna.name} radera fil gammal.txt`);
  const card = page.getByTestId("group-view").getByTestId("approval-card").last();
  await expect(card).toHaveAttribute("data-status", "pending", { timeout: 20_000 });

  // Anna's DM: the card is not there; the header says where she waits and links to the group.
  await page.goto(`/bot/${anna.id}`);
  await expect(page.getByTestId("status-line")).toHaveText("Väntar på dig i gruppen Kortgruppen");
  await expect(page.getByTestId("chat-group-waiting")).toContainText(`${anna.name} väntar på ditt godkännande i gruppen Kortgruppen.`);
  await expect(page.getByTestId("approval-card")).toHaveCount(0);
  await page.getByTestId("chat-group-waiting").getByRole("link", { name: "Öppna gruppen" }).click();
  await expect(page).toHaveURL(new RegExp(`/grupp/${id}$`));

  await page.getByTestId("pending-link").click();
  const item = page.getByTestId("pending-list").getByTestId("inbox-group").filter({ hasText: "i gruppen Kortgruppen" });
  await expect(item).toBeVisible();
  await item.click();
  await expect(page).toHaveURL(new RegExp(`/grupp/${id}$`));
  await page.getByTestId("group-view").getByTestId("approval-card").last().getByRole("button", { name: "Neka" }).click();
  await expect(page.getByTestId("group-view").getByTestId("approval-card").last()).toHaveAttribute("data-status", /denied/);
  // Anna's DM never got the card, and nothing waits any more.
  await page.goto(`/bot/${anna.id}`);
  await expect(page.getByTestId("approval-card")).toHaveCount(0);
  await expect(page.getByTestId("chat-group-waiting")).toHaveCount(0);
  await expect(page.getByTestId("status-line")).not.toContainText("Väntar");
});

test("Stopp stops the turn and empties the queue", async ({ page }) => {
  await signIn(page, "Martin");
  const [anna, bo, cilla] = await threeBots(page.request);
  const id = await apiGroup(page.request, [anna, bo, cilla]);
  await page.goto(`/grupp/${id}`);
  // A long echo keeps Anna busy; Bo and Cilla wait in the queue.
  await send(page, `@alla läs det här: ${"ord ".repeat(1500)}`);
  await expect(page.getByTestId("group-queue")).toContainText(`${bo.name} och ${cilla.name}`, { timeout: 20_000 });
  await expect(page.getByTestId("group-status")).toContainText(`${anna.name} svarar`);
  await page.getByTestId("stop-button").click();
  await expect(page.getByTestId("stop-button")).toBeHidden({ timeout: 15_000 });
  await expect(page.getByTestId("group-queue")).toHaveCount(0);
  await expect(from(page, anna).last()).toHaveAttribute("data-status", "stopped");
  await page.waitForTimeout(1500);
  await expect(from(page, bo)).toHaveCount(0);
  await expect(from(page, cilla)).toHaveCount(0);
});

test("settings: rename and restore, add and remove members within 2–6, archive, delete", async ({ page }) => {
  await signIn(page, "Martin");
  const [anna, bo, cilla] = await threeBots(page.request);
  const id = await apiGroup(page.request, [anna, bo]);
  await page.goto(`/grupp/${id}`);
  await page.getByTestId("group-settings-button").click();
  const dlg = page.getByTestId("group-settings");

  await dlg.getByTestId("group-settings-name").fill("Redaktionsrådet");
  await dlg.getByRole("button", { name: "Spara" }).click();
  await expect(page.getByTestId("group-title")).toHaveText("Redaktionsrådet");
  await dlg.getByTestId("group-name-suggested").click();
  await expect(page.getByTestId("group-title")).toHaveText(`${anna.name} och ${bo.name}`);

  // At two members, nobody can be removed.
  await expect(dlg.getByTestId("group-member-remove").first()).toBeDisabled();
  await dlg.getByTestId("group-add-select").selectOption({ label: cilla.name });
  await dlg.getByTestId("group-add").click();
  await expect(dlg.getByTestId("group-member")).toHaveCount(3);
  await expect(page.getByTestId("group-title")).toHaveText(`${anna.name}, ${bo.name} och ${cilla.name}`);
  await dlg.locator(`[data-testid="group-member"][data-bot-name="${anna.name}"]`).getByTestId("group-member-remove").click();
  await expect(dlg.getByTestId("group-member")).toHaveCount(2);
  await expect(page.getByTestId("group-title")).toHaveText(`${bo.name} och ${cilla.name}`);

  // Archive: no composer; restore.
  await dlg.getByTestId("group-archive").click();
  await expect(dlg.getByTestId("group-archive")).toHaveText(/Återställ/);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("group-archived-note")).toBeVisible();
  await expect(page.getByTestId("composer-input")).toHaveCount(0);
  await expect(page.getByTestId("archived-groups")).toBeVisible();
  await page.getByTestId("group-archived-note").getByRole("button", { name: "Inställningar" }).click();
  await dlg.getByTestId("group-archive").click();
  await expect(page.getByTestId("composer-input")).toBeVisible();

  // Delete, with a confirmation.
  await dlg.getByTestId("group-delete").click();
  await expect(dlg.getByTestId("group-delete-confirm")).toContainText("Det går inte att ångra.");
  await dlg.getByTestId("group-delete-confirm-button").click();
  await expect(page).not.toHaveURL(/\/grupp\//);
  await expect(page.locator(`[data-testid="group-row"][data-group-id="${id}"]`)).toHaveCount(0);
  expect((await page.request.get(`/api/groups/${id}`)).status()).toBe(404);
});

test("keyboard only: @ opens the member list, arrows and Enter pick, Enter sends", async ({ page }) => {
  await signIn(page, "Martin");
  const [anna, bo] = [await apiBot(page.request, "Anna"), await apiBot(page.request, "Bo")];
  const id = await apiGroup(page.request, [anna, bo]);
  await page.goto(`/grupp/${id}`);
  const input = page.getByTestId("composer-input");
  await input.focus();
  await page.keyboard.type("@");
  const list = page.getByTestId("mention-list");
  await expect(list).toBeVisible();
  await expect(list.getByTestId("mention-option")).toHaveText([`@${anna.name}`, `@${bo.name}`, "@alla"].map((t) => new RegExp(`^${t}`)));
  await expect(input).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("ArrowDown");
  await expect(list.getByTestId("mention-option").nth(1)).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Enter");
  await expect(list).toBeHidden();
  await expect(input).toHaveValue(`@${bo.name} `);
  // Typing filters; Escape closes without picking.
  await page.keyboard.type("och @al");
  await expect(list.getByTestId("mention-option")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(list).toBeHidden();
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");
  await page.keyboard.type("svara du");
  await page.keyboard.press("Enter");
  await expect(input).toHaveValue("");
  await expect(from(page, bo)).toHaveCount(1, { timeout: 20_000 });
});

test("on a phone: open a group from the drawer, write and read the answers", async ({ browser }) => {
  const { context, page } = await newSignedInPage(browser, "Martin", PHONE);
  try {
    const [anna, bo] = [await apiBot(page.request, "Anna"), await apiBot(page.request, "Bo")];
    await apiGroup(page.request, [anna, bo], "Mobilgruppen");
    await page.reload();
    await page.getByTestId("open-sidebar").click();
    const drawer = page.getByRole("dialog", { name: "Sidopanel" });
    await drawer.locator('[data-testid="group-row"][data-group-name="Mobilgruppen"] a').click();
    await expect(drawer).toBeHidden();
    await expect(page.getByTestId("group-title")).toHaveText("Mobilgruppen");
    await send(page, `@${bo.name} hej från mobilen`);
    await expect(from(page, bo)).toHaveCount(1, { timeout: 20_000 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  } finally {
    await context.close();
  }
});

test("search in a group: hits from you and from the bots, named; a hit opens in the thread", async ({ page }) => {
  await signIn(page, "Martin");
  const [anna, bo] = [await apiBot(page.request, "Anna"), await apiBot(page.request, "Bo")];
  const id = await apiGroup(page.request, [anna, bo]);
  await page.goto(`/grupp/${id}`);
  await send(page, `@${anna.name} Fyrskeppet Finngrundet ligger i Bottenhavet`);
  await expect(from(page, anna)).toHaveCount(1, { timeout: 20_000 });
  await quiet(page);
  await send(page, `@${bo.name} något helt annat`);
  await expect(from(page, bo)).toHaveCount(1, { timeout: 20_000 });
  await quiet(page);

  await page.getByTestId("search-toggle").click();
  await page.getByTestId("search-input").fill("Finngrundet");
  const results = page.getByTestId("search-result");
  await expect(results).toHaveCount(2);
  // Anna's answer quotes the message ("Du skrev: …"); the other hit is the person's own.
  const annas = results.filter({ hasText: "Du skrev" });
  await expect(annas.locator("span").first()).toContainText(anna.name);
  await expect(results.filter({ hasNotText: "Du skrev" }).locator("span").first()).toContainText("Du ·");
  await annas.click();
  await expect(from(page, anna).first()).toBeInViewport();
});

test("a group deleted in another tab disappears live", async ({ browser }) => {
  const { context, page } = await newSignedInPage(browser, "Martin");
  try {
    const [anna, bo] = [await apiBot(page.request, "Anna"), await apiBot(page.request, "Bo")];
    const id = await apiGroup(page.request, [anna, bo], "Försvinnande");
    await page.goto(`/grupp/${id}`);
    await expect(page.getByTestId("group-title")).toHaveText("Försvinnande");
    const other = await context.newPage();
    await other.goto(`/grupp/${id}`);
    await other.getByTestId("group-settings-button").click();
    await other.getByTestId("group-delete").click();
    await other.getByTestId("group-delete-confirm-button").click();
    await expect(other).not.toHaveURL(/\/grupp\//);

    // The first tab learns it from group.deleted, without a reload.
    await expect(page.getByTestId("group-missing")).toBeVisible({ timeout: 15_000 });
    await expect(page.locator(`[data-testid="group-row"][data-group-id="${id}"]`)).toHaveCount(0);
  } finally {
    await context.close();
  }
});
