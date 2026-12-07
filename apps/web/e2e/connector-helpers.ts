import { type APIRequestContext, expect, type Locator, type Page } from "@playwright/test";
import { FAKE_KEY, TOOL_MODEL } from "./fake-openai";
import { unique } from "./helpers";

/**
 * Setup through the hub's API (as the signed-in person) for what a test does not itself test.
 * Everything a test asserts on goes through the UI.
 */

async function ok<T>(res: Promise<import("@playwright/test").APIResponse>, status = 200): Promise<T> {
  const r = await res;
  const text = await r.text();
  expect(r.status(), text).toBe(status);
  return JSON.parse(text) as T;
}

/** Admin: adds the fake OpenAI-compatible provider and returns the id of its tool-calling model. */
export async function addToolModel(request: APIRequestContext, baseUrl: string): Promise<string> {
  const { provider } = await ok<{ provider: { id: string } }>(
    request.post("/api/admin/providers", { data: { name: unique("Fejk"), baseUrl, apiKey: FAKE_KEY } }),
    201,
  );
  const { models } = await ok<{ models: { id: string; name: string }[] }>(
    request.post(`/api/admin/providers/${provider.id}/sync-models`),
  );
  const model = models.find((m) => m.name === TOOL_MODEL);
  expect(model, "the fake's tool model").toBeTruthy();
  return model!.id;
}

/** Creates a bot on the given model and returns its id. */
export async function createBotOnModel(request: APIRequestContext, name: string, modelId: string): Promise<string> {
  // The suite creates many bots for Martin: raise the per-person cap (admin) when it is reached.
  const first = await request.post("/api/bots", { data: { name, modelId } });
  if (first.status() === 409) {
    await ok(request.patch("/api/admin/settings", { data: { botCapPerUser: 100 } }));
  } else {
    expect(first.status(), await first.text()).toBe(201);
    return ((await first.json()) as { bot: { id: string } }).bot.id;
  }
  const { bot } = await ok<{ bot: { id: string } }>(request.post("/api/bots", { data: { name, modelId } }), 201);
  return bot.id;
}

export type ConnectorInput = {
  name: string;
  url: string;
  auth?: Record<string, unknown>;
  description?: string;
};

/** Admin: adds a remote connector (none/shared_secret are synced right away by the hub). */
export async function addConnector(request: APIRequestContext, input: ConnectorInput): Promise<{ id: string; slug: string }> {
  const { connector } = await ok<{ connector: { id: string; slug: string } }>(
    request.post("/api/admin/connectors", {
      data: {
        name: input.name,
        kind: "remote",
        url: input.url,
        auth: input.auth ?? { mode: "none" },
        ...(input.description ? { description: input.description } : {}),
      },
    }),
    201,
  );
  return connector;
}

export async function connectNoAuth(request: APIRequestContext, connectorId: string): Promise<void> {
  await ok(request.post(`/api/connectors/${connectorId}/connect`, { data: {} }));
}

/** user_secret connectors: the person enters their own key (tried against the server). */
export async function connectWithKey(request: APIRequestContext, connectorId: string, secret: string): Promise<void> {
  await ok(request.post(`/api/connectors/${connectorId}/connect`, { data: { secret } }));
}

export async function setAccess(request: APIRequestContext, botId: string, connectorId: string, access: "off" | "read" | "read_write") {
  await ok(request.put(`/api/bots/${botId}/connectors/${connectorId}`, { data: { access } }));
}

/** Admin: marks a tool reviewed with the given class (no categories). */
export async function reviewTool(request: APIRequestContext, connectorId: string, tool: string, toolClass: "read" | "write") {
  const { tools } = await ok<{ tools: { id: string; name: string }[] }>(request.get(`/api/admin/connectors/${connectorId}/tools`));
  const t = tools.find((x) => x.name === tool);
  expect(t, `tool ${tool}`).toBeTruthy();
  await ok(
    request.patch(`/api/admin/connectors/${connectorId}/tools/${t!.id}`, {
      data: { toolClass, categories: toolClass === "write" ? ["send_external"] : [], reviewed: true },
    }),
  );
}

/** Opens Admin → Kopplingar in the settings dialog. */
export async function openConnectorsAdmin(page: Page) {
  // On a phone the account menu is in the sidebar drawer.
  const either = page.locator('[data-testid="account-menu"]:visible, [data-testid="open-sidebar"]:visible').first();
  await expect(either).toBeVisible();
  if ((await either.getAttribute("data-testid")) === "open-sidebar") await either.click();
  await page.locator('[data-testid="account-menu"]:visible').click();
  await page.getByRole("menuitem", { name: "Inställningar" }).click();
  const dialog = page.getByTestId("settings-dialog");
  await dialog.getByTestId("settings-nav-connectors").click();
  await expect(dialog.getByTestId("connectors-admin")).toBeVisible();
  return dialog;
}

export function adminConnector(page: Page | Locator, name: string) {
  return page.locator(`[data-testid="admin-connector"][data-connector-name="${name}"]`);
}

/** The app's row in the Appar list. An app is named after its first account slot; `data-status` is the app's status for you. */
export function connectorCard(page: Page | Locator, name: string) {
  return page.locator(`[data-testid="connector-card"][data-connector-name="${name}"]`);
}

/** The app's own page (/kopplingar/<id>): your accounts in it and what each bot may use. */
export function appPage(page: Page | Locator, name: string) {
  return page.locator(`[data-testid="app-page"][data-connector-name="${name}"]`);
}

/** Opens the app's page by its row in the Appar list (going to the list first when the page is elsewhere). */
export async function openApp(page: Page, name: string): Promise<Locator> {
  if (new URL(page.url()).pathname !== "/kopplingar") await page.goto("/kopplingar");
  await connectorCard(page, name).getByRole("link").click();
  const app = appPage(page, name);
  await expect(app).toBeVisible();
  return app;
}

/** One of your accounts on the app's page, by the name of its account slot. */
export function accountRow(app: Locator, slotName: string) {
  return app.locator(`[data-testid="account-row"][data-connector-name="${slotName}"]`);
}

/** The Av / Läs / Läs och skriv choice for one of your bots, under an account (or a shared app). */
export function botAccess(scope: Locator, botName: string) {
  return scope.locator(`[data-testid="bot-access"][data-bot-name="${botName}"]`);
}

/** On the fake provider's consent page (fake-mcp with auth "oauth"): sign in as `account` and approve. */
export async function approveConsent(page: Page, mcpBase: string, account: string) {
  await expect(page).toHaveURL(new RegExp(`^${mcpBase.replace(/[.]/g, "\\.")}/authorize\\?`));
  await page.getByLabel("Konto").fill(account);
  await page.getByRole("button", { name: "Godkänn" }).click();
}

export function connectorGroup(page: Page | Locator, name: string) {
  return page.locator(`[data-testid="connector-group"][data-connector-name="${name}"]`);
}

/** Connector names: letters and spaces only, unique per run. */
export const connectorName = (prefix: string) => `${prefix} ${Math.random().toString(36).replace(/[^a-z]/g, "").slice(0, 4)}`;
