import { expect, test } from "@playwright/test";
import {
  addToolModel,
  adminConnector,
  connectorCard,
  connectorName,
  createBotOnModel,
  openApp,
  openConnectorsAdmin,
  reviewTool,
  setAccess,
} from "./connector-helpers";
import { startFakeMcp } from "./fake-mcp";
import { startFakeOpenAI } from "./fake-openai";
import { lastBotMessage, send, signIn, unique } from "./helpers";

const SHARED = "delad-nyckel-9c21e07a";

/** Shared secret: the admin enters one key; a person enters nothing, and the bot uses it. */
test("shared secret: the admin's key is used for everyone, never shown, and the person enters no key", async ({ page }) => {
  test.setTimeout(120_000);
  const openai = await startFakeOpenAI();
  const mcp = await startFakeMcp({ auth: "keys", keys: { [SHARED]: "redaktionen" } });
  try {
    await signIn(page, "Martin");
    const name = connectorName("Delade");
    const settings = await openConnectorsAdmin(page);
    await settings.getByTestId("add-connector").click();
    const form = settings.getByTestId("connector-form");
    await form.getByLabel("Namn", { exact: true }).fill(name);
    await form.getByLabel("Serverns adress (MCP)").fill(mcp.mcpUrl);
    await form.getByTestId("auth-mode").selectOption("shared_secret");
    await expect(form.getByLabel("Delad nyckel")).toHaveAttribute("type", "password");
    await form.getByLabel("Delad nyckel").fill(SHARED);
    await form.getByRole("button", { name: "Lägg till koppling" }).click();
    // The hub tried the key right away: the tools are listed.
    await expect(settings.getByTestId("connector-created")).toHaveAttribute("data-tone", "ok");
    await expect(settings.getByTestId("connector-created")).toContainText("3 verktyg hämtades");
    // Editing shows that a key is stored, never the key.
    await adminConnector(page, name).getByRole("button", { name: "Ändra" }).click();
    await expect(adminConnector(page, name).getByLabel("Delad nyckel")).toHaveValue("");
    await expect(adminConnector(page, name)).toContainText("En hemlighet är inlagd");
    await adminConnector(page, name).getByRole("button", { name: "Avbryt" }).click();
    await page.keyboard.press("Escape");

    // Shared for everyone: connected without a click, and no key is asked for.
    await page.goto("/kopplingar");
    const card = connectorCard(page, name);
    await expect(card.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
    await expect(card.getByTestId("connect")).toHaveCount(0);
    const app = await openApp(page, name);
    await expect(app.getByTestId("connector-shared")).toBeVisible();
    await expect(app.getByTestId("connect")).toHaveCount(0);
    await expect(app.locator('input[type="password"]')).toHaveCount(0);

    const { connectors } = (await (await page.request.get("/api/connectors")).json()) as { connectors: { id: string; name: string }[] };
    const connectorId = connectors.find((c) => c.name === name)!.id;
    await reviewTool(page.request, connectorId, "list_notes", "read");
    const botId = await createBotOnModel(page.request, unique("Delade boten"), await addToolModel(page.request, openai.baseUrl));
    await setAccess(page.request, botId, connectorId, "read");
    await page.goto(`/bot/${botId}`);
    await send(page, "anropa list_notes {}");
    // The server saw the shared key's account.
    await expect(lastBotMessage(page)).toContainText("Anteckningar för redaktionen", { timeout: 20_000 });
    expect(mcp.calls.at(-1)?.account).toBe("redaktionen");

    const seen = [
      await page.content(),
      await (await page.request.get("/api/admin/connectors")).text(),
      await (await page.request.get("/api/connectors")).text(),
      await (await page.request.get("/api/admin/events?limit=200")).text(),
    ].join("\n");
    expect(seen).not.toContain(SHARED);
  } finally {
    await mcp.stop();
    await openai.close();
  }
});
