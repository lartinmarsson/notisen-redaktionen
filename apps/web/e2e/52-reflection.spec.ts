import { type APIRequestContext, expect, test } from "@playwright/test";
import { apiBot } from "./collab-helpers";
import { newSignedInPage, openBotSettings, openDetails, PHONE, signIn, unique } from "./helpers";
import { proposalCard, proposalsOf, raiseBotCap, runReflection, setInstructions } from "./m6-helpers";
import { openBotOnPhone, sendAndWait } from "./proactive-helpers";

/**
 * The weekly reflection (L-04) and its förslag (L-05, L-06, L-08) with the demo model, which makes
 * one förslag per kind: a routine, a changed skill, changed instructions and a missing tool. Settings
 * and history under Inställningar, the cards in Väntar på dig (Godta, Ändra, Senare, Avfärda, Ångra),
 * the instructions' history with Återställ, the hub's refusals in words, the metrics and the admin's
 * list of wished-for tools. Nothing depends on the weekday or the time: "Kör nu" reflects at once.
 */

test.beforeAll(async ({ browser }) => raiseBotCap(browser));

async function apiSkill(request: APIRequestContext, botId: string, name: string): Promise<void> {
  const res = await request.post(`/api/bots/${botId}/skills`, { data: { name, description: "När en text ska granskas", steps: ["Läs texten", "Skriv kommentarer"] } });
  expect(res.status(), await res.text()).toBe(201);
}

