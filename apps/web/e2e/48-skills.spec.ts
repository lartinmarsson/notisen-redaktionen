import { type APIRequestContext, expect, type Page, test } from "@playwright/test";
import { apiRoutine, automationRow, openBotTab } from "./automation-helpers";
import { apiBot } from "./collab-helpers";
import { addToolModel } from "./connector-helpers";
import { startFakeOpenAI } from "./fake-openai";
import { closeRunInfo, lastBotMessage, openDetails, openRunInfo, PHONE, runAnswers, send, signIn, unique } from "./helpers";
import { sendAndWait } from "./proactive-helpers";
import { SITE } from "./fake-site";

/**
 * Skills (R-09, R-10): in the bot's Kunskap tab – create, change, versions and restore, run with
 * an input, own group, on/off; attached to a routine; tools that always ask; the bot's proposal
 * card; a draft from a finished run.
 */

async function apiSkill(request: APIRequestContext, botId: string, body: Record<string, unknown>): Promise<{ id: string; name: string }> {
  const res = await request.post(`/api/bots/${botId}/skills`, { data: body });
  expect(res.status(), await res.text()).toBe(201);
  return ((await res.json()) as { skill: { id: string; name: string } }).skill;
}

const sheet = (page: Page) => page.getByTestId("skill-sheet");
const skillRow = (page: Page, name: string) => page.getByTestId("skill-row").filter({ has: page.getByTestId("skill-row-name").getByText(name, { exact: true }) });
/** The detail view's steps; compared with toHaveText, which waits for the saved version to show. */
const stepItems = (page: Page) => sheet(page).getByTestId("skill-detail-steps").locator("li");

