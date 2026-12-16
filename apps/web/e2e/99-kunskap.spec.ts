import { expect, test } from "@playwright/test";
import { join } from "node:path";
import { apiBot } from "./collab-helpers";
import { createBot, openDetails, openSettings, PHONE, signIn, unique } from "./helpers";

const shots = process.env.SHOTS_DIR;

test("memory approvals explain the change and never imply a persistent rule after outside content", async ({ page }) => {
  await signIn(page, "Martin");
  const { id: botId } = await apiBot(page.request, "Granskning");
  const now = new Date().toISOString();
  const base = {
    botId, createdAt: now, reason: "external_content", connectorId: null, categories: [], choice: null,
    exchangeId: null, groupId: null, browser: null, slack: null, editedArguments: null,
  };
  const items = [
    { ...base, id: "proposal", status: "pending", tool: "remember",
      summary: 'Läst material utifrån.\n\nSpara i minnet (bara den här boten):\n"Uppdaterad uppgift"\n\nErsätter: "Äldre uppgift"',
      arguments: { text: "Uppdaterad uppgift", replaces: "fake-note-id" } },
    { ...base, id: "prior", status: "allowed_always", tool: "forget", decidedAt: now,
      resolutionNote: "Gällde bara den här gången.", summary: 'Läst material utifrån.\n\nArkivera anteckningen:\n"Ursprunglig anteckning"',
      arguments: { noteId: "fake-note-id" } },
  ].map(approval => ({ kind: "approval", approval }));
  await page.route("**/api/inbox", (route) => route.fulfill({ json: { items, count: items.length } }));
  await page.reload();
  await page.getByTestId("pending-link").click();
  const pending = page.locator('[data-approval-id="proposal"]');
  await expect(pending.getByTestId("memory-proposal")).toBeVisible();
  await expect(pending.getByTestId("memory-proposal")).toContainText("Äldre uppgift");
  await expect(pending.getByTestId("approval-allow-always")).toHaveCount(0);
  await expect(pending.getByRole("button", { name: "Ändra" })).toBeVisible();
  await expect(pending.getByTestId("approval-hint")).toContainText("bara den här ändringen");
  const prior = page.locator('[data-approval-id="prior"]');
  await expect(prior).toHaveAttribute("data-status", "allowed_once");
  await expect(prior).toContainText("Tillåten en gång");
  await expect(prior).not.toContainText("Tillåten alltid");
  await expect(prior.getByTestId("memory-proposal")).toContainText("Ursprunglig anteckning");
});

test("recovery requires an explicit bot and does not widen access or overwrite newer versions", async ({ page }) => {
  await signIn(page, "Martin");
  const name = unique("Lokalt");
  await createBot(page, name);
  const { bots } = await (await page.request.get("/api/bots")).json();
  const target = bots.find((b: { name: string }) => b.name === name);
  const note = {
    id: "fake-unassigned", scope: "section", orphaned: true, protected: true, updatedAt: new Date().toISOString(),
    text: "Kontrollera alltid mot originalprotokollet.",
  };
  let restored = false;
  await page.route("**/api/memory?state=archived", (route) => route.fulfill({ json: {
    notes: restored ? [] : [note, { ...note, orphaned: false, text: "Vanligt arkiverat minne" }],
  } }));
  await page.route("**/api/memory/fake-unassigned", (route) => {
    restored = true;
    return route.fulfill({ json: { note: { ...note, orphaned: false, scope: "bot", botId: target.id } } });
  });
  const panel = await openSettings(page, "about");
  await panel.getByText("Minnen utan bot eller sektion", { exact: true }).click();
  await expect(panel.getByText(note.text)).toBeVisible();
  await expect(panel.getByText("Vanligt arkiverat minne")).toHaveCount(0);
  const restore = panel.getByRole("button", { name: "Återställ", exact: true });
  await expect(restore).toBeDisabled();
  await panel.getByLabel("Återställ till bot").selectOption(target.id);
  const sent = page.waitForRequest("**/api/memory/fake-unassigned");
  await restore.click();
  expect((await sent).postDataJSON()).toEqual({
    action: "restore", scope: "bot", botId: target.id, expectedUpdatedAt: note.updatedAt,
  });
  await expect(panel.getByText(note.text)).toHaveCount(0);
});