test("Veckoreflektion: on, day and time, Kör nu and the history; the four förslag in Väntar på dig with Godta, Ångra, Ändra, Senare and Avfärda", async ({ page }) => {
  await signIn(page, "Fredrik");
  const bot = await apiBot(page.request, "Reflekterande");
  const skillName = unique("Textgranskning");
  await apiSkill(page.request, bot.id, skillName);
  await setInstructions(page.request, bot.id, "Svara kort.");
  await page.goto(`/bot/${bot.id}`);
  await sendAndWait(page, "Sammanfatta dagens läge");

  // Settings: off by default; on; another day and time.
  const panel = await openBotSettings(page, "Veckoreflektion");
  const group = panel.getByTestId("group-reflection");
  const settings = group.getByTestId("reflection-settings");
  await expect(settings).toHaveAttribute("data-enabled", "false");
  await expect(group.getByTestId("group-reflection-summary")).toHaveText("Av");
  await expect(group.getByTestId("reflection-history-empty")).toBeVisible();
  await settings.getByRole("switch", { name: `Veckoreflektion för ${bot.name}` }).click();
  await expect(settings).toHaveAttribute("data-enabled", "true");
  await expect(group.getByTestId("group-reflection-summary")).toContainText(/fredag kl\. 15[.:]00/i);
  await settings.getByTestId("reflection-day").selectOption("1");
  await expect(group.getByTestId("group-reflection-summary")).toContainText(/måndag/i);
  await settings.getByTestId("reflection-time").fill("8.30");
  await settings.getByTestId("reflection-time").blur();
  await expect(group.getByTestId("group-reflection-summary")).toContainText(/08[.:]30/);
  await expect(settings.getByTestId("reflection-next")).toBeVisible();

  // Kör nu: the history gets the reflection, with its summary and four förslag.
  await settings.getByTestId("reflection-run").click();
  const row = settings.getByTestId("reflection-row").first();
  await expect(row).toHaveAttribute("data-status", "done", { timeout: 30_000 });
  await expect(row.getByTestId("reflection-count")).toHaveText("4 förslag");
  await expect(row).toContainText("Kört för hand");
  await row.getByTestId("reflection-row-toggle").click();
  await expect(row.getByTestId("reflection-detail")).toContainText("Demo: jag gick igenom veckans");
  await expect(row.getByTestId("reflection-proposal")).toHaveCount(4);
  await row.getByTestId("reflection-to-inbox").click();

  // Väntar på dig, filtered on the bot.
  await expect(page).toHaveURL(new RegExp(`/vantar\\?bot=${bot.id}`));
  await expect(page.getByTestId("pending-filter")).toContainText(bot.name);
  await expect(page.getByTestId("pending-list").locator('[data-section="suggest"]')).toBeVisible();

  // A routine: name, schedule in words with the next runs, the task. Godta, then Ångra.
  const routine = await proposalCard(page, "routine");
  await expect(routine.getByTestId("improvement-kind")).toHaveText("Ny rutin");
  await expect(routine.getByTestId("improvement-routine-name")).toHaveText("Veckosammanfattning");
  await expect(routine.getByTestId("improvement-routine-when")).toContainText(/fredag/i);
  await expect(routine.getByTestId("improvement-routine-next")).toContainText("Nästa:");
  await expect(routine.getByTestId("improvement-routine-task")).toContainText("Sammanfatta veckans uppdrag");
  await routine.getByTestId("improvement-accept").click();
  await expect(routine).toHaveAttribute("data-status", "accepted");
  await expect(routine.getByTestId("improvement-status")).toContainText("Godtaget");
  const routines = (await (await page.request.get(`/api/bots/${bot.id}/routines`)).json()) as { routines: { name: string }[] };
  expect(routines.routines.map((r) => r.name)).toContain("Veckosammanfattning");
  await routine.getByTestId("improvement-undo").click();
  await expect(routine).toHaveAttribute("data-status", "undone");
  await expect(routine.getByTestId("improvement-status")).toHaveText("Godtaget och sedan ångrat.");

  // A changed skill: the new step marked; Ändra opens the skill editor, and the edit is what is accepted.
  const skill = await proposalCard(page, "skill");
  await expect(skill.getByTestId("improvement-kind")).toHaveText("Ändrad färdighet");
  await expect(skill.getByTestId("improvement-skill-steps").locator('[data-kind="added"]')).toContainText("Kontrollera att varje påstående har en källa.");
  await skill.getByTestId("improvement-edit").click();
  const editor = skill.getByTestId("improvement-editor").getByTestId("skill-editor");
  await expect(editor.getByTestId("skill-save")).toHaveText("Godta med ändringarna");
  // Only what a förslag may change: no tools that ask, no group, no Viktigt.
  await expect(editor.getByTestId("skill-ask-tools")).toHaveCount(0);
  await expect(editor.getByTestId("important-checkbox")).toHaveCount(0);
  await editor.getByTestId("skill-description").fill("När en text ska granskas noga");
  await editor.getByTestId("skill-save").click();
  await expect(skill).toHaveAttribute("data-status", "accepted");
  await expect(skill.getByTestId("improvement-status")).toContainText("Godtaget med dina ändringar");
  const skills = (await (await page.request.get(`/api/bots/${bot.id}/skills`)).json()) as { skills: { name: string; description: string; steps: string[] }[] };
  const changed = skills.skills.find((s) => s.name === skillName)!;
  expect(changed.description).toBe("När en text ska granskas noga");
  expect(changed.steps).toContain("Kontrollera att varje påstående har en källa.");

  // The instructions: before and after with the changed line marked. Senare.
  const instruction = await proposalCard(page, "instruction");
  const diff = instruction.getByTestId("improvement-diff");
  await expect(diff.locator('[data-kind="added"]')).toContainText("Hänvisa alltid till dina källor med länk.");
  await expect(diff.locator('[data-kind="same"]')).toContainText("Svara kort.");
  await instruction.getByTestId("improvement-snooze-open").click();
  await instruction.getByTestId("improvement-snooze").getByTestId("snooze-week").click();
  await expect(instruction).toHaveAttribute("data-status", "snoozed");
  await expect(instruction.getByTestId("improvement-status")).toContainText("Tillbaka");

  // A missing tool: which and why, and that it goes to an admin. Avfärda with a reason.
  const tool = await proposalCard(page, "missing_tool");
  await expect(tool.getByTestId("improvement-tool-name")).toHaveText("Kalender");
  await expect(tool.getByTestId("improvement-tool")).toContainText("går önskemålet till en admin");
  await tool.getByTestId("improvement-dismiss-open").click();
  await tool.getByTestId("improvement-dismiss-reason").fill("Vi använder ingen kalender");
  await tool.getByTestId("improvement-dismiss").click();
  await expect(tool).toHaveAttribute("data-status", "dismissed");
  await expect(tool.getByTestId("improvement-status")).toHaveText("Avfärdat: Vi använder ingen kalender");

  // Nothing of the bot's waits any more; the answered cards stay until the page is left.
  await expect(page.getByTestId("pending-header-count")).toHaveText("0");
  await page.getByTestId("pending-filter-clear").click();
  await expect(page).toHaveURL(/\/vantar$/);
  const states = (await proposalsOf(page.request, bot.id)).map((p) => `${p.kind}:${p.status}`).sort();
  expect(states).toEqual(["instruction:snoozed", "missing_tool:dismissed", "routine:undone", "skill:accepted"]);
});