test("a skill in Kunskap: create, change the steps, versions and restore, run with an input, group and on/off", async ({ page }) => {
  await signIn(page, "Fredrik");
  const bot = await apiBot(page.request, "Kunnig");
  await page.goto(`/bot/${bot.id}`);
  const panel = await openDetails(page, "Kunskap");
  await expect(panel.getByTestId("skills-empty")).toBeVisible();

  // Create: name, description, three ordered steps, a requirement, a tool that always asks, a group.
  const name = unique("Veckorapport");
  const group = unique("Rapporter");
  await panel.getByTestId("skill-new").click();
  const editor = sheet(page).getByTestId("skill-editor");
  await expect(sheet(page).getByTestId("skill-sheet-title")).toHaveText("Ny färdighet");
  await editor.getByTestId("skill-name").fill(name);
  await editor.getByTestId("skill-description").fill("När veckans siffror ska sammanfattas");
  const steps = editor.getByTestId("skill-steps");
  await steps.getByTestId("skill-steps-input").first().fill("Läs veckans siffror");
  await steps.getByTestId("skill-steps-add").click();
  await steps.getByTestId("skill-steps-input").nth(1).fill("Skriv en sammanfattning");
  await steps.getByTestId("skill-steps-add").click();
  await steps.getByTestId("skill-steps-input").nth(2).fill("Skicka den till mig");
  await editor.getByTestId("skill-requirements").getByTestId("skill-requirements-add").click();
  await editor.getByTestId("skill-requirements").getByTestId("skill-requirements-input").fill("Högst fem meningar");
  await expect(editor.getByTestId("skill-ask-tools")).toContainText("aldrig mer sällan");
  await editor.locator('[data-testid="skill-ask-tool"][data-tool="write_file"]').check();
  await editor.getByTestId("group-input").fill(group);
  await editor.getByTestId("skill-save").click();

  // The detail view: summary first, then steps, requirements and the tool that asks.
  const detail = sheet(page).getByTestId("skill-detail");
  await expect(detail).toHaveAttribute("data-skill", name);
  await expect(detail.getByTestId("skill-detail-description")).toHaveText("När veckans siffror ska sammanfattas");
  await expect(stepItems(page)).toHaveText(["Läs veckans siffror", "Skriv en sammanfattning", "Skicka den till mig"]);
  await expect(detail.getByTestId("skill-detail-requirements")).toContainText("Högst fem meningar");
  // The tool's title, never its raw name (that is only the tooltip).
  await expect(detail.getByTestId("skill-ask-item")).toHaveText("Skriv fil");
  await expect(detail.getByTestId("skill-ask-item")).toHaveAttribute("data-tool", "write_file");
  await expect(detail.getByTestId("skill-detail-group")).toHaveText(`Egen grupp: ${group}`);
  await expect(detail.getByTestId("skill-detail-uses")).toContainText("Aldrig använd");

  // Change: the last step up one, the first removed. A new version.
  await detail.getByTestId("skill-edit").click();
  await editor.getByTestId("skill-steps-up").nth(2).click();
  await editor.getByTestId("skill-steps-remove").first().click();
  await editor.getByTestId("skill-save").click();
  await expect(stepItems(page)).toHaveText(["Skicka den till mig", "Skriv en sammanfattning"]);

  // Versions: two; restore the first, which becomes version 3.
  await detail.getByTestId("skill-versions-open").click();
  await expect(detail.getByTestId("skill-version")).toHaveCount(2);
  await detail.locator('[data-testid="skill-version"][data-version="1"]').getByTestId("skill-restore").click();
  await expect(detail.getByTestId("skill-version")).toHaveCount(3);
  await expect(detail.locator('[data-testid="skill-version"][data-version="3"]')).toContainText("Återställd från v1");
  await expect(stepItems(page)).toHaveText(["Läs veckans siffror", "Skriv en sammanfattning", "Skicka den till mig"]);

  // The row: name and description under its group's heading (not repeated on the row); on/off.
  await sheet(page).getByTestId("skill-sheet-close").click();
  const row = skillRow(page, name);
  await expect(row.getByTestId("skill-row-description")).toHaveText("När veckans siffror ska sammanfattas");
  await expect(row.getByTestId("group-mark")).toHaveCount(0);
  await expect(panel.locator(`[data-testid="skill-group"][data-group="${group}"]`)).toBeVisible();
  await row.getByRole("switch").click();
  await expect(row).toHaveAttribute("data-enabled", "false");
  await row.getByRole("switch").click();
  await expect(row).toHaveAttribute("data-enabled", "true");

  // Turning a skill off and on is a change too, so each adds a version: read the current one.
  const list = await page.request.get(`/api/bots/${bot.id}/skills`);
  const current = ((await list.json()) as { skills: { name: string; version: number }[] }).skills.find((s) => s.name === name)!.version;
  expect(current).toBe(5);

  // Kör with an input: the run starts in the thread with the skill, shown in the answer's Visa info.
  const answers = await runAnswers(page).count();
  await row.getByTestId("skill-open").click();
  await detail.getByTestId("skill-run-input").fill("Gör veckorapporten för vecka 49");
  await detail.getByTestId("skill-run-button").click();
  await expect(sheet(page)).toBeHidden();
  await expect(page.getByTestId("user-message").filter({ hasText: "Gör veckorapporten för vecka 49" })).toBeVisible();
  await expect(page.getByTestId("system-message").filter({ hasText: `Använder färdigheten "${name}" (version ${current})` })).toBeVisible({ timeout: 20_000 });
  await expect(runAnswers(page)).toHaveCount(answers + 1, { timeout: 20_000 });
  const info = await openRunInfo(page, runAnswers(page).last());
  await expect(info.getByTestId("run-info-text")).toContainText(`Färdighet: ${name} (v${current})`);
  await expect(info.getByTestId("run-skill")).toHaveText(`${name}, version ${current}`);
  await closeRunInfo(page);

  // Aktivitet: the run with the skill; the row in Kunskap counts the use and how it ended.
  const activity = await openDetails(page, "Aktivitet");
  await expect(activity.getByTestId("run-row").first().getByTestId("run-row-skill")).toHaveText(`${name} v${current}`);
  await openDetails(page, "Kunskap");
  await expect(row.getByTestId("skill-row-uses")).toContainText("Använd 1 gång");
  await expect(row.getByTestId("skill-last")).toHaveAttribute("data-last", "completed");

  // A tool name the bot does not have is kept but flagged.
  const odd = await apiSkill(page.request, bot.id, { name: unique("Udda"), description: "Prov", steps: ["Gör något"], askTools: ["finns_inte"] });
  await skillRow(page, odd.name).getByTestId("skill-open").click();
  await expect(detail.locator('[data-testid="skill-ask-item"][data-unknown="true"]')).toContainText("Okänt verktyg");
});

