import { type Browser, expect, type Page, test } from "@playwright/test";
import { apiRoutine, apiWebhook, daily, openBotTab, setArea } from "./automation-helpers";
import { addToolModel } from "./connector-helpers";
import { startFakeOpenAI } from "./fake-openai";
import { openBotSettings, openToolSection, send, signIn } from "./helpers";
import { sendAndWait } from "./proactive-helpers";
import { APP_URL } from "./env";

/**
 * Not a test: renders the screenshots of milestone 5 steps B and C in the app (from 80) – own
 * groups, the schedule preview, skills, files, code runs, the tool rules and the address guard.
 * Runs only with SHOTS_DIR=/some/dir pnpm test:e2e zz-screenshots-m5b
 */
const dir = process.env.SHOTS_DIR;
test.skip(!dir, "SHOTS_DIR is not set");
test.setTimeout(600_000);

const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 };
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

let ids = { news: "", ads: "", reader: "" };
let fake: Awaited<ReturnType<typeof startFakeOpenAI>> | null = null;

async function bot(page: Page, name: string, area: string, color: string, modelId?: string): Promise<string> {
  const res = await page.request.post("/api/bots", { data: { name, avatar: { kind: "initial", initial: name[0], color }, ...(modelId ? { modelId } : {}) } });
  expect(res.status(), await res.text()).toBe(201);
  const id = ((await res.json()) as { bot: { id: string } }).bot.id;
  await setArea(page.request, id, area);
  return id;
}

async function put(page: Page, path: string, body: Buffer | string) {
  const res = await page.request.put(`/api/workspace/file?path=${encodeURIComponent(path)}`, {
    data: typeof body === "string" ? Buffer.from(body) : body,
    headers: { "content-type": "application/octet-stream" },
  });
  expect(res.status(), await res.text()).toBe(201);
}

