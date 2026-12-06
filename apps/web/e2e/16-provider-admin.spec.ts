import { expect, test } from "@playwright/test";
import { FAKE_KEY, startFakeOpenAI } from "./fake-openai";
import { createBot, openBotSettings, openDetails, openSettings, send, signIn, unique } from "./helpers";

test("admin adds a provider with a key, syncs and prices its models, and a bot answers through it", async ({ page }) => {
  const fake = await startFakeOpenAI();
  try {
    await signIn(page, "Martin");
    const providerName = unique("Fejkleverantör");

    // Add the provider. The key is write-only: after saving it is never shown again.
    const settings = await openSettings(page, "admin");
    await settings.getByRole("button", { name: "Lägg till" }).click();
    await settings.getByLabel("Namn").fill(providerName);
    await settings.getByLabel("Bas-URL").fill(fake.baseUrl);
    await settings.getByLabel("API-nyckel").fill(FAKE_KEY);
    await settings.getByRole("button", { name: "Lägg till" }).click();
    const card = settings.getByTestId("provider").filter({ hasText: providerName });
    await expect(card).toBeVisible();
    await expect(card).toContainText("Nyckel inlagd");
    await expect(card).toContainText(fake.baseUrl);
    await expect(page.locator("body")).not.toContainText(FAKE_KEY);
    await card.getByRole("button", { name: "Ändra" }).click();
    await expect(card.getByLabel("API-nyckel")).toHaveValue("");
    await card.getByRole("button", { name: "Avbryt" }).click();
    const providersJson = await (await page.request.get("/api/admin/providers")).text();
    expect(providersJson).toContain(providerName);
    expect(providersJson).not.toContain(FAKE_KEY);

    // Sync models from the fake (it checks the key), then price one of them.
    await card.getByRole("button", { name: "Hämta modeller" }).click();
    await expect(page.getByText("4 nya modeller, 0 fanns redan.", { exact: false })).toBeVisible();
    expect(fake.calls.filter((c) => c.path === "/v1/models").at(-1)?.authorization).toBe(`Bearer ${FAKE_KEY}`);
    const row = card.locator("li").filter({ hasText: "fejk-snabb" });
    await expect(row).toBeVisible();
    await expect(card.locator("li").filter({ hasText: "fejk-stor" })).toBeVisible();
    await row.getByLabel("Pris in per miljon tokens (USD)").fill("1000");
    await row.getByLabel("Pris ut per miljon tokens (USD)").fill("2000");
    await row.getByRole("button", { name: "Spara" }).click();
    await expect(row.getByRole("button", { name: "Spara" })).toHaveCount(0);
    await expect(row.getByLabel("Pris in per miljon tokens (USD)")).toHaveValue("1000");
    await expect(row.getByLabel("Pris ut per miljon tokens (USD)")).toHaveValue("2000");
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("settings-dialog")).toBeHidden();

    // A new bot on that model.
    await createBot(page, unique("Fejkboten"));
    const panel = await openBotSettings(page, "Modell och nivåer");
    const option = `fejk-snabb – ${providerName}`;
    await panel.locator("#bot-model").selectOption({ label: option });
    await expect(panel.locator("#bot-model").locator("option:checked")).toHaveText(option);
    await expect(panel).toContainText(`${providerName} · `);

    // The reply streams from the fake.
    await send(page, "Hej, vem svarar?");
    const reply = page.getByTestId("bot-message").last();
    await expect(reply).toContainText("Hej från fejkservern i e2e-testet.", { timeout: 20_000 });
    await expect(page.getByTestId("stop-button")).toBeHidden();
    const chat = fake.calls.filter((c) => c.path === "/v1/chat/completions").at(-1);
    expect(chat).toMatchObject({ model: "fejk-snabb", stream: true, authorization: `Bearer ${FAKE_KEY}` });

    // The run shows that model and its cost: 42 tokens in at $1000/M + 7 out at $2000/M = $0.056.
    const log = await openDetails(page, "Aktivitet");
    const run = log.getByTestId("run-row").first();
    await expect(run).toHaveAttribute("data-status", "completed");
    await expect(run).toContainText("fejk-snabb");
    await expect(run).toContainText("42 in / 7 ut");
    await expect(run).toContainText("0,06 $");
    await expect(run).not.toContainText("uppskattad");
  } finally {
    await fake.close();
  }
});
