import { expect, test } from "@playwright/test";
import {
  addConnector,
  addToolModel,
  adminConnector,
  connectWithKey,
  connectorCard,
  connectorName,
  createBotOnModel,
  openConnectorsAdmin,
  setAccess,
} from "./connector-helpers";
import { startFakeMcp } from "./fake-mcp";
import { startFakeOpenAI } from "./fake-openai";
import { newSignedInPage, signIn, unique } from "./helpers";

/** Changing the address: the warning counts who is affected, and afterwards everyone is disconnected. */
test("edit a connector: the warning names how many are affected; a new address disconnects everyone", async ({ page, browser }) => {
  test.setTimeout(120_000);
  const openai = await startFakeOpenAI();
  // Per-person connections only exist for personal keys (none/shared_secret are shared by all).
  const keys = { "nyckel-martin": "martin", "nyckel-fredrik": "fredrik" };
  const first = await startFakeMcp({ auth: "keys", keys });
  const second = await startFakeMcp({ auth: "keys", keys });
  try {
    await signIn(page, "Martin");
    const name = connectorName("Flyttbar");
    const { id } = await addConnector(page.request, { name, url: first.mcpUrl, auth: { mode: "user_secret" } });
    await connectWithKey(page.request, id, "nyckel-martin");
    const botName = unique("Flyttboten");
    const botId = await createBotOnModel(page.request, botName, await addToolModel(page.request, openai.baseUrl));
    await setAccess(page.request, botId, id, "read_write");
    const fredrik = await newSignedInPage(browser, "Fredrik");
    await connectWithKey(fredrik.page.request, id, "nyckel-fredrik");

    const settings = await openConnectorsAdmin(page);
    const card = adminConnector(page, name);
    await card.getByRole("button", { name: "Ändra" }).click();
    const form = card.getByTestId("connector-form");
    await expect(form.getByTestId("reset-warning")).toHaveCount(0);
    // Renaming alone is harmless: no warning.
    await form.getByLabel("Beskrivning").fill("Flyttad till en ny server.");
    await expect(form.getByTestId("reset-warning")).toHaveCount(0);
    await form.getByLabel("Serverns adress (MCP)").fill(second.mcpUrl);
    const warning = form.getByTestId("reset-warning");
    await expect(warning).toBeVisible();
    await expect(warning.getByTestId("connector-usage")).toContainText("2 personer har kopplat sitt konto och 1 bot har åtkomst.");
    await expect(warning.getByTestId("connector-usage")).toContainText(`${botName} (Martin)`);
    await form.getByRole("button", { name: "Spara" }).click();
    await expect(card.getByTestId("connector-form")).toHaveCount(0);
    await expect(card).toContainText(second.mcpUrl);
    await expect(settings).toBeVisible();
    await page.keyboard.press("Escape");

    // Both people are disconnected.
    await page.goto("/kopplingar");
    await expect(connectorCard(page, name).getByTestId("connection-status")).toHaveAttribute("data-status", "not_connected");
    await fredrik.page.goto("/kopplingar");
    await expect(connectorCard(fredrik.page, name).getByTestId("connection-status")).toHaveAttribute("data-status", "not_connected");
    await fredrik.context.close();
  } finally {
    await first.stop();
    await second.stop();
    await openai.close();
  }
});

/** Deleting: the confirmation says how many people and bots lose it. */
test("delete a connector: the confirmation counts who is affected, then it is gone for everyone", async ({ page }) => {
  const mcp = await startFakeMcp({ auth: "keys", keys: { "nyckel-martin": "martin" } });
  try {
    await signIn(page, "Martin");
    const name = connectorName("Borttagen");
    const { id } = await addConnector(page.request, { name, url: mcp.mcpUrl, auth: { mode: "user_secret" } });
    await connectWithKey(page.request, id, "nyckel-martin");
    await openConnectorsAdmin(page);
    const card = adminConnector(page, name);
    await card.getByRole("button", { name: "Ta bort", exact: true }).click();
    await expect(card.getByTestId("connector-usage")).toContainText("1 person har kopplat sitt konto och 0 bots har åtkomst.");
    await card.getByTestId("confirm-delete-connector").click();
    await expect(card).toHaveCount(0);
    await page.keyboard.press("Escape");
    await page.goto("/kopplingar");
    await expect(connectorCard(page, name)).toHaveCount(0);
  } finally {
    await mcp.stop();
  }
});

/** The key's prefix: Standard (the hub's default), Inget prefix (the key alone) or an own text. */
test("prefix choice: Inget prefix sends the key alone; the choice is kept when the form is opened again", async ({ page }) => {
  // This server wants the key with nothing before it.
  const mcp = await startFakeMcp({ auth: "keys", keys: { "rå-nyckel": "martin" }, keyPrefix: "" });
  try {
    await signIn(page, "Martin");
    const name = connectorName("Prefixet");
    const { id } = await addConnector(page.request, { name, url: mcp.mcpUrl, auth: { mode: "user_secret" } });
    // With the default prefix (Bearer) the server refuses the key.
    expect((await page.request.post(`/api/connectors/${id}/connect`, { data: { secret: "rå-nyckel" } })).ok()).toBe(false);

    await openConnectorsAdmin(page);
    const card = adminConnector(page, name);
    const openForm = async () => {
      await card.getByRole("button", { name: "Ändra" }).click();
      return card.getByTestId("connector-form");
    };
    let form = await openForm();
    await expect(form.getByTestId("prefix-choice")).toHaveValue("default");
    await form.getByTestId("prefix-choice").selectOption("none");
    await form.getByRole("button", { name: "Spara" }).click();
    await expect(card.getByTestId("connector-form")).toHaveCount(0);
    // Now the key alone is sent, and the server accepts it.
    await connectWithKey(page.request, id, "rå-nyckel");

    form = await openForm();
    await expect(form.getByTestId("prefix-choice")).toHaveValue("none");
    await form.getByTestId("prefix-choice").selectOption("custom");
    await form.getByLabel("Eget prefix").fill("Token");
    await form.getByRole("button", { name: "Spara" }).click();
    await expect(card.getByTestId("connector-form")).toHaveCount(0);

    form = await openForm();
    await expect(form.getByTestId("prefix-choice")).toHaveValue("custom");
    await expect(form.getByLabel("Eget prefix")).toHaveValue("Token");
    await form.getByTestId("prefix-choice").selectOption("default");
    await form.getByRole("button", { name: "Spara" }).click();
    await expect(card.getByTestId("connector-form")).toHaveCount(0);
    form = await openForm();
    await expect(form.getByTestId("prefix-choice")).toHaveValue("default");
  } finally {
    await mcp.stop();
  }
});
