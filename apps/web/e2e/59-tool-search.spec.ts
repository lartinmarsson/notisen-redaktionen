import { expect, type Locator, test } from "@playwright/test";
import { addConnector, addToolModel, connectNoAuth, createBotOnModel, connectorName, reviewTool, setAccess } from "./connector-helpers";
import { apiBot } from "./collab-helpers";
import { startFakeMcp } from "./fake-mcp";
import { startFakeOpenAI } from "./fake-openai";
import { closeRunInfo, lastBotMessage, openBotSettings, openRunInfo, send, signIn, unique } from "./helpers";

/**
 * Milestone 7 step B: connector tools loaded on demand. A fake MCP server with many tools puts the bot
 * over the hub's threshold, so Automatiskt means search: the setting, the summary row, the compact
 * search_tools line in the thread, the run's "verktyg via sökning", the refusal of a tool that was not
 * searched for, and switching to Alla verktyg.
 */

test.setTimeout(120_000);

const summary = (panel: Locator) => panel.getByTestId("group-tools-summary");

test("tool search: Automatiskt searches with many tools; the search, the found tool and the refusal in the thread; Alla verktyg", async ({ page }) => {
  const openai = await startFakeOpenAI();
  const mcp = await startFakeMcp({ extraTools: 30 });
  try {
    await signIn(page, "Martin");
    const name = connectorName("Rapportappen");
    const { id, slug } = await addConnector(page.request, { name, url: mcp.mcpUrl });
    await connectNoAuth(page.request, id);
    await reviewTool(page.request, id, "verktyg_07", "read");
    await reviewTool(page.request, id, "verktyg_08", "read");
    const botId = await createBotOnModel(page.request, unique("Sökboten"), await addToolModel(page.request, openai.baseUrl));
    await setAccess(page.request, botId, id, "read_write");
    await page.goto(`/bot/${botId}`);

    // The setting: Automatiskt, and right now that means search.
    const panel = await openBotSettings(page, "Verktyg och appar");
    await expect(summary(panel)).toContainText("Verktyg laddas vid behov (sökning)");
    const loading = panel.getByTestId("tool-loading");
    await expect(loading.getByRole("radio", { name: "Automatiskt" })).toHaveAttribute("aria-checked", "true");
    await expect(loading.getByTestId("tool-loading-now")).toHaveAttribute("data-effective", "search");
    await expect(loading.getByTestId("tool-loading-now")).toContainText(/^Just nu: vid behov – \d+ verktyg från kopplingar\. Vid behov när boten har fler än 25\.$/);
    await expect(loading).toContainText("Godkännanden gäller som vanligt.");
    // On top of the tab, above the tool lists.
    const above = (await loading.boundingBox())!.y < (await panel.getByTestId("builtin-tools").boundingBox())!.y;
    expect(above).toBe(true);

    // The bot searches, then calls what it found.
    await send(page, `anropa search_tools {"query":"verktyg_07 rapport nummer 7"} sedan anropa ${slug}__verktyg_07 {}`);
    await expect(lastBotMessage(page)).toContainText("Rapport 7", { timeout: 20_000 });
    const search = page.locator('[data-testid="tool-row"][data-tool="search_tools"]').last();
    await expect(search.getByTestId("tool-search-row")).toHaveText(/Sökte bland verktygen: ”verktyg_07 rapport nummer 7”/);
    // The hits (ToolCall.search): a count on the line, the names when opened.
    await expect(search.getByTestId("tool-search-count")).toHaveText(/^ · (1 träff|\d+ träffar)$/);
    await search.getByTestId("tool-search-row").click();
    await expect(search.getByTestId("tool-search-detail")).toContainText("med samma regler och godkännanden");
    const hit = search.getByTestId("tool-search-hit").filter({ hasText: "verktyg_07" });
    await expect(hit).toHaveAttribute("data-reviewed", "true");
    await expect(hit).not.toContainText("ej granskat");
    await expect(page.locator(`[data-testid="tool-row"][data-tool="${slug}__verktyg_07"][data-outcome="ok"]`).last()).toBeVisible();
    await expect(lastBotMessage(page)).toHaveAttribute("data-run-id", /.+/);
    const info = await openRunInfo(page, lastBotMessage(page));
    await expect(info.getByTestId("run-info-tool-search")).toHaveText(" · verktyg via sökning");
    await expect(info.getByTestId("run-tool-loading")).toContainText("Laddades vid behov (sökning)");
    // The log: the search and the call it found, in order.
    await expect(info.locator('[data-testid="run-log-row"][data-kind="tool"]').first()).toContainText("Klar");
    await closeRunInfo(page);

    // A tool not searched for in this task is refused, in plain Swedish.
    await send(page, `anropa ${slug}__verktyg_08 {}`);
    const refused = page.locator(`[data-testid="tool-row"][data-tool="${slug}__verktyg_08"]`).last();
    await expect(refused).toHaveAttribute("data-error-code", "tool_not_loaded", { timeout: 20_000 });
    await expect(refused.getByTestId("tool-row-error")).toHaveText("Verktyget var inte framsökt i det här uppdraget.");

    // Alla verktyg: every tool in every call; the summary goes back to the counts.
    await loading.getByRole("radio", { name: "Alla verktyg" }).click();
    await expect(loading.getByRole("radio", { name: "Alla verktyg" })).toHaveAttribute("aria-checked", "true");
    await expect(loading.getByTestId("tool-loading-now")).toHaveAttribute("data-effective", "all");
    await expect(loading.getByTestId("tool-loading-now")).toContainText(/^Alla \d+ verktyg från kopplingarna skickas med i varje fråga\.$/);
    await expect(summary(panel)).not.toContainText("sökning");
    await send(page, `anropa ${slug}__verktyg_08 {}`);
    await expect(lastBotMessage(page)).toContainText("Rapport 8", { timeout: 20_000 });
    await expect(lastBotMessage(page)).toHaveAttribute("data-run-id", /.+/);
    await expect((await openRunInfo(page, lastBotMessage(page))).getByTestId("run-info-tool-search")).toHaveCount(0);
    await closeRunInfo(page);

    // Vid behov (sökning) is kept, and survives a reload.
    await loading.getByRole("radio", { name: "Vid behov (sökning)" }).click();
    await expect(loading.getByTestId("tool-loading-now")).toHaveText("Boten söker fram de verktyg den behöver i varje uppdrag.");
    await page.reload();
    const again = await openBotSettings(page, "Verktyg och appar");
    await expect(again.getByTestId("tool-loading").getByRole("radio", { name: "Vid behov (sökning)" })).toHaveAttribute("aria-checked", "true");
    await expect(summary(again)).toContainText("Verktyg laddas vid behov (sökning)");
  } finally {
    await mcp.stop();
    await openai.close();
  }
});

test("tool search: a bot with few connector tools loads them all under Automatiskt", async ({ page }) => {
  const mcp = await startFakeMcp();
  try {
    await signIn(page, "Martin");
    const name = connectorName("Litenappen");
    const { id } = await addConnector(page.request, { name, url: mcp.mcpUrl });
    await connectNoAuth(page.request, id);
    const { id: botId } = await apiBot(page.request, "Fåverktygsboten");
    await setAccess(page.request, botId, id, "read_write");
    await page.goto(`/bot/${botId}`);
    const panel = await openBotSettings(page, "Verktyg och appar");
    await expect(summary(panel)).toContainText("inbyggda");
    await expect(panel.getByTestId("tool-loading-now")).toHaveAttribute("data-effective", "all");
    await expect(panel.getByTestId("tool-loading-now")).toContainText(/^Just nu: alla verktyg – \d+ verktyg från kopplingar\./);
  } finally {
    await mcp.stop();
  }
});
