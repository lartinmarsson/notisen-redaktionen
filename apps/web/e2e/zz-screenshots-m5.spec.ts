import { type Browser, expect, type Page, test } from "@playwright/test";
import { apiBoardTrigger, apiRoutine, apiWebhook, daily, openBotTab, setArea } from "./automation-helpers";
import { signIn } from "./helpers";

/**
 * Not a test: renders the screenshots of milestone 5 and the restructuring (from 61) for design
 * review. Runs only with SHOTS_DIR=/some/dir pnpm test:e2e zz-screenshots-m5
 */
const dir = process.env.SHOTS_DIR;
test.skip(!dir, "SHOTS_DIR is not set");
test.setTimeout(300_000);

const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 };

/** As the app's Ny bot does: the next palette colour none of my bots has. */
async function bot(page: Page, name: string, area: string, label: string, color: string): Promise<string> {
  const res = await page.request.post("/api/bots", { data: { name, label, avatar: { kind: "initial", initial: name[0], color } } });
  expect(res.status(), await res.text()).toBe(201);
  const id = ((await res.json()) as { bot: { id: string } }).bot.id;
  await setArea(page.request, id, area);
  return id;
}

async function setUp(page: Page) {
  await signIn(page, "Martin");
  const news = await bot(page, "Nyhetsbevakaren", "Nyheter i Norrbotten: kommunerna, regionen och domstolarna.", "Bevakning", "#2F55D4");
  const ads = await bot(page, "Annonsassistenten", "Annonsförsäljning, avtal och fakturering.", "Annonser", "#0F766E");
  const research = await bot(page, "Researchern", "Bakgrund, siffror och källor till dagens artiklar.", "Research och fakta", "#7C3AED");
  await page.request.patch(`/api/bots/${news}`, {
    data: { instructions: "Svara kort. Ange alltid källa. Fråga innan du kontaktar någon utanför redaktionen.", dailyBudgetUsd: 2 },
  });
  await apiRoutine(page.request, news, "Morgonkoll av kommunernas diarier", daily("07:30"), "Läs kommunernas nya diarieposter och lista det som kan bli nyheter.");
  await apiRoutine(page.request, news, "Domstolarnas veckolista", { kind: "weekly", days: [1], times: ["08:00"] }, "Sammanställ veckans förhandlingar i tingsrätterna.");
  await apiRoutine(page.request, news, "Kvällens toppnyheter", { kind: "weekly", days: [1, 2, 3, 4, 5], times: ["17:00"] });
  await apiRoutine(page.request, ads, "Veckans annonsintäkter", { kind: "weekly", days: [5], times: ["15:00"] }, "Sammanställ veckans annonsintäkter per kund.");
  await apiRoutine(page.request, ads, "Månadens fakturor", { kind: "monthly", day: 1, times: ["09:00"] });
  await apiRoutine(page.request, ads, "Avtal som löper ut", { kind: "weekly", days: [1, 2, 3, 4, 5], times: ["08:00", "08:15", "08:30"] });
  await apiRoutine(page.request, research, "Statistik från SCB", { kind: "weekly", days: [3], times: ["10:00"] });
  const paused = await apiRoutine(page.request, research, "Gamla källor", { kind: "weekly", days: [2], times: ["09:00"] });
  await page.request.post(`/api/routines/${paused.id}/pause`);
  await apiWebhook(page.request, ads, "Nya ordrar från annonssystemet");
  await apiBoardTrigger(page.request, news, "Tips på anslagstavlan");
  await page.request.patch(`/api/bots/${news}/scan`, { data: { enabled: true } });
}

async function shoot(browser: Browser, scheme: "light" | "dark", device: "desktop" | "phone") {
  const context = await browser.newContext({
    baseURL: "http://localhost:3100",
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
    await shot("61-automationer-tid", device === "phone");
    await page.getByTestId("automation-grouping").getByRole("radio", { name: "Bot" }).click();
    await shot("62-automationer-bot", device === "phone");
    await page.getByTestId("automation-grouping").getByRole("radio", { name: "Tid" }).click();
    if (device === "desktop") {
      await page.getByTestId("automation-view").getByRole("radio", { name: "Vecka" }).click();
      await expect(page.getByTestId("week-view")).toBeVisible();
      await shot("63-automationer-vecka");
      await page.getByTestId("automation-view").getByRole("radio", { name: "Lista" }).click();
      await page.getByTestId("automation-row").first().hover();
      await shot("64-automationer-hover");
    }
    await page.getByTestId("automation-row").filter({ hasText: "Morgonkoll" }).getByTestId("automation-open").click();
    await expect(page.getByTestId("automation-detail")).toBeVisible();
    await shot("65-automation-detalj");
    await page.getByTestId("detail-close").click();

    // The bot's panel: the four tabs.
    if (device === "phone") {
      await page.getByTestId("open-sidebar").click();
      await page.getByRole("dialog", { name: "Sidopanel" }).locator('[data-bot-name="Nyhetsbevakaren"] a[data-bot-link]').first().click();
    } else {
      await page.getByTestId("own-bots").locator('[data-bot-name="Nyhetsbevakaren"] a[data-bot-link]').first().click();
    }
    await expect(page.getByTestId("chat-title")).toHaveText("Nyhetsbevakaren");
    await openBotTab(page, "Översikt");
    await shot("66-bot-oversikt");
    await openBotTab(page, "Automatik");
    await expect(page.getByTestId("details-panel").getByTestId("automation-row").first()).toBeVisible();
    await shot("67-bot-automatik");
    await openBotTab(page, "Kunskap");
    await shot("68-bot-kunskap");
    const panel = await openBotTab(page, "Inställningar");
    await shot("69-bot-installningar");
    await panel.getByTestId("group-model-toggle").click();
    await shot("70-bot-installningar-modell");
  } finally {
    await context.close();
  }
}

test("screenshots: Automationer and the bot's four tabs", async ({ page, browser }) => {
  await setUp(page);
  for (const scheme of ["light", "dark"] as const) {
    for (const device of ["desktop", "phone"] as const) await shoot(browser, scheme, device);
  }
});
