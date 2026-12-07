import { expect, test } from "@playwright/test";
import {
  accountRow,
  addConnector,
  addToolModel,
  appPage,
  approveConsent,
  botAccess,
  connectWithKey,
  connectorCard,
  connectorGroup,
  connectorName,
  createBotOnModel,
  openApp,
  reviewTool,
  setAccess,
} from "./connector-helpers";
import { startFakeMcp } from "./fake-mcp";
import { startFakeOpenAI } from "./fake-openai";
import { lastBotMessage, newSignedInPage, openBotSettings, PHONE, send, signIn, unique } from "./helpers";

const KEYS = { "nyckel-jobb": "jobb", "nyckel-privat": "privat", "nyckel-fredrik": "fredrik" };

/** The Appar list: one row per app, in groups, with a search field; and one app's own page with its accounts. */
test("Appar: search, one row per app, accounts with their own names, a second account, access per bot", async ({ page, browser }) => {
  test.setTimeout(240_000);
  const openai = await startFakeOpenAI();
  const mcp = await startFakeMcp({ auth: "keys", keys: KEYS });
  const otherMcp = await startFakeMcp();
  try {
    await signIn(page, "Martin");
    const name = connectorName("Brevlådan");
    const about = `Brev och utskick ${unique("ref")}`;
    const otherName = connectorName("Väderkollen");
    const { id: firstId, slug: firstSlug } = await addConnector(page.request, {
      name,
      url: mcp.mcpUrl,
      auth: { mode: "user_secret", secretLabel: "API-nyckel" },
      description: about,
    });
    await addConnector(page.request, { name: otherName, url: otherMcp.mcpUrl });

    // The list: an app you have no account in is under Fler appar with a plus; a shared one is yours already.
    await page.goto("/kopplingar");
    const card = connectorCard(page, name);
    await expect(card).toHaveAttribute("data-status", "not_connected");
    await expect(card).toContainText(about);
    const group = (key: string) => page.locator(`[data-testid="app-group"][data-group="${key}"]`);
    await expect(connectorCard(group("more"), name)).toHaveCount(1);
    await expect(connectorCard(group("mine"), otherName)).toHaveCount(1);

    // Search: by name, by description, and nothing found.
    const search = page.getByTestId("app-search");
    await search.fill(name.toUpperCase());
    await expect(page.getByTestId("connector-card")).toHaveCount(1);
    await expect(card).toBeVisible();
    await search.fill(about.slice(5));
    await expect(page.getByTestId("connector-card")).toHaveCount(1);
    await expect(card).toBeVisible();
    await search.fill(unique("finns inte"));
    await expect(page.getByTestId("app-search-empty")).toBeVisible();
    await expect(page.getByTestId("connector-card")).toHaveCount(0);
    await search.fill("");
    await expect(card).toBeVisible();
    await expect(connectorCard(page, otherName)).toBeVisible();

    // The plus leads to the app's page, where the key is asked for. The account gets a row.
    await card.getByTestId("connect").click();
    const app = appPage(page, name);
    await expect(app).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/kopplingar/${firstId}`));
    await app.getByLabel("API-nyckel").fill("nyckel-jobb");
    await app.getByRole("button", { name: "Spara och koppla" }).click();
    await expect(app.getByTestId("account-row")).toHaveCount(1);
    const first = accountRow(app, name);
    await expect(first.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
    await expect(app.getByTestId("app-tool-count")).toHaveText("3 verktyg");

    // The account's own name: saved on Enter, still there after a reload.
    const accountName = unique("Martins jobbkonto");
    const label = first.getByTestId("account-label");
    await expect(label).toHaveValue("");
    await label.fill(accountName);
    await label.press("Enter");
    await expect(label).toHaveAttribute("data-saved", "true");
    await page.reload();
    await expect(accountRow(appPage(page, name), name).getByTestId("account-label")).toHaveValue(accountName);

    // Reviewed before the second account is added: the review follows along.
    await reviewTool(page.request, firstId, "list_notes", "read");

    // An admin with every slot taken names a new account, and goes straight on to its key.
    const secondName = connectorName("Brevlådan privat");
    await app.getByTestId("add-account").click();
    await app.getByTestId("new-account-name").fill(secondName);
    await app.getByRole("button", { name: "Lägg till och anslut" }).click();
    await app.getByLabel("API-nyckel").fill("nyckel-privat");
    await app.getByRole("button", { name: "Spara och koppla" }).click();
    await expect(app.getByTestId("account-row")).toHaveCount(2);
    const second = accountRow(app, secondName);
    await expect(second.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
    // With two accounts each row says which one it is.
    await expect(first).toContainText(name);
    await expect(second).toContainText(secondName);

    // Still one app in the list: the second account is not a row of its own.
    await page.goto("/kopplingar");
    await expect(connectorCard(group("mine"), name)).toHaveCount(1);
    await expect(connectorCard(page, name).getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
    await expect(connectorCard(page, secondName)).toHaveCount(0);

    const { connectors } = (await (await page.request.get("/api/admin/connectors")).json()) as {
      connectors: { id: string; name: string; slug: string; appId: string }[];
    };
    const copy = connectors.find((c) => c.name === secondName)!;
    expect(copy.appId).toBe(firstId);

    // A bot uses both accounts at once, each with its own key. The tool list is sent whole, so
    // Martin's other apps in this run do not turn on tool search.
    const modelId = await addToolModel(page.request, openai.baseUrl);
    const botName = unique("Kontoboten");
    const botId = await createBotOnModel(page.request, botName, modelId);
    expect((await page.request.patch(`/api/bots/${botId}`, { data: { toolLoading: "all" } })).ok()).toBe(true);
    // The e2e hub runs with CONNECTOR_AUTO_ACCESS off: access is given per bot.
    await setAccess(page.request, botId, firstId, "read_write");
    await setAccess(page.request, botId, copy.id, "read_write");
    await page.goto(`/bot/${botId}`);
    await send(page, `anropa ${firstSlug}__list_notes {}`);
    await expect(lastBotMessage(page)).toContainText("Anteckningar för jobb", { timeout: 20_000 });
    await expect(lastBotMessage(page)).toHaveAttribute("data-status", "complete", { timeout: 20_000 });
    await send(page, `anropa ${copy.slug}__list_notes {}`);
    await expect(lastBotMessage(page)).toContainText("Anteckningar för privat", { timeout: 20_000 });
    await expect(lastBotMessage(page)).toHaveAttribute("data-status", "complete", { timeout: 20_000 });
    expect(mcp.calls.filter((c) => c.tool === "list_notes").map((c) => c.account)).toEqual(["jobb", "privat"]);

    // Under each account: what the bot may use. Turning one account off shows in the bot's Verktyg tab.
    const again = await openApp(page, name);
    const choice = botAccess(accountRow(again, secondName), botName);
    // Late in a run Martin has many bots, and the page asks for each one's tools: allow it time.
    await expect(choice).toHaveValue("read_write", { timeout: 30_000 });
    await expect(botAccess(accountRow(again, name), botName)).toHaveValue("read_write");
    const saved = page.waitForResponse((r) => r.request().method() === "PUT" && r.url().includes(`/bots/${botId}/connectors/${copy.id}`));
    await choice.selectOption("off");
    expect((await saved).ok()).toBe(true);
    await expect(choice).toHaveValue("off");
    await page.goto(`/bot/${botId}`);
    const panel = await openBotSettings(page, "Verktyg och appar");
    await expect(connectorGroup(panel, secondName).getByTestId("connector-access").getByRole("radio", { name: "Av" })).toHaveAttribute("aria-checked", "true");
    await expect(connectorGroup(panel, name).getByTestId("connector-access").getByRole("radio", { name: "Läs och skriv" })).toHaveAttribute(
      "aria-checked",
      "true",
    );

    // Koppla från one account leaves the other; the freed slot takes the next account, no new slot is made.
    const third = await openApp(page, name);
    await accountRow(third, secondName).getByTestId("disconnect").click();
    await accountRow(third, secondName).getByTestId("confirm-disconnect").click();
    await expect(third.getByTestId("account-row")).toHaveCount(1);
    await expect(accountRow(third, name).getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
    await third.getByTestId("add-account").click();
    await expect(third.getByTestId("new-account-form")).toHaveCount(0);
    await third.getByLabel("API-nyckel").fill("nyckel-privat");
    await third.getByRole("button", { name: "Spara och koppla" }).click();
    await expect(third.getByTestId("account-row")).toHaveCount(2);

    // A colleague with an account in every slot cannot make room for more, and never sees Martin's account name.
    const fredrik = await newSignedInPage(browser, "Fredrik");
    try {
      await connectWithKey(fredrik.page.request, firstId, "nyckel-fredrik");
      await connectWithKey(fredrik.page.request, copy.id, "nyckel-fredrik");
      const theirs = await openApp(fredrik.page, name);
      await expect(theirs.getByTestId("account-row")).toHaveCount(2);
      await expect(theirs.getByTestId("add-account-ask-admin")).toBeVisible();
      await expect(theirs.getByTestId("add-account")).toHaveCount(0);
      await expect(accountRow(theirs, name).getByTestId("account-label")).toHaveValue("");
      expect(await fredrik.page.content()).not.toContain(accountName);
      expect(await (await fredrik.page.request.get("/api/connectors")).text()).not.toContain(accountName);
    } finally {
      await fredrik.context.close();
    }
  } finally {
    await mcp.stop();
    await otherMcp.stop();
    await openai.close();
  }
});

test.describe("on a phone", () => {
  test.use(PHONE);

  test("Appar on a phone: one column, the plus signs in at the service, the app's page fits", async ({ page }) => {
    test.setTimeout(120_000);
    const mcp = await startFakeMcp({ auth: "oauth" });
    const otherMcp = await startFakeMcp({ auth: "keys", keys: KEYS });
    try {
      await signIn(page, "Martin");
      const name = connectorName("Mobilkalendern");
      await addConnector(page.request, { name, url: mcp.mcpUrl, auth: { mode: "oauth" } });
      await addConnector(page.request, { name: connectorName("Mobilarkivet"), url: otherMcp.mcpUrl, auth: { mode: "user_secret" } });

      await page.goto("/kopplingar");
      const card = connectorCard(page, name);
      await expect(card).toHaveAttribute("data-status", "not_connected");
      // One column: every row starts at the same left edge and fits the screen.
      const boxes = await page
        .getByTestId("connector-card")
        .evaluateAll((els) => els.map((el) => ({ left: Math.round(el.getBoundingClientRect().left), right: Math.round(el.getBoundingClientRect().right) })));
      expect(boxes.length).toBeGreaterThan(1);
      expect(new Set(boxes.map((b) => b.left)).size).toBe(1);
      for (const b of boxes) expect(b.right).toBeLessThanOrEqual(390);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

      // The plus is big enough to tap and starts the sign-in at once.
      const plus = card.getByTestId("connect");
      const plusBox = (await plus.boundingBox())!;
      expect(plusBox.height).toBeGreaterThanOrEqual(40);
      expect(plusBox.width).toBeGreaterThanOrEqual(40);
      await plus.tap();
      await approveConsent(page, mcp.baseUrl, "martin");
      await expect(page).toHaveURL(/\/kopplingar$/);
      await expect(page.getByTestId("connect-notice")).toHaveAttribute("data-tone", "ok");
      await expect(page.getByTestId("connect-notice")).toContainText(`${name} är ansluten. Dina bots kan använda den direkt.`);
      await expect(card.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
      await expect(card.getByTestId("connect")).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

      // The app's page: everything you tap is at least 40 px high, and nothing is wider than the screen.
      const app = await openApp(page, name);
      const row = accountRow(app, name);
      await expect(row.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
      for (const id of ["account-label", "reconnect", "disconnect"]) {
        expect((await row.getByTestId(id).boundingBox())!.height, id).toBeGreaterThanOrEqual(40);
      }
      const choice = row.getByTestId("bot-access").first();
      await expect(choice).toBeEnabled({ timeout: 30_000 });
      expect((await choice.boundingBox())!.height).toBeGreaterThanOrEqual(40);
      expect((await page.getByTestId("app-back").boundingBox())!.height).toBeGreaterThanOrEqual(40);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    } finally {
      await mcp.stop();
      await otherMcp.stop();
    }
  });
});
