import { expect, test } from "@playwright/test";
import { apiRoutine, automationRow } from "./automation-helpers";
import { apiBot } from "./collab-helpers";
import { lastBotMessage, newSignedInPage, openDetails, PHONE, signIn, unique } from "./helpers";
import { raiseBotCap } from "./m6-helpers";
import { openBotOnPhone, sendAndWait } from "./proactive-helpers";

/**
 * The independent review (L-02) with the demo model and the seeded demo reviewer: "Viktigt" in the
 * composer for the next message, the mark on the message, the line under the reviewed answer and its
 * details, the corrected answer after remarks, the same in Aktivitet; "Granska svaren oberoende" on
 * routines and skills with the mark on their rows; the person's choice of review model.
 */

test.beforeAll(async ({ browser }) => raiseBotCap(browser));

test("Viktigt for the next message: the mark, the review line and its details; remarks give a corrected answer; the same in Aktivitet", async ({ page }) => {
  await signIn(page, "Fredrik");
  const bot = await apiBot(page.request, "Granskad");
  await page.goto(`/bot/${bot.id}`);

  const toggle = page.getByTestId("composer-important");
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect(toggle).toHaveText("Viktigt");
  await expect(toggle).toHaveAttribute("title", "Granskas av en annan modell innan du får svaret");
  // The hint under the composer: short; files are explained on the paperclip.
  const hint = (await page.getByTestId("composer-hint").innerText()).trim();
  expect(hint.length).toBeLessThanOrEqual(60);
  await expect(page.getByTestId("composer-attach")).toHaveAttribute("title", /dra hit/);

  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await sendAndWait(page, "Vad betyder ordet redaktion?");
  // For the next message only.
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByTestId("user-message").last().getByTestId("important-mark")).toHaveText("Viktigt");

  const line = page.getByTestId("review-line").last();
  await expect(line).toHaveAttribute("data-status", "approved");
  await expect(line.getByTestId("review-line-text")).toHaveText(/^Granskad av .+ · inga anmärkningar$/);
  await line.getByTestId("review-line-toggle").click();
  const facts = line.getByTestId("review-facts");
  await expect(facts.getByTestId("review-reviewer")).toContainText("Granskare:");
  // Makers unknown for the demo models: another provider was chosen, which may be the same maker.
  await expect(facts.getByTestId("review-independence")).toHaveAttribute("data-independence", "provider");
  await expect(facts.getByTestId("review-independence")).toContainText("samma tillverkare");

  // Without Viktigt: no mark, no review.
  await sendAndWait(page, "Och ordet notis?");
  await expect(page.getByTestId("user-message").last().getByTestId("important-mark")).toHaveCount(0);
  await expect(page.getByTestId("review-line")).toHaveCount(1);

  // Remarks: the answer is corrected before it is delivered.
  await toggle.click();
  await sendAndWait(page, "Skriv en mening med en anmärkning");
  await expect(lastBotMessage(page)).toContainText("Rättat svar (demo)");
  const corrected = page.getByTestId("review-line").last();
  await expect(corrected).toHaveAttribute("data-status", "remarks");
  await expect(corrected).toHaveAttribute("data-corrected", "true");
  await expect(corrected.getByTestId("review-line-text")).toHaveText("Rättad efter granskning");
  await corrected.getByTestId("review-line-toggle").click();
  await expect(corrected.getByTestId("review-remark")).toHaveCount(2);

  // Aktivitet: the run is marked Viktigt and has the same line.
  const panel = await openDetails(page, "Aktivitet");
  const run = panel.getByTestId("run-row").first();
  await expect(run.getByTestId("important-mark")).toBeVisible();
  await expect(run.getByTestId("review-line-text")).toHaveText("Rättad efter granskning");
});

test.describe("phone", () => {
  test.use(PHONE);
  test("phone: Viktigt is an icon only and the hint line is not shown", async ({ page }) => {
    await signIn(page, "Fredrik");
    const bot = await apiBot(page.request, "Mobilgranskad");
    await page.reload();
    await openBotOnPhone(page, bot.name);
    const toggle = page.getByTestId("composer-important");
    await expect(toggle).toBeVisible();
    expect((await toggle.innerText()).trim()).toBe("");
    await expect(toggle).toHaveAttribute("aria-label", /Viktigt/);
    await expect(page.getByTestId("composer-hint")).toBeHidden();
    await toggle.tap();
    await sendAndWait(page, "Viktig fråga från telefonen");
    await expect(page.getByTestId("review-line").last()).toHaveAttribute("data-status", "approved");
  });
});

