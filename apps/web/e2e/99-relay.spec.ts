import { expect, test } from "@playwright/test";
import { accountRow, addConnector, adminConnector, appPage, connectorName, openConnectorsAdmin } from "./connector-helpers";
import { startFakeMcp } from "./fake-mcp";
import { signIn } from "./helpers";

test("the Relay preset fills the personal key form locally without saving or probing its real address", async ({ page }) => {
  await signIn(page, "Martin");
  const unexpected: string[] = [];
  await page.route(/https:\/\/relay\.notisen\.se\/|\/api\/admin\/connectors(?:\/|$)/, (route) => {
    const request = route.request();
    if (new URL(request.url()).hostname !== "relay.notisen.se" && request.method() === "GET") return route.continue();
    unexpected.push(request.url());
    return route.abort();
  });
  await page.goto("/kopplingar");
  const preset = page.locator('[data-testid="preset-card"][data-preset="relay"]');
  await preset.getByTestId("add-preset").click();
  const form = page.getByTestId("settings-dialog").getByTestId("connector-form");
  await expect(form).toHaveAttribute("data-preset", "relay");
  await expect(form.getByLabel("Serverns adress (MCP)")).toHaveValue("https://relay.notisen.se/mcp");
  await expect(form.getByLabel("Transport", { exact: true })).toHaveValue("streamable_http");
  await expect(form.getByTestId("auth-mode")).toHaveValue("user_secret");
  await expect(form.getByTestId("personal-key-next")).toContainText("Ange API-nyckel");
  if (process.env.SHOTS_DIR) await page.screenshot({ path: process.env.SHOTS_DIR + "/relay-installningar.png", animations: "disabled" });
  await form.getByText("Avancerat", { exact: true }).click();
  await expect(form.getByLabel("Vad personerna ombeds ange")).toHaveValue("Relay-nyckel");
  await form.getByRole("button", { name: "Avbryt" }).click();
  await expect(form).toBeHidden();
  expect(unexpected).toEqual([]);
});

test("an existing personal key connector links to sign-in until connected, then offers normal tool sync", async ({ page }) => {
  await signIn(page, "Martin");
  const mcp = await startFakeMcp({ auth: "keys", keys: { "lokal-testnyckel": "martin" } });
  const name = connectorName("Relaytest");
  try {
    const connector = await addConnector(page.request, {
      name, url: mcp.mcpUrl, auth: { mode: "user_secret", secretLabel: "Relay-nyckel" },
    });
    try {
      const settings = await openConnectorsAdmin(page);
      const row = adminConnector(settings, name);
      const link = row.getByRole("link", { name: "Ange API-nyckel" });
      await expect(link).toHaveAttribute("href", "/kopplingar/" + connector.id + "?anslut=1");
      await expect(row.getByRole("button", { name: "Synka verktyg" })).toHaveCount(0);
      if (process.env.SHOTS_DIR) {
        await link.scrollIntoViewIfNeeded();
        await page.screenshot({ path: process.env.SHOTS_DIR + "/relay-nyckel.png", animations: "disabled" });
      }
      await link.click();
      await expect(settings).toBeHidden();

      const app = appPage(page, name);
      const key = app.getByLabel("Relay-nyckel", { exact: true });
      await expect(key).toHaveAttribute("id", "secret-" + connector.id);
      await expect(key).toHaveAttribute("type", "password");
      await expect(key).toHaveValue("");
      await key.fill("lokal-testnyckel");
      await app.getByRole("button", { name: "Spara och koppla" }).click();
      await expect(accountRow(app, name).getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
      await expect(app.getByTestId("app-tool-count")).toHaveText("3 verktyg");

      await openConnectorsAdmin(page);
      await expect(row.getByRole("button", { name: "Synka verktyg" })).toBeEnabled();
      await expect(link).toHaveCount(0);
    } finally {
      expect((await page.request.delete("/api/admin/connectors/" + connector.id)).ok()).toBe(true);
    }
  } finally {
    await mcp.stop();
  }
});
