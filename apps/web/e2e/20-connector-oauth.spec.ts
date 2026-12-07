import { expect, type Page, test } from "@playwright/test";
import {
  addToolModel,
  adminConnector,
  appPage,
  connectorCard,
  connectorGroup,
  connectorName,
  createBotOnModel,
  openApp,
  openConnectorsAdmin,
  reviewTool,
  setAccess,
} from "./connector-helpers";
import { startFakeMcp } from "./fake-mcp";
import { startFakeOpenAI } from "./fake-openai";
import { lastBotMessage, newSignedInPage, openBotSettings, send, signIn, unique } from "./helpers";
import { APP_URL } from "./env";

/** On the fake provider's consent page: sign in as `account` and approve. */
async function consent(page: Page, mcpBase: string, account: string) {
  await expect(page).toHaveURL(new RegExp(`^${mcpBase.replace(/[.]/g, "\\.")}/authorize\\?`));
  await expect(page.getByRole("heading", { name: "Fejktjänsten" })).toBeVisible();
  await page.getByLabel("Konto").fill(account);
  await page.getByRole("button", { name: "Godkänn" }).click();
}

/** Scenario 3: OAuth per person, live needs-sign-in after revocation, and Koppla om. */
test("OAuth: connect through the provider's consent page, per-person status, revoke and reconnect", async ({ page, browser }) => {
  test.setTimeout(240_000);
  const openai = await startFakeOpenAI();
  const mcp = await startFakeMcp({ auth: "oauth" });
  try {
    await signIn(page, "Martin");
    const name = connectorName("Fejktjänsten");

    // Admin adds it with OAuth (dynamic registration: no client id). The redirect URL is shown to copy.
    const settings = await openConnectorsAdmin(page);
    await settings.getByTestId("add-connector").click();
    const form = settings.getByTestId("connector-form");
    await form.getByLabel("Namn", { exact: true }).fill(name);
    await form.getByLabel("Serverns adress (MCP)").fill(mcp.mcpUrl);
    await form.getByTestId("auth-mode").selectOption("oauth");
    await expect(form.getByTestId("redirect-url")).toContainText(`${APP_URL}/api/connectors/oauth/callback`);
    await form.getByLabel("Behörigheter (scope, valfritt)").fill("notes");
    await form.getByRole("button", { name: "Lägg till koppling" }).click();
    await expect(settings.getByTestId("connector-created")).toContainText("Koppla ditt eget konto under Appar");
    await expect(adminConnector(page, name)).toContainText("verktygen har inte hämtats");
    await page.keyboard.press("Escape");

    // The plus → the provider's consent page → back in the app as Kopplad, with a confirmation.
    await page.getByTestId("connectors-link").click();
    const card = connectorCard(page, name);
    await expect(card).toHaveAttribute("data-status", "not_connected");
    await card.getByTestId("connect").click();
    await consent(page, mcp.baseUrl, "martin");
    await expect(page).toHaveURL(/\/kopplingar$/);
    await expect(page.getByTestId("connect-notice")).toHaveAttribute("data-tone", "ok");
    await expect(page.getByTestId("connect-notice")).toContainText(`${name} är ansluten. Dina bots kan använda den direkt.`);
    await expect(card.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
    // The first connection listed the tools.
    await expect(card).toContainText("3 verktyg");

    // No token or client secret the provider issued is ever sent to the browser.
    const secrets = mcp.issuedSecrets();
    expect(secrets.length).toBeGreaterThan(0);
    const seen = [
      await page.content(),
      await (await page.request.get("/api/connectors")).text(),
      await (await page.request.get("/api/admin/connectors")).text(),
    ].join("\n");
    for (const s of secrets) expect(seen).not.toContain(s);

    // Martin's bot uses it with his account (list_notes reviewed as Läs, so no card).
    const { connectors } = (await (await page.request.get("/api/connectors")).json()) as { connectors: { id: string; name: string }[] };
    const connectorId = connectors.find((c) => c.name === name)!.id;
    await reviewTool(page.request, connectorId, "list_notes", "read");
    const modelId = await addToolModel(page.request, openai.baseUrl);
    const botName = unique("Oauthboten");
    const botId = await createBotOnModel(page.request, botName, modelId);
    await setAccess(page.request, botId, connectorId, "read_write");
    await page.goto(`/bot/${botId}`);
    await send(page, "anropa list_notes {}");
    await expect(lastBotMessage(page)).toContainText("Anteckningar för martin", { timeout: 20_000 });

    // A second person is Inte kopplad, and their bot cannot use Martin's account.
    const fredrik = await newSignedInPage(browser, "Fredrik");
    try {
      await fredrik.page.goto("/kopplingar");
      await expect(connectorCard(fredrik.page, name)).toHaveAttribute("data-status", "not_connected");
      const fBot = await createBotOnModel(fredrik.page.request, unique("Fredriks bot"), modelId);
      await setAccess(fredrik.page.request, fBot, connectorId, "read_write");
      await fredrik.page.goto(`/bot/${fBot}`);
      const panel = await openBotSettings(fredrik.page, "Verktyg och appar");
      const group = connectorGroup(panel, name);
      await expect(group.getByTestId("connection-status")).toHaveAttribute("data-status", "not_connected");
      await expect(group.getByTestId("connect-shortcut")).toHaveAttribute("href", `/kopplingar/${connectorId}`);
      await send(fredrik.page, "anropa list_notes {}");
      await expect(lastBotMessage(fredrik.page)).toContainText("Jag har inget verktyg som heter list_notes.", { timeout: 20_000 });
      expect(mcp.calls.filter((c) => c.account !== "martin")).toHaveLength(0);
    } finally {
      await fredrik.context.close();
    }

    // Revoked at the provider: Behöver inloggning appears live (on another tab, no reload),
    // the bot explains in its thread, and the sidebar and header say so.
    const other = await page.context().newPage();
    await other.goto("/kopplingar");
    const otherCard = connectorCard(other, name);
    await expect(otherCard.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
    mcp.revokeAccount("martin");
    await send(page, "anropa list_notes {}");
    await expect(otherCard.getByTestId("connection-status")).toHaveAttribute("data-status", "needs_auth", { timeout: 20_000 });
    // The app's page says why, on the account.
    await expect((await openApp(other, name)).getByTestId("connection-reason")).toBeVisible();
    await expect(other.getByTestId("connectors-needs-auth")).toContainText("Behöver inloggning");
    await other.close();

    // The failed call's row says why (by its error code) and links to signing in again.
    const failedRow = page.locator('[data-testid="tool-row"][data-error-code="connector_needs_auth"]').last();
    await expect(failedRow).toBeVisible({ timeout: 20_000 });
    const reconnect = failedRow.getByTestId("tool-row-action");
    await expect(reconnect).toHaveText(`Logga in igen hos ${name}`);
    await expect(page.getByTestId("bot-message").filter({ hasText: "inloggningen behöver förnyas" })).toHaveCount(1);
    await expect(page.getByTestId("chat-needs-sign-in")).toBeVisible();
    await expect(page.getByTestId("connectors-needs-auth")).toContainText("Behöver inloggning");

    // The row's link leads to the app's page, where Koppla om fixes it.
    await reconnect.click();
    await expect(page).toHaveURL(`/kopplingar/${connectorId}`);
    const app = appPage(page, name);
    await expect(app.getByTestId("connection-status")).toHaveAttribute("data-status", "needs_auth");
    await app.getByTestId("reconnect").click();
    await consent(page, mcp.baseUrl, "martin");
    await expect(page.getByTestId("connect-notice")).toHaveAttribute("data-tone", "ok");
    await expect(card.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
    await expect(page.getByTestId("connectors-needs-auth")).toHaveCount(0);

    await page.goto(`/bot/${botId}`);
    await expect(page.getByTestId("chat-needs-sign-in")).toHaveCount(0);
    const before = mcp.calls.length;
    await send(page, "anropa list_notes {}");
    await expect.poll(() => mcp.calls.length).toBe(before + 1);
    await expect(lastBotMessage(page)).toContainText("Anteckningar för martin", { timeout: 20_000 });

    // Denied at the provider: back in the app with an explanation, still connected from before.
    await (await openApp(page, name)).getByTestId("reconnect").click();
    await expect(page).toHaveURL(new RegExp(`/authorize\\?`));
    await page.getByRole("button", { name: "Neka" }).click();
    await expect(page.getByTestId("connect-notice")).toHaveAttribute("data-tone", "error");
    await expect(page.getByTestId("connect-notice")).toContainText("Du nekade åtkomst hos tjänsten.");
    await expect(page).toHaveURL(/\/kopplingar$/);
  } finally {
    await mcp.stop();
    await openai.close();
  }
});
