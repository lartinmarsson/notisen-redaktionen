import { expect, test } from "@playwright/test";
import {
  addConnector,
  addToolModel,
  adminConnector,
  connectNoAuth,
  connectorCard,
  connectorName,
  createBotOnModel,
  openConnectorsAdmin,
  reviewTool,
  setAccess,
} from "./connector-helpers";
import { startFakeMcp } from "./fake-mcp";
import { startFakeOpenAI } from "./fake-openai";
import { send, signIn, unique } from "./helpers";

/** An admin turns a connector off: Avstängd av admin appears live, and a call gets the right error code. */
test("admin turns a connector off: live status on Koppla appar, and the bot's call is refused with connector_disabled", async ({ page }) => {
  test.setTimeout(120_000);
  const openai = await startFakeOpenAI();
  const mcp = await startFakeMcp();
  try {
    await signIn(page, "Martin");
    const name = connectorName("Avstängbar");
    const { id, slug } = await addConnector(page.request, { name, url: mcp.mcpUrl });
    await connectNoAuth(page.request, id);
    await reviewTool(page.request, id, "list_notes", "read");
    const botId = await createBotOnModel(page.request, unique("Avstängda boten"), await addToolModel(page.request, openai.baseUrl));
    await setAccess(page.request, botId, id, "read_write");

    const other = await page.context().newPage();
    await other.goto("/kopplingar");
    const card = connectorCard(other, name);
    await expect(card.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");

    await page.goto(`/bot/${botId}`);
    const settings = await openConnectorsAdmin(page);
    await adminConnector(page, name).getByRole("switch", { name: `${name} påslagen` }).click();
    await expect(adminConnector(page, name)).toContainText("Avstängd");
    await expect(settings).toBeVisible();
    await page.keyboard.press("Escape");

    // The other tab updates without a reload.
    await expect(card.getByTestId("connection-status")).toHaveAttribute("data-status", "disabled");
    await expect(card).toContainText("En admin har stängt av den här kopplingen.");
    await expect(card.getByTestId("connect")).toHaveCount(0);
    await other.close();

    // A model that still calls the tool by its full name gets a refusal with the right code.
    await send(page, `anropa ${slug}__list_notes {}`);
    const row = page.locator(`[data-testid="tool-row"][data-tool="${slug}__list_notes"]`).last();
    await expect(row).toHaveAttribute("data-error-code", "connector_disabled", { timeout: 20_000 });
    await expect(row.getByTestId("tool-row-action")).toContainText(`En admin har stängt av ${name}.`);
    expect(mcp.calls.filter((c) => c.tool === "list_notes")).toHaveLength(0);
  } finally {
    await mcp.stop();
    await openai.close();
  }
});
