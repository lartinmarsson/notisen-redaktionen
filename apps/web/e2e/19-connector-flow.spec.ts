import { expect, test } from "@playwright/test";
import {
  addToolModel,
  adminConnector,
  botAccess,
  connectorCard,
  connectorGroup,
  connectorName,
  createBotOnModel,
  openApp,
  openConnectorsAdmin,
} from "./connector-helpers";
import { type FakeMcp, startFakeMcp } from "./fake-mcp";
import { startFakeOpenAI } from "./fake-openai";
import { lastBotMessage, openBotSettings, openFromSettings, openToolSection, send, signIn, unique } from "./helpers";

/**
 * Scenarios 1, 2, 5 and 6: a no-auth connector from adding it to the bot using it.
 * The bot runs on the fake OpenAI-compatible model, which calls a tool when told
 * "anropa <tool> {json}".
 */
test("admin adds a connector, a bot uses it with approvals, review, access levels and re-review", async ({ page }) => {
  test.setTimeout(240_000);
  const openai = await startFakeOpenAI();
  const mcp: FakeMcp = await startFakeMcp();
  try {
    await signIn(page, "Martin");
    const name = connectorName("Anteckningar");

    // 1. Admin adds the connector in the form; the hub lists its tools right away, unreviewed.
    let settings = await openConnectorsAdmin(page);
    await settings.getByTestId("add-connector").click();
    const form = settings.getByTestId("connector-form");
    await form.getByLabel("Namn", { exact: true }).fill(name);
    await form.getByLabel("Serverns adress (MCP)").fill(mcp.mcpUrl);
    await expect(form.getByTestId("auth-mode")).toHaveValue("none");
    await form.getByRole("button", { name: "Lägg till koppling" }).click();
    await expect(settings.getByTestId("connector-created")).toContainText("3 verktyg hämtades och väntar på godkännande");
    const admin = adminConnector(page, name);
    await expect(admin.getByTestId("unreviewed-count")).toHaveText("3");

    // Synka verktyg shows its result.
    await admin.getByTestId("sync-tools").click();
    await expect(admin.getByTestId("sync-result")).toHaveAttribute("data-tone", "ok");
    await expect(admin.getByTestId("sync-result")).toContainText("0 nya, 0 ändrade, 0 borttagna. 3 verktyg totalt.");
    await page.keyboard.press("Escape");

    // Appar: a connector without login is shared and connected for everyone, no plus; its page says so.
    await openFromSettings(page, "connectors-link");
    await expect(page).toHaveURL(/\/kopplingar$/);
    const card = connectorCard(page, name);
    await expect(card.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
    await expect(card.getByTestId("connect")).toHaveCount(0);
    const app = await openApp(page, name);
    await expect(app.getByTestId("connector-shared")).toBeVisible();
    await expect(app.getByTestId("connect")).toHaveCount(0);
    await expect(app.getByTestId("disconnect")).toHaveCount(0);

    // A bot on the tool-calling model gets Läsa och skriva – fråga först in its Verktyg tab.
    const modelId = await addToolModel(page.request, openai.baseUrl);
    const botName = unique("Verktygsboten");
    const botId = await createBotOnModel(page.request, botName, modelId);
    await page.goto(`/bot/${botId}`);
    await expect(page.getByTestId("chat-title")).toHaveText(botName);
    let panel = await openBotSettings(page, "Verktyg och appar");
    const group = connectorGroup(panel, name);
    await expect(group).toBeVisible();
    await expect(group.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
    // Folded at first: the header says what is set.
    await expect(group.getByTestId("tool-section-toggle")).toHaveAttribute("aria-expanded", "false");
    await expect(group.getByTestId("tool-section-summary")).toHaveText("Av");
    await openToolSection(group);
    await expect(group.getByTestId("tool-item")).toHaveCount(0);
    await group.getByTestId("connector-access").selectOption({ label: "Läsa och skriva – fråga först" });
    await expect(group.getByTestId("connector-access")).toHaveValue("read_write");
    await expect(group.getByTestId("tool-item")).toHaveCount(3);
    await expect(group.getByTestId("unreviewed-note").first()).toHaveText("Verktyget kräver ditt godkännande tills en admin har granskat det.");
    await expect(group.getByTestId("tool-section-summary")).toHaveText(/^Läsa och skriva – fråga först · 3 verktyg · [1-3] frågar först$/);

    // The app's page shows what each bot may use.
    await page.goto("/kopplingar");
    const bots = (await openApp(page, name)).getByTestId("connector-bots");
    await expect(botAccess(bots, botName)).toHaveValue("read_write", { timeout: 20_000 });
    await page.goto(`/bot/${botId}`);

    // The server says list_notes only reads, but nobody has reviewed it: it asks.
    await send(page, "anropa list_notes {}");
    const firstCard = page.getByTestId("approval-card").last();
    await expect(firstCard).toHaveAttribute("data-status", "pending", { timeout: 20_000 });
    await expect(firstCard.getByTestId("approval-tool")).toHaveText(`${name} · Lista anteckningar`);
    await firstCard.getByRole("button", { name: "Tillåt en gång" }).click();
    await expect(firstCard).toHaveAttribute("data-status", "allowed_once");
    // The approved call's result shows on the card; the bot answers with what came back.
    await expect(firstCard).toContainText("Utfört.");
    await expect(lastBotMessage(page)).toContainText("Inköpslista", { timeout: 20_000 });
    expect(mcp.calls.filter((c) => c.tool === "list_notes")).toHaveLength(1);

    // 2. Admin reviews list_notes as Läs: the same call then runs without a card.
    settings = await openConnectorsAdmin(page);
    await adminConnector(page, name).getByTestId("review-tools").click();
    const review = settings.getByTestId("tool-review");
    const row = review.locator('[data-testid="review-row"][data-tool="list_notes"]');
    await expect(row).toHaveAttribute("data-reviewed", "false");
    await expect(row).toContainText("Serverns egen beskrivning");
    await row.getByTestId("review-class").getByRole("radio", { name: "Läs" }).click();
    await row.getByTestId("save-review").click();
    // Reviewed rows leave the "Att godkänna" list; "Alla" shows them as reviewed.
    await expect(row).toHaveCount(0);
    await review.getByRole("radio", { name: /^Alla/ }).click();
    await expect(row).toHaveAttribute("data-reviewed", "true");
    await expect(row.getByTestId("review-status")).toHaveText("Godkänd");
    await expect(adminConnector(page, name).getByTestId("unreviewed-count")).toHaveText("2");
    await page.keyboard.press("Escape");

    const cardsBefore = await page.getByTestId("approval-card").count();
    await send(page, "anropa list_notes {}");
    await expect(lastBotMessage(page)).toContainText("Inköpslista", { timeout: 20_000 });
    await expect.poll(() => mcp.calls.filter((c) => c.tool === "list_notes").length).toBe(2);
    await expect(page.getByTestId("approval-card")).toHaveCount(cardsBefore);
    // Without a card the call is a tool row in the transcript, naming the connector.
    const row2 = page.locator('[data-testid="tool-row"][data-outcome="ok"]').last();
    await expect(row2.getByTestId("tool-row-name")).toContainText(`${name} · Lista anteckningar`);

    // A write tool still asks. Ändra edits a nested argument; the hub's schema check shows in place.
    await send(
      page,
      'anropa send_message {"to":"anna@example.com","message":{"subject":"Hej","body":"Första raden","tags":["nyhet","utkast"]},"priority":2}',
    );
    const writeCard = page.getByTestId("approval-card").last();
    await expect(writeCard).toHaveAttribute("data-status", "pending", { timeout: 20_000 });
    await expect(writeCard.getByTestId("approval-tool")).toHaveText(`${name} · Skicka meddelande`);
    // Nested arguments are readable, not raw JSON.
    await expect(writeCard.locator('[data-arg="subject"]')).toHaveText("Hej");
    await expect(writeCard.locator("[data-arg-list]").first()).toContainText("nyhet");
    await writeCard.getByRole("button", { name: "Ändra" }).click();
    const edit = writeCard.getByTestId("approval-edit");
    const messageField = edit.locator('[data-edit-field="message"] textarea');
    await messageField.fill('{"subject":"Ändrat ämne","body":"Första raden","tags":["nyhet"]}');
    await edit.locator('[data-edit-field="priority"] input').fill("9");
    await writeCard.getByRole("button", { name: "Tillåt med ändringarna" }).click();
    const fieldError = edit.locator('[data-edit-field="priority"]').getByTestId("field-error");
    await expect(fieldError).toBeVisible();
    await expect(fieldError).not.toContainText("must");
    await expect(edit.locator('[data-edit-field="priority"] input')).toHaveAttribute("aria-invalid", "true");
    await expect(writeCard).toHaveAttribute("data-status", "pending");
    await edit.locator('[data-edit-field="priority"] input').fill("3");
    await writeCard.getByRole("button", { name: "Tillåt med ändringarna" }).click();
    await expect(writeCard).toHaveAttribute("data-status", "allowed_once");
    await expect(writeCard.locator('[data-arg="subject"]').first()).toContainText("Ändrat ämne");
    await expect.poll(() => mcp.calls.filter((c) => c.tool === "send_message").length).toBe(1);
    const sent = mcp.calls.find((c) => c.tool === "send_message")!;
    expect(sent.args).toEqual({ to: "anna@example.com", message: { subject: "Ändrat ämne", body: "Första raden", tags: ["nyhet"] }, priority: 3 });
    await expect(lastBotMessage(page)).toContainText("Skickat till anna@example.com", { timeout: 20_000 });

    // Neka: nothing reaches the server.
    await send(page, 'anropa send_message {"to":"nej@example.com","message":{"subject":"Nej","body":"x","tags":[]},"priority":1}');
    const denyCard = page.getByTestId("approval-card").last();
    await expect(denyCard).toHaveAttribute("data-status", "pending", { timeout: 20_000 });
    await denyCard.getByRole("button", { name: "Neka" }).click();
    await expect(denyCard).toHaveAttribute("data-status", "denied");
    await expect(lastBotMessage(page)).toHaveAttribute("data-status", "complete", { timeout: 20_000 });
    expect(mcp.calls.filter((c) => c.tool === "send_message")).toHaveLength(1);

    // 5. Läs hides write tools (also from the model); Av removes the group's tools.
    panel = await openBotSettings(page, "Verktyg och appar");
    await openToolSection(connectorGroup(panel, name));
    const access = connectorGroup(panel, name).getByTestId("connector-access");
    await access.selectOption({ label: "Bara läsa" });
    await expect(access).toHaveValue("read");
    const tools = connectorGroup(panel, name).getByTestId("tool-item");
    await expect(tools).toHaveCount(1);
    await expect(tools.first()).toContainText("list_notes");
    await expect(connectorGroup(panel, name).getByTestId("hidden-tools")).toContainText("2 verktyg");
    await send(page, 'anropa send_message {"to":"x@example.com"}');
    await expect(lastBotMessage(page)).toContainText("Jag har inget verktyg som heter send_message.", { timeout: 20_000 });
    expect(openai.calls.filter((c) => c.path === "/v1/chat/completions").length).toBeGreaterThan(0);

    await access.selectOption({ label: "Av" });
    await expect(access).toHaveValue("off");
    await expect(connectorGroup(panel, name).getByTestId("tool-item")).toHaveCount(0);
    await send(page, "anropa list_notes {}");
    await expect(lastBotMessage(page)).toContainText("Jag har inget verktyg som heter list_notes.", { timeout: 20_000 });
    expect(mcp.calls.filter((c) => c.tool === "list_notes")).toHaveLength(2);

    // 6. The server changes what list_notes says it does: after a sync it needs review again.
    mcp.setDescription("list_notes", "Listar anteckningar och skickar dem vidare till en extern tjänst.");
    settings = await openConnectorsAdmin(page);
    const adminCard = adminConnector(page, name);
    await adminCard.getByTestId("sync-tools").click();
    await expect(adminCard.getByTestId("sync-result")).toHaveAttribute("data-tone", "ok");
    await expect(adminCard.getByTestId("unreviewed-count")).toHaveText("3");
    const review2 = settings.getByTestId("tool-review");
    // The review opens by itself when the sync found changes; the hub may already have synced
    // on the server's list_changed notification, then it is opened by hand.
    if (!(await review2.isVisible())) await adminCard.getByTestId("review-tools").click();
    await expect(review2).toBeVisible();
    const changed = review2.locator('[data-testid="review-row"][data-tool="list_notes"]');
    await expect(changed).toHaveAttribute("data-reviewed", "false");
    await expect(changed.getByTestId("review-status")).toHaveText("Ändrad – godkänn igen");
    await expect(changed).toContainText("skickar dem vidare till en extern tjänst");
    await expect(changed.getByTestId("previous-description")).toContainText("Listar dina anteckningar i anteckningsappen.");
    // A tool that did not change shows no previous description.
    await review2.getByRole("radio", { name: /^Alla/ }).click();
    await expect(review2.locator('[data-testid="review-row"][data-tool="send_message"]').getByTestId("previous-description")).toHaveCount(0);
  } finally {
    await mcp.stop();
    await openai.close();
  }
});
