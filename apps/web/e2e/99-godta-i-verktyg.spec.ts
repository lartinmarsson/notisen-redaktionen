import { expect, test } from "@playwright/test";
import { addToolModel, adminConnector, connectorGroup, connectorName, createBotOnModel, openConnectorsAdmin } from "./connector-helpers";
import { startFakeMcp } from "./fake-mcp";
import { startFakeOpenAI } from "./fake-openai";
import { openBotSettings, openToolSection, signIn } from "./helpers";

/** An admin approves an app's tools right in the bot's Verktyg tab, where they say they always ask. */
test("Godta appens märkning in the bot's tools: the notes and the box go away", async ({ page }) => {
  test.setTimeout(120_000);
  const openai = await startFakeOpenAI();
  const mcp = await startFakeMcp();
  try {
    await signIn(page, "Martin");
    const name = connectorName("Godta");
    const settings = await openConnectorsAdmin(page);
    await settings.getByTestId("add-connector").click();
    const form = settings.getByTestId("connector-form");
    await form.getByLabel("Namn", { exact: true }).fill(name);
    await form.getByLabel("Serverns adress (MCP)").fill(mcp.mcpUrl);
    await form.getByRole("button", { name: "Lägg till koppling" }).click();
    await expect(adminConnector(page, name).getByTestId("unreviewed-count")).toHaveText("3");
    await page.keyboard.press("Escape");

    const modelId = await addToolModel(page.request, openai.baseUrl);
    const botId = await createBotOnModel(page.request, `Godtaboten ${Date.now().toString(36)}`, modelId);
    await page.goto(`/bot/${botId}`);
    const panel = await openBotSettings(page, "Verktyg och appar");
    const group = connectorGroup(panel, name);
    await openToolSection(group);
    // Off: nothing to approve here yet.
    await expect(group.getByTestId("app-accept-labels")).toHaveCount(0);
    await group.getByTestId("connector-access").selectOption({ label: "Läsa och skriva utan att fråga" });
    await expect(group.getByTestId("tool-item")).toHaveCount(3);
    await expect(group.getByTestId("unreviewed-note")).toHaveCount(3);

    const box = group.getByTestId("app-accept-labels");
    await expect(box).toContainText("3 funktioner i appen är inte godkända än");
    await page.screenshot({ path: `${process.env.SHOTS_DIR ?? "."}/godta-i-verktyg.png`, animations: "disabled" });
    await box.getByTestId("accept-labels-open").click();
    await expect(box.getByTestId("accept-labels-preview")).not.toContainText("Räknar");
    await box.getByTestId("accept-labels-confirm").click();

    await expect(group.getByTestId("unreviewed-note")).toHaveCount(0, { timeout: 20_000 });
    await expect(group.getByTestId("app-accept-labels")).toHaveCount(0);
    await expect(group.getByTestId("tool-item")).toHaveCount(3);
  } finally {
    await mcp.stop();
    await openai.close();
  }
});
