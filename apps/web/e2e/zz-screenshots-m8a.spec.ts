import { type APIRequestContext, type Browser, type BrowserContext, expect, type Page, test } from "@playwright/test";
import { newSignedInPage, signIn } from "./helpers";
import { APP_URL } from "./env";

/**
 * Not a test: renders the screenshots of milestone 8 step A (from 200) for design review: a person's bots in
 * Personer, "Flytta bots…" (what moves, a name clash, done), the offer after switching someone off, the admin's
 * Botar list (and a filter), Ersättare (your substitutes, the form with dates, who you stand in for and what
 * you decided), a card in Väntar på dig as a substitute, the owner's card decided by the substitute, and the
 * moved bot's thread with the system line.
 * Runs only with SHOTS_DIR=/some/dir pnpm test:e2e zz-screenshots-m8a
 */
const dir = process.env.SHOTS_DIR;
test.skip(!dir, "SHOTS_DIR is not set");
test.setTimeout(600_000);

const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 };

type Person = { id: string; name: string; email: string };
const people: Record<"hedvig" | "oskar" | "petra", Person> = {
  hedvig: { id: "", name: "Hedvig Holm", email: "hedvig.holm@redaktionen.local" },
  oskar: { id: "", name: "Oskar Ek", email: "oskar.ek@redaktionen.local" },
  petra: { id: "", name: "Petra Lind", email: "petra.lind@redaktionen.local" },
};
const sessions: Partial<Record<keyof typeof people, { context: BrowserContext; page: Page }>> = {};
let movedBotId = "";
let newsBotId = "";

async function ok<T>(res: Promise<import("@playwright/test").APIResponse>): Promise<T> {
  const r = await res;
  expect(r.status(), await r.text()).toBeLessThan(300);
  return (await r.json()) as T;
}

async function bot(request: APIRequestContext, name: string): Promise<string> {
  return (await ok<{ bot: { id: string } }>(request.post("/api/bots", { data: { name } }))).bot.id;
}

/** A card waiting in the bot's thread (the demo model's "mejla"). */
async function card(request: APIRequestContext, botId: string, to: string): Promise<string> {
  await ok(request.post(`/api/bots/${botId}/messages`, { data: { text: `mejla ${to} Hej! Här kommer veckans siffror.` } }));
  let id = "";
  await expect
    .poll(
      async () => {
        const list = await ok<{ approvals: { id: string; status: string; summary: string }[] }>(request.get(`/api/approvals?status=pending&botId=${botId}`));
        id = list.approvals.find((a) => a.summary.includes(to))?.id ?? "";
        return id;
      },
      { timeout: 20_000 },
    )
    .not.toBe("");
  return id;
}

async function setUp(page: Page, browser: Browser) {
  await signIn(page, "Martin");
  await ok(page.request.patch("/api/admin/settings", { data: { botCapPerUser: 200 } }));
  const all = await ok<{ users: Person[] }>(page.request.get("/api/admin/users"));
  for (const p of Object.values(people)) {
    const found = all.users.find((u) => u.email === p.email);
    p.id = found ? found.id : (await ok<{ user: Person }>(page.request.post("/api/admin/users", { data: { name: p.name, email: p.email, role: "member" } }))).user.id;
  }
  for (const key of Object.keys(people) as (keyof typeof people)[]) sessions[key] = await newSignedInPage(browser, people[key].name);
  const h = sessions.hedvig!.page.request;
  const o = sessions.oskar!.page.request;
  const p = sessions.petra!.page.request;
  await bot(h, "Kalenderkollen");
  await bot(o, "Nyhetsbevakaren");
  await bot(p, "Arkivet");

  // A bot that Hedvig had, moved to Oskar (the thread keeps the history and gets the system line).
  movedBotId = await bot(h, "Mötesanteckningar");
  await ok(h.post(`/api/bots/${movedBotId}/messages`, { data: { text: "Sammanfatta mötet i går i tre punkter." } }));
  await page.waitForTimeout(1500);
  await ok(page.request.post(`/api/admin/users/${people.hedvig.id}/bots/transfer`, { data: { botIds: [movedBotId], toUserId: people.oskar.id } }));

  // Substitutes: Martin stands in for Oskar (always); Martin's own: Hedvig, and Oskar in July for one bot.
  await ok(o.put("/api/substitutes", { data: { botId: null, substituteId: (await ok<{ user: Person }>(page.request.get("/api/auth/me"))).user.id } }));
  await ok(page.request.put("/api/substitutes", { data: { botId: null, substituteId: people.hedvig.id } }));
  const mine = await ok<{ bots: { id: string; name: string }[] }>(page.request.get("/api/bots"));
  const redaktoren = mine.bots.find((b) => b.name === "Redaktören")!;
  await ok(page.request.put("/api/substitutes", { data: { botId: redaktoren.id, substituteId: people.oskar.id, from: "2027-07-01", to: "2027-07-31" } }));

  // Oskar's cards: one Martin decides now (as his substitute), one left waiting.
  const news = (await ok<{ bots: { id: string; name: string }[] }>(o.get("/api/bots"))).bots.find((b) => b.name === "Nyhetsbevakaren")!;
  newsBotId = news.id;
  const first = await card(o, news.id, "redaktionen@notisen.se");
  await ok(page.request.post(`/api/approvals/${first}/decision`, { data: { decision: "allow_once" } }));
  await card(o, news.id, "lasarservice@notisen.se");
}

/** Before each round: Hedvig has a "Nyhetsbevakaren" to move again, Petra is active with her bot. */
async function prepareRound(page: Page) {
  await bot(sessions.hedvig!.page.request, "Nyhetsbevakaren");
  await ok(page.request.patch(`/api/admin/users/${people.petra.id}`, { data: { active: true } }));
}