async function setUp(page: Page) {
  await signIn(page, "Martin");
  fake = await startFakeOpenAI();
  const toolModel = await addToolModel(page.request, fake.baseUrl);
  ids = {
    news: await bot(page, "Nyhetsbevakaren", "Nyheter i Norrbotten.", "#2F55D4"),
    ads: await bot(page, "Annonsassistenten", "Annonsförsäljning och avtal.", "#0F766E"),
    reader: await bot(page, "Läsaren", "Läser underlag från kunder.", "#7C3AED", toolModel),
  };
  const skill = async (botId: string, body: Record<string, unknown>) => {
    const res = await page.request.post(`/api/bots/${botId}/skills`, { data: body });
    expect(res.status(), await res.text()).toBe(201);
    return ((await res.json()) as { skill: { id: string } }).skill.id;
  };
  const weekly = await skill(ids.ads, {
    name: "Veckorapport",
    description: "När veckans annonsintäkter ska sammanfattas",
    steps: ["Hämta veckans ordrar", "Räkna intäkter per kund", "Skriv tre meningar om läget"],
    requirements: ["Högst fem meningar", "Belopp i kronor"],
    askTools: ["send_email"],
    group: "Ekonomi",
  });
  await skill(ids.ads, { name: "Avtalskoll", description: "När ett avtal ska läsas igenom", steps: ["Läs avtalet", "Lista datum och belopp"], group: "Avtal" });
  await skill(ids.ads, { name: "Kundsvar", description: "När en kund har frågat något", steps: ["Läs frågan", "Svara vänligt"], askTools: ["send_email", "finns_inte"] });
  await page.request.patch(`/api/bots/${ids.ads}/skills/${weekly}`, { data: { steps: ["Hämta veckans ordrar", "Räkna intäkter per kund", "Skriv tre meningar om läget", "Skicka till mig"] } });

  const r1 = await apiRoutine(page.request, ids.ads, "Veckans annonsintäkter", { kind: "weekly", days: [5], times: ["15:00"] }, "Sammanställ veckans annonsintäkter.");
  await page.request.patch(`/api/routines/${r1.id}`, { data: { group: "Ekonomi", skillId: weekly } });
  const r2 = await apiRoutine(page.request, ids.ads, "Månadens fakturor", { kind: "monthly", day: 1, times: ["09:00"] });
  await page.request.patch(`/api/routines/${r2.id}`, { data: { group: "Ekonomi" } });
  await apiRoutine(page.request, ids.news, "Morgonkoll av diarierna", daily("07:30"), "Läs kommunernas nya diarieposter.");
  await apiRoutine(page.request, ids.news, "Kvällens toppnyheter", { kind: "weekly", days: [1, 2, 3, 4, 5], times: ["17:00"] });
  const wh = await apiWebhook(page.request, ids.ads, "Nya ordrar från annonssystemet");
  await page.request.patch(`/api/webhooks/${wh}`, { data: { group: "Ekonomi" } });

  await put(page, "rapporter/vecka-49.csv", "kund;belopp\nAcme;12000\nNorrbottens bygg;8500\n");
  await put(page, "rapporter/omslag.png", PNG);
  await put(page, "anteckningar.md", "# Att göra\n- Ring Acme\n- Skicka fakturor\n");
  await put(page, "kund.txt", "Hej! Kan ni skicka offerten igen? /Anna");

  // Threads: files, a code run (ok and an error), a skill run, a proposal and a skill card.
  await page.goto(`/bot/${ids.ads}`);
  await page.getByTestId("composer-file-input").setInputFiles([
    { name: "underlag.csv", mimeType: "text/csv", buffer: Buffer.from("kund;belopp\nAcme;12000\n") },
    { name: "logga.png", mimeType: "image/png", buffer: PNG },
  ]);
  await expect(page.locator('[data-testid="composer-file"][data-state="done"]')).toHaveCount(2);
  await sendAndWait(page, "Här är veckans underlag");
  await sendAndWait(page, 'kör kod: const rader = [12000, 8500, 4300]; console.log("Summa:", rader.reduce((a, b) => a + b)); rader.length');
  await sendAndWait(page, "kör kod: const total = 0;\ntotal.toFixed().saknas.finns");
  await send(page, "föreslå färdighet Månadsbrev: Samla månadens siffror; Skriv ett kort brev krav: Högst 200 ord fråga först: send_email");
  await expect(page.getByTestId("approval-card").last()).toHaveAttribute("data-status", "pending", { timeout: 20_000 });
  await page.getByTestId("approval-card").last().getByRole("button", { name: "Tillåt en gång" }).click();
  await expect(page.getByTestId("stop-button")).toBeHidden({ timeout: 20_000 });
  const run = await page.request.post(`/api/bots/${ids.ads}/skills/${weekly}/run`, { data: { input: "mejla anna@example.com Veckans intäkter blev 24 800 kr" } });
  expect(run.status(), await run.text()).toBe(201);
  await expect(page.getByTestId("approval-card").last()).toHaveAttribute("data-status", "pending", { timeout: 20_000 });

  // The address guard (a model that builds an address after reading a file).
  await page.goto(`/bot/${ids.reader}`);
  await send(page, 'anropa read_file {"path":"kund.txt"} sedan anropa web_fetch {"url":"https://example.com/sok?kund=Ann\\u0061&offert=12000"}');
  await expect(page.getByTestId("approval-card").last()).toHaveAttribute("data-status", "pending", { timeout: 20_000 });
}

