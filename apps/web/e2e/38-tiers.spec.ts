import { type APIRequestContext, expect, type Page, test } from "@playwright/test";
import { apiBot, idle } from "./collab-helpers";
import { createBotOnModel } from "./connector-helpers";
import { BROKEN_MODEL, FAKE_KEY, startFakeOpenAI } from "./fake-openai";
import { closeRunInfo, lastBotMessage, openBot, openBotSettings, openDetails, openRunInfo, send, signIn, unique } from "./helpers";
import { sendAndWait } from "./proactive-helpers";

/** Model tiers (B-06–B-08) and the self-check (L-01), with the demo model and the fake provider. */

async function pickTier(page: Page, tier: "auto" | "light" | "standard" | "heavy") {
  await page.getByTestId("tier-choice").click();
  await page.locator(`[data-testid="tier-option"][data-tier="${tier}"]`).click();
  await expect(page.getByTestId("tier-choice")).toHaveAttribute("data-tier", tier);
}

/** The last answer's "…" → Visa info (closed again with closeRunInfo before the next message). */
async function lastRunFacts(page: Page) {
  return openRunInfo(page, lastBotMessage(page));
}

test("tier per message: Tung for one message, then Auto again; a bot lock on Lätt; the message choice beats the lock", async ({ page }) => {
  await signIn(page, "Martin");
  const bot = await apiBot(page.request, "Nivåboten");
  await page.reload();
  await openBot(page, bot.name);

  // Auto by default; Tung for this message only.
  await expect(page.getByTestId("tier-choice")).toHaveAttribute("data-tier", "auto");
  await pickTier(page, "heavy");
  await sendAndWait(page, "Hej på tung nivå");
  await expect(page.getByTestId("tier-choice")).toHaveAttribute("data-tier", "auto");
  let info = await lastRunFacts(page);
  await expect(info).toHaveAttribute("data-tier", "heavy");
  await expect(info.getByTestId("run-tier")).toHaveText("Tung");
  await expect(info.getByTestId("run-model")).toHaveText("Demo (utan nyckel)");
  await expect(info.getByTestId("run-tier-reason")).toHaveAttribute("data-reason", "message_lock");
  await closeRunInfo(page);

  // Auto: one model for all tiers, so nothing to classify: Standard.
  await sendAndWait(page, "Hej utan val");
  info = await lastRunFacts(page);
  await expect(info).toHaveAttribute("data-tier", "standard");
  await expect(info.getByTestId("run-tier-reason")).toHaveAttribute("data-reason", "single_model");
  await closeRunInfo(page);

  // Lock the bot on Lätt in its settings; each setting explains itself.
  const panel = await openBotSettings(page, "Modell och nivåer");
  await expect(panel.getByTestId("tier-row")).toHaveCount(3);
  await expect(panel.locator('[data-testid="tier-row"][data-tier="light"]')).toContainText("Snabb och billig modell");
  await panel.getByTestId("tier-lock-kind").getByRole("radio", { name: "Låst nivå" }).click();
  await expect(panel.getByTestId("tier-lock")).toHaveAttribute("data-lock", "tier");
  await panel.getByTestId("tier-lock-tier").selectOption("light");
  await expect(panel.getByTestId("tier-lock")).toContainText("Alla uppgifter körs på den här nivån");
  await expect(panel.getByTestId("tier-lock-tier")).toHaveValue("light");
  await panel.getByTestId("close-details").click();

  await sendAndWait(page, "Hej med låst bot");
  info = await lastRunFacts(page);
  await expect(info).toHaveAttribute("data-tier", "light");
  await expect(info.getByTestId("run-tier-reason")).toHaveAttribute("data-reason", "bot_lock");
  await closeRunInfo(page);

  // A choice for the message beats the bot's lock.
  await pickTier(page, "heavy");
  await sendAndWait(page, "Hej, tung trots låset");
  info = await lastRunFacts(page);
  await expect(info).toHaveAttribute("data-tier", "heavy");
  await expect(info.getByTestId("run-tier-reason")).toHaveAttribute("data-reason", "message_lock");
  await closeRunInfo(page);

  // The log shows the same.
  const log = await openDetails(page, "Aktivitet");
  const row = log.getByTestId("run-row").first();
  await expect(row).toContainText("Tung · Demo (utan nyckel)");
});

async function addFakeModels(request: APIRequestContext, baseUrl: string): Promise<Record<string, string>> {
  const res = await request.post("/api/admin/providers", { data: { name: unique("Reserv"), baseUrl, apiKey: FAKE_KEY } });
  expect(res.status(), await res.text()).toBe(201);
  const { provider } = (await res.json()) as { provider: { id: string } };
  const sync = await request.post(`/api/admin/providers/${provider.id}/sync-models`);
  expect(sync.status()).toBe(200);
  const { models } = (await sync.json()) as { models: { id: string; name: string }[] };
  return Object.fromEntries(models.map((m) => [m.name, m.id]));
}