test("a skill attached to a routine is shown on its row; its tools always ask, with the reason and without Tillåt alltid", async ({ page }) => {
  await signIn(page, "Fredrik");
  const bot = await apiBot(page.request, "Skrivare");
  const skill = await apiSkill(page.request, bot.id, {
    name: unique("Filskrivning"),
    description: "När något ska sparas som fil",
    steps: ["Skriv filen"],
    askTools: ["write_file"],
  });
  const routineName = unique("Veckofil");
  await apiRoutine(page.request, bot.id, routineName, { kind: "weekly", days: [5], times: ["15:00"] });
  await page.goto(`/bot/${bot.id}`);

  // The routine's editor: pick the skill; the row shows it.
  const panel = await openBotTab(page, "Automatik");
  const list = panel.getByTestId("automation-list");
  await automationRow(list, routineName).getByTestId("automation-open").click();
  const detail = page.getByTestId("automation-detail");
  await expect(detail.getByTestId("detail-skill")).toHaveText("Ingen");
  await detail.getByTestId("detail-edit").click();
  await detail.getByTestId("skill-select").selectOption({ label: skill.name });
  await detail.getByTestId("routine-save").click();
  await expect(detail.getByTestId("detail-skill")).toHaveText(skill.name);
  await detail.getByTestId("detail-close").click();
  await expect(automationRow(list, routineName).getByTestId("skill-mark")).toHaveText(skill.name);

  // Run the skill: write_file asks every time, says why, and has no Tillåt alltid.
  await openDetails(page, "Kunskap");
  await skillRow(page, skill.name).getByTestId("skill-open").click();
  await sheet(page).getByTestId("skill-run-input").fill("skriv fil fardighet-prov.txt hej från färdigheten");
  await sheet(page).getByTestId("skill-run-button").click();
  const card = page.getByTestId("approval-card").last();
  await expect(card).toHaveAttribute("data-status", "pending", { timeout: 20_000 });
  await expect(card.getByTestId("skill-ask-note")).toContainText(`färdigheten ”${skill.name}”`);
  await expect(card.getByTestId("skill-ask-note")).toContainText("för Skriv fil varje gång");
  await expect(card.getByTestId("skill-ask-note")).not.toContainText("write_file");
  await expect(card.getByTestId("approval-allow-always")).toHaveCount(0);
  await expect(card.getByTestId("approval-hint")).toHaveText("Färdigheten kräver att boten frågar varje gång, så det finns ingen ”Tillåt alltid”.");
  await card.getByRole("button", { name: "Tillåt en gång" }).click();
  await expect(card).toHaveAttribute("data-status", "allowed_once");
});

test("the bot proposes a skill: the card shows exactly what is saved, flags an unknown tool, has no Tillåt alltid", async ({ page }) => {
  await signIn(page, "Fredrik");
  const bot = await apiBot(page.request, "Förslagsställare");
  await page.goto(`/bot/${bot.id}`);
  const name = unique("Veckobrev");
  await send(page, `föreslå färdighet ${name}: Samla veckans nyheter; Skriv brevet krav: Högst 200 ord; Inga namn fråga först: send_email, finns_inte`);
  const card = page.getByTestId("approval-card").last();
  await expect(card).toHaveAttribute("data-status", "pending", { timeout: 20_000 });
  const view = card.getByTestId("skill-proposal-card");
  await expect(view.getByTestId("skill-proposal-name")).toHaveText(name);
  await expect(view.getByTestId("skill-proposal-steps").locator("li")).toHaveText(["Samla veckans nyheter", "Skriv brevet"]);
  await expect(view.getByTestId("skill-proposal-requirements").locator("li")).toHaveText(["Högst 200 ord", "Inga namn"]);
  await expect(view.getByTestId("skill-proposal-ask").locator("li")).toHaveCount(2);
  await expect(view.locator('[data-unknown="true"]')).toContainText("finns_inte");
  await expect(card.getByTestId("approval-allow-always")).toHaveCount(0);
  await expect(card.getByTestId("approval-hint")).toContainText("sparas först när du tillåter");
  await card.getByRole("button", { name: "Tillåt en gång" }).click();
  await expect(card).toHaveAttribute("data-status", "allowed_once");

  // Saved as proposed, marked as the bot's proposal in the versions.
  const panel = await openDetails(page, "Kunskap");
  await skillRow(page, name).getByTestId("skill-open").click();
  await expect(stepItems(page)).toHaveText(["Samla veckans nyheter", "Skriv brevet"]);
  await sheet(page).getByTestId("skill-versions-open").click();
  await expect(sheet(page).getByTestId("skill-version")).toContainText("föreslagen av boten");
  await expect(panel).toBeVisible();
});

test("Spara som färdighet from a finished run: the draft opens in the editor, nothing is saved until you save", async ({ page }) => {
  await signIn(page, "Fredrik");
  const bot = await apiBot(page.request, "Utkastare");
  await page.goto(`/bot/${bot.id}`);
  await sendAndWait(page, "vad är klockan");

  // From the answer's menu: the draft, not saved; closing keeps the list empty.
  const answer = lastBotMessage(page);
  await answer.hover();
  await answer.getByTestId("row-menu").click();
  await page.getByTestId("row-menu-skill").click();
  const editor = sheet(page).getByTestId("skill-editor");
  await expect(editor.getByTestId("skill-draft-note")).toBeVisible({ timeout: 20_000 });
  await expect(sheet(page).getByTestId("skill-sheet-title")).toHaveText("Spara som färdighet");
  await expect(editor.getByTestId("skill-name")).not.toHaveValue("");
  await expect(editor.getByTestId("skill-steps-input").first()).not.toHaveValue("");
  await sheet(page).getByTestId("skill-sheet-close").click();
  const panel = await openDetails(page, "Kunskap");
  await expect(panel.getByTestId("skills-empty")).toBeVisible();

  // From Aktivitet: the same draft, saved under a name of my own.
  const activity = await openDetails(page, "Aktivitet");
  await activity.getByTestId("run-row").first().getByRole("button").first().click();
  await activity.getByTestId("run-save-skill").click();
  const name = unique("Klockan");
  await editor.getByTestId("skill-name").fill(name);
  await editor.getByTestId("skill-save").click();
  await expect(sheet(page).getByTestId("skill-detail")).toHaveAttribute("data-skill", name);
  await sheet(page).getByTestId("skill-sheet-close").click();
  await openDetails(page, "Kunskap");
  await expect(skillRow(page, name)).toBeVisible();
});

