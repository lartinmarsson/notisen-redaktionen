import { expect, test } from "@playwright/test";
import { addConnector, connectNoAuth, connectorName, setAccess } from "./connector-helpers";
import { startFakeMcp } from "./fake-mcp";
import { createBot, lastBotMessage, send, signIn, unique } from "./helpers";

/** The hub's demo model ("använd <verktyg> {json}") calls a connector tool too. */
test("demo model: använd <tool> asks for an unreviewed connector tool and runs it once allowed", async ({ page }) => {
  const mcp = await startFakeMcp();
  try {
    await signIn(page, "Martin");
    const name = connectorName("Demoappen");
    const { id: connectorId } = await addConnector(page.request, { name, url: mcp.mcpUrl });
    await connectNoAuth(page.request, connectorId);
    await createBot(page, unique("Demoboten"));
    const botId = page.url().split("/").pop()!;
    await setAccess(page.request, botId, connectorId, "read_write");

    await send(page, "använd list_notes {}");
    const card = page.getByTestId("approval-card").last();
    await expect(card).toHaveAttribute("data-status", "pending", { timeout: 20_000 });
    await expect(card.getByTestId("approval-tool")).toHaveText(`${name} · Lista anteckningar`);
    await card.getByRole("button", { name: "Tillåt en gång" }).click();
    await expect(card).toHaveAttribute("data-status", "allowed_once");
    await expect(card).toContainText("Utfört.");
    await expect(lastBotMessage(page)).toHaveAttribute("data-status", "complete", { timeout: 20_000 });
    expect(mcp.calls.filter((c) => c.tool === "list_notes")).toHaveLength(1);
  } finally {
    await mcp.stop();
  }
});