async function shoot(browser: Browser, admin: Page, scheme: "light" | "dark", device: "desktop" | "phone") {
  await prepareRound(admin);
  const context = await browser.newContext({
    baseURL: APP_URL,
    ...(device === "phone" ? PHONE : { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 }),
    colorScheme: scheme,
    locale: "sv-SE",
    timezoneId: "Europe/Stockholm",
  });
  const page = await context.newPage();
  const shot = async (n: string, fullPage = false) => {
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${dir}/${n}-${device}-${scheme}.png`, fullPage });
  };
  const person = (email: string) => page.getByTestId("people-section").locator(`[data-testid="person-row"][data-person-email="${email}"]`);
  try {
    await signIn(page, "Martin");

    // Personer: Hedvig's bots.
    await page.goto("/?installningar=personer");
    const settings = page.getByTestId("settings-dialog");
    const hedvig = person(people.hedvig.email);
    await hedvig.getByTestId("person-toggle").click();
    const bots = hedvig.getByTestId("person-bots");
    await expect(bots.getByTestId("admin-bot-row").first()).toBeVisible();
    await bots.scrollIntoViewIfNeeded();
    await shot("200-personer-hens-bots");

    // Flytta bots…: only the news bot, to Oskar.
    await bots.getByTestId("person-bots-transfer").click();
    const transfer = page.getByTestId("transfer-dialog");
    await transfer.getByTestId("transfer-pick-all").click();
    await transfer.locator('[data-testid="transfer-bot"][data-bot-name="Nyhetsbevakaren"]').getByRole("checkbox").check();
    await transfer.getByTestId("transfer-to").selectOption({ label: people.oskar.name });
    await shot("201-flytta-bots");
    await transfer.getByTestId("transfer-confirm").click();
    await expect(transfer.getByTestId("transfer-conflicts")).toBeVisible();
    await transfer.getByTestId("transfer-conflicts").scrollIntoViewIfNeeded();
    await shot("202-flytta-bots-namnkrock");
    await transfer.getByTestId("transfer-confirm").click();
    await expect(page.getByTestId("transfer-done")).toBeVisible();
    await shot("203-flytta-bots-klart");
    await page.getByTestId("transfer-close").click();

    // Switching Petra off: the offer to move or archive her bots.
    const petra = person(people.petra.email);
    await petra.getByTestId("person-toggle").click();
    await petra.getByTestId("person-deactivate").click();
    await page.getByTestId("deactivate-dialog").getByTestId("active-confirm").click();
    await expect(page.getByTestId("after-deactivate")).toBeVisible();
    await shot("204-avstangd-flytta-eller-arkivera");
    await page.getByTestId("after-deactivate-later").click();

    // Botar.
    await settings.getByTestId("settings-nav-bots").click();
    const list = settings.getByTestId("bots-admin");
    await expect(list.getByTestId("admin-bot-row").first()).toBeVisible();
    await shot("205-botar");
    await list.getByTestId("bots-admin-show").selectOption("owner_inactive");
    await expect(list.locator('[data-testid="admin-bot-row"][data-bot-name="Arkivet"]')).toBeVisible();
    await shot("206-botar-agaren-avstangd");

    // Ersättare: Martin's, then the form with dates.
    await settings.getByTestId("settings-nav-substitutes").click();
    const subs = settings.getByTestId("substitutes-section");
    await expect(subs.getByTestId("substitute-row").first()).toBeVisible();
    await shot("207-ersattare");
    await subs.getByTestId("substitute-add").click();
    const form = subs.getByTestId("substitute-form");
    await form.getByTestId("substitute-person").selectOption({ label: "Fredrik" });
    await form.getByTestId("substitute-scope-choice").getByRole("radio", { name: "En bot" }).click();
    await form.getByTestId("substitute-when").getByRole("radio", { name: "Mellan datum" }).click();
    await form.getByTestId("substitute-from").fill("2027-07-01");
    await form.getByTestId("substitute-to").fill("2027-07-31");
    await form.scrollIntoViewIfNeeded();
    await shot("208-ersattare-formular");
    await form.getByRole("button", { name: "Avbryt" }).click();
    await subs.getByTestId("substitutes-for-me").scrollIntoViewIfNeeded();
    await shot("209-ersattare-for-andra");
    await page.keyboard.press("Escape");

    // Väntar på dig: Oskar's card, as his substitute.
    await page.goto("/vantar");
    const waiting = page.getByTestId("pending-list").getByTestId("approval-card").filter({ hasText: "lasarservice@notisen.se" });
    await expect(waiting).toBeVisible();
    await waiting.scrollIntoViewIfNeeded();
    await shot("210-vantar-som-ersattare");
    await context.clearCookies();

    // Oskar: the card Martin decided, and the moved bot's thread.
    await signIn(page, people.oskar.name);
    await page.goto(`/bot/${newsBotId}`);
    const decided = page.getByTestId("approval-card").filter({ hasText: "redaktionen@notisen.se" });
    await expect(decided.getByTestId("approval-decided-by")).toBeVisible();
    await decided.scrollIntoViewIfNeeded();
    await shot("211-agarens-kort-beslutat-av-ersattare");
    await page.goto(`/bot/${movedBotId}`);
    await expect(page.getByTestId("system-message").last()).toContainText("Boten flyttades från");
    await shot("212-flyttad-bot-systemrad");
  } finally {
    await context.close();
  }
}

test("screenshots: milestone 8 step A", async ({ page, browser }) => {
  try {
    await setUp(page, browser);
    for (const scheme of ["light", "dark"] as const) {
      for (const device of ["desktop", "phone"] as const) await shoot(browser, page, scheme, device);
    }
  } finally {
    for (const s of Object.values(sessions)) await s?.context.close();
  }
});