test("an automatic personal note can narrow to its source bot only after an explicit save", async ({ page }) => {
  await signIn(page, "Martin");
  const bot = await apiBot(page.request, "Nyhetsbevakaren");
  const now = new Date().toISOString();
  const note = {
    id: "fake-rss", createdAt: now, updatedAt: now, createdBy: "auto", createdByBotId: bot.id,
    scope: "user", text: "Välj två världsnyheter ur RSS-flödet.", protected: false, expiresAt: null,
  };
  const patches: unknown[] = [];
  await page.route(/\/api\/memory\?/, (route) => route.fulfill({ json: { notes: [
    ...(patches.length ? [] : [note]),
    { ...note, id: "asked", createdBy: "request", text: "Välj 2–3 världsnyheter varje dag." },
    { ...note, id: "manual", createdBy: "manual", text: "Egen anteckning." },
    { ...note, id: "missing", createdByBotId: "not-an-owned-bot", text: "Okänd källa." },
  ] } }));
  await page.route("**/api/memory/fake-rss", (route) => {
    patches.push(route.request().postDataJSON());
    return route.fulfill({ json: { note: { ...note, scope: "bot", botId: bot.id } } });
  });
  await page.goto(`/bot/${bot.id}`);
  const panel = await openDetails(page, "Kunskap");
  await panel.getByText("Vem kan använda mina minnen?").click();
  await expect(panel.getByText(/Dina kollegors bots får inte/)).toBeVisible();
  const move = { name: "Flytta till " + bot.name, exact: true };
  await expect(panel.getByRole("button", move)).toHaveCount(2);
  await panel.getByTestId("memory-note").filter({ hasText: "2–3 världsnyheter" }).getByRole("button", move).click();
  await expect(panel.getByTestId("memory-editor")).toContainText("gäller det bara " + bot.name);
  await panel.getByRole("button", { name: "Avbryt", exact: true }).click();
  expect(patches).toHaveLength(0);

  await page.goto(`/bot/${bot.id}?installningar=om-dig`);
  const settings = page.getByTestId("memory-about-you");
  await expect(settings.getByRole("button", { name: /^Flytta till / })).toHaveCount(2);
  await settings.getByTestId("memory-note").filter({ hasText: note.text }).getByRole("button", move).click();
  const editor = settings.getByTestId("memory-editor");
  await expect(editor.getByLabel("Anteckningens text")).toHaveValue(note.text);
  await expect(editor).toContainText("gäller det bara " + bot.name);
  expect(patches).toHaveLength(0);
  await editor.getByRole("button", { name: "Spara", exact: true }).click();
  await expect(page.getByText("Minnet gäller nu bara " + bot.name + ".")).toBeVisible();
  expect(patches).toEqual([{
    scope: "bot", botId: bot.id, expectedUpdatedAt: now, text: note.text, protected: false, expiresAt: null,
  }]);
  await expect(settings.getByTestId("memory-note")).toHaveCount(3);
});