test("Granska svaren oberoende on a routine and a skill: the checkbox in the editor and the mark on the row", async ({ page }) => {
  await signIn(page, "Fredrik");
  const bot = await apiBot(page.request, "Viktigrutin");
  const routineName = unique("Viktig rutin");
  await apiRoutine(page.request, bot.id, routineName, { kind: "weekly", days: [5], times: ["15:00"] });
  await page.goto(`/bot/${bot.id}`);

  const panel = await openDetails(page, "Automatik");
  const list = panel.getByTestId("automation-list");
  await expect(automationRow(list, routineName).getByTestId("important-mark")).toHaveCount(0);
  await automationRow(list, routineName).getByTestId("automation-open").click();
  const detail = page.getByTestId("automation-detail");
  await detail.getByTestId("detail-edit").click();
  const editor = detail.getByTestId("routine-editor");
  await expect(editor.getByTestId("important-checkbox")).not.toBeChecked();
  await expect(editor).toContainText("Granska svaren oberoende");
  await editor.getByTestId("important-checkbox").check();
  await editor.getByTestId("routine-save").click();
  await detail.getByTestId("detail-close").click();
  await expect(automationRow(list, routineName).getByTestId("important-mark")).toHaveText("Viktigt");

  // Kör nu: the routine's run is reviewed, and marked Kört för hand.
  const row = automationRow(list, routineName);
  await row.hover();
  await row.getByTestId("automation-run-now").click();
  await row.getByTestId("automation-open").click();
  const run = detail.getByTestId("routine-history").getByTestId("routine-run-row").first();
  await expect(run).toHaveAttribute("data-status", "completed", { timeout: 20_000 });
  await expect(run).toContainText("Kört för hand");
  await detail.getByTestId("detail-close").click();

  // A skill: the checkbox, then the mark on its row.
  const knowledge = await openDetails(page, "Kunskap");
  await knowledge.getByTestId("skill-new").click();
  const sheet = page.getByTestId("skill-sheet");
  const skillEditor = sheet.getByTestId("skill-editor");
  const skillName = unique("Viktig färdighet");
  await skillEditor.getByTestId("skill-name").fill(skillName);
  await skillEditor.getByTestId("skill-description").fill("När svaret ska vara säkert");
  await skillEditor.getByTestId("skill-steps").getByTestId("skill-steps-input").first().fill("Svara noga");
  await skillEditor.getByTestId("important-checkbox").check();
  await skillEditor.getByTestId("skill-save").click();
  await expect(sheet.getByTestId("skill-detail")).toBeVisible();
  await sheet.getByTestId("skill-sheet-close").click();
  const skillRow = knowledge.getByTestId("skill-row").filter({ hasText: skillName });
  await expect(skillRow.getByTestId("important-mark")).toHaveText("Viktigt");
});

test("Granskning in the settings: the default, a choice of your own, and the hub's refusal in words", async ({ browser }) => {
  // An admin adds a real model, so the demo reviewer cannot be chosen (the hub refuses it).
  const admin = await newSignedInPage(browser, "Martin");
  const providers = (await (await admin.page.request.get("/api/admin/providers")).json()) as { providers: { id: string; name: string; kind: string }[] };
  let real = providers.providers.find((p) => p.kind !== "mock");
  if (!real) {
    const res = await admin.page.request.post("/api/admin/providers", { data: { name: unique("Granskningsleverantör"), baseUrl: "http://127.0.0.1:4999/v1" } });
    expect(res.status(), await res.text()).toBe(201);
    real = ((await res.json()) as { provider: { id: string; name: string; kind: string } }).provider;
  }
  const modelName = unique("granskning-riktig").replace(" ", "-");
  const created = await admin.page.request.post("/api/admin/models", { data: { providerId: real.id, name: modelName, displayName: modelName, enabled: true } });
  expect(created.status(), await created.text()).toBe(201);
  const realModel = ((await created.json()) as { model: { id: string } }).model;

  const { context, page } = await newSignedInPage(browser, "Kristoffer");
  try {
    await page.getByTestId("account-menu").click();
    await page.getByRole("menuitem", { name: "Inställningar" }).click();
    const dialog = page.getByTestId("settings-dialog");
    await dialog.getByTestId("settings-nav-general").click();
    const section = dialog.getByTestId("review-settings");
    const select = section.getByTestId("review-model");
    await expect(select.locator('option[value=""]')).toHaveText(/^(Standard \(.+\)|Välj automatiskt)$/);

    // The demo reviewer while a real model exists: the hub's refusal, in Swedish.
    const demo = select.locator("option", { hasText: "Demogranskare" });
    const demoValue = await demo.getAttribute("value");
    await select.selectOption(demoValue!);
    await expect(section.getByRole("alert")).toContainText("Demogranskaren granskar bara demomodellens svar");
    await expect(select).toHaveValue("");

    // A real model is kept as the choice; back to the default afterwards.
    await select.selectOption(realModel.id);
    await expect(select).toHaveValue(realModel.id);
    await expect(section.getByRole("alert")).toHaveCount(0);
    await page.reload();
    await page.getByTestId("account-menu").click();
    await page.getByRole("menuitem", { name: "Inställningar" }).click();
    await page.getByTestId("settings-dialog").getByTestId("settings-nav-general").click();
    await expect(page.getByTestId("review-model")).toHaveValue(realModel.id);
    await page.getByTestId("review-model").selectOption("");
    await expect(page.getByTestId("review-model")).toHaveValue("");
  } finally {
    await page.request.put("/api/review/settings", { data: { reviewModelId: null } });
    await context.close();
    // The model was only for this test: off again, so no other test sees it.
    await admin.page.request.patch(`/api/admin/models/${realModel.id}`, { data: { enabled: false } });
    await admin.context.close();
  }
});
