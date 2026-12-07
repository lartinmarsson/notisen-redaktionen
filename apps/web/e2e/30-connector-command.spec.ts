import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { addToolModel, adminConnector, connectorCard, connectorName, createBotOnModel, openApp, openConnectorsAdmin, reviewTool, setAccess } from "./connector-helpers";
import { startFakeOpenAI } from "./fake-openai";
import { lastBotMessage, send, signIn, unique } from "./helpers";

// The e2e hub runs with CONNECTOR_COMMANDS_ENABLED=true (e2e/start-hub.sh).
const SERVER = path.join(path.dirname(fileURLToPath(import.meta.url)), "fake-mcp-stdio.mjs");
const GREETING = "Hej från stdio-servern 7d1e";

/** A command (stdio) connector: the admin form starts a program on the hub; env values are write-only. */
test("command connector: added in the form, its tools listed, env value never shown, and a bot uses it", async ({ page }) => {
  test.setTimeout(120_000);
  const openai = await startFakeOpenAI();
  try {
    await signIn(page, "Martin");
    const name = connectorName("Kommandot");
    const settings = await openConnectorsAdmin(page);
    await settings.getByTestId("add-connector").click();
    const form = settings.getByTestId("connector-form");
    await expect(settings.getByTestId("commands-disabled")).toHaveCount(0);
    await form.getByTestId("connector-kind").getByRole("radio", { name: "Kommando på hubben (stdio)" }).click();
    await expect(form.getByLabel("Serverns adress (MCP)")).toHaveCount(0);
    await form.getByLabel("Namn", { exact: true }).fill(name);
    await form.getByLabel("Kommando", { exact: true }).fill("node");
    await form.getByLabel("Argument (ett per rad)").fill(SERVER);
    await form.getByRole("button", { name: "Lägg till variabel" }).click();
    await form.getByLabel("Variabel 1, namn").fill("GREETING");
    await form.getByLabel("Variabel 1, värde").fill(GREETING);
    await form.getByRole("button", { name: "Lägg till koppling" }).click();
    await expect(settings.getByTestId("connector-created")).toHaveAttribute("data-tone", "ok");
    await expect(settings.getByTestId("connector-created")).toContainText("1 verktyg hämtades");
    const card = adminConnector(page, name);
    await expect(card).toContainText("Kommando: node");
    // Editing shows the variable's name, never its value.
    await card.getByRole("button", { name: "Ändra" }).click();
    await expect(card.getByTestId("connector-form")).toContainText("GREETING: värde inlagt");
    await card.getByRole("button", { name: "Avbryt" }).click();
    await page.keyboard.press("Escape");

    // No login: connected for everyone, nothing to click.
    await page.goto("/kopplingar");
    await expect(connectorCard(page, name).getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
    await expect(connectorCard(page, name).getByTestId("connect")).toHaveCount(0);
    const app = await openApp(page, name);
    await expect(app.getByTestId("connector-shared")).toBeVisible();
    await expect(app.getByTestId("connect")).toHaveCount(0);
    const { connectors } = (await (await page.request.get("/api/connectors")).json()) as { connectors: { id: string; name: string }[] };
    const connectorId = connectors.find((c) => c.name === name)!.id;
    await reviewTool(page.request, connectorId, "hello", "read");
    const botId = await createBotOnModel(page.request, unique("Kommandoboten"), await addToolModel(page.request, openai.baseUrl));
    await setAccess(page.request, botId, connectorId, "read");
    await page.goto(`/bot/${botId}`);
    await send(page, "anropa hello {}");
    await expect(lastBotMessage(page)).toContainText(GREETING, { timeout: 20_000 });

    const api = [
      await (await page.request.get("/api/admin/connectors")).text(),
      await (await page.request.get("/api/admin/events?limit=200")).text(),
    ].join("\n");
    expect(api).not.toContain(GREETING);
  } finally {
    await openai.close();
  }
});