test("Kunskap keeps protected memories searchable, versioned and recoverable", async ({ page }) => {
  await signIn(page, "Martin");
  await createBot(page, unique("Nyhetsdesk"));
  const panel = await openDetails(page, "Kunskap");
  const smart = panel.getByRole("switch", { name: "Smart minne" });
  await expect(smart).not.toBeChecked();
  await smart.click();
  await expect(smart).toBeChecked();
  const memory = panel.getByTestId("memory-browser");
  await memory.getByTestId("memory-new").click();
  const editor = memory.getByTestId("memory-editor");
  const text = "Kontrollera alltid orten mot kommunens underlag.";
  const edited = "Kontrollera ort och datum mot kommunens underlag.";
  await editor.getByLabel("Anteckningens text").fill(text);
  await editor.getByRole("switch", { name: "Skyddad kärnregel" }).click();
  await editor.getByLabel("Gäller till").fill("2099-12-24T11:35");
  await editor.getByRole("button", { name: "Spara", exact: true }).click();
  const row = (str: string) => memory.getByTestId("memory-note").filter({ hasText: str });
  await expect(row(text).getByTestId("memory-core")).toBeVisible();
  await expect(row(text).getByTestId("memory-expiration")).toContainText("2099");
  await row(text).getByTestId("memory-created-by").click();
  await expect(row(text).getByTestId("memory-source")).toContainText("själv");
  if (shots) await panel.screenshot({ path: join(shots, "kunskap-minnen.png") });
  await memory.getByLabel("Filtrera minnen").selectOption("protected");
  await memory.getByLabel("Filtrera efter räckvidd").selectOption("bot");
  await memory.getByLabel("Sök i minnen").fill("ingen-träff");
  await expect(memory.getByTestId("memory-note")).toHaveCount(0);
  await memory.getByLabel("Sök i minnen").fill("KOMMUNENS");
  await row(text).getByRole("button", { name: /^Ändra/ }).click();
  await editor.getByLabel("Anteckningens text").fill(edited);
  await editor.getByRole("button", { name: "Spara", exact: true }).click();
  await expect(row(edited).getByTestId("memory-core")).toBeVisible();
  const view = (name: string) => memory.getByRole("radio", { name, exact: true }).click();
  await view("Historik");
  await row(text).getByRole("button", { name: "Återställ som kopia" }).click();
  await expect(page.getByText("Kopian finns bland aktiva minnen.")).toBeVisible();
  await view("Aktiva");
  await expect(row(text)).toBeVisible();
  await row(edited).getByRole("button", { name: "Arkivera" }).click();
  await expect(row(edited)).toHaveCount(0);
  await view("Arkiv");
  await row(edited).getByRole("button", { name: "Återställ" }).click();
  await expect(row(edited)).toHaveCount(0);
  await view("Aktiva");
  await row(edited).getByRole("button", { name: /^Radera/ }).click();
  await row(edited).getByRole("button", { name: "Radera", exact: true }).click();
  await expect(row(edited)).toHaveCount(0);
  await view("Papperskorg");
  await row(edited).getByRole("button", { name: "Återställ" }).click();
  await expect(row(edited)).toHaveCount(0);
  await view("Aktiva");
  await expect(row(edited)).toBeVisible();
  await expect(row(text)).toBeVisible();
});

test.describe("Kunskap on mobile", () => {
  test.use(PHONE);
  test("explains sharing when creating a company memory", async ({ page }) => {
    await signIn(page, "Fredrik");
    const bot = await apiBot(page.request, "Redigering");
    await page.goto(`/bot/${bot.id}`);
    await expect(page.getByTestId("chat-title")).toHaveText(bot.name);
    const panel = await openDetails(page, "Kunskap");
    await panel.getByTestId("memory-new").click();
    const editor = panel.getByTestId("memory-editor");
    await editor.getByLabel("Gäller för").selectOption("company");
    await expect(editor).toContainText("Alla dina bots.");
    const text = unique("Använd redaktionens byline");
    await editor.getByLabel("Anteckningens text").fill(text);
    if (shots) await panel.screenshot({ path: join(shots, "kunskap-mobil.png") });
    await editor.getByRole("button", { name: "Spara", exact: true }).click();
    const item = panel.getByTestId("memory-company").filter({ hasText: text });
    await expect(item).toContainText("Alla dina bots");
    await item.getByRole("button", { name: /^Ändra/ }).click();
    await editor.getByLabel("Gäller för").selectOption("bot");
    await editor.getByRole("button", { name: "Spara", exact: true }).click();
    await expect(panel.getByTestId("memory-bot").filter({ hasText: text })).toBeVisible();
    await panel.getByRole("button", { name: "Färdigheter", exact: true }).click();
    await expect(panel.getByTestId("skill-new")).toBeInViewport();
  });
});
