import { expect, test as base, type Page } from "@playwright/test";
import { accountRow, addConnector, appPage, connectorCard, connectorName, openConnectorsAdmin } from "./connector-helpers";
import { startFakeMcp, type FakeMcp } from "./fake-mcp";
import { newSignedInPage, PHONE, signIn } from "./helpers";

const shots = process.env.SHOTS_DIR;
const appName = "Notisen HUB";
const keyName = "HUB";
const secretLabel = "HUB-nyckel";
const keys = { "lokal-testnyckel": "martin" };

type Hub = { mcp: FakeMcp; oauthId: string; keyId: string };
const test = base.extend<{ hub: Hub }>({
  hub: async ({ page }, use) => {
    await signIn(page, "Martin");
    const mcp = await startFakeMcp({ auth: "keys", keys });
    const created: string[] = [];
    try {
      // The oldest slot names the app, even though the key slot sorts first alphabetically.
      const oauth = await addConnector(page.request, { name: appName, url: mcp.mcpUrl, auth: { mode: "oauth" } });
      created.push(oauth.id);
      const key = await addConnector(page.request, {
        name: keyName, url: mcp.mcpUrl, auth: { mode: "user_secret", secretLabel },
      });
      created.push(key.id);
      await use({ mcp, oauthId: oauth.id, keyId: key.id });
    } finally {
      try {
        for (const id of created.reverse()) {
          expect((await page.request.delete(`/api/admin/connectors/${id}`)).ok()).toBe(true);
        }
      } finally {
        await mcp.stop();
      }
    }
  },
});

// An accidental OAuth attempt counts even if discovery fails before a redirect.
function connectionRequests(page: Page) {
  const ids: string[] = [];
  page.on("request", (request) => {
    const match = new URL(request.url()).pathname.match(/^\/api\/connectors\/([^/]+)\/connect$/);
    if (request.method() === "POST" && match) ids.push(match[1]!);
  });
  return ids;
}

async function showBothSizes(page: Page, state: string) {
  for (const [width, height] of [[390, 844], [1440, 900]] as const) {
    await page.setViewportSize({ width, height });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    if (shots) await page.screenshot({ path: `${shots}/appnyckel-${state}-${width}.png`, animations: "disabled" });
  }
}

async function checkPasswordField(page: Page, keyId: string) {
  const field = page.getByLabel(secretLabel, { exact: true });
  await expect(field).toBeVisible();
  await expect(field).toHaveAttribute("type", "password");
  await expect(field).toHaveAttribute("id", "secret-" + keyId);
  await expect(field).toHaveValue("");
  await expect(page.getByRole("button", { name: "Spara och koppla" })).toBeDisabled();
  return field;
}

test("mixed MCP sign-in: the plus offers both methods and the key connects only the intended slot", async ({ page, hub }) => {
  const requests = connectionRequests(page);
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await page.goto("/kopplingar");
  const card = connectorCard(page, appName);
  await expect(card).toHaveCount(1);
  await expect(card).toContainText("API-nyckel eller OAuth");
  await expect(connectorCard(page, keyName)).toHaveCount(0);
  await card.getByTestId("connect").click();
  const app = appPage(page, appName);
  const byKey = app.getByRole("button", { name: "Anslut med API-nyckel" });
  await expect(byKey).toBeVisible();
  await expect(app.getByRole("button", { name: "Logga in med OAuth" })).toBeVisible();
  await expect(app.getByLabel(secretLabel)).toHaveCount(0);
  await showBothSizes(page, "val");
  expect(requests).toEqual([]);

  await byKey.click();
  const field = await checkPasswordField(page, hub.keyId);
  await showBothSizes(page, "nyckel");
  await field.fill("lokal-testnyckel");
  expect(requests).toEqual([]);
  await app.getByRole("button", { name: "Spara och koppla" }).click();
  await expect(accountRow(app, keyName).getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
  await expect(app.getByTestId("account-row")).toHaveCount(1);
  await expect(app.getByTestId("app-tool-count")).toHaveText("3 verktyg");
  await expect(field).toBeHidden();
  expect(requests).toEqual([hub.keyId]);
  if (shots) await page.screenshot({ path: `${shots}/appnyckel-kopplad.png` });

  await page.goto("/kopplingar");
  await expect(card).toHaveAttribute("data-status", "connected");
  await expect(card).toContainText("3 verktyg");
  await card.getByRole("link").click();
  await expect(app.getByTestId("add-account")).toBeVisible();
  expect(requests).toEqual([hub.keyId]);
  // The fake serves one auth mode at a time. Only an explicit second sign-in should reach its local consent page.
  hub.mcp.opts.auth = "oauth";
  await app.getByTestId("add-account").click();
  await expect(page).toHaveURL((url) => url.origin === hub.mcp.baseUrl && url.pathname === "/authorize");
  expect(requests).toEqual([hub.keyId, hub.oauthId]);
});

test("a personal key link opens the requested slot even with an older OAuth slot", async ({ browser, hub }) => {
  const { page, context } = await newSignedInPage(browser, "Fredrik", PHONE);
  try {
    const requests = connectionRequests(page);
    await page.goto(`/kopplingar/${hub.keyId}?anslut=1`);
    await expect(appPage(page, appName)).toBeVisible();
    await checkPasswordField(page, hub.keyId);
    await page.getByRole("button", { name: "Avbryt", exact: true }).tap();
    const app = appPage(page, appName);
    await expect(app.getByRole("button", { name: "Logga in med OAuth" })).toBeVisible();
    await app.getByRole("button", { name: "Anslut med API-nyckel" }).tap();
    await checkPasswordField(page, hub.keyId);
    expect(requests).toEqual([]);
  } finally {
    await context.close();
  }
});

test("the API key link in the new connector notice closes settings and opens the password field", async ({ page }) => {
  await signIn(page, "Martin");
  const mcp = await startFakeMcp({ auth: "keys", keys });
  const requests = connectionRequests(page);
  try {
    const settings = await openConnectorsAdmin(page);
    await settings.getByTestId("add-connector").click();
    const form = settings.getByTestId("connector-form");
    await form.getByLabel("Namn", { exact: true }).fill(connectorName("Nyckelappen"));
    await form.getByLabel("Serverns adress (MCP)").fill(mcp.mcpUrl);
    await form.getByTestId("auth-mode").selectOption("user_secret");
    await form.getByLabel("Vad personerna ombeds ange").fill(secretLabel);
    const created = page.waitForResponse((response) =>
      new URL(response.url()).pathname === "/api/admin/connectors" && response.request().method() === "POST");
    await form.getByRole("button", { name: "Lägg till koppling" }).click();
    const response = await created;
    expect(response.status()).toBe(201);
    const { connector } = await response.json();
    try {
      const link = settings.getByTestId("connector-created").getByRole("link", { name: "Ange API-nyckel" });
      await expect(link).toHaveAttribute("href", `/kopplingar/${connector.id}?anslut=1`);
      if (shots) await page.screenshot({ path: `${shots}/appnyckel-installningar.png` });
      await link.click();
      await expect(settings).toBeHidden();
      await checkPasswordField(page, connector.id);
      expect(requests).toEqual([]);
    } finally {
      expect((await page.request.delete(`/api/admin/connectors/${connector.id}`)).ok()).toBe(true);
    }
  } finally {
    await mcp.stop();
  }
});
