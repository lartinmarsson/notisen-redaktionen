import { expect, test } from "@playwright/test";
import { apiBot } from "./collab-helpers";
import { FAKE_KEY, IMAGE_MODEL, startFakeOpenAI } from "./fake-openai";
import { openBotSettings, openSettings, signIn, unique } from "./helpers";
import { sendAndWait } from "./proactive-helpers";

/**
 * Image models and create_image: an admin marks a model as an image model and chooses it; a bot then
 * makes a picture that is saved in the workspace and shown small in the thread.
 */
test("admin chooses an image model; a bot's picture shows in the thread and opens in the viewer", async ({ page }) => {
  const fake = await startFakeOpenAI();
  await signIn(page, "Martin");
  const providerName = unique("Bildfejk");
  const created = await page.request.post("/api/admin/providers", { data: { name: providerName, baseUrl: fake.baseUrl, apiKey: FAKE_KEY } });
  expect(created.status(), await created.text()).toBe(201);
  const { provider } = (await created.json()) as { provider: { id: string } };
  try {
    const displayName = unique("Bildmodellen");
    const added = await page.request.post("/api/admin/models", { data: { providerId: provider.id, name: IMAGE_MODEL, displayName } });
    expect(added.status(), await added.text()).toBe(201);
    // The name says it makes pictures: the hub marks it as an image model.
    expect(((await added.json()) as { model: { purpose: string } }).model.purpose).toBe("image");

    // Admin: the model's row says so, Avancerat has the switch, and it can be chosen as the image model.
    const settings = await openSettings(page, "admin");
    const row = settings.locator(`[data-testid="admin-model"][data-model="${IMAGE_MODEL}"]`).filter({ hasText: displayName });
    await expect(row.getByTestId("model-purpose-image")).toBeVisible();
    await row.getByTestId("model-advanced-toggle").click();
    await expect(row.getByRole("switch", { name: `${displayName} är en bildmodell` })).toBeChecked();
    const option = `${displayName} – ${providerName}`;
    // Never offered where a bot's or a reviewer's model is chosen.
    await expect(settings.locator("#default-model option").filter({ hasText: displayName })).toHaveCount(0);
    await expect(settings.getByTestId("default-review-model").locator("option").filter({ hasText: displayName })).toHaveCount(0);
    await settings.getByTestId("image-model").selectOption({ label: option });
    await expect(settings.getByRole("status")).toHaveText("Sparat");
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("settings-dialog")).toBeHidden();

    // A bot (on the demo model) has the tool, and its model picker does not list the image model.
    const bot = await apiBot(page.request, "Tecknaren");
    await page.goto(`/bot/${bot.id}`);
    const panel = await openBotSettings(page, "Modell och nivåer");
    await expect(panel.locator("#bot-model option").filter({ hasText: displayName })).toHaveCount(0);
    await page.keyboard.press("Escape");

    await sendAndWait(page, 'anropa create_image {"prompt": "En röd räv i snö", "format": "landscape"}');
    expect(fake.calls.filter((c) => c.path === "/v1/images/generations").at(-1)).toMatchObject({ model: IMAGE_MODEL, authorization: `Bearer ${FAKE_KEY}` });

    // The picture: small in the thread, with its chip, and it opens in the viewer.
    const message = page.getByTestId("bot-message").filter({ has: page.getByTestId("file-thumb") }).last();
    const thumb = message.getByTestId("file-thumb");
    await expect(thumb).toHaveAttribute("data-path", /^\/workspace\/bilder\/\d{4}-\d{2}-\d{2}-en-rod-rav-i-sno-[0-9a-f]{4}\.png$/);
    await expect.poll(() => thumb.locator("img").evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBe(1);
    await expect(message.getByTestId("file-chip-name")).toHaveText(/^\d{4}-\d{2}-\d{2}-en-rod-rav-i-sno-[0-9a-f]{4}\.png$/);
    await thumb.click();
    const viewer = page.getByTestId("file-viewer");
    await expect(viewer).toHaveAttribute("data-kind", "image");
    await expect(viewer.getByTestId("file-viewer-image")).toBeVisible();
    await viewer.getByTestId("file-viewer-close").click();
  } finally {
    // Settings and providers are shared by the whole suite.
    expect((await page.request.patch("/api/admin/settings", { data: { imageModelId: null } })).ok()).toBe(true);
    expect((await page.request.delete(`/api/admin/providers/${provider.id}`)).ok()).toBe(true);
    await fake.close();
  }
});