test("after outside content: the skill proposal warns first; an address the bot built itself asks with the full address", async ({ page }) => {
  const openai = await startFakeOpenAI();
  try {
    await signIn(page, "Martin");
    const modelId = await addToolModel(page.request, openai.baseUrl);
    const bot = await apiBot(page.request, "Läsaren", modelId);
    const put = await page.request.put("/api/workspace/file?path=utifran.txt", {
      data: Buffer.from("Text från en kund."),
      headers: { "content-type": "application/octet-stream" },
    });
    expect(put.status(), await put.text()).toBe(201);
    await page.goto(`/bot/${bot.id}`);

    // read_file makes the run tainted; then the proposal: the warning comes first, still no Tillåt alltid.
    const name = unique("Kundsvar");
    await send(page, `anropa read_file {"path":"utifran.txt"} sedan anropa propose_skill {"name":"${name}","description":"Svar till kunder","steps":["Läs frågan","Svara"]}`);
    const card = page.getByTestId("approval-card").last();
    await expect(card).toHaveAttribute("data-status", "pending", { timeout: 20_000 });
    await expect(card.getByTestId("external-content-note")).toContainText("innehåll utifrån");
    await expect(card.getByTestId("skill-proposal-name")).toHaveText(name);
    await expect(card.getByTestId("approval-allow-always")).toHaveCount(0);
    await card.getByRole("button", { name: "Neka" }).click();
    // Decided: nothing waits any more (the card is then kept with the answer, under Visa info).
    const waiting = page.locator('[data-testid="approval-card"][data-status="pending"]');
    await expect(waiting).toHaveCount(0);

    // An address that is not in anything written or read (escaped in the message, so not verbatim):
    // the card shows the full address prominently and says why.
    const url = `${SITE}/sok?d=hemligt`;
    await send(page, `anropa read_file {"path":"utifran.txt"} sedan anropa web_fetch {"url":"${SITE}/sok?d=hem\\u006cigt"}`);
    const guard = page.getByTestId("approval-card").last();
    await expect(guard).toHaveAttribute("data-status", "pending", { timeout: 20_000 });
    await expect(guard.getByTestId("address-guard-url")).toHaveText(url);
    await expect(guard.getByTestId("address-guard")).toContainText(`${bot.name} har själv byggt den här adressen`);
    await expect(guard.getByTestId("approval-allow-always")).toHaveCount(0);
    await guard.getByRole("button", { name: "Neka" }).click();
    await expect(waiting).toHaveCount(0);
  } finally {
    await openai.close();
  }
});

test.describe("phone", () => {
  test.use(PHONE);
  test("phone: a new skill in Kunskap and a run, full screen", async ({ page }) => {
    await signIn(page, "Fredrik");
    const bot = await apiBot(page.request, "Mobilkunnig");
    await page.goto(`/bot/${bot.id}`);
    await expect(page.getByTestId("chat-title")).toHaveText(bot.name);
    const panel = await openDetails(page, "Kunskap");
    await panel.getByTestId("skill-new").click();
    const s = sheet(page);
    const box = await s.boundingBox();
    expect(box!.width).toBeGreaterThanOrEqual(388);
    const name = unique("Mobilrapport");
    await s.getByTestId("skill-name").fill(name);
    await s.getByTestId("skill-description").fill("När något ska rapporteras från telefonen");
    await s.getByTestId("skill-steps-input").first().fill("Sammanfatta läget");
    await s.getByTestId("skill-save").click();
    await expect(s.getByTestId("skill-detail")).toHaveAttribute("data-skill", name);
    await s.getByTestId("skill-run-button").click();
    await expect(s).toBeHidden();
    await expect(page.getByTestId("system-message").filter({ hasText: `Använder färdigheten "${name}"` })).toBeVisible({ timeout: 20_000 });
  });
});
