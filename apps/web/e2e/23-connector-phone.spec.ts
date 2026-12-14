import { expect, test } from "@playwright/test";
import { addConnector, addToolModel, appPage, connectorCard, connectorName, createBotOnModel, setAccess } from "./connector-helpers";
import { startFakeMcp } from "./fake-mcp";
import { startFakeOpenAI } from "./fake-openai";
import { lastBotMessage, PHONE, send, signIn, unique } from "./helpers";

test.use(PHONE);

/** Scenario 8: on a phone, connect an app from the drawer and approve a connector tool call. */
test("on a phone: Appar from the drawer, connect, approve a connector tool call", async ({ page }) => {
  test.setTimeout(180_000);
  const openai = await startFakeOpenAI();
  // A personal key: none/shared connectors are connected for everyone without a button.
  const mcp = await startFakeMcp({ auth: "keys", keys: { "mobil-nyckel": "martin" } });
  try {
    await signIn(page, "Martin");
    const name = connectorName("Mobilappen");
    const { id: connectorId } = await addConnector(page.request, {
      name,
      url: mcp.mcpUrl,
      auth: { mode: "user_secret", secretLabel: "API-nyckel" },
    });
    const modelId = await addToolModel(page.request, openai.baseUrl);
    const botName = unique("Mobilboten");
    const botId = await createBotOnModel(page.request, botName, modelId);

    await page.getByTestId("open-sidebar").click();
    const drawer = page.getByRole("dialog", { name: "Sidopanel" });
    // Appar is under Inställningar: the account menu in the drawer opens it (and closes the drawer).
    await drawer.getByTestId("account-menu").click();
    await page.getByRole("menuitem", { name: "Inställningar" }).click();
    await expect(drawer).toBeHidden();
    const settings = page.getByTestId("settings-dialog");
    await settings.getByTestId("connectors-link").click();
    await expect(settings).toBeHidden();
    await expect(page).toHaveURL(/\/kopplingar$/);
    // The plus is big enough to tap; for an app with a key of your own it opens the app's page with the key form.
    const connect = connectorCard(page, name).getByTestId("connect");
    expect((await connect.boundingBox())!.height).toBeGreaterThanOrEqual(40);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await connect.tap();
    const app = appPage(page, name);
    await app.getByLabel("API-nyckel").fill("mobil-nyckel");
    const save = app.getByRole("button", { name: "Spara och koppla" });
    expect((await save.boundingBox())!.height).toBeGreaterThanOrEqual(40);
    await save.tap();
    await expect(app.getByTestId("account-row")).toHaveCount(1);
    await expect(app.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
    // Nothing is wider than the screen.
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

    await setAccess(page.request, botId, connectorId, "read_write");
    await page.goto(`/bot/${botId}`);
    await expect(page.getByTestId("chat-title")).toHaveText(botName);
    await send(page, 'anropa send_message {"to":"mobil@example.com","message":{"subject":"Från mobilen","body":"Hej","tags":["mobil"]},"priority":1}');
    const approval = page.getByTestId("approval-card").last();
    await expect(approval).toHaveAttribute("data-status", "pending", { timeout: 20_000 });
    await expect(approval.getByTestId("approval-tool")).toHaveText(`${name} · Skicka meddelande`);
    const allow = approval.getByRole("button", { name: "Tillåt en gång" });
    expect((await allow.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await allow.tap();
    await expect(approval).toHaveAttribute("data-status", "allowed_once");
    await expect(lastBotMessage(page)).toContainText("Skickat till mobil@example.com", { timeout: 20_000 });
    expect(mcp.calls.filter((c) => c.tool === "send_message")).toHaveLength(1);
  } finally {
    await mcp.stop();
    await openai.close();
  }
});
