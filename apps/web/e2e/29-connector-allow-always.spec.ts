import { expect, test } from "@playwright/test";
import { addConnector, addToolModel, connectNoAuth, connectorGroup, connectorName, createBotOnModel, setAccess } from "./connector-helpers";
import { startFakeMcp } from "./fake-mcp";
import { startFakeOpenAI } from "./fake-openai";
import { explainFailure, recordTraffic } from "./diagnose";
import { lastBotMessage, openBotSettings, send, signIn, unique } from "./helpers";

const CALL = (to: string) => `anropa send_message {"to":"${to}","message":{"subject":"Hej","body":"Text","tags":[]},"priority":1}`;

/** Tillåt alltid on a connector tool: the rule is stored and the next call runs without a card. */
type ToolsBody = { connectors?: { tools: { name: string; rule: string }[] }[] };
const ruleOf = (body: unknown, tool: string) =>
  ((body as ToolsBody).connectors ?? []).flatMap((c) => c.tools).find((t) => t.name === tool)?.rule ?? "(missing)";

test("Tillåt alltid on a connector tool stores the rule; the next call runs without a card", async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  const openai = await startFakeOpenAI();
  const mcp = await startFakeMcp();
  try {
    await signIn(page, "Martin");
    const name = connectorName("Alltidappen");
    const { id, slug } = await addConnector(page.request, { name, url: mcp.mcpUrl });
    await connectNoAuth(page.request, id);
    const botId = await createBotOnModel(page.request, unique("Alltidboten"), await addToolModel(page.request, openai.baseUrl));
    await setAccess(page.request, botId, id, "read_write");
    const toolName = `${slug}__send_message`;
    const traffic = recordTraffic(
      page,
      /\/api\/bots\/[^/]+\/tools|\/api\/approvals\//,
      (path, body) => (path.endsWith("/tools") ? `rule=${ruleOf(body, toolName)}` : ""),
      (e) =>
        e.type === "approval.resolved" || e.type === "approval.created"
          ? `status=${(e.approval as { status: string }).status}`
          : e.type === "connector.changed" || e.type === "hello"
            ? ""
            : null,
    );
    await page.goto(`/bot/${botId}`);

    await send(page, CALL("forsta@example.com"));
    const card = page.getByTestId("approval-card").last();
    await expect(card).toHaveAttribute("data-status", "pending", { timeout: 20_000 });
    await card.getByRole("button", { name: "Tillåt alltid" }).click();
    await expect(card).toHaveAttribute("data-status", "allowed_always");
    await expect(lastBotMessage(page)).toContainText("Skickat till forsta@example.com", { timeout: 20_000 });

    // The rule shows on the tool in the Verktyg tab.
    const panel = await openBotSettings(page, "Verktyg och appar");
    const tool = connectorGroup(panel, name).locator(`[data-testid="tool-item"][data-tool="${slug}__send_message"]`);
    await explainFailure(
      testInfo,
      traffic,
      async () => `rule=${ruleOf(await (await page.request.get(`/api/bots/${botId}/tools`)).json(), toolName)}`,
      () => expect(tool.getByTestId("tool-rule")).toHaveValue("allow"),
    );
    await expect(tool).not.toContainText("standard");

    // The next call runs straight away.
    const cards = await page.getByTestId("approval-card").count();
    await send(page, CALL("andra@example.com"));
    await expect(lastBotMessage(page)).toContainText("Skickat till andra@example.com", { timeout: 20_000 });
    await expect(page.getByTestId("approval-card")).toHaveCount(cards);
    await expect(page.locator(`[data-testid="tool-row"][data-tool="${slug}__send_message"][data-outcome="ok"]`)).toHaveCount(1);
    expect(mcp.calls.filter((c) => c.tool === "send_message").map((c) => c.args.to)).toEqual(["forsta@example.com", "andra@example.com"]);
  } finally {
    await mcp.stop();
    await openai.close();
  }
});