test("instructions: Ändra on the förslag, then the history with what changed and Återställ; outdated and undo refused in words", async ({ page }) => {
  await signIn(page, "Fredrik");
  const bot = await apiBot(page.request, "Instruerad");
  await setInstructions(page.request, bot.id, "Svara kort.\nSkriv på svenska.");
  await page.goto(`/bot/${bot.id}`);
  await sendAndWait(page, "Vad hände i dag?");
  const reflection = await runReflection(page.request, bot.id);
  expect(reflection.status).toBe("done");

  // Översikt: one row for the bot's förslag, leading to Väntar på dig filtered on it.
  const overview = await openDetails(page, "Översikt");
  const waiting = overview.getByTestId("overview-suggestions");
  await expect(waiting).toHaveText(`4 förslag från ${bot.name}`);
  await waiting.click();
  await expect(page).toHaveURL(new RegExp(`/vantar\\?bot=${bot.id}`));

  // Ändra: the whole text, edited, is what is accepted.
  const card = await proposalCard(page, "instruction");
  await card.getByTestId("improvement-edit").click();
  const input = card.getByTestId("improvement-instruction-input");
  await expect(input).toHaveValue("Svara kort.\nSkriv på svenska.\nHänvisa alltid till dina källor med länk.");
  await input.fill("Svara kort.\nSkriv på svenska.\nHänvisa till källor.");
  await expect(card.getByTestId("improvement-edit-diff").locator('[data-kind="added"]')).toContainText("Hänvisa till källor.");
  await card.getByTestId("improvement-edit-accept").click();
  await expect(card).toHaveAttribute("data-status", "accepted");
  await expect(card.getByTestId("improvement-status")).toContainText("Godtaget med dina ändringar");

  // The history: the förslag's version first, what it changed, and Återställ of the one before.
  await page.goto(`/bot/${bot.id}`);
  const panel = await openDetails(page, "Översikt");
  await expect(panel.getByTestId("overview-instructions")).toContainText("Hänvisa till källor.");
  await panel.getByTestId("instructions-history").click();
  const sheet = page.getByTestId("instruction-history");
  const versions = sheet.getByTestId("instruction-version");
  await expect(versions.first()).toHaveAttribute("data-change", "proposal");
  await expect(versions.first().getByTestId("instruction-version-who")).toHaveText("Ett förslag du godtog");
  await versions.first().getByTestId("instruction-version-toggle").click();
  await expect(versions.first().getByTestId("instruction-version-diff").locator('[data-kind="added"]')).toContainText("Hänvisa till källor.");
  await expect(versions.first().getByTestId("instruction-restore")).toHaveCount(0);
  const previous = versions.nth(1);
  const previousVersion = await previous.getAttribute("data-version");
  await previous.getByTestId("instruction-version-toggle").click();
  await previous.getByTestId("instruction-restore").click();
  await expect(versions.first()).toHaveAttribute("data-change", "restored");
  await expect(versions.first().getByTestId("instruction-version-who")).toHaveText(`Du återställde v${previousVersion}`);
  await sheet.getByTestId("instruction-history-close").click();
  await expect(panel.getByTestId("overview-instructions")).not.toContainText("Hänvisa");

  // Undo after the instructions changed again: refused, in words.
  const reflectionGroup = (await openBotSettings(page, "Veckoreflektion")).getByTestId("group-reflection");
  const row = reflectionGroup.getByTestId("reflection-row").first();
  await row.getByTestId("reflection-row-toggle").click();
  const item = row.locator('[data-testid="reflection-proposal"][data-kind="instruction"]');
  await item.getByTestId("reflection-proposal-toggle").click();
  const accepted = item.getByTestId("improvement-card");
  const problem = accepted.getByTestId("improvement-undo-problem");
  if ((await problem.count()) === 0) {
    await accepted.getByTestId("improvement-undo").click();
    await expect(accepted.getByRole("alert")).toContainText("Ändringen kan inte ångras: instruktionen har ändrats");
  }
  await expect(problem).toContainText("instruktionen har ändrats sedan förslaget godtogs");

  // An outdated förslag: the skill… here the routine and tool are untouched, so make a fresh
  // reflection and change the instructions before accepting its instruction förslag.
  await sendAndWait(page, "Ett uppdrag till");
  await runReflection(page.request, bot.id);
  await setInstructions(page.request, bot.id, "Helt nya instruktioner.");
  await page.goto(`/vantar?bot=${bot.id}`);
  const outdated = await proposalCard(page, "instruction");
  await outdated.getByTestId("improvement-accept").click();
  await expect(outdated.getByRole("alert")).toContainText("Instruktionen har ändrats sedan förslaget gjordes");
  await expect(outdated).toHaveAttribute("data-status", "open");
});

