import { expect, test } from "@playwright/test";
import {
  addConnector,
  addToolModel,
  connectorCard,
  connectorName,
  createBotOnModel,
  reviewTool,
  setAccess,
} from "./connector-helpers";
import { startFakeMcp } from "./fake-mcp";
import { startFakeOpenAI } from "./fake-openai";
import { lastBotMessage, send, signIn, unique } from "./helpers";

const KEY = "nyckel-martin-4f8a2c91";

/** Scenario 4: a connector where each person enters their own key; the key is never shown again. */
test("own key: write-only field, refused key explained, the key never appears again anywhere", async ({ page }) => {
  test.setTimeout(180_000);
  const openai = await startFakeOpenAI();
  const mcp = await startFakeMcp({ auth: "keys", keys: { [KEY]: "martin" } });
  try {
    await signIn(page, "Martin");
    const name = connectorName("Nyckeltjänsten");
    const { id: connectorId } = await addConnector(page.request, {
      name,
      url: mcp.mcpUrl,
      auth: { mode: "user_secret", secretLabel: "Din API-nyckel hos Nyckeltjänsten" },
    });

    await page.goto("/kopplingar");
    const card = connectorCard(page, name);
    await expect(card).toContainText("Egen nyckel");
    await card.getByTestId("connect").click();
    const field = card.getByLabel("Din API-nyckel hos Nyckeltjänsten");
    await expect(field).toHaveAttribute("type", "password");

    // A key the server refuses: explained in Swedish, not connected.
    await field.fill("fel-nyckel");
    await card.getByRole("button", { name: "Spara och koppla" }).click();
    await expect(card.getByRole("alert")).toBeVisible();
    await expect(card.getByTestId("connection-status")).toHaveAttribute("data-status", "not_connected");

    await field.fill(KEY);
    await card.getByRole("button", { name: "Spara och koppla" }).click();
    await expect(card.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
    await expect(card.getByLabel("Din API-nyckel hos Nyckeltjänsten")).toHaveCount(0);

    // Koppla om asks for a new key in an empty field; the old one is not filled in.
    await card.getByTestId("reconnect").click();
    await expect(card.getByLabel("Din API-nyckel hos Nyckeltjänsten")).toHaveValue("");
    await card.getByRole("button", { name: "Avbryt" }).click();

    // The bot uses the key (the server sees Martin's account) without it showing anywhere.
    await reviewTool(page.request, connectorId, "list_notes", "read");
    const modelId = await addToolModel(page.request, openai.baseUrl);
    const botId = await createBotOnModel(page.request, unique("Nyckelboten"), modelId);
    await setAccess(page.request, botId, connectorId, "read");
    await page.goto(`/bot/${botId}`);
    await send(page, "anropa list_notes {}");
    await expect(lastBotMessage(page)).toContainText("Anteckningar för martin", { timeout: 20_000 });

    const places = [
      await page.content(),
      await (await page.request.get("/api/connectors")).text(),
      await (await page.request.get("/api/admin/connectors")).text(),
      await (await page.request.get(`/api/bots/${botId}/tools`)).text(),
      await (await page.request.get("/api/admin/events?limit=200")).text(),
      await (await page.request.get(`/api/bots/${botId}/messages`)).text(),
    ];
    await page.goto("/kopplingar");
    places.push(await page.content());
    for (const p of places) expect(p).not.toContain(KEY);
  } finally {
    await mcp.stop();
    await openai.close();
  }
});