test("fallback model: the Standard model does not answer, the fallback takes over with a system row", async ({ page }) => {
  const fake = await startFakeOpenAI();
  try {
    await signIn(page, "Martin");
    const models = await addFakeModels(page.request, fake.baseUrl);
    const name = unique("Reservboten");
    await createBotOnModel(page.request, name, models[BROKEN_MODEL]!);
    await page.reload();
    await openBot(page, name);

    // The fallback is chosen in the bot's settings.
    const panel = await openBotSettings(page, "Modell och nivåer");
    const standard = panel.locator('[data-testid="tier-row"][data-tier="standard"]');
    await standard.getByTestId("tier-fallback").selectOption(models["fejk-snabb"]!);
    await expect(standard.getByTestId("tier-fallback")).toHaveValue(models["fejk-snabb"]!);
    await panel.getByTestId("close-details").click();

    await send(page, "Hej, svarar någon?");
    await expect(lastBotMessage(page)).toContainText("Hej från fejkservern i e2e-testet.", { timeout: 20_000 });
    await idle(page);
    const row = page.getByTestId("system-message").filter({ hasText: "reservmodellen" });
    await expect(row).toContainText(`${BROKEN_MODEL} svarade inte`);
    const info = await lastRunFacts(page);
    await expect(info.getByTestId("run-info-marks")).toContainText("reserv");
    await expect(info.getByTestId("run-model")).toHaveText("fejk-snabb");
    await expect(info.getByTestId("run-fallback")).toContainText(`${BROKEN_MODEL} svarade inte, så reservmodellen fejk-snabb tog över.`);
    // The log has the switch too, in order after the start.
    await expect(info.locator('[data-testid="run-log-row"][data-kind="fallback"]')).toContainText(`${BROKEN_MODEL} svarade inte`);
    expect(fake.calls.filter((c) => c.model === BROKEN_MODEL).length).toBeGreaterThanOrEqual(2);
  } finally {
    await fake.close();
  }
});

test("self-check Alltid: a failed review collapses the draft as Utkast som rättades and delivers the correction", async ({ page }) => {
  await signIn(page, "Martin");
  const bot = await apiBot(page.request, "Granskaren");
  await page.reload();
  await openBot(page, bot.name);

  const panel = await openBotSettings(page, "Modell och nivåer");
  await expect(panel.getByTestId("self-check")).toHaveAttribute("data-mode", "scheduled");
  await expect(panel.getByTestId("self-check")).toContainText("Rutiner, webhooks och tavelbevakningar självgranskas");
  await panel.getByTestId("self-check-mode").getByRole("radio", { name: "Alltid" }).click();
  await expect(panel.getByTestId("self-check")).toHaveAttribute("data-mode", "always");
  await expect(panel.getByTestId("self-check")).toContainText("Varje svar självgranskas");
  await panel.getByTestId("close-details").click();

  // A passing self-check: the answer is marked självgranskad.
  await sendAndWait(page, "Hej, granska det här");
  let info = await lastRunFacts(page);
  await expect(info.getByTestId("run-self-check")).toHaveAttribute("data-status", "passed");
  await expect(info.getByTestId("run-info-marks")).toContainText("självgranskad");
  await closeRunInfo(page);

  // "underkänn" fails the review: the draft is struck through and collapsed, the correction follows.
  await send(page, "Skriv något och underkänn det");
  await expect(lastBotMessage(page)).toContainText("Rättat svar (demo)", { timeout: 20_000 });
  await idle(page);
  const draft = page.getByTestId("superseded-draft").last();
  await expect(draft).toBeVisible();
  await expect(draft.getByTestId("superseded-text")).toHaveCount(0);
  await draft.getByRole("button", { name: /Utkast som rättades/ }).click();
  await expect(draft.getByTestId("superseded-text")).toBeVisible();
  info = await lastRunFacts(page);
  await expect(info.getByTestId("run-info-marks")).toContainText("rättad");
  await expect(info.getByTestId("run-self-check")).toHaveAttribute("data-status", "corrected");
  await expect(info.getByTestId("run-self-check")).toContainText("underkänna utkastet");
  // The line names the tier that produced the delivered answer (Run.answerTier), not the start tier.
  const runId = await info.getAttribute("data-run-id");
  const { run } = (await (await page.request.get(`/api/runs/${runId}`)).json()) as { run: { answerTier: string | null; tier: string | null } };
  expect(run.answerTier).not.toBeNull();
  await expect(info).toHaveAttribute("data-tier", run.answerTier!);
  const label = { light: "Lätt", standard: "Standard", heavy: "Tung" }[run.answerTier as "light" | "standard" | "heavy"];
  await expect(info.getByTestId("run-info-text")).toContainText(label);
});