async function shoot(browser: Browser, scheme: "light" | "dark", device: "desktop" | "phone") {
  const context = await browser.newContext({
    baseURL: APP_URL,
    ...(device === "phone" ? PHONE : { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 }),
    colorScheme: scheme,
    locale: "sv-SE",
    timezoneId: "Europe/Stockholm",
  });
  const page = await context.newPage();
  const shot = async (n: string, fullPage = false) => {
    await page.waitForTimeout(250);
    await page.screenshot({ path: `${dir}/${n}-${device}-${scheme}.png`, fullPage });
  };
  try {
    await signIn(page, "Martin");
    await page.goto("/automationer");
    await expect(page.getByTestId("automation-row").first()).toBeVisible();
    await page.getByTestId("automation-grouping").getByRole("radio", { name: "Egen grupp" }).click();
    await shot("80-automationer-egen-grupp", device === "phone");
    const row = page.getByTestId("automation-row").filter({ hasText: "Kvällens toppnyheter" });
    if (device === "desktop") await row.hover();
    await row.getByTestId("row-menu").click();
    await page.getByTestId("row-menu-group").click();
    await expect(page.getByTestId("group-dialog")).toBeVisible();
    await shot("81-valj-grupp");
    await page.keyboard.press("Escape");
    await page.getByTestId("automation-row").filter({ hasText: "Veckans annonsintäkter" }).getByTestId("automation-open").click();
    const detail = page.getByTestId("automation-detail");
    await shot("82-automation-detalj-grupp-fardighet");
    await detail.getByTestId("detail-edit").click();
    await detail.locator('[data-testid="schedule-day"][data-day="1"]').click();
    await expect(detail.getByTestId("routine-when")).toHaveAttribute("data-state", "ready");
    await detail.getByTestId("routine-when").scrollIntoViewIfNeeded();
    await shot("83-schema-forhandsvisning");
    await page.keyboard.press("Escape");
    if (device === "desktop") {
      await page.getByTestId("automation-grouping").getByRole("radio", { name: "Tid" }).click();
      await page.getByTestId("automation-view").getByRole("radio", { name: "Vecka" }).click();
      await expect(page.getByTestId("week-view")).toBeVisible();
      await shot("84-automationer-vecka");
      await page.getByTestId("automation-view").getByRole("radio", { name: "Lista" }).click();
    }

    // Skills in Kunskap.
    await page.goto(`/bot/${ids.ads}`);
    await expect(page.getByTestId("chat-title")).toHaveText("Annonsassistenten");
    const panel = await openBotTab(page, "Kunskap");
    await expect(panel.getByTestId("skill-row").first()).toBeVisible();
    await shot("85-kunskap-fardigheter");
    await panel.getByTestId("skill-row").filter({ hasText: "Veckorapport" }).getByTestId("skill-open").click();
    const sheet = page.getByTestId("skill-sheet");
    await sheet.getByTestId("skill-versions-open").click();
    await shot("86-fardighet-detalj");
    await sheet.getByTestId("skill-edit").click();
    await shot("87-fardighet-andra");
    await page.keyboard.press("Escape");
    if (device === "desktop") await page.keyboard.press("Escape");

    // The thread: files, code runs, the proposal and the skill's card.
    await page.goto(`/bot/${ids.ads}`);
    await expect(page.getByTestId("file-chip").first()).toBeVisible();
    await page.getByTestId("user-message").filter({ hasText: "Här är veckans underlag" }).scrollIntoViewIfNeeded();
    await shot("88-meddelande-med-filer");
    await page.getByTestId("file-chip").filter({ hasText: "underlag.csv" }).first().click();
    await expect(page.getByTestId("file-viewer-text")).toBeVisible();
    await shot("89-filvisare-text");
    await page.keyboard.press("Escape");
    await page.getByTestId("code-run").first().scrollIntoViewIfNeeded();
    await page.getByTestId("code-run-toggle").nth(1).click();
    await shot("90-kodkorning");
    await page.getByTestId("skill-proposal-card").last().scrollIntoViewIfNeeded();
    await shot("91-forslag-fardighet");
    await page.getByTestId("skill-ask-note").last().scrollIntoViewIfNeeded();
    await shot("92-fardighet-fragar");
    await page.getByTestId("composer-file-input").setInputFiles({ name: "avtal-acme.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n%prov\n") });
    await expect(page.locator('[data-testid="composer-file"][data-state="done"]')).toHaveCount(1);
    await shot("93-composer-bifogad-fil");
    await page.getByTestId("composer-file").getByRole("button").click();

    // The address guard.
    await page.goto(`/bot/${ids.reader}`);
    await page.getByTestId("address-guard").last().scrollIntoViewIfNeeded();
    await shot("94-adressvakt");

    // Tool rules: Webbläsare and Verktyg och appar.
    await page.goto(`/bot/${ids.news}`);
    await page.request.patch(`/api/bots/${ids.news}`, { data: { browserEnabled: true } });
    await page.reload();
    await openBotSettings(page, "Webbläsare");
    await page.getByTestId("group-browser").locator('[data-testid="tool-item"]').first().scrollIntoViewIfNeeded();
    await shot("95-regler-webblasare");
    const tools = await openBotSettings(page, "Verktyg och appar");
    await openToolSection(tools.getByTestId("builtin-tools"));
    await tools.locator('[data-testid="tool-item"][data-tool="send_email"]').getByTestId("tool-info").click();
    await shot("96-regler-verktyg");
    await page.keyboard.press("Escape");

    // The workspace.
    await page.goto("/arbetsyta");
    await expect(page.getByTestId("workspace-entry").first()).toBeVisible();
    await shot("97-arbetsyta");
    await page.getByTestId("workspace-entry").filter({ hasText: "rapporter" }).getByTestId("workspace-open").click();
    await expect(page.getByTestId("workspace-entry").first()).toBeVisible();
    await shot("98-arbetsyta-mapp");
  } finally {
    await context.close();
  }
}

test("screenshots 80–98", async ({ browser, page }) => {
  await setUp(page);
  try {
    for (const scheme of ["light", "dark"] as const) {
      for (const device of ["desktop", "phone"] as const) await shoot(browser, scheme, device);
    }
  } finally {
    await fake?.close();
  }
});
