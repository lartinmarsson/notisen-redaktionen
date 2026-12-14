import { expect, test } from "@playwright/test";
import { addConnector, addToolModel, connectNoAuth, createBotOnModel, setAccess } from "./connector-helpers";
import { startFakeMcp } from "./fake-mcp";
import { startFakeOpenAI } from "./fake-openai";
import { APP_URL } from "./env";
import { openBotSettings, signIn } from "./helpers";

/**
 * Not a test: Inställningar → Verktyg och appar with two apps (one connected, one not), in light.
 * Runs only with SHOTS_DIR=/some/dir [SHOTS_PREFIX=before] pnpm test:e2e zz-screenshots-verktyg
 */
const dir = process.env.SHOTS_DIR;
const prefix = process.env.SHOTS_PREFIX ?? "after";
test.skip(!dir, "SHOTS_DIR is not set");
test.setTimeout(180_000);

test("screenshot: Verktyg och appar", async ({ browser }) => {
  const openai = await startFakeOpenAI();
  const notes = await startFakeMcp({ extraTools: 8 });
  const other = await startFakeMcp({ auth: "keys", keys: {} });
  const context = await browser.newContext({
    baseURL: APP_URL,
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
    colorScheme: "light",
    locale: "sv-SE",
    timezoneId: "Europe/Stockholm",
  });
  const page = await context.newPage();
  try {
    await signIn(page, "Martin");
    const a = await addConnector(page.request, { name: "Anteckningar", url: notes.mcpUrl });
    await connectNoAuth(page.request, a.id);
    const b = await addConnector(page.request, { name: "Rapportappen", url: other.mcpUrl, auth: { mode: "user_secret", secretLabel: "API-nyckel" } });
    const botId = await createBotOnModel(page.request, "Verktygsboten", await addToolModel(page.request, openai.baseUrl));
    await setAccess(page.request, botId, a.id, "read_write");
    await setAccess(page.request, botId, b.id, "read_write");
    await page.goto(`/bot/${botId}`);
    const panel = await openBotSettings(page, "Verktyg och appar");
    await expect(panel.getByTestId("connector-group")).toHaveCount(2);
    await panel.getByTestId("group-tools-toggle").scrollIntoViewIfNeeded();
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${dir}/${prefix}-16-verktyg.png` });
    // After the fold: one app opened.
    const toggle = panel.locator('[data-testid="connector-group"][data-connector-name="Anteckningar"]').getByTestId("tool-section-toggle");
    if ((await toggle.count()) > 0) {
      await toggle.click();
      await toggle.scrollIntoViewIfNeeded();
      await page.waitForTimeout(300);
      await page.screenshot({ path: `${dir}/${prefix}-16b-verktyg-utfalld.png` });
    }
  } finally {
    await context.close();
    await openai.close();
    await notes.stop();
    await other.stop();
  }
});