test("metrics: three numbers for 7 days in Översikt; Visa mer with 7, 30 and 90 days and the weeks", async ({ page }) => {
  await signIn(page, "Fredrik");
  const bot = await apiBot(page.request, "Mätt");
  await page.goto(`/bot/${bot.id}`);
  await sendAndWait(page, "Första uppdraget");
  await sendAndWait(page, "Andra uppdraget");
  // A thumbs down on the last answer: one of the two needed correction.
  // (Pinned by position: a thumbs down may add a follow-up question after it.)
  const answer = page.getByTestId("bot-message").nth((await page.getByTestId("bot-message").count()) - 1);
  await answer.hover();
  await answer.getByRole("button", { name: "Dåligt svar" }).click();
  await answer.getByRole("button", { name: "Skicka omdöme" }).click();
  await expect(answer.getByRole("button", { name: "Dåligt svar" })).toHaveAttribute("aria-pressed", "true");

  const panel = await openDetails(page, "Översikt");
  const strip = panel.getByTestId("metrics-strip");
  await expect(strip.getByTestId("metric")).toHaveCount(3);
  const runs = strip.locator('[data-metric="runs"]');
  await expect(runs.getByTestId("metric-detail")).toHaveText("1 av 2 uppdrag", { timeout: 15_000 });
  await expect(runs.getByTestId("metric-value")).toHaveText("50 %");
  await expect(strip.locator('[data-metric="suggestions"]').getByTestId("metric-detail")).toHaveText("Inga besvarade");
  await expect(strip.locator('[data-metric="cost"]').getByTestId("metric-value")).toHaveText(/\$/);

  await panel.getByTestId("metrics-more").click();
  const sheet = page.getByTestId("metrics-sheet");
  await expect(sheet.getByTestId("metrics-body")).toHaveAttribute("data-days", "7");
  await expect(sheet.getByTestId("metrics-parts")).toContainText("Tumme ner1");
  await sheet.getByTestId("metrics-period").getByRole("radio", { name: "90 dagar" }).click();
  await expect(sheet.getByTestId("metrics-body")).toHaveAttribute("data-days", "90");
  expect(await sheet.getByTestId("metrics-week").count()).toBeGreaterThanOrEqual(13);
  await sheet.getByTestId("metrics-period").getByRole("radio", { name: "30 dagar" }).click();
  await expect(sheet.getByTestId("metrics-body")).toHaveAttribute("data-days", "30");
});

test("a missing tool goes to the admin: its own card in Väntar på dig, and the list under Admin with Klar", async ({ browser }) => {
  const owner = await newSignedInPage(browser, "Kristoffer");
  const bot = await apiBot(owner.page.request, "Saknar verktyg");
  await owner.page.goto(`/bot/${bot.id}`);
  await sendAndWait(owner.page, "Boka ett möte åt mig");
  await runReflection(owner.page.request, bot.id);
  const tool = (await proposalsOf(owner.page.request, bot.id)).find((p) => p.kind === "missing_tool")!;
  const accepted = await owner.page.request.post(`/api/improvements/${tool.id}/accept`, { data: {} });
  expect(accepted.status(), await accepted.text()).toBe(200);
  await owner.context.close();

  const { context, page } = await newSignedInPage(browser, "Martin");
  await page.goto("/vantar");
  const card = page.getByTestId("inbox-tool-wish").filter({ hasText: bot.name });
  await expect(card).toContainText("Önskat verktyg: Kalender");
  await expect(card).toContainText("Kristoffer");
  await expect(page.locator('[data-section="fix"]').getByTestId("inbox-tool-wish").filter({ hasText: bot.name })).toBeVisible();

  await page.getByTestId("account-menu").click();
  await page.getByRole("menuitem", { name: "Inställningar" }).click();
  const dialog = page.getByTestId("settings-dialog");
  await dialog.getByTestId("settings-nav-admin").click();
  const list = dialog.getByTestId("tool-wishes-admin");
  const row = list.getByTestId("tool-wish-row").filter({ hasText: bot.name });
  await expect(row).toHaveAttribute("data-status", "open");
  await row.getByTestId("tool-wish-done").click();
  await expect(list.getByTestId("tool-wish-row").filter({ hasText: bot.name })).toHaveCount(0);
  await list.getByTestId("tool-wishes-closed-toggle").click();
  await expect(list.getByTestId("tool-wish-row").filter({ hasText: bot.name })).toHaveAttribute("data-status", "done");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("inbox-tool-wish").filter({ hasText: bot.name })).toHaveCount(0);
  await context.close();
});

test.describe("phone", () => {
  test.use(PHONE);
  test("phone: a förslag card is readable and answerable", async ({ page }) => {
    await signIn(page, "Fredrik");
    const bot = await apiBot(page.request, "Mobilreflektion");
    await page.reload();
    await openBotOnPhone(page, bot.name);
    await sendAndWait(page, "Ett uppdrag från telefonen");
    await runReflection(page.request, bot.id);
    await page.goto(`/vantar?bot=${bot.id}`);
    const card = await proposalCard(page, "routine");
    await expect(card.getByTestId("improvement-title")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await card.getByTestId("improvement-accept").tap();
    await expect(card).toHaveAttribute("data-status", "accepted");
    await expect(card.getByTestId("improvement-undo")).toBeVisible();
  });
});
